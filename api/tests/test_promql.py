"""Unit tests for PromQL parser, ClickHouse rollup compiler, and Prometheus HTTP API v1."""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from app.auth import AuthContext, get_token_verifier
from app.config import Settings
from app.main import create_app
from app.promql import (
    AggrExpr,
    CallExpr,
    LabelMatcher,
    MatrixSelector,
    PromQLError,
    VectorSelector,
    compile_label_values_query,
    compile_labels_query,
    compile_query,
    compile_query_range,
    compile_series_query,
    parse_promql,
    select_rollup_table,
)
from app.routers.promql import get_promql_client

TENANT_A = UUID("00000000-0000-0000-0000-000000000001")
VALID_TOKEN = "hb_dev_promql_test_token_001"
VALID_HASH = hashlib.sha256(VALID_TOKEN.encode("utf-8")).hexdigest()


class FakeTokenVerifier:
    async def verify_token(self, token_hash: str) -> AuthContext | None:
        if token_hash == VALID_HASH:
            return AuthContext(tenant_id=TENANT_A, role="admin")
        return None


@dataclass
class FakeQueryResult:
    result_rows: list[tuple[Any, ...]]


class FakeClickHouseClient:
    def __init__(self, rows: list[tuple[Any, ...]] | None = None) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self._rows = rows or []
        self.closed = False

    def query(self, sql: str, parameters: dict[str, Any] | None = None) -> FakeQueryResult:
        self.calls.append((sql, dict(parameters or {})))
        return FakeQueryResult(result_rows=list(self._rows))

    def close(self) -> None:
        self.closed = True


def _make_client(
    rows: list[tuple[Any, ...]] | None = None,
) -> tuple[TestClient, FakeClickHouseClient]:
    cfg = Settings(
        pg_app_dsn="postgresql://unused",
        ch_host="127.0.0.1",
        ch_port=8123,
        ch_user="default",
        ch_password="",
        ch_db="zenvora",
        cors_origins=["http://localhost:5173"],
    )
    app = create_app(cfg)
    fake_ch = FakeClickHouseClient(rows=rows)
    app.dependency_overrides[get_token_verifier] = lambda: FakeTokenVerifier()
    app.dependency_overrides[get_promql_client] = lambda: fake_ch
    return TestClient(app), fake_ch


def _auth_headers() -> dict[str, str]:
    return {"Authorization": f"Bearer {VALID_TOKEN}"}


def test_parser_selectors_and_functions() -> None:
    ast1 = parse_promql('system.cpu.utilization{host_id="web-01", env!="dev", region=~"us-.*"}')
    assert isinstance(ast1, VectorSelector)
    assert ast1.metric_name == "system.cpu.utilization"
    assert ast1.matchers == (
        LabelMatcher(name="host_id", op="=", value="web-01"),
        LabelMatcher(name="env", op="!=", value="dev"),
        LabelMatcher(name="region", op="=~", value="us-.*"),
    )

    ast2 = parse_promql("avg_over_time(system.cpu.utilization[5m])")
    assert isinstance(ast2, CallExpr)
    assert ast2.func == "avg_over_time"
    assert isinstance(ast2.arg, MatrixSelector)
    assert ast2.arg.range_seconds == 300
    assert ast2.arg.selector.metric_name == "system.cpu.utilization"

    ast3 = parse_promql('sum by (host_id, region) (rate(http_requests_total{code="200"}[1m]))')
    assert isinstance(ast3, AggrExpr)
    assert ast3.op == "sum"
    assert ast3.grouping == ("host_id", "region")
    assert isinstance(ast3.expr, CallExpr)
    assert ast3.expr.func == "rate"
    assert ast3.expr.arg.range_seconds == 60


@pytest.mark.parametrize(
    ("step", "expected_table"),
    [
        (15, "metrics_samples"),
        (59, "metrics_samples"),
        (60, "metrics_1m"),
        (299, "metrics_1m"),
        (300, "metrics_5m"),
        (3599, "metrics_5m"),
        (3600, "metrics_1h"),
        (86400, "metrics_1h"),
    ],
)
def test_compiler_rollup_table_selection(step: int, expected_table: str) -> None:
    assert select_rollup_table(step) == expected_table
    ast = parse_promql('avg_over_time(system.cpu.utilization{host_id="web-01"}[5m])')
    compiled = compile_query_range(
        ast,
        TENANT_A,
        datetime(2026, 12, 5, 10, 0, tzinfo=UTC),
        datetime(2026, 12, 5, 11, 0, tzinfo=UTC),
        step,
    )
    assert compiled.table == expected_table
    assert f"FROM {expected_table} AS r" in compiled.sql
    assert "metrics_series AS m FINAL" in compiled.sql
    assert compiled.params["tenant_id"] == str(TENANT_A)
    if expected_table != "metrics_samples":
        assert "avgMerge(r.avg_val)" in compiled.sql
    else:
        assert "avg(r.value)" in compiled.sql


def test_compiler_rate_uses_samples_and_counter_delta() -> None:
    ast = parse_promql('rate(http_requests_total{service="gateway"}[5m])')
    compiled = compile_query_range(
        ast,
        TENANT_A,
        datetime(2026, 12, 5, 10, 0, tzinfo=UTC),
        datetime(2026, 12, 5, 11, 0, tzinfo=UTC),
        step_seconds=300,
    )
    assert compiled.table == "metrics_samples"
    assert "(max(r.counter_value) - min(r.counter_value)) / %(range_s)s" in compiled.sql
    assert "(max(r.value) - min(r.value)) / %(range_s)s" in compiled.sql
    assert compiled.params["range_s"] == 300.0
    assert compiled.params["tenant_id"] == str(TENANT_A)
    assert "gateway" not in compiled.sql
    assert compiled.params["p_v_0"] == "gateway"
    assert compiled.params["p_k_0"] == "service"


def test_compiler_aggregations_parameterized() -> None:
    for op in ("sum", "avg", "min", "max"):
        ast = parse_promql(f"{op} by (host_id, env) (system.cpu.utilization)")
        compiled = compile_query_range(
            ast,
            TENANT_A,
            datetime(2026, 12, 5, 10, 0, tzinfo=UTC),
            datetime(2026, 12, 5, 11, 0, tzinfo=UTC),
            step_seconds=60,
        )
        assert compiled.is_aggregated is True
        assert compiled.by_labels == ("host_id", "env")
        assert compiled.params["tenant_id"] == str(TENANT_A)
        assert compiled.params["by_lbl_1"] == "env"
        assert "'env'" not in compiled.sql


@pytest.mark.parametrize(
    "bad_query",
    [
        "",
        "   ",
        'metric{tenant_id="other"}',
        "metric; DROP TABLE metrics_samples",
        'metric{bad"label="1"}',
        f'metric{{host_id=~"{"a" * 257}"}}',
        'metric{host_id=~"(a+)+"}',
        'metric{host_id=~"(a*)*b"}',
        r'metric{host_id=~"(a)\1"}',
        "rate(system.cpu.utilization)",  # missing [range]
        "unknown_func(system.cpu.utilization[5m])",
    ],
)
def test_parser_rejects_injection_redos_and_tenant_override(bad_query: str) -> None:
    with pytest.raises(PromQLError):
        parse_promql(bad_query)


def test_query_range_endpoint_returns_matrix() -> None:
    rows = [
        ("system.cpu.utilization", "web-01", {"env": "prod"}, 1764928800, 42.5),
        ("system.cpu.utilization", "web-01", {"env": "prod"}, 1764928860, 44.0),
    ]
    client, fake_ch = _make_client(rows=rows)

    resp = client.get(
        "/api/v1/query_range",
        params={
            "query": 'avg_over_time(system.cpu.utilization{host_id="web-01"}[5m])',
            "start": "1764928800",
            "end": "1764932400",
            "step": "60",
        },
        headers=_auth_headers(),
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "success"
    assert body["data"]["resultType"] == "matrix"
    assert len(body["data"]["result"]) == 1
    series = body["data"]["result"][0]
    assert series["metric"] == {
        "__name__": "system.cpu.utilization",
        "host_id": "web-01",
        "env": "prod",
    }
    assert series["values"] == [[1764928800.0, "42.5"], [1764928860.0, "44.0"]]
    assert len(fake_ch.calls) == 1
    sql, params = fake_ch.calls[0]
    assert "metrics_1m" in sql
    assert params["tenant_id"] == str(TENANT_A)
    assert fake_ch.closed is True


def test_query_instant_and_aggregation_endpoints() -> None:
    rows = [("web-01", 1764928800, 88.25)]
    client, fake_ch = _make_client(rows=rows)

    resp = client.post(
        "/api/v1/query",
        data={
            "query": "sum by (host_id) (system.cpu.utilization)",
            "time": "1764928800",
        },
        headers=_auth_headers(),
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "success"
    assert body["data"]["resultType"] == "vector"
    assert body["data"]["result"] == [
        {"metric": {"host_id": "web-01"}, "value": [1764928800.0, "88.25"]}
    ]
    _, params = fake_ch.calls[0]
    assert params["tenant_id"] == str(TENANT_A)


def test_series_labels_and_label_values_endpoints() -> None:
    # /series
    client, fake_ch = _make_client(
        rows=[("system.cpu.utilization", "web-01", {"env": "prod"})]
    )
    resp_series = client.get(
        "/api/v1/series",
        params={"match[]": ['system.cpu.utilization{env="prod"}']},
        headers=_auth_headers(),
    )
    assert resp_series.status_code == 200
    assert resp_series.json() == {
        "status": "success",
        "data": [{"__name__": "system.cpu.utilization", "host_id": "web-01", "env": "prod"}],
    }
    assert fake_ch.calls[0][1]["tenant_id"] == str(TENANT_A)

    # /labels
    client2, fake_ch2 = _make_client(rows=[("env",), ("region",)])
    resp_labels = client2.get("/api/v1/labels", headers=_auth_headers())
    assert resp_labels.status_code == 200
    assert resp_labels.json() == {
        "status": "success",
        "data": ["__name__", "env", "host_id", "region"],
    }
    assert fake_ch2.calls[0][1]["tenant_id"] == str(TENANT_A)

    # /label/{name}/values
    client3, fake_ch3 = _make_client(rows=[("web-01",), ("web-02",)])
    resp_vals = client3.get("/api/v1/label/host_id/values", headers=_auth_headers())
    assert resp_vals.status_code == 200
    assert resp_vals.json() == {"status": "success", "data": ["web-01", "web-02"]}
    assert fake_ch3.calls[0][1]["tenant_id"] == str(TENANT_A)


def test_promql_endpoints_require_auth_and_return_400_on_bad_data() -> None:
    client, _ = _make_client()

    unauth = client.get("/api/v1/labels")
    assert unauth.status_code == 401

    bad_syntax = client.get(
        "/api/v1/query",
        params={"query": 'metric{host_id=~"(a+)+"}'},
        headers=_auth_headers(),
    )
    assert bad_syntax.status_code == 400
    err = bad_syntax.json()
    assert err["status"] == "error"
    assert err["errorType"] == "bad_data"

    bad_label = client.get("/api/v1/label/tenant_id/values", headers=_auth_headers())
    assert bad_label.status_code == 400
    assert bad_label.json()["errorType"] == "bad_data"


def test_instant_and_metadata_compilers_bind_tenant_id() -> None:
    now = datetime(2026, 12, 5, 12, 0, tzinfo=UTC)
    q1 = compile_query(parse_promql("system.cpu.utilization"), TENANT_A, now)
    assert q1.params["tenant_id"] == str(TENANT_A)

    q2 = compile_series_query([VectorSelector("system.cpu.utilization")], TENANT_A)
    assert q2.params["tenant_id"] == str(TENANT_A)
    assert "metrics_series AS m FINAL" in q2.sql

    q3 = compile_labels_query([], TENANT_A)
    assert q3.params["tenant_id"] == str(TENANT_A)

    q4 = compile_label_values_query("env", [], TENANT_A)
    assert q4.params["tenant_id"] == str(TENANT_A)
    assert q4.params["target_label"] == "env"


def test_parser_quantile_aggregation() -> None:
    ast1 = parse_promql("quantile(0.95, system.cpu.utilization)")
    assert isinstance(ast1, AggrExpr)
    assert ast1.op == "quantile"
    assert ast1.quantile == 0.95
    assert ast1.grouping == ()
    assert isinstance(ast1.expr, VectorSelector)
    assert ast1.expr.metric_name == "system.cpu.utilization"

    ast2 = parse_promql('quantile by (host_id) (0.95, system.cpu.utilization{env="prod"})')
    assert isinstance(ast2, AggrExpr)
    assert ast2.op == "quantile"
    assert ast2.quantile == 0.95
    assert ast2.grouping == ("host_id",)
    assert isinstance(ast2.expr, VectorSelector)
    assert ast2.expr.matchers == (LabelMatcher(name="env", op="=", value="prod"),)

    ast3 = parse_promql("quantile(0.95, system.cpu.utilization) by (host_id)")
    assert isinstance(ast3, AggrExpr)
    assert ast3.op == "quantile"
    assert ast3.quantile == 0.95
    assert ast3.grouping == ("host_id",)


@pytest.mark.parametrize(
    "bad_quantile_query",
    [
        "quantile(0, system.cpu.utilization)",
        "quantile(1, system.cpu.utilization)",
        "quantile(1.5, system.cpu.utilization)",
        "quantile(-0.1, system.cpu.utilization)",
        "quantile(system.cpu.utilization)",
        "quantile(0.95 system.cpu.utilization)",
    ],
)
def test_parser_rejects_invalid_quantile(bad_quantile_query: str) -> None:
    with pytest.raises(PromQLError):
        parse_promql(bad_quantile_query)


def test_compiler_quantile_parameterized_raw_and_rollup() -> None:
    ast = parse_promql("quantile by (host_id) (0.95, system.cpu.utilization)")
    start = datetime(2026, 12, 5, 10, 0, tzinfo=UTC)
    end = datetime(2026, 12, 5, 11, 0, tzinfo=UTC)

    q_raw = compile_query_range(ast, TENANT_A, start, end, step_seconds=15)
    assert q_raw.table == "metrics_samples"
    assert "quantile(%(q_param)s)(r.value) AS val" in q_raw.sql
    assert q_raw.params["q_param"] == 0.95
    assert q_raw.params["tenant_id"] == str(TENANT_A)
    assert "r.tenant_id = %(tenant_id)s" in q_raw.sql

    q_rollup = compile_query_range(ast, TENANT_A, start, end, step_seconds=60)
    assert q_rollup.table == "metrics_1m"
    assert "quantile(%(q_param)s)(val) AS val" in q_rollup.sql
    assert "avgMerge(r.avg_val) AS val" in q_rollup.sql
    assert q_rollup.params["q_param"] == 0.95
    assert q_rollup.params["tenant_id"] == str(TENANT_A)
    assert "r.tenant_id = %(tenant_id)s" in q_rollup.sql

    q_instant = compile_query(ast, TENANT_A, end)
    assert "quantile(%(q_param)s)(val) AS val" in q_instant.sql
    assert q_instant.params["q_param"] == 0.95
    assert q_instant.params["tenant_id"] == str(TENANT_A)
    assert "r.tenant_id = %(tenant_id)s" in q_instant.sql


def test_query_range_endpoint_quantile_passes_q_param() -> None:
    rows = [
        ("web-01", 1764928800, 77.4),
        ("web-01", 1764928860, 81.2),
    ]
    client, fake_ch = _make_client(rows=rows)

    resp = client.get(
        "/api/v1/query_range",
        params={
            "query": "quantile by (host_id) (0.95, system.cpu.utilization)",
            "start": "1764928800",
            "end": "1764932400",
            "step": "60",
        },
        headers=_auth_headers(),
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "success"
    assert body["data"]["resultType"] == "matrix"
    assert body["data"]["result"] == [
        {
            "metric": {"host_id": "web-01"},
            "values": [[1764928800.0, "77.4"], [1764928860.0, "81.2"]],
        }
    ]
    assert len(fake_ch.calls) == 1
    sql, params = fake_ch.calls[0]
    assert "quantile(%(q_param)s)" in sql
    assert params["q_param"] == 0.95
    assert params["tenant_id"] == str(TENANT_A)


def test_grafana_form_urlencoded_query_range_and_series() -> None:
    # POST /api/v1/query with form-urlencoded body (Grafana default POST mode)
    client_q, fake_ch_q = _make_client(
        rows=[("system.cpu.utilization", "web-01", {}, 1764928800, 51.25)]
    )
    resp_q = client_q.post(
        "/api/v1/query",
        content="query=system.cpu.utilization%7Bhost_id%3D%22web-01%22%7D&time=1764928800",
        headers={
            **_auth_headers(),
            "Content-Type": "application/x-www-form-urlencoded",
        },
    )
    assert resp_q.status_code == 200
    body_q = resp_q.json()
    assert body_q["status"] == "success"
    assert body_q["data"]["resultType"] == "vector"
    assert body_q["data"]["result"] == [
        {
            "metric": {"__name__": "system.cpu.utilization", "host_id": "web-01"},
            "value": [1764928800.0, "51.25"],
        }
    ]
    assert fake_ch_q.calls[0][1]["tenant_id"] == str(TENANT_A)

    # POST /api/v1/query_range with form-urlencoded body
    client_r, fake_ch_r = _make_client(
        rows=[
            ("system.cpu.utilization", "web-01", {"env": "prod"}, 1764928800, 40.0),
            ("system.cpu.utilization", "web-01", {"env": "prod"}, 1764928860, 45.5),
        ]
    )
    resp_r = client_r.post(
        "/api/v1/query_range",
        content="query=avg_over_time(system.cpu.utilization%5B5m%5D)&start=1764928800&end=1764929100&step=60",
        headers={
            **_auth_headers(),
            "Content-Type": "application/x-www-form-urlencoded",
        },
    )
    assert resp_r.status_code == 200
    body_r = resp_r.json()
    assert body_r["status"] == "success"
    assert body_r["data"]["resultType"] == "matrix"
    assert len(body_r["data"]["result"]) == 1
    assert body_r["data"]["result"][0]["values"] == [[1764928800.0, "40.0"], [1764928860.0, "45.5"]]
    assert fake_ch_r.calls[0][1]["tenant_id"] == str(TENANT_A)

    # POST /api/v1/series with repeated match[] form fields
    client_s, fake_ch_s = _make_client(
        rows=[("system.cpu.utilization", "web-01", {"env": "prod"})]
    )
    resp_s = client_s.post(
        "/api/v1/series",
        content="match%5B%5D=system.cpu.utilization%7Benv%3D%22prod%22%7D",
        headers={
            **_auth_headers(),
            "Content-Type": "application/x-www-form-urlencoded",
        },
    )
    assert resp_s.status_code == 200
    assert resp_s.json() == {
        "status": "success",
        "data": [{"__name__": "system.cpu.utilization", "host_id": "web-01", "env": "prod"}],
    }
    assert fake_ch_s.calls[0][1]["tenant_id"] == str(TENANT_A)


@pytest.mark.parametrize(
    ("path", "body"),
    [
        ("/api/v1/query", "query=system.cpu.utilization"),
        (
            "/api/v1/query_range",
            "query=system.cpu.utilization&start=1764928800&end=1764929100&step=60",
        ),
        ("/api/v1/series", "match%5B%5D=system.cpu.utilization"),
    ],
)
def test_grafana_form_urlencoded_auth_and_bad_data(path: str, body: str) -> None:
    client, _ = _make_client()
    form_headers = {"Content-Type": "application/x-www-form-urlencoded"}

    # Missing Bearer token -> 401
    missing_auth = client.post(path, content=body, headers=form_headers)
    assert missing_auth.status_code in (401, 403)

    # Invalid Bearer token -> 401
    invalid_auth = client.post(
        path,
        content=body,
        headers={**form_headers, "Authorization": "Bearer hb_invalid_token"},
    )
    assert invalid_auth.status_code in (401, 403)


def test_grafana_form_urlencoded_bad_data_envelopes() -> None:
    client, _ = _make_client()
    headers = {
        **_auth_headers(),
        "Content-Type": "application/x-www-form-urlencoded",
    }

    # Missing query on POST /api/v1/query
    r_q = client.post("/api/v1/query", content="time=1764928800", headers=headers)
    assert r_q.status_code == 400
    assert r_q.json()["status"] == "error"
    assert r_q.json()["errorType"] == "bad_data"

    # Missing step on POST /api/v1/query_range
    r_r = client.post(
        "/api/v1/query_range",
        content="query=system.cpu.utilization&start=1764928800&end=1764929100",
        headers=headers,
    )
    assert r_r.status_code == 400
    assert r_r.json()["status"] == "error"
    assert r_r.json()["errorType"] == "bad_data"

    # Invalid selector on POST /api/v1/series
    r_s = client.post(
        "/api/v1/series",
        content="match%5B%5D=metric%7Btenant_id%3D%22other%22%7D",
        headers=headers,
    )
    assert r_s.status_code == 400
    assert r_s.json()["status"] == "error"
    assert r_s.json()["errorType"] == "bad_data"


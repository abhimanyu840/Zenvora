"""Prometheus-aligned PromQL conformance matrix for lexer, parser, compiler, and HTTP API v1."""

from __future__ import annotations

import math
from datetime import UTC, datetime
from typing import Any

import pytest
from api.tests.test_promql import (
    TENANT_A,
    FakeClickHouseClient,  # noqa: F401
    FakeTokenVerifier,  # noqa: F401
    _auth_headers,
    _make_client,
)

from app.promql import (
    AggrExpr,
    CallExpr,
    LabelMatcher,
    PromQLError,
    VectorSelector,
    compile_label_values_query,
    compile_query,
    compile_query_range,
    parse_duration_seconds,
    parse_matchers,
    parse_promql,
    select_rollup_table,
)

START_DT = datetime(2026, 12, 5, 10, 0, tzinfo=UTC)
END_DT = datetime(2026, 12, 5, 11, 0, tzinfo=UTC)


# ---------------------------------------------------------------------------
# 1. Selectors & Label Matchers
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("query", "expected_metric", "expected_matchers"),
    [
        ("up", "up", ()),
        ("up{}", "up", ()),
        ('{__name__="up"}', "up", ()),
        ('{__name__!="up"}', None, (LabelMatcher("__name__", "!=", "up"),)),
        ('{__name__=~"http_.*"}', None, (LabelMatcher("__name__", "=~", "http_.*"),)),
        ('{__name__!~"internal_.*"}', None, (LabelMatcher("__name__", "!~", "internal_.*"),)),
        (
            'http_requests_total{__name__="http_requests_total", host_id="web-01"}',
            "http_requests_total",
            (
                LabelMatcher("__name__", "=", "http_requests_total"),
                LabelMatcher("host_id", "=", "web-01"),
            ),
        ),
        ('metric{env=""}', "metric", (LabelMatcher("env", "=", ""),)),
        (
            r'metric{msg="hello \"world\"", path="C:\\logs\\app.log"}',
            "metric",
            (
                LabelMatcher("msg", "=", 'hello "world"'),
                LabelMatcher("path", "=", r"C:\logs\app.log"),
            ),
        ),
        (
            r'metric{line="a\nb\tc\r"}',
            "metric",
            (LabelMatcher("line", "=", "a\nb\tc\r"),),
        ),
        (
            "metric{env='prod', region!='us-west'}",
            "metric",
            (
                LabelMatcher("env", "=", "prod"),
                LabelMatcher("region", "!=", "us-west"),
            ),
        ),
    ],
)
def test_conformance_selectors_and_matchers(
    query: str,
    expected_metric: str | None,
    expected_matchers: tuple[LabelMatcher, ...],
) -> None:
    ast = parse_promql(query)
    assert isinstance(ast, VectorSelector)
    assert ast.metric_name == expected_metric
    assert ast.matchers == expected_matchers

    compiled = compile_query_range(ast, TENANT_A, START_DT, END_DT, step_seconds=60)
    assert compiled.params["tenant_id"] == str(TENANT_A)
    for matcher in expected_matchers:
        if matcher.name == "__name__":
            col = "m.metric_name"
        elif matcher.name == "host_id":
            col = "m.host_id"
        else:
            col = "m.labels["
        assert col in compiled.sql
        if matcher.op == "=~":
            assert "match(" in compiled.sql
        elif matcher.op == "!~":
            assert "NOT match(" in compiled.sql


def test_conformance_empty_selector_rejected() -> None:
    with pytest.raises(PromQLError):
        parse_promql("{}")


def test_conformance_parse_matchers_rejects_non_vector() -> None:
    with pytest.raises(PromQLError):
        parse_matchers("metric[5m]")
    with pytest.raises(PromQLError):
        parse_matchers("rate(metric[5m])")


# ---------------------------------------------------------------------------
# 2. Durations
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "expected_seconds"),
    [
        ("1s", 1),
        ("30s", 30),
        ("5m", 300),
        ("1h", 3600),
        ("1h30m", 5400),
        ("1h2m3s", 3723),
        ("1d", 86400),
        ("1w", 604800),
        ("1y", 31536000),
        ("60", 60),
        ("120.0", 120),
    ],
)
def test_conformance_durations_valid(raw: str, expected_seconds: int) -> None:
    assert parse_duration_seconds(raw) == expected_seconds


@pytest.mark.parametrize(
    "bad_duration",
    ["", "   ", "0", "0s", "0m", "-5m", "-10", "5q", "10x", "abc", "1h30", "5m 10s"],
)
def test_conformance_durations_invalid(bad_duration: str) -> None:
    with pytest.raises(PromQLError):
        parse_duration_seconds(bad_duration)


@pytest.mark.parametrize("bad_step", [0, -1, -60])
def test_conformance_compile_range_rejects_non_positive_step(bad_step: int) -> None:
    ast = parse_promql("up")
    with pytest.raises(PromQLError):
        compile_query_range(ast, TENANT_A, START_DT, END_DT, step_seconds=bad_step)


# ---------------------------------------------------------------------------
# 3. Range Functions
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("step_seconds", [15, 60, 300, 3600])
def test_conformance_rate_forces_samples_and_clamps_non_negative(step_seconds: int) -> None:
    ast = parse_promql('rate(http_requests_total{service="api"}[5m])')
    assert isinstance(ast, CallExpr)
    compiled = compile_query_range(ast, TENANT_A, START_DT, END_DT, step_seconds=step_seconds)
    assert compiled.table == "metrics_samples"
    assert "FROM metrics_samples AS r" in compiled.sql
    assert "greatest(0.0," in compiled.sql
    assert "(max(r.counter_value) - min(r.counter_value)) / %(range_s)s" in compiled.sql
    assert "(max(r.value) - min(r.value)) / %(range_s)s" in compiled.sql
    assert compiled.params["range_s"] == 300.0
    assert compiled.params["tenant_id"] == str(TENANT_A)


def test_conformance_rate_instant_query_uses_samples_and_clamps() -> None:
    ast = parse_promql("rate(http_requests_total[5m])")
    compiled = compile_query(ast, TENANT_A, END_DT)
    assert compiled.table == "metrics_samples"
    assert "greatest(0.0," in compiled.sql
    assert compiled.params["range_s"] == 300.0
    assert compiled.params["tenant_id"] == str(TENANT_A)


@pytest.mark.parametrize(
    ("step_seconds", "expected_table", "expected_expr"),
    [
        (30, "metrics_samples", "avg(r.value) AS val"),
        (60, "metrics_1m", "avgMerge(r.avg_val) AS val"),
        (300, "metrics_5m", "avgMerge(r.avg_val) AS val"),
        (3600, "metrics_1h", "avgMerge(r.avg_val) AS val"),
    ],
)
def test_conformance_avg_over_time_range_sql(
    step_seconds: int, expected_table: str, expected_expr: str
) -> None:
    ast = parse_promql("avg_over_time(system.cpu.utilization[5m])")
    compiled = compile_query_range(ast, TENANT_A, START_DT, END_DT, step_seconds=step_seconds)
    assert compiled.table == expected_table
    assert expected_expr in compiled.sql
    assert compiled.params["range_s"] == 300.0
    assert compiled.params["tenant_id"] == str(TENANT_A)


def test_conformance_avg_over_time_instant_sql() -> None:
    ast = parse_promql("avg_over_time(system.cpu.utilization[5m])")
    compiled = compile_query(ast, TENANT_A, END_DT)
    assert compiled.table == "metrics_5m"
    assert "avgMerge(r.avg_val) AS val" in compiled.sql
    assert compiled.params["range_s"] == 300.0
    assert compiled.params["tenant_id"] == str(TENANT_A)


# ---------------------------------------------------------------------------
# 4. Aggregations
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("op", ["sum", "avg", "min", "max"])
def test_conformance_aggregations_with_empty_by_clause(op: str) -> None:
    ast = parse_promql(f"{op} by () (system.cpu.utilization)")
    assert isinstance(ast, AggrExpr)
    assert ast.op == op
    assert ast.grouping == ()

    compiled = compile_query_range(ast, TENANT_A, START_DT, END_DT, step_seconds=60)
    assert compiled.is_aggregated is True
    assert compiled.by_labels == ()
    assert compiled.params["tenant_id"] == str(TENANT_A)


@pytest.mark.parametrize("op", ["sum", "avg", "min", "max"])
def test_conformance_aggregations_suffix_by(op: str) -> None:
    ast = parse_promql(f"{op}(system.cpu.utilization) by (host_id, region)")
    assert isinstance(ast, AggrExpr)
    assert ast.op == op
    assert ast.grouping == ("host_id", "region")

    compiled = compile_query_range(ast, TENANT_A, START_DT, END_DT, step_seconds=15)
    assert compiled.table == "metrics_samples"
    assert f"{op}(r.value) AS val" in compiled.sql
    assert compiled.params["by_lbl_1"] == "region"


@pytest.mark.parametrize("op", ["avg", "min", "max"])
def test_conformance_aggregations_rollup_direct_merge(op: str) -> None:
    ast = parse_promql(f"{op} by (host_id) (system.cpu.utilization)")
    compiled = compile_query_range(ast, TENANT_A, START_DT, END_DT, step_seconds=300)
    assert compiled.table == "metrics_5m"
    assert f"{op}Merge(r.{op}_val) AS val" in compiled.sql


def test_conformance_sum_over_rate_uses_subquery() -> None:
    ast = parse_promql("sum by (host_id) (rate(http_requests_total[5m]))")
    compiled = compile_query_range(ast, TENANT_A, START_DT, END_DT, step_seconds=300)
    assert compiled.table == "metrics_samples"
    assert "FROM (SELECT r.series_id" in compiled.sql
    assert "sum(val) AS val" in compiled.sql
    assert "greatest(0.0," in compiled.sql


@pytest.mark.parametrize("bad_q", [0.0, 1.0, -0.01, 1.01, math.nan, math.inf, -math.inf])
def test_conformance_compiler_rejects_invalid_quantile_bounds(bad_q: float) -> None:
    expr = AggrExpr(
        op="quantile",
        grouping=("host_id",),
        expr=VectorSelector(metric_name="cpu"),
        quantile=bad_q,
    )
    with pytest.raises(PromQLError):
        compile_query_range(expr, TENANT_A, START_DT, END_DT, step_seconds=60)


# ---------------------------------------------------------------------------
# 5. Rollup Routing Boundaries
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("step_seconds", "force_raw", "expected"),
    [
        (1, False, "metrics_samples"),
        (59, False, "metrics_samples"),
        (60, False, "metrics_1m"),
        (299, False, "metrics_1m"),
        (300, False, "metrics_5m"),
        (3599, False, "metrics_5m"),
        (3600, False, "metrics_1h"),
        (60, True, "metrics_samples"),
        (300, True, "metrics_samples"),
        (3600, True, "metrics_samples"),
    ],
)
def test_conformance_rollup_routing_boundaries(
    step_seconds: int, force_raw: bool, expected: str
) -> None:
    assert select_rollup_table(step_seconds, force_raw=force_raw) == expected


def test_conformance_instant_bare_selector_forces_raw_table() -> None:
    """compile_query passes force_raw=is_rate or range_s is None (compiler.py:283)."""
    ast = parse_promql("system.cpu.utilization")
    compiled = compile_query(ast, TENANT_A, END_DT)
    assert compiled.table == "metrics_samples"
    assert "argMax(r.value, r.timestamp) AS val" in compiled.sql


# ---------------------------------------------------------------------------
# 6. Edge Cases, Special Float Formatting, Security & 400 bad_data Envelopes
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw_val", "expected_str"),
    [
        (float("nan"), "nan"),
        (float("inf"), "inf"),
        (float("-inf"), "-inf"),
    ],
)
def test_conformance_special_float_lowercase_formatting(
    raw_val: float, expected_str: str
) -> None:
    """api/app/routers/promql.py:114 emits lowercase nan/inf/-inf via str(float(val))."""
    client, _ = _make_client(
        rows=[("system.cpu.utilization", "web-01", {}, 1764928800, raw_val)]
    )
    resp_instant = client.get(
        "/api/v1/query",
        params={"query": "system.cpu.utilization", "time": "1764928800"},
        headers=_auth_headers(),
    )
    assert resp_instant.status_code == 200
    assert resp_instant.json()["data"]["result"][0]["value"][1] == expected_str

    client_range, _ = _make_client(
        rows=[("system.cpu.utilization", "web-01", {}, 1764928800, raw_val)]
    )
    resp_range = client_range.get(
        "/api/v1/query_range",
        params={
            "query": "system.cpu.utilization",
            "start": "1764928800",
            "end": "1764928860",
            "step": "60",
        },
        headers=_auth_headers(),
    )
    assert resp_range.status_code == 200
    assert resp_range.json()["data"]["result"][0]["values"][0][1] == expected_str


def test_conformance_empty_series_responses() -> None:
    client, _ = _make_client(rows=[])

    r_query = client.get(
        "/api/v1/query",
        params={"query": "up", "time": "1764928800"},
        headers=_auth_headers(),
    )
    assert r_query.status_code == 200
    assert r_query.json() == {"status": "success", "data": {"resultType": "vector", "result": []}}

    client2, _ = _make_client(rows=[])
    r_range = client2.get(
        "/api/v1/query_range",
        params={
            "query": "up",
            "start": "1764928800",
            "end": "1764928860",
            "step": "60",
        },
        headers=_auth_headers(),
    )
    assert r_range.status_code == 200
    assert r_range.json() == {"status": "success", "data": {"resultType": "matrix", "result": []}}

    client3, _ = _make_client(rows=[])
    r_series = client3.get("/api/v1/series", headers=_auth_headers())
    assert r_series.status_code == 200
    assert r_series.json() == {"status": "success", "data": []}


@pytest.mark.parametrize(
    "forbidden_query",
    [
        'metric{tenant_id="other"}',
        'metric{tenant_id!="other"}',
        'metric{tenant_id=~".*"}',
        "sum by (tenant_id) (metric)",
        "sum(metric) by (host_id, tenant_id)",
    ],
)
def test_conformance_tenant_id_forbidden(forbidden_query: str) -> None:
    with pytest.raises(PromQLError):
        parse_promql(forbidden_query)

    with pytest.raises(PromQLError):
        compile_label_values_query("tenant_id", [], TENANT_A)


def test_conformance_length_caps_256() -> None:
    ok_name = "a" * 256
    assert parse_promql(ok_name) == VectorSelector(metric_name=ok_name)
    with pytest.raises(PromQLError):
        parse_promql("a" * 257)

    ok_regex = "x" * 256
    assert parse_promql(f'metric{{host_id=~"{ok_regex}"}}')
    with pytest.raises(PromQLError):
        parse_promql(f'metric{{host_id=~"{"x" * 257}"}}')


@pytest.mark.parametrize(
    "redos_pattern",
    [
        "(a+)+",
        "(a*)*",
        "(a{1,5})+",
        "a++",
        "a**",
        "(a+)?+",
        r"(foo)\1",
        r"(?P<x>a)(?P=x)",
    ],
)
def test_conformance_redos_patterns_rejected(redos_pattern: str) -> None:
    client, _ = _make_client()
    resp = client.get(
        "/api/v1/query",
        params={"query": f'metric{{host_id=~"{redos_pattern}"}}'},
        headers=_auth_headers(),
    )
    assert resp.status_code == 400
    body = resp.json()
    assert body["status"] == "error"
    assert body["errorType"] == "bad_data"


@pytest.mark.parametrize(
    "unsupported_query",
    [
        "sum without (host_id) (system.cpu.utilization)",
        "system.cpu.utilization + system.memory.utilization",
        "system.cpu.utilization - 1",
        "system.cpu.utilization * 100",
        "system.cpu.utilization / 2",
        "system.cpu.utilization[5m:1m]",
        "histogram_quantile(0.95, http_request_duration_seconds_bucket)",
        "increase(http_requests_total[5m])",
        "irate(http_requests_total[5m])",
        "count(up)",
    ],
)
def test_conformance_unsupported_constructs_return_400_bad_data(
    unsupported_query: str,
) -> None:
    client, _ = _make_client()
    resp = client.get(
        "/api/v1/query",
        params={"query": unsupported_query},
        headers=_auth_headers(),
    )
    assert resp.status_code == 400
    body = resp.json()
    assert body["status"] == "error"
    assert body["errorType"] == "bad_data"
    assert isinstance(body["error"], str) and body["error"]


@pytest.mark.parametrize(
    ("endpoint", "params"),
    [
        ("/api/v1/query", {}),
        ("/api/v1/query_range", {"query": "up"}),
        ("/api/v1/query_range", {"start": "100", "end": "200", "step": "60"}),
        (
            "/api/v1/query_range",
            {"query": "up", "start": "200", "end": "100", "step": "60"},
        ),
        ("/api/v1/query", {"query": "up", "time": "not-a-timestamp"}),
    ],
)
def test_conformance_missing_or_invalid_http_params_return_400(
    endpoint: str, params: dict[str, Any]
) -> None:
    client, _ = _make_client()
    resp = client.get(endpoint, params=params, headers=_auth_headers())
    assert resp.status_code == 400
    body = resp.json()
    assert body["status"] == "error"
    assert body["errorType"] == "bad_data"

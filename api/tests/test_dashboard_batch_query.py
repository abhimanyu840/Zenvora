"""Unit and security tests for batched dashboard query endpoint & fan-out controls."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.auth import AuthContext, get_current_tenant
from app.dashboard_query import (
    MAX_QUERIES_PER_WIDGET,
    MAX_RATE_WINDOW_SECONDS,
    MAX_SERIES_PER_CHART,
    MAX_WIDGETS_PER_DASHBOARD,
    DashboardBatchQueryRequest,
    DashboardQueryLimitError,
    DashboardStructuredQuery,
    DashboardWidgetQuerySpec,
    QueryMatcher,
    TenantConcurrencyLimiter,
    TenantQueryCache,
    build_promql_from_structured,
    escape_promql_matcher_value,
    execute_dashboard_batch_query,
)
from app.promql import parse_promql
from app.routers import dashboards as dashboards_router


class _FakeQueryResult:
    def __init__(self, rows: list[tuple[Any, ...]]) -> None:
        self.result_rows = rows


class _FakeClickHouseClient:
    def __init__(
        self,
        rows: list[tuple[Any, ...]] | None = None,
        *,
        fail_on_substring: str | None = None,
    ) -> None:
        self.rows = rows if rows is not None else []
        self.fail_on_substring = fail_on_substring
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.closed = False

    def query(self, sql: str, parameters: dict[str, Any] | None = None) -> _FakeQueryResult:
        params = dict(parameters or {})
        self.calls.append((sql, params))
        if self.fail_on_substring and self.fail_on_substring in str(params):
            raise RuntimeError("ClickHouse query failed for target metric")
        return _FakeQueryResult(self.rows)

    def close(self) -> None:
        self.closed = True


def _make_test_app(
    *,
    auth: AuthContext,
    client: _FakeClickHouseClient,
    cache: TenantQueryCache,
    limiter: TenantConcurrencyLimiter,
) -> TestClient:
    app = FastAPI()
    app.include_router(dashboards_router.router)
    app.state.dashboard_query_client = client
    app.state.dashboard_query_cache = cache
    app.state.dashboard_query_limiter = limiter

    async def _override_auth() -> AuthContext:
        return auth

    app.dependency_overrides[get_current_tenant] = _override_auth
    return TestClient(app)


def test_limits_constants() -> None:
    assert MAX_WIDGETS_PER_DASHBOARD == 24
    assert MAX_QUERIES_PER_WIDGET == 4
    assert MAX_SERIES_PER_CHART == 20
    assert MAX_RATE_WINDOW_SECONDS == 6 * 3600


def test_matcher_escaping_round_trips_promql_parser() -> None:
    tricky_value = 'host\\01"prod\nline2\rline3'
    escaped = escape_promql_matcher_value(tricky_value)
    assert "\\\\" in escaped
    assert '\\"' in escaped
    assert "\\n" in escaped
    assert "\\r" in escaped

    expr = build_promql_from_structured(
        DashboardStructuredQuery(
            id="A",
            metric_name="system.cpu.utilization",
            matchers=[QueryMatcher(label="host_id", op="=", value=tricky_value)],
            aggregation="avg",
            by_labels=["host_id"],
        )
    )
    assert "by (host_id)" in expr
    ast = parse_promql(expr)
    # Parsed AST matcher value must match the exact original unescaped string.
    assert ast.expr.matchers[0].value == tricky_value  # type: ignore[union-attr]


def test_rejects_tenant_id_in_matcher_and_grouping() -> None:
    with pytest.raises(ValueError, match="tenant_id"):
        build_promql_from_structured(
            DashboardStructuredQuery(
                metric_name="system.cpu.utilization",
                matchers=[QueryMatcher(label="tenant_id", op="=", value="other-tenant")],
            )
        )

    with pytest.raises(ValueError, match="tenant_id"):
        build_promql_from_structured(
            DashboardStructuredQuery(
                metric_name="system.cpu.utilization",
                aggregation="avg",
                by_labels=["tenant_id"],
            )
        )


def test_dedup_identical_queries_within_batch() -> None:
    tenant_id = uuid4()
    now = datetime.now(UTC)
    client = _FakeClickHouseClient(
        rows=[
            ("system.cpu.utilization", "web-01", {}, int(now.timestamp()), 42.5),
        ]
    )
    cache = TenantQueryCache(ttl_seconds=30.0)
    limiter = TenantConcurrencyLimiter(max_concurrent=4)

    payload = DashboardBatchQueryRequest(
        start=str(int((now - timedelta(minutes=30)).timestamp())),
        end=str(int(now.timestamp())),
        step="60s",
        widgets=[
            DashboardWidgetQuerySpec(
                widget_id="w1",
                queries=[
                    DashboardStructuredQuery(
                        id="A",
                        metric_name="system.cpu.utilization",
                        matchers=[
                            QueryMatcher(label="group", op="=", value="prod"),
                            QueryMatcher(label="host_id", op="=", value="web-01"),
                        ],
                    )
                ],
            ),
            DashboardWidgetQuerySpec(
                widget_id="w2",
                queries=[
                    DashboardStructuredQuery(
                        id="A",
                        metric_name="system.cpu.utilization",
                        matchers=[
                            QueryMatcher(label="host_id", op="=", value="web-01"),
                            QueryMatcher(label="group", op="=", value="prod"),
                        ],
                    )
                ],
            ),
        ],
    )

    resp = asyncio.run(
        execute_dashboard_batch_query(
            payload=payload,
            tenant_id=tenant_id,
            client=client,
            cache=cache,
            limiter=limiter,
        )
    )
    assert resp.status == "ok"
    assert resp.stats["requested_queries"] == 2
    assert resp.stats["unique_queries"] == 1
    assert resp.stats["executed_queries"] == 1
    assert resp.stats["deduped_queries"] == 1
    assert len(client.calls) == 1
    assert client.closed is True


def test_tenant_isolated_cache_keys_cross_tenant_miss() -> None:
    tenant_a = uuid4()
    tenant_b = uuid4()
    now = datetime.now(UTC)
    start_s = str(int((now - timedelta(minutes=30)).timestamp()))
    end_s = str(int(now.timestamp()))
    cache = TenantQueryCache(ttl_seconds=60.0)
    limiter = TenantConcurrencyLimiter(max_concurrent=4)

    def _req() -> DashboardBatchQueryRequest:
        return DashboardBatchQueryRequest(
            start=start_s,
            end=end_s,
            step="60s",
            widgets=[
                DashboardWidgetQuerySpec(
                    widget_id="w1",
                    queries=[
                        DashboardStructuredQuery(
                            id="A",
                            metric_name="system.cpu.utilization",
                            aggregation="avg",
                            by_labels=["host_id"],
                        )
                    ],
                )
            ],
        )

    client_a1 = _FakeClickHouseClient(rows=[("web-a", int(now.timestamp()), 11.0)])
    resp_a1 = asyncio.run(
        execute_dashboard_batch_query(
            payload=_req(),
            tenant_id=tenant_a,
            client=client_a1,
            cache=cache,
            limiter=limiter,
        )
    )
    assert resp_a1.stats["executed_queries"] == 1
    assert resp_a1.stats["cache_hits"] == 0

    # Same tenant hits cache.
    client_a2 = _FakeClickHouseClient(rows=[("should-not-execute", int(now.timestamp()), 99.0)])
    resp_a2 = asyncio.run(
        execute_dashboard_batch_query(
            payload=_req(),
            tenant_id=tenant_a,
            client=client_a2,
            cache=cache,
            limiter=limiter,
        )
    )
    assert resp_a2.stats["executed_queries"] == 0
    assert resp_a2.stats["cache_hits"] == 1
    assert resp_a2.results[0].cache_hits == 1
    assert resp_a2.results[0].series[0].metric == {"host_id": "web-a"}

    # Different tenant MUST miss cache and execute its own tenant-scoped query.
    client_b = _FakeClickHouseClient(rows=[("web-b", int(now.timestamp()), 22.0)])
    resp_b = asyncio.run(
        execute_dashboard_batch_query(
            payload=_req(),
            tenant_id=tenant_b,
            client=client_b,
            cache=cache,
            limiter=limiter,
        )
    )
    assert resp_b.stats["executed_queries"] == 1
    assert resp_b.stats["cache_hits"] == 0
    assert resp_b.results[0].series[0].metric == {"host_id": "web-b"}
    assert client_b.calls[0][1]["tenant_id"] == str(tenant_b)


def test_concurrency_cap_returns_503() -> None:
    tenant_id = uuid4()
    other_tenant = uuid4()
    limiter = TenantConcurrencyLimiter(max_concurrent=1)
    assert limiter.try_acquire(tenant_id) is True

    # Other tenant is unaffected.
    assert limiter.try_acquire(other_tenant) is True
    limiter.release(other_tenant)

    auth = AuthContext(
        tenant_id=tenant_id,
        role="viewer",
        actor_id=uuid4(),
        auth_method="api_token",
    )
    test_client = _make_test_app(
        auth=auth,
        client=_FakeClickHouseClient(),
        cache=TenantQueryCache(),
        limiter=limiter,
    )
    res = test_client.post(
        "/api/v1/dashboards/query",
        json={"widgets": [], "step": "60s"},
    )
    assert res.status_code == 503
    assert res.headers.get("Retry-After") == "1"
    assert "concurrent" in res.json()["detail"]["message"].lower()

    limiter.release(tenant_id)
    assert limiter.in_flight_count(tenant_id) == 0


def test_rate_window_cap_returns_422_with_hint() -> None:
    tenant_id = uuid4()
    now = datetime.now(UTC)
    auth = AuthContext(
        tenant_id=tenant_id,
        role="operator",
        actor_id=uuid4(),
        auth_method="api_token",
    )
    test_client = _make_test_app(
        auth=auth,
        client=_FakeClickHouseClient(),
        cache=TenantQueryCache(),
        limiter=TenantConcurrencyLimiter(),
    )
    res = test_client.post(
        "/api/v1/dashboards/query",
        json={
            "start": str(int((now - timedelta(hours=12)).timestamp())),
            "end": str(int(now.timestamp())),
            "step": "300s",
            "widgets": [
                {
                    "widget_id": "w-rate",
                    "queries": [
                        {
                            "id": "A",
                            "metric_name": "http.requests.total",
                            "func": "rate",
                            "range_window": "5m",
                        }
                    ],
                }
            ],
        },
    )
    assert res.status_code == 422
    detail = res.json()["detail"]
    assert "rate()" in detail["message"]
    assert "6h" in detail["hint"]


def test_widget_query_and_series_hard_caps() -> None:
    tenant_id = uuid4()
    now = datetime.now(UTC)
    cache = TenantQueryCache()
    limiter = TenantConcurrencyLimiter()

    # > 24 widgets rejected with 422
    too_many_widgets = DashboardBatchQueryRequest(
        widgets=[
            DashboardWidgetQuerySpec(widget_id=f"w-{i}", queries=[])
            for i in range(MAX_WIDGETS_PER_DASHBOARD + 1)
        ]
    )
    with pytest.raises(DashboardQueryLimitError) as exc_info:
        asyncio.run(
            execute_dashboard_batch_query(
                payload=too_many_widgets,
                tenant_id=tenant_id,
                client=_FakeClickHouseClient(),
                cache=cache,
                limiter=limiter,
            )
        )
    assert exc_info.value.status_code == 422

    # > 4 queries on a widget yields limit_exceeded envelope while sibling succeeds
    rows_25_hosts = [
        ("system.cpu.utilization", f"host-{i:02d}", {}, int(now.timestamp()), float(i))
        for i in range(25)
    ]
    mixed_payload = DashboardBatchQueryRequest(
        start=str(int((now - timedelta(minutes=15)).timestamp())),
        end=str(int(now.timestamp())),
        step="60s",
        widgets=[
            DashboardWidgetQuerySpec(
                widget_id="w-too-many-queries",
                queries=[
                    DashboardStructuredQuery(id=f"Q{i}", metric_name="system.cpu.utilization")
                    for i in range(MAX_QUERIES_PER_WIDGET + 1)
                ],
            ),
            DashboardWidgetQuerySpec(
                widget_id="w-too-many-series",
                queries=[
                    DashboardStructuredQuery(id="A", metric_name="system.cpu.utilization")
                ],
            ),
        ],
    )
    resp = asyncio.run(
        execute_dashboard_batch_query(
            payload=mixed_payload,
            tenant_id=tenant_id,
            client=_FakeClickHouseClient(rows=rows_25_hosts),
            cache=cache,
            limiter=limiter,
        )
    )
    by_id = {r.widget_id: r for r in resp.results}
    assert by_id["w-too-many-queries"].status == "limit_exceeded"
    assert by_id["w-too-many-series"].status == "ok"
    assert by_id["w-too-many-series"].total_series == 25
    assert by_id["w-too-many-series"].truncated_series is True
    assert len(by_id["w-too-many-series"].series) == MAX_SERIES_PER_CHART
    assert by_id["w-too-many-series"].hint is not None


def test_partial_widget_errors_and_disabled_widget() -> None:
    tenant_id = uuid4()
    now = datetime.now(UTC)
    client = _FakeClickHouseClient(
        rows=[("web-01", int(now.timestamp()), 50.0)],
        fail_on_substring="broken.metric",
    )
    payload = DashboardBatchQueryRequest(
        start=str(int((now - timedelta(minutes=15)).timestamp())),
        end=str(int(now.timestamp())),
        step="60s",
        widgets=[
            DashboardWidgetQuerySpec(
                widget_id="w-ok",
                queries=[
                    DashboardStructuredQuery(
                        id="A",
                        metric_name="system.cpu.utilization",
                        aggregation="avg",
                        by_labels=["host_id"],
                    )
                ],
            ),
            DashboardWidgetQuerySpec(
                widget_id="w-err",
                queries=[
                    DashboardStructuredQuery(id="A", metric_name="broken.metric")
                ],
            ),
            DashboardWidgetQuerySpec(
                widget_id="w-disabled",
                queries=[
                    DashboardStructuredQuery(
                        id="A",
                        metric_name="system.cpu.utilization",
                        disabled=True,
                    )
                ],
            ),
        ],
    )
    resp = asyncio.run(
        execute_dashboard_batch_query(
            payload=payload,
            tenant_id=tenant_id,
            client=client,
            cache=TenantQueryCache(),
            limiter=TenantConcurrencyLimiter(),
        )
    )
    assert resp.status == "partial"
    by_id = {r.widget_id: r for r in resp.results}
    assert by_id["w-ok"].status == "ok"
    assert len(by_id["w-ok"].series) == 1
    assert by_id["w-err"].status == "error"
    assert len(by_id["w-err"].errors) == 1
    assert by_id["w-disabled"].status == "disabled"

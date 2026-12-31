"""Phase 61 tests for time_shift, include_band, formula execution, and cache key isolation."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.dashboard_query import (
    TIME_SHIFT_OFFSETS_SECONDS,
    DashboardBatchQueryRequest,
    DashboardStructuredQuery,
    DashboardWidgetQuerySpec,
    TenantConcurrencyLimiter,
    TenantQueryCache,
    execute_dashboard_batch_query,
)


class _FakeQueryResult:
    def __init__(self, rows: list[tuple[Any, ...]]) -> None:
        self.result_rows = rows


class _RecordingClickHouseClient:
    def __init__(self, handler: Any) -> None:
        self._handler = handler
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.closed = False

    def query(self, sql: str, parameters: dict[str, Any] | None = None) -> _FakeQueryResult:
        params = dict(parameters or {})
        self.calls.append((sql, params))
        return _FakeQueryResult(self._handler(sql, params))

    def close(self) -> None:
        self.closed = True


def test_time_shift_allowlist_validation() -> None:
    assert TIME_SHIFT_OFFSETS_SECONDS == {"1h": 3600, "1d": 86400, "7d": 604800}
    for valid in ("1h", "1d", "7d", None):
        q = DashboardStructuredQuery(id="A", metric_name="system.cpu.utilization", time_shift=valid)
        assert q.time_shift == valid

    for bad in ("2h", "30m", "1w", "-1d", "1h; DROP TABLE metrics"):
        with pytest.raises(ValidationError):
            DashboardStructuredQuery(id="A", metric_name="system.cpu.utilization", time_shift=bad)  # type: ignore[arg-type]


def test_time_shift_queries_previous_utc_window_and_shifts_timestamps_forward() -> None:
    tenant_id = uuid4()
    end_dt = datetime(2026, 12, 30, 12, 0, 0, tzinfo=UTC)
    start_dt = end_dt - timedelta(minutes=30)
    offset_s = TIME_SHIFT_OFFSETS_SECONDS["1h"]
    shifted_ts = int((end_dt - timedelta(seconds=offset_s)).timestamp())

    client = _RecordingClickHouseClient(
        lambda _sql, _params: [("web-01", shifted_ts, 42.0)]
    )
    payload = DashboardBatchQueryRequest(
        start=str(int(start_dt.timestamp())),
        end=str(int(end_dt.timestamp())),
        step="60s",
        widgets=[
            DashboardWidgetQuerySpec(
                widget_id="w-shift",
                queries=[
                    DashboardStructuredQuery(
                        id="A",
                        metric_name="system.cpu.utilization",
                        aggregation="avg",
                        by_labels=["host_id"],
                        time_shift="1h",
                    )
                ],
            )
        ],
    )

    resp = asyncio.run(
        execute_dashboard_batch_query(
            payload=payload,
            tenant_id=tenant_id,
            client=client,
            cache=TenantQueryCache(ttl_seconds=60.0),
            limiter=TenantConcurrencyLimiter(),
        )
    )
    assert resp.status == "ok"
    assert len(client.calls) == 1
    params = client.calls[0][1]
    assert params["start"] == start_dt - timedelta(seconds=offset_s)
    assert params["end"] == end_dt - timedelta(seconds=offset_s)

    series = resp.results[0].series
    assert len(series) == 1
    assert series[0].compare_offset == "1h"
    assert series[0].values == [[float(shifted_ts + offset_s), "42.0"]]


def test_include_band_returns_min_and_max_metadata_and_separate_cache_key() -> None:
    tenant_id = uuid4()
    end_dt = datetime(2026, 12, 30, 12, 0, 0, tzinfo=UTC)
    start_dt = end_dt - timedelta(minutes=15)
    ts = int(end_dt.timestamp())

    def _handler(sql: str, _params: dict[str, Any]) -> list[tuple[Any, ...]]:
        if "min(" in sql or "minMerge(" in sql:
            return [("web-01", ts, 10.0)]
        if "max(" in sql or "maxMerge(" in sql:
            return [("web-01", ts, 90.0)]
        return [("web-01", ts, 50.0)]

    cache = TenantQueryCache(ttl_seconds=60.0)
    limiter = TenantConcurrencyLimiter()

    # Run banded query first.
    client1 = _RecordingClickHouseClient(_handler)
    req_band = DashboardBatchQueryRequest(
        start=str(int(start_dt.timestamp())),
        end=str(int(end_dt.timestamp())),
        step="60s",
        widgets=[
            DashboardWidgetQuerySpec(
                widget_id="w-band",
                queries=[
                    DashboardStructuredQuery(
                        id="A",
                        metric_name="system.cpu.utilization",
                        aggregation="avg",
                        by_labels=["host_id"],
                        include_band=True,
                    )
                ],
            )
        ],
    )
    resp_band = asyncio.run(
        execute_dashboard_batch_query(
            payload=req_band,
            tenant_id=tenant_id,
            client=client1,
            cache=cache,
            limiter=limiter,
        )
    )
    assert resp_band.status == "ok"
    assert resp_band.stats["executed_queries"] == 3  # main + min + max
    roles = [(s.band_role, s.values[0][1]) for s in resp_band.results[0].series]
    assert roles == [(None, "50.0"), ("min", "10.0"), ("max", "90.0")]

    # Normal query (include_band=False) REUSES the cached base series from banded query.
    client2 = _RecordingClickHouseClient(_handler)
    req_normal = DashboardBatchQueryRequest(
        start=str(int(start_dt.timestamp())),
        end=str(int(end_dt.timestamp())),
        step="60s",
        widgets=[
            DashboardWidgetQuerySpec(
                widget_id="w-normal",
                queries=[
                    DashboardStructuredQuery(
                        id="A",
                        metric_name="system.cpu.utilization",
                        aggregation="avg",
                        by_labels=["host_id"],
                        include_band=False,
                    )
                ],
            )
        ],
    )
    resp_normal = asyncio.run(
        execute_dashboard_batch_query(
            payload=req_normal,
            tenant_id=tenant_id,
            client=client2,
            cache=cache,
            limiter=limiter,
        )
    )
    assert resp_normal.stats["cache_hits"] == 1
    assert resp_normal.stats["executed_queries"] == 0
    assert len(resp_normal.results[0].series) == 1
    assert resp_normal.results[0].series[0].band_role is None


def test_formula_execution_and_forward_ref_rejection_in_batch() -> None:
    tenant_id = uuid4()
    end_dt = datetime(2026, 12, 30, 12, 0, 0, tzinfo=UTC)
    start_dt = end_dt - timedelta(minutes=15)
    ts = int(end_dt.timestamp())

    def _handler(_sql: str, params: dict[str, Any]) -> list[tuple[Any, ...]]:
        if params.get("p_metric") == "http.errors":
            return [("web-01", ts, 5.0)]
        return [("web-01", ts, 100.0)]

    client = _RecordingClickHouseClient(_handler)
    payload = DashboardBatchQueryRequest(
        start=str(int(start_dt.timestamp())),
        end=str(int(end_dt.timestamp())),
        step="60s",
        widgets=[
            DashboardWidgetQuerySpec(
                widget_id="w-formula-ok",
                queries=[
                    DashboardStructuredQuery(
                        id="A",
                        metric_name="http.errors",
                        aggregation="avg",
                        by_labels=["host_id"],
                    ),
                    DashboardStructuredQuery(
                        id="B",
                        metric_name="http.requests",
                        aggregation="avg",
                        by_labels=["host_id"],
                    ),
                    DashboardStructuredQuery(
                        id="C",
                        formula="(A / B) * 100",
                    ),
                ],
            ),
            DashboardWidgetQuerySpec(
                widget_id="w-formula-forward",
                queries=[
                    DashboardStructuredQuery(
                        id="A",
                        formula="B * 2",
                    ),
                    DashboardStructuredQuery(
                        id="B",
                        metric_name="http.requests",
                        aggregation="avg",
                        by_labels=["host_id"],
                    ),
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
    by_id = {r.widget_id: r for r in resp.results}
    ok_widget = by_id["w-formula-ok"]
    assert ok_widget.status == "ok"
    formula_series = [s for s in ok_widget.series if s.query_id == "C"]
    assert len(formula_series) == 1
    assert formula_series[0].values == [[float(ts), "5.0"]]

    fwd_widget = by_id["w-formula-forward"]
    assert fwd_widget.status == "partial"
    assert any("FORWARD_REFERENCE" in err for err in fwd_widget.errors)


def test_cache_key_separates_shifted_and_normal_and_tenants() -> None:
    tenant_a = uuid4()
    tenant_b = uuid4()
    start_dt = datetime(2026, 12, 30, 11, 0, 0, tzinfo=UTC)
    end_dt = datetime(2026, 12, 30, 12, 0, 0, tzinfo=UTC)

    k_norm = TenantQueryCache.build_key(tenant_a, "m", start_dt, end_dt, 60)
    k_shift_1h = TenantQueryCache.build_key(tenant_a, "m", start_dt, end_dt, 60, time_shift="1h")
    k_shift_1d = TenantQueryCache.build_key(tenant_a, "m", start_dt, end_dt, 60, time_shift="1d")
    k_tenant_b = TenantQueryCache.build_key(tenant_b, "m", start_dt, end_dt, 60)

    assert len(k_norm) == 6
    assert len({k_norm, k_shift_1h, k_shift_1d, k_tenant_b}) == 4


def test_include_band_enforces_effective_subquery_limit() -> None:
    tenant_id = uuid4()
    end_dt = datetime(2026, 12, 30, 12, 0, 0, tzinfo=UTC)
    start_dt = end_dt - timedelta(minutes=15)
    client = _RecordingClickHouseClient(lambda _sql, _params: [])
    req = DashboardBatchQueryRequest(
        start=str(int(start_dt.timestamp())),
        end=str(int(end_dt.timestamp())),
        step="60s",
        widgets=[
            DashboardWidgetQuerySpec(
                widget_id="w-too-many-bands",
                queries=[
                    DashboardStructuredQuery(
                        id="A",
                        metric_name="system.cpu.utilization",
                        include_band=True,
                    ),
                    DashboardStructuredQuery(
                        id="B",
                        metric_name="system.mem.utilization",
                        include_band=True,
                    ),
                ],
            )
        ],
    )
    resp = asyncio.run(
        execute_dashboard_batch_query(
            payload=req,
            tenant_id=tenant_id,
            client=client,
            cache=TenantQueryCache(),
            limiter=TenantConcurrencyLimiter(),
        )
    )
    assert resp.results[0].status == "limit_exceeded"
    assert len(client.calls) == 0


def test_series_cap_preserves_formula_and_primary_over_aux() -> None:
    tenant_id = uuid4()
    end_dt = datetime(2026, 12, 30, 12, 0, 0, tzinfo=UTC)
    start_dt = end_dt - timedelta(minutes=15)
    ts = int(end_dt.timestamp())

    def _handler(sql: str, _params: dict[str, Any]) -> list[tuple[Any, ...]]:
        if "min(" in sql or "minMerge(" in sql:
            return [("web-01", ts, 10.0), ("web-02", ts, 15.0)]
        if "max(" in sql or "maxMerge(" in sql:
            return [("web-01", ts, 90.0), ("web-02", ts, 95.0)]
        return [("web-01", ts, 50.0), ("web-02", ts, 60.0)]

    client = _RecordingClickHouseClient(_handler)
    req = DashboardBatchQueryRequest(
        start=str(int(start_dt.timestamp())),
        end=str(int(end_dt.timestamp())),
        step="60s",
        widgets=[
            DashboardWidgetQuerySpec(
                widget_id="w-cap",
                top_n=3,
                queries=[
                    DashboardStructuredQuery(
                        id="A",
                        metric_name="system.cpu.utilization",
                        aggregation="avg",
                        by_labels=["host_id"],
                        include_band=True,
                    ),
                    DashboardStructuredQuery(id="B", formula="A * 2"),
                ],
            )
        ],
    )
    resp = asyncio.run(
        execute_dashboard_batch_query(
            payload=req,
            tenant_id=tenant_id,
            client=client,
            cache=TenantQueryCache(),
            limiter=TenantConcurrencyLimiter(),
        )
    )
    res = resp.results[0]
    assert res.truncated_series is True
    assert len(res.series) == 3
    # Formula series B (2 series) + 1 primary base series kept ahead of min/max band overlays.
    assert sum(1 for s in res.series if s.query_id == "B") == 2
    assert sum(1 for s in res.series if s.query_id == "A" and s.band_role is None) == 1
    assert sum(1 for s in res.series if s.band_role is not None) == 0

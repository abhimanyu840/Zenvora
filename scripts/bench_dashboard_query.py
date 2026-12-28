"""In-process synthetic micro-benchmark for Phase 60 Fleet Overview batch queries.

Compares:
  1. Unbatched per-widget fan-out (every metric widget issues its own query, no dedup/cache)
  2. Batched query (`execute_dashboard_batch_query`) — cold cache (dedup active)
  3. Batched query (`execute_dashboard_batch_query`) — warm cache (15s TTL hit)

Uses an in-process ClickHouse stub returning synthetic series for 100 and 1,000 hosts.
This does NOT measure live ClickHouse/PostgreSQL I/O or network concurrency.
"""

from __future__ import annotations

import asyncio
import math
import os
import platform
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

from app.dashboard_query import (
    DashboardBatchQueryRequest,
    DashboardStructuredQuery,
    DashboardWidgetQuerySpec,
    TenantConcurrencyLimiter,
    TenantQueryCache,
    execute_dashboard_batch_query,
)
from app.routers.dashboards import DASHBOARD_TEMPLATES


@dataclass
class _StubResult:
    result_rows: list[tuple[Any, ...]]
    column_names: list[str]


class _SyntheticClickHouseStub:
    """In-process ClickHouse stub returning synthetic host time-series rows."""

    def __init__(self, host_count: int, points_per_host: int = 12) -> None:
        self.host_count = host_count
        self.points_per_host = points_per_host
        self.query_calls = 0
        self.rows_returned = 0
        now_ts = int(datetime.now(UTC).timestamp()) // 60 * 60
        self._timestamps = [now_ts - (points_per_host - 1 - i) * 60 for i in range(points_per_host)]
        self._hosts = [f"srv-{i:04d}" for i in range(host_count)]

    def query(self, sql: str, parameters: dict[str, Any] | None = None) -> _StubResult:
        self.query_calls += 1
        rows: list[tuple[Any, ...]] = []
        grouped_by_host = "GROUP BY" in sql and "host_id" in sql
        if grouped_by_host:
            for idx, host in enumerate(self._hosts):
                base = 20.0 + (idx % 70)
                for p_idx, ts in enumerate(self._timestamps):
                    val = round(base + (p_idx % 5) * 1.2, 2)
                    rows.append((host, ts, val))
        else:
            for p_idx, ts in enumerate(self._timestamps):
                rows.append((ts, round(42.5 + p_idx * 0.4, 2)))
        self.rows_returned += len(rows)
        return _StubResult(
            result_rows=rows,
            column_names=["host_id", "ts", "value"] if grouped_by_host else ["ts", "value"],
        )

    def close(self) -> None:
        return None


def _percentile(samples_ms: list[float], p: float) -> float:
    if not samples_ms:
        return 0.0
    ordered = sorted(samples_ms)
    idx = min(len(ordered) - 1, max(0, math.ceil(p * len(ordered)) - 1))
    return ordered[idx]


def _build_fleet_overview_request() -> DashboardBatchQueryRequest:
    fleet = next(t for t in DASHBOARD_TEMPLATES if t.key == "fleet_overview")
    specs: list[DashboardWidgetQuerySpec] = []
    for w in fleet.widgets:
        cfg = w.config
        if w.type == "chart" or (w.type == "number" and cfg.get("kpiKey") == "metric_latest"):
            raw_queries = cfg.get("queries")
            if isinstance(raw_queries, list) and raw_queries:
                q_specs = [
                    DashboardStructuredQuery(
                        id=str(q.get("id", "A")),
                        metric_name=str(q["metricName"]),
                        aggregation=q.get("aggregation"),
                        by_labels=["host_id"] if q.get("splitBy") == "host_id" else [],
                    )
                    for q in raw_queries
                ]
            else:
                q_specs = [
                    DashboardStructuredQuery(
                        id="A",
                        metric_name=str(cfg["metricName"]),
                        aggregation=cfg.get("aggregation"),
                        by_labels=["host_id"] if cfg.get("splitBy") == "host_id" else [],
                    )
                ]
            top_n = cfg.get("topN", {}).get("n") if isinstance(cfg.get("topN"), dict) else None
            specs.append(DashboardWidgetQuerySpec(widget_id=w.id, queries=q_specs, top_n=top_n))
    now_sec = int(datetime.now(UTC).timestamp())
    return DashboardBatchQueryRequest(
        widgets=specs,
        start=str(now_sec - 3600),
        end=str(now_sec),
        step="60s",
    )


def _read_total_ram_gib() -> str:
    meminfo = Path("/proc/meminfo")
    if not meminfo.exists():
        return "unknown"
    for line in meminfo.read_text(encoding="utf-8").splitlines():
        if line.startswith("MemTotal:"):
            kb = int(line.split()[1])
            return f"{kb / (1024 * 1024):.1f} GiB"
    return "unknown"


async def _run_scenario(host_count: int, iterations: int = 20) -> dict[str, Any]:
    req = _build_fleet_overview_request()
    tenant_id = uuid4()
    total_widget_queries = sum(len(w.queries) for w in req.widgets)

    # 1. Unbatched baseline (no dedup, no cache — each widget query hits ClickHouse separately).
    unbatched_ms: list[float] = []
    unbatched_calls = 0
    for _ in range(iterations):
        stub = _SyntheticClickHouseStub(host_count=host_count)
        t0 = time.perf_counter()
        for w in req.widgets:
            single = DashboardBatchQueryRequest(
                widgets=[w], start=req.start, end=req.end, step=req.step
            )
            await execute_dashboard_batch_query(
                tenant_id=tenant_id,
                payload=single,
                client=stub,
                cache=TenantQueryCache(ttl_seconds=0.0),
                limiter=TenantConcurrencyLimiter(max_concurrent=16),
            )
        unbatched_ms.append((time.perf_counter() - t0) * 1000.0)
        unbatched_calls = stub.query_calls

    # 2. Batched cold cache (deduplication active, fresh cache per iteration).
    cold_ms: list[float] = []
    cold_stats: dict[str, int] = {}
    cold_calls = 0
    for _ in range(iterations):
        stub = _SyntheticClickHouseStub(host_count=host_count)
        t0 = time.perf_counter()
        resp = await execute_dashboard_batch_query(
            tenant_id=tenant_id,
            payload=req,
            client=stub,
            cache=TenantQueryCache(ttl_seconds=15.0),
            limiter=TenantConcurrencyLimiter(max_concurrent=16),
        )
        assert resp.status == "ok", f"Expected ok status in cold batch, got {resp.status}: {[r.errors for r in resp.results]}"
        cold_ms.append((time.perf_counter() - t0) * 1000.0)
        cold_stats = resp.stats
        cold_calls = stub.query_calls

    # 3. Batched warm cache (primed once, then measured across iterations).
    warm_cache = TenantQueryCache(ttl_seconds=60.0)
    warm_stub = _SyntheticClickHouseStub(host_count=host_count)
    await execute_dashboard_batch_query(
        tenant_id=tenant_id,
        payload=req,
        client=warm_stub,
        cache=warm_cache,
        limiter=TenantConcurrencyLimiter(max_concurrent=16),
    )
    warm_stub.query_calls = 0
    warm_ms: list[float] = []
    warm_stats: dict[str, int] = {}
    for _ in range(iterations):
        t0 = time.perf_counter()
        resp = await execute_dashboard_batch_query(
            tenant_id=tenant_id,
            payload=req,
            client=warm_stub,
            cache=warm_cache,
            limiter=TenantConcurrencyLimiter(max_concurrent=16),
        )
        assert resp.status == "ok", f"Expected ok status in warm batch, got {resp.status}: {[r.errors for r in resp.results]}"
        warm_ms.append((time.perf_counter() - t0) * 1000.0)
        warm_stats = resp.stats
    warm_calls = warm_stub.query_calls

    return {
        "host_count": host_count,
        "widget_count": len(req.widgets),
        "requested_queries": total_widget_queries,
        "unbatched_calls": unbatched_calls,
        "unbatched_p50_ms": _percentile(unbatched_ms, 0.50),
        "unbatched_p95_ms": _percentile(unbatched_ms, 0.95),
        "cold_calls": cold_calls,
        "cold_stats": cold_stats,
        "cold_p50_ms": _percentile(cold_ms, 0.50),
        "cold_p95_ms": _percentile(cold_ms, 0.95),
        "warm_calls": warm_calls,
        "warm_stats": warm_stats,
        "warm_p50_ms": _percentile(warm_ms, 0.50),
        "warm_p95_ms": _percentile(warm_ms, 0.95),
    }


async def main() -> None:
    uname = platform.uname()
    print(f"Hardware: {uname.system} {uname.release} ({uname.machine}), CPUs={os.cpu_count()}, RAM={_read_total_ram_gib()}")
    print(f"Python: {platform.python_version()}")
    for host_count in (100, 1000):
        res = await _run_scenario(host_count=host_count, iterations=20)
        print(
            f"hosts={res['host_count']} widgets={res['widget_count']} req_q={res['requested_queries']} | "
            f"unbatched calls={res['unbatched_calls']} p50={res['unbatched_p50_ms']:.2f}ms p95={res['unbatched_p95_ms']:.2f}ms | "
            f"batched_cold calls={res['cold_calls']} dedup={res['cold_stats'].get('deduped_queries')} p50={res['cold_p50_ms']:.2f}ms p95={res['cold_p95_ms']:.2f}ms | "
            f"batched_warm calls={res['warm_calls']} cache_hits={res['warm_stats'].get('cache_hits')} p50={res['warm_p50_ms']:.2f}ms p95={res['warm_p95_ms']:.2f}ms"
        )


if __name__ == "__main__":
    asyncio.run(main())

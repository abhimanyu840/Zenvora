"""ClickHouse telemetry storage abstraction and parameterized queries."""

from __future__ import annotations

import asyncio
import logging
import math
import threading
import time
from datetime import UTC, datetime, timedelta
from typing import Any, Literal, Protocol
from uuid import UUID

import clickhouse_connect
from clickhouse_connect.driver.exceptions import DatabaseError as ClickHouseDatabaseError
from clickhouse_connect.driver.httputil import get_pool_manager
from fastapi import Depends, HTTPException, status
from prometheus_client import REGISTRY, Counter, Histogram
from pydantic import BaseModel, Field

from app.config import Settings, get_settings

logger = logging.getLogger("zenvora.storage")
SLOW_QUERY_THRESHOLD_SECONDS = 0.5


def _get_or_create_histogram(
    name: str, documentation: str, labelnames: tuple[str, ...]
) -> Histogram:
    existing = getattr(REGISTRY, "_names_to_collectors", {}).get(name)
    if isinstance(existing, Histogram):
        return existing
    return Histogram(name, documentation, labelnames=labelnames)


def _get_or_create_counter(name: str, documentation: str, labelnames: tuple[str, ...]) -> Counter:
    existing = getattr(REGISTRY, "_names_to_collectors", {}).get(name)
    if isinstance(existing, Counter):
        return existing
    return Counter(name, documentation, labelnames=labelnames)


CH_QUERY_DURATION_SECONDS = _get_or_create_histogram(
    "zenvora_clickhouse_query_duration_seconds",
    "ClickHouse query execution duration in seconds",
    ("operation",),
)
CH_SLOW_QUERIES_TOTAL = _get_or_create_counter(
    "zenvora_clickhouse_slow_queries_total",
    "Total ClickHouse queries exceeding slow query threshold",
    ("operation",),
)

_QUERY_SERIES_SQL = """
SELECT
    s.timestamp,
    s.value,
    m.host_id,
    m.metric_name,
    m.unit
FROM metrics_samples AS s
INNER JOIN metrics_series AS m FINAL
    ON s.tenant_id = m.tenant_id AND s.series_id = m.series_id
WHERE s.tenant_id = %(tenant_id)s
  AND m.metric_name = %(metric_name)s
  AND s.timestamp >= %(since)s
ORDER BY s.timestamp ASC
"""

_QUERY_SERIES_BY_HOST_SQL = """
SELECT
    s.timestamp,
    s.value,
    m.host_id,
    m.metric_name,
    m.unit
FROM metrics_samples AS s
INNER JOIN metrics_series AS m FINAL
    ON s.tenant_id = m.tenant_id AND s.series_id = m.series_id
WHERE s.tenant_id = %(tenant_id)s
  AND m.metric_name = %(metric_name)s
  AND m.host_id = %(host_id)s
  AND s.timestamp >= %(since)s
ORDER BY s.timestamp ASC
"""

_QUERY_SAMPLES_SINCE_SQL = """
SELECT
    s.timestamp,
    s.value,
    m.host_id,
    m.metric_name,
    m.unit
FROM metrics_samples AS s
INNER JOIN metrics_series AS m FINAL
    ON s.tenant_id = m.tenant_id AND s.series_id = m.series_id
WHERE s.tenant_id = %(tenant_id)s
  AND m.metric_name = %(metric_name)s
  AND s.timestamp > %(since)s
ORDER BY s.timestamp ASC
"""

_QUERY_SAMPLES_SINCE_BY_HOST_SQL = """
SELECT
    s.timestamp,
    s.value,
    m.host_id,
    m.metric_name,
    m.unit
FROM metrics_samples AS s
INNER JOIN metrics_series AS m FINAL
    ON s.tenant_id = m.tenant_id AND s.series_id = m.series_id
WHERE s.tenant_id = %(tenant_id)s
  AND m.metric_name = %(metric_name)s
  AND m.host_id = %(host_id)s
  AND s.timestamp > %(since)s
ORDER BY s.timestamp ASC
"""

_QUERY_HOSTS_SQL = """
SELECT
    m.host_id,
    greatest(max(m.updated_at), max(s.last_sample_ts)) AS last_seen,
    countDistinct(m.series_id) AS series_count,
    any(m.labels['source']) AS raw_source
FROM metrics_series AS m FINAL
LEFT JOIN (
    SELECT
        series_id,
        max(timestamp) AS last_sample_ts
    FROM metrics_samples
    WHERE tenant_id = %(tenant_id)s
      AND timestamp >= %(since)s
    GROUP BY series_id
) AS s ON m.series_id = s.series_id
WHERE m.tenant_id = %(tenant_id)s
GROUP BY m.host_id
HAVING last_seen >= %(since)s
ORDER BY m.host_id ASC
"""

_QUERY_HOST_MPS_SQL = """
SELECT
    m.host_id,
    count() / 60.0 AS mps
FROM metrics_samples AS s
INNER JOIN metrics_series AS m FINAL
    ON s.tenant_id = m.tenant_id AND s.series_id = m.series_id
WHERE s.tenant_id = %(tenant_id)s
  AND m.tenant_id = %(tenant_id)s
  AND s.timestamp >= now64(3) - INTERVAL 60 SECOND
GROUP BY m.host_id
"""

_QUERY_HOST_RESOURCE_GAUGES_SQL = """
SELECT
    m.host_id,
    m.metric_name,
    argMax(s.value, s.timestamp) AS latest_value
FROM metrics_samples AS s
INNER JOIN metrics_series AS m FINAL
    ON s.tenant_id = m.tenant_id AND s.series_id = m.series_id
WHERE s.tenant_id = %(tenant_id)s
  AND m.tenant_id = %(tenant_id)s
  AND s.timestamp >= now64(3) - INTERVAL 15 MINUTE
  AND m.metric_name IN (
      'system.cpu.utilization',
      'system.memory.utilization',
      'system.disk.utilization',
      'system.filesystem.utilization'
  )
GROUP BY m.host_id, m.metric_name
"""

_GAUGE_METRIC_MAP: dict[str, str] = {
    "system.cpu.utilization": "cpu_pct",
    "system.memory.utilization": "memory_pct",
    "system.disk.utilization": "disk_pct",
    "system.filesystem.utilization": "disk_pct",
}


class MetricPoint(BaseModel):
    timestamp: datetime
    value: float
    host_id: str
    metric_name: str
    unit: str


class LogEntry(BaseModel):
    timestamp: datetime
    host_id: str
    severity: str
    source: str
    body: str
    attributes: dict[str, str]
    pii_redacted: bool = False
    attributes_redacted: bool = False
    redaction_counts: dict[str, int] = Field(default_factory=dict)


class LogSummary(BaseModel):
    total: int = 0
    errors: int = 0
    warns: int = 0
    distinct_hosts: int = 0
    distinct_sources: int = 0


class LogHistogramBucket(BaseModel):
    bucket: datetime
    fatal: int = 0
    error: int = 0
    warn: int = 0
    info: int = 0
    debug: int = 0
    trace: int = 0


class LogFacets(BaseModel):
    hosts: list[str] = Field(default_factory=list)
    sources: list[str] = Field(default_factory=list)
    services: list[str] = Field(default_factory=list)


class LogQueryResult(BaseModel):
    logs: list[LogEntry] = Field(default_factory=list)
    summary: LogSummary = Field(default_factory=LogSummary)
    has_any_logs: bool = False
    facets: LogFacets = Field(default_factory=LogFacets)
    histogram: list[LogHistogramBucket] = Field(default_factory=list)
    truncated: bool = False


class TraceSummary(BaseModel):
    trace_id: str
    root_service: str
    root_span_name: str
    start_time: datetime
    duration_ms: float
    span_count: int
    error_count: int
    status_code: str


class TraceSpan(BaseModel):
    trace_id: str
    span_id: str
    parent_span_id: str = ""
    service_name: str
    span_name: str
    span_kind: str
    start_time: datetime
    end_time: datetime
    duration_ns: int
    duration_ms: float
    status_code: str
    status_message: str = ""
    resource_attrs: dict[str, str] = Field(default_factory=dict)
    span_attrs: dict[str, str] = Field(default_factory=dict)
    events_json: str = "[]"
    pii_redacted: bool = False
    redaction_counts: dict[str, int] = Field(default_factory=dict)


class TraceListResult(BaseModel):
    items: list[TraceSummary] = Field(default_factory=list)
    total: int = 0


HostStatus = Literal["online", "stale", "offline"]


def _compute_host_status(last_seen: datetime, now: datetime | None = None) -> HostStatus:
    ref = now or datetime.now(UTC)
    if ref.tzinfo is None:
        ref = ref.replace(tzinfo=UTC)
    seen = last_seen.replace(tzinfo=UTC) if last_seen.tzinfo is None else last_seen
    age = ref - seen
    if age <= timedelta(minutes=2):
        return "online"
    if age <= timedelta(minutes=15):
        return "stale"
    return "offline"


class HostSummary(BaseModel):
    host_id: str
    last_seen: datetime
    series_count: int
    status: HostStatus = "offline"
    metrics_per_sec: float = 0.0
    source: str = "agent"
    hostname: str | None = None
    ip_address: str | None = None
    host_type: Literal["server", "network_device", "database", "container_host"] = "server"
    os: str | None = None
    cpu_pct: float | None = None
    memory_pct: float | None = None
    disk_pct: float | None = None
    agent_version: str | None = None
    tags: dict[str, str] = Field(default_factory=dict)
    group: str | None = None
    owner: str | None = None
    open_problems: int = 0
    maintenance_until: datetime | None = None
    maintenance_reason: str | None = None


class TelemetryStorage(Protocol):
    async def query_series(
        self,
        tenant_id: UUID,
        metric_name: str,
        host_id: str | None,
        window_minutes: int,
    ) -> list[MetricPoint]: ...

    async def query_samples_since(
        self,
        tenant_id: UUID,
        metric_name: str,
        host_id: str | None,
        since_ts: datetime,
    ) -> list[MetricPoint]: ...

    async def query_logs(
        self,
        tenant_id: UUID,
        host_id: str | None,
        severity: str | None,
        search: str | None,
        window_minutes: int,
        limit: int,
    ) -> list[LogEntry]: ...

    async def query_hosts(
        self,
        tenant_id: UUID,
        window_minutes: int,
        include_simulated: bool = False,
    ) -> list[HostSummary]: ...

    async def query_host_resource_gauges(
        self,
        tenant_id: UUID,
    ) -> dict[str, dict[str, float]]: ...

    async def list_traces(
        self,
        tenant_id: UUID,
        service_name: str | None = None,
        status_code: str | None = None,
        min_duration_ms: float | None = None,
        window_minutes: int = 60,
        limit: int = 50,
        offset: int = 0,
    ) -> TraceListResult: ...

    async def get_trace_spans(
        self,
        tenant_id: UUID,
        trace_id: str,
    ) -> list[TraceSpan]: ...


class ClickHouseTelemetryStorage:
    """Parameterized ClickHouse storage implementation using a pooled clickhouse-connect client."""

    _QUERY_SLOTS = asyncio.Semaphore(8)
    _BUSY_CODES = (241, 159, 202)  # memory limit, timeout, too many simultaneous queries

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._client_lock = threading.Lock()
        self._client: Any = None

    def _get_client(self) -> Any:
        if self._client is None:
            with self._client_lock:
                if self._client is None:
                    self._client = clickhouse_connect.get_client(
                        host=self._settings.ch_host,
                        port=self._settings.ch_port,
                        username=self._settings.ch_user,
                        password=self._settings.ch_password,
                        database=self._settings.ch_db,
                        autogenerate_session_id=False,
                        pool_mgr=get_pool_manager(maxsize=16, num_pools=1),
                        settings={
                            "max_memory_usage": 512 * 1024 * 1024,
                            "max_execution_time": 20,
                            "max_threads": 4,
                            "max_result_rows": 1_000_000,
                            "result_overflow_mode": "throw",
                        },
                    )
        return self._client

    async def _run_bounded(self, fn: Any, *args: Any) -> Any:
        try:
            await asyncio.wait_for(self._QUERY_SLOTS.acquire(), timeout=2.0)
        except TimeoutError as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Telemetry query engine busy; retry shortly",
                headers={"Retry-After": "2"},
            ) from exc
        operation = getattr(fn, "__name__", "unknown")
        start = time.perf_counter()
        try:
            return await asyncio.to_thread(fn, *args)
        except ClickHouseDatabaseError as exc:
            msg = str(exc)
            if any(f"Code: {code}" in msg or f"code: {code}" in msg for code in self._BUSY_CODES):
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail="Telemetry query engine overloaded; retry shortly",
                    headers={"Retry-After": "2"},
                ) from exc
            raise
        finally:
            elapsed = time.perf_counter() - start
            CH_QUERY_DURATION_SECONDS.labels(operation=operation).observe(elapsed)
            if elapsed >= SLOW_QUERY_THRESHOLD_SECONDS:
                CH_SLOW_QUERIES_TOTAL.labels(operation=operation).inc()
                logger.warning(
                    "slow_clickhouse_query operation=%s duration_ms=%.1f",
                    operation,
                    elapsed * 1000.0,
                )
            self._QUERY_SLOTS.release()

    async def _execute_query(
        self, sql: str, parameters: dict[str, Any]
    ) -> list[MetricPoint]:
        return await self._run_bounded(self._execute_query_sync, sql, parameters)

    def _execute_query_sync(
        self, sql: str, parameters: dict[str, Any]
    ) -> list[MetricPoint]:
        client = self._get_client()
        result = client.query(sql, parameters=parameters)
        points: list[MetricPoint] = []
        for row in result.result_rows:
            ts, val, h_id, m_name, unit = row
            if isinstance(ts, datetime) and ts.tzinfo is None:
                ts = ts.replace(tzinfo=UTC)
            points.append(
                MetricPoint(
                    timestamp=ts,
                    value=float(val),
                    host_id=str(h_id),
                    metric_name=str(m_name),
                    unit=str(unit),
                )
            )
        return points

    async def query_series(
        self,
        tenant_id: UUID,
        metric_name: str,
        host_id: str | None,
        window_minutes: int,
    ) -> list[MetricPoint]:
        since_ts = datetime.now(UTC) - timedelta(minutes=window_minutes)
        params: dict[str, Any] = {
            "tenant_id": str(tenant_id),
            "metric_name": metric_name,
            "since": since_ts,
        }
        if host_id is not None:
            params["host_id"] = host_id
            sql = _QUERY_SERIES_BY_HOST_SQL
        else:
            sql = _QUERY_SERIES_SQL
        return await self._execute_query(sql, params)

    async def query_samples_since(
        self,
        tenant_id: UUID,
        metric_name: str,
        host_id: str | None,
        since_ts: datetime,
    ) -> list[MetricPoint]:
        params: dict[str, Any] = {
            "tenant_id": str(tenant_id),
            "metric_name": metric_name,
            "since": since_ts,
        }
        if host_id is not None:
            params["host_id"] = host_id
            sql = _QUERY_SAMPLES_SINCE_BY_HOST_SQL
        else:
            sql = _QUERY_SAMPLES_SINCE_SQL
        return await self._execute_query(sql, params)

    def _execute_raw_sync(
        self, sql: str, parameters: dict[str, Any]
    ) -> list[tuple[Any, ...]]:
        client = self._get_client()
        result = client.query(sql, parameters=parameters)
        return list(result.result_rows)

    @staticmethod
    def _ensure_utc(ts: datetime) -> datetime:
        if ts.tzinfo is None:
            return ts.replace(tzinfo=UTC)
        return ts.astimezone(UTC)

    @classmethod
    def _rows_to_log_entries(cls, rows: list[tuple[Any, ...]]) -> list[LogEntry]:
        entries: list[LogEntry] = []
        for ts, h_id, sev, src, body, attrs in rows:
            if isinstance(ts, datetime):
                ts = cls._ensure_utc(ts)
            entries.append(
                LogEntry(
                    timestamp=ts,
                    host_id=str(h_id),
                    severity=str(sev),
                    source=str(src),
                    body=str(body),
                    attributes=dict(attrs) if isinstance(attrs, dict) else {},
                )
            )
        return entries

    @staticmethod
    def _build_log_filter_clauses(
        tenant_id: UUID,
        host_id: str | None = None,
        severities: list[str] | None = None,
        search: str | None = None,
        source: str | None = None,
        service: str | None = None,
    ) -> tuple[list[str], dict[str, Any]]:
        clauses = ["tenant_id = %(tenant_id)s"]
        params: dict[str, Any] = {"tenant_id": str(tenant_id)}
        if host_id is not None and host_id.strip():
            clauses.append("host_id = %(host_id)s")
            params["host_id"] = host_id.strip()
        if severities:
            normalized = tuple(s.strip().upper() for s in severities if s.strip())
            if normalized:
                clauses.append("upper(severity) IN %(severities)s")
                params["severities"] = normalized
        if search is not None and search.strip():
            clauses.append("positionCaseInsensitive(body, %(search)s) > 0")
            params["search"] = search.strip()
        if source is not None and source.strip():
            clauses.append("source = %(source)s")
            params["source"] = source.strip()
        if service is not None and service.strip():
            clauses.append("attributes['service'] = %(service)s")
            params["service"] = service.strip()
        return clauses, params

    async def query_logs(
        self,
        tenant_id: UUID,
        host_id: str | None,
        severity: str | None,
        search: str | None,
        window_minutes: int,
        limit: int,
    ) -> list[LogEntry]:
        since_ts = datetime.now(UTC) - timedelta(minutes=window_minutes)
        clauses = ["tenant_id = %(tenant_id)s", "timestamp >= %(since)s"]
        params: dict[str, Any] = {
            "tenant_id": str(tenant_id),
            "since": since_ts,
            "limit": limit,
        }
        if host_id is not None:
            clauses.append("host_id = %(host_id)s")
            params["host_id"] = host_id
        if severity is not None:
            clauses.append("upper(severity) = upper(%(severity)s)")
            params["severity"] = severity
        if search is not None:
            clauses.append("positionCaseInsensitive(body, %(search)s) > 0")
            params["search"] = search

        sql = (
            "SELECT timestamp, host_id, severity, source, body, attributes "
            "FROM logs WHERE "
            + " AND ".join(clauses)
            + " ORDER BY timestamp DESC LIMIT %(limit)s"
        )
        rows = await asyncio.to_thread(self._execute_raw_sync, sql, params)
        return self._rows_to_log_entries(rows)

    async def query_logs_extended(
        self,
        tenant_id: UUID,
        host_id: str | None = None,
        severities: list[str] | None = None,
        search: str | None = None,
        source: str | None = None,
        service: str | None = None,
        start: datetime | None = None,
        end: datetime | None = None,
        window_minutes: int = 60,
        limit: int = 200,
    ) -> LogQueryResult:
        end_ts = self._ensure_utc(end) if end is not None else datetime.now(UTC)
        start_ts = (
            self._ensure_utc(start)
            if start is not None
            else end_ts - timedelta(minutes=window_minutes)
        )
        if start_ts > end_ts:
            start_ts, end_ts = end_ts, start_ts

        clauses, params = self._build_log_filter_clauses(
            tenant_id=tenant_id,
            host_id=host_id,
            severities=severities,
            search=search,
            source=source,
            service=service,
        )
        clauses.extend(["timestamp >= %(start)s", "timestamp <= %(end)s"])
        params["start"] = start_ts
        params["end"] = end_ts
        where_sql = " AND ".join(clauses)

        span_minutes = max(1.0, (end_ts - start_ts).total_seconds() / 60.0)
        bucket_minutes = max(1, math.ceil(span_minutes / 48))

        entries_sql = (
            "SELECT timestamp, host_id, severity, source, body, attributes "
            f"FROM logs WHERE {where_sql} ORDER BY timestamp DESC LIMIT %(limit)s"
        )
        summary_sql = (
            "SELECT count(), "
            "countIf(upper(severity) IN ('ERROR', 'FATAL')), "
            "countIf(upper(severity) = 'WARN'), "
            "uniqExact(host_id), "
            "uniqExact(source) "
            f"FROM logs WHERE {where_sql}"
        )
        has_any_sql = (
            "SELECT count() > 0 FROM logs WHERE tenant_id = %(tenant_id)s LIMIT 1"
        )
        histogram_sql = (
            "SELECT "
            "toStartOfInterval(timestamp, toIntervalMinute(%(bucket_minutes)s)) AS bucket, "
            "countIf(upper(severity) = 'FATAL') AS fatal, "
            "countIf(upper(severity) = 'ERROR') AS error, "
            "countIf(upper(severity) = 'WARN') AS warn, "
            "countIf(upper(severity) = 'INFO') AS info, "
            "countIf(upper(severity) = 'DEBUG') AS debug, "
            "countIf(upper(severity) = 'TRACE') AS trace "
            f"FROM logs WHERE {where_sql} "
            "GROUP BY bucket ORDER BY bucket ASC"
        )
        facet_base = (
            "tenant_id = %(tenant_id)s AND timestamp >= %(start)s AND timestamp <= %(end)s"
        )
        hosts_sql = (
            f"SELECT DISTINCT host_id FROM logs WHERE {facet_base} "
            "AND host_id != '' ORDER BY host_id ASC LIMIT 100"
        )
        sources_sql = (
            f"SELECT DISTINCT source FROM logs WHERE {facet_base} "
            "AND source != '' ORDER BY source ASC LIMIT 100"
        )
        services_sql = (
            f"SELECT DISTINCT attributes['service'] AS svc FROM logs WHERE {facet_base} "
            "AND attributes['service'] != '' ORDER BY svc ASC LIMIT 100"
        )

        facet_params = {
            "tenant_id": str(tenant_id),
            "start": start_ts,
            "end": end_ts,
        }

        (
            entry_rows,
            summary_rows,
            has_any_rows,
            hist_rows,
            host_rows,
            source_rows,
            service_rows,
        ) = await asyncio.gather(
            asyncio.to_thread(self._execute_raw_sync, entries_sql, {**params, "limit": limit}),
            asyncio.to_thread(self._execute_raw_sync, summary_sql, params),
            asyncio.to_thread(
                self._execute_raw_sync, has_any_sql, {"tenant_id": str(tenant_id)}
            ),
            asyncio.to_thread(
                self._execute_raw_sync,
                histogram_sql,
                {**params, "bucket_minutes": bucket_minutes},
            ),
            asyncio.to_thread(self._execute_raw_sync, hosts_sql, facet_params),
            asyncio.to_thread(self._execute_raw_sync, sources_sql, facet_params),
            asyncio.to_thread(self._execute_raw_sync, services_sql, facet_params),
        )

        entries = self._rows_to_log_entries(entry_rows)
        summary = LogSummary()
        if summary_rows:
            total, errors, warns, distinct_hosts, distinct_sources = summary_rows[0]
            summary = LogSummary(
                total=int(total),
                errors=int(errors),
                warns=int(warns),
                distinct_hosts=int(distinct_hosts),
                distinct_sources=int(distinct_sources),
            )
        has_any_logs = bool(has_any_rows and has_any_rows[0][0])
        histogram = [
            LogHistogramBucket(
                bucket=self._ensure_utc(b) if isinstance(b, datetime) else b,
                fatal=int(fatal),
                error=int(error),
                warn=int(warn),
                info=int(info),
                debug=int(debug),
                trace=int(trace),
            )
            for b, fatal, error, warn, info, debug, trace in hist_rows
        ]
        facets = LogFacets(
            hosts=[str(r[0]) for r in host_rows if r[0]],
            sources=[str(r[0]) for r in source_rows if r[0]],
            services=[str(r[0]) for r in service_rows if r[0]],
        )
        return LogQueryResult(
            logs=entries,
            summary=summary,
            has_any_logs=has_any_logs,
            facets=facets,
            histogram=histogram,
            truncated=summary.total > len(entries),
        )

    async def query_logs_since(
        self,
        tenant_id: UUID,
        since_ts: datetime,
        host_id: str | None = None,
        severities: list[str] | None = None,
        search: str | None = None,
        source: str | None = None,
        service: str | None = None,
        limit: int = 200,
    ) -> list[LogEntry]:
        since_utc = self._ensure_utc(since_ts)
        capped_limit = max(1, min(limit, 200))
        clauses, params = self._build_log_filter_clauses(
            tenant_id=tenant_id,
            host_id=host_id,
            severities=severities,
            search=search,
            source=source,
            service=service,
        )
        clauses.append("timestamp > %(since)s")
        params["since"] = since_utc
        params["limit"] = capped_limit

        sql = (
            "SELECT timestamp, host_id, severity, source, body, attributes "
            "FROM logs WHERE "
            + " AND ".join(clauses)
            + " ORDER BY timestamp ASC LIMIT %(limit)s"
        )
        rows = await asyncio.to_thread(self._execute_raw_sync, sql, params)
        return self._rows_to_log_entries(rows)

    async def query_logs_context(
        self,
        tenant_id: UUID,
        host_id: str,
        target_ts: datetime,
        source: str | None = None,
        before: int = 10,
        after: int = 10,
        window_seconds: int = 300,
    ) -> tuple[list[LogEntry], list[LogEntry]]:
        target_utc = self._ensure_utc(target_ts)
        min_ts = target_utc - timedelta(seconds=window_seconds)
        max_ts = target_utc + timedelta(seconds=window_seconds)

        base_clauses = ["tenant_id = %(tenant_id)s", "host_id = %(host_id)s"]
        base_params: dict[str, Any] = {
            "tenant_id": str(tenant_id),
            "host_id": host_id,
            "target": target_utc,
            "min_ts": min_ts,
            "max_ts": max_ts,
        }
        if source is not None and source.strip():
            base_clauses.append("source = %(source)s")
            base_params["source"] = source.strip()

        base_where = " AND ".join(base_clauses)

        async def _fetch_before() -> list[LogEntry]:
            if before <= 0:
                return []
            sql = (
                "SELECT timestamp, host_id, severity, source, body, attributes "
                f"FROM logs WHERE {base_where} "
                "AND timestamp <= %(target)s AND timestamp >= %(min_ts)s "
                "ORDER BY timestamp DESC LIMIT %(before_limit)s"
            )
            rows = await asyncio.to_thread(
                self._execute_raw_sync, sql, {**base_params, "before_limit": before}
            )
            entries = self._rows_to_log_entries(rows)
            entries.reverse()
            return entries

        async def _fetch_after() -> list[LogEntry]:
            if after <= 0:
                return []
            sql = (
                "SELECT timestamp, host_id, severity, source, body, attributes "
                f"FROM logs WHERE {base_where} "
                "AND timestamp > %(target)s AND timestamp <= %(max_ts)s "
                "ORDER BY timestamp ASC LIMIT %(after_limit)s"
            )
            rows = await asyncio.to_thread(
                self._execute_raw_sync, sql, {**base_params, "after_limit": after}
            )
            return self._rows_to_log_entries(rows)

        before_entries, after_entries = await asyncio.gather(
            _fetch_before(), _fetch_after()
        )
        return before_entries, after_entries

    async def reveal_log_pii(
        self,
        tenant_id: UUID,
        host_id: str,
        timestamp: datetime,
        source: str | None = None,
    ) -> LogEntry | None:
        ts_utc = self._ensure_utc(timestamp)
        clauses = [
            "tenant_id = %(tenant_id)s",
            "host_id = %(host_id)s",
            "timestamp = %(ts)s",
        ]
        params: dict[str, Any] = {
            "tenant_id": str(tenant_id),
            "host_id": host_id,
            "ts": ts_utc,
        }
        if source is not None and source.strip():
            clauses.append("source = %(source)s")
            params["source"] = source.strip()

        sql = (
            "SELECT timestamp, host_id, severity, source, body, attributes "
            "FROM logs WHERE " + " AND ".join(clauses) + " LIMIT 1"
        )
        rows = await asyncio.to_thread(self._execute_raw_sync, sql, params)
        entries = self._rows_to_log_entries(rows)
        return entries[0] if entries else None

    async def query_host_resource_gauges(
        self,
        tenant_id: UUID,
    ) -> dict[str, dict[str, float]]:
        try:
            rows = await asyncio.to_thread(
                self._execute_raw_sync,
                _QUERY_HOST_RESOURCE_GAUGES_SQL,
                {"tenant_id": str(tenant_id)},
            )
        except Exception:
            return {}

        gauges: dict[str, dict[str, float]] = {}
        seen_disk_primary: set[str] = set()
        for h_id, metric_name, raw_val in rows:
            m_name = str(metric_name)
            field_name = _GAUGE_METRIC_MAP.get(m_name)
            if field_name is None or raw_val is None:
                continue
            host_key = str(h_id)
            if field_name == "disk_pct":
                if m_name == "system.disk.utilization":
                    seen_disk_primary.add(host_key)
                elif host_key in seen_disk_primary:
                    continue
            val = float(raw_val)
            pct = val * 100.0 if 0.0 <= val <= 1.0 else val
            gauges.setdefault(host_key, {})[field_name] = round(pct, 1)
        return gauges

    async def query_hosts(
        self,
        tenant_id: UUID,
        window_minutes: int,
        include_simulated: bool = False,
    ) -> list[HostSummary]:
        since_ts = datetime.now(UTC) - timedelta(minutes=window_minutes)
        params: dict[str, Any] = {
            "tenant_id": str(tenant_id),
            "since": since_ts,
        }
        rows = await self._run_bounded(self._execute_raw_sync, _QUERY_HOSTS_SQL, params)
        mps_rows = await self._run_bounded(
            self._execute_raw_sync, _QUERY_HOST_MPS_SQL, {"tenant_id": str(tenant_id)}
        )
        mps_by_host: dict[str, float] = {
            str(h_id): float(mps or 0.0) for h_id, mps in mps_rows
        }
        gauges_by_host = await self.query_host_resource_gauges(tenant_id)
        now = datetime.now(UTC)
        hosts: list[HostSummary] = []
        for h_id, last_seen, series_count, raw_source in rows:
            host_id_str = str(h_id)
            src = str(raw_source or "").strip()
            if not src:
                src = "load-test" if host_id_str.startswith("load-host-") else "agent"
            if not include_simulated and src in ("load-test", "simulated"):
                continue
            if isinstance(last_seen, datetime) and last_seen.tzinfo is None:
                last_seen = last_seen.replace(tzinfo=UTC)
            host_gauges = gauges_by_host.get(host_id_str, {})
            hosts.append(
                HostSummary(
                    host_id=host_id_str,
                    last_seen=last_seen,
                    series_count=int(series_count),
                    status=_compute_host_status(last_seen, now=now),
                    metrics_per_sec=round(mps_by_host.get(host_id_str, 0.0), 2),
                    source=src,
                    cpu_pct=host_gauges.get("cpu_pct"),
                    memory_pct=host_gauges.get("memory_pct"),
                    disk_pct=host_gauges.get("disk_pct"),
                )
            )
        return hosts

    def _list_traces_sync(
        self,
        list_sql: str,
        count_sql: str,
        params: dict[str, Any],
    ) -> TraceListResult:
        client = self._get_client()
        count_res = client.query(count_sql, parameters=params)
        total = int(count_res.result_rows[0][0]) if count_res.result_rows else 0
        list_res = client.query(list_sql, parameters=params)
        items: list[TraceSummary] = []
        for (
            trace_id,
            root_service,
            root_span_name,
            trace_start,
            duration_ms,
            span_count,
            error_count,
            trace_status,
        ) in list_res.result_rows:
            if isinstance(trace_start, datetime):
                trace_start = self._ensure_utc(trace_start)
            items.append(
                TraceSummary(
                    trace_id=str(trace_id),
                    root_service=str(root_service),
                    root_span_name=str(root_span_name),
                    start_time=trace_start,
                    duration_ms=round(max(0.0, float(duration_ms or 0.0)), 3),
                    span_count=int(span_count),
                    error_count=int(error_count),
                    status_code=str(trace_status),
                )
            )
        return TraceListResult(items=items, total=total)

    async def list_traces(
        self,
        tenant_id: UUID,
        service_name: str | None = None,
        status_code: str | None = None,
        min_duration_ms: float | None = None,
        window_minutes: int = 60,
        limit: int = 50,
        offset: int = 0,
    ) -> TraceListResult:
        since_ts = datetime.now(UTC) - timedelta(minutes=window_minutes)
        params: dict[str, Any] = {
            "tenant_id": str(tenant_id),
            "since": since_ts,
            "limit": max(1, min(limit, 200)),
            "offset": max(0, offset),
        }
        having_clauses: list[str] = []
        if service_name is not None and service_name.strip():
            having_clauses.append("countIf(service_name = %(service_name)s) > 0")
            params["service_name"] = service_name.strip()
        if status_code is not None and status_code.strip():
            having_clauses.append("upper(trace_status) = upper(%(status_code)s)")
            params["status_code"] = status_code.strip().upper()
        if min_duration_ms is not None:
            having_clauses.append("trace_duration_ms >= %(min_duration_ms)s")
            params["min_duration_ms"] = float(min_duration_ms)

        having_sql = f" HAVING {' AND '.join(having_clauses)}" if having_clauses else ""
        grouped_sql = (
            "SELECT "
            "trace_id, "
            "if(countIf(parent_span_id = '') > 0, "
            "argMinIf(service_name, start_time, parent_span_id = ''), "
            "argMin(service_name, start_time)) AS root_service, "
            "if(countIf(parent_span_id = '') > 0, "
            "argMinIf(span_name, start_time, parent_span_id = ''), "
            "argMin(span_name, start_time)) AS root_span_name, "
            "min(start_time) AS trace_start, "
            "greatest("
            "toFloat64(toUnixTimestamp64Nano(max(end_time)) "
            "- toUnixTimestamp64Nano(min(start_time))) / 1000000.0, "
            "toFloat64(max(duration_ns)) / 1000000.0"
            ") AS trace_duration_ms, "
            "count() AS span_count, "
            "countIf(upper(status_code) = 'ERROR') AS error_count, "
            "if(countIf(upper(status_code) = 'ERROR') > 0, 'ERROR', "
            "if(countIf(upper(status_code) = 'OK') > 0, 'OK', 'UNSET')) AS trace_status "
            "FROM otel_traces "
            "WHERE tenant_id = %(tenant_id)s AND start_time >= %(since)s "
            "GROUP BY trace_id"
            f"{having_sql}"
        )
        list_sql = (
            f"{grouped_sql} ORDER BY trace_start DESC, trace_id ASC "
            "LIMIT %(limit)s OFFSET %(offset)s"
        )
        count_sql = f"SELECT count() FROM ({grouped_sql})"
        return await self._run_bounded(self._list_traces_sync, list_sql, count_sql, params)

    def _get_trace_spans_sync(
        self,
        sql: str,
        params: dict[str, Any],
    ) -> list[TraceSpan]:
        client = self._get_client()
        result = client.query(sql, parameters=params)
        spans: list[TraceSpan] = []
        for (
            trace_id,
            span_id,
            parent_span_id,
            service_name,
            span_name,
            span_kind,
            start_time,
            end_time,
            duration_ns,
            status_code,
            status_message,
            resource_attrs,
            span_attrs,
            events_json,
        ) in result.result_rows:
            if isinstance(start_time, datetime):
                start_time = self._ensure_utc(start_time)
            if isinstance(end_time, datetime):
                end_time = self._ensure_utc(end_time)
            dur_ns = int(duration_ns or 0)
            spans.append(
                TraceSpan(
                    trace_id=str(trace_id),
                    span_id=str(span_id),
                    parent_span_id=str(parent_span_id or ""),
                    service_name=str(service_name),
                    span_name=str(span_name),
                    span_kind=str(span_kind),
                    start_time=start_time,
                    end_time=end_time,
                    duration_ns=dur_ns,
                    duration_ms=round(dur_ns / 1_000_000.0, 3),
                    status_code=str(status_code),
                    status_message=str(status_message or ""),
                    resource_attrs=(
                        {str(k): str(v) for k, v in resource_attrs.items()}
                        if isinstance(resource_attrs, dict)
                        else {}
                    ),
                    span_attrs=(
                        {str(k): str(v) for k, v in span_attrs.items()}
                        if isinstance(span_attrs, dict)
                        else {}
                    ),
                    events_json=str(events_json or "[]"),
                )
            )
        return spans

    async def get_trace_spans(
        self,
        tenant_id: UUID,
        trace_id: str,
    ) -> list[TraceSpan]:
        sql = (
            "SELECT trace_id, span_id, parent_span_id, service_name, span_name, "
            "span_kind, start_time, end_time, duration_ns, status_code, status_message, "
            "resource_attrs, span_attrs, events_json "
            "FROM otel_traces "
            "WHERE tenant_id = %(tenant_id)s AND trace_id = %(trace_id)s "
            "ORDER BY start_time ASC, span_id ASC "
            "LIMIT 2000"
        )
        params: dict[str, Any] = {
            "tenant_id": str(tenant_id),
            "trace_id": trace_id,
        }
        return await self._run_bounded(self._get_trace_spans_sync, sql, params)


def get_telemetry_storage(
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> TelemetryStorage:
    return ClickHouseTelemetryStorage(settings)

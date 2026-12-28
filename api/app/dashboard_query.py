"""Batched dashboard query compilation, deduplication, caching, and fan-out controls.

[HUMAN REVIEW] Security-sensitive multi-tenant query module:
- Enforces strict tenant isolation in both compiled ClickHouse SQL (`tenant_id`)
  and the short-TTL in-memory cache key:
  `(tenant_id, normalized_query, start_bucket, end_bucket, step_seconds)`.
- Rejects `tenant_id` in matchers and grouping labels.
- Escapes all structured matcher values (backslashes, double quotes, newlines)
  before passing them to the existing PromQL lexer/parser/compiler subset.
- Applies bounded per-tenant concurrency limiting (HTTP 503 on exhaustion),
  widget/query/series hard caps, and a `rate()` lookback window cap (HTTP 422).
"""

from __future__ import annotations

import asyncio
import threading
import time
from collections import OrderedDict
from datetime import UTC, datetime
from typing import Any, Literal, Protocol
from uuid import UUID

from pydantic import BaseModel, Field

from app.promql import (
    CompiledQuery,
    PromQLError,
    compile_query_range,
    parse_duration_seconds,
    parse_promql,
)
from app.promql.parser import AggrExpr, CallExpr, MatrixSelector, PromQLExpr, VectorSelector, validate_identifier

# Starting hard limits (configurable constants for measurement & tuning).
MAX_WIDGETS_PER_DASHBOARD = 24
MAX_QUERIES_PER_WIDGET = 4
MAX_SERIES_PER_CHART = 20
MAX_RATE_WINDOW_SECONDS = 6 * 3600  # 6 hours

DEFAULT_CACHE_TTL_SECONDS = 15.0
DEFAULT_CACHE_MAX_ENTRIES = 512
DEFAULT_MAX_CONCURRENT_PER_TENANT = 4

WidgetQueryStatus = Literal[
    "ok",
    "empty",
    "partial",
    "error",
    "limit_exceeded",
    "disabled",
]


class DashboardQueryLimitError(Exception):
    """Raised when a batch dashboard query violates a hard fan-out or window limit."""

    def __init__(self, status_code: int, message: str, hint: str | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.message = message
        self.hint = hint


class QueryClient(Protocol):
    """Minimal ClickHouse-compatible query client interface."""

    def query(self, sql: str, parameters: dict[str, Any] | None = None) -> Any: ...

    def close(self) -> None: ...


class QueryMatcher(BaseModel):
    label: str = Field(min_length=1, max_length=64)
    op: Literal["=", "!=", "=~", "!~"] = "="
    value: str = Field(max_length=256)


class DashboardStructuredQuery(BaseModel):
    id: str = Field(default="A", min_length=1, max_length=32)
    metric_name: str = Field(default="", max_length=160)
    func: Literal["rate", "avg_over_time"] | None = None
    range_window: str | None = Field(default=None, max_length=32)
    aggregation: Literal["sum", "avg", "min", "max", "quantile"] | None = None
    quantile: float | None = Field(default=None, gt=0.0, lt=1.0)
    by_labels: list[str] = Field(default_factory=list, max_length=8)
    matchers: list[QueryMatcher] = Field(default_factory=list, max_length=16)
    disabled: bool = False
    raw_query: str | None = Field(default=None, max_length=512)


class DashboardWidgetQuerySpec(BaseModel):
    widget_id: str = Field(min_length=1, max_length=64)
    queries: list[DashboardStructuredQuery] = Field(default_factory=list)
    top_n: int | None = Field(default=None, ge=1, le=MAX_SERIES_PER_CHART)


class DashboardBatchQueryRequest(BaseModel):
    widgets: list[DashboardWidgetQuerySpec] = Field(default_factory=list)
    start: str | None = None
    end: str | None = None
    step: str = Field(default="60s", max_length=32)
    variables: dict[str, str] = Field(default_factory=dict)


class DashboardSeriesResult(BaseModel):
    query_id: str
    metric: dict[str, str]
    values: list[list[Any]]


class DashboardWidgetQueryResult(BaseModel):
    widget_id: str
    status: WidgetQueryStatus
    series: list[DashboardSeriesResult] = Field(default_factory=list)
    total_series: int = 0
    truncated_series: bool = False
    errors: list[str] = Field(default_factory=list)
    hint: str | None = None
    cache_hits: int = 0
    deduped_queries: int = 0


class DashboardBatchQueryResponse(BaseModel):
    status: Literal["ok", "partial", "empty"]
    results: list[DashboardWidgetQueryResult]
    stats: dict[str, int]


CacheKey = tuple[str, str, int, int, int]


class TenantQueryCache:
    """[HUMAN REVIEW] Bounded short-TTL in-memory cache strictly keyed by tenant_id.

    Key tuple: `(tenant_id, normalized_query, start_bucket, end_bucket, step_seconds)`.
    """

    def __init__(
        self,
        ttl_seconds: float = DEFAULT_CACHE_TTL_SECONDS,
        max_entries: int = DEFAULT_CACHE_MAX_ENTRIES,
    ) -> None:
        self._ttl_seconds = max(0.0, ttl_seconds)
        self._max_entries = max(1, max_entries)
        self._entries: OrderedDict[CacheKey, tuple[float, list[dict[str, Any]]]] = OrderedDict()
        self._lock = threading.Lock()

    @staticmethod
    def build_key(
        tenant_id: UUID,
        normalized_query: str,
        start_dt: datetime,
        end_dt: datetime,
        step_seconds: int,
    ) -> CacheKey:
        step = max(1, int(step_seconds))
        start_bucket = int(start_dt.timestamp()) // step * step
        end_bucket = int(end_dt.timestamp()) // step * step
        return (str(tenant_id), normalized_query, start_bucket, end_bucket, step)

    def get(self, key: CacheKey) -> list[dict[str, Any]] | None:
        if self._ttl_seconds <= 0:
            return None
        now = time.monotonic()
        with self._lock:
            entry = self._entries.get(key)
            if entry is None:
                return None
            expires_at, value = entry
            if expires_at <= now:
                self._entries.pop(key, None)
                return None
            self._entries.move_to_end(key)
            return value

    def set(self, key: CacheKey, value: list[dict[str, Any]]) -> None:
        if self._ttl_seconds <= 0:
            return
        expires_at = time.monotonic() + self._ttl_seconds
        with self._lock:
            self._entries[key] = (expires_at, value)
            self._entries.move_to_end(key)
            while len(self._entries) > self._max_entries:
                self._entries.popitem(last=False)

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()


class TenantConcurrencyLimiter:
    """Bounded per-tenant in-flight batch query limiter."""

    def __init__(self, max_concurrent: int = DEFAULT_MAX_CONCURRENT_PER_TENANT) -> None:
        self._max_concurrent = max(1, int(max_concurrent))
        self._in_flight: dict[str, int] = {}
        self._lock = threading.Lock()

    def try_acquire(self, tenant_id: UUID) -> bool:
        key = str(tenant_id)
        with self._lock:
            current = self._in_flight.get(key, 0)
            if current >= self._max_concurrent:
                return False
            self._in_flight[key] = current + 1
            return True

    def release(self, tenant_id: UUID) -> None:
        key = str(tenant_id)
        with self._lock:
            current = self._in_flight.get(key, 0)
            if current <= 1:
                self._in_flight.pop(key, None)
            else:
                self._in_flight[key] = current - 1

    def in_flight_count(self, tenant_id: UUID) -> int:
        with self._lock:
            return self._in_flight.get(str(tenant_id), 0)


# Process-wide default cache and concurrency limiter instances (overridable via app.state).
default_query_cache = TenantQueryCache()
default_concurrency_limiter = TenantConcurrencyLimiter()


def escape_promql_matcher_value(value: str) -> str:
    """Escape a PromQL string literal matcher value (backslash, quote, newlines)."""
    return (
        value.replace("\\", "\\\\")
        .replace('"', '\\"')
        .replace("\n", "\\n")
        .replace("\r", "\\r")
    )


def parse_batch_timestamp(raw: str | None, *, default: datetime) -> datetime:
    if raw is None or not raw.strip():
        return default
    cleaned = raw.strip()
    try:
        return datetime.fromtimestamp(float(cleaned), tz=UTC)
    except ValueError:
        pass
    try:
        iso = cleaned[:-1] + "+00:00" if cleaned.endswith("Z") else cleaned
        dt = datetime.fromisoformat(iso)
        return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)
    except ValueError as exc:
        raise PromQLError(f"Invalid timestamp {raw!r}") from exc


def build_promql_from_structured(
    spec: DashboardStructuredQuery,
    variables: dict[str, str] | None = None,
) -> str:
    """Compile a structured dashboard query into a normalized PromQL expression string."""
    if spec.raw_query and spec.raw_query.strip():
        return spec.raw_query.strip()

    metric_name = spec.metric_name.strip()
    if not metric_name:
        raise PromQLError("metric_name is required")
    validate_identifier(metric_name, kind="metric name")

    # Collect matchers from query spec + dashboard variables (host -> host_id, group -> group).
    merged_matchers: list[QueryMatcher] = []
    for m in spec.matchers:
        lbl = m.label.strip()
        if lbl == "tenant_id":
            raise PromQLError("tenant_id matcher is not permitted")
        validate_identifier(lbl, kind="label name")
        merged_matchers.append(QueryMatcher(label=lbl, op=m.op, value=m.value))

    if variables:
        var_host = (variables.get("host_id") or variables.get("host") or "").strip()
        if var_host and var_host.lower() != "all":
            if not any(m.label == "host_id" for m in merged_matchers):
                merged_matchers.append(QueryMatcher(label="host_id", op="=", value=var_host))
        var_group = (variables.get("group") or "").strip()
        if var_group and var_group.lower() != "all":
            if not any(m.label == "group" for m in merged_matchers):
                merged_matchers.append(QueryMatcher(label="group", op="=", value=var_group))

    # Deterministic matcher ordering aids deduplication & cache hit rate.
    merged_matchers.sort(key=lambda m: (m.label, m.op, m.value))
    matcher_parts = [
        f'{m.label}{m.op}"{escape_promql_matcher_value(m.value)}"'
        for m in merged_matchers
    ]
    expr = f"{metric_name}{{{', '.join(matcher_parts)}}}" if matcher_parts else metric_name

    if spec.func is not None:
        window = (spec.range_window or "5m").strip()
        # Validate duration format early.
        parse_duration_seconds(window)
        expr = f"{spec.func}({expr}[{window}])"

    if spec.aggregation is not None:
        for lbl in spec.by_labels:
            cleaned_lbl = lbl.strip()
            if cleaned_lbl == "tenant_id":
                raise PromQLError("tenant_id cannot be used in grouping clause")
            validate_identifier(cleaned_lbl, kind="grouping label")

        if spec.aggregation == "quantile":
            if spec.quantile is None:
                raise PromQLError("quantile aggregation requires a quantile parameter in (0, 1)")
            expr = f"quantile({spec.quantile:g}, {expr})"
        else:
            expr = f"{spec.aggregation}({expr})"

        if spec.by_labels:
            # Canonical sorted label order for grouping clause.
            sorted_labels = sorted({lbl.strip() for lbl in spec.by_labels if lbl.strip()})
            if sorted_labels:
                expr = f"{expr} by ({', '.join(sorted_labels)})"

    return expr


def normalize_promql_ast(expr: PromQLExpr) -> str:
    """Produce a canonical string representation of a parsed PromQL AST for dedup/cache keys."""

    def _fmt_selector(sel: VectorSelector) -> str:
        parts = [
            f'{m.name}{m.op}"{escape_promql_matcher_value(m.value)}"'
            for m in sorted(sel.matchers, key=lambda x: (x.name, x.op, x.value))
        ]
        name = sel.metric_name or ""
        return f"{name}{{{','.join(parts)}}}" if parts else name

    def _fmt_inner(node: PromQLExpr) -> str:
        if isinstance(node, VectorSelector):
            return _fmt_selector(node)
        if isinstance(node, MatrixSelector):
            return f"{_fmt_selector(node.selector)}[{node.range_seconds}s]"
        if isinstance(node, CallExpr):
            return f"{node.func}({_fmt_selector(node.arg.selector)}[{node.arg.range_seconds}s])"
        if isinstance(node, AggrExpr):
            inner_s = _fmt_inner(node.expr)
            if node.op == "quantile" and node.quantile is not None:
                base = f"quantile({node.quantile:g}, {inner_s})"
            else:
                base = f"{node.op}({inner_s})"
            if node.grouping:
                base = f"{base} by ({','.join(sorted(node.grouping))})"
            return base
        return str(node)

    return _fmt_inner(expr)


def _extract_rate_range_seconds(expr: PromQLExpr) -> int | None:
    inner: PromQLExpr = expr.expr if isinstance(expr, AggrExpr) else expr
    if isinstance(inner, CallExpr) and inner.func == "rate":
        return inner.arg.range_seconds
    return None


def _format_series_metric(metric_name: Any, host_id: Any, labels: Any) -> dict[str, str]:
    metric: dict[str, str] = {
        "__name__": str(metric_name),
        "host_id": str(host_id),
    }
    if isinstance(labels, dict):
        for k, v in labels.items():
            metric[str(k)] = str(v)
    return metric


def _build_matrix_result(
    rows: list[tuple[Any, ...]],
    compiled: CompiledQuery,
) -> list[dict[str, Any]]:
    grouped: dict[tuple[tuple[str, str], ...], list[list[Any]]] = {}
    if compiled.is_aggregated:
        n_by = len(compiled.by_labels)
        for row in rows:
            lbl_vals = row[:n_by]
            ts_val = row[n_by]
            val = row[n_by + 1]
            metric_dict = {
                lbl: str(v) for lbl, v in zip(compiled.by_labels, lbl_vals, strict=True)
            }
            key = tuple(sorted(metric_dict.items()))
            grouped.setdefault(key, []).append([float(ts_val), str(float(val))])
    else:
        for row in rows:
            m_name, h_id, labels, ts_val, val = row
            metric_dict = _format_series_metric(m_name, h_id, labels)
            key = tuple(sorted(metric_dict.items()))
            grouped.setdefault(key, []).append([float(ts_val), str(float(val))])

    return [{"metric": dict(key), "values": values} for key, values in grouped.items()]


def _run_compiled_sync(client: QueryClient, compiled: CompiledQuery) -> list[tuple[Any, ...]]:
    res = client.query(compiled.sql, parameters=compiled.params)
    return list(res.result_rows)


async def execute_dashboard_batch_query(
    *,
    payload: DashboardBatchQueryRequest,
    tenant_id: UUID,
    client: QueryClient,
    cache: TenantQueryCache | None = None,
    limiter: TenantConcurrencyLimiter | None = None,
    max_widgets: int = MAX_WIDGETS_PER_DASHBOARD,
    max_queries_per_widget: int = MAX_QUERIES_PER_WIDGET,
    max_series_per_chart: int = MAX_SERIES_PER_CHART,
    max_rate_window_seconds: int = MAX_RATE_WINDOW_SECONDS,
) -> DashboardBatchQueryResponse:
    """Validate, deduplicate, cache, and execute a bounded batch of dashboard queries."""
    if len(payload.widgets) > max_widgets:
        raise DashboardQueryLimitError(
            status_code=422,
            message=f"Dashboard batch exceeds maximum of {max_widgets} widgets (got {len(payload.widgets)}).",
            hint=f"Split the dashboard into multiple views or keep at most {max_widgets} widgets per request.",
        )

    active_cache = cache if cache is not None else default_query_cache
    active_limiter = limiter if limiter is not None else default_concurrency_limiter

    try:
        now = datetime.now(UTC)
        start_dt = parse_batch_timestamp(payload.start, default=now)
        end_dt = parse_batch_timestamp(payload.end, default=now)
        if end_dt < start_dt:
            raise PromQLError("'end' timestamp must be >= 'start' timestamp")
        step_s = parse_duration_seconds(payload.step)
    except PromQLError as exc:
        raise DashboardQueryLimitError(status_code=422, message=str(exc)) from exc

    window_seconds = (end_dt - start_dt).total_seconds()

    if not active_limiter.try_acquire(tenant_id):
        raise DashboardQueryLimitError(
            status_code=503,
            message="Too many concurrent dashboard queries for this workspace. Please retry shortly.",
            hint="Wait a moment for active queries to complete, or narrow the time range.",
        )

    try:
        # Phase 1: Compile/normalize queries and enforce rate() window cap before hitting ClickHouse.
        # Map widget_id -> list of (query_id, normalized_key, ast, error_str)
        requested_queries = 0
        deduped_queries = 0
        cache_hits = 0
        executed_queries = 0

        # Track unique compiled queries for single execution within this batch.
        pending_unique: dict[str, PromQLExpr] = {}
        widget_plans: list[
            tuple[
                DashboardWidgetQuerySpec,
                list[tuple[str, str | None, str | None]],
                str | None,
                WidgetQueryStatus | None,
            ]
        ] = []

        for widget in payload.widgets:
            if len(widget.queries) > max_queries_per_widget:
                widget_plans.append(
                    (
                        widget,
                        [],
                        (
                            f"Widget {widget.widget_id!r} exceeds maximum of "
                            f"{max_queries_per_widget} queries (got {len(widget.queries)})."
                        ),
                        "limit_exceeded",
                    )
                )
                continue

            entries: list[tuple[str, str | None, str | None]] = []
            seen_in_widget: set[str] = set()
            for q in widget.queries:
                if q.disabled:
                    continue
                requested_queries += 1
                try:
                    raw_expr = build_promql_from_structured(q, payload.variables)
                    ast = parse_promql(raw_expr)
                    rate_range = _extract_rate_range_seconds(ast)
                    if rate_range is not None and (
                        window_seconds > max_rate_window_seconds
                        or rate_range > max_rate_window_seconds
                    ):
                        hours = max_rate_window_seconds // 3600
                        raise DashboardQueryLimitError(
                            status_code=422,
                            message=(
                                f"rate() queries are capped at a {hours}h window "
                                f"(requested {int(max(window_seconds, rate_range))}s)."
                            ),
                            hint=(
                                f"Shorten the time range to <= {hours}h for rate() queries, "
                                "or switch to a gauge metric / avg_over_time() for longer windows."
                            ),
                        )
                    norm_key = normalize_promql_ast(ast)
                    if norm_key in pending_unique or norm_key in seen_in_widget:
                        deduped_queries += 1
                    else:
                        pending_unique[norm_key] = ast
                    seen_in_widget.add(norm_key)
                    entries.append((q.id, norm_key, None))
                except PromQLError as exc:
                    entries.append((q.id, None, str(exc)))

            widget_plans.append((widget, entries, None, None))

        # Phase 2: Resolve unique queries from cache or ClickHouse.
        resolved_by_norm: dict[str, tuple[list[dict[str, Any]] | None, str | None]] = {}
        cache_hit_norms: set[str] = set()
        for norm_key, ast in pending_unique.items():
            cache_key = TenantQueryCache.build_key(tenant_id, norm_key, start_dt, end_dt, step_s)
            cached = active_cache.get(cache_key)
            if cached is not None:
                cache_hits += 1
                cache_hit_norms.add(norm_key)
                resolved_by_norm[norm_key] = (cached, None)
                continue

            try:
                compiled = compile_query_range(ast, tenant_id, start_dt, end_dt, step_s)
                executed_queries += 1
                rows = await asyncio.to_thread(_run_compiled_sync, client, compiled)
                matrix = _build_matrix_result(rows, compiled)
                active_cache.set(cache_key, matrix)
                resolved_by_norm[norm_key] = (matrix, None)
            except Exception as exc:  # noqa: BLE001 - isolate per-query failure
                resolved_by_norm[norm_key] = (None, str(exc))

        # Phase 3: Assemble typed per-widget envelopes with series cap.
        results: list[DashboardWidgetQueryResult] = []
        any_ok = False
        any_error = False

        for widget, entries, pre_error, pre_status in widget_plans:
            if pre_status == "limit_exceeded":
                any_error = True
                results.append(
                    DashboardWidgetQueryResult(
                        widget_id=widget.widget_id,
                        status="limit_exceeded",
                        errors=[pre_error] if pre_error else ["Query limit exceeded."],
                        hint=f"Limit each widget to at most {max_queries_per_widget} queries.",
                    )
                )
                continue

            active_queries = [q for q in widget.queries if not q.disabled]
            if not active_queries:
                results.append(
                    DashboardWidgetQueryResult(
                        widget_id=widget.widget_id,
                        status="disabled",
                    )
                )
                continue

            widget_series: list[DashboardSeriesResult] = []
            widget_errors: list[str] = []
            widget_cache_hits = 0
            widget_deduped = 0
            seen_norm: set[str] = set()
            ok_count = 0

            for q_id, norm_key, compile_err in entries:
                if compile_err is not None or norm_key is None:
                    widget_errors.append(f"Query {q_id}: {compile_err or 'invalid query'}")
                    continue

                if norm_key in seen_norm:
                    widget_deduped += 1
                seen_norm.add(norm_key)
                if norm_key in cache_hit_norms:
                    widget_cache_hits += 1

                matrix, exec_err = resolved_by_norm.get(norm_key, (None, "Query not executed"))
                if exec_err is not None or matrix is None:
                    widget_errors.append(f"Query {q_id}: {exec_err or 'execution failed'}")
                    continue

                ok_count += 1
                for item in matrix:
                    widget_series.append(
                        DashboardSeriesResult(
                            query_id=q_id,
                            metric=item["metric"],
                            values=item["values"],
                        )
                    )

            series_cap = min(max_series_per_chart, widget.top_n or max_series_per_chart)
            total_series = len(widget_series)
            truncated = total_series > series_cap
            if truncated:
                widget_series = widget_series[:series_cap]

            status: WidgetQueryStatus
            hint: str | None = None
            if ok_count == 0 and widget_errors:
                status = "error"
                any_error = True
            elif widget_errors:
                status = "partial"
                any_ok = True
                any_error = True
            elif total_series == 0:
                status = "empty"
            else:
                status = "ok"
                any_ok = True

            if truncated:
                hint = (
                    f"Showing top {series_cap} of {total_series} series. "
                    "Add a host_id/group filter or lower Top N to narrow results."
                )

            results.append(
                DashboardWidgetQueryResult(
                    widget_id=widget.widget_id,
                    status=status,
                    series=widget_series,
                    total_series=total_series,
                    truncated_series=truncated,
                    errors=widget_errors,
                    hint=hint,
                    cache_hits=widget_cache_hits,
                    deduped_queries=widget_deduped,
                )
            )

        if any_error and any_ok:
            overall: Literal["ok", "partial", "empty"] = "partial"
        elif any_ok:
            overall = "ok"
        elif any_error:
            overall = "partial"
        else:
            overall = "empty"

        return DashboardBatchQueryResponse(
            status=overall,
            results=results,
            stats={
                "requested_queries": requested_queries,
                "unique_queries": len(pending_unique),
                "executed_queries": executed_queries,
                "cache_hits": cache_hits,
                "deduped_queries": deduped_queries,
            },
        )
    finally:
        try:
            client.close()
        except Exception:  # noqa: BLE001
            pass
        active_limiter.release(tenant_id)

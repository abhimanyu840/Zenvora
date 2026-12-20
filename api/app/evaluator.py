"""Stateless alert rule evaluator polling ClickHouse and dispatching SSRF-safe channels."""

from __future__ import annotations

import asyncio
import json
import logging
import operator as py_op
import os
import signal
from collections.abc import Callable
from contextlib import AbstractContextManager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import NAMESPACE_URL, UUID, uuid5

import clickhouse_connect
import httpx
import psycopg
from ai.correlation.engine import AlertFiring, CorrelationResult, correlate_alert_firing
from ai.correlation.models import (
    AlertEvent,
    AlertSeverity,
    AlertTimestamps,
    NormalizedAlertInput,
    SuppressionState,
    redact_and_bound_payload,
)
from ai.correlation.pipeline import (
    evaluate_policy_dry_run,
    load_active_policy,
    process_alert_event,
)

from app.config import Settings, get_settings
from app.ssrf import SSRFValidationError, validate_webhook_url

logger = logging.getLogger("zenvora.evaluator")

_AGG_SQL: dict[str, str] = {
    "avg": "avg(s.value)",
    "max": "max(s.value)",
    "min": "min(s.value)",
    "count": "toFloat64(count(s.value))",
}

_OP_FUNCS: dict[str, Callable[[float, float], bool]] = {
    ">": py_op.gt,
    ">=": py_op.ge,
    "<": py_op.lt,
    "<=": py_op.le,
    "==": py_op.eq,
}


@dataclass(frozen=True)
class EvaluatedIncident:
    incident_id: str
    tenant_id: str
    rule_id: str
    host_id: str
    value: float
    threshold: float
    webhooks_dispatched: int


@dataclass(frozen=True)
class _SilenceRules:
    silence_all: bool
    silenced_rule_ids: frozenset[str]
    silenced_hosts: frozenset[str]
    silenced_rule_hosts: frozenset[tuple[str, str]]

    def is_suppressed(self, rule_id: str, host_id: str) -> bool:
        if self.silence_all or rule_id in self.silenced_rule_ids:
            return True
        if host_id in self.silenced_hosts:
            return True
        return (rule_id, host_id) in self.silenced_rule_hosts


def _allow_private_webhooks() -> bool:
    return os.environ.get("ZENVORA_ALLOW_PRIVATE_WEBHOOKS", "").lower() in (
        "1",
        "true",
        "yes",
    )


def _default_pg_connect(dsn: str) -> AbstractContextManager[Any]:
    return psycopg.Connection.connect(dsn)


def _default_ch_connect(settings: Settings) -> Any:
    return clickhouse_connect.get_client(
        host=settings.ch_host,
        port=settings.ch_port,
        username=settings.ch_user,
        password=settings.ch_password,
        database=settings.ch_db,
    )


def _evaluate_rule_ch(
    ch_client: Any,
    tenant_id: str,
    metric_name: str,
    aggregation: str,
    window_seconds: int,
    now: datetime,
) -> list[tuple[str, float]]:
    agg_expr = _AGG_SQL.get(aggregation)
    if agg_expr is None:
        logger.warning("Skipping rule with unsupported aggregation %r", aggregation)
        return []

    since_ts = now - timedelta(seconds=window_seconds)
    sql = (
        f"SELECT m.host_id, {agg_expr} AS metric_value "
        "FROM metrics_samples AS s "
        "INNER JOIN metrics_series AS m FINAL "
        "ON s.tenant_id = m.tenant_id AND s.series_id = m.series_id "
        "WHERE s.tenant_id = %(tenant_id)s "
        "AND m.metric_name = %(metric_name)s "
        "AND s.timestamp >= %(since)s "
        "GROUP BY m.host_id"
    )
    result = ch_client.query(
        sql,
        parameters={
            "tenant_id": tenant_id,
            "metric_name": metric_name,
            "since": since_ts,
        },
    )
    return [(str(row[0]), float(row[1])) for row in result.result_rows]


def _check_metric_exists_ch(
    ch_client: Any,
    tenant_id: str,
    metric_name: str,
) -> bool:
    sql = (
        "SELECT count() FROM metrics_series FINAL "
        "WHERE tenant_id = %(tenant_id)s AND metric_name = %(metric_name)s"
    )
    result = ch_client.query(
        sql,
        parameters={"tenant_id": tenant_id, "metric_name": metric_name},
    )
    if not result.result_rows:
        return False
    return int(result.result_rows[0][0]) > 0


def _match_tag(tags: dict[str, Any], tag_expr: str) -> bool:
    if "=" in tag_expr:
        k, v = tag_expr.split("=", 1)
        return str(tags.get(k, "")) == v
    return tag_expr in tags


def _resolve_hosts_for_target(
    host_rows: list[tuple[Any, ...]],
    target_type: str,
    target_value: str,
) -> set[str]:
    if target_type == "host":
        return {target_value} if target_value else set()
    matched: set[str] = set()
    for row in host_rows:
        if not isinstance(row, (tuple, list)) or len(row) < 3:
            continue
        host_id = str(row[0])
        group_name = row[1]
        tags = row[2] if isinstance(row[2], dict) else {}
        if target_type == "group" and group_name is not None and str(group_name) == target_value:
            matched.add(host_id)
        elif target_type == "tag" and target_value and _match_tag(tags, target_value):
            matched.add(host_id)
    return matched


def _load_host_metadata(cur: Any) -> list[tuple[Any, ...]]:
    cur.execute(
        """
        SELECT host_id, group_name, tags
        FROM host_metadata
        WHERE decommissioned_at IS NULL
        """
    )
    return [r for r in cur.fetchall() if isinstance(r, (tuple, list)) and len(r) >= 3]


def _load_suppressed_hosts(cur: Any, eval_now: datetime) -> set[str]:
    """Return host_ids suppressed by active maintenance windows for the current RLS tenant."""
    cur.execute(
        """
        SELECT target_type, target_value
        FROM maintenance_windows
        WHERE cancelled_at IS NULL AND starts_at <= %s AND ends_at > %s
        """,
        (eval_now, eval_now),
    )
    windows = cur.fetchall()
    if not windows:
        return set()

    suppressed: set[str] = set()
    group_targets: set[str] = set()
    tag_targets: list[str] = []
    for row in windows:
        if not isinstance(row, (tuple, list)) or len(row) != 2:
            continue
        target_type, target_value = row
        t_type = str(target_type)
        t_val = str(target_value)
        if t_type == "host":
            suppressed.add(t_val)
        elif t_type == "group":
            group_targets.add(t_val)
        elif t_type == "tag":
            tag_targets.append(t_val)

    if group_targets or tag_targets:
        for host_id_raw, group_name, tags_raw in _load_host_metadata(cur):
            host_id = str(host_id_raw)
            if group_name is not None and str(group_name) in group_targets:
                suppressed.add(host_id)
                continue
            tags = tags_raw if isinstance(tags_raw, dict) else {}
            for tag_expr in tag_targets:
                if _match_tag(tags, tag_expr):
                    suppressed.add(host_id)
                    break

    return suppressed


def _load_active_silences(
    cur: Any,
    eval_now: datetime,
    host_rows_cache: list[tuple[Any, ...]] | None = None,
) -> tuple[_SilenceRules, list[tuple[Any, ...]] | None]:
    """Load active, non-expired alert_silences for the current RLS tenant."""
    cur.execute(
        """
        SELECT rule_id, target_type, target_value
        FROM alert_silences
        WHERE cancelled_at IS NULL AND starts_at <= %s AND ends_at > %s
        """,
        (eval_now, eval_now),
    )
    rows = cur.fetchall()
    silence_all = False
    silenced_rule_ids: set[str] = set()
    silenced_hosts: set[str] = set()
    silenced_rule_hosts: set[tuple[str, str]] = set()
    meta_rows = host_rows_cache

    for row in rows:
        if not isinstance(row, (tuple, list)) or len(row) < 3:
            continue
        rule_id_raw, t_type_raw, t_val_raw = row[0], row[1], row[2]
        t_type = str(t_type_raw)
        t_val = str(t_val_raw or "")
        rule_id_str = str(rule_id_raw) if rule_id_raw is not None else None

        if t_type == "all" and rule_id_str is None:
            silence_all = True
        elif t_type == "all" and rule_id_str is not None:
            silenced_rule_ids.add(rule_id_str)
        elif t_type == "rule":
            target_rule = rule_id_str or t_val
            if target_rule:
                silenced_rule_ids.add(target_rule)
        elif t_type in ("host", "group", "tag"):
            if t_type == "host":
                matched_hosts = {t_val} if t_val else set()
            else:
                if meta_rows is None:
                    meta_rows = _load_host_metadata(cur)
                matched_hosts = _resolve_hosts_for_target(meta_rows, t_type, t_val)
            if rule_id_str is not None:
                for h in matched_hosts:
                    silenced_rule_hosts.add((rule_id_str, h))
            else:
                silenced_hosts.update(matched_hosts)

    return (
        _SilenceRules(
            silence_all=silence_all,
            silenced_rule_ids=frozenset(silenced_rule_ids),
            silenced_hosts=frozenset(silenced_hosts),
            silenced_rule_hosts=frozenset(silenced_rule_hosts),
        ),
        meta_rows,
    )


def _parse_channel_ids(raw: Any) -> list[str]:
    if not raw:
        return []
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except json.JSONDecodeError:
            return []
    if not isinstance(raw, list):
        return []
    return [str(x) for x in raw if x is not None]


def _unpack_rule_row(
    rule_row: tuple[Any, ...],
) -> tuple[str, str, str, str, float, int, str, str, str, str, list[str]]:
    rule_id = str(rule_row[0])
    rule_name = str(rule_row[1])
    metric_name = str(rule_row[2])
    op_str = str(rule_row[3])
    threshold = float(rule_row[4])
    win_s = int(rule_row[5])
    agg = str(rule_row[6])
    sev = str(rule_row[7])
    target_type = str(rule_row[8]) if len(rule_row) > 8 and rule_row[8] else "all"
    target_value = str(rule_row[9]) if len(rule_row) > 9 and rule_row[9] is not None else ""
    channel_ids = _parse_channel_ids(rule_row[10]) if len(rule_row) > 10 else []
    return (
        rule_id,
        rule_name,
        metric_name,
        op_str,
        threshold,
        win_s,
        agg,
        sev,
        target_type,
        target_value,
        channel_ids,
    )


def _unpack_channels(rows: list[tuple[Any, ...]]) -> list[tuple[str | None, str, str]]:
    channels: list[tuple[str | None, str, str]] = []
    for row in rows:
        if not isinstance(row, (tuple, list)) or not row:
            continue
        if len(row) == 1:
            channels.append((None, str(row[0]), "webhook"))
        elif len(row) == 2:
            channels.append((str(row[0]), str(row[1]), "webhook"))
        else:
            channels.append((str(row[0]), str(row[1]), str(row[2] or "webhook")))
    return channels


def _select_urls_for_rule(
    channels: list[tuple[str | None, str, str]],
    rule_channel_ids: list[str],
) -> list[str]:
    http_channels = [
        (cid, url) for cid, url, ctype in channels if ctype != "email" and url.strip() != ""
    ]
    if rule_channel_ids:
        wanted = set(rule_channel_ids)
        return [url for cid, url in http_channels if cid is not None and cid in wanted]
    return [url for _, url in http_channels]


def _coerce_uuid(value: str) -> UUID:
    try:
        return UUID(str(value))
    except ValueError:
        return uuid5(NAMESPACE_URL, str(value))


def _normalize_severity(raw: str) -> AlertSeverity:
    lowered = (raw or "warning").strip().lower()
    if lowered in {"info", "warning", "minor", "major", "critical", "cleared"}:
        return lowered  # type: ignore[return-value]
    return "warning"


def _firing_to_normalized_input(tenant_id: str, firing: AlertFiring) -> NormalizedAlertInput:
    tenant_uuid = _coerce_uuid(tenant_id)
    source_instance_id = uuid5(NAMESPACE_URL, f"zenvora:evaluator:{tenant_uuid}")
    external_alert_id = f"{firing.rule_id}:{firing.host_id}:{int(firing.fired_at.timestamp())}"
    payload_json = redact_and_bound_payload(
        {
            "rule_id": firing.rule_id,
            "host_id": firing.host_id,
            "metric_name": firing.metric_name,
            "value": firing.value,
            "threshold": firing.threshold,
            "severity": firing.severity,
        }
    )
    return NormalizedAlertInput(
        tenant_id=tenant_uuid,
        source_instance_id=source_instance_id,
        source_type="zenvora_evaluator",
        external_alert_id=external_alert_id,
        status="firing",
        severity=_normalize_severity(firing.severity),
        original_severity=firing.severity or "warning",
        title=firing.title,
        summary=firing.summary,
        host_id=firing.host_id,
        entity_hint=firing.entity_id or firing.host_id,
        rule_id=firing.rule_id,
        metric_name=firing.metric_name,
        metric_value=firing.value,
        threshold=firing.threshold,
        timestamps=AlertTimestamps(
            source_event_time=firing.fired_at,
            observed_time=firing.fired_at,
            collected_time=firing.fired_at,
            ingested_time=firing.fired_at,
        ),
        original_payload_json=payload_json,
    )


def _dispatch_correlation(
    cur: Any,
    tenant_id: str,
    firing: AlertFiring,
    mode: str,
) -> CorrelationResult:
    if mode == "active":
        norm_item = _firing_to_normalized_input(tenant_id, firing)
        event = process_alert_event(cur, tenant_id, norm_item, now=firing.fired_at)
        explanation = event.correlation_explanation
        created = (
            event.status == "firing"
            and event.incident_id is not None
            and explanation is not None
            and explanation.reason == "root_alert"
        )
        return CorrelationResult(
            incident_id=str(event.incident_id) if event.incident_id is not None else "",
            created=created,
            hop_distance=explanation.hop_distance if explanation is not None else 0,
            correlation_reason=(
                explanation.reason
                if explanation is not None
                else (event.suppression_state.reason or event.status)
            ),
            entity_id=(
                str(event.entity_id) if event.entity_id is not None else firing.entity_id
            ),
            severity=event.severity,
        )

    corr = correlate_alert_firing(
        cur,
        tenant_id,
        firing,
        window_seconds=300,
    )
    if mode == "shadow":
        try:
            tenant_uuid = _coerce_uuid(tenant_id)
            policy = load_active_policy(cur, tenant_id)
            norm_item = _firing_to_normalized_input(tenant_id, firing)
            shadow_event = AlertEvent(
                tenant_id=tenant_uuid,
                source_instance_id=norm_item.source_instance_id,
                alert_event_id=uuid5(
                    NAMESPACE_URL,
                    f"shadow:{tenant_uuid}:{norm_item.external_alert_id}",
                ),
                fingerprint=norm_item.external_alert_id,
                external_alert_id=norm_item.external_alert_id,
                source_type=norm_item.source_type,
                entity_id=UUID(firing.entity_id) if firing.entity_id else None,
                host_id=firing.host_id,
                rule_id=firing.rule_id,
                metric_name=firing.metric_name,
                metric_value=firing.value,
                threshold=firing.threshold,
                status="firing",
                severity=norm_item.severity,
                original_severity=norm_item.original_severity,
                title=norm_item.title,
                summary=norm_item.summary,
                suppression_state=SuppressionState(suppressed=False),
                timestamps=norm_item.timestamps,
                original_payload_json=norm_item.original_payload_json,
            )
            dry_run = evaluate_policy_dry_run(cur, tenant_id, policy, [shadow_event])
            ob_res = dry_run[0] if dry_run else {}
            logger.info(
                "open_box_shadow_diff legacy_incident_id=%s legacy_reason=%s "
                "open_box_rule_id=%s reason=%s",
                corr.incident_id,
                corr.correlation_reason,
                ob_res.get("rule_id"),
                ob_res.get("reason"),
            )
        except Exception as exc:
            logger.warning("open_box_shadow_evaluation_failed: %s", exc)
    return corr


async def evaluate_once(
    settings: Settings | None = None,
    *,
    pg_connect: Callable[[str], AbstractContextManager[Any]] = _default_pg_connect,
    ch_connect: Callable[[Settings], Any] = _default_ch_connect,
    http_client: httpx.AsyncClient | None = None,
    allow_private_webhooks: bool | None = None,
    now: datetime | None = None,
) -> list[EvaluatedIncident]:
    """Evaluate all enabled alert_rules for all active tenants once."""
    cfg = settings or get_settings()
    eval_now = now or datetime.now(UTC)
    allow_private = (
        _allow_private_webhooks() if allow_private_webhooks is None else allow_private_webhooks
    )

    with pg_connect(cfg.pg_app_dsn) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT tenant_id FROM list_active_tenant_ids()")
            tenant_ids = [str(r[0]) for r in cur.fetchall()]

    if not tenant_ids:
        return []

    ch_client = ch_connect(cfg)
    close_http = http_client is None
    client = http_client or httpx.AsyncClient(timeout=5.0)
    triggered: list[EvaluatedIncident] = []

    try:
        for tenant_id in tenant_ids:
            pending_notifications: list[tuple[EvaluatedIncident, dict[str, Any], list[str]]] = []

            with pg_connect(cfg.pg_app_dsn) as conn:
                with conn.transaction():
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT set_config('app.tenant_id', %s, true)",
                            (tenant_id,),
                        )
                        cur.execute(
                            """
                            SELECT id, name, metric_name, operator, threshold,
                                   window_seconds, aggregation, severity,
                                   target_type, target_value, channel_ids
                            FROM alert_rules
                            WHERE enabled = true
                            """
                        )
                        rules = cur.fetchall()
                        if not rules:
                            continue

                        cur.execute(
                            """
                            SELECT id, url, channel_type
                            FROM webhook_targets
                            WHERE enabled = true
                            """
                        )
                        channels = _unpack_channels(cur.fetchall())
                        suppressed_hosts = _load_suppressed_hosts(cur, eval_now)
                        silences, host_meta_cache = _load_active_silences(cur, eval_now)

                        for rule_row in rules:
                            (
                                rule_id,
                                rule_name,
                                metric_name,
                                op_str,
                                threshold,
                                win_s,
                                agg,
                                sev,
                                target_type,
                                target_value,
                                rule_channel_ids,
                            ) = _unpack_rule_row(rule_row)
                            op_fn = _OP_FUNCS.get(op_str)
                            if op_fn is None:
                                logger.warning(
                                    "Skipping rule %s with unsupported operator %r",
                                    rule_id,
                                    op_str,
                                )
                                continue

                            eval_error: str | None = None
                            eval_error_code: str | None = None
                            rule_fired = False

                            try:
                                host_values = _evaluate_rule_ch(
                                    ch_client,
                                    tenant_id=tenant_id,
                                    metric_name=metric_name,
                                    aggregation=agg,
                                    window_seconds=win_s,
                                    now=eval_now,
                                )
                            except Exception as exc:
                                eval_error_code = "query_error"
                                eval_error = f"Metric query failed: {exc}"
                                host_values = []

                            if eval_error is None and not host_values:
                                try:
                                    if _check_metric_exists_ch(ch_client, tenant_id, metric_name):
                                        eval_error_code = "no_data"
                                        eval_error = "No data received in evaluation window"
                                    else:
                                        eval_error_code = "metric_not_found"
                                        eval_error = "Metric not found in ingested telemetry"
                                except Exception:
                                    eval_error_code = "no_data"
                                    eval_error = "No data received in evaluation window"

                            allowed_hosts: set[str] | None = None
                            if target_type != "all" and target_value:
                                if target_type == "host":
                                    allowed_hosts = {target_value}
                                else:
                                    if host_meta_cache is None:
                                        host_meta_cache = _load_host_metadata(cur)
                                    allowed_hosts = _resolve_hosts_for_target(
                                        host_meta_cache, target_type, target_value
                                    )

                            rule_urls = _select_urls_for_rule(channels, rule_channel_ids)

                            for host_id, val in host_values:
                                if allowed_hosts is not None and host_id not in allowed_hosts:
                                    continue
                                if host_id in suppressed_hosts or silences.is_suppressed(
                                    rule_id, host_id
                                ):
                                    logger.info(
                                        "Suppressing alert for rule %s host %s (muted/maintenance)",
                                        rule_id,
                                        host_id,
                                    )
                                    continue
                                if not op_fn(val, threshold):
                                    continue

                                title = f"{rule_name} on {host_id}"
                                summary = (
                                    f"{agg}({metric_name})={val:.4g} {op_str} "
                                    f"{threshold:.4g} over {win_s}s"
                                )
                                firing = AlertFiring(
                                    rule_id=rule_id,
                                    host_id=host_id,
                                    metric_name=metric_name,
                                    value=val,
                                    threshold=threshold,
                                    severity=sev,
                                    title=title,
                                    summary=summary,
                                    fired_at=eval_now,
                                )
                                corr = _dispatch_correlation(
                                    cur,
                                    tenant_id,
                                    firing,
                                    cfg.open_box_correlation_mode,
                                )
                                if not corr.created:
                                    continue

                                rule_fired = True
                                incident_id = corr.incident_id
                                payload = {
                                    "incident_id": incident_id,
                                    "tenant_id": tenant_id,
                                    "rule_id": rule_id,
                                    "rule_name": rule_name,
                                    "host_id": host_id,
                                    "metric_name": metric_name,
                                    "value": val,
                                    "threshold": threshold,
                                    "severity": sev,
                                    "title": title,
                                    "summary": summary,
                                    "triggered_at": eval_now.isoformat(),
                                }
                                item = EvaluatedIncident(
                                    incident_id=incident_id,
                                    tenant_id=tenant_id,
                                    rule_id=rule_id,
                                    host_id=host_id,
                                    value=val,
                                    threshold=threshold,
                                    webhooks_dispatched=0,
                                )
                                pending_notifications.append((item, payload, rule_urls))

                            cur.execute(
                                """
                                UPDATE alert_rules
                                SET last_eval_at = %s,
                                    last_eval_error = %s,
                                    last_eval_error_code = %s,
                                    last_triggered_at = CASE
                                        WHEN %s THEN %s ELSE last_triggered_at
                                    END
                                WHERE id = %s
                                """,
                                (
                                    eval_now,
                                    eval_error,
                                    eval_error_code,
                                    rule_fired,
                                    eval_now,
                                    rule_id,
                                ),
                            )

            for item, payload, urls in pending_notifications:
                dispatched = 0
                for raw_url in urls:
                    try:
                        # [HUMAN REVIEW] Re-validate URL before outbound dispatch
                        safe_url = validate_webhook_url(raw_url, allow_private=allow_private)
                        resp = await client.post(safe_url, json=payload)
                        resp.raise_for_status()
                        dispatched += 1
                    except SSRFValidationError as exc:
                        logger.warning("Blocked webhook URL %r: %s", raw_url, exc)
                    except httpx.HTTPError as exc:
                        logger.warning("Webhook delivery failed for %r: %s", raw_url, exc)

                triggered.append(
                    EvaluatedIncident(
                        incident_id=item.incident_id,
                        tenant_id=item.tenant_id,
                        rule_id=item.rule_id,
                        host_id=item.host_id,
                        value=item.value,
                        threshold=item.threshold,
                        webhooks_dispatched=dispatched,
                    )
                )
    finally:
        if hasattr(ch_client, "close"):
            ch_client.close()
        if close_http:
            await client.aclose()

    return triggered


async def run_loop() -> None:
    interval = float(os.environ.get("ZENVORA_EVALUATOR_INTERVAL_SECONDS", "30"))
    stop_event = asyncio.Event()

    def _handle_stop(*_: Any) -> None:
        stop_event.set()

    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            asyncio.get_running_loop().add_signal_handler(sig, _handle_stop)
        except NotImplementedError:
            pass

    while not stop_event.is_set():
        try:
            await evaluate_once()
        except Exception:
            logger.exception("Alert evaluation cycle failed")
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=interval)
        except TimeoutError:
            continue

"""Unit and pipeline tests for Phase 52 open-box correlation, normalizers, and suppression."""

from __future__ import annotations

import json
import logging
from collections import deque
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from ai.correlation.engine import AlertFiring, find_k_hop_neighborhood
from ai.correlation.models import (
    AlertEnrichment,
    AlertEvent,
    AlertTimestamps,
    AuditPolicy,
    CorrelationRule,
    FlappingPolicy,
    MaintenanceWindowCheckPolicy,
    NormalizedAlertInput,
    OpenBoxCorrelationPolicy,
    ParentDownPolicy,
    SuppressionPolicy,
    SuppressionState,
    WebhookContext,
    bound_labels,
    default_open_box_policy,
    redact_and_bound_payload,
)
from ai.correlation.normalizers import (
    CATALOG_TEMPLATES,
    SUPPORTED_SOURCE_TYPES,
    normalize_webhook_payload,
)
from ai.correlation.pipeline import (
    evaluate_policy_dry_run,
    process_alert_event,
    process_webhook_batch,
)
from ai.correlation.suppression import StormCircuitBreaker, evaluate_suppression
from app.evaluator import _dispatch_correlation
from pydantic import ValidationError

TENANT_A = UUID("00000000-0000-0000-0000-000000000001")
SOURCE_INST_A = UUID("11111111-1111-1111-1111-111111111111")
ENDPOINT_A = UUID("22222222-2222-2222-2222-222222222222")


class InMemoryOpenBoxCursor:
    """In-memory Postgres cursor simulating Phase 52 alert_events, suppression, and topology."""

    def __init__(self) -> None:
        self.entities: dict[str, dict[str, Any]] = {}
        self.host_metadata: list[dict[str, Any]] = []
        self.relationships: list[dict[str, Any]] = []
        self.incidents: dict[str, dict[str, Any]] = {}
        self.incident_alerts: list[dict[str, Any]] = []
        self.incident_status_history: list[dict[str, Any]] = []
        self.alert_events: dict[str, dict[str, Any]] = {}
        self.maintenance_windows: list[dict[str, Any]] = []
        self.alert_silences: list[dict[str, Any]] = []
        self.flapping_state: dict[tuple[str, str, str], dict[str, Any]] = {}
        self.storm_breakers: dict[tuple[str, str], dict[str, Any]] = {}
        self.policies: dict[str, dict[str, Any]] = {}
        self._rows: list[tuple[Any, ...]] = []
        self._one: tuple[Any, ...] | None = None

    def add_entity(
        self,
        entity_id: str,
        host_id: str,
        entity_type: str = "host",
        attributes: dict[str, Any] | None = None,
    ) -> None:
        self.entities[entity_id] = {
            "id": entity_id,
            "external_id": host_id,
            "name": host_id,
            "entity_type": entity_type,
            "attributes": attributes or {"host_id": host_id},
        }

    def add_edge(
        self,
        src_id: str,
        dst_id: str,
        relationship_type: str = "depends_on",
        confidence: float = 0.9,
        source: str = "observed",
    ) -> None:
        self.relationships.append(
            {
                "source_entity_id": src_id,
                "target_entity_id": dst_id,
                "relationship_type": relationship_type,
                "confidence": confidence,
                "source": source,
            }
        )

    def _bfs_k_hop(
        self,
        start_id: str,
        max_hops: int,
        min_confidence: float,
        prov_kinds: list[str],
    ) -> list[tuple[str, int, list[str]]]:
        adj: dict[str, list[str]] = {}
        for rel in self.relationships:
            if float(rel["confidence"]) < min_confidence:
                continue
            if prov_kinds and rel["source"] not in prov_kinds:
                continue
            s, t = rel["source_entity_id"], rel["target_entity_id"]
            adj.setdefault(s, []).append(t)
            adj.setdefault(t, []).append(s)

        visited: dict[str, tuple[int, list[str]]] = {start_id: (0, [start_id])}
        queue: deque[tuple[str, int, list[str]]] = deque([(start_id, 0, [start_id])])
        while queue:
            cur_id, dist, path = queue.popleft()
            if dist >= max_hops:
                continue
            for nxt in adj.get(cur_id, ()):
                if nxt not in visited:
                    nxt_path = [*path, nxt]
                    visited[nxt] = (dist + 1, nxt_path)
                    queue.append((nxt, dist + 1, nxt_path))
        return [
            (eid, hop, path)
            for eid, (hop, path) in sorted(visited.items(), key=lambda x: x[1][0])
        ]

    def _bfs_upstream_parents(
        self,
        start_id: str,
        max_hops: int,
        min_confidence: float,
        rel_types: list[str],
    ) -> list[tuple[str, int]]:
        visited: dict[str, int] = {start_id: 0}
        queue: deque[tuple[str, int]] = deque([(start_id, 0)])
        while queue:
            cur_id, dist = queue.popleft()
            if dist >= max_hops:
                continue
            for rel in self.relationships:
                if float(rel["confidence"]) < min_confidence:
                    continue
                if rel["relationship_type"] not in rel_types:
                    continue
                if rel["relationship_type"] == "contains" and rel["target_entity_id"] == cur_id:
                    parent = rel["source_entity_id"]
                elif rel["relationship_type"] != "contains" and rel["source_entity_id"] == cur_id:
                    parent = rel["target_entity_id"]
                else:
                    continue
                if parent not in visited:
                    visited[parent] = dist + 1
                    queue.append((parent, dist + 1))
        return sorted(
            [(eid, hop) for eid, hop in visited.items() if hop >= 1],
            key=lambda x: x[1],
        )

    def execute(self, sql: str, params: Any = None) -> None:
        self._rows = []
        self._one = None

        if "FROM open_box_correlation_policies" in sql:
            tenant_id = str(params[0])
            pol = self.policies.get(tenant_id)
            if pol is not None:
                self._one = (pol,)
            return

        if "FROM entities" in sql:
            if len(params) == 5:
                candidates = set(params[1])
                for eid, ent in self.entities.items():
                    attrs = ent.get("attributes") or {}
                    if (
                        ent["external_id"] in candidates
                        or ent["name"] in candidates
                        or attrs.get("host_id") in candidates
                        or attrs.get("ip_address") in candidates
                    ):
                        self._one = (eid, attrs)
                        break
            else:
                ext_id, name = params
                for eid, ent in self.entities.items():
                    if ent["external_id"] == ext_id or ent["name"] == name:
                        self._one = (eid,)
                        break
            return

        if "FROM host_metadata" in sql:
            _, host_lookup, _ = params
            for row in self.host_metadata:
                if row["host_id"] == host_lookup or row["hostname"] == host_lookup:
                    self._one = (
                        row["id"],
                        row.get("tags", {}),
                        row.get("group_name"),
                        row.get("owner"),
                    )
                    break
            return

        if "WITH RECURSIVE k_neighbors" in sql:
            start_id = str(params[0])
            max_hops = int(params[2])
            min_conf = float(params[3])
            prov_kinds = list(params[4]) if len(params) == 5 else []
            self._rows = self._bfs_k_hop(start_id, max_hops, min_conf, prov_kinds)
            return

        if "WITH RECURSIVE upstream" in sql:
            start_id = str(params[0])
            max_hops = int(params[2])
            min_conf = float(params[4])
            rel_types = list(params[5])
            self._rows = self._bfs_upstream_parents(start_id, max_hops, min_conf, rel_types)
            return

        if "WITH RECURSIVE neighbors" in sql:
            start_id = str(params[0])
            self._rows = [
                (eid, hop) for eid, hop, _ in self._bfs_k_hop(start_id, 2, 0.0, [])
            ]
            return

        if "INSERT INTO storm_circuit_breakers" in sql:
            (
                tenant_id, source_id, state, win_start,
                ev_cnt, thresh, tripped_at, cooldown, upd,
            ) = params
            self.storm_breakers[(str(tenant_id), str(source_id))] = {
                "state": state,
                "event_count": ev_cnt,
                "threshold_per_minute": thresh,
                "tripped_at": tripped_at,
                "cooldown_until": cooldown,
                "updated_at": upd,
            }
            return

        if "FROM maintenance_windows" in sql:
            tenant_id, now_ts = str(params[0]), params[1]
            rows = []
            for mw in self.maintenance_windows:
                if (
                    mw["tenant_id"] == tenant_id
                    and mw.get("cancelled_at") is None
                    and mw["starts_at"] <= now_ts <= mw["ends_at"]
                ):
                    rows.append((mw["id"], mw["target_type"], mw["target_value"], mw["ends_at"]))
            self._rows = rows
            return

        if "FROM alert_silences" in sql:
            tenant_id, now_ts, _ = str(params[0]), params[1], params[2]
            rows = []
            for s in self.alert_silences:
                if (
                    s["tenant_id"] == tenant_id
                    and s.get("cancelled_at") is None
                    and s["starts_at"] <= now_ts < s["ends_at"]
                ):
                    rows.append(
                        (s["target_type"], s["target_value"], s.get("rule_id"), s["ends_at"])
                    )
            self._rows = rows
            return

        if "FROM alert_flapping_state" in sql:
            key = (str(params[0]), str(params[1]), str(params[2]))
            st = self.flapping_state.get(key)
            if st is not None:
                self._one = (
                    st["transition_timestamps"],
                    st["flapping_state"],
                    st["last_status"],
                    st["last_transition_at"],
                )
            return

        if "INSERT INTO alert_flapping_state" in sql:
            tenant_id, source_id, fp, ts_list, f_state, last_status, last_tr, upd = params
            self.flapping_state[(str(tenant_id), str(source_id), str(fp))] = {
                "transition_timestamps": list(ts_list),
                "flapping_state": f_state,
                "last_status": last_status,
                "last_transition_at": last_tr,
                "updated_at": upd,
            }
            return

        if "SELECT COUNT(*)" in sql and "FROM alert_events" in sql:
            tenant_id, inc_id = str(params[0]), str(params[1])
            cnt = sum(
                1
                for ev in self.alert_events.values()
                if ev["tenant_id"] == tenant_id
                and ev["incident_id"] == inc_id
                and ev["status"] in ("firing", "acknowledged", "suppressed")
            )
            self._one = (cnt,)
            return

        if "FROM alert_events" in sql and "entity_id = ANY" in sql:
            tenant_id, ancestors = str(params[0]), set(str(a) for a in params[1])
            matches = [
                ev
                for ev in self.alert_events.values()
                if ev["tenant_id"] == tenant_id
                and ev["entity_id"] in ancestors
                and ev["status"] == "firing"
                and ev["severity"] in ("critical", "major")
            ]
            matches.sort(key=lambda e: (0 if e["severity"] == "critical" else 1))
            if matches:
                self._one = (matches[0]["entity_id"],)
            return

        if (
            "FROM alert_events" in sql
            and "status IN ('firing', 'acknowledged', 'suppressed')" in sql
        ):
            tenant_id, source_id, fp = str(params[0]), str(params[1]), str(params[2])
            matches = [
                ev
                for ev in self.alert_events.values()
                if ev["tenant_id"] == tenant_id
                and ev["source_instance_id"] == source_id
                and ev["fingerprint"] == fp
                and ev["status"] in ("firing", "acknowledged", "suppressed")
            ]
            matches.sort(key=lambda e: e["created_at"], reverse=True)
            if matches:
                ev = matches[0]
                self._one = (
                    ev["id"],
                    ev["dedup_count"],
                    ev["flapping_state"],
                    ev["suppression_state"],
                    ev["incident_id"],
                    ev["status"],
                    ev["observed_time"],
                    ev["source_event_time"],
                )
            return

        if "FROM alert_events" in sql and "status IN ('resolved', 'auto_closed')" in sql:
            tenant_id, source_id, fp = str(params[0]), str(params[1]), str(params[2])
            matches = [
                ev
                for ev in self.alert_events.values()
                if ev["tenant_id"] == tenant_id
                and ev["source_instance_id"] == source_id
                and ev["fingerprint"] == fp
                and ev["status"] in ("resolved", "auto_closed")
            ]
            matches.sort(key=lambda e: e["updated_at"], reverse=True)
            if matches:
                self._one = (matches[0]["updated_at"],)
            return

        if "INSERT INTO alert_events" in sql:
            if "'resolved'" in sql:
                (
                    ev_id, tenant_id, source_id, fp, ext_id, src_type, entity_id,
                    host_id, rule_id, metric_name, metric_val, threshold,
                    sev, orig_sev, title, summary, supp_json, enrich_json,
                    src_time, obs_time, col_time, ing_time, payload_json, created_at, updated_at,
                ) = params
                status_val = "resolved"
            else:
                (
                    ev_id, tenant_id, source_id, fp, ext_id, src_type, entity_id,
                    host_id, rule_id, metric_name, metric_val, threshold,
                    status_val, sev, orig_sev, title, summary, supp_json, enrich_json,
                    src_time, obs_time, col_time, ing_time, payload_json, created_at, updated_at,
                ) = params
            self.alert_events[str(ev_id)] = {
                "id": str(ev_id),
                "tenant_id": str(tenant_id),
                "source_instance_id": str(source_id),
                "fingerprint": str(fp),
                "external_alert_id": ext_id,
                "source_type": src_type,
                "entity_id": str(entity_id) if entity_id else None,
                "host_id": host_id,
                "rule_id": rule_id,
                "metric_name": metric_name,
                "metric_value": metric_val,
                "threshold": threshold,
                "status": status_val,
                "severity": sev,
                "original_severity": orig_sev,
                "title": title,
                "summary": summary,
                "dedup_count": 1,
                "flapping_state": "stable",
                "suppression_state": json.loads(supp_json),
                "enrichment": json.loads(enrich_json),
                "incident_id": None,
                "correlation_explanation": None,
                "source_event_time": src_time,
                "observed_time": obs_time,
                "collected_time": col_time,
                "ingested_time": ing_time,
                "original_payload_json": payload_json,
                "created_at": created_at,
                "updated_at": updated_at,
            }
            return

        if "UPDATE alert_events" in sql and "SET status = 'resolved'" in sql:
            sev, orig_sev, col_time, ing_time, upd_at, tenant_id, ev_id = params
            ev = self.alert_events[str(ev_id)]
            ev["status"] = "resolved"
            ev["severity"] = sev
            ev["original_severity"] = orig_sev
            ev["collected_time"] = col_time
            ev["ingested_time"] = ing_time
            ev["updated_at"] = upd_at
            return

        if "UPDATE alert_events" in sql and "SET dedup_count =" in sql:
            (
                dedup_cnt, sev, orig_sev, title, summary, metric_val, threshold,
                enrich_json, col_time, ing_time, upd_at, tenant_id, ev_id,
            ) = params
            ev = self.alert_events[str(ev_id)]
            ev["dedup_count"] = dedup_cnt
            ev["severity"] = sev
            ev["original_severity"] = orig_sev
            ev["title"] = title
            ev["summary"] = summary
            ev["metric_value"] = metric_val
            ev["threshold"] = threshold
            ev["enrichment"] = json.loads(enrich_json)
            ev["collected_time"] = col_time
            ev["ingested_time"] = ing_time
            ev["updated_at"] = upd_at
            return

        if "UPDATE alert_events" in sql and "SET status = %s" in sql:
            st, flap, supp_json, inc_id, expl_json, upd_at, tenant_id, ev_id = params
            ev = self.alert_events[str(ev_id)]
            ev["status"] = st
            ev["flapping_state"] = flap
            ev["suppression_state"] = json.loads(supp_json)
            ev["incident_id"] = str(inc_id) if inc_id is not None else None
            ev["correlation_explanation"] = json.loads(expl_json) if expl_json else None
            ev["updated_at"] = upd_at
            return

        if "FROM incidents AS i" in sql and "COALESCE(i.correlation_tags" in sql:
            tenant_id, window_start, max_alerts = str(params[0]), params[1], int(params[2])
            cands = []
            for inc in self.incidents.values():
                if (
                    inc["tenant_id"] == tenant_id
                    and inc["status"] == "open"
                    and inc["updated_at"] >= window_start
                    and inc.get("alert_count", 1) < max_alerts
                ):
                    linked = [
                        a["entity_id"]
                        for a in self.incident_alerts
                        if a["incident_id"] == inc["id"] and a["entity_id"] is not None
                    ]
                    cands.append(
                        (
                            inc["id"],
                            inc["severity"],
                            inc["root_cause_entity_id"],
                            inc["host_id"],
                            inc.get("alert_count", 1),
                            inc.get("correlation_tags", {}),
                            linked,
                            inc["updated_at"],
                        )
                    )
            cands.sort(key=lambda r: r[7], reverse=True)
            self._rows = [row[:7] for row in cands[:50]]
            return

        if "FROM incidents AS i" in sql:
            if len(params) == 4:
                window_start, neighbor_ids, host_id, _ = params
                neighbor_set = set(neighbor_ids)
            else:
                window_start, host_id = params
                neighbor_set = set()
            cands = []
            for inc in self.incidents.values():
                if inc["status"] != "open" or inc["updated_at"] < window_start:
                    continue
                linked = {
                    a["entity_id"]
                    for a in self.incident_alerts
                    if a["incident_id"] == inc["id"] and a["entity_id"] is not None
                }
                if (
                    inc["root_cause_entity_id"] in neighbor_set
                    or inc["host_id"] == host_id
                    or bool(linked & neighbor_set)
                ):
                    cands.append(inc)
            cands.sort(key=lambda r: r["updated_at"], reverse=True)
            if cands:
                top = cands[0]
                self._one = (
                    top["id"],
                    top["severity"],
                    top["root_cause_entity_id"],
                    top["host_id"],
                )
            return

        if "FROM incidents" in sql and "root_cause_entity_id = %s" in sql:
            tenant_id, parent_entity_id = str(params[0]), str(params[1])
            matches = [
                inc
                for inc in self.incidents.values()
                if inc["tenant_id"] == tenant_id
                and inc["status"] == "open"
                and inc["root_cause_entity_id"] == parent_entity_id
            ]
            matches.sort(key=lambda r: r["updated_at"], reverse=True)
            if matches:
                self._one = (matches[0]["id"],)
            return

        if "UPDATE incidents" in sql and "SET status = 'resolved'" in sql:
            now_ts, tenant_id, inc_id = params
            inc = self.incidents.get(str(inc_id))
            if inc and inc["tenant_id"] == str(tenant_id) and inc["status"] == "open":
                inc["status"] = "resolved"
                inc["updated_at"] = max(inc["updated_at"], now_ts)
                self._one = (inc["id"],)
            return

        if "UPDATE incidents" in sql and "correlation_tags =" in sql:
            fired_at, new_sev, tags_json, _tenant_id, inc_id = params
            inc = self.incidents[str(inc_id)]
            inc["updated_at"] = max(inc["updated_at"], fired_at)
            inc["severity"] = new_sev
            inc["alert_count"] = inc.get("alert_count", 1) + 1
            inc["correlation_tags"] = json.loads(tags_json)
            return

        if "UPDATE incidents" in sql and "alert_count = COALESCE" in sql:
            now_ts, _, inc_id = params
            inc = self.incidents[str(inc_id)]
            inc["updated_at"] = max(inc["updated_at"], now_ts)
            inc["alert_count"] = inc.get("alert_count", 1) + 1
            return

        if "UPDATE incidents" in sql:
            fired_at, new_sev, inc_id = params
            inc = self.incidents[str(inc_id)]
            inc["updated_at"] = max(inc["updated_at"], fired_at)
            inc["severity"] = new_sev
            return

        if "INSERT INTO incidents" in sql:
            if len(params) == 10:
                (
                    tenant_id, title, sev, root_id, host_id, summary,
                    rule_id, dedup_key, tags_json, updated_at,
                ) = params
                tags_dict = json.loads(tags_json)
            else:
                (
                    tenant_id, title, sev, root_id, host_id, summary,
                    rule_id, dedup_key, updated_at,
                ) = params
                tags_dict = {}
            for inc in self.incidents.values():
                if inc["status"] == "open" and inc["dedup_key"] == dedup_key:
                    self._one = None
                    return
            inc_id = str(uuid4())
            self.incidents[inc_id] = {
                "id": inc_id,
                "tenant_id": str(tenant_id),
                "title": title,
                "status": "open",
                "severity": sev,
                "root_cause_entity_id": root_id,
                "host_id": host_id,
                "summary": summary,
                "rule_id": rule_id,
                "dedup_key": dedup_key,
                "alert_count": 1,
                "correlation_tags": tags_dict,
                "updated_at": updated_at,
            }
            self._one = (inc_id,)
            return

        if "INSERT INTO incident_alerts" in sql:
            if len(params) == 14:
                (
                    tenant_id, inc_id, rule_id, entity_id, host_id,
                    metric_name, val, threshold, sev, hop_dist,
                    reason, fired_at, ev_id, expl_json,
                ) = params
            else:
                (
                    tenant_id, inc_id, rule_id, entity_id, host_id,
                    metric_name, val, threshold, sev, hop_dist,
                    reason, fired_at,
                ) = params
                ev_id = None
                expl_json = None
            for row in self.incident_alerts:
                if (
                    row["incident_id"] == inc_id
                    and row["rule_id"] == rule_id
                    and row["host_id"] == host_id
                    and row["fired_at"] == fired_at
                ):
                    return
            self.incident_alerts.append(
                {
                    "tenant_id": tenant_id,
                    "incident_id": inc_id,
                    "rule_id": rule_id,
                    "entity_id": entity_id,
                    "host_id": host_id,
                    "metric_name": metric_name,
                    "value": val,
                    "threshold": threshold,
                    "severity": sev,
                    "hop_distance": hop_dist,
                    "correlation_reason": reason,
                    "fired_at": fired_at,
                    "alert_event_id": ev_id,
                    "correlation_explanation": json.loads(expl_json) if expl_json else None,
                }
            )
            return

        if "INSERT INTO incident_status_history" in sql:
            tenant_id, inc_id, detail = params
            self.incident_status_history.append(
                {
                    "tenant_id": tenant_id,
                    "incident_id": inc_id,
                    "detail": json.loads(detail),
                }
            )
            return

    def fetchone(self) -> tuple[Any, ...] | None:
        return self._one

    def fetchall(self) -> list[tuple[Any, ...]]:
        return list(self._rows)


def _ctx(source_type: str) -> WebhookContext:
    now = datetime(2026, 12, 17, 18, 0, 0, tzinfo=UTC)
    return WebhookContext(
        tenant_id=TENANT_A,
        source_instance_id=SOURCE_INST_A,
        endpoint_id=ENDPOINT_A,
        source_type=source_type,
        collected_time=now,
        ingested_time=now,
    )


def _make_norm_input(
    *,
    ext_id: str,
    host_id: str = "web-01.prod.local",
    entity_hint: str | None = None,
    status: str = "firing",
    severity: str = "critical",
    labels: dict[str, str] | None = None,
    observed_time: datetime | None = None,
) -> NormalizedAlertInput:
    ts = observed_time or datetime(2026, 12, 17, 18, 0, 0, tzinfo=UTC)
    return NormalizedAlertInput(
        tenant_id=TENANT_A,
        source_instance_id=SOURCE_INST_A,
        endpoint_id=ENDPOINT_A,
        source_type="generic_json",
        external_alert_id=ext_id,
        status=status,  # type: ignore[arg-type]
        severity=severity,  # type: ignore[arg-type]
        original_severity=severity.upper(),
        title=f"Alert {ext_id}",
        host_id=host_id,
        entity_hint=entity_hint or host_id,
        labels=labels or {},
        timestamps=AlertTimestamps(
            source_event_time=ts,
            observed_time=ts,
            collected_time=ts,
            ingested_time=ts,
        ),
        original_payload_json="{}",
    )


# ---------------------------------------------------------------------------
# 1. All 8 Webhook Normalizers + original_severity preservation
# ---------------------------------------------------------------------------


def test_all_8_catalog_normalizers_produce_valid_inputs() -> None:
    assert len(SUPPORTED_SOURCE_TYPES) == 8
    for source_type in SUPPORTED_SOURCE_TYPES:
        sample = CATALOG_TEMPLATES[source_type]["sample_payload"]
        items = normalize_webhook_payload(source_type, sample, None, _ctx(source_type))
        assert len(items) >= 1
        item = items[0]
        assert item.tenant_id == TENANT_A
        assert item.source_type == source_type
        assert item.original_severity
        assert item.external_alert_id


def test_pagerduty_v2_and_v3_and_alertmanager_multi_alert_batch() -> None:
    pd_v2 = {
        "messages": [
            {
                "id": "msg-v2-1",
                "event": "incident.resolved",
                "created_on": "2026-12-17T18:05:00Z",
                "incident": {
                    "id": "PV2-100",
                    "title": "API gateway 5xx",
                    "urgency": "high",
                    "service": {"id": "S1", "summary": "api-gw"},
                },
            }
        ]
    }
    v2_items = normalize_webhook_payload("pagerduty", pd_v2, None, _ctx("pagerduty"))
    assert len(v2_items) == 1
    assert v2_items[0].status == "resolved"
    assert v2_items[0].severity == "cleared"
    assert v2_items[0].original_severity == "high"

    am_batch = {
        "status": "firing",
        "alerts": [
            {
                "status": "firing",
                "fingerprint": "fp-1",
                "labels": {
                    "alertname": "DiskFull",
                    "severity": "critical",
                    "instance": "db-01:9100",
                },
                "annotations": {"summary": "Disk > 95%"},
            },
            {
                "status": "resolved",
                "fingerprint": "fp-2",
                "labels": {"alertname": "MemHigh", "severity": "warning", "instance": "db-02:9100"},
                "annotations": {"summary": "Mem recovered"},
            },
        ],
    }
    am_items = normalize_webhook_payload(
        "prometheus_alertmanager", am_batch, None, _ctx("prometheus_alertmanager")
    )
    assert len(am_items) == 2
    assert am_items[0].status == "firing"
    assert am_items[0].severity == "critical"
    assert am_items[0].original_severity == "critical"
    assert am_items[1].status == "resolved"
    assert am_items[1].severity == "cleared"
    assert am_items[1].original_severity == "warning"


# ---------------------------------------------------------------------------
# 2. Secret Redaction, Payload Cap (<= 16,384 B), Label Caps & Schema Bounds
# ---------------------------------------------------------------------------


def test_secret_redaction_and_payload_and_label_caps() -> None:
    raw = {
        "api_key": "super-secret-key",
        "nested": {"Authorization": "Bearer xyz", "password": "pw", "safe": "ok"},
        "blob": "x" * 25000,
    }
    bounded_json = redact_and_bound_payload(raw)
    assert "super-secret-key" not in bounded_json
    assert "Bearer xyz" not in bounded_json
    assert "[REDACTED]" in bounded_json
    assert len(bounded_json.encode("utf-8")) <= 16384

    many_labels = {f"k{i}": "v" * 200 for i in range(25)}
    capped = bound_labels(many_labels)
    assert len(capped) == 16
    assert all(len(v.encode("utf-8")) <= 128 for v in capped.values())

    with pytest.raises(ValidationError):
        AlertEnrichment(labels={f"k{i}": "v" for i in range(17)})
    with pytest.raises(ValidationError):
        AlertEnrichment(labels={"k": "v" * 129})
    with pytest.raises(ValidationError):
        AuditPolicy(llm_enabled=True)  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        AuditPolicy(require_explanation=False)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# 3. Fingerprint Deduplication, Resolved Transition & Incident Auto-Resolve
# ---------------------------------------------------------------------------


def test_fingerprint_dedup_resolved_and_auto_resolve_incident() -> None:
    cur = InMemoryOpenBoxCursor()
    e1 = str(uuid4())
    cur.add_entity(e1, "web-01.prod.local")
    t0 = datetime(2026, 12, 17, 18, 0, 0, tzinfo=UTC)

    ev1 = process_alert_event(cur, TENANT_A, _make_norm_input(ext_id="ext-1"), now=t0)
    assert ev1.dedup_count == 1
    assert ev1.incident_id is not None
    assert cur.incidents[str(ev1.incident_id)]["status"] == "open"

    # Duplicate firing increments dedup_count without creating a second incident
    ev2 = process_alert_event(
        cur, TENANT_A, _make_norm_input(ext_id="ext-1"), now=t0 + timedelta(seconds=30)
    )
    assert ev2.alert_event_id == ev1.alert_event_id
    assert ev2.dedup_count == 2
    assert len(cur.incidents) == 1

    # Resolved transition auto-resolves incident when no other active alerts remain
    ev3 = process_alert_event(
        cur,
        TENANT_A,
        _make_norm_input(ext_id="ext-1", status="resolved", severity="cleared"),
        now=t0 + timedelta(seconds=60),
    )
    assert ev3.status == "resolved"
    assert cur.incidents[str(ev1.incident_id)]["status"] == "resolved"
    assert len(cur.incident_status_history) == 1


# ---------------------------------------------------------------------------
# 4. All 4 Suppression Gates
# ---------------------------------------------------------------------------


def test_suppression_gate_maintenance_window_and_manual_silence() -> None:
    cur = InMemoryOpenBoxCursor()
    e1 = str(uuid4())
    cur.add_entity(e1, "web-01.prod.local")
    t0 = datetime(2026, 12, 17, 18, 0, 0, tzinfo=UTC)
    mw_id = str(uuid4())
    cur.maintenance_windows.append(
        {
            "id": mw_id,
            "tenant_id": str(TENANT_A),
            "target_type": "host",
            "target_value": "web-01.prod.local",
            "starts_at": t0 - timedelta(minutes=10),
            "ends_at": t0 + timedelta(minutes=20),
            "cancelled_at": None,
        }
    )

    ev_mw = process_alert_event(
        cur, TENANT_A, _make_norm_input(ext_id="mw-1", severity="major"), now=t0
    )
    assert ev_mw.status == "suppressed"
    assert ev_mw.suppression_state.reason == "maintenance_window"
    assert str(ev_mw.suppression_state.maintenance_window_id) == mw_id

    # Clear maintenance window, add manual silence
    cur.maintenance_windows.clear()
    cur.alert_silences.append(
        {
            "tenant_id": str(TENANT_A),
            "target_type": "tag",
            "target_value": "env=prod",
            "rule_id": None,
            "starts_at": t0 - timedelta(minutes=5),
            "ends_at": t0 + timedelta(minutes=15),
            "cancelled_at": None,
        }
    )
    ev_sil = process_alert_event(
        cur,
        TENANT_A,
        _make_norm_input(ext_id="sil-1", labels={"env": "prod"}),
        now=t0,
    )
    assert ev_sil.status == "suppressed"
    assert ev_sil.suppression_state.reason == "manual_silence"


def test_suppression_gate_flapping_enter_and_exit() -> None:
    cur = InMemoryOpenBoxCursor()
    t0 = datetime(2026, 12, 17, 18, 0, 0, tzinfo=UTC)
    policy = SuppressionPolicy(
        flapping=FlappingPolicy(
            enabled=True, window_seconds=300, enter_transition_count=3, exit_stable_seconds=600
        ),
        maintenance_window_check=MaintenanceWindowCheckPolicy(enabled=False),
        parent_down=ParentDownPolicy(enabled=False, relationship_types=["depends_on"]),
    )
    base_ev = AlertEvent(
        tenant_id=TENANT_A,
        source_instance_id=SOURCE_INST_A,
        alert_event_id=uuid4(),
        fingerprint="fp-flap",
        external_alert_id="flap-1",
        status="firing",
        severity="warning",
        original_severity="warning",
        title="Flapping check",
        suppression_state=SuppressionState(suppressed=False),
        timestamps=AlertTimestamps(observed_time=t0, collected_time=t0, ingested_time=t0),
        original_payload_json="{}",
    )

    # Alternate firing <-> resolved 3 times to enter flapping
    statuses = ["firing", "resolved", "firing", "resolved"]
    last_flap = "stable"
    last_supp = SuppressionState(suppressed=False)
    for idx, st in enumerate(statuses):
        ev = base_ev.model_copy(update={"status": st})
        last_supp, last_flap = evaluate_suppression(
            cur, TENANT_A, ev, policy, now=t0 + timedelta(seconds=idx * 20)
        )
    assert last_flap == "flapping"
    assert last_supp.suppressed is True
    assert last_supp.reason == "flapping_dampened"

    # After window + exit_stable_seconds with no transitions, flapping recovers
    rec_supp, rec_flap = evaluate_suppression(
        cur,
        TENANT_A,
        base_ev.model_copy(update={"status": "resolved"}),
        policy,
        now=t0 + timedelta(seconds=800),
    )
    assert rec_flap == "recovered"
    assert rec_supp.suppressed is False


def test_suppression_gate_parent_down_upstream_bfs_groups_under_parent() -> None:
    cur = InMemoryOpenBoxCursor()
    parent_id = str(uuid4())
    child_id = str(uuid4())
    cur.add_entity(parent_id, "core-sw-01")
    cur.add_entity(child_id, "web-01")
    cur.add_edge(child_id, parent_id, relationship_type="depends_on", confidence=0.95)
    t0 = datetime(2026, 12, 17, 18, 0, 0, tzinfo=UTC)

    parent_ev = process_alert_event(
        cur,
        TENANT_A,
        _make_norm_input(ext_id="parent-down", host_id="core-sw-01", severity="critical"),
        now=t0,
    )
    assert parent_ev.incident_id is not None

    child_ev = process_alert_event(
        cur,
        TENANT_A,
        _make_norm_input(ext_id="child-down", host_id="web-01", severity="major"),
        now=t0 + timedelta(seconds=10),
    )
    assert child_ev.status == "suppressed"
    assert child_ev.suppression_state.reason == "parent_down"
    assert str(child_ev.suppression_state.suppressed_by_entity_id) == parent_id
    assert child_ev.incident_id == parent_ev.incident_id
    assert child_ev.correlation_explanation is not None
    assert child_ev.correlation_explanation.reason == "parent_down_grouped"


# ---------------------------------------------------------------------------
# 5. StormCircuitBreaker
# ---------------------------------------------------------------------------


def test_storm_circuit_breaker_trips_event_and_incident_caps() -> None:
    t0 = datetime(2026, 12, 17, 18, 0, 0, tzinfo=UTC)
    breaker = StormCircuitBreaker(max_events_per_minute=2, max_incidents_per_minute=1)

    d1 = breaker.record_event(TENANT_A, SOURCE_INST_A, now=t0)
    assert d1.tripped is False
    assert d1.allow_new_incident is True
    breaker.record_incident(TENANT_A, SOURCE_INST_A, now=t0)

    # Second event hits incident cap (1/min) even before event cap (2/min)
    d2 = breaker.record_event(TENANT_A, SOURCE_INST_A, now=t0 + timedelta(seconds=1))
    assert d2.allow_new_incident is False

    # Third event trips event cap (>2/min), emits meta alert once, allows dedup updates
    d3 = breaker.record_event(TENANT_A, SOURCE_INST_A, now=t0 + timedelta(seconds=2))
    assert d3.tripped is True
    assert d3.mode == "storm_dampening"
    assert d3.emit_meta_alert is True
    assert d3.allow_dedup_updates is True
    assert d3.allow_new_incident is False

    d4 = breaker.record_event(TENANT_A, SOURCE_INST_A, now=t0 + timedelta(seconds=3))
    assert d4.tripped is True
    assert d4.emit_meta_alert is False


# ---------------------------------------------------------------------------
# 6. Priority-Ordered Correlation Rules (K-hop 0..4, Tags, Confidence/Provenance)
# ---------------------------------------------------------------------------


def _policy_with_rule(
    match_mode: str, max_hops: int = 3, **kwargs: Any
) -> OpenBoxCorrelationPolicy:
    base = default_open_box_policy(TENANT_A)
    rule = CorrelationRule(
        rule_id=f"rule-{match_mode}",
        priority=10,
        enabled=True,
        window_seconds=300,
        max_hops=max_hops,
        equality_tags=kwargs.get("equality_tags", []),
        match_mode=match_mode,  # type: ignore[arg-type]
        min_edge_confidence=kwargs.get("min_edge_confidence", 0.5),
        preferred_provenance_kinds=kwargs.get("preferred_provenance_kinds"),
        max_alerts_per_incident=50,
    )
    return base.model_copy(update={"correlation_rules": [rule]})


def test_open_box_correlation_modes_and_k_hop_filters() -> None:
    cur = InMemoryOpenBoxCursor()
    e1, e2, e3, e4 = str(uuid4()), str(uuid4()), str(uuid4()), str(uuid4())
    cur.add_entity(e1, "h1")
    cur.add_entity(e2, "h2")
    cur.add_entity(e3, "h3")
    cur.add_entity(e4, "h4")
    # 3-hop chain with high-confidence observed edges; e4 has low-confidence inferred edge
    cur.add_edge(e1, e2, confidence=0.9, source="observed")
    cur.add_edge(e2, e3, confidence=0.85, source="observed")
    cur.add_edge(e3, e4, confidence=0.3, source="inferred")

    # Verify find_k_hop_neighborhood filters by confidence and provenance
    neigh = find_k_hop_neighborhood(
        cur, e1, max_hops=3, min_edge_confidence=0.7, preferred_provenance_kinds=["observed"]
    )
    assert e3 in neigh and neigh[e3][0] == 2
    assert e4 not in neigh

    # tags_only groups unrelated hosts sharing equality_tags
    t0 = datetime(2026, 12, 17, 18, 0, 0, tzinfo=UTC)
    tags_policy = _policy_with_rule("tags_only", max_hops=0, equality_tags=["service", "env"])
    r1 = process_alert_event(
        cur,
        TENANT_A,
        _make_norm_input(ext_id="t-1", host_id="h1", labels={"service": "pay", "env": "prod"}),
        policy=tags_policy,
        now=t0,
    )
    r2 = process_alert_event(
        cur,
        TENANT_A,
        _make_norm_input(ext_id="t-2", host_id="h4", labels={"service": "pay", "env": "prod"}),
        policy=tags_policy,
        now=t0 + timedelta(seconds=15),
    )
    assert r2.incident_id == r1.incident_id
    assert r2.correlation_explanation is not None
    assert r2.correlation_explanation.reason == "tag_equality_window"
    assert r2.correlation_explanation.matched_tags == ["service=pay", "env=prod"]

    # tags_and_topology requires both topology proximity AND tag equality
    cur2 = InMemoryOpenBoxCursor()
    cur2.add_entity(e1, "h1")
    cur2.add_entity(e2, "h2")
    cur2.add_edge(e1, e2, confidence=0.9, source="observed")
    both_policy = _policy_with_rule("tags_and_topology", max_hops=2, equality_tags=["env"])
    b1 = process_alert_event(
        cur2,
        TENANT_A,
        _make_norm_input(ext_id="b-1", host_id="h1", labels={"env": "prod"}),
        policy=both_policy,
        now=t0,
    )
    b2_mismatch = process_alert_event(
        cur2,
        TENANT_A,
        _make_norm_input(ext_id="b-2", host_id="h2", labels={"env": "staging"}),
        policy=both_policy,
        now=t0 + timedelta(seconds=10),
    )
    assert b2_mismatch.incident_id != b1.incident_id

    b3_match = process_alert_event(
        cur2,
        TENANT_A,
        _make_norm_input(ext_id="b-3", host_id="h2", labels={"env": "prod"}),
        policy=both_policy,
        now=t0 + timedelta(seconds=20),
    )
    assert b3_match.incident_id == b1.incident_id
    assert b3_match.correlation_explanation is not None
    assert b3_match.correlation_explanation.reason == "tag_and_topology_window"
    assert b3_match.correlation_explanation.hop_distance == 1


def test_process_webhook_batch_and_dry_run_no_mutations() -> None:
    cur = InMemoryOpenBoxCursor()
    e1 = str(uuid4())
    cur.add_entity(e1, "web-01.prod.local")
    items = [
        _make_norm_input(ext_id="batch-1"),
        _make_norm_input(ext_id="batch-2"),
    ]
    events = process_webhook_batch(cur, TENANT_A, items)
    assert len(events) == 2
    assert events[0].incident_id == events[1].incident_id

    outcomes = evaluate_policy_dry_run(cur, TENANT_A, default_open_box_policy(TENANT_A), events)
    assert len(outcomes) == 2
    assert outcomes[0]["created"] is True
    assert outcomes[1]["created"] is False


# ---------------------------------------------------------------------------
# 7. evaluator.py off / shadow / active mode dispatch
# ---------------------------------------------------------------------------


def test_evaluator_dispatch_off_shadow_active_modes(caplog: pytest.LogCaptureFixture) -> None:
    cur = InMemoryOpenBoxCursor()
    e1 = str(uuid4())
    cur.add_entity(e1, "web-01.prod.local")
    t0 = datetime(2026, 12, 17, 18, 0, 0, tzinfo=UTC)
    firing = AlertFiring(
        rule_id=str(uuid4()),
        host_id="web-01.prod.local",
        metric_name="cpu.usage",
        value=95.0,
        threshold=90.0,
        severity="critical",
        title="High CPU on web-01",
        summary="CPU > 90%",
        fired_at=t0,
        entity_id=e1,
    )

    off_res = _dispatch_correlation(cur, str(TENANT_A), firing, "off")
    assert off_res.incident_id
    assert off_res.created is True

    with caplog.at_level(logging.INFO):
        shadow_res = _dispatch_correlation(cur, str(TENANT_A), firing, "shadow")
    assert shadow_res.incident_id == off_res.incident_id
    assert any("open_box_shadow_diff" in rec.message for rec in caplog.records)

    active_res = _dispatch_correlation(cur, str(TENANT_A), firing, "active")
    assert active_res.incident_id
    assert active_res.correlation_reason in ("root_alert", "same_host_window")

"""Tenant-scoped Problem Detail, Collaboration, Ticketing, Feedback, and Simulation endpoints."""

from __future__ import annotations

import asyncio
import json
import re
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any, Literal, Protocol, TypeVar
from uuid import UUID, uuid4

import httpx
import psycopg
from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field

from app.audit import AuditLogger, PostgresAuditLogger, get_audit_logger
from app.auth import AuthContext
from app.config import Settings, get_settings
from app.rbac import require_permission
from app.secrets import resolve_secret_value, validate_secret_ref
from app.service_health_math import correlate_incidents_with_changes
from app.ssrf import SSRFValidationError, validate_webhook_url

router = APIRouter(prefix="/api/v1", tags=["incidents-u9"])

_T = TypeVar("_T")
_MENTION_RE = re.compile(r"@([A-Za-z0-9_.-]+)")
_PROVIDER_PREFIX = {
    "servicenow": "SN",
    "jira": "JIRA",
    "servicedesk_plus": "SDP",
}


class BulkAcknowledgeRequest(BaseModel):
    incident_ids: list[UUID] = Field(min_length=1, max_length=100)


class MuteIncidentRequest(BaseModel):
    duration_minutes: int = Field(ge=1, le=10080)
    reason: str = Field(default="", max_length=500)


class AssignIncidentRequest(BaseModel):
    owner: str = Field(max_length=128)


class CommentCreateRequest(BaseModel):
    body: str = Field(min_length=1, max_length=4000)


class TicketCreateRequest(BaseModel):
    provider: Literal["servicenow", "jira", "servicedesk_plus"]
    title: str = Field(min_length=1, max_length=256)
    description: str = Field(default="", max_length=4000)
    requires_approval: bool = True


class RcaFeedbackRequest(BaseModel):
    rca_result_id: UUID | None = None
    evidence_id: str = Field(default="", max_length=128)
    verdict: Literal["wrong", "helpful"]
    reason: str = Field(default="", max_length=1000)


def _extract_mentions(body: str) -> list[str]:
    seen: set[str] = set()
    mentions: list[str] = []
    for match in _MENTION_RE.findall(body or ""):
        if match not in seen:
            seen.add(match)
            mentions.append(match)
    return mentions


def _iso(val: Any) -> str | None:
    if val is None:
        return None
    if isinstance(val, datetime):
        return val.isoformat()
    return str(val)


def _parse_json(val: Any, default: Any) -> Any:
    if val is None:
        return default
    if isinstance(val, (list, dict)):
        return val
    try:
        return json.loads(val)
    except (TypeError, json.JSONDecodeError):
        return default


def _derive_affected_entities(
    incident: dict[str, Any], alerts: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    seen: set[tuple[str, str, str]] = set()
    entities: list[dict[str, Any]] = []
    for alert in alerts:
        eid = str(alert.get("entity_id") or "")
        hid = str(alert.get("host_id") or "")
        metric = str(alert.get("metric_name") or "")
        key = (eid, hid, metric)
        if key in seen or not (eid or hid):
            continue
        seen.add(key)
        entities.append(
            {
                "entity_id": alert.get("entity_id"),
                "host_id": hid,
                "metric_name": metric,
                "severity": alert.get("severity") or incident.get("severity", "warning"),
            }
        )
    if not entities and incident.get("host_id"):
        entities.append(
            {
                "entity_id": incident.get("root_cause_entity_id"),
                "host_id": str(incident["host_id"]),
                "metric_name": "",
                "severity": incident.get("severity", "warning"),
            }
        )
    return entities


def _build_timeline(
    alerts: list[dict[str, Any]],
    status_history: list[dict[str, Any]],
    rca: dict[str, Any] | None,
) -> list[dict[str, Any]]:
    events: list[dict[str, Any]] = []
    for alert in alerts:
        events.append(
            {
                "timestamp": alert.get("fired_at") or alert.get("created_at") or "",
                "kind": "alert",
                "title": f"Alert on {alert.get('host_id') or 'unknown'}: "
                f"{alert.get('metric_name') or 'metric'}",
                "detail": {
                    "alert_id": alert.get("id"),
                    "severity": alert.get("severity"),
                    "value": alert.get("value"),
                    "threshold": alert.get("threshold"),
                },
            }
        )
    for hist in status_history:
        ev_type = hist.get("event_type", "update")
        actor = hist.get("actor_name", "system")
        events.append(
            {
                "timestamp": hist.get("created_at") or "",
                "kind": "status_change",
                "title": f"{ev_type} by {actor}",
                "detail": {
                    "event_type": hist.get("event_type"),
                    "from_status": hist.get("from_status"),
                    "to_status": hist.get("to_status"),
                    **(hist.get("detail") or {}),
                },
            }
        )
    if rca:
        for item in rca.get("evidence_items") or []:
            if isinstance(item, dict) and item.get("kind") == "change":
                events.append(
                    {
                        "timestamp": item.get("timestamp") or rca.get("created_at") or "",
                        "kind": "change",
                        "title": item.get("summary") or "Change event correlated",
                        "detail": item,
                    }
                )
    events.sort(key=lambda ev: str(ev.get("timestamp") or ""))
    return events


def _derive_suggested_next_steps(
    rca: dict[str, Any] | None, alerts: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    steps: list[dict[str, Any]] = []
    candidates = (rca or {}).get("candidates") or []
    for idx, cand in enumerate(candidates[:3], start=1):
        if not isinstance(cand, dict):
            continue
        target = cand.get("entity_name") or cand.get("entity_id") or "root-cause component"
        conf = cand.get("confidence")
        conf_txt = f" ({round(float(conf) * 100)}% confidence)" if conf is not None else ""
        steps.append(
            {
                "id": f"step-rca-{idx}",
                "title": f"Inspect {target}{conf_txt}",
                "rationale": cand.get("rationale")
                or "Identified as a top deterministic RCA candidate.",
                "auto_executable": False,
            }
        )
    if not steps and alerts:
        hosts = sorted({str(a.get("host_id")) for a in alerts if a.get("host_id")})
        host_label = ", ".join(hosts[:3]) if hosts else "affected host"
        steps.append(
            {
                "id": "step-alert-1",
                "title": f"Verify resource utilization and recent changes on {host_label}",
                "rationale": "Derived from correlated alerts attached to this problem.",
                "auto_executable": False,
            }
        )
    return steps


class ProblemDetailStore(Protocol):
    async def bulk_acknowledge(
        self,
        tenant_id: UUID,
        incident_ids: list[UUID],
        actor_id: UUID | None,
        actor_name: str,
    ) -> list[UUID]: ...

    async def simulate_problem(
        self,
        tenant_id: UUID,
        actor_id: UUID | None,
        actor_name: str,
    ) -> dict[str, Any]: ...

    async def get_problem_detail(
        self, tenant_id: UUID, incident_id: UUID
    ) -> dict[str, Any] | None: ...

    async def mute_incident(
        self,
        tenant_id: UUID,
        incident_id: UUID,
        duration_minutes: int,
        reason: str,
        actor_id: UUID | None,
        actor_name: str,
    ) -> dict[str, Any] | None: ...

    async def assign_incident(
        self,
        tenant_id: UUID,
        incident_id: UUID,
        owner: str,
        actor_id: UUID | None,
        actor_name: str,
    ) -> dict[str, Any] | None: ...

    async def add_comment(
        self,
        tenant_id: UUID,
        incident_id: UUID,
        author_id: UUID | None,
        author_name: str,
        body: str,
        mentions: list[str],
    ) -> dict[str, Any] | None: ...

    async def get_provider_channel(
        self, tenant_id: UUID, provider: str
    ) -> dict[str, Any] | None: ...

    async def get_jira_connector_config(
        self, tenant_id: UUID
    ) -> dict[str, Any] | None: ...

    async def list_changes(
        self, tenant_id: UUID, *, limit: int = 200
    ) -> list[dict[str, Any]]: ...

    async def claim_ticket_for_dispatch(
        self,
        tenant_id: UUID,
        incident_id: UUID,
        ticket_id: UUID,
        approved_by: UUID | None,
        idempotency_key: str,
    ) -> dict[str, Any] | None: ...

    async def create_ticket(
        self,
        tenant_id: UUID,
        incident_id: UUID,
        provider: str,
        title: str,
        description: str,
        requires_approval: bool,
        status_value: str,
        external_key: str,
        external_url: str,
        requested_by: UUID | None,
    ) -> dict[str, Any] | None: ...

    async def get_ticket(
        self, tenant_id: UUID, incident_id: UUID, ticket_id: UUID
    ) -> dict[str, Any] | None: ...

    async def approve_ticket(
        self,
        tenant_id: UUID,
        incident_id: UUID,
        ticket_id: UUID,
        approved_by: UUID | None,
        external_key: str,
        external_url: str,
    ) -> dict[str, Any] | None: ...

    async def add_rca_feedback(
        self,
        tenant_id: UUID,
        incident_id: UUID,
        rca_result_id: UUID | None,
        evidence_id: str,
        verdict: str,
        reason: str,
        actor_id: UUID | None,
    ) -> dict[str, Any] | None: ...


class PostgresProblemDetailStore:
    """Postgres RLS-enforced store for U9 problem detail, collaboration, and ticketing."""

    def __init__(self, dsn: str) -> None:
        self._dsn = dsn

    def _run_sync(self, tenant_id: UUID, fn: Callable[[psycopg.Cursor[Any]], _T]) -> _T:
        with psycopg.Connection.connect(self._dsn) as conn:
            with conn.transaction():
                with conn.cursor() as cur:
                    cur.execute(
                        "SELECT set_config('app.tenant_id', %s, true)",
                        (str(tenant_id),),
                    )
                    return fn(cur)

    async def bulk_acknowledge(
        self,
        tenant_id: UUID,
        incident_ids: list[UUID],
        actor_id: UUID | None,
        actor_name: str,
    ) -> list[UUID]:
        def _q(cur: psycopg.Cursor[Any]) -> list[UUID]:
            id_strs = [str(i) for i in incident_ids]
            cur.execute(
                """
                UPDATE incidents
                SET status = 'acknowledged',
                    acknowledged_at = COALESCE(acknowledged_at, now()),
                    updated_at = now()
                WHERE id = ANY(%s::uuid[]) AND status = 'open'
                RETURNING id
                """,
                (id_strs,),
            )
            acked = [UUID(str(row[0])) for row in cur.fetchall()]
            for inc_id in acked:
                cur.execute(
                    """
                    INSERT INTO incident_status_history
                        (tenant_id, incident_id, actor_id, actor_name,
                         event_type, from_status, to_status, detail)
                    VALUES (%s, %s, %s, %s, 'acknowledge', 'open', 'acknowledged', %s::jsonb)
                    """,
                    (
                        str(tenant_id),
                        str(inc_id),
                        str(actor_id) if actor_id else None,
                        actor_name,
                        json.dumps({"bulk": True}),
                    ),
                )
            return acked

        return await asyncio.to_thread(self._run_sync, tenant_id, _q)

    async def simulate_problem(
        self,
        tenant_id: UUID,
        actor_id: UUID | None,
        actor_name: str,
    ) -> dict[str, Any]:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any]:
            now = datetime.now(UTC)
            inc_id = uuid4()
            cur.execute(
                """
                INSERT INTO incidents
                    (id, tenant_id, title, status, severity, host_id, summary, is_simulated)
                VALUES (%s, %s, %s, 'open', 'critical', 'sim-web-01', %s, true)
                RETURNING id, tenant_id, title, status, severity, host_id, summary,
                          rule_id, owner, muted_until, mute_reason, is_simulated,
                          created_at, resolved_at
                """,
                (
                    str(inc_id),
                    str(tenant_id),
                    "Simulated: Checkout API latency spike & connection pool saturation",
                    "Synthetic problem generated in sandbox mode with 3 correlated alerts.",
                ),
            )
            inc_row = cur.fetchone()
            alerts_spec = [
                ("sim-db-01", "pg.connections.active", 98.0, 85.0, "critical", 1),
                ("sim-web-01", "http.server.latency_p95_ms", 1840.0, 500.0, "critical", 0),
                ("sim-cache-01", "valkey.evicted_keys_per_sec", 420.0, 100.0, "warning", 1),
            ]
            for idx, (host, metric, val, thresh, sev, hop) in enumerate(alerts_spec):
                cur.execute(
                    """
                    INSERT INTO incident_alerts
                        (tenant_id, incident_id, host_id, metric_name, value, threshold,
                         severity, hop_distance, correlation_reason, fired_at)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'time_window_2hop', %s)
                    """,
                    (
                        str(tenant_id),
                        str(inc_id),
                        host,
                        metric,
                        val,
                        thresh,
                        sev,
                        hop,
                        now - timedelta(minutes=3 - idx),
                    ),
                )

            cur.execute(
                """
                INSERT INTO incident_status_history
                    (tenant_id, incident_id, actor_id, actor_name,
                     event_type, from_status, to_status, detail)
                VALUES (%s, %s, %s, %s, 'simulate', NULL, 'open', %s::jsonb)
                """,
                (
                    str(tenant_id),
                    str(inc_id),
                    str(actor_id) if actor_id else None,
                    actor_name,
                    json.dumps({"sandbox": True}),
                ),
            )

            evidence_items = [
                {
                    "id": "ev-sim-topo-1",
                    "kind": "topology",
                    "entity_id": "sim-db-01",
                    "summary": "Upstream database sim-db-01 feeds sim-web-01 (1 hop).",
                    "timestamp": (now - timedelta(minutes=3)).isoformat(),
                },
                {
                    "id": "ev-sim-metric-1",
                    "kind": "metric",
                    "entity_id": "sim-db-01",
                    "metric_name": "pg.connections.active",
                    "summary": "pg.connections.active reached 98.0 (threshold 85.0, z=4.1).",
                    "timestamp": (now - timedelta(minutes=2)).isoformat(),
                },
                {
                    "id": "ev-sim-change-1",
                    "kind": "change",
                    "entity_id": "sim-web-01",
                    "summary": "Simulated deployment v2.14.0 rolled out 6m before spike.",
                    "timestamp": (now - timedelta(minutes=6)).isoformat(),
                },
            ]
            candidates = [
                {
                    "entity_id": "sim-db-01",
                    "entity_name": "sim-db-01",
                    "confidence": 0.91,
                    "rationale": "Connection pool saturation preceded checkout latency spike.",
                    "topology_path": ["sim-db-01", "sim-web-01"],
                }
            ]
            cited_ids = ["ev-sim-topo-1", "ev-sim-metric-1", "ev-sim-change-1"]
            llm_summary = (
                "Database connection saturation on sim-db-01 [ev:ev-sim-metric-1] "
                "propagated upstream to sim-web-01 [ev:ev-sim-topo-1] shortly after "
                "deployment v2.14.0 [ev:ev-sim-change-1]."
            )
            cur.execute(
                """
                INSERT INTO rca_results
                    (tenant_id, incident_id, candidates, evidence_ids, llm_summary,
                     llm_provider, cited_evidence_ids, evidence_items)
                VALUES (%s, %s, %s::jsonb, %s::jsonb, %s, 'deterministic_template',
                        %s::jsonb, %s::jsonb)
                RETURNING id, created_at
                """,
                (
                    str(tenant_id),
                    str(inc_id),
                    json.dumps(candidates),
                    json.dumps(cited_ids),
                    llm_summary,
                    json.dumps(cited_ids),
                    json.dumps(evidence_items),
                ),
            )
            rca_row = cur.fetchone()
            return {
                "incident": {
                    "id": str(inc_row[0]),
                    "tenant_id": str(inc_row[1]),
                    "title": inc_row[2],
                    "status": inc_row[3],
                    "severity": inc_row[4],
                    "host_id": inc_row[5],
                    "summary": inc_row[6],
                    "rule_id": str(inc_row[7]) if inc_row[7] else None,
                    "owner": inc_row[8],
                    "muted_until": _iso(inc_row[9]),
                    "mute_reason": inc_row[10],
                    "is_simulated": bool(inc_row[11]),
                    "created_at": _iso(inc_row[12]),
                    "resolved_at": _iso(inc_row[13]),
                    "alerts_grouped": 3,
                    "affected_count": 3,
                },
                "alerts_count": 3,
                "rca": {
                    "id": str(rca_row[0]) if rca_row else None,
                    "incident_id": str(inc_id),
                    "candidates": candidates,
                    "evidence_ids": cited_ids,
                    "evidence_items": evidence_items,
                    "llm_summary": llm_summary,
                    "llm_provider": "deterministic_template",
                    "cited_evidence_ids": cited_ids,
                    "created_at": _iso(rca_row[1]) if rca_row else now.isoformat(),
                },
            }

        return await asyncio.to_thread(self._run_sync, tenant_id, _q)

    async def get_problem_detail(
        self, tenant_id: UUID, incident_id: UUID
    ) -> dict[str, Any] | None:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any] | None:
            cur.execute(
                """
                SELECT id, tenant_id, title, status, severity, host_id, summary,
                       rule_id, owner, muted_until, mute_reason, is_simulated,
                       created_at, resolved_at
                FROM incidents
                WHERE id = %s
                """,
                (str(incident_id),),
            )
            inc_row = cur.fetchone()
            if inc_row is None:
                return None

            cur.execute(
                """
                SELECT id, rule_id, entity_id, host_id, metric_name, value, threshold,
                       severity, hop_distance, correlation_reason, fired_at, created_at
                FROM incident_alerts
                WHERE incident_id = %s
                ORDER BY fired_at ASC
                """,
                (str(incident_id),),
            )
            alerts = [
                {
                    "id": str(r[0]),
                    "rule_id": str(r[1]) if r[1] else None,
                    "entity_id": str(r[2]) if r[2] else None,
                    "host_id": r[3],
                    "metric_name": r[4],
                    "value": float(r[5]),
                    "threshold": float(r[6]),
                    "severity": r[7],
                    "hop_distance": int(r[8]),
                    "correlation_reason": r[9],
                    "fired_at": _iso(r[10]),
                    "created_at": _iso(r[11]),
                }
                for r in cur.fetchall()
            ]

            cur.execute(
                """
                SELECT id, author_id, author_name, body, mentions, created_at
                FROM incident_comments
                WHERE incident_id = %s
                ORDER BY created_at ASC
                """,
                (str(incident_id),),
            )
            comments = [
                {
                    "id": str(r[0]),
                    "author_id": str(r[1]) if r[1] else None,
                    "author_name": r[2],
                    "body": r[3],
                    "mentions": _parse_json(r[4], []),
                    "created_at": _iso(r[5]),
                }
                for r in cur.fetchall()
            ]

            cur.execute(
                """
                SELECT id, actor_id, actor_name, event_type, from_status,
                       to_status, detail, created_at
                FROM incident_status_history
                WHERE incident_id = %s
                ORDER BY created_at ASC
                """,
                (str(incident_id),),
            )
            status_history = [
                {
                    "id": str(r[0]),
                    "actor_id": str(r[1]) if r[1] else None,
                    "actor_name": r[2],
                    "event_type": r[3],
                    "from_status": r[4],
                    "to_status": r[5],
                    "detail": _parse_json(r[6], {}),
                    "created_at": _iso(r[7]),
                }
                for r in cur.fetchall()
            ]

            cur.execute(
                """
                SELECT id, provider, external_key, external_url, title, description,
                       status, requires_approval, requested_by, approved_by,
                       approved_at, created_at
                FROM incident_tickets
                WHERE incident_id = %s
                ORDER BY created_at DESC
                """,
                (str(incident_id),),
            )
            tickets = [
                {
                    "id": str(r[0]),
                    "provider": r[1],
                    "external_key": r[2],
                    "external_url": r[3],
                    "title": r[4],
                    "description": r[5],
                    "status": r[6],
                    "requires_approval": bool(r[7]),
                    "requested_by": str(r[8]) if r[8] else None,
                    "approved_by": str(r[9]) if r[9] else None,
                    "approved_at": _iso(r[10]),
                    "created_at": _iso(r[11]),
                }
                for r in cur.fetchall()
            ]

            cur.execute(
                """
                SELECT id, incident_id, root_cause_entity_id, candidates,
                       evidence_ids, llm_summary, llm_provider,
                       cited_evidence_ids, evidence_items, created_at
                FROM rca_results
                WHERE incident_id = %s
                ORDER BY created_at DESC
                LIMIT 1
                """,
                (str(incident_id),),
            )
            rca_row = cur.fetchone()
            rca: dict[str, Any] | None = None
            if rca_row is not None:
                rca = {
                    "id": str(rca_row[0]),
                    "incident_id": str(rca_row[1]),
                    "root_cause_entity_id": str(rca_row[2]) if rca_row[2] else None,
                    "candidates": _parse_json(rca_row[3], []),
                    "evidence_ids": _parse_json(rca_row[4], []),
                    "llm_summary": rca_row[5],
                    "llm_provider": rca_row[6],
                    "cited_evidence_ids": _parse_json(rca_row[7], []),
                    "evidence_items": _parse_json(rca_row[8], []),
                    "created_at": _iso(rca_row[9]),
                }

            cur.execute(
                """
                SELECT id, title, severity, resolved_at, created_at
                FROM incidents
                WHERE id <> %s AND status = 'resolved'
                ORDER BY resolved_at DESC NULLS LAST, created_at DESC
                LIMIT 3
                """,
                (str(incident_id),),
            )
            fallback_similar = [
                {
                    "id": str(r[0]),
                    "title": r[1],
                    "severity": r[2],
                    "resolved_at": _iso(r[3]),
                    "created_at": _iso(r[4]),
                    "similarity": None,
                }
                for r in cur.fetchall()
            ]

            incident_dict = {
                "id": str(inc_row[0]),
                "tenant_id": str(inc_row[1]),
                "title": inc_row[2],
                "status": inc_row[3],
                "severity": inc_row[4],
                "host_id": inc_row[5],
                "summary": inc_row[6],
                "rule_id": str(inc_row[7]) if inc_row[7] else None,
                "owner": inc_row[8],
                "muted_until": _iso(inc_row[9]),
                "mute_reason": inc_row[10],
                "is_simulated": bool(inc_row[11]),
                "created_at": _iso(inc_row[12]),
                "resolved_at": _iso(inc_row[13]),
                "alerts_grouped": len(alerts),
            }
            affected_entities = _derive_affected_entities(incident_dict, alerts)
            incident_dict["affected_count"] = len(affected_entities)

            return {
                "incident": incident_dict,
                "alerts": alerts,
                "affected_entities": affected_entities,
                "timeline": _build_timeline(alerts, status_history, rca),
                "similar_problems": fallback_similar,
                "suggested_next_steps": _derive_suggested_next_steps(rca, alerts),
                "comments": comments,
                "status_history": status_history,
                "tickets": tickets,
                "rca": rca,
            }

        detail = await asyncio.to_thread(self._run_sync, tenant_id, _q)
        if detail is None:
            return None

        # Best-effort RAG lookup for similar past problems (falls back to resolved incidents)
        try:
            from ai.llm.rag import RagRetriever

            def _rag_query() -> list[dict[str, Any]]:
                with psycopg.Connection.connect(self._dsn) as conn:
                    retriever = RagRetriever(pg_conn=conn)
                    title = str(detail["incident"].get("title") or "")
                    docs = asyncio.run(
                        retriever.retrieve(str(tenant_id), title, top_k=3)
                    )
                    return [
                        {
                            "id": d.source_id or d.id,
                            "title": d.content[:140],
                            "severity": "info",
                            "resolved_at": None,
                            "created_at": None,
                            "similarity": round(d.similarity, 3),
                        }
                        for d in docs
                    ]

            rag_matches = await asyncio.to_thread(_rag_query)
            if rag_matches:
                detail["similar_problems"] = rag_matches[:3]
        except Exception:
            pass

        return detail

    async def mute_incident(
        self,
        tenant_id: UUID,
        incident_id: UUID,
        duration_minutes: int,
        reason: str,
        actor_id: UUID | None,
        actor_name: str,
    ) -> dict[str, Any] | None:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any] | None:
            muted_until = datetime.now(UTC) + timedelta(minutes=duration_minutes)
            cur.execute(
                """
                UPDATE incidents
                SET muted_until = %s,
                    mute_reason = %s,
                    updated_at = now()
                WHERE id = %s
                RETURNING id, status, muted_until, mute_reason
                """,
                (muted_until, reason, str(incident_id)),
            )
            row = cur.fetchone()
            if row is None:
                return None
            cur.execute(
                """
                INSERT INTO incident_status_history
                    (tenant_id, incident_id, actor_id, actor_name,
                     event_type, from_status, to_status, detail)
                VALUES (%s, %s, %s, %s, 'mute', %s, %s, %s::jsonb)
                """,
                (
                    str(tenant_id),
                    str(incident_id),
                    str(actor_id) if actor_id else None,
                    actor_name,
                    row[1],
                    row[1],
                    json.dumps({"duration_minutes": duration_minutes, "reason": reason}),
                ),
            )
            return {
                "id": str(row[0]),
                "status": row[1],
                "muted_until": _iso(row[2]),
                "mute_reason": row[3],
            }

        return await asyncio.to_thread(self._run_sync, tenant_id, _q)

    async def assign_incident(
        self,
        tenant_id: UUID,
        incident_id: UUID,
        owner: str,
        actor_id: UUID | None,
        actor_name: str,
    ) -> dict[str, Any] | None:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any] | None:
            cur.execute(
                """
                UPDATE incidents
                SET owner = %s,
                    updated_at = now()
                WHERE id = %s
                RETURNING id, status, owner
                """,
                (owner, str(incident_id)),
            )
            row = cur.fetchone()
            if row is None:
                return None
            cur.execute(
                """
                INSERT INTO incident_status_history
                    (tenant_id, incident_id, actor_id, actor_name,
                     event_type, from_status, to_status, detail)
                VALUES (%s, %s, %s, %s, 'assign', %s, %s, %s::jsonb)
                """,
                (
                    str(tenant_id),
                    str(incident_id),
                    str(actor_id) if actor_id else None,
                    actor_name,
                    row[1],
                    row[1],
                    json.dumps({"owner": owner}),
                ),
            )
            return {
                "id": str(row[0]),
                "status": row[1],
                "owner": row[2],
            }

        return await asyncio.to_thread(self._run_sync, tenant_id, _q)

    async def add_comment(
        self,
        tenant_id: UUID,
        incident_id: UUID,
        author_id: UUID | None,
        author_name: str,
        body: str,
        mentions: list[str],
    ) -> dict[str, Any] | None:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any] | None:
            cur.execute("SELECT 1 FROM incidents WHERE id = %s", (str(incident_id),))
            if cur.fetchone() is None:
                return None
            cur.execute(
                """
                INSERT INTO incident_comments
                    (tenant_id, incident_id, author_id, author_name, body, mentions)
                VALUES (%s, %s, %s, %s, %s, %s::jsonb)
                RETURNING id, incident_id, author_id, author_name, body, mentions, created_at
                """,
                (
                    str(tenant_id),
                    str(incident_id),
                    str(author_id) if author_id else None,
                    author_name,
                    body,
                    json.dumps(mentions),
                ),
            )
            row = cur.fetchone()
            return {
                "id": str(row[0]),
                "incident_id": str(row[1]),
                "author_id": str(row[2]) if row[2] else None,
                "author_name": row[3],
                "body": row[4],
                "mentions": _parse_json(row[5], []),
                "created_at": _iso(row[6]),
            }

        return await asyncio.to_thread(self._run_sync, tenant_id, _q)

    async def get_provider_channel(
        self, tenant_id: UUID, provider: str
    ) -> dict[str, Any] | None:
        if provider not in ("servicenow", "jira"):
            return None

        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any] | None:
            cur.execute(
                """
                SELECT id, name, url, channel_type
                FROM webhook_targets
                WHERE enabled = true AND channel_type = %s
                ORDER BY created_at DESC
                LIMIT 1
                """,
                (provider,),
            )
            row = cur.fetchone()
            if row is None or not row[2]:
                return None
            return {
                "id": str(row[0]),
                "name": row[1],
                "url": row[2],
                "channel_type": row[3],
            }

        return await asyncio.to_thread(self._run_sync, tenant_id, _q)

    async def create_ticket(
        self,
        tenant_id: UUID,
        incident_id: UUID,
        provider: str,
        title: str,
        description: str,
        requires_approval: bool,
        status_value: str,
        external_key: str,
        external_url: str,
        requested_by: UUID | None,
    ) -> dict[str, Any] | None:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any] | None:
            cur.execute("SELECT 1 FROM incidents WHERE id = %s", (str(incident_id),))
            if cur.fetchone() is None:
                return None
            cur.execute(
                """
                INSERT INTO incident_tickets
                    (tenant_id, incident_id, provider, external_key, external_url,
                     title, description, status, requires_approval, requested_by)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING id, incident_id, provider, external_key, external_url,
                          title, description, status, requires_approval,
                          requested_by, approved_by, approved_at, created_at
                """,
                (
                    str(tenant_id),
                    str(incident_id),
                    provider,
                    external_key,
                    external_url,
                    title,
                    description,
                    status_value,
                    requires_approval,
                    str(requested_by) if requested_by else None,
                ),
            )
            r = cur.fetchone()
            return {
                "id": str(r[0]),
                "incident_id": str(r[1]),
                "provider": r[2],
                "external_key": r[3],
                "external_url": r[4],
                "title": r[5],
                "description": r[6],
                "status": r[7],
                "requires_approval": bool(r[8]),
                "requested_by": str(r[9]) if r[9] else None,
                "approved_by": str(r[10]) if r[10] else None,
                "approved_at": _iso(r[11]),
                "created_at": _iso(r[12]),
            }

        return await asyncio.to_thread(self._run_sync, tenant_id, _q)

    async def get_ticket(
        self, tenant_id: UUID, incident_id: UUID, ticket_id: UUID
    ) -> dict[str, Any] | None:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any] | None:
            cur.execute(
                """
                SELECT id, incident_id, provider, external_key, external_url,
                       title, description, status, requires_approval,
                       requested_by, approved_by, approved_at, created_at
                FROM incident_tickets
                WHERE id = %s AND incident_id = %s
                """,
                (str(ticket_id), str(incident_id)),
            )
            r = cur.fetchone()
            if r is None:
                return None
            return {
                "id": str(r[0]),
                "incident_id": str(r[1]),
                "provider": r[2],
                "external_key": r[3],
                "external_url": r[4],
                "title": r[5],
                "description": r[6],
                "status": r[7],
                "requires_approval": bool(r[8]),
                "requested_by": str(r[9]) if r[9] else None,
                "approved_by": str(r[10]) if r[10] else None,
                "approved_at": _iso(r[11]),
                "created_at": _iso(r[12]),
            }

        return await asyncio.to_thread(self._run_sync, tenant_id, _q)

    async def get_jira_connector_config(
        self, tenant_id: UUID
    ) -> dict[str, Any] | None:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any] | None:
            cur.execute(
                """
                SELECT id, name, base_url, secret_ref, allow_private, config
                FROM connector_configs
                WHERE kind = 'jira' AND enabled = true
                ORDER BY updated_at DESC
                LIMIT 1
                """
            )
            r = cur.fetchone()
            if r is None:
                return None
            return {
                "id": str(r[0]),
                "name": str(r[1]),
                "base_url": str(r[2]),
                "secret_ref": str(r[3] or ""),
                "allow_private": bool(r[4]),
                "config": _parse_json(r[5], {}),
            }

        return await asyncio.to_thread(self._run_sync, tenant_id, _q)

    async def list_changes(
        self, tenant_id: UUID, *, limit: int = 200
    ) -> list[dict[str, Any]]:
        capped = max(1, min(int(limit), 500))

        def _q(cur: psycopg.Cursor[Any]) -> list[dict[str, Any]]:
            cur.execute(
                """
                SELECT c.id, c.tenant_id, c.service_id,
                       COALESCE(sd.name, ''), c.host_id, c.event_type,
                       c.title, c.version, c.source, c.actor, c.environment,
                       c.occurred_at, c.metadata, c.created_by, c.created_at
                FROM change_events c
                LEFT JOIN service_definitions sd ON sd.id = c.service_id
                ORDER BY c.occurred_at DESC, c.created_at DESC
                LIMIT %s
                """,
                (capped,),
            )
            rows: list[dict[str, Any]] = []
            for r in cur.fetchall():
                rows.append(
                    {
                        "id": str(r[0]),
                        "tenant_id": str(r[1]),
                        "service_id": str(r[2]) if r[2] else None,
                        "service_name": str(r[3] or ""),
                        "host_id": str(r[4]) if r[4] else None,
                        "event_type": str(r[5]),
                        "title": str(r[6]),
                        "version": str(r[7] or ""),
                        "source": str(r[8] or ""),
                        "actor": str(r[9] or ""),
                        "environment": str(r[10] or ""),
                        "occurred_at": _iso(r[11]),
                        "metadata": _parse_json(r[12], {}),
                        "created_by": str(r[13]) if r[13] else None,
                        "created_at": _iso(r[14]),
                    }
                )
            return rows

        return await asyncio.to_thread(self._run_sync, tenant_id, _q)

    async def claim_ticket_for_dispatch(
        self,
        tenant_id: UUID,
        incident_id: UUID,
        ticket_id: UUID,
        approved_by: UUID | None,
        idempotency_key: str,
    ) -> dict[str, Any] | None:
        # [HUMAN REVIEW] Atomic pending_approval -> dispatching claim prevents replay dispatch.
        # Requires schema support on incident_tickets (status 'dispatching' & idempotency_key).
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any] | None:
            cur.execute(
                """
                UPDATE incident_tickets
                SET status = 'dispatching',
                    idempotency_key = %s,
                    approved_by = %s,
                    approved_at = now()
                WHERE tenant_id = %s
                  AND id = %s
                  AND incident_id = %s
                  AND status = 'pending_approval'
                RETURNING id, incident_id, provider, external_key, external_url,
                          title, description, status, requires_approval,
                          requested_by, approved_by, approved_at, created_at
                """,
                (
                    idempotency_key,
                    str(approved_by) if approved_by else None,
                    str(tenant_id),
                    str(ticket_id),
                    str(incident_id),
                ),
            )
            r = cur.fetchone()
            if r is None:
                return None
            return {
                "id": str(r[0]),
                "incident_id": str(r[1]),
                "provider": r[2],
                "external_key": r[3],
                "external_url": r[4],
                "title": r[5],
                "description": r[6],
                "status": r[7],
                "requires_approval": bool(r[8]),
                "requested_by": str(r[9]) if r[9] else None,
                "approved_by": str(r[10]) if r[10] else None,
                "approved_at": _iso(r[11]),
                "created_at": _iso(r[12]),
            }

        return await asyncio.to_thread(self._run_sync, tenant_id, _q)

    async def approve_ticket(
        self,
        tenant_id: UUID,
        incident_id: UUID,
        ticket_id: UUID,
        approved_by: UUID | None,
        external_key: str,
        external_url: str,
    ) -> dict[str, Any] | None:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any] | None:
            cur.execute(
                """
                UPDATE incident_tickets
                SET status = 'created',
                    approved_by = %s,
                    approved_at = now(),
                    external_key = CASE WHEN %s <> '' THEN %s ELSE external_key END,
                    external_url = CASE WHEN %s <> '' THEN %s ELSE external_url END
                WHERE id = %s
                  AND incident_id = %s
                  AND status IN ('pending_approval', 'dispatching')
                RETURNING id, incident_id, provider, external_key, external_url,
                          title, description, status, requires_approval,
                          requested_by, approved_by, approved_at, created_at
                """,
                (
                    str(approved_by) if approved_by else None,
                    external_key,
                    external_key,
                    external_url,
                    external_url,
                    str(ticket_id),
                    str(incident_id),
                ),
            )
            r = cur.fetchone()
            if r is None:
                return None
            return {
                "id": str(r[0]),
                "incident_id": str(r[1]),
                "provider": r[2],
                "external_key": r[3],
                "external_url": r[4],
                "title": r[5],
                "description": r[6],
                "status": r[7],
                "requires_approval": bool(r[8]),
                "requested_by": str(r[9]) if r[9] else None,
                "approved_by": str(r[10]) if r[10] else None,
                "approved_at": _iso(r[11]),
                "created_at": _iso(r[12]),
            }

        return await asyncio.to_thread(self._run_sync, tenant_id, _q)

    async def add_rca_feedback(
        self,
        tenant_id: UUID,
        incident_id: UUID,
        rca_result_id: UUID | None,
        evidence_id: str,
        verdict: str,
        reason: str,
        actor_id: UUID | None,
    ) -> dict[str, Any] | None:
        def _q(cur: psycopg.Cursor[Any]) -> dict[str, Any] | None:
            cur.execute("SELECT 1 FROM incidents WHERE id = %s", (str(incident_id),))
            if cur.fetchone() is None:
                return None
            cur.execute(
                """
                INSERT INTO rca_feedback
                    (tenant_id, incident_id, rca_result_id, evidence_id, verdict, reason, actor_id)
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                RETURNING id, incident_id, rca_result_id, evidence_id,
                          verdict, reason, actor_id, created_at
                """,
                (
                    str(tenant_id),
                    str(incident_id),
                    str(rca_result_id) if rca_result_id else None,
                    evidence_id,
                    verdict,
                    reason,
                    str(actor_id) if actor_id else None,
                ),
            )
            r = cur.fetchone()
            return {
                "id": str(r[0]),
                "incident_id": str(r[1]),
                "rca_result_id": str(r[2]) if r[2] else None,
                "evidence_id": r[3],
                "verdict": r[4],
                "reason": r[5],
                "actor_id": str(r[6]) if r[6] else None,
                "created_at": _iso(r[7]),
            }

        return await asyncio.to_thread(self._run_sync, tenant_id, _q)


def get_problem_store(
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> ProblemDetailStore:
    return PostgresProblemDetailStore(settings.pg_app_dsn)


# [HUMAN REVIEW] Audit helper: logs via PostgresAuditLogger in production or custom AuditLogger
# overrides in tests, while safely skipping unconfigured PostgresAuditLogger when store is mocked.
async def _safe_audit_log(
    audit: AuditLogger,
    store: ProblemDetailStore,
    tenant_id: UUID,
    actor_id: UUID | None,
    action: str,
    resource_type: str,
    resource_id: str,
    metadata: dict[str, Any] | None = None,
) -> None:
    if isinstance(audit, PostgresAuditLogger) and not isinstance(
        store, PostgresProblemDetailStore
    ):
        return
    await audit.log(
        tenant_id,
        actor_id,
        action,
        resource_type,
        resource_id,
        metadata or {},
    )


def _resolve_jira_secret(raw_ref: str) -> str:
    try:
        validated = validate_secret_ref(raw_ref)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Invalid Jira secret_ref: {exc}",
        ) from exc
    if not validated:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Jira connector is missing secret_ref",
        )
    try:
        return resolve_secret_value(validated)
    except RuntimeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc


async def _dispatch_ticket_to_channel(
    store: ProblemDetailStore,
    tenant_id: UUID,
    incident_id: UUID,
    provider: str,
    title: str,
    description: str,
) -> tuple[str, str]:
    if provider == "jira":
        jira_cfg = await store.get_jira_connector_config(tenant_id)
        if jira_cfg and jira_cfg.get("base_url"):
            from connectors.jira import JiraClient, JiraClientError, JiraConfig

            allow_private = bool(jira_cfg.get("allow_private", False))
            try:
                safe_url = validate_webhook_url(
                    str(jira_cfg["base_url"]), allow_private=allow_private
                )
            except SSRFValidationError as exc:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail=f"Jira connector URL blocked by SSRF policy: {exc}",
                ) from exc

            secret = await asyncio.to_thread(
                _resolve_jira_secret, str(jira_cfg.get("secret_ref") or "")
            )
            extra = jira_cfg.get("config") if isinstance(jira_cfg.get("config"), dict) else {}
            deployment_mode = str(extra.get("deployment_mode") or "cloud").strip().lower()
            if deployment_mode not in ("cloud", "datacenter"):
                deployment_mode = "cloud"
            project_key = str(extra.get("project_key") or "OPS").strip()
            issue_type = str(extra.get("issue_type") or "Task").strip()
            email = str(extra.get("email") or "").strip() or None

            config = JiraConfig(
                base_url=safe_url,
                project_key=project_key,
                issue_type=issue_type,
                deployment_mode=deployment_mode,  # type: ignore[arg-type]
                email=email if deployment_mode == "cloud" else None,
                api_token=secret if deployment_mode == "cloud" else None,
                bearer_token=secret if deployment_mode == "datacenter" else None,
                allow_private=allow_private,
            )
            try:
                async with JiraClient(config) as client:
                    created = await client.create_issue(
                        title,
                        description,
                        external_ref=str(incident_id),
                    )
            except JiraClientError as exc:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail=f"Jira issue creation failed: {exc}",
                ) from exc
            return str(created["key"]), str(created["url"])

    channel = await store.get_provider_channel(tenant_id, provider)
    if channel and channel.get("url"):
        try:
            safe_url = validate_webhook_url(str(channel["url"]), allow_private=False)
        except SSRFValidationError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"ITSM channel URL blocked by SSRF policy: {exc}",
            ) from exc
        prefix = _PROVIDER_PREFIX[provider]
        fallback_key = f"{prefix}-{str(uuid4())[:8].upper()}"
        async with httpx.AsyncClient(timeout=5.0) as client:
            resp = await client.post(
                safe_url,
                json={
                    "provider": provider,
                    "incident_id": str(incident_id),
                    "title": title,
                    "description": description,
                },
            )
            resp.raise_for_status()
            ctype = resp.headers.get("content-type", "")
            data = resp.json() if ctype.startswith("application/json") else {}
            key = str(data.get("key") or data.get("id") or fallback_key)
            url = str(data.get("url") or safe_url)
            return key, url

    raise HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        detail="no_itsm_connector_configured",
    )


def _actor_label(auth: AuthContext) -> str:
    return str(auth.actor_id) if auth.actor_id else auth.role


@router.post("/incidents/bulk-acknowledge")
async def bulk_acknowledge_incidents(
    body: BulkAcknowledgeRequest,
    auth: AuthContext = Depends(require_permission("incidents:write")),  # noqa: B008
    store: ProblemDetailStore = Depends(get_problem_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    acked = await store.bulk_acknowledge(
        auth.tenant_id, body.incident_ids, auth.actor_id, _actor_label(auth)
    )
    await _safe_audit_log(
        audit,
        store,
        auth.tenant_id,
        auth.actor_id,
        "incident.bulk_acknowledge",
        "incident",
        ",".join(str(i) for i in acked),
        {"requested_count": len(body.incident_ids), "acknowledged_count": len(acked)},
    )
    return {
        "acknowledged_ids": [str(i) for i in acked],
        "count": len(acked),
    }


@router.post("/incidents/simulate")
async def simulate_incident(
    auth: AuthContext = Depends(require_permission("incidents:write")),  # noqa: B008
    store: ProblemDetailStore = Depends(get_problem_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
    settings: Settings = Depends(get_settings),  # noqa: B008
) -> dict[str, Any]:
    # [HUMAN REVIEW] Sandbox-only simulation gate (T-30-07 / U9-09)
    if not settings.sandbox_mode:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Simulation is only available in sandbox mode",
        )
    result = await store.simulate_problem(
        auth.tenant_id, auth.actor_id, _actor_label(auth)
    )
    inc_id = str(result.get("incident", {}).get("id", ""))
    await _safe_audit_log(
        audit,
        store,
        auth.tenant_id,
        auth.actor_id,
        "incident.simulate",
        "incident",
        inc_id,
        {"alerts_count": result.get("alerts_count", 0)},
    )
    return result


@router.get("/incidents/{incident_id}")
async def get_problem_detail(
    incident_id: UUID,
    auth: AuthContext = Depends(require_permission("incidents:read")),  # noqa: B008
    store: ProblemDetailStore = Depends(get_problem_store),  # noqa: B008
) -> dict[str, Any]:
    detail = await store.get_problem_detail(auth.tenant_id, incident_id)
    if detail is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Incident not found")
    changes = await store.list_changes(auth.tenant_id)
    incident_obj = detail.get("incident") or {}
    inc_key = str(incident_obj.get("id") or incident_id)
    corr_map = correlate_incidents_with_changes([incident_obj], changes)
    detail["correlated_changes"] = [
        corr.model_dump() for corr in corr_map.get(inc_key, [])
    ]
    return detail


@router.post("/incidents/{incident_id}/mute")
async def mute_incident(
    incident_id: UUID,
    body: MuteIncidentRequest,
    auth: AuthContext = Depends(require_permission("incidents:write")),  # noqa: B008
    store: ProblemDetailStore = Depends(get_problem_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    updated = await store.mute_incident(
        auth.tenant_id,
        incident_id,
        body.duration_minutes,
        body.reason,
        auth.actor_id,
        _actor_label(auth),
    )
    if updated is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Incident not found")
    await _safe_audit_log(
        audit,
        store,
        auth.tenant_id,
        auth.actor_id,
        "incident.mute",
        "incident",
        str(incident_id),
        {"duration_minutes": body.duration_minutes, "reason": body.reason},
    )
    return updated


@router.patch("/incidents/{incident_id}/assign")
async def assign_incident(
    incident_id: UUID,
    body: AssignIncidentRequest,
    request: Request,
    auth: AuthContext = Depends(require_permission("incidents:write")),  # noqa: B008
    store: ProblemDetailStore = Depends(get_problem_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    updated = await store.assign_incident(
        auth.tenant_id,
        incident_id,
        body.owner.strip(),
        auth.actor_id,
        _actor_label(auth),
    )
    if updated is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Incident not found")
    await _safe_audit_log(
        audit,
        store,
        auth.tenant_id,
        auth.actor_id,
        "incident.assign",
        "incident",
        str(incident_id),
        {"owner": body.owner.strip()},
    )
    from app.routers.saas_completeness import emit_notification

    try:
        target_uid = UUID(body.owner.strip())
    except ValueError:
        target_uid = auth.actor_id
    if target_uid is not None:
        await emit_notification(
            request,
            auth.tenant_id,
            target_uid,
            "assignment",
            f"Assigned to incident {incident_id}",
            body=f"Owner set to {body.owner.strip()}",
            resource_type="incident",
            resource_id=str(incident_id),
            link_path=f"/incidents/{incident_id}",
        )
    return updated


@router.post("/incidents/{incident_id}/comments", status_code=status.HTTP_201_CREATED)
async def add_incident_comment(
    incident_id: UUID,
    body: CommentCreateRequest,
    request: Request,
    auth: AuthContext = Depends(require_permission("incidents:write")),  # noqa: B008
    store: ProblemDetailStore = Depends(get_problem_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    mentions = _extract_mentions(body.body)
    comment = await store.add_comment(
        auth.tenant_id,
        incident_id,
        auth.actor_id,
        _actor_label(auth),
        body.body,
        mentions,
    )
    if comment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Incident not found")
    await _safe_audit_log(
        audit,
        store,
        auth.tenant_id,
        auth.actor_id,
        "incident.comment",
        "incident",
        str(incident_id),
        {"comment_id": comment["id"], "mentions": mentions},
    )
    if mentions:
        from app.routers.saas_completeness import emit_notification

        for mention in mentions:
            try:
                target_uid = UUID(mention)
            except ValueError:
                target_uid = auth.actor_id
            if target_uid is not None:
                await emit_notification(
                    request,
                    auth.tenant_id,
                    target_uid,
                    "mention",
                    f"Mentioned in incident {incident_id}",
                    body=body.body[:200],
                    resource_type="incident",
                    resource_id=str(incident_id),
                    link_path=f"/incidents/{incident_id}",
                )
    return comment


@router.post("/incidents/{incident_id}/tickets", status_code=status.HTTP_201_CREATED)
async def create_incident_ticket(
    incident_id: UUID,
    body: TicketCreateRequest,
    auth: AuthContext = Depends(require_permission("incidents:write")),  # noqa: B008
    store: ProblemDetailStore = Depends(get_problem_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    # [HUMAN REVIEW] DIFF-02 approval gate + T-30-08 SSRF validation
    if body.requires_approval:
        ticket = await store.create_ticket(
            auth.tenant_id,
            incident_id,
            body.provider,
            body.title,
            body.description,
            True,
            "pending_approval",
            "",
            "",
            auth.actor_id,
        )
        if ticket is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Incident not found")
        await _safe_audit_log(
            audit,
            store,
            auth.tenant_id,
            auth.actor_id,
            "incident.ticket.request",
            "incident_ticket",
            str(ticket["id"]),
            {"incident_id": str(incident_id), "provider": body.provider},
        )
        return ticket

    ext_key, ext_url = await _dispatch_ticket_to_channel(
        store, auth.tenant_id, incident_id, body.provider, body.title, body.description
    )
    ticket = await store.create_ticket(
        auth.tenant_id,
        incident_id,
        body.provider,
        body.title,
        body.description,
        False,
        "created",
        ext_key,
        ext_url,
        auth.actor_id,
    )
    if ticket is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Incident not found")
    await _safe_audit_log(
        audit,
        store,
        auth.tenant_id,
        auth.actor_id,
        "incident.ticket.create",
        "incident_ticket",
        str(ticket["id"]),
        {
            "incident_id": str(incident_id),
            "provider": body.provider,
            "external_key": ext_key,
        },
    )
    return ticket


@router.post("/incidents/{incident_id}/tickets/{ticket_id}/approve")
async def approve_incident_ticket(
    incident_id: UUID,
    ticket_id: UUID,
    auth: AuthContext = Depends(require_permission("incidents:write")),  # noqa: B008
    store: ProblemDetailStore = Depends(get_problem_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    # [HUMAN REVIEW] DIFF-02 atomic approval claim + T-30-08 SSRF validation
    existing = await store.get_ticket(auth.tenant_id, incident_id, ticket_id)
    if existing is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Ticket not found")
    if existing.get("status") != "pending_approval":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Ticket cannot be approved from status {existing.get('status')!r}",
        )
    idempotency_key = f"ticket:{ticket_id}:{uuid4()}"
    claimed = await store.claim_ticket_for_dispatch(
        auth.tenant_id,
        incident_id,
        ticket_id,
        auth.actor_id,
        idempotency_key,
    )
    if claimed is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Ticket has already been claimed or approved",
        )
    ext_key, ext_url = await _dispatch_ticket_to_channel(
        store,
        auth.tenant_id,
        incident_id,
        str(claimed["provider"]),
        str(claimed["title"]),
        str(claimed.get("description") or ""),
    )
    approved = await store.approve_ticket(
        auth.tenant_id, incident_id, ticket_id, auth.actor_id, ext_key, ext_url
    )
    if approved is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Ticket not found")
    await _safe_audit_log(
        audit,
        store,
        auth.tenant_id,
        auth.actor_id,
        "incident.ticket.approve",
        "incident_ticket",
        str(ticket_id),
        {
            "incident_id": str(incident_id),
            "provider": approved["provider"],
            "external_key": approved["external_key"],
            "idempotency_key": idempotency_key,
        },
    )
    return approved


@router.post("/incidents/{incident_id}/rca/feedback", status_code=status.HTTP_201_CREATED)
async def submit_rca_feedback(
    incident_id: UUID,
    body: RcaFeedbackRequest,
    auth: AuthContext = Depends(require_permission("rca:read")),  # noqa: B008
    store: ProblemDetailStore = Depends(get_problem_store),  # noqa: B008
    audit: AuditLogger = Depends(get_audit_logger),  # noqa: B008
) -> dict[str, Any]:
    # [HUMAN REVIEW] AI-16 RCA feedback capture
    feedback = await store.add_rca_feedback(
        auth.tenant_id,
        incident_id,
        body.rca_result_id,
        body.evidence_id,
        body.verdict,
        body.reason,
        auth.actor_id,
    )
    if feedback is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Incident not found")
    await _safe_audit_log(
        audit,
        store,
        auth.tenant_id,
        auth.actor_id,
        "rca.feedback",
        "rca_feedback",
        str(feedback["id"]),
        {
            "incident_id": str(incident_id),
            "evidence_id": body.evidence_id,
            "verdict": body.verdict,
        },
    )
    return feedback

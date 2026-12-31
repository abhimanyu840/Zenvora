"""Phase 34 (U13: Dashboards and Reports) backend unit & security test suite.

Covers U13-01..U13-05, U13-07, RBAC, visibility enforcement, copy-once kiosk token
scoping/revocation/expiry, CORS preflight, offline PDF-1.4/CSV generation, audit
logging, cross-tenant isolation, and migration 00015 static RLS invariants.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from app.auth import AuthContext, get_token_verifier
from app.config import Settings
from app.main import create_app
from app.routers.dashboards import (
    MAX_REPORT_RECIPIENTS,
    MAX_VERSION_HISTORY_LIMIT,
    MAX_WIDGETS_PER_DASHBOARD,
    DashboardCreateRequest,
    DashboardItem,
    DashboardTeamItem,
    DashboardTimeRange,
    DashboardUpdateRequest,
    DashboardVersionItem,
    DashboardVisibility,
    KioskAuthContext,
    KioskTokenMeta,
    ReportArtifactDownload,
    ReportCreateRequest,
    ReportRunItem,
    ReportUpdateRequest,
    SavedViewCreateRequest,
    SavedViewItem,
    SavedViewPatchRequest,
    SavedViewScope,
    ScheduledReportItem,
    TenantTelemetrySnapshot,
    _compute_next_run,
    _normalize_variables,
)

TENANT_A = uuid4()
TENANT_B = uuid4()
ADMIN_A = uuid4()
OP_A1 = uuid4()
OP_A2 = uuid4()
VIEWER_A = uuid4()
ADMIN_B = uuid4()
TEAM_NOC_A = uuid4()
TEAM_DB_A = uuid4()


class StaticTokenVerifier:
    def __init__(self, mapping: dict[str, AuthContext]) -> None:
        import hashlib

        self._by_hash = {
            hashlib.sha256(raw.encode("utf-8")).hexdigest(): ctx
            for raw, ctx in mapping.items()
        }

    async def verify_token(self, token_hash: str) -> AuthContext | None:
        return self._by_hash.get(token_hash)


class RecordingAuditLogger:
    def __init__(self) -> None:
        self.events: list[dict[str, Any]] = []

    async def log(
        self,
        tenant_id: UUID,
        actor_id: UUID | None,
        action: str,
        resource_type: str,
        resource_id: str,
        metadata: dict[str, Any] | None = None,
    ) -> str:
        eid = str(uuid4())
        self.events.append(
            {
                "id": eid,
                "tenant_id": str(tenant_id),
                "actor_id": str(actor_id) if actor_id else None,
                "action": action,
                "resource_type": resource_type,
                "resource_id": resource_id,
                "metadata": metadata or {},
            }
        )
        return eid


@dataclass
class _KioskRecord:
    meta: KioskTokenMeta
    tenant_id: UUID
    dashboard_id: UUID
    token_hash: str
    expires_at: datetime
    revoked_at: datetime | None = None


@dataclass
class _RunRecord:
    item: ReportRunItem
    tenant_id: UUID
    report_name: str
    artifact_bytes: bytes


class InMemoryDashboardsStore:
    """Deterministic multi-tenant in-memory implementation of DashboardsStore."""

    def __init__(self) -> None:
        self.teams: dict[UUID, list[DashboardTeamItem]] = {
            TENANT_A: [
                DashboardTeamItem(id=str(TEAM_NOC_A), name="NOC"),
                DashboardTeamItem(id=str(TEAM_DB_A), name="Database"),
            ],
            TENANT_B: [],
        }
        self.user_teams: dict[tuple[UUID, UUID], set[str]] = {
            (TENANT_A, OP_A1): {str(TEAM_NOC_A), "NOC"},
            (TENANT_A, OP_A2): {str(TEAM_DB_A), "Database"},
        }
        self.dashboards: dict[tuple[UUID, UUID], DashboardItem] = {}
        self.versions: dict[tuple[UUID, UUID], list[DashboardVersionItem]] = {}
        self.kiosk_tokens: dict[UUID, _KioskRecord] = {}
        self.saved_views: dict[tuple[UUID, UUID], SavedViewItem] = {}
        self.reports: dict[tuple[UUID, UUID], ScheduledReportItem] = {}
        self.report_runs: dict[UUID, _RunRecord] = {}
        self.snapshots: dict[UUID, TenantTelemetrySnapshot] = {
            TENANT_A: TenantTelemetrySnapshot(
                workspace_name="Acme Ops",
                hosts=[
                    {
                        "id": str(uuid4()),
                        "hostname": "web-01.acme.local",
                        "status": "online",
                        "os": "linux",
                        "ip_address": "10.0.0.10",
                        "cpu_pct": 85.4,
                        "memory_pct": 62.0,
                        "disk_pct": 55.0,
                        "last_seen": "2026-12-12T10:00:00+00:00",
                    },
                    {
                        "id": str(uuid4()),
                        "hostname": "=CMD('calc')",
                        "status": "offline",
                        "os": "linux",
                        "ip_address": "10.0.0.11",
                        "cpu_pct": 94.2,
                        "memory_pct": 91.5,
                        "disk_pct": None,
                        "last_seen": "2026-12-12T09:50:00+00:00",
                    },
                    {
                        "id": str(uuid4()),
                        "hostname": "+1host",
                        "status": "online",
                        "os": "windows",
                        "ip_address": "10.0.0.12",
                        "cpu_pct": None,
                        "memory_pct": None,
                        "disk_pct": None,
                        "last_seen": "2026-12-12T10:00:00+00:00",
                    },
                ],
                incidents=[
                    {
                        "id": str(uuid4()),
                        "title": "-2 Disk saturation on db-01",
                        "severity": "critical",
                        "status": "open",
                        "hostname": "@evil-host",
                        "created_at": "2026-12-12T09:55:00+00:00",
                    },
                    {
                        "id": str(uuid4()),
                        "title": "Elevated latency on web-01",
                        "severity": "warning",
                        "status": "open",
                        "hostname": "web-01.acme.local",
                        "created_at": "2026-12-12T09:58:00+00:00",
                    },
                ],
                alert_rules_total=10,
                alert_rules_enabled=8,
            ),
            TENANT_B: TenantTelemetrySnapshot(
                workspace_name="Empty Tenant",
                hosts=[],
                incidents=[],
                alert_rules_total=0,
                alert_rules_enabled=0,
            ),
        }

    async def list_teams(self, tenant_id: UUID) -> list[DashboardTeamItem]:
        return list(self.teams.get(tenant_id, []))

    async def get_user_teams(self, tenant_id: UUID, actor_id: UUID | None) -> set[str]:
        if actor_id is None:
            return set()
        return set(self.user_teams.get((tenant_id, actor_id), set()))

    async def list_dashboards(self, tenant_id: UUID) -> list[DashboardItem]:
        return [d for (tid, _), d in self.dashboards.items() if tid == tenant_id]

    async def get_dashboard(
        self, tenant_id: UUID, dashboard_id: UUID
    ) -> DashboardItem | None:
        return self.dashboards.get((tenant_id, dashboard_id))

    async def create_dashboard(
        self,
        tenant_id: UUID,
        owner_id: UUID | None,
        owner_label: str,
        payload: DashboardCreateRequest,
        resolved_widgets: list[dict[str, Any]],
        resolved_variables: dict[str, str],
        resolved_time_range: DashboardTimeRange,
    ) -> DashboardItem:
        did = uuid4()
        now = datetime.now(UTC).isoformat()
        item = DashboardItem(
            id=str(did),
            tenant_id=str(tenant_id),
            name=payload.name,
            description=payload.description,
            template_key=payload.template_key,
            visibility=payload.visibility,
            team_id=str(payload.team_id) if payload.team_id else None,
            owner_id=str(owner_id) if owner_id else None,
            owner_label=owner_label,
            time_range=resolved_time_range,
            variables=resolved_variables,
            widgets=resolved_widgets,
            current_version=1,
            created_at=now,
            updated_at=now,
        )
        self.dashboards[(tenant_id, did)] = item
        self.versions[(tenant_id, did)] = [
            DashboardVersionItem(
                id=str(uuid4()),
                dashboard_id=str(did),
                version_number=1,
                name=item.name,
                description=item.description,
                time_range=item.time_range,
                variables=dict(item.variables),
                widgets=list(item.widgets),
                change_summary="Initial version",
                created_by=item.owner_id,
                created_by_label=owner_label,
                created_at=now,
            )
        ]
        return item

    async def update_dashboard(
        self,
        tenant_id: UUID,
        dashboard_id: UUID,
        actor_id: UUID | None,
        actor_label: str,
        payload: DashboardUpdateRequest,
    ) -> DashboardItem | None:
        existing = self.dashboards.get((tenant_id, dashboard_id))
        if existing is None:
            return None
        now = datetime.now(UTC).isoformat()
        next_ver = existing.current_version + 1
        updated = existing.model_copy(
            update={
                "name": payload.name,
                "description": payload.description,
                "visibility": payload.visibility,
                "team_id": str(payload.team_id) if payload.team_id else None,
                "time_range": payload.time_range,
                "variables": _normalize_variables(payload.variables),
                "widgets": [w.model_dump() for w in payload.widgets],
                "current_version": next_ver,
                "updated_at": now,
            }
        )
        self.dashboards[(tenant_id, dashboard_id)] = updated
        self.versions.setdefault((tenant_id, dashboard_id), []).append(
            DashboardVersionItem(
                id=str(uuid4()),
                dashboard_id=str(dashboard_id),
                version_number=next_ver,
                name=updated.name,
                description=updated.description,
                time_range=updated.time_range,
                variables=dict(updated.variables),
                widgets=list(updated.widgets),
                change_summary=payload.change_summary or f"Updated to v{next_ver}",
                created_by=str(actor_id) if actor_id else None,
                created_by_label=actor_label,
                created_at=now,
            )
        )
        return updated

    async def delete_dashboard(self, tenant_id: UUID, dashboard_id: UUID) -> bool:
        return self.dashboards.pop((tenant_id, dashboard_id), None) is not None

    async def duplicate_dashboard(
        self,
        tenant_id: UUID,
        source: DashboardItem,
        owner_id: UUID | None,
        owner_label: str,
        name: str,
        visibility: DashboardVisibility,
        team_id: UUID | None,
    ) -> DashboardItem:
        req = DashboardCreateRequest(
            name=name,
            description=source.description,
            template_key=source.template_key,
            visibility=visibility,
            team_id=team_id,
            time_range=source.time_range,
            variables=source.variables,
            widgets=[],
        )
        return await self.create_dashboard(
            tenant_id=tenant_id,
            owner_id=owner_id,
            owner_label=owner_label,
            payload=req,
            resolved_widgets=list(source.widgets),
            resolved_variables=_normalize_variables(source.variables),
            resolved_time_range=source.time_range,
        )

    async def list_versions(
        self, tenant_id: UUID, dashboard_id: UUID, limit: int = MAX_VERSION_HISTORY_LIMIT
    ) -> list[DashboardVersionItem]:
        items = list(self.versions.get((tenant_id, dashboard_id), []))
        items.sort(key=lambda v: v.version_number, reverse=True)
        return items[:limit]

    async def restore_version(
        self,
        tenant_id: UUID,
        dashboard_id: UUID,
        version_number: int,
        actor_id: UUID | None,
        actor_label: str,
    ) -> DashboardItem | None:
        existing = self.dashboards.get((tenant_id, dashboard_id))
        if existing is None:
            return None
        versions = self.versions.get((tenant_id, dashboard_id), [])
        target = next((v for v in versions if v.version_number == version_number), None)
        if target is None:
            return None
        now = datetime.now(UTC).isoformat()
        next_ver = existing.current_version + 1
        restored = existing.model_copy(
            update={
                "name": target.name,
                "description": target.description,
                "time_range": target.time_range,
                "variables": dict(target.variables),
                "widgets": list(target.widgets),
                "current_version": next_ver,
                "updated_at": now,
            }
        )
        self.dashboards[(tenant_id, dashboard_id)] = restored
        versions.append(
            DashboardVersionItem(
                id=str(uuid4()),
                dashboard_id=str(dashboard_id),
                version_number=next_ver,
                name=restored.name,
                description=restored.description,
                time_range=restored.time_range,
                variables=dict(restored.variables),
                widgets=list(restored.widgets),
                change_summary=f"Restored from v{version_number}",
                created_by=str(actor_id) if actor_id else None,
                created_by_label=actor_label,
                created_at=now,
            )
        )
        return restored

    async def list_kiosk_tokens(
        self, tenant_id: UUID, dashboard_id: UUID
    ) -> list[KioskTokenMeta]:
        return [
            rec.meta
            for rec in self.kiosk_tokens.values()
            if rec.tenant_id == tenant_id and rec.dashboard_id == dashboard_id
        ]

    async def create_kiosk_token(
        self,
        tenant_id: UUID,
        dashboard_id: UUID,
        name: str,
        token_hash: str,
        token_prefix: str,
        expires_at: datetime,
        created_by: UUID | None,
    ) -> KioskTokenMeta:
        tid = uuid4()
        now = datetime.now(UTC).isoformat()
        meta = KioskTokenMeta(
            id=str(tid),
            dashboard_id=str(dashboard_id),
            name=name,
            token_prefix=token_prefix,
            expires_at=expires_at.isoformat(),
            revoked_at=None,
            last_used_at=None,
            created_by=str(created_by) if created_by else None,
            created_at=now,
        )
        self.kiosk_tokens[tid] = _KioskRecord(
            meta=meta,
            tenant_id=tenant_id,
            dashboard_id=dashboard_id,
            token_hash=token_hash,
            expires_at=expires_at,
        )
        return meta

    async def revoke_kiosk_token(
        self, tenant_id: UUID, dashboard_id: UUID, token_id: UUID
    ) -> bool:
        rec = self.kiosk_tokens.get(token_id)
        if (
            rec is None
            or rec.tenant_id != tenant_id
            or rec.dashboard_id != dashboard_id
            or rec.revoked_at is not None
        ):
            return False
        now = datetime.now(UTC)
        rec.revoked_at = now
        rec.meta = rec.meta.model_copy(update={"revoked_at": now.isoformat()})
        return True

    async def resolve_kiosk_token(self, token_hash: str) -> KioskAuthContext | None:
        now = datetime.now(UTC)
        for token_id, rec in self.kiosk_tokens.items():
            if (
                rec.token_hash == token_hash
                and rec.revoked_at is None
                and rec.expires_at > now
            ):
                return KioskAuthContext(
                    token_id=token_id,
                    tenant_id=rec.tenant_id,
                    dashboard_id=rec.dashboard_id,
                    expires_at=rec.expires_at,
                )
        return None

    async def touch_kiosk_token(self, tenant_id: UUID, token_id: UUID) -> None:
        rec = self.kiosk_tokens.get(token_id)
        if rec and rec.tenant_id == tenant_id:
            rec.meta = rec.meta.model_copy(update={"last_used_at": datetime.now(UTC).isoformat()})

    async def gather_telemetry_snapshot(self, tenant_id: UUID) -> TenantTelemetrySnapshot:
        return self.snapshots.get(
            tenant_id,
            TenantTelemetrySnapshot(
                workspace_name="Zenvora",
                hosts=[],
                incidents=[],
                alert_rules_total=0,
                alert_rules_enabled=0,
            ),
        )

    async def list_saved_views(
        self,
        tenant_id: UUID,
        actor_id: UUID | None,
        *,
        scope: SavedViewScope | None = None,
        pinned_nav: bool | None = None,
        pinned_home: bool | None = None,
    ) -> list[SavedViewItem]:
        out: list[SavedViewItem] = []
        for (tid, _), item in self.saved_views.items():
            if tid != tenant_id:
                continue
            if item.visibility != "workspace" and item.owner_id != (
                str(actor_id) if actor_id else None
            ):
                continue
            if scope is not None and item.scope != scope:
                continue
            if pinned_nav is not None and item.pinned_nav != pinned_nav:
                continue
            if pinned_home is not None and item.pinned_home != pinned_home:
                continue
            out.append(item)
        return out

    async def get_saved_view(self, tenant_id: UUID, view_id: UUID) -> SavedViewItem | None:
        return self.saved_views.get((tenant_id, view_id))

    async def create_saved_view(
        self,
        tenant_id: UUID,
        owner_id: UUID | None,
        payload: SavedViewCreateRequest,
    ) -> SavedViewItem:
        vid = uuid4()
        now = datetime.now(UTC).isoformat()
        item = SavedViewItem(
            id=str(vid),
            scope=payload.scope,
            name=payload.name,
            filters=dict(payload.filters),
            pinned_nav=payload.pinned_nav,
            pinned_home=payload.pinned_home,
            visibility=payload.visibility,
            owner_id=str(owner_id) if owner_id else None,
            created_at=now,
            updated_at=now,
        )
        self.saved_views[(tenant_id, vid)] = item
        return item

    async def patch_saved_view(
        self,
        tenant_id: UUID,
        view_id: UUID,
        payload: SavedViewPatchRequest,
    ) -> SavedViewItem | None:
        existing = self.saved_views.get((tenant_id, view_id))
        if existing is None:
            return None
        updates: dict[str, Any] = {"updated_at": datetime.now(UTC).isoformat()}
        if payload.name is not None:
            updates["name"] = payload.name
        if payload.filters is not None:
            updates["filters"] = dict(payload.filters)
        if payload.pinned_nav is not None:
            updates["pinned_nav"] = payload.pinned_nav
        if payload.pinned_home is not None:
            updates["pinned_home"] = payload.pinned_home
        if payload.visibility is not None:
            updates["visibility"] = payload.visibility
        updated = existing.model_copy(update=updates)
        self.saved_views[(tenant_id, view_id)] = updated
        return updated

    async def delete_saved_view(self, tenant_id: UUID, view_id: UUID) -> bool:
        return self.saved_views.pop((tenant_id, view_id), None) is not None

    async def list_reports(self, tenant_id: UUID) -> list[ScheduledReportItem]:
        return [r for (tid, _), r in self.reports.items() if tid == tenant_id]

    async def get_report(
        self, tenant_id: UUID, report_id: UUID
    ) -> ScheduledReportItem | None:
        return self.reports.get((tenant_id, report_id))

    async def create_report(
        self,
        tenant_id: UUID,
        created_by: UUID | None,
        payload: ReportCreateRequest,
    ) -> ScheduledReportItem:
        rid = uuid4()
        now = datetime.now(UTC)
        item = ScheduledReportItem(
            id=str(rid),
            tenant_id=str(tenant_id),
            name=payload.name,
            report_type=payload.report_type,
            format=payload.format,
            cadence=payload.cadence,
            schedule_cron=payload.schedule_cron or "0 8 * * 1",
            recipients=list(payload.recipients),
            filters=dict(payload.filters),
            enabled=payload.enabled,
            last_run_at=None,
            next_run_at=_compute_next_run(payload.cadence, now).isoformat(),
            created_by=str(created_by) if created_by else None,
            created_at=now.isoformat(),
            updated_at=now.isoformat(),
        )
        self.reports[(tenant_id, rid)] = item
        return item

    async def update_report(
        self,
        tenant_id: UUID,
        report_id: UUID,
        payload: ReportUpdateRequest,
    ) -> ScheduledReportItem | None:
        existing = self.reports.get((tenant_id, report_id))
        if existing is None:
            return None
        now = datetime.now(UTC)
        updated = existing.model_copy(
            update={
                "name": payload.name,
                "report_type": payload.report_type,
                "format": payload.format,
                "cadence": payload.cadence,
                "schedule_cron": payload.schedule_cron or existing.schedule_cron,
                "recipients": list(payload.recipients),
                "filters": dict(payload.filters),
                "enabled": payload.enabled,
                "next_run_at": _compute_next_run(payload.cadence, now).isoformat(),
                "updated_at": now.isoformat(),
            }
        )
        self.reports[(tenant_id, report_id)] = updated
        return updated

    async def delete_report(self, tenant_id: UUID, report_id: UUID) -> bool:
        return self.reports.pop((tenant_id, report_id), None) is not None

    async def record_report_run(
        self,
        tenant_id: UUID,
        report: ScheduledReportItem,
        *,
        row_count: int,
        summary: dict[str, Any],
        artifact_bytes: bytes,
        triggered_by: UUID | None,
        run_at: datetime,
    ) -> ReportRunItem:
        run_id = uuid4()
        item = ReportRunItem(
            id=str(run_id),
            report_id=report.id,
            report_type=report.report_type,
            format=report.format,
            status="completed",
            row_count=row_count,
            byte_size=len(artifact_bytes),
            summary=dict(summary),
            error_message=None,
            triggered_by=str(triggered_by) if triggered_by else None,
            created_at=run_at.isoformat(),
        )
        self.report_runs[run_id] = _RunRecord(
            item=item,
            tenant_id=tenant_id,
            report_name=report.name,
            artifact_bytes=artifact_bytes,
        )
        rid = UUID(report.id)
        if (tenant_id, rid) in self.reports:
            self.reports[(tenant_id, rid)] = self.reports[(tenant_id, rid)].model_copy(
                update={
                    "last_run_at": run_at.isoformat(),
                    "next_run_at": _compute_next_run(report.cadence, run_at).isoformat(),
                }
            )
        return item

    async def list_report_runs(
        self, tenant_id: UUID, report_id: UUID, limit: int = 50
    ) -> list[ReportRunItem]:
        runs = [
            rec.item
            for rec in self.report_runs.values()
            if rec.tenant_id == tenant_id and rec.item.report_id == str(report_id)
        ]
        runs.sort(key=lambda r: r.created_at or "", reverse=True)
        return runs[:limit]

    async def get_report_run_artifact(
        self, tenant_id: UUID, run_id: UUID
    ) -> ReportArtifactDownload | None:
        rec = self.report_runs.get(run_id)
        if rec is None or rec.tenant_id != tenant_id:
            return None
        return ReportArtifactDownload(
            run_id=str(run_id),
            report_name=rec.report_name,
            format=rec.item.format,
            artifact_bytes=rec.artifact_bytes,
        )


@dataclass
class _Harness:
    client: TestClient
    store: InMemoryDashboardsStore
    audit: RecordingAuditLogger
    tokens: dict[str, str] = field(default_factory=dict)

    def auth(self, who: str) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.tokens[who]}"}


@pytest.fixture()
def harness() -> _Harness:
    settings = Settings(
        pg_app_dsn="postgresql://unused:unused@127.0.0.1:5432/unused",
        ch_host="127.0.0.1",
        ch_port=8123,
        ch_user="default",
        ch_password="",
        ch_db="default",
        cors_origins=["http://localhost:5173"],
    )
    app = create_app(settings)
    store = InMemoryDashboardsStore()
    audit = RecordingAuditLogger()
    app.state.dashboards_store = store
    app.state.dashboards_audit_logger = audit

    tokens = {
        "admin_a": "tok-admin-a",
        "op_a1": "tok-op-a1",
        "op_a2": "tok-op-a2",
        "viewer_a": "tok-viewer-a",
        "admin_b": "tok-admin-b",
    }
    verifier = StaticTokenVerifier(
        {
            tokens["admin_a"]: AuthContext(tenant_id=TENANT_A, role="admin", actor_id=ADMIN_A),
            tokens["op_a1"]: AuthContext(tenant_id=TENANT_A, role="operator", actor_id=OP_A1),
            tokens["op_a2"]: AuthContext(tenant_id=TENANT_A, role="operator", actor_id=OP_A2),
            tokens["viewer_a"]: AuthContext(tenant_id=TENANT_A, role="viewer", actor_id=VIEWER_A),
            tokens["admin_b"]: AuthContext(tenant_id=TENANT_B, role="admin", actor_id=ADMIN_B),
        }
    )
    app.dependency_overrides[get_token_verifier] = lambda: verifier
    client = TestClient(app)
    return _Harness(client=client, store=store, audit=audit, tokens=tokens)


# ---------------------------------------------------------------------------
# U13-01 & U13-02: Templates & Custom Dashboards CRUD
# ---------------------------------------------------------------------------


def test_templates_and_dashboard_crud(harness: _Harness) -> None:
    # Phase 60-05 + Phase 61-05: 3 Phase A + 4 visible Phase B built-in templates
    # (telegraf-host-overview is hidden via requires.sources: ["influx-telegraf"])
    r = harness.client.get("/api/v1/dashboards/templates", headers=harness.auth("viewer_a"))
    assert r.status_code == 200
    tpl_names = [t["name"] for t in r.json()["templates"]]
    assert tpl_names == [
        "Fleet Overview",
        "Server Detail",
        "Problems & Alerts",
        "Network Devices",
        "Platform Health",
        "Storage Capacity",
        "Windows Server",
    ]
    assert "Telegraf Host Overview" not in tpl_names

    # Create from template
    r = harness.client.post(
        "/api/v1/dashboards",
        headers=harness.auth("op_a1"),
        json={"name": "Prod Fleet", "template_key": "fleet_overview"},
    )
    assert r.status_code == 201
    dash = r.json()["dashboard"]
    assert dash["name"] == "Prod Fleet"
    assert dash["current_version"] == 1
    assert len(dash["widgets"]) >= 4

    # Create from scratch with custom widget
    r = harness.client.post(
        "/api/v1/dashboards",
        headers=harness.auth("op_a1"),
        json={
            "name": "Custom Scratch",
            "description": "Hand-crafted board",
            "time_range": "6h",
            "variables": {"host": "web-01", "group": "prod"},
            "widgets": [
                {
                    "id": "w1",
                    "type": "chart",
                    "title": "CPU",
                    "x": 0,
                    "y": 0,
                    "w": 6,
                    "h": 3,
                    "config": {"metric": "cpu.usage_pct"},
                }
            ],
        },
    )
    assert r.status_code == 201
    custom_id = r.json()["dashboard"]["id"]

    # Update layout, variables, and time range
    r = harness.client.put(
        f"/api/v1/dashboards/{custom_id}",
        headers=harness.auth("op_a1"),
        json={
            "name": "Custom Scratch v2",
            "description": "Updated",
            "visibility": "workspace",
            "time_range": "24h",
            "variables": {"host": "web-02", "group": "prod"},
            "widgets": [
                {
                    "id": "w1",
                    "type": "number",
                    "title": "CPU Now",
                    "x": 0,
                    "y": 0,
                    "w": 4,
                    "h": 2,
                    "config": {},
                }
            ],
            "change_summary": "Switched to number tile",
        },
    )
    assert r.status_code == 200
    assert r.json()["dashboard"]["current_version"] == 2
    assert r.json()["dashboard"]["time_range"] == "24h"
    assert r.json()["dashboard"]["variables"]["host"] == "web-02"

    # Widget cap (> 40 rejected with 422)
    too_many = [
        {"id": f"w-{i}", "type": "number", "title": f"W{i}", "x": 0, "y": i, "w": 3, "h": 2}
        for i in range(MAX_WIDGETS_PER_DASHBOARD + 1)
    ]
    r = harness.client.post(
        "/api/v1/dashboards",
        headers=harness.auth("op_a1"),
        json={"name": "Too Big", "widgets": too_many},
    )
    assert r.status_code == 422

    # Delete
    r = harness.client.delete(
        f"/api/v1/dashboards/{custom_id}",
        headers=harness.auth("op_a1"),
    )
    assert r.status_code == 200
    r = harness.client.get(
        f"/api/v1/dashboards/{custom_id}",
        headers=harness.auth("op_a1"),
    )
    assert r.status_code == 404


# ---------------------------------------------------------------------------
# U13-03: Teams list, RBAC, Visibility, Duplicate, Version Restore & Audit
# ---------------------------------------------------------------------------


def test_rbac_visibility_duplicate_versions_and_audit(harness: _Harness) -> None:
    # Tenant teams list accessible with dashboards:read (viewer)
    r = harness.client.get("/api/v1/dashboards/teams", headers=harness.auth("viewer_a"))
    assert r.status_code == 200
    teams = r.json()["teams"]
    assert {t["name"] for t in teams} == {"NOC", "Database"}
    assert all("id" in t and "name" in t for t in teams)

    # Viewer cannot create dashboards (403) but can list (200)
    r = harness.client.post(
        "/api/v1/dashboards",
        headers=harness.auth("viewer_a"),
        json={"name": "Viewer Attempt"},
    )
    assert r.status_code == 403
    assert (
        harness.client.get("/api/v1/dashboards", headers=harness.auth("viewer_a")).status_code
        == 200
    )

    # OP_A1 creates a private dashboard
    r = harness.client.post(
        "/api/v1/dashboards",
        headers=harness.auth("op_a1"),
        json={"name": "OP1 Private", "visibility": "private"},
    )
    assert r.status_code == 201
    priv_id = r.json()["dashboard"]["id"]

    # OP_A2 (different non-admin operator) gets 403 on private dashboard
    assert (
        harness.client.get(
            f"/api/v1/dashboards/{priv_id}", headers=harness.auth("op_a2")
        ).status_code
        == 403
    )
    # Owner (OP_A1) and Admin (ADMIN_A) get 200
    assert (
        harness.client.get(
            f"/api/v1/dashboards/{priv_id}", headers=harness.auth("op_a1")
        ).status_code
        == 200
    )
    assert (
        harness.client.get(
            f"/api/v1/dashboards/{priv_id}", headers=harness.auth("admin_a")
        ).status_code
        == 200
    )

    # Change visibility from private -> team (TEAM_NOC_A) and verify audit log
    r = harness.client.put(
        f"/api/v1/dashboards/{priv_id}",
        headers=harness.auth("op_a1"),
        json={
            "name": "NOC Shared Board",
            "visibility": "team",
            "team_id": str(TEAM_NOC_A),
            "time_range": "1h",
            "variables": {"host": "", "group": ""},
            "widgets": [],
        },
    )
    assert r.status_code == 200
    assert r.json()["dashboard"]["current_version"] == 2

    # OP_A2 is in Database team (not NOC) -> still 403
    assert (
        harness.client.get(
            f"/api/v1/dashboards/{priv_id}", headers=harness.auth("op_a2")
        ).status_code
        == 403
    )

    # Duplicate dashboard
    r = harness.client.post(
        f"/api/v1/dashboards/{priv_id}/duplicate",
        headers=harness.auth("op_a1"),
        json={"name": "NOC Shared Copy"},
    )
    assert r.status_code == 201
    assert r.json()["dashboard"]["name"] == "NOC Shared Copy"
    assert r.json()["dashboard"]["current_version"] == 1

    # List versions (newest first) and restore v1 non-destructively -> creates v3
    r = harness.client.get(
        f"/api/v1/dashboards/{priv_id}/versions", headers=harness.auth("op_a1")
    )
    assert r.status_code == 200
    versions = r.json()["versions"]
    assert [v["version_number"] for v in versions] == [2, 1]

    r = harness.client.post(
        f"/api/v1/dashboards/{priv_id}/versions/1/restore",
        headers=harness.auth("op_a1"),
    )
    assert r.status_code == 200
    assert r.json()["dashboard"]["current_version"] == 3
    assert r.json()["dashboard"]["name"] == "OP1 Private"

    r = harness.client.get(
        f"/api/v1/dashboards/{priv_id}/versions", headers=harness.auth("op_a1")
    )
    assert [v["version_number"] for v in r.json()["versions"]] == [3, 2, 1]

    actions = [ev["action"] for ev in harness.audit.events]
    assert "dashboard.visibility.change" in actions
    assert "dashboard.version.restore" in actions
    assert "dashboard.duplicate" in actions


# ---------------------------------------------------------------------------
# U13-04: Unified Saved Views
# ---------------------------------------------------------------------------


def test_saved_views_scopes_pinning_rbac_and_tenant_isolation(harness: _Harness) -> None:
    created_ids: list[str] = []
    for scope in ("servers", "logs", "problems", "metrics"):
        r = harness.client.post(
            "/api/v1/saved-views",
            headers=harness.auth("viewer_a"),
            json={
                "scope": scope,
                "name": f"My {scope} view",
                "filters": {"status": "critical"},
                "visibility": "private",
            },
        )
        assert r.status_code == 201
        created_ids.append(r.json()["saved_view"]["id"])

    # Viewer cannot create workspace-visible saved view (403)
    r = harness.client.post(
        "/api/v1/saved-views",
        headers=harness.auth("viewer_a"),
        json={
            "scope": "servers",
            "name": "Shared Fleet",
            "filters": {},
            "visibility": "workspace",
        },
    )
    assert r.status_code == 403

    # Operator can create workspace saved view
    r = harness.client.post(
        "/api/v1/saved-views",
        headers=harness.auth("op_a1"),
        json={
            "scope": "servers",
            "name": "Workspace Servers",
            "filters": {"status": "offline"},
            "visibility": "workspace",
            "pinned_nav": True,
        },
    )
    assert r.status_code == 201

    # Toggle pinned_nav and pinned_home on viewer's own view
    vid = created_ids[0]
    r = harness.client.patch(
        f"/api/v1/saved-views/{vid}",
        headers=harness.auth("viewer_a"),
        json={"pinned_nav": True, "pinned_home": True},
    )
    assert r.status_code == 200
    assert r.json()["saved_view"]["pinned_nav"] is True
    assert r.json()["saved_view"]["pinned_home"] is True

    # Filter by scope + pinned_home
    r = harness.client.get(
        "/api/v1/saved-views?scope=servers&pinned_home=true",
        headers=harness.auth("viewer_a"),
    )
    assert r.status_code == 200
    assert [v["id"] for v in r.json()["saved_views"]] == [vid]

    # Cross-tenant isolation: Tenant B sees zero views from Tenant A
    r = harness.client.get("/api/v1/saved-views", headers=harness.auth("admin_b"))
    assert r.status_code == 200
    assert r.json()["saved_views"] == []

    # Delete own view
    assert (
        harness.client.delete(
            f"/api/v1/saved-views/{vid}", headers=harness.auth("viewer_a")
        ).status_code
        == 200
    )


# ---------------------------------------------------------------------------
# U13-05: Offline Scheduled Reports (PDF-1.4 & Formula-Safe CSV)
# ---------------------------------------------------------------------------


def test_offline_reports_pdf_csv_validation_and_honesty(harness: _Harness) -> None:
    # Recipient validation: invalid email -> 422
    r = harness.client.post(
        "/api/v1/reports",
        headers=harness.auth("op_a1"),
        json={
            "name": "Bad Email",
            "report_type": "weekly_health",
            "recipients": ["not-an-email"],
        },
    )
    assert r.status_code == 422

    # Recipient validation: > 50 recipients -> 422
    r = harness.client.post(
        "/api/v1/reports",
        headers=harness.auth("op_a1"),
        json={
            "name": "Too Many",
            "report_type": "weekly_health",
            "recipients": [f"u{i}@acme.local" for i in range(MAX_REPORT_RECIPIENTS + 1)],
        },
    )
    assert r.status_code == 422

    # Create & run all 4 report types in PDF
    for report_type in ("weekly_health", "sla_slo", "top_problems", "capacity"):
        r = harness.client.post(
            "/api/v1/reports",
            headers=harness.auth("op_a1"),
            json={
                "name": f"Scheduled {report_type}",
                "report_type": report_type,
                "format": "pdf",
                "cadence": "weekly",
                "recipients": ["ops@acme.local"],
            },
        )
        assert r.status_code == 201
        rep_id = r.json()["report"]["id"]

        run_res = harness.client.post(
            f"/api/v1/reports/{rep_id}/run", headers=harness.auth("op_a1")
        )
        assert run_res.status_code == 201
        run_meta = run_res.json()["run"]
        assert "artifact_bytes" not in run_meta
        assert run_meta["byte_size"] > 100

        # List runs excludes artifact_bytes
        runs_res = harness.client.get(
            f"/api/v1/reports/{rep_id}/runs", headers=harness.auth("viewer_a")
        )
        assert runs_res.status_code == 200
        assert len(runs_res.json()["runs"]) == 1
        assert "artifact_bytes" not in runs_res.json()["runs"][0]

        # Download PDF artifact
        dl = harness.client.get(
            f"/api/v1/reports/runs/{run_meta['id']}/download",
            headers=harness.auth("viewer_a"),
        )
        assert dl.status_code == 200
        assert dl.headers["content-type"].startswith("application/pdf")
        assert dl.headers["x-content-type-options"] == "nosniff"
        assert "attachment;" in dl.headers["content-disposition"]
        assert dl.content.startswith(b"%PDF-1.4\n")
        assert dl.content.rstrip().endswith(b"%%EOF")
        if report_type == "sla_slo":
            assert b"99.98" not in dl.content
            assert b"66.67%" in dl.content
            assert b"Service Health \\(SLOs\\)" in dl.content
            assert b"No custom Service SLOs configured yet" in dl.content

    # Empty tenant SLA/SLO report reports honest "n/a" (never 99.98%)
    r = harness.client.post(
        "/api/v1/reports",
        headers=harness.auth("admin_b"),
        json={"name": "Empty SLA", "report_type": "sla_slo", "format": "pdf"},
    )
    assert r.status_code == 201
    empty_run = harness.client.post(
        f"/api/v1/reports/{r.json()['report']['id']}/run",
        headers=harness.auth("admin_b"),
    )
    assert empty_run.status_code == 201
    dl_empty = harness.client.get(
        f"/api/v1/reports/runs/{empty_run.json()['run']['id']}/download",
        headers=harness.auth("admin_b"),
    )
    assert b"99.98" not in dl_empty.content
    assert b"n/a" in dl_empty.content

    # CSV formula injection neutralization (=CMD, +1, -2, @evil)
    r_csv = harness.client.post(
        "/api/v1/reports",
        headers=harness.auth("op_a1"),
        json={"name": "CSV Capacity", "report_type": "capacity", "format": "csv"},
    )
    assert r_csv.status_code == 201
    csv_rep_id = r_csv.json()["report"]["id"]
    run_csv = harness.client.post(
        f"/api/v1/reports/{csv_rep_id}/run", headers=harness.auth("op_a1")
    )
    assert run_csv.status_code == 201
    dl_csv = harness.client.get(
        f"/api/v1/reports/runs/{run_csv.json()['run']['id']}/download",
        headers=harness.auth("viewer_a"),
    )
    assert dl_csv.status_code == 200
    assert dl_csv.headers["content-type"].startswith("text/csv")
    csv_text = dl_csv.content.decode("utf-8")
    assert "'=CMD('calc')" in csv_text
    assert "'+1host" in csv_text

    # Top problems CSV escapes -2 and @evil
    r_prob = harness.client.post(
        "/api/v1/reports",
        headers=harness.auth("op_a1"),
        json={"name": "CSV Problems", "report_type": "top_problems", "format": "csv"},
    )
    run_prob = harness.client.post(
        f"/api/v1/reports/{r_prob.json()['report']['id']}/run",
        headers=harness.auth("op_a1"),
    )
    dl_prob = harness.client.get(
        f"/api/v1/reports/runs/{run_prob.json()['run']['id']}/download",
        headers=harness.auth("viewer_a"),
    )
    prob_text = dl_prob.content.decode("utf-8")
    assert "'-2 Disk saturation" in prob_text
    assert "'@evil-host" in prob_text

    # Update & delete report schedule + audit events
    upd = harness.client.put(
        f"/api/v1/reports/{csv_rep_id}",
        headers=harness.auth("op_a1"),
        json={
            "name": "CSV Capacity Daily",
            "report_type": "capacity",
            "format": "csv",
            "cadence": "daily",
            "enabled": False,
        },
    )
    assert upd.status_code == 200
    assert upd.json()["report"]["enabled"] is False
    assert (
        harness.client.delete(
            f"/api/v1/reports/{csv_rep_id}", headers=harness.auth("op_a1")
        ).status_code
        == 200
    )

    actions = [ev["action"] for ev in harness.audit.events]
    assert "report.schedule.create" in actions
    assert "report.schedule.update" in actions
    assert "report.schedule.delete" in actions
    assert "report.run.trigger" in actions


# ---------------------------------------------------------------------------
# U13-07: Scoped Copy-Once Kiosk Tokens & CORS Preflight [HUMAN REVIEW]
# ---------------------------------------------------------------------------


def test_kiosk_token_security_lifecycle_and_cors(harness: _Harness) -> None:
    d1 = harness.client.post(
        "/api/v1/dashboards",
        headers=harness.auth("op_a1"),
        json={"name": "NOC Wall 1", "template_key": "problems_alerts"},
    ).json()["dashboard"]["id"]
    d2 = harness.client.post(
        "/api/v1/dashboards",
        headers=harness.auth("op_a1"),
        json={"name": "NOC Wall 2", "template_key": "problems_alerts"},
    ).json()["dashboard"]["id"]

    # Mint copy-once hbk_ kiosk token
    mint = harness.client.post(
        f"/api/v1/dashboards/{d1}/kiosk-tokens",
        headers=harness.auth("op_a1"),
        json={"name": "Wall Display 1", "ttl_days": 14},
    )
    assert mint.status_code == 201
    body = mint.json()
    raw_token = body["token"]
    token_id = body["token_meta"]["id"]
    assert raw_token.startswith("hbk_")
    assert body["kiosk_url"] == f"#/dashboards/{d1}?kiosk=1"
    assert "token=" not in body["kiosk_url"]
    assert raw_token not in body["kiosk_url"]

    # List endpoint never returns token_hash or raw secret
    listed = harness.client.get(
        f"/api/v1/dashboards/{d1}/kiosk-tokens", headers=harness.auth("op_a1")
    )
    assert listed.status_code == 200
    tokens = listed.json()["tokens"]
    assert len(tokens) == 1
    assert "token_hash" not in tokens[0]
    assert raw_token not in str(tokens[0])

    # Valid X-Kiosk-Token returns 200 without Bearer auth
    ok = harness.client.get(
        f"/api/v1/kiosk/dashboards/{d1}",
        headers={"X-Kiosk-Token": raw_token},
    )
    assert ok.status_code == 200
    assert ok.json()["dashboard"]["id"] == d1
    assert ok.json()["snapshot"]["workspace_name"] == "Acme Ops"

    # Missing header -> 401
    assert harness.client.get(f"/api/v1/kiosk/dashboards/{d1}").status_code == 401

    # Query-string-only token rejected -> 401
    assert (
        harness.client.get(f"/api/v1/kiosk/dashboards/{d1}?token={raw_token}").status_code
        == 401
    )

    # Cross-dashboard access rejected -> 403
    assert (
        harness.client.get(
            f"/api/v1/kiosk/dashboards/{d2}",
            headers={"X-Kiosk-Token": raw_token},
        ).status_code
        == 403
    )

    # CORS preflight allows X-Kiosk-Token
    preflight = harness.client.options(
        f"/api/v1/kiosk/dashboards/{d1}",
        headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "X-Kiosk-Token",
        },
    )
    assert preflight.status_code == 200
    allowed_headers = preflight.headers.get("access-control-allow-headers", "").lower()
    assert "x-kiosk-token" in allowed_headers

    # Immediate revocation -> 401
    rev = harness.client.delete(
        f"/api/v1/dashboards/{d1}/kiosk-tokens/{token_id}",
        headers=harness.auth("op_a1"),
    )
    assert rev.status_code == 200
    assert (
        harness.client.get(
            f"/api/v1/kiosk/dashboards/{d1}",
            headers={"X-Kiosk-Token": raw_token},
        ).status_code
        == 401
    )

    # Expired token -> 401
    mint2 = harness.client.post(
        f"/api/v1/dashboards/{d1}/kiosk-tokens",
        headers=harness.auth("op_a1"),
        json={"name": "Expired Wall", "ttl_days": 1},
    ).json()
    raw_token2 = mint2["token"]
    tok2_uuid = UUID(mint2["token_meta"]["id"])
    harness.store.kiosk_tokens[tok2_uuid].expires_at = datetime.now(UTC) - timedelta(minutes=1)
    assert (
        harness.client.get(
            f"/api/v1/kiosk/dashboards/{d1}",
            headers={"X-Kiosk-Token": raw_token2},
        ).status_code
        == 401
    )

    actions = [ev["action"] for ev in harness.audit.events]
    assert "dashboard.kiosk_token.create" in actions
    assert "dashboard.kiosk_token.revoke" in actions


# ---------------------------------------------------------------------------
# Migration 00015 Static Security Verification
# ---------------------------------------------------------------------------


def test_migration_00015_rls_and_security_definer_invariants() -> None:
    repo_root = Path(__file__).resolve().parents[2]
    sql_path = (
        repo_root / "storage" / "postgres" / "migrations" / "00015_u13_dashboards_reports.sql"
    )
    sql = sql_path.read_text(encoding="utf-8")

    tables = (
        "dashboards",
        "dashboard_versions",
        "dashboard_kiosk_tokens",
        "saved_views",
        "scheduled_reports",
        "report_runs",
    )
    for table in tables:
        assert f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY;" in sql
        assert f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY;" in sql
        assert f"CREATE POLICY tenant_isolation ON {table}" in sql
        assert table in sql.split("GRANT SELECT, INSERT, UPDATE, DELETE ON")[1].split(
            "TO zenvora_app"
        )[0]

    assert "CREATE OR REPLACE FUNCTION resolve_kiosk_token(p_token_hash TEXT)" in sql
    assert "SECURITY DEFINER" in sql
    assert "SET search_path = public" in sql
    assert "GRANT EXECUTE ON FUNCTION resolve_kiosk_token(TEXT) TO zenvora_app;" in sql


# ---------------------------------------------------------------------------
# Phase 35 (U14-03 / U14-04 / U14-06) Regression Tests for U13 Reports
# ---------------------------------------------------------------------------


def test_u14_sla_slo_report_real_data_and_honest_empty_state(harness: _Harness) -> None:
    # 1. Empty SLO evaluations -> honest empty-state note, zero fabricated SLA percentages
    rep_empty = harness.client.post(
        "/api/v1/reports",
        headers=harness.auth("op_a1"),
        json={"name": "SLO Empty Check", "report_type": "sla_slo", "format": "pdf"},
    )
    assert rep_empty.status_code == 201
    run_empty = harness.client.post(
        f"/api/v1/reports/{rep_empty.json()['report']['id']}/run",
        headers=harness.auth("op_a1"),
    )
    assert run_empty.status_code == 201
    assert run_empty.json()["run"]["summary"]["slo_count"] == 0
    dl_empty = harness.client.get(
        f"/api/v1/reports/runs/{run_empty.json()['run']['id']}/download",
        headers=harness.auth("viewer_a"),
    )
    assert dl_empty.status_code == 200
    assert b"No custom Service SLOs configured yet" in dl_empty.content
    assert b"Service Health \\(SLOs\\)" in dl_empty.content
    assert b"99.98" not in dl_empty.content

    # 2. Populated U14 SLO evaluations -> renders Service SLO Compliance table & honest n/a
    base_snap = harness.store.snapshots[TENANT_A]
    harness.store.snapshots[TENANT_A] = TenantTelemetrySnapshot(
        workspace_name=base_snap.workspace_name,
        hosts=base_snap.hosts,
        incidents=base_snap.incidents,
        alert_rules_total=base_snap.alert_rules_total,
        alert_rules_enabled=base_snap.alert_rules_enabled,
        slo_evaluations=[
            {
                "slo": {
                    "service_name": "Payments API",
                    "name": "API Availability",
                    "target_pct": 99.9,
                },
                "observed_pct": 99.85,
                # Omit precomputed budget/burn fields to exercise compute_error_budget path
            },
            {
                "slo": {
                    "service_name": "=SLO_INJECT",
                    "name": "Checkout Latency",
                    "target_pct": 99.5,
                },
                "observed_pct": None,
                "error_budget_remaining_pct": None,
                "burn_rate": None,
                "status": "no_data",
            },
        ],
        capacity_forecasts=base_snap.capacity_forecasts,
    )

    rep_real = harness.client.post(
        "/api/v1/reports",
        headers=harness.auth("op_a1"),
        json={"name": "SLO Real Check", "report_type": "sla_slo", "format": "pdf"},
    )
    assert rep_real.status_code == 201
    run_real = harness.client.post(
        f"/api/v1/reports/{rep_real.json()['report']['id']}/run",
        headers=harness.auth("op_a1"),
    )
    assert run_real.status_code == 201
    run_summary = run_real.json()["run"]["summary"]
    assert run_summary["slo_count"] == 2
    assert run_summary["slos_breached"] == 1
    dl_real = harness.client.get(
        f"/api/v1/reports/runs/{run_real.json()['run']['id']}/download",
        headers=harness.auth("viewer_a"),
    )
    assert dl_real.status_code == 200
    assert b"Service SLO Compliance" in dl_real.content
    assert b"Payments" in dl_real.content
    assert b"99.85%" in dl_real.content
    assert b"1.50x" in dl_real.content
    assert b"0.0%" in dl_real.content
    assert b"no_data" in dl_real.content
    assert b"n/a" in dl_real.content
    assert b"99.98" not in dl_real.content

    # 3. CSV export neutralizes formula-prefixed service names
    rep_csv = harness.client.post(
        "/api/v1/reports",
        headers=harness.auth("op_a1"),
        json={"name": "SLO Real CSV", "report_type": "sla_slo", "format": "csv"},
    )
    run_csv = harness.client.post(
        f"/api/v1/reports/{rep_csv.json()['report']['id']}/run",
        headers=harness.auth("op_a1"),
    )
    dl_csv = harness.client.get(
        f"/api/v1/reports/runs/{run_csv.json()['run']['id']}/download",
        headers=harness.auth("viewer_a"),
    )
    csv_text = dl_csv.content.decode("utf-8")
    assert "'=SLO_INJECT" in csv_text
    assert "Payments API,API Availability,99.90%,99.85%,0.0%,1.50x,breached" in csv_text


def test_u14_capacity_report_forecasts_and_not_enough_data(harness: _Harness) -> None:
    base_snap = harness.store.snapshots[TENANT_A]
    harness.store.snapshots[TENANT_A] = TenantTelemetrySnapshot(
        workspace_name=base_snap.workspace_name,
        hosts=base_snap.hosts,
        incidents=base_snap.incidents,
        alert_rules_total=base_snap.alert_rules_total,
        alert_rules_enabled=base_snap.alert_rules_enabled,
        slo_evaluations=base_snap.slo_evaluations,
        capacity_forecasts=[
            {
                "host_id": "db-01.acme.local",
                "current_pct": 82.4,
                "days_to_full": 14.3,
                "days_to_full_low": 11.2,
                "days_to_full_high": 18.6,
                "status": "warning",
            },
            {
                "host_id": "sparse-01.acme.local",
                "current_pct": 48.0,
                "days_to_full": None,
                "days_to_full_low": None,
                "days_to_full_high": None,
                "status": "insufficient_data",
            },
            {
                "host_id": "=CMD('disk')",
                "points": [(0.0, 40.0), (0.1, 41.0)],  # < 6 pts -> compute_capacity_forecast
            },
        ],
    )

    rep_pdf = harness.client.post(
        "/api/v1/reports",
        headers=harness.auth("op_a1"),
        json={"name": "Capacity Forecast PDF", "report_type": "capacity", "format": "pdf"},
    )
    assert rep_pdf.status_code == 201
    run_pdf = harness.client.post(
        f"/api/v1/reports/{rep_pdf.json()['report']['id']}/run",
        headers=harness.auth("op_a1"),
    )
    assert run_pdf.status_code == 201
    run_summary = run_pdf.json()["run"]["summary"]
    assert run_summary["capacity_forecasts_count"] == 3
    assert run_summary["capacity_forecasts_insufficient"] == 2

    dl_pdf = harness.client.get(
        f"/api/v1/reports/runs/{run_pdf.json()['run']['id']}/download",
        headers=harness.auth("viewer_a"),
    )
    assert dl_pdf.status_code == 200
    assert b"Disk Capacity Forecast" in dl_pdf.content
    assert b"db-01.acme.local" in dl_pdf.content
    assert b"~14.3 days" in dl_pdf.content
    assert b"11.2-18.6 days" in dl_pdf.content
    assert b"Not enough data" in dl_pdf.content

    # CSV export includes forecast rows with formula-injection neutralization
    rep_csv = harness.client.post(
        "/api/v1/reports",
        headers=harness.auth("op_a1"),
        json={"name": "Capacity Forecast CSV", "report_type": "capacity", "format": "csv"},
    )
    run_csv = harness.client.post(
        f"/api/v1/reports/{rep_csv.json()['report']['id']}/run",
        headers=harness.auth("op_a1"),
    )
    dl_csv = harness.client.get(
        f"/api/v1/reports/runs/{run_csv.json()['run']['id']}/download",
        headers=harness.auth("viewer_a"),
    )
    csv_text = dl_csv.content.decode("utf-8")
    assert "'=CMD('disk')" in csv_text
    assert "Not enough data" in csv_text
    assert "11.2-18.6 days" in csv_text


def test_postgres_dashboards_snapshot_degrades_safely_without_db() -> None:
    import asyncio

    from app.routers.dashboards import PostgresDashboardsStore

    settings = Settings(
        pg_app_dsn="postgresql://unused:unused@127.0.0.1:1/unused?connect_timeout=2",
        ch_host="127.0.0.1",
        ch_port=1,
        ch_user="default",
        ch_password="",
        ch_db="default",
        cors_origins=["http://localhost:5173"],
    )
    store = PostgresDashboardsStore(settings)
    snap = asyncio.run(store.gather_telemetry_snapshot(TENANT_A))
    assert snap.slo_evaluations == []
    assert snap.capacity_forecasts == []

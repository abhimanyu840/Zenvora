"""Phase 35 (U14: Service Health, SLOs and Capacity) backend & math test suite.

Covers U14-01, U14-02, U14-04, U14-05, U14-06, pure-Python SLI/budget/OLS/correlation
math, insufficient-data honesty, RBAC, audit logging, multi-tenant isolation,
offline PDF-1.4/CSV export safety, and migration 00016 static RLS invariants.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from app.auth import AuthContext, get_token_verifier
from app.config import Settings
from app.main import create_app
from app.routers.service_health import (
    MAX_SLOS_PER_SERVICE,
    ChangeEventCreateRequest,
    ChangeEventItem,
    IncidentSummaryRow,
    ServiceCreateRequest,
    ServiceDefinitionItem,
    ServiceSloItem,
    ServiceUpdateRequest,
    SloCreateRequest,
    SloUpdateRequest,
    _slugify,
)
from app.service_health_math import (
    SliIndicator,
    compute_capacity_forecast,
    compute_error_budget,
    compute_sli,
    correlate_incidents_with_changes,
    format_correlation_annotation,
)

TENANT_A = uuid4()
TENANT_B = uuid4()
ADMIN_A = uuid4()
OP_A = uuid4()
VIEWER_A = uuid4()
AUDITOR_A = uuid4()
ADMIN_B = uuid4()


class StaticTokenVerifier:
    def __init__(self, mapping: dict[str, AuthContext]) -> None:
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


class InMemoryServiceHealthStore:
    """Deterministic multi-tenant in-memory store for U14 tests."""

    def __init__(self) -> None:
        self.services: dict[tuple[UUID, UUID], ServiceDefinitionItem] = {}
        self.slos: dict[tuple[UUID, UUID], ServiceSloItem] = {}
        self.changes: dict[tuple[UUID, UUID], ChangeEventItem] = {}
        self.incidents: dict[UUID, list[IncidentSummaryRow]] = {TENANT_A: [], TENANT_B: []}
        self.slo_buckets: dict[tuple[UUID, str], tuple[list[float], int | None]] = {}
        self.capacity_series: dict[
            tuple[UUID, str], dict[str, list[tuple[datetime, float]]]
        ] = {}
        self.workspace_names: dict[UUID, str] = {
            TENANT_A: "Acme Production",
            TENANT_B: "Beta Isolation",
        }

    async def list_services(
        self, tenant_id: UUID, *, limit: int = 200
    ) -> list[ServiceDefinitionItem]:
        rows = [s for (tid, _), s in self.services.items() if tid == tenant_id]
        return rows[:limit]

    async def get_service(
        self, tenant_id: UUID, service_id: UUID
    ) -> ServiceDefinitionItem | None:
        return self.services.get((tenant_id, service_id))

    async def create_service(
        self, tenant_id: UUID, actor_id: UUID | None, payload: ServiceCreateRequest
    ) -> ServiceDefinitionItem:
        slug = payload.slug or _slugify(payload.name)
        for (tid, _), existing in self.services.items():
            if tid == tenant_id and existing.slug == slug:
                from fastapi import HTTPException

                raise HTTPException(status_code=409, detail="Duplicate slug")
        sid = uuid4()
        now = datetime.now(UTC).isoformat()
        item = ServiceDefinitionItem(
            id=str(sid),
            tenant_id=str(tenant_id),
            name=payload.name.strip(),
            slug=slug,
            description=payload.description.strip(),
            owner=payload.owner.strip(),
            tier=payload.tier,
            entity_ids=list(payload.entity_ids),
            host_ids=list(payload.host_ids),
            created_by=str(actor_id) if actor_id else None,
            created_at=now,
            updated_at=now,
        )
        self.services[(tenant_id, sid)] = item
        return item

    async def update_service(
        self, tenant_id: UUID, service_id: UUID, payload: ServiceUpdateRequest
    ) -> ServiceDefinitionItem | None:
        existing = self.services.get((tenant_id, service_id))
        if existing is None:
            return None
        data = existing.model_dump()
        if payload.name is not None:
            data["name"] = payload.name.strip()
        if payload.description is not None:
            data["description"] = payload.description.strip()
        if payload.owner is not None:
            data["owner"] = payload.owner.strip()
        if payload.tier is not None:
            data["tier"] = payload.tier
        if payload.entity_ids is not None:
            data["entity_ids"] = list(payload.entity_ids)
        if payload.host_ids is not None:
            data["host_ids"] = list(payload.host_ids)
        data["updated_at"] = datetime.now(UTC).isoformat()
        updated = ServiceDefinitionItem(**data)
        self.services[(tenant_id, service_id)] = updated
        return updated

    async def delete_service(self, tenant_id: UUID, service_id: UUID) -> bool:
        removed = self.services.pop((tenant_id, service_id), None)
        if removed is None:
            return False
        to_remove = [
            k
            for k, v in self.slos.items()
            if k[0] == tenant_id and v.service_id == str(service_id)
        ]
        for key in to_remove:
            self.slos.pop(key, None)
        return True

    async def list_slos(
        self,
        tenant_id: UUID,
        *,
        service_id: UUID | None = None,
        limit: int = 500,
    ) -> list[ServiceSloItem]:
        rows = [
            s
            for (tid, _), s in self.slos.items()
            if tid == tenant_id and (service_id is None or s.service_id == str(service_id))
        ]
        return rows[:limit]

    async def get_slo(self, tenant_id: UUID, slo_id: UUID) -> ServiceSloItem | None:
        return self.slos.get((tenant_id, slo_id))

    async def count_service_slos(self, tenant_id: UUID, service_id: UUID) -> int:
        return sum(
            1
            for (tid, _), s in self.slos.items()
            if tid == tenant_id and s.service_id == str(service_id)
        )

    async def create_slo(
        self, tenant_id: UUID, actor_id: UUID | None, payload: SloCreateRequest
    ) -> ServiceSloItem:
        svc = self.services.get((tenant_id, payload.service_id))
        slo_id = uuid4()
        now = datetime.now(UTC).isoformat()
        item = ServiceSloItem(
            id=str(slo_id),
            tenant_id=str(tenant_id),
            service_id=str(payload.service_id),
            service_name=svc.name if svc else "",
            name=payload.name.strip(),
            indicator=payload.indicator,
            target_pct=float(payload.target_pct),
            window_days=payload.window_days,
            metric_name=payload.metric_name.strip(),
            threshold_value=payload.threshold_value,
            comparator=payload.comparator,
            enabled=payload.enabled,
            created_by=str(actor_id) if actor_id else None,
            created_at=now,
            updated_at=now,
        )
        self.slos[(tenant_id, slo_id)] = item
        return item

    async def update_slo(
        self, tenant_id: UUID, slo_id: UUID, payload: SloUpdateRequest
    ) -> ServiceSloItem | None:
        existing = self.slos.get((tenant_id, slo_id))
        if existing is None:
            return None
        data = existing.model_dump()
        if payload.name is not None:
            data["name"] = payload.name.strip()
        if payload.indicator is not None:
            data["indicator"] = payload.indicator
        if payload.target_pct is not None:
            data["target_pct"] = float(payload.target_pct)
        if payload.window_days is not None:
            data["window_days"] = payload.window_days
        if payload.metric_name is not None:
            data["metric_name"] = payload.metric_name.strip()
        if "threshold_value" in payload.model_fields_set:
            data["threshold_value"] = payload.threshold_value
        if payload.comparator is not None:
            data["comparator"] = payload.comparator
        if payload.enabled is not None:
            data["enabled"] = payload.enabled
        data["updated_at"] = datetime.now(UTC).isoformat()
        updated = ServiceSloItem(**data)
        self.slos[(tenant_id, slo_id)] = updated
        return updated

    async def delete_slo(self, tenant_id: UUID, slo_id: UUID) -> bool:
        return self.slos.pop((tenant_id, slo_id), None) is not None

    async def list_changes(
        self,
        tenant_id: UUID,
        *,
        service_id: UUID | None = None,
        host_id: str | None = None,
        limit: int = 200,
    ) -> list[ChangeEventItem]:
        rows = [
            c
            for (tid, _), c in self.changes.items()
            if tid == tenant_id
            and (service_id is None or c.service_id == str(service_id))
            and (not host_id or c.host_id == host_id)
        ]
        rows.sort(key=lambda c: c.occurred_at, reverse=True)
        return rows[:limit]

    async def get_change(self, tenant_id: UUID, change_id: UUID) -> ChangeEventItem | None:
        return self.changes.get((tenant_id, change_id))

    async def create_change(
        self, tenant_id: UUID, actor_id: UUID | None, payload: ChangeEventCreateRequest
    ) -> ChangeEventItem:
        cid = uuid4()
        svc_name = ""
        if payload.service_id is not None:
            svc = self.services.get((tenant_id, payload.service_id))
            svc_name = svc.name if svc else ""
        occ = payload.occurred_at or datetime.now(UTC)
        if occ.tzinfo is None:
            occ = occ.replace(tzinfo=UTC)
        now = datetime.now(UTC).isoformat()
        item = ChangeEventItem(
            id=str(cid),
            tenant_id=str(tenant_id),
            service_id=str(payload.service_id) if payload.service_id else None,
            service_name=svc_name,
            host_id=payload.host_id.strip(),
            event_type=payload.event_type,
            title=payload.title.strip(),
            version=payload.version.strip(),
            source=payload.source.strip() or "manual",
            actor=payload.actor.strip(),
            environment=payload.environment.strip(),
            occurred_at=occ.isoformat(),
            metadata=dict(payload.metadata),
            created_by=str(actor_id) if actor_id else None,
            created_at=now,
        )
        self.changes[(tenant_id, cid)] = item
        return item

    async def delete_change(self, tenant_id: UUID, change_id: UUID) -> bool:
        return self.changes.pop((tenant_id, change_id), None) is not None

    async def list_incidents(
        self, tenant_id: UUID, *, limit: int = 200
    ) -> list[IncidentSummaryRow]:
        return list(self.incidents.get(tenant_id, []))[:limit]

    async def query_slo_buckets(
        self,
        tenant_id: UUID,
        *,
        metric_name: str,
        host_ids: list[str],
        window_days: int,
        indicator: SliIndicator,
    ) -> tuple[list[float], int | None]:
        key = (tenant_id, f"{indicator}:{metric_name}")
        if key in self.slo_buckets:
            return self.slo_buckets[key]
        return self.slo_buckets.get((tenant_id, indicator), ([], None))

    async def query_capacity_series(
        self,
        tenant_id: UUID,
        *,
        metric_name: str,
        window_days: int,
        limit: int = 100,
    ) -> dict[str, list[tuple[datetime, float]]]:
        raw = self.capacity_series.get((tenant_id, metric_name), {})
        items = list(raw.items())[:limit]
        return dict(items)

    async def get_workspace_name(self, tenant_id: UUID) -> str:
        return self.workspace_names.get(tenant_id, "Zenvora")


@dataclass
class _Harness:
    client: TestClient
    store: InMemoryServiceHealthStore
    audit: RecordingAuditLogger
    tokens: dict[str, str]

    def auth(self, user: str) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.tokens[user]}"}


@pytest.fixture()
def harness() -> _Harness:
    store = InMemoryServiceHealthStore()
    audit = RecordingAuditLogger()
    tokens = {
        "admin_a": "tok-admin-a",
        "op_a": "tok-op-a",
        "viewer_a": "tok-viewer-a",
        "auditor_a": "tok-auditor-a",
        "admin_b": "tok-admin-b",
    }
    verifier = StaticTokenVerifier(
        {
            tokens["admin_a"]: AuthContext(tenant_id=TENANT_A, actor_id=ADMIN_A, role="admin"),
            tokens["op_a"]: AuthContext(tenant_id=TENANT_A, actor_id=OP_A, role="operator"),
            tokens["viewer_a"]: AuthContext(
                tenant_id=TENANT_A, actor_id=VIEWER_A, role="viewer"
            ),
            tokens["auditor_a"]: AuthContext(
                tenant_id=TENANT_A, actor_id=AUDITOR_A, role="auditor"
            ),
            tokens["admin_b"]: AuthContext(tenant_id=TENANT_B, actor_id=ADMIN_B, role="admin"),
        }
    )
    app = create_app(
        Settings(
            pg_app_dsn="postgresql://unused",
            ch_host="127.0.0.1",
            ch_port=8123,
            ch_user="default",
            ch_password="",
            ch_db="zenvora",
            cors_origins=["http://localhost:5173"],
        )
    )
    app.state.service_health_store = store
    app.state.service_health_audit_logger = audit
    app.dependency_overrides[get_token_verifier] = lambda: verifier
    client = TestClient(app)
    return _Harness(client=client, store=store, audit=audit, tokens=tokens)


# ---------------------------------------------------------------------------
# Pure-Python Math Tests
# ---------------------------------------------------------------------------


def test_compute_sli_all_indicators_and_no_data() -> None:
    empty = compute_sli("availability", [])
    assert empty.observed_pct is None
    assert empty.total_buckets == 0
    assert empty.status == "no_data"

    avail = compute_sli("availability", [1.0, 1.0, 1.0, 1.0], expected_buckets=5)
    assert avail.status == "ok"
    assert avail.good_buckets == 4
    assert avail.total_buckets == 5
    assert avail.observed_pct == 80.0

    lat = compute_sli(
        "latency", [120.0, 240.0, 510.0, 180.0], threshold_value=250.0, comparator="<="
    )
    assert lat.status == "ok"
    assert lat.good_buckets == 3
    assert lat.observed_pct == 75.0

    lat_no_thresh = compute_sli("latency", [120.0, 240.0], threshold_value=None)
    assert lat_no_thresh.status == "no_data"
    assert lat_no_thresh.observed_pct is None

    err_ratio = compute_sli("errors", [0.0, 0.01, 0.02, 0.01])
    assert err_ratio.status == "ok"
    assert err_ratio.observed_pct == 99.0

    err_pct = compute_sli("errors", [0.0, 2.0, 4.0, 0.0])
    assert err_pct.status == "ok"
    assert err_pct.observed_pct == 98.5


def test_compute_error_budget_math_and_clamping() -> None:
    b_none = compute_error_budget(99.9, None)
    assert b_none.status == "no_data"
    assert b_none.burn_rate is None
    assert b_none.error_budget_remaining_pct is None

    b1 = compute_error_budget(99.9, 99.85)
    assert b1.burn_rate == 1.5
    assert b1.error_budget_remaining_pct == 0.0
    assert b1.budget_consumed_pct == 100.0
    assert b1.status == "breached"

    b2 = compute_error_budget(99.9, 99.95)
    assert b2.burn_rate == 0.5
    assert b2.error_budget_remaining_pct == 50.0
    assert b2.budget_consumed_pct == 50.0
    assert b2.status == "warning"

    b3 = compute_error_budget(99.9, 99.99)
    assert b3.burn_rate == 0.1
    assert b3.error_budget_remaining_pct == 90.0
    assert b3.status == "healthy"


def test_compute_capacity_forecast_accuracy_honesty_and_student_t() -> None:
    # Insufficient points (< 6)
    f_few = compute_capacity_forecast([(0, 50), (1, 52)])
    assert f_few.status == "insufficient_data"
    assert f_few.days_to_full is None
    assert f_few.days_to_full_low is None
    assert f_few.days_to_full_high is None

    # Insufficient time span (< 6 hours)
    base = datetime(2026, 12, 1, 0, 0, tzinfo=UTC)
    f_short = compute_capacity_forecast(
        [(base + timedelta(minutes=i * 30), 50.0 + i) for i in range(6)]
    )
    assert f_short.status == "insufficient_data"
    assert f_short.days_to_full is None

    # Flat / decreasing usage -> stable
    f_flat = compute_capacity_forecast([(float(d), 45.0 - d * 0.2) for d in range(10)])
    assert f_flat.status == "stable"
    assert f_flat.days_to_full is None

    # Already >= 100% -> critical, 0 days
    f_full = compute_capacity_forecast([(float(d), 95.0 + d) for d in range(7)])
    assert f_full.status == "critical"
    assert f_full.days_to_full == 0.0

    # Exact linear trend: y = 60 + 2 * t -> at t=9, y=78 -> 11 days to 100%
    f_exact = compute_capacity_forecast(
        [(float(d), 60.0 + 2.0 * d) for d in range(10)], horizon_days=20
    )
    assert f_exact.status == "critical"
    assert f_exact.slope_per_day == 2.0
    assert f_exact.r_squared == 1.0
    assert f_exact.days_to_full == 11.0
    assert f_exact.days_to_full_low == 11.0
    assert f_exact.days_to_full_high == 11.0
    assert len(f_exact.projection) == 21

    # Small sample Student-t interval widening vs larger sample with same slope & noise
    small_pts = [(float(d), 55.0 + 2.0 * d + (1.2 if d % 2 == 0 else -1.2)) for d in range(6)]
    large_pts = [
        (float(d) * 0.25, 55.0 + 2.0 * (d * 0.25) + (1.2 if d % 2 == 0 else -1.2))
        for d in range(26)
    ]
    f_small = compute_capacity_forecast(small_pts)
    f_large = compute_capacity_forecast(large_pts)
    assert f_small.days_to_full_low is not None and f_small.days_to_full_high is not None
    assert f_large.days_to_full_low is not None and f_large.days_to_full_high is not None
    small_width = f_small.days_to_full_high - f_small.days_to_full_low
    large_width = f_large.days_to_full_high - f_large.days_to_full_low
    assert small_width > large_width


def test_change_correlation_precedence_and_annotations() -> None:
    assert format_correlation_annotation(4, "deploy", "Y") == "started 4 min after deploy Y"
    assert format_correlation_annotation(-2, "deploy", "Y") == "started 2 min before deploy Y"

    t0 = datetime(2026, 12, 12, 12, 0, tzinfo=UTC)
    incidents = [
        {
            "id": "inc-1",
            "created_at": t0,
            "service_ids": ["svc-1"],
            "host_id": "web-01",
        }
    ]
    changes = [
        {
            "id": "chg-tenant",
            "occurred_at": t0 - timedelta(minutes=2),
            "event_type": "config",
            "title": "Global feature flag",
            "service_id": None,
            "host_id": "",
        },
        {
            "id": "chg-host",
            "occurred_at": t0 - timedelta(minutes=5),
            "event_type": "deploy",
            "title": "OS patch",
            "host_id": "web-01",
        },
        {
            "id": "chg-svc",
            "occurred_at": t0 - timedelta(minutes=10),
            "event_type": "deploy",
            "title": "checkout-api",
            "version": "v2.4.1",
            "service_id": "svc-1",
        },
        {
            "id": "chg-too-old",
            "occurred_at": t0 - timedelta(minutes=180),
            "event_type": "deploy",
            "title": "stale",
            "service_id": "svc-1",
        },
        {
            "id": "chg-other-host",
            "occurred_at": t0 - timedelta(minutes=1),
            "event_type": "deploy",
            "title": "unrelated",
            "host_id": "db-99",
        },
    ]

    corr = correlate_incidents_with_changes(incidents, changes)
    matches = corr["inc-1"]
    assert [m.change_id for m in matches] == ["chg-svc", "chg-host", "chg-tenant"]
    assert [m.match_scope for m in matches] == ["service", "host", "tenant"]
    assert matches[0].annotation == "started 10 min after deploy checkout-api v2.4.1"


# ---------------------------------------------------------------------------
# FastAPI Routes, RBAC, Audit, Multi-Tenant Isolation, & Export Tests
# ---------------------------------------------------------------------------


def test_openapi_routes_registered(harness: _Harness) -> None:
    paths = set(harness.client.app.openapi()["paths"].keys())
    expected = {
        "/api/v1/services",
        "/api/v1/services/{service_id}",
        "/api/v1/services/executive-summary",
        "/api/v1/services/executive-summary/export",
        "/api/v1/slos",
        "/api/v1/slos/{slo_id}",
        "/api/v1/slos/{slo_id}/evaluation",
        "/api/v1/capacity/forecasts",
        "/api/v1/changes",
        "/api/v1/changes/{change_id}",
        "/api/v1/changes/correlations",
    }
    assert expected.issubset(paths)


def test_rbac_audit_and_tenant_isolation_e2e(harness: _Harness) -> None:
    # Viewer cannot mutate services, SLOs, or changes
    for path, body in (
        ("/api/v1/services", {"name": "Checkout API"}),
        (
            "/api/v1/slos",
            {
                "service_id": str(uuid4()),
                "name": "Avail",
                "indicator": "availability",
                "target_pct": 99.9,
            },
        ),
        ("/api/v1/changes", {"title": "Deploy v1"}),
    ):
        v_resp = harness.client.post(path, headers=harness.auth("viewer_a"), json=body)
        assert v_resp.status_code == 403
        a_resp = harness.client.post(path, headers=harness.auth("auditor_a"), json=body)
        assert a_resp.status_code == 403

    # Operator creates a service with formula-injection-like name to verify export safety too
    svc_resp = harness.client.post(
        "/api/v1/services",
        headers=harness.auth("op_a"),
        json={
            "name": "=SUM(1,2) Checkout API",
            "slug": "checkout-api",
            "owner": "team-payments",
            "tier": "critical",
            "host_ids": ["web-01", "web-02"],
        },
    )
    assert svc_resp.status_code == 201
    svc_id = svc_resp.json()["service"]["id"]

    # Duplicate slug rejected -> 409
    dup_resp = harness.client.post(
        "/api/v1/services",
        headers=harness.auth("op_a"),
        json={"name": "Another", "slug": "checkout-api"},
    )
    assert dup_resp.status_code == 409

    # Create SLO and seed real bucket telemetry
    slo_resp = harness.client.post(
        "/api/v1/slos",
        headers=harness.auth("op_a"),
        json={
            "service_id": svc_id,
            "name": "API Availability",
            "indicator": "availability",
            "target_pct": 99.0,
            "window_days": 7,
        },
    )
    assert slo_resp.status_code == 201
    slo_id = slo_resp.json()["slo"]["id"]
    harness.store.slo_buckets[(TENANT_A, "availability")] = ([1.0] * 98 + [0.0] * 2, 100)

    eval_resp = harness.client.get(
        f"/api/v1/slos/{slo_id}/evaluation", headers=harness.auth("viewer_a")
    )
    assert eval_resp.status_code == 200
    ev = eval_resp.json()["evaluation"]
    assert ev["observed_pct"] == 98.0
    assert ev["status"] == "breached"
    assert ev["burn_rate"] == 2.0

    # Seed incident + change event for correlation & executive summary
    t0 = datetime(2026, 12, 12, 12, 0, tzinfo=UTC)
    harness.store.incidents[TENANT_A].append(
        IncidentSummaryRow(
            id=str(uuid4()),
            title="High 5xx rate",
            status="open",
            severity="critical",
            host_id="web-01",
            host_ids=["web-01"],
            created_at=t0.isoformat(),
        )
    )
    chg_resp = harness.client.post(
        "/api/v1/changes",
        headers=harness.auth("op_a"),
        json={
            "service_id": svc_id,
            "event_type": "deploy",
            "title": "Y",
            "occurred_at": (t0 - timedelta(minutes=4)).isoformat(),
        },
    )
    assert chg_resp.status_code == 201
    chg_id = chg_resp.json()["change"]["id"]

    corr_resp = harness.client.get(
        "/api/v1/changes/correlations", headers=harness.auth("viewer_a")
    )
    assert corr_resp.status_code == 200
    corr_items = corr_resp.json()["items"]
    assert len(corr_items) == 1
    assert "started 4 min after deploy Y" in corr_items[0]["annotations"]

    # Seed disk capacity series: one linear, one sparse
    base = datetime.now(UTC) - timedelta(days=9)
    harness.store.capacity_series[(TENANT_A, "system.filesystem.utilization")] = {
        "web-01": [(base + timedelta(days=d), 60.0 + 2.0 * d) for d in range(10)],
        "db-01": [(base, 40.0), (base + timedelta(hours=1), 41.0)],
    }
    cap_resp = harness.client.get(
        "/api/v1/capacity/forecasts?metric=disk&window_days=14&horizon_days=30",
        headers=harness.auth("viewer_a"),
    )
    assert cap_resp.status_code == 200
    fcs = {f["host_id"]: f for f in cap_resp.json()["forecasts"]}
    assert fcs["web-01"]["days_to_full"] == 11.0
    assert "full in ~11 days" in fcs["web-01"]["summary_text"]
    assert fcs["db-01"]["status"] == "insufficient_data"
    assert fcs["db-01"]["days_to_full"] is None
    assert "Not enough data" in fcs["db-01"]["summary_text"]

    # Bounded horizon check (> 90 rejected with 422)
    assert (
        harness.client.get(
            "/api/v1/capacity/forecasts?horizon_days=91",
            headers=harness.auth("viewer_a"),
        ).status_code
        == 422
    )

    # Executive summary & PDF / CSV export
    exec_resp = harness.client.get(
        "/api/v1/services/executive-summary", headers=harness.auth("viewer_a")
    )
    assert exec_resp.status_code == 200
    exec_data = exec_resp.json()
    assert exec_data["availability_avg_pct"] == 98.0
    assert exec_data["problems_by_severity"]["critical"] == 1
    assert len(exec_data["top_risks"]) >= 1

    pdf_resp = harness.client.get(
        "/api/v1/services/executive-summary/export?format=pdf",
        headers=harness.auth("viewer_a"),
    )
    assert pdf_resp.status_code == 200
    assert pdf_resp.headers["content-type"].startswith("application/pdf")
    assert pdf_resp.content.startswith(b"%PDF-1.4")

    csv_resp = harness.client.get(
        "/api/v1/services/executive-summary/export?format=csv",
        headers=harness.auth("viewer_a"),
    )
    assert csv_resp.status_code == 200
    csv_text = csv_resp.content.decode("utf-8")
    assert "'=SUM(1,2) Checkout API" in csv_text

    # Cross-tenant isolation: Tenant B cannot see or mutate Tenant A resources
    assert (
        harness.client.get("/api/v1/services", headers=harness.auth("admin_b")).json()["services"]
        == []
    )
    assert (
        harness.client.get("/api/v1/slos", headers=harness.auth("admin_b")).json()["slos"] == []
    )
    assert (
        harness.client.get("/api/v1/changes", headers=harness.auth("admin_b")).json()["changes"]
        == []
    )
    assert harness.client.put(
        f"/api/v1/services/{svc_id}", headers=harness.auth("admin_b"), json={"name": "Hijack"}
    ).status_code == 404
    assert harness.client.delete(
        f"/api/v1/slos/{slo_id}", headers=harness.auth("admin_b")
    ).status_code == 404
    assert harness.client.delete(
        f"/api/v1/changes/{chg_id}", headers=harness.auth("admin_b")
    ).status_code == 404

    # Tenant B executive summary with zero data returns honest None
    exec_b = harness.client.get(
        "/api/v1/services/executive-summary", headers=harness.auth("admin_b")
    ).json()
    assert exec_b["availability_avg_pct"] is None
    assert exec_b["target_avg_pct"] is None

    # Update & delete mutations + verify audit log completeness
    assert (
        harness.client.put(
            f"/api/v1/services/{svc_id}",
            headers=harness.auth("op_a"),
            json={"owner": "sre-core"},
        ).status_code
        == 200
    )
    assert (
        harness.client.put(
            f"/api/v1/slos/{slo_id}",
            headers=harness.auth("op_a"),
            json={"target_pct": 99.5},
        ).status_code
        == 200
    )
    assert (
        harness.client.delete(
            f"/api/v1/changes/{chg_id}", headers=harness.auth("op_a")
        ).status_code
        == 200
    )
    assert (
        harness.client.delete(
            f"/api/v1/slos/{slo_id}", headers=harness.auth("op_a")
        ).status_code
        == 200
    )
    assert (
        harness.client.delete(
            f"/api/v1/services/{svc_id}", headers=harness.auth("op_a")
        ).status_code
        == 200
    )

    actions = [ev["action"] for ev in harness.audit.events]
    for expected_action in (
        "service.create",
        "service.update",
        "service.delete",
        "slo.create",
        "slo.update",
        "slo.delete",
        "change.create",
        "change.delete",
    ):
        assert expected_action in actions


def test_max_slos_per_service_cap(harness: _Harness) -> None:
    svc_id = harness.client.post(
        "/api/v1/services",
        headers=harness.auth("op_a"),
        json={"name": "Capped Service"},
    ).json()["service"]["id"]

    for idx in range(MAX_SLOS_PER_SERVICE):
        r = harness.client.post(
            "/api/v1/slos",
            headers=harness.auth("op_a"),
            json={
                "service_id": svc_id,
                "name": f"SLO {idx}",
                "indicator": "availability",
                "target_pct": 99.9,
                "window_days": 7,
            },
        )
        assert r.status_code == 201

    over = harness.client.post(
        "/api/v1/slos",
        headers=harness.auth("op_a"),
        json={
            "service_id": svc_id,
            "name": "One Too Many",
            "indicator": "availability",
            "target_pct": 99.9,
            "window_days": 7,
        },
    )
    assert over.status_code == 400


def test_migration_00016_rls_invariants() -> None:
    repo_root = Path(__file__).resolve().parents[2]
    sql_path = (
        repo_root / "storage" / "postgres" / "migrations" / "00016_u14_service_health_slos.sql"
    )
    sql = sql_path.read_text(encoding="utf-8")

    for table in ("service_definitions", "service_slos", "change_events"):
        assert f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY;" in sql
        assert f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY;" in sql
        assert f"CREATE POLICY tenant_isolation ON {table}" in sql
        assert (
            table
            in sql.split("GRANT SELECT, INSERT, UPDATE, DELETE ON")[1].split(
                "TO zenvora_app"
            )[0]
        )

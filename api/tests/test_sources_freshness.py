"""Unit tests for Phase 49 local-first `/api/v1/sources/freshness` endpoint."""

from __future__ import annotations

import ast
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from app.auth import AuthContext, get_current_tenant  # noqa: E402
from app.main import app  # noqa: E402
from app.routers.sources_freshness import (  # noqa: E402
    compute_freshness_state,
    compute_thresholds,
    get_sources_freshness_store,
)


class _StubFreshnessStore:
    def __init__(self, rows: list[dict[str, Any]]) -> None:
        self.rows = rows
        self.calls: list[tuple[UUID, str | None, str | None]] = []

    async def list_freshness_rows(
        self,
        tenant_id: UUID,
        *,
        source_type: str | None = None,
        signal_type: str | None = None,
    ) -> list[dict[str, Any]]:
        self.calls.append((tenant_id, source_type, signal_type))
        return self.rows


def test_compute_thresholds_floors_and_defaults() -> None:
    assert compute_thresholds(None) == (90, 180)
    assert compute_thresholds(10) == (30, 120)
    assert compute_thresholds(20) == (30, 120)
    assert compute_thresholds(60) == (90, 180)
    assert compute_thresholds(300) == (450, 900)
    assert compute_thresholds(61) == (92, 183)


def test_compute_freshness_state_all_six_states() -> None:
    now = datetime(2026, 12, 16, 12, 0, 0, tzinfo=UTC)

    # 1. fresh (within delayed threshold of 90s for 60s cadence)
    state, age, delayed_after, stale_after = compute_freshness_state(
        enabled=True,
        paused=False,
        health_status="healthy",
        cadence_seconds=60,
        last_observed_time=now - timedelta(seconds=45),
        evaluated_at=now,
    )
    assert state == "fresh"
    assert age == 45.0
    assert (delayed_after, stale_after) == (90, 180)

    # 2. delayed (> 90s and <= 180s)
    state, age, _, _ = compute_freshness_state(
        enabled=True,
        paused=False,
        health_status="healthy",
        cadence_seconds=60,
        last_observed_time=now - timedelta(seconds=120),
        evaluated_at=now,
    )
    assert state == "delayed"
    assert age == 120.0

    # 3. stale (> 180s) even when transport health_status is healthy
    state, age, _, _ = compute_freshness_state(
        enabled=True,
        paused=False,
        health_status="healthy",
        cadence_seconds=60,
        last_observed_time=now - timedelta(seconds=600),
        evaluated_at=now,
    )
    assert state == "stale"
    assert age == 600.0

    # 4. paused (preserves last_observed_time age, takes precedence over unavailable)
    state, age, _, _ = compute_freshness_state(
        enabled=False,
        paused=True,
        health_status="unreachable",
        cadence_seconds=60,
        last_observed_time=now - timedelta(seconds=500),
        evaluated_at=now,
    )
    assert state == "paused"
    assert age == 500.0

    # 5. never_seen (enabled, not paused, healthy/unknown, no observations)
    state, age, _, _ = compute_freshness_state(
        enabled=True,
        paused=False,
        health_status="unknown",
        cadence_seconds=60,
        last_observed_time=None,
        evaluated_at=now,
    )
    assert state == "never_seen"
    assert age is None

    # 6. unavailable: disabled, credential_error, and unreachable
    for enabled, health_status in (
        (False, "healthy"),
        (True, "credential_error"),
        (True, "unreachable"),
    ):
        state, age, _, _ = compute_freshness_state(
            enabled=enabled,
            paused=False,
            health_status=health_status,
            cadence_seconds=60,
            last_observed_time=now - timedelta(seconds=10),
            evaluated_at=now,
        )
        assert state == "unavailable"
        assert age == 10.0


def test_sources_freshness_endpoint_requires_auth() -> None:
    client = TestClient(app)
    resp = client.get("/api/v1/sources/freshness")
    assert resp.status_code in (401, 403)


def test_sources_freshness_endpoint_local_response_shape() -> None:
    tenant_id = uuid4()
    source_id = uuid4()
    now = datetime.now(UTC)

    stub_store = _StubFreshnessStore(
        [
            {
                "tenant_id": tenant_id,
                "source_instance_id": source_id,
                "source_type": "servicenow",
                "enabled": True,
                "paused": False,
                "si_pause_reason": None,
                "si_cadence_seconds": 60,
                "health_status": "healthy",
                "signal_type": "entities",
                "fs_cadence_seconds": 60,
                "last_observed_time": now - timedelta(seconds=900),
                "last_collected_time": now - timedelta(seconds=895),
                "last_ingested_time": now - timedelta(seconds=890),
                "fs_pause_reason": None,
                "last_successful_sync_at": now - timedelta(seconds=890),
            }
        ]
    )

    async def _override_auth() -> AuthContext:
        return AuthContext(
            tenant_id=tenant_id,
            actor_id=uuid4(),
            role="viewer",
        )

    app.dependency_overrides[get_current_tenant] = _override_auth
    app.dependency_overrides[get_sources_freshness_store] = lambda: stub_store
    try:
        client = TestClient(app)
        resp = client.get(
            "/api/v1/sources/freshness?source_type=servicenow&signal_type=entities"
        )
    finally:
        app.dependency_overrides.clear()

    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 1
    assert stub_store.calls == [(tenant_id, "servicenow", "entities")]
    item = body["items"][0]
    assert item["schema_version"] == "1.0.0"
    assert item["tenant_id"] == str(tenant_id)
    assert item["source_instance_id"] == str(source_id)
    assert item["signal_type"] == "entities"
    assert item["source_health_status"] == "healthy"
    assert item["freshness_state"] == "stale"
    assert item["delayed_after_seconds"] == 90
    assert item["stale_after_seconds"] == 180
    assert item["age_seconds"] is not None and item["age_seconds"] >= 899


def test_sources_freshness_router_has_no_outbound_http_imports() -> None:
    router_path = API_ROOT / "app" / "routers" / "sources_freshness.py"
    tree = ast.parse(router_path.read_text(encoding="utf-8"))
    forbidden = {"httpx", "requests", "urllib", "aiohttp", "http"}
    imported: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                imported.add(alias.name.split(".")[0])
        elif isinstance(node, ast.ImportFrom) and node.module:
            imported.add(node.module.split(".")[0])
    assert imported.isdisjoint(forbidden), (
        f"Forbidden outbound HTTP imports found: {imported & forbidden}"
    )

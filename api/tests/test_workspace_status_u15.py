"""Phase 36 (U15-07): Workspace status endpoint auth, sanitization, and failure fallbacks."""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from app.auth import AuthContext, get_token_verifier, hash_bearer_token
from app.config import (
    Settings,
    _parse_deployment_profile,
    get_settings,
    profile_capabilities,
)
from app.main import create_app
from app.routers import admin as admin_router
from app.routers import overview as overview_router
from app.services.health_probe import (
    clear_health_cache,
    probe_system_health,
    sanitize_workspace_status,
)

TENANT_A = uuid4()


class StubTokenVerifier:
    def __init__(self, tokens: dict[str, AuthContext]) -> None:
        self._tokens = {hash_bearer_token(k): v for k, v in tokens.items()}

    async def verify_token(self, token_hash: str) -> AuthContext | None:
        return self._tokens.get(token_hash)


class StubAdminStore:
    def __init__(self, enabled: int = 2, total: int = 3) -> None:
        self._enabled = enabled
        self._total = total

    async def get_ingest_stats(self, tenant_id: UUID) -> dict[str, int]:
        return {
            "data_sources_total": self._total,
            "data_sources_enabled": self._enabled,
        }


def _make_client() -> tuple[TestClient, dict[str, str], Settings]:
    settings = replace(
        get_settings(),
        pg_app_dsn="postgresql://hb_secret_user:hb_secret_pass@internal-pg.corp:5432/hb",
        ch_host="internal-clickhouse.corp",
        ch_port=8123,
        ai_base_url="http://internal-vllm.corp:8000",
    )
    tokens = {
        "viewer": "tok-viewer",
        "operator": "tok-operator",
        "auditor": "tok-auditor",
        "admin": "tok-admin",
    }
    verifier = StubTokenVerifier(
        {
            tokens["viewer"]: AuthContext(
                tenant_id=TENANT_A, role="viewer", actor_id=uuid4(), auth_method="api_token"
            ),
            tokens["operator"]: AuthContext(
                tenant_id=TENANT_A, role="operator", actor_id=uuid4(), auth_method="api_token"
            ),
            tokens["auditor"]: AuthContext(
                tenant_id=TENANT_A, role="auditor", actor_id=uuid4(), auth_method="api_token"
            ),
            tokens["admin"]: AuthContext(
                tenant_id=TENANT_A, role="admin", actor_id=uuid4(), auth_method="api_token"
            ),
        }
    )
    app = create_app(settings)
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_token_verifier] = lambda: verifier
    app.dependency_overrides[admin_router.get_admin_store] = lambda: StubAdminStore()
    return TestClient(app), tokens, settings


def test_workspace_status_requires_auth() -> None:
    client, _, _ = _make_client()
    resp = client.get("/api/v1/workspace-status")
    assert resp.status_code == 401


@pytest.mark.parametrize("role", ["viewer", "operator", "auditor", "admin"])
def test_workspace_status_allows_all_authenticated_roles(
    monkeypatch: pytest.MonkeyPatch, role: str
) -> None:
    async def _fake_probe(tenant_id: UUID, settings: Settings, store: Any) -> dict[str, Any]:
        return {
            "status": "healthy",
            "checked_at": "2026-12-13T00:00:00Z",
            "components": {
                "postgres": {"status": "healthy"},
                "clickhouse": {"status": "healthy"},
                "valkey": {"status": "healthy"},
            },
            "ingest": {"data_sources_total": 3, "data_sources_enabled": 2},
        }

    monkeypatch.setattr(overview_router, "probe_system_health", _fake_probe)
    client, tokens, _ = _make_client()

    resp = client.get(
        "/api/v1/workspace-status",
        headers={"Authorization": f"Bearer {tokens[role]}"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["overall_status"] == "healthy"
    assert body["checked_at"] == "2026-12-13T00:00:00Z"
    assert body["version"] == "0.1.0"
    ids = [c["id"] for c in body["components"]]
    assert ids == ["postgres", "clickhouse", "valkey", "ingestion", "queue_spool"]
    assert body["queue_spool"] == {
        "queue_lag_seconds": 0.0,
        "spool_bytes": 0,
        "dropped_records": 0,
    }


def test_workspace_status_sanitizes_failures_and_never_leaks_internals(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def _failing_probe(tenant_id: UUID, settings: Settings, store: Any) -> dict[str, Any]:
        return {
            "status": "degraded",
            "checked_at": "2026-12-13T00:00:00Z",
            "components": {
                "postgres": {"status": "healthy"},
                "clickhouse": {
                    "status": "unhealthy",
                    "error": f"ConnectionError to {settings.ch_host}:{settings.ch_port}",
                },
                "valkey": {
                    "status": "unhealthy",
                    "error": f"TimeoutError dsn={settings.pg_app_dsn} ai={settings.ai_base_url}",
                },
            },
            "ingest": {"data_sources_total": 1, "data_sources_enabled": 0},
        }

    monkeypatch.setattr(overview_router, "probe_system_health", _failing_probe)
    client, tokens, settings = _make_client()

    resp = client.get(
        "/api/v1/workspace-status",
        headers={"Authorization": f"Bearer {tokens['viewer']}"},
    )
    assert resp.status_code == 200
    raw_text = resp.text
    for secret in (
        settings.pg_app_dsn,
        settings.ch_host,
        str(settings.ch_port),
        settings.ai_base_url,
        "ConnectionError",
        "TimeoutError",
        "hb_secret_pass",
    ):
        assert secret not in raw_text

    body = resp.json()
    assert body["overall_status"] == "degraded"
    by_id = {c["id"]: c for c in body["components"]}
    assert by_id["postgres"]["status"] == "healthy"
    assert by_id["clickhouse"]["status"] == "unavailable"
    assert by_id["valkey"]["status"] == "unavailable"
    assert by_id["ingestion"]["status"] == "degraded"


def test_sanitize_workspace_status_all_unavailable() -> None:
    res = sanitize_workspace_status(
        {
            "status": "degraded",
            "checked_at": "2026-12-13T00:00:00Z",
            "components": {
                "postgres": {"status": "unhealthy", "error": "OperationalError"},
                "clickhouse": {"status": "unhealthy", "error": "TimeoutError"},
                "valkey": {"status": "unhealthy", "error": "ConnectionRefusedError"},
            },
            "ingest": {"data_sources_total": 0, "data_sources_enabled": 0},
        }
    )
    assert res["overall_status"] == "unavailable"
    assert all(c["status"] == "unavailable" for c in res["components"])


def test_admin_delegates_to_shared_health_probe() -> None:
    assert admin_router.probe_system_health is probe_system_health
    assert admin_router._probe_system_health is probe_system_health


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (None, "standard"),
        ("", "standard"),
        ("   ", "standard"),
        ("lite", "lite"),
        ("LITE", "lite"),
        ("  Standard  ", "standard"),
        ("DiStRiBuTeD", "distributed"),
    ],
)
def test_parse_deployment_profile_valid(raw: str | None, expected: str) -> None:
    assert _parse_deployment_profile(raw) == expected


@pytest.mark.parametrize("raw", ["prod", "ha", "cluster", "none", "lite-v2"])
def test_parse_deployment_profile_rejects_invalid(raw: str) -> None:
    with pytest.raises(ValueError, match="ZENVORA_DEPLOYMENT_PROFILE"):
        _parse_deployment_profile(raw)


def test_settings_from_env_validates_deployment_profile(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("ZENVORA_DEPLOYMENT_PROFILE", raising=False)
    assert Settings.from_env().deployment_profile == "standard"

    monkeypatch.setenv("ZENVORA_DEPLOYMENT_PROFILE", "LITE")
    assert Settings.from_env().deployment_profile == "lite"

    monkeypatch.setenv("ZENVORA_DEPLOYMENT_PROFILE", "distributed")
    assert Settings.from_env().deployment_profile == "distributed"

    monkeypatch.setenv("ZENVORA_DEPLOYMENT_PROFILE", "bogus")
    with pytest.raises(ValueError, match="ZENVORA_DEPLOYMENT_PROFILE"):
        Settings.from_env()


@pytest.mark.parametrize(
    ("profile", "expected_caps", "expected_limits"),
    [
        (
            "lite",
            {
                "kafka_streaming": False,
                "local_wal_spool": True,
                "flows_ingest": False,
                "multi_node_ha": False,
                "ai_enabled": True,
            },
            {
                "max_hosts": 100,
                "max_metrics_per_sec": 10_000,
                "max_active_series": 50_000,
            },
        ),
        (
            "standard",
            {
                "kafka_streaming": True,
                "local_wal_spool": False,
                "flows_ingest": True,
                "multi_node_ha": False,
                "ai_enabled": True,
            },
            {
                "max_hosts": 2_500,
                "max_metrics_per_sec": 100_000,
                "max_active_series": 500_000,
            },
        ),
        (
            "distributed",
            {
                "kafka_streaming": True,
                "local_wal_spool": False,
                "flows_ingest": True,
                "multi_node_ha": True,
                "ai_enabled": True,
            },
            {
                "max_hosts": 10_000,
                "max_metrics_per_sec": 500_000,
                "max_active_series": 2_000_000,
            },
        ),
    ],
)
def test_workspace_status_reports_profile_capabilities(
    monkeypatch: pytest.MonkeyPatch,
    profile: str,
    expected_caps: dict[str, bool],
    expected_limits: dict[str, int],
) -> None:
    async def _fake_probe(tenant_id: UUID, settings: Settings, store: Any) -> dict[str, Any]:
        return {
            "status": "healthy",
            "checked_at": "2026-12-13T00:00:00Z",
            "profile": settings.deployment_profile,
            "components": {
                "postgres": {"status": "healthy"},
                "clickhouse": {"status": "healthy"},
                "valkey": {"status": "healthy"},
            },
            "ingest": {"data_sources_total": 1, "data_sources_enabled": 1},
        }

    monkeypatch.setattr(overview_router, "probe_system_health", _fake_probe)
    monkeypatch.setenv("ZENVORA_DEPLOYMENT_PROFILE", profile)
    client, tokens, _ = _make_client()

    resp = client.get(
        "/api/v1/workspace-status",
        headers={"Authorization": f"Bearer {tokens['viewer']}"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["overall_status"] == "healthy"
    assert body["profile"] == profile
    assert body["capabilities"] == expected_caps
    assert body["topology_limits"] == expected_limits
    # Ensure profile_capabilities returns fresh dicts (no shared mutation).
    info = profile_capabilities(profile)
    info["capabilities"]["kafka_streaming"] = not expected_caps["kafka_streaming"]
    assert profile_capabilities(profile)["capabilities"] == expected_caps


def test_profile_capabilities_rejects_invalid_profile() -> None:
    with pytest.raises(ValueError, match="ZENVORA_DEPLOYMENT_PROFILE"):
        profile_capabilities("invalid")


@pytest.mark.parametrize(
    (
        "scenario",
        "components",
        "ingest",
        "expected_overall",
        "expected_component_id",
        "expected_component_status",
    ),
    [
        (
            "clickhouse_unavailable",
            {
                "postgres": {"status": "healthy"},
                "clickhouse": {"status": "unhealthy", "error": "ConnectionRefusedError"},
                "valkey": {"status": "healthy"},
            },
            {
                "data_sources_total": 2,
                "data_sources_enabled": 2,
                "queue_lag_seconds": 5.0,
                "spool_bytes": 1024,
                "dropped_records": 0,
            },
            "degraded",
            "clickhouse",
            "unavailable",
        ),
        (
            "queue_full_dropping",
            {
                "postgres": {"status": "healthy"},
                "clickhouse": {"status": "healthy"},
                "valkey": {"status": "healthy"},
            },
            {
                "data_sources_total": 2,
                "data_sources_enabled": 2,
                "queue_lag_seconds": 45.0,
                "spool_bytes": 10 * 1024 * 1024,
                "dropped_records": 120,
            },
            "degraded",
            "queue_spool",
            "degraded",
        ),
        (
            "disk_full_or_replay_stuck",
            {
                "postgres": {"status": "healthy"},
                "clickhouse": {"status": "healthy"},
                "valkey": {"status": "healthy"},
            },
            {
                "data_sources_total": 2,
                "data_sources_enabled": 2,
                "queue_lag_seconds": 600.0,
                "spool_bytes": 600 * 1024 * 1024,
                "dropped_records": 5000,
            },
            "degraded",
            "queue_spool",
            "unavailable",
        ),
        (
            "stale_sync_or_source_unreachable",
            {
                "postgres": {"status": "healthy"},
                "clickhouse": {"status": "healthy"},
                "valkey": {"status": "healthy"},
            },
            {
                "data_sources_total": 3,
                "data_sources_enabled": 0,
                "queue_lag_seconds": 0.0,
                "spool_bytes": 0,
                "dropped_records": 0,
            },
            "healthy",
            "ingestion",
            "degraded",
        ),
        (
            "all_core_stores_unavailable",
            {
                "postgres": {"status": "unhealthy", "error": "TimeoutError"},
                "clickhouse": {"status": "unhealthy", "error": "TimeoutError"},
                "valkey": {"status": "unhealthy", "error": "TimeoutError"},
            },
            {
                "data_sources_total": 0,
                "data_sources_enabled": 0,
                "queue_lag_seconds": 0.0,
                "spool_bytes": 0,
                "dropped_records": 0,
            },
            "unavailable",
            "queue_spool",
            "unavailable",
        ),
    ],
)
def test_workspace_status_failure_simulations(
    scenario: str,
    components: dict[str, dict[str, Any]],
    ingest: dict[str, Any],
    expected_overall: str,
    expected_component_id: str,
    expected_component_status: str,
) -> None:
    res = sanitize_workspace_status(
        {
            "status": "degraded",
            "checked_at": "2026-12-23T00:00:00Z",
            "components": components,
            "ingest": ingest,
        }
    )
    assert res["overall_status"] == expected_overall, scenario
    by_id = {c["id"]: c for c in res["components"]}
    assert by_id[expected_component_id]["status"] == expected_component_status, scenario
    assert res["queue_spool"]["queue_lag_seconds"] == float(ingest["queue_lag_seconds"])
    assert res["queue_spool"]["spool_bytes"] == int(ingest["spool_bytes"])
    assert res["queue_spool"]["dropped_records"] == int(ingest["dropped_records"])


def test_operational_runbooks_cover_all_nine_failure_modes() -> None:
    repo_root = Path(__file__).resolve().parents[2]
    runbooks_path = repo_root / "docs" / "implementation" / "phase-49" / "operational-runbooks.md"
    assert runbooks_path.is_file(), f"Missing runbooks document: {runbooks_path}"
    content = runbooks_path.read_text(encoding="utf-8")
    expected_runbooks = [
        "source_unreachable",
        "auth_expired",
        "queue_full",
        "clickhouse_unavailable",
        "disk_full",
        "replay_stuck",
        "schema_mismatch",
        "collector_split_brain",
        "stale_sync",
    ]
    for runbook_id in expected_runbooks:
        assert f"`{runbook_id}`" in content, f"Runbook {runbook_id} missing from {runbooks_path}"


def test_health_probe_ttl_cache_hit_and_clear(monkeypatch: pytest.MonkeyPatch) -> None:
    import asyncio
    from app.services import health_probe

    clear_health_cache()
    calls = {"store": 0}

    class _CountingStore:
        async def get_ingest_stats(self, tenant_id: UUID) -> dict[str, int]:
            calls["store"] += 1
            return {
                "data_sources_total": calls["store"],
                "data_sources_enabled": calls["store"],
            }

    class _DummyConn:
        def __enter__(self) -> _DummyConn:
            return self

        def __exit__(self, *args: object) -> None:
            return None

        def cursor(self) -> _DummyConn:
            return self

        def execute(self, sql: str) -> None:
            return None

    class _DummyCH:
        def command(self, sql: str) -> None:
            return None

        def close(self) -> None:
            return None

    class _DummySock:
        def __enter__(self) -> _DummySock:
            return self

        def __exit__(self, *args: object) -> None:
            return None

        def sendall(self, data: bytes) -> None:
            return None

        def recv(self, size: int) -> bytes:
            return b"+PONG\r\n"

    monkeypatch.setattr(health_probe.psycopg.Connection, "connect", lambda *a, **kw: _DummyConn())
    monkeypatch.setattr(health_probe.clickhouse_connect, "get_client", lambda *a, **kw: _DummyCH())
    monkeypatch.setattr(health_probe.socket, "create_connection", lambda *a, **kw: _DummySock())

    settings = replace(
        get_settings(),
        pg_app_dsn="postgresql://u:p@127.0.0.1:5432/zenvora",
        ch_host="127.0.0.1",
        ch_port=8123,
        valkey_host="127.0.0.1",
        valkey_port=6379,
    )
    store = _CountingStore()

    async def _run() -> None:
        first = await probe_system_health(TENANT_A, settings, store, ttl_seconds=5.0)
        second = await probe_system_health(TENANT_A, settings, store, ttl_seconds=5.0)
        assert calls["store"] == 1
        assert first["ingest"]["data_sources_enabled"] == 1
        assert second["ingest"]["data_sources_enabled"] == 1
        # Returned payload is a copy so mutation does not corrupt the cache.
        second["ingest"]["data_sources_enabled"] = 999
        third = await probe_system_health(TENANT_A, settings, store, ttl_seconds=5.0)
        assert calls["store"] == 1
        assert third["ingest"]["data_sources_enabled"] == 1

        clear_health_cache()
        fourth = await probe_system_health(TENANT_A, settings, store, ttl_seconds=5.0)
        assert calls["store"] == 2
        assert fourth["ingest"]["data_sources_enabled"] == 2
        clear_health_cache()

    asyncio.run(_run())

"""Unit tests for Phase 28 (U7: Logs) backend endpoints, PII masking, RBAC, and audit."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from fastapi.testclient import TestClient

from app.audit import get_audit_logger
from app.auth import AuthContext, get_token_verifier
from app.config import Settings
from app.main import create_app
from app.storage import (
    LogEntry,
    LogFacets,
    LogHistogramBucket,
    LogQueryResult,
    LogSummary,
    get_telemetry_storage,
)

TENANT_A = UUID("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
TENANT_B = UUID("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")
USER_ID = UUID("cccccccc-cccc-cccc-cccc-cccccccccccc")


class _FakeTokenVerifier:
    def __init__(self, role: str = "viewer", tenant_id: UUID = TENANT_A) -> None:
        self._role = role
        self._tenant_id = tenant_id

    async def verify_token(self, token_hash: str) -> AuthContext | None:
        return AuthContext(
            tenant_id=self._tenant_id,
            actor_id=USER_ID,
            role=self._role,
        )


class _ExtendedFakeLogStorage:
    def __init__(self) -> None:
        self.extended_calls: list[dict[str, Any]] = []
        self.since_calls: list[dict[str, Any]] = []
        self.context_calls: list[dict[str, Any]] = []
        self.reveal_calls: list[dict[str, Any]] = []
        self.entries: list[LogEntry] = [
            LogEntry(
                timestamp=datetime(2026, 12, 6, 12, 0, 0, tzinfo=UTC),
                host_id="web-01",
                severity="ERROR",
                source="/var/log/auth.log",
                body=(
                    "Failed login for alice@example.com from 192.168.10.25 "
                    "with Bearer secretToken123 and password=supersecret"
                ),
                attributes={
                    "service": "auth-api",
                    "client_ip": "10.20.30.40",
                    "user_email": "bob@corp.internal",
                },
            ),
            LogEntry(
                timestamp=datetime(2026, 12, 6, 11, 55, 0, tzinfo=UTC),
                host_id="db-01",
                severity="WARN",
                source="/var/log/postgres.log",
                body="Slow query detected on table audit_logs",
                attributes={"service": "postgres", "duration_ms": "412"},
            ),
        ]

    async def query_series(self, *args: Any, **kwargs: Any) -> list[Any]:
        return []

    async def query_samples_since(self, *args: Any, **kwargs: Any) -> list[Any]:
        return []

    async def query_hosts(self, *args: Any, **kwargs: Any) -> list[Any]:
        return []

    async def query_host_resource_gauges(self, tenant_id: UUID) -> dict[str, dict[str, float]]:
        return {}

    async def query_logs(
        self,
        tenant_id: UUID,
        host_id: str | None,
        severity: str | None,
        search: str | None,
        window_minutes: int,
        limit: int,
    ) -> list[LogEntry]:
        return list(self.entries)[:limit]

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
        self.extended_calls.append(
            {
                "tenant_id": tenant_id,
                "host_id": host_id,
                "severities": severities,
                "search": search,
                "source": source,
                "service": service,
                "start": start,
                "end": end,
                "window_minutes": window_minutes,
                "limit": limit,
            }
        )
        filtered = list(self.entries)
        if host_id:
            filtered = [e for e in filtered if e.host_id == host_id]
        if severities:
            sev_set = {s.upper() for s in severities}
            filtered = [e for e in filtered if e.severity.upper() in sev_set]
        if search:
            filtered = [e for e in filtered if search.lower() in e.body.lower()]
        if source:
            filtered = [e for e in filtered if e.source == source]
        if service:
            filtered = [e for e in filtered if e.attributes.get("service") == service]

        return LogQueryResult(
            logs=filtered[:limit],
            summary=LogSummary(
                total=len(filtered) + 50,
                errors=sum(1 for e in filtered if e.severity.upper() in ("ERROR", "FATAL")),
                warns=sum(1 for e in filtered if e.severity.upper() == "WARN"),
                distinct_hosts=len({e.host_id for e in filtered}),
                distinct_sources=len({e.source for e in filtered}),
            ),
            has_any_logs=True,
            facets=LogFacets(
                hosts=["db-01", "web-01"],
                sources=["/var/log/auth.log", "/var/log/postgres.log"],
                services=["auth-api", "postgres"],
            ),
            histogram=[
                LogHistogramBucket(
                    bucket=datetime(2026, 12, 6, 11, 55, 0, tzinfo=UTC),
                    warn=1,
                ),
                LogHistogramBucket(
                    bucket=datetime(2026, 12, 6, 12, 0, 0, tzinfo=UTC),
                    error=1,
                ),
            ],
            truncated=(len(filtered) + 50) > len(filtered[:limit]),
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
        self.since_calls.append(
            {
                "tenant_id": tenant_id,
                "since_ts": since_ts,
                "host_id": host_id,
                "severities": severities,
                "search": search,
                "source": source,
                "service": service,
                "limit": limit,
            }
        )
        if len(self.since_calls) > 1:
            return []
        return list(self.entries)[:limit]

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
        self.context_calls.append(
            {
                "tenant_id": tenant_id,
                "host_id": host_id,
                "target_ts": target_ts,
                "source": source,
                "before": before,
                "after": after,
                "window_seconds": window_seconds,
            }
        )
        return ([self.entries[1]], [self.entries[0]])

    async def reveal_log_pii(
        self,
        tenant_id: UUID,
        host_id: str,
        timestamp: datetime,
        source: str | None = None,
    ) -> LogEntry | None:
        self.reveal_calls.append(
            {
                "tenant_id": tenant_id,
                "host_id": host_id,
                "timestamp": timestamp,
                "source": source,
            }
        )
        for entry in self.entries:
            if (
                entry.host_id == host_id
                and entry.timestamp == timestamp
                and (source is None or entry.source == source)
            ):
                return entry
        return None


class _LegacyFakeStorage:
    """Mimics FakeStorage in test_alerts.py / test_hosts_u5.py (only query_logs)."""

    async def query_series(self, *args: Any, **kwargs: Any) -> list[Any]:
        return []

    async def query_samples_since(self, *args: Any, **kwargs: Any) -> list[Any]:
        return []

    async def query_hosts(self, *args: Any, **kwargs: Any) -> list[Any]:
        return []

    async def query_host_resource_gauges(self, tenant_id: UUID) -> dict[str, dict[str, float]]:
        return {}

    async def query_logs(
        self,
        tenant_id: UUID,
        host_id: str | None,
        severity: str | None,
        search: str | None,
        window_minutes: int,
        limit: int,
    ) -> list[LogEntry]:
        return [
            LogEntry(
                timestamp=datetime(2026, 12, 6, 12, 0, 0, tzinfo=UTC),
                host_id=host_id or "legacy-host",
                severity=severity or "error",
                source="/var/log/syslog",
                body="legacy contact admin@example.com",
                attributes={"ip": "10.0.0.1"},
            )
        ]


class _FakeAuditLogger:
    def __init__(self, should_fail: bool = False) -> None:
        self.should_fail = should_fail
        self.calls: list[dict[str, Any]] = []

    async def log(
        self,
        tenant_id: UUID,
        actor_id: UUID | None,
        action: str,
        resource_type: str,
        resource_id: str,
        metadata: dict[str, Any] | None = None,
    ) -> str:
        if self.should_fail:
            raise RuntimeError("postgres audit unavailable")
        self.calls.append(
            {
                "tenant_id": tenant_id,
                "actor_id": actor_id,
                "action": action,
                "resource_type": resource_type,
                "resource_id": resource_id,
                "metadata": metadata,
            }
        )
        return "audit-row-123"


def _make_client(
    storage: Any,
    role: str = "viewer",
    tenant_id: UUID = TENANT_A,
    audit_logger: Any | None = None,
) -> TestClient:
    cfg = Settings(
        pg_app_dsn="postgresql://unused",
        ch_host="127.0.0.1",
        ch_port=8123,
        ch_user="default",
        ch_password="",
        ch_db="zenvora",
        cors_origins=["http://localhost:5173"],
    )
    app = create_app(cfg)
    app.dependency_overrides[get_token_verifier] = lambda: _FakeTokenVerifier(
        role=role, tenant_id=tenant_id
    )
    app.dependency_overrides[get_telemetry_storage] = lambda: storage
    if audit_logger is not None:
        app.dependency_overrides[get_audit_logger] = lambda: audit_logger
    return TestClient(app)


def test_query_logs_returns_summary_histogram_facets_and_masks_pii() -> None:
    storage = _ExtendedFakeLogStorage()
    client = _make_client(storage, role="viewer", tenant_id=TENANT_A)

    resp = client.get(
        "/api/v1/logs/query",
        params={"severity": "error,warn", "source": "/var/log/auth.log"},
        headers={"Authorization": "Bearer test-token", "X-Tenant-ID": str(TENANT_B)},
    )
    assert resp.status_code == 200
    data = resp.json()

    assert data["tenant_id"] == str(TENANT_A)
    assert data["has_any_logs"] is True
    assert data["truncated"] is True
    assert data["summary"]["total"] == 51
    assert data["summary"]["errors"] == 1
    assert data["facets"]["hosts"] == ["db-01", "web-01"]
    assert data["facets"]["services"] == ["auth-api", "postgres"]
    assert len(data["histogram"]) == 2

    # PII masking enforced on body and attributes
    entry = data["logs"][0]
    assert "alice@example.com" not in entry["body"]
    assert "192.168.10.25" not in entry["body"]
    assert "secretToken123" not in entry["body"]
    assert "supersecret" not in entry["body"]
    assert "[REDACTED_EMAIL]" in entry["body"]
    assert "[REDACTED_IP]" in entry["body"]
    assert "[REDACTED_TOKEN]" in entry["body"]
    assert "[REDACTED_SECRET]" in entry["body"]
    assert entry["attributes"]["client_ip"] == "[REDACTED_IP]"
    assert entry["attributes"]["user_email"] == "[REDACTED_EMAIL]"
    assert entry["pii_redacted"] is True
    assert entry["attributes_redacted"] is True
    assert entry["redaction_counts"]["email"] == 2
    assert entry["redaction_counts"]["ipv4"] == 2

    # Tenant ID from verified AuthContext, not spoofed header
    assert storage.extended_calls[0]["tenant_id"] == TENANT_A
    assert storage.extended_calls[0]["severities"] == ["error", "warn"]


def test_query_logs_legacy_fake_storage_fallback_still_masks_pii() -> None:
    storage = _LegacyFakeStorage()
    client = _make_client(storage, role="viewer")

    resp = client.get(
        "/api/v1/logs/query",
        params={"host_id": "legacy-host", "severity": "error"},
        headers={"Authorization": "Bearer test-token"},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["has_any_logs"] is True
    assert data["summary"]["total"] == 1
    assert data["summary"]["errors"] == 1
    assert "admin@example.com" not in data["logs"][0]["body"]
    assert data["logs"][0]["attributes"]["ip"] == "[REDACTED_IP]"
    assert data["logs"][0]["pii_redacted"] is True


def test_stream_logs_yields_sse_masked_events_and_enforces_tenant() -> None:
    storage = _ExtendedFakeLogStorage()
    client = _make_client(storage, role="viewer", tenant_id=TENANT_A)

    lines: list[str] = []
    with client.stream(
        "GET",
        "/api/v1/logs/stream",
        params={"host_id": "web-01", "severity": "ERROR"},
        headers={"Authorization": "Bearer test-token", "X-Tenant-ID": str(TENANT_B)},
    ) as resp:
        assert resp.status_code == 200
        assert "text/event-stream" in resp.headers["content-type"]
        for line in resp.iter_lines():
            lines.append(line)
            if line.startswith("data: "):
                break

    joined = "\n".join(lines)
    assert ": connected" in joined
    assert "event: log" in joined
    data_line = next(line for line in lines if line.startswith("data: "))
    payload = json.loads(data_line.removeprefix("data: "))
    assert "alice@example.com" not in payload["body"]
    assert "[REDACTED_EMAIL]" in payload["body"]
    assert payload["attributes"]["client_ip"] == "[REDACTED_IP]"
    assert payload["pii_redacted"] is True
    assert storage.since_calls[0]["tenant_id"] == TENANT_A
    assert storage.since_calls[0]["limit"] <= 200


def test_context_logs_returns_bounded_before_and_after_masked() -> None:
    storage = _ExtendedFakeLogStorage()
    client = _make_client(storage, role="viewer", tenant_id=TENANT_A)

    resp = client.get(
        "/api/v1/logs/context",
        params={
            "host_id": "web-01",
            "timestamp": "2026-12-06T12:00:00Z",
            "before": 5,
            "after": 5,
        },
        headers={"Authorization": "Bearer test-token", "X-Tenant-ID": str(TENANT_B)},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["tenant_id"] == str(TENANT_A)
    assert data["host_id"] == "web-01"
    assert len(data["before"]) == 1
    assert len(data["after"]) == 1
    assert "alice@example.com" not in data["after"][0]["body"]
    assert data["after"][0]["pii_redacted"] is True
    assert storage.context_calls[0]["tenant_id"] == TENANT_A
    assert storage.context_calls[0]["before"] == 5
    assert storage.context_calls[0]["after"] == 5


def test_context_logs_rejects_out_of_bounds_limits() -> None:
    storage = _ExtendedFakeLogStorage()
    client = _make_client(storage, role="viewer")

    resp = client.get(
        "/api/v1/logs/context",
        params={
            "host_id": "web-01",
            "timestamp": "2026-12-06T12:00:00Z",
            "before": 51,
        },
        headers={"Authorization": "Bearer test-token"},
    )
    assert resp.status_code == 422


def test_reveal_pii_forbids_viewer_and_operator() -> None:
    storage = _ExtendedFakeLogStorage()
    audit = _FakeAuditLogger()
    payload = {
        "host_id": "web-01",
        "timestamp": "2026-12-06T12:00:00Z",
        "source": "/var/log/auth.log",
        "reason": "Incident IR-42 investigation",
    }

    for role in ("viewer", "operator"):
        client = _make_client(storage, role=role, audit_logger=audit)
        resp = client.post(
            "/api/v1/logs/reveal",
            json=payload,
            headers={"Authorization": "Bearer test-token"},
        )
        assert resp.status_code == 403
        assert len(audit.calls) == 0


def test_reveal_pii_allows_auditor_and_admin_with_mandatory_audit() -> None:
    payload = {
        "host_id": "web-01",
        "timestamp": "2026-12-06T12:00:00Z",
        "source": "/var/log/auth.log",
        "reason": "Incident IR-42 investigation",
    }

    for role in ("auditor", "admin"):
        storage = _ExtendedFakeLogStorage()
        audit = _FakeAuditLogger()
        client = _make_client(storage, role=role, tenant_id=TENANT_A, audit_logger=audit)
        resp = client.post(
            "/api/v1/logs/reveal",
            json=payload,
            headers={"Authorization": "Bearer test-token", "X-Tenant-ID": str(TENANT_B)},
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["tenant_id"] == str(TENANT_A)
        assert "alice@example.com" in data["body"]
        assert data["attributes"]["client_ip"] == "10.20.30.40"
        assert data["audit_id"] == "audit-row-123"
        assert len(audit.calls) == 1
        assert audit.calls[0]["tenant_id"] == TENANT_A
        assert audit.calls[0]["actor_id"] == USER_ID
        assert audit.calls[0]["action"] == "logs.pii.reveal"
        assert audit.calls[0]["metadata"]["reason"] == "Incident IR-42 investigation"


def test_reveal_pii_returns_404_when_log_not_found() -> None:
    storage = _ExtendedFakeLogStorage()
    audit = _FakeAuditLogger()
    client = _make_client(storage, role="admin", audit_logger=audit)

    resp = client.post(
        "/api/v1/logs/reveal",
        json={
            "host_id": "missing-host",
            "timestamp": "2026-12-06T12:00:00Z",
            "reason": "Incident IR-42 investigation",
        },
        headers={"Authorization": "Bearer test-token"},
    )
    assert resp.status_code == 404
    assert len(audit.calls) == 0


def test_reveal_pii_fails_closed_on_audit_failure() -> None:
    storage = _ExtendedFakeLogStorage()
    audit = _FakeAuditLogger(should_fail=True)
    client = _make_client(storage, role="admin", audit_logger=audit)

    resp = client.post(
        "/api/v1/logs/reveal",
        json={
            "host_id": "web-01",
            "timestamp": "2026-12-06T12:00:00Z",
            "source": "/var/log/auth.log",
            "reason": "Incident IR-42 investigation",
        },
        headers={"Authorization": "Bearer test-token"},
    )
    assert resp.status_code == 503
    assert "alice@example.com" not in resp.text

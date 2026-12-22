"""Unit tests for logs, hosts, alert rules, incidents, SSRF guard, and evaluator."""

from __future__ import annotations

import hashlib
import socket
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.testclient import TestClient

from app.audit import get_audit_logger
from app.auth import AuthContext, get_token_verifier
from app.config import Settings
from app.evaluator import evaluate_once
from app.main import create_app
from app.routers.alerts import (
    AlertRule,
    AlertRuleCreate,
    AlertRuleUpdate,
    AlertSilence,
    AlertSilenceCreate,
    FiringAlert,
    Incident,
    IncidentStatus,
    NotificationChannel,
    NotificationChannelCreate,
    WebhookCreate,
    WebhookTarget,
    get_alert_store,
)
from app.routers.hosts import get_hosts_metadata_store
from app.ssrf import SSRFValidationError, validate_webhook_url
from app.storage import (
    HostSummary,
    LogEntry,
    MetricPoint,
    _compute_host_status,
    get_telemetry_storage,
)

TENANT_A = UUID("00000000-0000-0000-0000-000000000001")
TENANT_SPOOF = UUID("99999999-9999-9999-9999-999999999999")
RAW_TOKEN = "hb_dev_token_alerts_00000001"
TOKEN_HASH = hashlib.sha256(RAW_TOKEN.encode("utf-8")).hexdigest()


class FakeTokenVerifier:
    async def verify_token(self, token_hash: str) -> AuthContext | None:
        if token_hash == TOKEN_HASH:
            return AuthContext(tenant_id=TENANT_A)
        return None


class FakeTelemetryStorage:
    def __init__(self) -> None:
        self.log_calls: list[tuple[UUID, str | None, str | None, str | None, int, int]] = []
        self.host_calls: list[tuple[UUID, int]] = []

    async def query_series(
        self,
        tenant_id: UUID,
        metric_name: str,
        host_id: str | None,
        window_minutes: int,
    ) -> list[MetricPoint]:
        return []

    async def query_samples_since(
        self,
        tenant_id: UUID,
        metric_name: str,
        host_id: str | None,
        since_ts: datetime,
    ) -> list[MetricPoint]:
        return []

    async def query_logs(
        self,
        tenant_id: UUID,
        host_id: str | None,
        severity: str | None,
        search: str | None,
        window_minutes: int,
        limit: int,
    ) -> list[LogEntry]:
        self.log_calls.append((tenant_id, host_id, severity, search, window_minutes, limit))
        return [
            LogEntry(
                timestamp=datetime(2026, 12, 5, 11, 0, 0, tzinfo=UTC),
                host_id=host_id or "host-01",
                severity=severity or "error",
                source="/var/log/syslog",
                body="disk usage high",
                attributes={"unit": "kernel"},
            )
        ]

    async def query_hosts(
        self,
        tenant_id: UUID,
        window_minutes: int,
        include_simulated: bool = False,
    ) -> list[HostSummary]:
        self.host_calls.append((tenant_id, window_minutes))
        items = [
            HostSummary(
                host_id="host-01",
                last_seen=datetime(2026, 12, 5, 11, 5, 0, tzinfo=UTC),
                series_count=4,
                status="online",
                metrics_per_sec=12.5,
                source="agent",
            ),
            HostSummary(
                host_id="load-host-01",
                last_seen=datetime(2026, 12, 5, 11, 5, 0, tzinfo=UTC),
                series_count=2,
                status="online",
                metrics_per_sec=50.0,
                source="load-test",
            ),
        ]
        if include_simulated:
            return items
        return [h for h in items if h.source not in ("load-test", "simulated")]


class FakeAlertStore:
    def __init__(self) -> None:
        self.rules: dict[UUID, AlertRule] = {}
        self.webhooks: dict[UUID, WebhookTarget] = {}
        self.channels: dict[UUID, NotificationChannel] = {}
        self.silences: dict[UUID, AlertSilence] = {}
        inc_id = UUID("11111111-1111-1111-1111-111111111111")
        self.incidents: dict[UUID, Incident] = {
            inc_id: Incident(
                id=inc_id,
                tenant_id=TENANT_A,
                title="High CPU on host-01",
                status="open",
                severity="critical",
                host_id="host-01",
                summary="avg(system.cpu.utilization)=0.95 > 0.85 over 300s",
                created_at=datetime(2026, 12, 5, 11, 0, 0, tzinfo=UTC),
            )
        }

    async def list_rules(self, tenant_id: UUID) -> list[AlertRule]:
        return [r for r in self.rules.values() if r.tenant_id == tenant_id]

    async def create_rule(self, tenant_id: UUID, body: AlertRuleCreate) -> AlertRule:
        now = datetime.now(UTC)
        rule = AlertRule(
            id=uuid4(),
            tenant_id=tenant_id,
            name=body.name,
            metric_name=body.metric_name,
            operator=body.operator,
            threshold=body.threshold,
            window_seconds=body.window_seconds,
            aggregation=body.aggregation,
            severity=body.severity,
            enabled=body.enabled,
            description=body.description,
            runbook_url=body.runbook_url,
            target_type=body.target_type,
            target_value=body.target_value,
            channel_ids=body.channel_ids,
            owner=body.owner,
            created_at=now,
            updated_at=now,
        )
        self.rules[rule.id] = rule
        return rule

    async def update_rule(
        self, tenant_id: UUID, rule_id: UUID, body: AlertRuleUpdate
    ) -> AlertRule | None:
        existing = self.rules.get(rule_id)
        if existing is None or existing.tenant_id != tenant_id:
            return None
        updated = existing.model_copy(
            update={**body.model_dump(exclude_unset=True), "updated_at": datetime.now(UTC)}
        )
        self.rules[rule_id] = updated
        return updated

    async def delete_rule(self, tenant_id: UUID, rule_id: UUID) -> bool:
        existing = self.rules.get(rule_id)
        if existing is None or existing.tenant_id != tenant_id:
            return False
        del self.rules[rule_id]
        return True

    async def list_webhooks(self, tenant_id: UUID) -> list[WebhookTarget]:
        return [w for w in self.webhooks.values() if w.tenant_id == tenant_id]

    async def create_webhook(self, tenant_id: UUID, body: WebhookCreate) -> WebhookTarget:
        target = WebhookTarget(
            id=uuid4(),
            tenant_id=tenant_id,
            name=body.name,
            url=body.url,
            secret_ref=body.secret_ref,
            enabled=body.enabled,
            created_at=datetime.now(UTC),
        )
        self.webhooks[target.id] = target
        return target

    async def delete_webhook(self, tenant_id: UUID, webhook_id: UUID) -> bool:
        existing = self.webhooks.get(webhook_id)
        if existing is None or existing.tenant_id != tenant_id:
            return False
        del self.webhooks[webhook_id]
        return True

    async def list_channels(self, tenant_id: UUID) -> list[NotificationChannel]:
        return [c for c in self.channels.values() if c.tenant_id == tenant_id]

    async def get_channel(
        self, tenant_id: UUID, channel_id: UUID
    ) -> NotificationChannel | None:
        ch = self.channels.get(channel_id)
        if ch is None or ch.tenant_id != tenant_id:
            return None
        return ch

    async def create_channel(
        self, tenant_id: UUID, body: NotificationChannelCreate
    ) -> NotificationChannel:
        ch = NotificationChannel(
            id=uuid4(),
            tenant_id=tenant_id,
            name=body.name,
            url=body.url,
            secret_ref=body.secret_ref,
            enabled=body.enabled,
            created_at=datetime.now(UTC),
            channel_type=body.channel_type,
            config=body.config,
        )
        self.channels[ch.id] = ch
        return ch

    async def delete_channel(self, tenant_id: UUID, channel_id: UUID) -> bool:
        existing = self.channels.get(channel_id)
        if existing is None or existing.tenant_id != tenant_id:
            return False
        del self.channels[channel_id]
        return True

    async def record_channel_test(
        self,
        tenant_id: UUID,
        channel_id: UUID,
        test_status: str,
        tested_at: datetime,
        error_message: str | None,
    ) -> None:
        existing = self.channels.get(channel_id)
        if existing is None or existing.tenant_id != tenant_id:
            return
        self.channels[channel_id] = existing.model_copy(
            update={
                "last_test_status": test_status,
                "last_tested_at": tested_at,
                "last_test_error": error_message,
            }
        )

    async def list_firing_alerts(self, tenant_id: UUID) -> list[FiringAlert]:
        items: list[FiringAlert] = []
        for inc in self.incidents.values():
            if inc.tenant_id != tenant_id or inc.status not in ("open", "acknowledged"):
                continue
            rule = self.rules.get(inc.rule_id) if inc.rule_id else None
            items.append(
                FiringAlert(
                    id=inc.id,
                    incident_id=inc.id,
                    rule_id=inc.rule_id,
                    rule_name=rule.name if rule else inc.title,
                    title=inc.title,
                    severity=inc.severity,
                    status=inc.status,
                    host_id=inc.host_id,
                    summary=inc.summary,
                    impact_count=1,
                    since=inc.created_at,
                )
            )
        return items

    async def list_silences(
        self, tenant_id: UUID, include_expired: bool = False
    ) -> list[AlertSilence]:
        now = datetime.now(UTC)
        out: list[AlertSilence] = []
        for s in self.silences.values():
            if s.tenant_id != tenant_id:
                continue
            if not include_expired and (s.cancelled_at is not None or s.ends_at <= now):
                continue
            out.append(s)
        return out

    async def create_silence(
        self, tenant_id: UUID, actor_id: UUID | None, body: AlertSilenceCreate
    ) -> AlertSilence:
        now = datetime.now(UTC)
        silence = AlertSilence(
            id=uuid4(),
            tenant_id=tenant_id,
            rule_id=body.rule_id,
            target_type=body.target_type,
            target_value=body.target_value,
            reason=body.reason,
            starts_at=body.starts_at or now,
            ends_at=body.ends_at,
            created_by=actor_id,
            cancelled_at=None,
            created_at=now,
        )
        self.silences[silence.id] = silence
        return silence

    async def cancel_silence(self, tenant_id: UUID, silence_id: UUID) -> bool:
        existing = self.silences.get(silence_id)
        if existing is None or existing.tenant_id != tenant_id or existing.cancelled_at is not None:
            return False
        self.silences[silence_id] = existing.model_copy(update={"cancelled_at": datetime.now(UTC)})
        return True

    async def list_incidents(
        self, tenant_id: UUID, status_filter: IncidentStatus | None = None
    ) -> list[Incident]:
        return [
            inc
            for inc in self.incidents.values()
            if inc.tenant_id == tenant_id
            and (status_filter is None or inc.status == status_filter)
        ]

    async def update_incident_status(
        self, tenant_id: UUID, incident_id: UUID, new_status: IncidentStatus
    ) -> Incident | None:
        existing = self.incidents.get(incident_id)
        if existing is None or existing.tenant_id != tenant_id:
            return None
        resolved_at = datetime.now(UTC) if new_status == "resolved" else None
        updated = existing.model_copy(
            update={"status": new_status, "resolved_at": resolved_at}
        )
        self.incidents[incident_id] = updated
        return updated


class _FakeHostsMetadataStore:
    async def get_fleet_enrichment(self, _tenant_id: UUID) -> dict[str, Any]:
        return {"metadata": {}, "decommissioned": set(), "maintenance": []}


def _make_client() -> tuple[TestClient, FakeTelemetryStorage, FakeAlertStore]:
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
    storage = FakeTelemetryStorage()
    store = FakeAlertStore()
    app.dependency_overrides[get_token_verifier] = lambda: FakeTokenVerifier()
    app.dependency_overrides[get_telemetry_storage] = lambda: storage
    app.dependency_overrides[get_alert_store] = lambda: store
    app.dependency_overrides[get_hosts_metadata_store] = lambda: _FakeHostsMetadataStore()
    return TestClient(app), storage, store


def _auth_headers() -> dict[str, str]:
    return {
        "Authorization": f"Bearer {RAW_TOKEN}",
        "X-Tenant-ID": str(TENANT_SPOOF),
    }


def test_logs_and_hosts_enforce_tenant_and_ignore_spoof_header() -> None:
    client, storage, _ = _make_client()

    hosts_resp = client.get("/api/v1/hosts", params={"window": "15m"}, headers=_auth_headers())
    assert hosts_resp.status_code == 200
    assert hosts_resp.json()["tenant_id"] == str(TENANT_A)
    assert hosts_resp.json()["hosts"][0]["host_id"] == "host-01"
    assert storage.host_calls == [(TENANT_A, 15)]

    logs_resp = client.get(
        "/api/v1/logs/query",
        params={"host_id": "host-01", "severity": "error", "search": "disk", "limit": 50},
        headers=_auth_headers(),
    )
    assert logs_resp.status_code == 200
    assert logs_resp.json()["tenant_id"] == str(TENANT_A)
    assert logs_resp.json()["logs"][0]["body"] == "disk usage high"
    assert storage.log_calls == [(TENANT_A, "host-01", "error", "disk", 60, 50)]


def test_alert_rules_crud_and_validation() -> None:
    client, _, _ = _make_client()

    bad = client.post(
        "/api/v1/alerts/rules",
        json={
            "name": "Bad rule",
            "metric_name": "cpu",
            "operator": "LIKE",
            "threshold": 0.9,
            "aggregation": "avg",
        },
        headers=_auth_headers(),
    )
    assert bad.status_code == 422

    created = client.post(
        "/api/v1/alerts/rules",
        json={
            "name": "High CPU",
            "metric_name": "system.cpu.utilization",
            "operator": ">",
            "threshold": 0.85,
            "window_seconds": 300,
            "aggregation": "avg",
            "severity": "critical",
        },
        headers=_auth_headers(),
    )
    assert created.status_code == 201
    rule_id = created.json()["id"]

    listed = client.get("/api/v1/alerts/rules", headers=_auth_headers())
    assert listed.status_code == 200
    assert len(listed.json()["rules"]) == 1

    patched = client.patch(
        f"/api/v1/alerts/rules/{rule_id}",
        json={"enabled": False, "threshold": 0.9},
        headers=_auth_headers(),
    )
    assert patched.status_code == 200
    assert patched.json()["enabled"] is False
    assert patched.json()["threshold"] == 0.9

    deleted = client.delete(f"/api/v1/alerts/rules/{rule_id}", headers=_auth_headers())
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] is True


def test_incidents_patch_and_post_transitions() -> None:
    client, _, _ = _make_client()
    inc_id = "11111111-1111-1111-1111-111111111111"

    listed = client.get("/api/v1/incidents", headers=_auth_headers())
    assert listed.status_code == 200
    assert listed.json()["incidents"][0]["status"] == "open"

    ack_patch = client.patch(
        f"/api/v1/incidents/{inc_id}",
        json={"status": "acknowledged"},
        headers=_auth_headers(),
    )
    assert ack_patch.status_code == 200
    assert ack_patch.json()["status"] == "acknowledged"

    res_post = client.post(f"/api/v1/incidents/{inc_id}/resolve", headers=_auth_headers())
    assert res_post.status_code == 200
    assert res_post.json()["status"] == "resolved"
    assert res_post.json()["resolved_at"] is not None

    ack_post = client.post(f"/api/v1/incidents/{inc_id}/acknowledge", headers=_auth_headers())
    assert ack_post.status_code == 200
    assert ack_post.json()["status"] == "acknowledged"


@pytest.mark.parametrize(
    "bad_url",
    [
        "http://127.0.0.1/hook",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.5/hook",
        "http://172.16.0.1/hook",
        "http://192.168.1.10/hook",
        "http://[::1]/hook",
        "file:///etc/passwd",
        "ftp://example.com/hook",
    ],
)
def test_ssrf_blocks_private_loopback_link_local_and_bad_schemes(bad_url: str) -> None:
    with pytest.raises(SSRFValidationError):
        validate_webhook_url(bad_url)


def test_ssrf_allows_private_only_when_explicitly_enabled() -> None:
    assert validate_webhook_url("http://127.0.0.1/hook", allow_private=True) == "http://127.0.0.1/hook"


def test_webhook_endpoint_blocks_ssrf_and_accepts_public_ip(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _, _ = _make_client()

    blocked = client.post(
        "/api/v1/alerts/webhooks",
        json={"name": "imds", "url": "http://169.254.169.254/latest/meta-data/"},
        headers=_auth_headers(),
    )
    assert blocked.status_code == 422

    def fake_getaddrinfo(
        host: str, port: Any, type: int = 0
    ) -> list[tuple[Any, ...]]:
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))]

    monkeypatch.setattr(socket, "getaddrinfo", fake_getaddrinfo)
    ok = client.post(
        "/api/v1/alerts/webhooks",
        json={"name": "pagerduty", "url": "https://hooks.example.com/alert"},
        headers=_auth_headers(),
    )
    assert ok.status_code == 201
    assert ok.json()["url"] == "https://hooks.example.com/alert"


@pytest.mark.anyio
async def test_evaluator_sets_rls_deduplicates_and_dispatches_ssrf_safe_webhooks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    executed_sql: list[tuple[str, Any]] = []
    inserted_incidents: list[tuple[Any, ...]] = []
    webhook_posts: list[dict[str, Any]] = []
    rule_id = uuid4()

    class FakeCursor:
        def __init__(self) -> None:
            self._rows: list[tuple[Any, ...]] = []
            self._one: tuple[Any, ...] | None = None

        def __enter__(self) -> FakeCursor:
            return self

        def __exit__(self, *args: Any) -> None:
            return None

        def execute(self, sql: str, params: Any = None) -> None:
            executed_sql.append((sql.strip(), params))
            if "list_active_tenant_ids" in sql:
                self._rows = [(TENANT_A,)]
            elif "FROM alert_rules" in sql:
                self._rows = [
                    (
                        rule_id,
                        "High CPU",
                        "system.cpu.utilization",
                        ">",
                        0.8,
                        300,
                        "avg",
                        "critical",
                    )
                ]
            elif "FROM webhook_targets" in sql:
                self._rows = [
                    ("https://hooks.example.com/notify",),
                    ("http://127.0.0.1/blocked",),
                ]
            elif "INSERT INTO incidents" in sql:
                if len(inserted_incidents) == 0:
                    inc_id = uuid4()
                    inserted_incidents.append(params)
                    self._one = (inc_id,)
                else:
                    # Simulate ON CONFLICT DO NOTHING deduplication on second cycle
                    self._one = None

        def fetchall(self) -> list[tuple[Any, ...]]:
            return self._rows

        def fetchone(self) -> tuple[Any, ...] | None:
            return self._one

    class FakeConn:
        def cursor(self) -> FakeCursor:
            return FakeCursor()

        @contextmanager
        def transaction(self) -> Any:
            yield self

    @contextmanager
    def fake_pg_connect(_dsn: str) -> Any:
        yield FakeConn()

    class FakeCHResult:
        result_rows = [("host-01", 0.92)]

    class FakeCHClient:
        def __init__(self) -> None:
            self.queries: list[tuple[str, dict[str, Any]]] = []

        def query(self, sql: str, parameters: dict[str, Any]) -> FakeCHResult:
            self.queries.append((sql, parameters))
            return FakeCHResult()

        def close(self) -> None:
            return None

    ch_client = FakeCHClient()

    def fake_getaddrinfo(
        host: str, port: Any, type: int = 0
    ) -> list[tuple[Any, ...]]:
        if host == "127.0.0.1":
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 80))]
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))]

    monkeypatch.setattr(socket, "getaddrinfo", fake_getaddrinfo)

    def handler(request: httpx.Request) -> httpx.Response:
        webhook_posts.append({"url": str(request.url), "body": request.read().decode("utf-8")})
        return httpx.Response(200, json={"ok": True})

    cfg = Settings(
        pg_app_dsn="postgresql://unused",
        ch_host="127.0.0.1",
        ch_port=8123,
        ch_user="default",
        ch_password="",
        ch_db="zenvora",
        cors_origins=["http://localhost:5173"],
    )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        first = await evaluate_once(
            cfg,
            pg_connect=fake_pg_connect,
            ch_connect=lambda _cfg: ch_client,
            http_client=http_client,
            allow_private_webhooks=False,
        )
        second = await evaluate_once(
            cfg,
            pg_connect=fake_pg_connect,
            ch_connect=lambda _cfg: ch_client,
            http_client=http_client,
            allow_private_webhooks=False,
        )

    assert len(first) == 1
    assert first[0].host_id == "host-01"
    # Only the public webhook was dispatched; 127.0.0.1 was blocked by SSRF guard
    assert first[0].webhooks_dispatched == 1
    assert len(webhook_posts) == 1
    assert webhook_posts[0]["url"] == "https://hooks.example.com/notify"

    # Second cycle deduplicated the open incident
    assert second == []
    # RLS set_config was executed
    assert any(
        "set_config('app.tenant_id'" in sql and params == (str(TENANT_A),)
        for sql, params in executed_sql
    )
    # ClickHouse query used parameterized tenant_id and metric_name
    assert ch_client.queries[0][1]["tenant_id"] == str(TENANT_A)
    assert ch_client.queries[0][1]["metric_name"] == "system.cpu.utilization"


def test_compute_host_status_thresholds() -> None:
    now = datetime(2026, 12, 6, 12, 0, 0, tzinfo=UTC)
    assert _compute_host_status(now - timedelta(seconds=30), now=now) == "online"
    assert _compute_host_status(now - timedelta(minutes=2), now=now) == "online"
    assert _compute_host_status(now - timedelta(minutes=2, seconds=1), now=now) == "stale"
    assert _compute_host_status(now - timedelta(minutes=15), now=now) == "stale"
    assert _compute_host_status(now - timedelta(minutes=15, seconds=1), now=now) == "offline"
    assert _compute_host_status(datetime(2026, 12, 6, 11, 59, 0), now=now) == "online"


def test_hosts_endpoint_filters_simulated_and_serializes_status_and_mps() -> None:
    client, _, _ = _make_client()

    default_resp = client.get("/api/v1/hosts", params={"window": "1h"}, headers=_auth_headers())
    assert default_resp.status_code == 200
    default_hosts = default_resp.json()["hosts"]
    assert len(default_hosts) == 1
    assert default_hosts[0]["host_id"] == "host-01"
    assert default_hosts[0]["status"] == "online"
    assert default_hosts[0]["metrics_per_sec"] == 12.5
    assert default_hosts[0]["source"] == "agent"

    sim_resp = client.get(
        "/api/v1/hosts",
        params={"window": "1h", "include_simulated": "true"},
        headers=_auth_headers(),
    )
    assert sim_resp.status_code == 200
    sim_hosts = sim_resp.json()["hosts"]
    assert [h["host_id"] for h in sim_hosts] == ["host-01", "load-host-01"]
    assert sim_hosts[1]["source"] == "load-test"
    assert sim_hosts[1]["metrics_per_sec"] == 50.0


@pytest.mark.anyio
async def test_evaluate_once_suppresses_hosts_under_active_maintenance_window() -> None:
    rule_id = uuid4()
    inserted_incidents: list[tuple[Any, ...]] = []
    webhook_posts: list[str] = []

    class FakeCursor:
        def __init__(self) -> None:
            self._rows: list[tuple[Any, ...]] = []
            self._one: tuple[Any, ...] | None = None

        def __enter__(self) -> FakeCursor:
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def execute(self, sql: str, params: tuple[Any, ...] | None = None) -> None:
            self._rows = []
            self._one = None
            if "list_active_tenant_ids" in sql:
                self._rows = [(TENANT_A,)]
            elif "FROM alert_rules" in sql:
                self._rows = [
                    (
                        rule_id,
                        "High CPU",
                        "system.cpu.utilization",
                        ">",
                        0.8,
                        300,
                        "avg",
                        "critical",
                    )
                ]
            elif "FROM webhook_targets" in sql:
                self._rows = [("https://hooks.example.com/notify",)]
            elif "FROM maintenance_windows" in sql:
                self._rows = [
                    ("host", "host-muted-direct"),
                    ("group", "prod-db"),
                    ("tag", "env=staging"),
                ]
            elif "FROM host_metadata" in sql:
                self._rows = [
                    ("host-muted-group", "prod-db", {}),
                    ("host-muted-tag", None, {"env": "staging"}),
                    ("host-active", "prod-web", {"env": "prod"}),
                ]
            elif "INSERT INTO incidents" in sql:
                inserted_incidents.append(params or ())
                self._one = (uuid4(),)

        def fetchall(self) -> list[tuple[Any, ...]]:
            return self._rows

        def fetchone(self) -> tuple[Any, ...] | None:
            return self._one

    class FakeConn:
        def cursor(self) -> FakeCursor:
            return FakeCursor()

        @contextmanager
        def transaction(self) -> Any:
            yield self

    @contextmanager
    def fake_pg_connect(_dsn: str) -> Any:
        yield FakeConn()

    class FakeCHResult:
        result_rows = [
            ("host-muted-direct", 0.95),
            ("host-muted-group", 0.96),
            ("host-muted-tag", 0.97),
            ("host-active", 0.91),
        ]

    class FakeCHClient:
        def query(self, _sql: str, parameters: dict[str, Any]) -> FakeCHResult:
            return FakeCHResult()

        def close(self) -> None:
            return None

    def handler(request: httpx.Request) -> httpx.Response:
        webhook_posts.append(str(request.url))
        return httpx.Response(200, json={"ok": True})

    cfg = Settings(
        pg_app_dsn="postgresql://unused",
        ch_host="127.0.0.1",
        ch_port=8123,
        ch_user="default",
        ch_password="",
        ch_db="zenvora",
        cors_origins=["http://localhost:5173"],
    )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        # Mock DNS to avoid external lookup during webhook SSRF check
        import unittest.mock as _mock

        with _mock.patch(
            "socket.getaddrinfo",
            return_value=[(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))],
        ):
            triggered = await evaluate_once(
                cfg,
                pg_connect=fake_pg_connect,
                ch_connect=lambda _cfg: FakeCHClient(),
                http_client=http_client,
                allow_private_webhooks=False,
            )

    # Only host-active fires; the 3 hosts under host/group/tag maintenance windows are suppressed
    assert len(triggered) == 1
    assert triggered[0].host_id == "host-active"
    assert len(inserted_incidents) == 1
    assert len(webhook_posts) == 1


class FakeAuditLogger:
    def __init__(self) -> None:
        self.events: list[tuple[UUID, UUID | None, str, str, str, dict[str, Any]]] = []

    async def log(
        self,
        tenant_id: UUID,
        actor_id: UUID | None,
        action: str,
        resource_type: str,
        resource_id: str,
        metadata: dict[str, Any] | None = None,
    ) -> str:
        self.events.append(
            (tenant_id, actor_id, action, resource_type, resource_id, metadata or {})
        )
        return str(uuid4())


def _make_audited_client() -> tuple[TestClient, FakeAlertStore, FakeAuditLogger]:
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
    storage = FakeTelemetryStorage()
    store = FakeAlertStore()
    audit = FakeAuditLogger()
    app.dependency_overrides[get_token_verifier] = lambda: FakeTokenVerifier()
    app.dependency_overrides[get_telemetry_storage] = lambda: storage
    app.dependency_overrides[get_alert_store] = lambda: store
    app.dependency_overrides[get_audit_logger] = lambda: audit
    return TestClient(app), store, audit


@pytest.mark.parametrize(
    "channel_type",
    ["webhook", "slack", "teams", "pagerduty", "servicenow", "jira"],
)
def test_channels_crud_and_test_send_for_http_types(
    monkeypatch: pytest.MonkeyPatch,
    channel_type: str,
) -> None:
    client, _, audit = _make_audited_client()
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, type=0: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))
        ],
    )

    sent_payloads: list[tuple[str, dict[str, Any]]] = []

    async def fake_send(safe_url: str, payload: dict[str, Any]) -> None:
        sent_payloads.append((safe_url, payload))

    monkeypatch.setattr("app.routers.alerts._send_channel_test_http", fake_send)

    created = client.post(
        "/api/v1/alerts/channels",
        json={
            "name": f"ops-{channel_type}",
            "channel_type": channel_type,
            "url": f"https://hooks.example.com/{channel_type}",
            "secret_ref": "vault://secret/data/zenvora/alerts#token",
            "config": {"channel": "#alerts"},
        },
        headers=_auth_headers(),
    )
    assert created.status_code == 201
    ch_id = created.json()["id"]
    assert created.json()["channel_type"] == channel_type

    tested = client.post(f"/api/v1/alerts/channels/{ch_id}/test", headers=_auth_headers())
    assert tested.status_code == 200
    assert tested.json()["status"] == "ok"
    assert len(sent_payloads) == 1
    assert sent_payloads[0][1]["channel_type"] == channel_type

    listed = client.get("/api/v1/alerts/channels", headers=_auth_headers())
    assert listed.status_code == 200
    assert listed.json()["channels"][0]["last_test_status"] == "ok"

    deleted = client.delete(f"/api/v1/alerts/channels/{ch_id}", headers=_auth_headers())
    assert deleted.status_code == 200
    actions = [ev[2] for ev in audit.events]
    assert actions == ["alert.channel.create", "alert.channel.test", "alert.channel.delete"]


def test_email_channel_and_secret_ref_and_ssrf_test_send(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, store, _ = _make_audited_client()

    bad_secret = client.post(
        "/api/v1/alerts/channels",
        json={
            "name": "bad-secret",
            "channel_type": "email",
            "secret_ref": "sk-raw-secret-key-should-fail",
            "config": {"recipient": "oncall@example.com"},
        },
        headers=_auth_headers(),
    )
    assert bad_secret.status_code == 422

    email_ch = client.post(
        "/api/v1/alerts/channels",
        json={
            "name": "oncall-email",
            "channel_type": "email",
            "config": {"recipient": "oncall@example.com"},
        },
        headers=_auth_headers(),
    )
    assert email_ch.status_code == 201
    email_id = email_ch.json()["id"]
    tested = client.post(f"/api/v1/alerts/channels/{email_id}/test", headers=_auth_headers())
    assert tested.status_code == 200
    assert tested.json()["status"] == "ok"

    # TOCTOU SSRF protection: channel stored with URL that later resolves to loopback
    ssrf_id = uuid4()
    store.channels[ssrf_id] = NotificationChannel(
        id=ssrf_id,
        tenant_id=TENANT_A,
        name="rebinding",
        url="https://rebind.example.com/hook",
        secret_ref="",
        enabled=True,
        created_at=datetime.now(UTC),
        channel_type="webhook",
    )
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, type=0: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 443))
        ],
    )
    blocked = client.post(f"/api/v1/alerts/channels/{ssrf_id}/test", headers=_auth_headers())
    assert blocked.status_code == 422
    assert store.channels[ssrf_id].last_test_status == "error"


def test_rule_runbook_xss_rejection_critical_warning_and_audit() -> None:
    client, _, audit = _make_audited_client()

    bad_runbook = client.post(
        "/api/v1/alerts/rules",
        json={
            "name": "XSS rule",
            "metric_name": "system.cpu.utilization",
            "operator": ">",
            "threshold": 85,
            "runbook_url": "javascript:alert(1)",
        },
        headers=_auth_headers(),
    )
    assert bad_runbook.status_code == 422

    crit = client.post(
        "/api/v1/alerts/rules",
        json={
            "name": "Critical no channel",
            "metric_name": "system.cpu.utilization",
            "operator": ">",
            "threshold": 90,
            "severity": "critical",
            "runbook_url": "https://runbooks.example.com/cpu",
            "target_type": "group",
            "target_value": "prod-web",
            "owner": "sre-team",
        },
        headers=_auth_headers(),
    )
    assert crit.status_code == 201
    body = crit.json()
    assert body["warnings"] == ["Critical rule has no notification channel assigned"]
    assert body["target_type"] == "group"
    assert body["owner"] == "sre-team"
    assert audit.events[-1][2] == "alert.rule.create"


def test_rule_preview_7_day_clickhouse_and_graceful_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _, _ = _make_audited_client()

    class FakePreviewCHResult:
        result_rows = [
            (datetime(2026, 12, 1, 10, 0, tzinfo=UTC), 60.0),
            (datetime(2026, 12, 1, 11, 0, tzinfo=UTC), 88.0),
            (datetime(2026, 12, 1, 12, 0, tzinfo=UTC), 92.5),
        ]

    class FakePreviewCHClient:
        def query(self, sql: str, parameters: dict[str, Any]) -> FakePreviewCHResult:
            assert parameters["tenant_id"] == str(TENANT_A)
            assert parameters["metric_name"] == "system.cpu.utilization"
            return FakePreviewCHResult()

        def close(self) -> None:
            return None

    monkeypatch.setattr(
        "app.routers.alerts.clickhouse_connect.get_client",
        lambda **_kw: FakePreviewCHClient(),
    )
    resp = client.post(
        "/api/v1/alerts/rules/preview",
        json={
            "metric_name": "system.cpu.utilization",
            "aggregation": "avg",
            "operator": ">",
            "threshold": 85.0,
            "window_seconds": 300,
        },
        headers=_auth_headers(),
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["metric_found"] is True
    assert data["data_points"] == 3
    assert data["would_fire_count"] == 2

    def _broken_ch(**_kw: Any) -> Any:
        raise RuntimeError("ClickHouse down")

    monkeypatch.setattr("app.routers.alerts.clickhouse_connect.get_client", _broken_ch)
    fallback = client.post(
        "/api/v1/alerts/rules/preview",
        json={
            "metric_name": "system.cpu.utilization",
            "aggregation": "avg",
            "operator": ">",
            "threshold": 85.0,
        },
        headers=_auth_headers(),
    )
    assert fallback.status_code == 200
    assert fallback.json() == {
        "points": [],
        "would_fire_count": 0,
        "metric_found": False,
        "data_points": 0,
    }


def test_firing_alerts_and_silences_crud_with_audit() -> None:
    client, _, audit = _make_audited_client()

    firing = client.get("/api/v1/alerts/firing", headers=_auth_headers())
    assert firing.status_code == 200
    items = firing.json()["firing"]
    assert len(items) == 1
    assert items[0]["host_id"] == "host-01"
    assert items[0]["impact_count"] == 1
    assert "since" in items[0]

    now = datetime.now(UTC)
    bad_silence = client.post(
        "/api/v1/alerts/silences",
        json={
            "target_type": "all",
            "reason": "Invalid window",
            "starts_at": (now + timedelta(hours=2)).isoformat(),
            "ends_at": (now + timedelta(hours=1)).isoformat(),
        },
        headers=_auth_headers(),
    )
    assert bad_silence.status_code == 422

    created = client.post(
        "/api/v1/alerts/silences",
        json={
            "target_type": "host",
            "target_value": "host-01",
            "reason": "Planned kernel patching",
            "ends_at": (now + timedelta(hours=2)).isoformat(),
        },
        headers=_auth_headers(),
    )
    assert created.status_code == 201
    silence_id = created.json()["id"]

    active = client.get("/api/v1/alerts/silences", headers=_auth_headers())
    assert active.status_code == 200
    assert len(active.json()["silences"]) == 1

    cancelled = client.delete(f"/api/v1/alerts/silences/{silence_id}", headers=_auth_headers())
    assert cancelled.status_code == 200
    assert cancelled.json()["cancelled"] is True

    active_after = client.get("/api/v1/alerts/silences", headers=_auth_headers())
    assert active_after.json()["silences"] == []
    assert [ev[2] for ev in audit.events] == ["alert.silence.create", "alert.silence.cancel"]


@pytest.mark.anyio
async def test_evaluator_silences_target_scope_channels_and_error_recording(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rule_silenced = uuid4()
    rule_active = uuid4()
    rule_missing_metric = uuid4()
    rule_no_data = uuid4()
    ch_target_id = str(uuid4())
    ch_other_id = str(uuid4())
    updated_rules: dict[str, tuple[Any, ...]] = {}
    webhook_posts: list[str] = []

    class FakeCursor:
        def __init__(self) -> None:
            self._rows: list[tuple[Any, ...]] = []
            self._one: tuple[Any, ...] | None = None

        def __enter__(self) -> FakeCursor:
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def execute(self, sql: str, params: tuple[Any, ...] | None = None) -> None:
            self._rows = []
            self._one = None
            if "list_active_tenant_ids" in sql:
                self._rows = [(TENANT_A,)]
            elif "FROM alert_rules" in sql:
                self._rows = [
                    (
                        rule_silenced,
                        "Silenced Rule",
                        "system.cpu.utilization",
                        ">",
                        0.8,
                        300,
                        "avg",
                        "warning",
                        "all",
                        "",
                        [ch_target_id],
                    ),
                    (
                        rule_active,
                        "Active Group Rule",
                        "system.cpu.utilization",
                        ">",
                        0.8,
                        300,
                        "avg",
                        "critical",
                        "group",
                        "prod-web",
                        [ch_target_id],
                    ),
                    (
                        rule_missing_metric,
                        "Missing Metric",
                        "custom.missing.metric",
                        ">",
                        1.0,
                        300,
                        "avg",
                        "warning",
                        "all",
                        "",
                        [],
                    ),
                    (
                        rule_no_data,
                        "No Data Metric",
                        "custom.nodata.metric",
                        ">",
                        1.0,
                        300,
                        "avg",
                        "warning",
                        "all",
                        "",
                        [],
                    ),
                ]
            elif "FROM webhook_targets" in sql:
                self._rows = [
                    (ch_target_id, "https://hooks.example.com/primary", "slack"),
                    (ch_other_id, "https://hooks.example.com/secondary", "webhook"),
                ]
            elif "FROM alert_silences" in sql:
                self._rows = [(rule_silenced, "rule", "")]
            elif "FROM host_metadata" in sql:
                self._rows = [
                    ("host-web-1", "prod-web", {}),
                    ("host-db-1", "prod-db", {}),
                ]
            elif "INSERT INTO incidents" in sql:
                self._one = (uuid4(),)
            elif "UPDATE alert_rules" in sql and params is not None:
                updated_rules[str(params[-1])] = params

        def fetchall(self) -> list[tuple[Any, ...]]:
            return self._rows

        def fetchone(self) -> tuple[Any, ...] | None:
            return self._one

    class FakeConn:
        def cursor(self) -> FakeCursor:
            return FakeCursor()

        @contextmanager
        def transaction(self) -> Any:
            yield self

    @contextmanager
    def fake_pg_connect(_dsn: str) -> Any:
        yield FakeConn()

    class FakeCHResult:
        def __init__(self, rows: list[tuple[Any, ...]]) -> None:
            self.result_rows = rows

    class FakeCHClient:
        def query(self, sql: str, parameters: dict[str, Any]) -> FakeCHResult:
            m = parameters["metric_name"]
            if "FROM metrics_samples" in sql:
                if m == "system.cpu.utilization":
                    return FakeCHResult([("host-web-1", 0.95), ("host-db-1", 0.99)])
                return FakeCHResult([])
            if m == "custom.nodata.metric":
                return FakeCHResult([(1,)])
            return FakeCHResult([(0,)])

        def close(self) -> None:
            return None

    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, type=0: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))
        ],
    )

    def handler(request: httpx.Request) -> httpx.Response:
        webhook_posts.append(str(request.url))
        return httpx.Response(200, json={"ok": True})

    cfg = Settings(
        pg_app_dsn="postgresql://unused",
        ch_host="127.0.0.1",
        ch_port=8123,
        ch_user="default",
        ch_password="",
        ch_db="zenvora",
        cors_origins=["http://localhost:5173"],
    )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        triggered = await evaluate_once(
            cfg,
            pg_connect=fake_pg_connect,
            ch_connect=lambda _cfg: FakeCHClient(),
            http_client=http_client,
            allow_private_webhooks=False,
        )

    assert len(triggered) == 1
    assert triggered[0].rule_id == str(rule_active)
    assert triggered[0].host_id == "host-web-1"
    assert webhook_posts == ["https://hooks.example.com/primary"]

    # Active rule cleared errors and updated last_triggered_at (params[3] is rule_fired=True)
    assert updated_rules[str(rule_active)][1] is None
    assert updated_rules[str(rule_active)][2] is None
    assert updated_rules[str(rule_active)][3] is True

    # Missing metric vs no data error codes
    assert updated_rules[str(rule_missing_metric)][2] == "metric_not_found"
    assert updated_rules[str(rule_no_data)][2] == "no_data"

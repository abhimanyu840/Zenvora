"""Router tests for Phase 59-02 agent enrollment & secret scrubbing."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from cryptography.x509.oid import NameOID
from fastapi.testclient import TestClient

from app.audit import get_audit_logger
from app.config import Settings, get_settings
from app.main import create_app
from app.routers.connections import build_install_commands, get_connections_store


class _FakeAudit:
    def __init__(self) -> None:
        self.events: list[dict[str, Any]] = []

    async def log(
        self,
        tenant_id: UUID,
        actor_id: UUID | None,
        action: str,
        resource_type: str,
        resource_id: str,
        metadata: dict[str, Any],
    ) -> None:
        self.events.append(
            {
                "tenant_id": str(tenant_id),
                "actor_id": actor_id,
                "action": action,
                "resource_id": resource_id,
                "metadata": metadata,
            }
        )


class _FakeStore:
    def __init__(self) -> None:
        self.consume_calls = 0
        self.next_result: dict[str, Any] | None = {
            "token_id": "22222222-2222-2222-2222-222222222222",
            "tenant_id": "11111111-1111-1111-1111-111111111111",
            "os_target": "linux_amd64",
            "expires_at": "2026-12-28T00:00:00+00:00",
            "used_at": "2026-12-27T18:00:00+00:00",
        }

    async def consume_enrollment_token(self, *_args: Any, **_kwargs: Any) -> dict[str, Any] | None:
        self.consume_calls += 1
        return self.next_result


def _make_subca(tmp_path: Path) -> tuple[str, str]:
    key = ec.generate_private_key(ec.SECP256R1())
    now = datetime.now(UTC)
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Zenvora Enroll Sub-CA")])
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=5))
        .not_valid_after(now + timedelta(days=365))
        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        .sign(key, hashes.SHA256())
    )
    cert_path = tmp_path / "enroll-ca.crt"
    key_path = tmp_path / "enroll-ca.key"
    cert_path.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    key_path.write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.TraditionalOpenSSL,
            serialization.NoEncryption(),
        )
    )
    return str(cert_path), str(key_path)


def _make_csr(*, use_rsa: bool = False) -> str:
    key = (
        rsa.generate_private_key(public_exponent=65537, key_size=2048)
        if use_rsa
        else ec.generate_private_key(ec.SECP256R1())
    )
    return (
        x509.CertificateSigningRequestBuilder()
        .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "agent-web-01")]))
        .sign(key, hashes.SHA256())
        .public_bytes(serialization.Encoding.PEM)
        .decode("utf-8")
    )


def _build_client(settings: Settings, store: _FakeStore, audit: _FakeAudit) -> TestClient:
    app = create_app(settings)
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_connections_store] = lambda: store
    app.dependency_overrides[get_audit_logger] = lambda: audit
    return TestClient(app)


def test_build_install_commands_no_placeholders_or_9443_install_sh() -> None:
    assert build_install_commands(
        "https://zenvora.example.com:9443",
        "hb_enroll_abc",
        api_base_url="https://zenvora.example.com",
        ca_pin=None,
    ) == {}

    pin = "a" * 64
    cmds = build_install_commands(
        "https://zenvora.example.com:9443",
        "hb_enroll_secret_token",
        api_base_url="https://zenvora.example.com",
        ca_pin=pin,
    )
    assert set(cmds.keys()) == {"linux_amd64", "linux_arm64"}
    assert "<SHA256_CA_PIN>" not in cmds["linux_amd64"]
    assert ":9443/install.sh" not in cmds["linux_amd64"]
    assert "ZENVORA_ENROLL_TOKEN='hb_enroll_secret_token'" in cmds["linux_amd64"]
    assert "/api/v1/agent-dist/install.sh" in cmds["linux_amd64"]
    assert pin in cmds["linux_amd64"]


def test_validation_422_scrubs_enrollment_token(tmp_path: Path) -> None:
    cert_path, key_path = _make_subca(tmp_path)
    settings = Settings(
        pg_app_dsn="postgresql://unused",
        ch_host="127.0.0.1",
        ch_port=8123,
        ch_user="default",
        ch_password="pw",
        ch_db="zenvora",
        cors_origins=[],
        enroll_ca_cert_path=cert_path,
        enroll_ca_key_path=key_path,
        gateway_mtls_url="https://zenvora.example.com:9443",
    )
    client = _build_client(settings, _FakeStore(), _FakeAudit())
    resp = client.post(
        "/api/v1/connections/agents/enroll",
        json={"enrollment_token": "hb_tok", "host_id": "web-01"},
    )
    assert resp.status_code == 422
    assert "hb_tok" not in resp.text
    assert "input" not in resp.json()["detail"][0]


def test_enroll_happy_path_and_malformed_csr_does_not_burn_token(tmp_path: Path) -> None:
    cert_path, key_path = _make_subca(tmp_path)
    settings = Settings(
        pg_app_dsn="postgresql://unused",
        ch_host="127.0.0.1",
        ch_port=8123,
        ch_user="default",
        ch_password="pw",
        ch_db="zenvora",
        cors_origins=[],
        enroll_ca_cert_path=cert_path,
        enroll_ca_key_path=key_path,
        enroll_trust_ca_cert_path=cert_path,
        gateway_mtls_url="https://zenvora.example.com:9443",
    )
    store = _FakeStore()
    audit = _FakeAudit()
    client = _build_client(settings, store, audit)

    bad_resp = client.post(
        "/api/v1/connections/agents/enroll",
        json={
            "enrollment_token": "hb_enroll_valid_length_token_1234",
            "host_id": "web-01",
            "csr_pem": _make_csr(use_rsa=True),
        },
    )
    assert bad_resp.status_code == 422
    assert store.consume_calls == 0

    ok_resp = client.post(
        "/api/v1/connections/agents/enroll",
        json={
            "enrollment_token": "hb_enroll_valid_length_token_1234",
            "host_id": "web-01",
            "csr_pem": _make_csr(use_rsa=False),
        },
    )
    assert ok_resp.status_code == 200
    body = ok_resp.json()
    assert body["enrolled"] is True
    assert "BEGIN CERTIFICATE" in body["client_cert_pem"]
    assert body["cert_serial"]
    assert body["cert_not_after"]
    assert body["gateway_addr"] == "https://zenvora.example.com:9443"
    assert store.consume_calls == 1
    assert audit.events[0]["metadata"]["cert_serial"] == body["cert_serial"]
    assert "hb_enroll_valid_length_token_1234" not in str(audit.events[0])


def test_enroll_fails_closed_503_when_ca_missing() -> None:
    settings = Settings(
        pg_app_dsn="postgresql://unused",
        ch_host="127.0.0.1",
        ch_port=8123,
        ch_user="default",
        ch_password="pw",
        ch_db="zenvora",
        cors_origins=[],
    )
    store = _FakeStore()
    client = _build_client(settings, store, _FakeAudit())
    resp = client.post(
        "/api/v1/connections/agents/enroll",
        json={
            "enrollment_token": "hb_enroll_valid_length_token_1234",
            "host_id": "web-01",
            "csr_pem": _make_csr(use_rsa=False),
        },
    )
    assert resp.status_code == 503
    assert store.consume_calls == 0

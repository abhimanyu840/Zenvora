"""Enterprise security tests: OIDC JWT/JWKS, SAML 2.0 XML-DSig, RBAC, and audit logs."""

from __future__ import annotations

import base64
import hashlib
import json
import xml.etree.ElementTree as StdET
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import jwt
import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.x509.oid import NameOID
from fastapi.testclient import TestClient

from app.audit import get_audit_logger
from app.auth import (
    AuthContext,
    OidcTokenVerifier,
    OidcValidationError,
    SamlValidationError,
    StaticSamlVerifier,
    get_oidc_verifier,
    get_saml_verifier,
    get_token_verifier,
    hash_bearer_token,
    verify_saml_assertion,
)
from app.config import Settings
from app.main import create_app
from app.routers.enterprise import SsoProviderCreateRequest, get_enterprise_store
from app.routers.rca import get_rca_store
from app.routers.resolution import get_resolution_store

TENANT_A = uuid4()
ACTOR_A = uuid4()
INCIDENT_A = uuid4()
CANON_A = uuid4()
MERGED_A = uuid4()
LINK_A = uuid4()


def _generate_rsa_key_and_cert() -> tuple[rsa.RSAPrivateKey, str, dict[str, Any]]:
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = issuer = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "idp.zenvora.local")])
    now = datetime.now(UTC)
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(private_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=5))
        .not_valid_after(now + timedelta(days=30))
        .sign(private_key, hashes.SHA256())
    )
    cert_pem = cert.public_bytes(serialization.Encoding.PEM).decode("utf-8")

    jwk_str = jwt.algorithms.RSAAlgorithm.to_jwk(private_key.public_key())
    jwk_dict = json.loads(jwk_str)
    jwk_dict["kid"] = "test-kid-1"
    jwk_dict["use"] = "sig"
    jwk_dict["alg"] = "RS256"
    return private_key, cert_pem, {"keys": [jwk_dict]}


def _build_signed_saml_b64(
    private_key: rsa.RSAPrivateKey,
    *,
    tenant_id: str,
    role: str = "operator",
    audience: str = "https://zenvora.local/sso",
    not_before: datetime | None = None,
    not_on_or_after: datetime | None = None,
    assertion_id: str = "id-assertion-1",
    tamper_body_after_sign: bool = False,
    extra_unsigned_assertion: bool = False,
) -> str:
    now = datetime.now(UTC)
    nb = (not_before or (now - timedelta(minutes=1))).strftime("%Y-%m-%dT%H:%M:%SZ")
    noa = (not_on_or_after or (now + timedelta(minutes=10))).strftime("%Y-%m-%dT%H:%M:%SZ")

    assertion_xml = (
        f'<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" '
        f'ID="{assertion_id}" Version="2.0" IssueInstant="{nb}">'
        f"<saml:Issuer>https://idp.example.com</saml:Issuer>"
        f'<saml:Conditions NotBefore="{nb}" NotOnOrAfter="{noa}">'
        f"<saml:AudienceRestriction><saml:Audience>{audience}</saml:Audience></saml:AudienceRestriction>"
        f"</saml:Conditions>"
        f"<saml:AttributeStatement>"
        f'<saml:Attribute Name="tenant_id">'
        f"<saml:AttributeValue>{tenant_id}</saml:AttributeValue></saml:Attribute>"
        f'<saml:Attribute Name="roles">'
        f"<saml:AttributeValue>{role}</saml:AttributeValue></saml:Attribute>"
        f"</saml:AttributeStatement>"
        f"</saml:Assertion>"
    )
    assertion_elem = StdET.fromstring(assertion_xml)
    c14n_assertion = StdET.canonicalize(StdET.tostring(assertion_elem, encoding="unicode"))
    digest_b64 = base64.b64encode(hashlib.sha256(c14n_assertion.encode("utf-8")).digest()).decode(
        "ascii"
    )

    signed_info_xml = (
        '<ds:SignedInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#">'
        '<ds:CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"/>'
        '<ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/>'
        f'<ds:Reference URI="#{assertion_id}">'
        '<ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/>'
        f"<ds:DigestValue>{digest_b64}</ds:DigestValue>"
        "</ds:Reference>"
        "</ds:SignedInfo>"
    )
    signed_info_elem = StdET.fromstring(signed_info_xml)
    c14n_signed_info = StdET.canonicalize(StdET.tostring(signed_info_elem, encoding="unicode"))
    sig_bytes = private_key.sign(
        c14n_signed_info.encode("utf-8"),
        padding.PKCS1v15(),
        hashes.SHA256(),
    )
    sig_b64 = base64.b64encode(sig_bytes).decode("ascii")

    sig_xml = (
        '<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#">'
        f"{signed_info_xml}"
        f"<ds:SignatureValue>{sig_b64}</ds:SignatureValue>"
        "</ds:Signature>"
    )
    sig_elem = StdET.fromstring(sig_xml)
    assertion_elem.insert(1, sig_elem)

    if tamper_body_after_sign:
        for attr_val in assertion_elem.iter():
            if attr_val.tag.endswith("AttributeValue") and attr_val.text == role:
                attr_val.text = "admin"
                break

    if extra_unsigned_assertion:
        evil = (
            '<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" '
            f'ID="evil-assertion" Version="2.0" IssueInstant="{nb}">'
            f"<saml:AttributeStatement>"
            f'<saml:Attribute Name="tenant_id">'
            f"<saml:AttributeValue>{tenant_id}</saml:AttributeValue></saml:Attribute>"
            f'<saml:Attribute Name="roles">'
            f"<saml:AttributeValue>admin</saml:AttributeValue></saml:Attribute>"
            f"</saml:AttributeStatement>"
            f"</saml:Assertion>"
        )
        response_xml = (
            '<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" '
            'ID="resp-1" Version="2.0">'
            f"{StdET.tostring(assertion_elem, encoding='unicode')}"
            f"{evil}"
            "</samlp:Response>"
        )
        return base64.b64encode(response_xml.encode("utf-8")).decode("ascii")

    raw_xml = StdET.tostring(assertion_elem, encoding="unicode").encode("utf-8")
    return base64.b64encode(raw_xml).decode("ascii")


class InMemoryAuditLogger:
    def __init__(self) -> None:
        self.entries: list[dict[str, Any]] = []

    async def log(
        self,
        tenant_id: UUID,
        actor_id: UUID | None,
        action: str,
        resource_type: str,
        resource_id: str,
        metadata: dict[str, Any] | None = None,
    ) -> str:
        entry_id = str(uuid4())
        self.entries.append(
            {
                "id": entry_id,
                "tenant_id": str(tenant_id),
                "actor_id": str(actor_id) if actor_id else None,
                "action": action,
                "resource_type": resource_type,
                "resource_id": resource_id,
                "metadata": metadata or {},
            }
        )
        return entry_id


class InMemoryTokenVerifier:
    def __init__(self, tokens: dict[str, AuthContext]) -> None:
        self._tokens = tokens

    async def verify_token(self, token_hash: str) -> AuthContext | None:
        return self._tokens.get(token_hash)


class InMemoryRcaStore:
    async def run_and_persist_rca(
        self, tenant_id: UUID, incident_id: UUID, settings: Settings
    ) -> dict[str, Any]:
        return {
            "tenant_id": str(tenant_id),
            "incident_id": str(incident_id),
            "root_cause_entity_id": str(CANON_A),
            "candidates": [],
            "evidence_ids": ["ev:topo:1"],
            "llm_summary": "Root cause verified [ev:topo:1].",
            "llm_provider": "deterministic-template",
            "cited_evidence_ids": ["ev:topo:1"],
            "created_at": datetime.now(UTC).isoformat(),
        }

    async def get_latest_rca(
        self, tenant_id: UUID, incident_id: UUID
    ) -> dict[str, Any] | None:
        return {
            "id": str(uuid4()),
            "incident_id": str(incident_id),
            "root_cause_entity_id": str(CANON_A),
            "candidates": [],
            "evidence_ids": ["ev:topo:1"],
            "llm_summary": "Root cause verified [ev:topo:1].",
            "llm_provider": "deterministic-template",
            "cited_evidence_ids": ["ev:topo:1"],
            "created_at": datetime.now(UTC).isoformat(),
        }


class InMemoryResolutionStore:
    async def list_candidates_and_links(
        self, tenant_id: UUID, *, candidate_status: str = "pending"
    ) -> dict[str, Any]:
        return {"tenant_id": str(tenant_id), "candidates": [], "active_links": []}

    async def manual_merge(
        self,
        tenant_id: UUID,
        canonical_entity_id: UUID,
        merged_entity_id: UUID,
        *,
        reviewed_by: str,
        source_system: str | None = None,
    ) -> dict[str, Any]:
        return {
            "link_id": str(LINK_A),
            "canonical_entity_id": str(canonical_entity_id),
            "merged_entity_id": str(merged_entity_id),
            "status": "active",
            "attributes": {},
        }

    async def manual_split(
        self,
        tenant_id: UUID,
        link_id: UUID,
        *,
        reviewed_by: str,
    ) -> dict[str, Any]:
        return {
            "link_id": str(link_id),
            "canonical_entity_id": str(CANON_A),
            "restored_entity_id": str(MERGED_A),
            "status": "split",
        }


class InMemoryEnterpriseStore:
    def __init__(self, audit_logger: InMemoryAuditLogger) -> None:
        self._audit_logger = audit_logger
        self._providers: list[dict[str, Any]] = []

    async def list_audit_logs(
        self, tenant_id: UUID, *, limit: int = 50, offset: int = 0
    ) -> dict[str, Any]:
        items = [e for e in self._audit_logger.entries if e["tenant_id"] == str(tenant_id)]
        return {
            "tenant_id": str(tenant_id),
            "limit": limit,
            "offset": offset,
            "items": items[offset : offset + limit],
        }

    async def list_sso_providers(self, tenant_id: UUID) -> list[dict[str, Any]]:
        return self._providers

    async def upsert_sso_provider(
        self, tenant_id: UUID, body: SsoProviderCreateRequest
    ) -> dict[str, Any]:
        rec = {
            "id": str(uuid4()),
            "protocol": body.protocol,
            "name": body.name,
            "issuer": body.issuer,
            "audience": body.audience,
            "jwks_url": body.jwks_url,
            "role_claim": body.role_claim,
            "tenant_claim": body.tenant_claim,
            "enabled": body.enabled,
        }
        self._providers = [p for p in self._providers if p["name"] != body.name]
        self._providers.append(rec)
        return rec

    async def run_async_in_tx(self, tenant_id: UUID, fn: Any) -> Any:
        return {}


def test_oidc_rs256_jwt_validation_and_rejections() -> None:
    private_key, _, jwks = _generate_rsa_key_and_cert()
    other_key, _, _ = _generate_rsa_key_and_cert()

    verifier = OidcTokenVerifier(
        issuer="https://idp.example.com",
        audience="zenvora-api",
        jwks_json=jwks,
    )

    now = datetime.now(UTC)
    valid_token = jwt.encode(
        {
            "iss": "https://idp.example.com",
            "aud": "zenvora-api",
            "sub": str(ACTOR_A),
            "tenant_id": str(TENANT_A),
            "roles": ["operator"],
            "exp": int((now + timedelta(minutes=15)).timestamp()),
        },
        private_key,
        algorithm="RS256",
        headers={"kid": "test-kid-1"},
    )
    ctx = verifier.verify_jwt_sync(valid_token)
    assert ctx.tenant_id == TENANT_A
    assert ctx.role == "operator"
    assert ctx.actor_id == ACTOR_A
    assert ctx.auth_method == "oidc"

    expired_token = jwt.encode(
        {
            "iss": "https://idp.example.com",
            "aud": "zenvora-api",
            "tenant_id": str(TENANT_A),
            "exp": int((now - timedelta(minutes=5)).timestamp()),
        },
        private_key,
        algorithm="RS256",
        headers={"kid": "test-kid-1"},
    )
    with pytest.raises(OidcValidationError):
        verifier.verify_jwt_sync(expired_token)

    wrong_aud = jwt.encode(
        {
            "iss": "https://idp.example.com",
            "aud": "other-app",
            "tenant_id": str(TENANT_A),
            "exp": int((now + timedelta(minutes=15)).timestamp()),
        },
        private_key,
        algorithm="RS256",
        headers={"kid": "test-kid-1"},
    )
    with pytest.raises(OidcValidationError):
        verifier.verify_jwt_sync(wrong_aud)

    wrong_iss = jwt.encode(
        {
            "iss": "https://evil-idp.example.com",
            "aud": "zenvora-api",
            "tenant_id": str(TENANT_A),
            "exp": int((now + timedelta(minutes=15)).timestamp()),
        },
        private_key,
        algorithm="RS256",
        headers={"kid": "test-kid-1"},
    )
    with pytest.raises(OidcValidationError):
        verifier.verify_jwt_sync(wrong_iss)

    bad_sig = jwt.encode(
        {
            "iss": "https://idp.example.com",
            "aud": "zenvora-api",
            "tenant_id": str(TENANT_A),
            "exp": int((now + timedelta(minutes=15)).timestamp()),
        },
        other_key,
        algorithm="RS256",
        headers={"kid": "test-kid-1"},
    )
    with pytest.raises(OidcValidationError):
        verifier.verify_jwt_sync(bad_sig)

    with pytest.raises(OidcValidationError):
        OidcTokenVerifier(
            issuer="https://idp.example.com",
            audience="zenvora-api",
            jwks_url="http://127.0.0.1:9999/jwks.json",
            allow_private_urls=False,
        )


def test_saml_xmldsig_xxe_xsw_and_tamper_rejection() -> None:
    private_key, cert_pem, _ = _generate_rsa_key_and_cert()

    valid_b64 = _build_signed_saml_b64(
        private_key,
        tenant_id=str(TENANT_A),
        role="auditor",
        audience="https://zenvora.local/sso",
    )
    ctx = verify_saml_assertion(
        valid_b64, cert_pem, expected_audience="https://zenvora.local/sso"
    )
    assert ctx.tenant_id == TENANT_A
    assert ctx.role == "auditor"
    assert ctx.auth_method == "saml"

    xxe_xml = (
        '<?xml version="1.0"?>'
        '<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>'
        '<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="a1">'
        "<saml:Issuer>&xxe;</saml:Issuer>"
        "</saml:Assertion>"
    )
    xxe_b64 = base64.b64encode(xxe_xml.encode("utf-8")).decode("ascii")
    with pytest.raises(SamlValidationError):
        verify_saml_assertion(xxe_b64, cert_pem)

    xsw_b64 = _build_signed_saml_b64(
        private_key,
        tenant_id=str(TENANT_A),
        role="viewer",
        extra_unsigned_assertion=True,
    )
    with pytest.raises(SamlValidationError, match="exactly 1 Assertion"):
        verify_saml_assertion(xsw_b64, cert_pem)

    tampered_b64 = _build_signed_saml_b64(
        private_key,
        tenant_id=str(TENANT_A),
        role="viewer",
        tamper_body_after_sign=True,
    )
    with pytest.raises(SamlValidationError, match="digest mismatch"):
        verify_saml_assertion(tampered_b64, cert_pem)

    expired_b64 = _build_signed_saml_b64(
        private_key,
        tenant_id=str(TENANT_A),
        role="viewer",
        not_on_or_after=datetime.now(UTC) - timedelta(minutes=2),
    )
    with pytest.raises(SamlValidationError, match="expired"):
        verify_saml_assertion(expired_b64, cert_pem)


def test_rbac_matrix_oidc_saml_and_audit_logging(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ZENVORA_SAML_ENABLED", "true")
    private_key, cert_pem, jwks = _generate_rsa_key_and_cert()
    audit_logger = InMemoryAuditLogger()
    enterprise_store = InMemoryEnterpriseStore(audit_logger)

    tokens = {
        hash_bearer_token("tok-viewer"): AuthContext(
            tenant_id=TENANT_A, role="viewer", actor_id=ACTOR_A, auth_method="api_token"
        ),
        hash_bearer_token("tok-operator"): AuthContext(
            tenant_id=TENANT_A, role="operator", actor_id=ACTOR_A, auth_method="api_token"
        ),
        hash_bearer_token("tok-auditor"): AuthContext(
            tenant_id=TENANT_A, role="auditor", actor_id=ACTOR_A, auth_method="api_token"
        ),
        hash_bearer_token("tok-admin"): AuthContext(
            tenant_id=TENANT_A, role="admin", actor_id=ACTOR_A, auth_method="api_token"
        ),
    }

    oidc_verifier = OidcTokenVerifier(
        issuer="https://idp.example.com",
        audience="zenvora-api",
        jwks_json=jwks,
    )
    saml_verifier = StaticSamlVerifier(
        cert_pem=cert_pem, expected_audience="https://zenvora.local/sso"
    )

    app = create_app(Settings.from_env())
    app.dependency_overrides[get_token_verifier] = lambda: InMemoryTokenVerifier(tokens)
    app.dependency_overrides[get_oidc_verifier] = lambda: oidc_verifier
    app.dependency_overrides[get_saml_verifier] = lambda: saml_verifier
    app.dependency_overrides[get_audit_logger] = lambda: audit_logger
    app.dependency_overrides[get_rca_store] = lambda: InMemoryRcaStore()
    app.dependency_overrides[get_resolution_store] = lambda: InMemoryResolutionStore()
    app.dependency_overrides[get_enterprise_store] = lambda: enterprise_store

    client = TestClient(app)

    # Unauthenticated -> 401
    assert client.get("/api/v1/audit-logs").status_code == 401

    # Viewer permissions
    v_headers = {"Authorization": "Bearer tok-viewer"}
    assert client.get(f"/api/v1/incidents/{INCIDENT_A}/rca", headers=v_headers).status_code == 200
    assert client.get("/api/v1/resolution/candidates", headers=v_headers).status_code == 200
    assert client.post(f"/api/v1/incidents/{INCIDENT_A}/rca", headers=v_headers).status_code == 403
    assert (
        client.post(
            "/api/v1/resolution/merge",
            headers=v_headers,
            json={"canonical_entity_id": str(CANON_A), "merged_entity_id": str(MERGED_A)},
        ).status_code
        == 403
    )
    assert client.get("/api/v1/audit-logs", headers=v_headers).status_code == 403
    assert client.get("/api/v1/sso/providers", headers=v_headers).status_code == 403

    # Auditor permissions
    aud_headers = {"Authorization": "Bearer tok-auditor"}
    assert client.get("/api/v1/audit-logs", headers=aud_headers).status_code == 200
    assert (
        client.post(f"/api/v1/incidents/{INCIDENT_A}/rca", headers=aud_headers).status_code == 403
    )
    assert (
        client.post(
            "/api/v1/sso/providers",
            headers=aud_headers,
            json={"protocol": "oidc", "name": "corp", "issuer": "https://idp.example.com"},
        ).status_code
        == 403
    )

    # Operator permissions + audit log generation
    op_headers = {"Authorization": "Bearer tok-operator"}
    assert client.post(f"/api/v1/incidents/{INCIDENT_A}/rca", headers=op_headers).status_code == 200
    assert (
        client.post(
            "/api/v1/resolution/merge",
            headers=op_headers,
            json={"canonical_entity_id": str(CANON_A), "merged_entity_id": str(MERGED_A)},
        ).status_code
        == 200
    )
    assert client.post(f"/api/v1/resolution/{LINK_A}/split", headers=op_headers).status_code == 200
    assert client.get("/api/v1/audit-logs", headers=op_headers).status_code == 403

    # Admin permissions + SSRF protection on jwks_url
    adm_headers = {"Authorization": "Bearer tok-admin"}
    ssrf_resp = client.post(
        "/api/v1/sso/providers",
        headers=adm_headers,
        json={
            "protocol": "oidc",
            "name": "bad-ssrf",
            "issuer": "https://idp.example.com",
            "jwks_url": "http://127.0.0.1:8080/jwks.json",
            "allow_private": False,
        },
    )
    assert ssrf_resp.status_code == 422

    ok_sso = client.post(
        "/api/v1/sso/providers",
        headers=adm_headers,
        json={
            "protocol": "oidc",
            "name": "corp-oidc",
            "issuer": "https://idp.example.com",
            "audience": "zenvora-api",
            "jwks_json": jwks,
        },
    )
    assert ok_sso.status_code == 200
    assert len(client.get("/api/v1/sso/providers", headers=adm_headers).json()["providers"]) == 1

    # OIDC JWT end-to-end through FastAPI
    oidc_jwt = jwt.encode(
        {
            "iss": "https://idp.example.com",
            "aud": "zenvora-api",
            "sub": str(ACTOR_A),
            "tenant_id": str(TENANT_A),
            "roles": "auditor",
            "exp": int((datetime.now(UTC) + timedelta(minutes=10)).timestamp()),
        },
        private_key,
        algorithm="RS256",
        headers={"kid": "test-kid-1"},
    )
    audit_resp = client.get(
        "/api/v1/audit-logs",
        headers={"Authorization": f"Bearer {oidc_jwt}"},
    )
    assert audit_resp.status_code == 200
    actions = [item["action"] for item in audit_resp.json()["items"]]
    assert actions == [
        "rca.execute",
        "resolution.merge",
        "resolution.split",
        "sso.provider.upsert",
    ]

    # SAML exchange endpoint + X-SAML-Assertion header
    saml_b64 = _build_signed_saml_b64(
        private_key,
        tenant_id=str(TENANT_A),
        role="auditor",
        audience="https://zenvora.local/sso",
    )
    ex_resp = client.post("/api/v1/sso/saml/exchange", json={"saml_response_b64": saml_b64})
    assert ex_resp.status_code == 200
    assert ex_resp.json()["role"] == "auditor"
    assert (
        client.get("/api/v1/audit-logs", headers={"X-SAML-Assertion": saml_b64}).status_code == 200
    )

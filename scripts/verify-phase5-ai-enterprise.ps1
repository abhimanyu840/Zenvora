$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ComposeFile = Join-Path $RepoRoot "deploy\compose\compose.yml"
$ScratchDir = Join-Path $RepoRoot "ai-workspace\scratch"
$LogDir = Join-Path $ScratchDir "phase5-logs"
$E2EScript = Join-Path $ScratchDir "phase5-e2e.py"

New-Item -ItemType Directory -Path $ScratchDir -Force | Out-Null
New-Item -ItemType Directory -Path $LogDir -Force | Out-Null

Write-Host "[phase5] 1. Ensuring Podman machine is running and starting Podman Compose (postgres + clickhouse)..."
$ErrorActionPreference = "Continue"
& podman ps -q *> $null
$PodmanOk = ($LASTEXITCODE -eq 0) -and (Test-Path "\\.\pipe\podman-machine-default")
$ErrorActionPreference = "Stop"
if (-not $PodmanOk) {
    Write-Host "[phase5] Starting Podman machine..."
    & podman machine stop *> $null
    & podman machine start
    if ($LASTEXITCODE -ne 0) {
        throw "podman machine start failed with exit code $LASTEXITCODE"
    }
}

& podman compose -f $ComposeFile up -d --wait postgres clickhouse
if ($LASTEXITCODE -ne 0) {
    throw "podman compose up failed with exit code $LASTEXITCODE"
}

Write-Host "[phase5] 2. Running storage migrations, idempotent seed, and Postgres Phase 5 RLS + immutability tests..."
Push-Location (Join-Path $RepoRoot "storage")
try {
    & go run ./cmd/migrate up
    if ($LASTEXITCODE -ne 0) {
        Write-Host "[phase5] migrate up hit transient error ($LASTEXITCODE), retrying after 5s..."
        Start-Sleep -Seconds 5
        & go run ./cmd/migrate up
        if ($LASTEXITCODE -ne 0) { throw "migrate up failed ($LASTEXITCODE)" }
    }
    & go run ./cmd/migrate seed --allow-dev-seed
    if ($LASTEXITCODE -ne 0) { throw "migrate seed failed ($LASTEXITCODE)" }
    & go test -v ./postgres/...
    if ($LASTEXITCODE -ne 0) { throw "postgres RLS/immutability tests failed ($LASTEXITCODE)" }
}
finally {
    Pop-Location
}

$ApiPython = Join-Path $RepoRoot "api\.venv\Scripts\python.exe"
if (-not (Test-Path $ApiPython)) { throw "API venv python not found at $ApiPython" }

$E2ECode = @'
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as StdET
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from uuid import uuid4

import clickhouse_connect
import jwt
import psycopg
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.x509.oid import NameOID

from app.auth import SamlValidationError, verify_saml_assertion
from connectors.dynatrace.mock_server import MockDynatraceServer
from connectors.manageengine.mock_server import MockOpManagerServer

TENANT_A = "00000000-0000-0000-0000-000000000001"
PG_APP_DSN = os.environ.get(
    "ZENVORA_PG_APP_DSN",
    "postgresql://zenvora_app:dev_app_pw@127.0.0.1:5432/zenvora",
)
PG_MIGRATE_DSN = os.environ.get(
    "ZENVORA_PG_MIGRATE_DSN",
    "postgres://zenvora_migrator:dev_migrator_pw@127.0.0.1:5432/zenvora",
)
API_BASE = "http://127.0.0.1:8000"
OIDC_ISSUER = "https://idp.zenvora.local"
OIDC_AUDIENCE = "zenvora-api"
REPO_ROOT = Path(os.environ["ZENVORA_REPO_ROOT"])
LOG_DIR = Path(os.environ["ZENVORA_PHASE5_LOG_DIR"])


class MockJwksServer:
    def __init__(self, jwks: dict[str, Any]) -> None:
        self._jwks = jwks
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None

    @property
    def url(self) -> str:
        assert self._server is not None
        host, port = self._server.server_address[:2]
        return f"http://{host}:{port}/jwks.json"

    def __enter__(self) -> "MockJwksServer":
        jwks_bytes = json.dumps(self._jwks).encode("utf-8")

        class _Handler(BaseHTTPRequestHandler):
            def address_string(self) -> str:
                return self.client_address[0]

            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

            def do_GET(self) -> None:  # noqa: N802
                if self.path == "/jwks.json":
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(jwks_bytes)))
                    self.end_headers()
                    self.wfile.write(jwks_bytes)
                    return
                self.send_response(404)
                self.end_headers()

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        return self

    def __exit__(self, *args: Any) -> None:
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()
        if self._thread is not None:
            self._thread.join(timeout=2)


def generate_rsa_and_jwks() -> tuple[rsa.RSAPrivateKey, str, dict[str, Any]]:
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
    jwk_dict = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(private_key.public_key()))
    jwk_dict["kid"] = "phase5-kid-1"
    jwk_dict["use"] = "sig"
    jwk_dict["alg"] = "RS256"
    return private_key, cert_pem, {"keys": [jwk_dict]}


def mint_oidc_jwt(private_key: rsa.RSAPrivateKey, *, tenant_id: str, role: str, sub: str) -> str:
    now = datetime.now(UTC)
    payload = {
        "iss": OIDC_ISSUER,
        "aud": OIDC_AUDIENCE,
        "sub": sub,
        "tenant_id": tenant_id,
        "roles": [role],
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=15)).timestamp()),
    }
    return jwt.encode(payload, private_key, algorithm="RS256", headers={"kid": "phase5-kid-1"})


def build_signed_saml_b64(
    private_key: rsa.RSAPrivateKey,
    *,
    tenant_id: str,
    role: str = "operator",
    audience: str = "https://zenvora.local/sso",
    tamper_after_sign: bool = False,
) -> str:
    now = datetime.now(UTC)
    nb = (now - timedelta(minutes=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
    noa = (now + timedelta(minutes=10)).strftime("%Y-%m-%dT%H:%M:%SZ")
    assertion_id = "id-p5-assertion-1"
    assertion_xml = (
        f'<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" '
        f'ID="{assertion_id}" Version="2.0" IssueInstant="{nb}">'
        f"<saml:Issuer>{OIDC_ISSUER}</saml:Issuer>"
        f'<saml:Conditions NotBefore="{nb}" NotOnOrAfter="{noa}">'
        f"<saml:AudienceRestriction><saml:Audience>{audience}</saml:Audience></saml:AudienceRestriction>"
        f"</saml:Conditions>"
        f"<saml:AttributeStatement>"
        f'<saml:Attribute Name="tenant_id"><saml:AttributeValue>{tenant_id}</saml:AttributeValue></saml:Attribute>'
        f'<saml:Attribute Name="roles"><saml:AttributeValue>{role}</saml:AttributeValue></saml:Attribute>'
        f"</saml:AttributeStatement>"
        f"</saml:Assertion>"
    )
    assertion_elem = StdET.fromstring(assertion_xml)
    c14n_assertion = StdET.canonicalize(StdET.tostring(assertion_elem, encoding="unicode"))
    digest_b64 = base64.b64encode(hashlib.sha256(c14n_assertion.encode("utf-8")).digest()).decode("ascii")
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
    sig = private_key.sign(c14n_signed_info.encode("utf-8"), padding.PKCS1v15(), hashes.SHA256())
    sig_b64 = base64.b64encode(sig).decode("ascii")
    sig_block = (
        '<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#">'
        f"{signed_info_xml}<ds:SignatureValue>{sig_b64}</ds:SignatureValue>"
        "</ds:Signature>"
    )
    body = assertion_xml
    if tamper_after_sign:
        body = body.replace(f">{role}<", ">admin<")
    body = body.replace("</saml:Assertion>", f"{sig_block}</saml:Assertion>")
    response_xml = (
        '<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" '
        'xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="resp-1" Version="2.0">'
        f"{body}"
        "</samlp:Response>"
    )
    return base64.b64encode(response_xml.encode("utf-8")).decode("ascii")


def http_json(method: str, url: str, payload: dict | None = None, headers: dict | None = None) -> tuple[int, dict | str]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    if payload is not None:
        req.add_header("Content-Type", "application/json")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            raw = resp.read().decode("utf-8")
            try:
                return resp.status, json.loads(raw) if raw else {}
            except ValueError:
                return resp.status, raw
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read().decode("utf-8", errors="replace")


def main() -> None:
    run_id = uuid4().hex[:8]
    private_key, cert_pem, jwks = generate_rsa_and_jwks()
    tenant_b = str(uuid4())

    admin_jwt = mint_oidc_jwt(private_key, tenant_id=TENANT_A, role="admin", sub=str(uuid4()))
    operator_jwt = mint_oidc_jwt(private_key, tenant_id=TENANT_A, role="operator", sub=str(uuid4()))
    viewer_jwt = mint_oidc_jwt(private_key, tenant_id=TENANT_A, role="viewer", sub=str(uuid4()))
    auditor_jwt = mint_oidc_jwt(private_key, tenant_id=TENANT_A, role="auditor", sub=str(uuid4()))
    tenant_b_jwt = mint_oidc_jwt(private_key, tenant_id=tenant_b, role="admin", sub=str(uuid4()))

    created_entity_ids: list[str] = []
    created_incident_ids: list[str] = []
    created_rule_ids: list[str] = []

    dt_entities = [
        {
            "entityId": f"DT-WEB-{run_id}",
            "type": "HOST",
            "displayName": f"web-{run_id}.prod.internal",
            "properties": {"ipAddress": ["10.20.1.10"], "osType": "LINUX"},
            "fromRelationships": {},
            "toRelationships": {"runsOn": [{"id": f"DT-SVC-{run_id}"}]},
        },
        {
            "entityId": f"DT-CAND-{run_id}",
            "type": "HOST",
            "displayName": f"cand-{run_id}.prod.internal",
            "properties": {"ipAddress": ["10.20.2.20"], "osType": "LINUX"},
            "fromRelationships": {},
            "toRelationships": {},
        },
        {
            "entityId": f"DT-SVC-{run_id}",
            "type": "SERVICE",
            "displayName": f"checkout-api-{run_id}",
            "properties": {"serviceName": f"checkout-api-{run_id}"},
            "fromRelationships": {
                "runsOn": [{"id": f"DT-WEB-{run_id}"}],
                "calls": [{"id": f"DT-CAND-{run_id}"}],
            },
            "toRelationships": {},
        },
    ]

    with MockJwksServer(jwks) as jwks_srv, MockDynatraceServer(entities=dt_entities) as mock_dt, MockOpManagerServer() as mock_op:
        print(f"[phase5-e2e] MockJWKS={jwks_srv.url} MockDT={mock_dt.base_url} MockOP={mock_op.base_url}")

        api_env = os.environ.copy()
        api_env["PYTHONPATH"] = f"{REPO_ROOT};{REPO_ROOT / 'api'}"
        api_env["ZENVORA_AI_PROVIDER"] = "disabled"
        api_env["ZENVORA_OIDC_ISSUER"] = OIDC_ISSUER
        api_env["ZENVORA_OIDC_AUDIENCE"] = OIDC_AUDIENCE
        api_env["ZENVORA_OIDC_JWKS_URL"] = jwks_srv.url
        api_env["ZENVORA_ALLOW_PRIVATE_SSO_URLS"] = "true"

        out_log = open(LOG_DIR / "api.out.log", "w", encoding="utf-8")
        err_log = open(LOG_DIR / "api.err.log", "w", encoding="utf-8")
        api_proc = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8000"],
            cwd=str(REPO_ROOT / "api"),
            env=api_env,
            stdout=out_log,
            stderr=err_log,
        )

        try:
            ready = False
            for _ in range(40):
                try:
                    code, _ = http_json("GET", f"{API_BASE}/healthz")
                    if code == 200:
                        ready = True
                        break
                except Exception:
                    pass
                time.sleep(0.4)
            assert ready, "FastAPI uvicorn failed to become ready on :8000/healthz"

            # Seed Tenant B for cross-tenant isolation test
            with psycopg.connect(PG_MIGRATE_DSN) as mconn:
                with mconn.cursor() as mcur:
                    mcur.execute(
                        "INSERT INTO tenants (id, name, slug) VALUES (%s, %s, %s)",
                        (tenant_b, f"Phase5 Tenant B {run_id}", f"p5-b-{run_id}"),
                    )
                mconn.commit()

            # 1. Seed 3-hop topology + incident + ClickHouse spike + change event for AI-02 / AI-03
            now = datetime.now(UTC)
            db_ext = f"p5-db-01-{run_id}"
            api_ext = f"p5-api-01-{run_id}"
            web_ext = f"p5-web-01-{run_id}"
            db_id, api_id, web_id = str(uuid4()), str(uuid4()), str(uuid4())
            staging_db_id = str(uuid4())
            incident_id = str(uuid4())
            rule_id = str(uuid4())
            created_entity_ids.extend([db_id, api_id, web_id, staging_db_id])
            created_incident_ids.append(incident_id)
            created_rule_ids.append(rule_id)

            with psycopg.connect(PG_APP_DSN) as conn:
                with conn.cursor() as cur:
                    cur.execute("SELECT set_config('app.tenant_id', %s, true)", (TENANT_A,))
                    for eid, ext, name, attrs in [
                        (db_id, db_ext, db_ext, {"host.name": db_ext, "net.host.ip": ["10.99.1.10"]}),
                        (api_id, api_ext, api_ext, {"host.name": api_ext, "net.host.ip": ["10.99.1.11"]}),
                        (web_id, web_ext, web_ext, {"host.name": web_ext, "net.host.ip": ["10.99.1.12"]}),
                        (
                            staging_db_id,
                            f"staging-cand-{run_id}",
                            f"cand-{run_id}.staging.internal",
                            {"host.name": f"cand-{run_id}.staging.internal", "net.host.ip": ["10.99.99.99"]},
                        ),
                    ]:
                        cur.execute(
                            "INSERT INTO entities (id, tenant_id, entity_type, external_id, name, attributes) "
                            "VALUES (%s, %s, 'host', %s, %s, %s::jsonb)",
                            (eid, TENANT_A, ext, name, json.dumps(attrs)),
                        )
                    # web -> api -> db (downstream -> upstream)
                    cur.execute(
                        "INSERT INTO entity_relationships (tenant_id, source_entity_id, target_entity_id, relationship_type) "
                        "VALUES (%s, %s, %s, 'depends_on'), (%s, %s, %s, 'depends_on')",
                        (TENANT_A, web_id, api_id, TENANT_A, api_id, db_id),
                    )
                    cur.execute(
                        "INSERT INTO alert_rules (id, tenant_id, name, metric_name, condition_expr, operator, threshold, window_seconds, aggregation, severity, enabled) "
                        "VALUES (%s, %s, %s, 'cpu.usage', 'cpu.usage > 90', '>', 90, 300, 'avg', 'critical', true)",
                        (rule_id, TENANT_A, f"p5-rule-{run_id}"),
                    )
                    cur.execute(
                        "INSERT INTO incidents (id, tenant_id, title, status, severity, root_cause_entity_id, created_at) "
                        "VALUES (%s, %s, %s, 'open', 'critical', %s, %s)",
                        (incident_id, TENANT_A, f"Checkout latency spike {run_id}", web_id, now),
                    )
                    cur.execute(
                        "INSERT INTO incident_alerts (id, tenant_id, incident_id, rule_id, entity_id, host_id, metric_name, value, threshold, severity, fired_at) "
                        "VALUES (%s, %s, %s, %s, %s, %s, 'http.latency_ms', 950.0, 200.0, 'critical', %s)",
                        (str(uuid4()), TENANT_A, incident_id, rule_id, web_id, web_ext, now),
                    )
                conn.commit()

            ch = clickhouse_connect.get_client(
                host="127.0.0.1", port=8123, username="default", password="dev_ch_pw", database="zenvora"
            )
            try:
                series_id = abs(hash(f"{TENANT_A}:{db_ext}:cpu.usage")) % (2**63)
                ch.insert(
                    "metrics_series",
                    [[TENANT_A, series_id, "cpu.usage", db_ext, {"host.name": db_ext}]],
                    column_names=["tenant_id", "series_id", "metric_name", "host_id", "labels"],
                )
                sample_rows = []
                for idx in range(12):
                    ts = now - timedelta(minutes=25 - idx * 2)
                    val = 20.0 + (idx % 3) * 0.5
                    sample_rows.append([TENANT_A, series_id, ts, val])
                sample_rows.append([TENANT_A, series_id, now - timedelta(seconds=30), 98.5])
                ch.insert(
                    "metrics_samples",
                    sample_rows,
                    column_names=["tenant_id", "series_id", "timestamp", "value"],
                )
                ch.insert(
                    "events",
                    [[TENANT_A, f"evt-deploy-{run_id}", db_ext, now - timedelta(minutes=8), "deployment", "warning", "Deployed db-pool v2.4.1"]],
                    column_names=["tenant_id", "event_id", "host_id", "timestamp", "event_type", "severity", "summary"],
                )
            finally:
                ch.close()

            # Execute RCA via OIDC operator JWT with ZENVORA_AI_PROVIDER=disabled
            op_headers = {"Authorization": f"Bearer {operator_jwt}"}
            code, rca_resp = http_json("POST", f"{API_BASE}/api/v1/incidents/{incident_id}/rca", headers=op_headers)
            assert code == 200, f"POST RCA failed ({code}): {rca_resp}"
            assert rca_resp["root_cause_entity_id"] == db_id, f"Expected upstream root_cause_entity_id={db_id}, got {rca_resp}"
            assert rca_resp["llm_provider"] == "deterministic_template", f"Expected deterministic_template, got {rca_resp['llm_provider']}"
            ev_ids = set(rca_resp["evidence_ids"])
            cited_ids = rca_resp["cited_evidence_ids"]
            assert len(cited_ids) >= 1 and set(cited_ids).issubset(ev_ids), f"Invalid citations: {cited_ids} vs {ev_ids}"
            summary_refs = re.findall(r"\[([^\]]+)\]", rca_resp["llm_summary"])
            for ref in summary_refs:
                if ref.startswith("ev:"):
                    assert ref in ev_ids, f"Uncited/fabricated claim [{ref}] in summary"
            print(f"[phase5-e2e] AI-02/AI-03 OK: root_cause={db_ext} provider={rca_resp['llm_provider']} cited={len(cited_ids)}")

            # Viewer can GET RCA
            vw_headers = {"Authorization": f"Bearer {viewer_jwt}"}
            code, _ = http_json("GET", f"{API_BASE}/api/v1/incidents/{incident_id}/rca", headers=vw_headers)
            assert code == 200, f"Viewer GET RCA failed ({code})"

            # 2. CONN-02 / CONN-03: Dynatrace + OpManager sync + Entity Resolution merge/split
            code, dt_resp = http_json(
                "POST",
                f"{API_BASE}/api/v1/connectors/dynatrace/sync",
                payload={"base_url": mock_dt.base_url, "api_token": "dt0c01.mock", "allow_private": True},
                headers=op_headers,
            )
            assert code == 200, f"Dynatrace sync failed ({code}): {dt_resp}"
            assert dt_resp["result"]["entities_fetched"] >= 3, f"Unexpected DT sync: {dt_resp}"

            code, op_resp = http_json(
                "POST",
                f"{API_BASE}/api/v1/connectors/manageengine/sync",
                payload={"base_url": mock_op.base_url, "api_key": "op-mock-key", "allow_private": True},
                headers=op_headers,
            )
            assert code == 200, f"OpManager sync failed ({code}): {op_resp}"
            assert op_resp["result"]["devices_fetched"] >= 2, f"Unexpected OpManager sync: {op_resp}"

            code, res_list = http_json("GET", f"{API_BASE}/api/v1/resolution/candidates?status=pending", headers=op_headers)
            assert code == 200, f"GET resolution candidates failed ({code}): {res_list}"
            cands = [c for c in res_list["candidates"] if 0.60 <= c["confidence"] <= 0.84]
            assert len(cands) >= 1, f"Expected >= 1 candidate in 0.60-0.84 range, got {res_list['candidates']}"
            cand = cands[0]

            code, merge_resp = http_json(
                "POST",
                f"{API_BASE}/api/v1/resolution/merge",
                payload={"canonical_entity_id": cand["target_entity_id"], "merged_entity_id": cand["source_entity_id"]},
                headers=op_headers,
            )
            assert code == 200, f"POST resolution merge failed ({code}): {merge_resp}"
            link_id = merge_resp["link_id"]

            code, after_merge = http_json("GET", f"{API_BASE}/api/v1/resolution/candidates?status=pending", headers=op_headers)
            assert code == 200
            assert any(l["id"] == link_id and l["status"] == "active" for l in after_merge["active_links"]), "Missing active merge link"

            code, split_resp = http_json("POST", f"{API_BASE}/api/v1/resolution/{link_id}/split", headers=op_headers)
            assert code == 200, f"POST resolution split failed ({code}): {split_resp}"
            assert split_resp["status"] == "split"
            print(f"[phase5-e2e] CONN-02/CONN-03 OK: dt_fetched={dt_resp['result']['entities_fetched']} op_fetched={op_resp['result']['devices_fetched']} cand_conf={cand['confidence']} merge_split_link={link_id}")

            # 3. SEC-01: RBAC 403, Audit Logs + Immutability, SSO Provider + SAML XML-DSig, Cross-Tenant Isolation
            for method, path, body in [
                ("POST", f"/api/v1/incidents/{incident_id}/rca", None),
                ("POST", "/api/v1/resolution/merge", {"canonical_entity_id": db_id, "merged_entity_id": api_id}),
                ("GET", "/api/v1/audit-logs", None),
                ("POST", "/api/v1/sso/providers", {"protocol": "oidc", "name": "blocked", "issuer": OIDC_ISSUER}),
            ]:
                c, _ = http_json(method, f"{API_BASE}{path}", payload=body, headers=vw_headers)
                assert c == 403, f"Expected 403 for viewer on {method} {path}, got {c}"

            adm_headers = {"Authorization": f"Bearer {admin_jwt}"}
            code, sso_resp = http_json(
                "POST",
                f"{API_BASE}/api/v1/sso/providers",
                payload={
                    "protocol": "saml",
                    "name": f"saml-e2e-{run_id}",
                    "issuer": OIDC_ISSUER,
                    "audience": "https://zenvora.local/sso",
                    "saml_cert_pem": cert_pem,
                },
                headers=adm_headers,
            )
            assert code == 200, f"POST /api/v1/sso/providers failed ({code}): {sso_resp}"

            # Verify SAML 2.0 XML-DSig acceptance & tamper rejection
            valid_saml = build_signed_saml_b64(private_key, tenant_id=TENANT_A, role="operator")
            saml_ctx = verify_saml_assertion(valid_saml, cert_pem=cert_pem, expected_audience="https://zenvora.local/sso")
            assert str(saml_ctx.tenant_id) == TENANT_A and saml_ctx.role == "operator"
            tampered_saml = build_signed_saml_b64(private_key, tenant_id=TENANT_A, role="operator", tamper_after_sign=True)
            try:
                verify_saml_assertion(tampered_saml, cert_pem=cert_pem, expected_audience="https://zenvora.local/sso")
                raise AssertionError("Tampered SAML assertion should have been rejected")
            except SamlValidationError:
                pass

            aud_headers = {"Authorization": f"Bearer {auditor_jwt}"}
            code, audit_resp = http_json("GET", f"{API_BASE}/api/v1/audit-logs?limit=50", headers=aud_headers)
            assert code == 200, f"Auditor GET /api/v1/audit-logs failed ({code}): {audit_resp}"
            actions = {item["action"] for item in audit_resp["items"]}
            for expected_action in ("rca.execute", "connector.dynatrace.sync", "connector.manageengine.sync", "resolution.merge", "resolution.split", "sso.provider.upsert"):
                assert expected_action in actions, f"Missing {expected_action} in audit_logs: {actions}"

            # Confirm UPDATE/DELETE on audit_logs rejected by Postgres
            first_audit_id = audit_resp["items"][0]["id"]
            with psycopg.connect(PG_MIGRATE_DSN) as mconn:
                with mconn.cursor() as mcur:
                    for sql_stmt in (
                        "UPDATE audit_logs SET action = 'tampered' WHERE id = %s",
                        "DELETE FROM audit_logs WHERE id = %s",
                    ):
                        try:
                            mcur.execute(sql_stmt, (first_audit_id,))
                            raise AssertionError(f"Expected Postgres immutability error for: {sql_stmt}")
                        except psycopg.Error:
                            mconn.rollback()

            # Cross-tenant isolation via Tenant B OIDC JWT
            tb_headers = {"Authorization": f"Bearer {tenant_b_jwt}"}
            code, _ = http_json("GET", f"{API_BASE}/api/v1/incidents/{incident_id}/rca", headers=tb_headers)
            assert code == 404, f"Cross-tenant leak: Tenant B got {code} on Tenant A RCA"
            code, tb_audit = http_json("GET", f"{API_BASE}/api/v1/audit-logs", headers=tb_headers)
            assert code == 200 and len(tb_audit["items"]) == 0, f"Cross-tenant audit leak: {tb_audit}"

            print(f"[phase5-e2e] SEC-01 OK: RBAC 403s=4/4 SAML=verified audit_actions={len(actions)} immutability=enforced cross_tenant=isolated")
        finally:
            api_proc.terminate()
            try:
                api_proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                api_proc.kill()
            out_log.close()
            err_log.close()

            with psycopg.connect(PG_APP_DSN) as conn:
                with conn.cursor() as cur:
                    cur.execute("SELECT set_config('app.tenant_id', %s, true)", (TENANT_A,))
                    if created_incident_ids:
                        cur.execute("DELETE FROM incidents WHERE id = ANY(%s::uuid[])", (created_incident_ids,))
                    if created_rule_ids:
                        cur.execute("DELETE FROM alert_rules WHERE id = ANY(%s::uuid[])", (created_rule_ids,))
                    if created_entity_ids:
                        cur.execute("DELETE FROM entities WHERE id = ANY(%s::uuid[])", (created_entity_ids,))
                conn.commit()


if __name__ == "__main__":
    main()
'@

Set-Content -Path $E2EScript -Value $E2ECode -Encoding UTF8

try {
    Write-Host "[phase5] 3. Running Phase 5 offline E2E verification suite..."
    $env:PYTHONPATH = "$RepoRoot;$RepoRoot\api"
    $env:ZENVORA_REPO_ROOT = $RepoRoot
    $env:ZENVORA_PHASE5_LOG_DIR = $LogDir
    & $ApiPython $E2EScript
    if ($LASTEXITCODE -ne 0) {
        throw "Phase 5 E2E script failed with exit code $LASTEXITCODE"
    }

    Write-Host "[phase5] PHASE 5 AI, CONNECTORS, ENTITY RESOLUTION & ENTERPRISE SECURITY GATE PASSED"
}
finally {
    Remove-Item -Path $E2EScript -Force -ErrorAction SilentlyContinue
}

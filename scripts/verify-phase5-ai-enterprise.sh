#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$ROOT_DIR/deploy/compose/compose.yml"
SCRATCH_DIR="$ROOT_DIR/ai-workspace/scratch"
LOG_DIR="$SCRATCH_DIR/phase5-logs"
E2E_SCRIPT="$SCRATCH_DIR/phase5-e2e-$$.py"
mkdir -p "$SCRATCH_DIR" "$LOG_DIR"

PY_BIN="python3"
if [[ -x "$ROOT_DIR/api/.venv/bin/python" ]]; then
  PY_BIN="$ROOT_DIR/api/.venv/bin/python"
fi

echo "[phase5] 1. Starting Podman Compose (postgres + clickhouse)..."
podman compose -f "$COMPOSE_FILE" up -d --wait postgres clickhouse

echo "[phase5] 2. Running storage migrations, idempotent seed, and Postgres Phase 5 RLS + immutability tests..."
(cd "$ROOT_DIR/storage" && {
  go run ./cmd/migrate up || { sleep 5; go run ./cmd/migrate up; }
  ZENVORA_ENV=dev go run ./cmd/migrate seed
  go test -race -v ./postgres/...
})

cat <<'EOF' > "$E2E_SCRIPT"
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
PG_APP_DSN = os.environ.get("ZENVORA_PG_APP_DSN", "postgresql://zenvora_app:dev_app_pw@127.0.0.1:5432/zenvora")
PG_MIGRATE_DSN = os.environ.get("ZENVORA_PG_MIGRATE_DSN", "postgres://zenvora_migrator:dev_migrator_pw@127.0.0.1:5432/zenvora")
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

            def log_message(self, format: str, *args: Any) -> None:
                return

            def do_GET(self) -> None:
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
        .subject_name(subject).issuer_name(issuer).public_key(private_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=5)).not_valid_after(now + timedelta(days=30))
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
        "iss": OIDC_ISSUER, "aud": OIDC_AUDIENCE, "sub": sub,
        "tenant_id": tenant_id, "roles": [role],
        "iat": int(now.timestamp()), "exp": int((now + timedelta(minutes=15)).timestamp()),
    }
    return jwt.encode(payload, private_key, algorithm="RS256", headers={"kid": "phase5-kid-1"})


def build_signed_saml_b64(
    private_key: rsa.RSAPrivateKey, *, tenant_id: str, role: str = "operator",
    audience: str = "https://zenvora.local/sso", tamper_after_sign: bool = False,
) -> str:
    now = datetime.now(UTC)
    nb = (now - timedelta(minutes=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
    noa = (now + timedelta(minutes=10)).strftime("%Y-%m-%dT%H:%M:%SZ")
    assertion_id = "id-p5-assertion-1"
    assertion_xml = (
        f'<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="{assertion_id}" Version="2.0" IssueInstant="{nb}">'
        f"<saml:Issuer>{OIDC_ISSUER}</saml:Issuer>"
        f'<saml:Conditions NotBefore="{nb}" NotOnOrAfter="{noa}"><saml:AudienceRestriction><saml:Audience>{audience}</saml:Audience></saml:AudienceRestriction></saml:Conditions>'
        f'<saml:AttributeStatement><saml:Attribute Name="tenant_id"><saml:AttributeValue>{tenant_id}</saml:AttributeValue></saml:Attribute>'
        f'<saml:Attribute Name="roles"><saml:AttributeValue>{role}</saml:AttributeValue></saml:Attribute></saml:AttributeStatement>'
        f"</saml:Assertion>"
    )
    c14n_assertion = StdET.canonicalize(StdET.tostring(StdET.fromstring(assertion_xml), encoding="unicode"))
    digest_b64 = base64.b64encode(hashlib.sha256(c14n_assertion.encode("utf-8")).digest()).decode("ascii")
    signed_info_xml = (
        '<ds:SignedInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#">'
        '<ds:CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"/>'
        '<ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/>'
        f'<ds:Reference URI="#{assertion_id}"><ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/><ds:DigestValue>{digest_b64}</ds:DigestValue></ds:Reference>'
        "</ds:SignedInfo>"
    )
    c14n_signed_info = StdET.canonicalize(StdET.tostring(StdET.fromstring(signed_info_xml), encoding="unicode"))
    sig = private_key.sign(c14n_signed_info.encode("utf-8"), padding.PKCS1v15(), hashes.SHA256())
    sig_block = f'<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#">{signed_info_xml}<ds:SignatureValue>{base64.b64encode(sig).decode("ascii")}</ds:SignatureValue></ds:Signature>'
    body = assertion_xml.replace(f">{role}<", ">admin<") if tamper_after_sign else assertion_xml
    body = body.replace("</saml:Assertion>", f"{sig_block}</saml:Assertion>")
    response_xml = f'<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="resp-1" Version="2.0">{body}</samlp:Response>'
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
        {"entityId": f"DT-WEB-{run_id}", "type": "HOST", "displayName": f"web-{run_id}.prod.internal", "properties": {"ipAddress": ["10.20.1.10"], "osType": "LINUX"}, "fromRelationships": {}, "toRelationships": {"runsOn": [{"id": f"DT-SVC-{run_id}"}]}},
        {"entityId": f"DT-CAND-{run_id}", "type": "HOST", "displayName": f"cand-{run_id}.prod.internal", "properties": {"ipAddress": ["10.20.2.20"], "osType": "LINUX"}, "fromRelationships": {}, "toRelationships": {}},
        {"entityId": f"DT-SVC-{run_id}", "type": "SERVICE", "displayName": f"checkout-api-{run_id}", "properties": {"serviceName": f"checkout-api-{run_id}"}, "fromRelationships": {"runsOn": [{"id": f"DT-WEB-{run_id}"}], "calls": [{"id": f"DT-CAND-{run_id}"}]}, "toRelationships": {}},
    ]

    with MockJwksServer(jwks) as jwks_srv, MockDynatraceServer(entities=dt_entities) as mock_dt, MockOpManagerServer() as mock_op:
        api_env = os.environ.copy()
        api_env["PYTHONPATH"] = f"{REPO_ROOT}{os.pathsep}{REPO_ROOT / 'api'}"
        api_env["ZENVORA_AI_PROVIDER"] = "disabled"
        api_env["ZENVORA_OIDC_ISSUER"] = OIDC_ISSUER
        api_env["ZENVORA_OIDC_AUDIENCE"] = OIDC_AUDIENCE
        api_env["ZENVORA_OIDC_JWKS_URL"] = jwks_srv.url
        api_env["ZENVORA_ALLOW_PRIVATE_SSO_URLS"] = "true"

        out_log = open(LOG_DIR / "api.out.log", "w", encoding="utf-8")
        err_log = open(LOG_DIR / "api.err.log", "w", encoding="utf-8")
        api_proc = subprocess.Popen([sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8000"], cwd=str(REPO_ROOT / "api"), env=api_env, stdout=out_log, stderr=err_log)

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
            assert ready

            with psycopg.connect(PG_MIGRATE_DSN) as mconn:
                with mconn.cursor() as mcur:
                    mcur.execute("INSERT INTO tenants (id, name, slug) VALUES (%s, %s, %s)", (tenant_b, f"Phase5 Tenant B {run_id}", f"p5-b-{run_id}"))
                mconn.commit()

            now = datetime.now(UTC)
            db_ext, api_ext, web_ext = f"p5-db-01-{run_id}", f"p5-api-01-{run_id}", f"p5-web-01-{run_id}"
            db_id, api_id, web_id, staging_db_id = str(uuid4()), str(uuid4()), str(uuid4()), str(uuid4())
            incident_id, rule_id = str(uuid4()), str(uuid4())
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
                        (staging_db_id, f"staging-cand-{run_id}", f"cand-{run_id}.staging.internal", {"host.name": f"cand-{run_id}.staging.internal", "net.host.ip": ["10.99.99.99"]}),
                    ]:
                        cur.execute("INSERT INTO entities (id, tenant_id, entity_type, external_id, name, attributes) VALUES (%s, %s, 'host', %s, %s, %s::jsonb)", (eid, TENANT_A, ext, name, json.dumps(attrs)))
                    cur.execute("INSERT INTO entity_relationships (tenant_id, source_entity_id, target_entity_id, relationship_type) VALUES (%s, %s, %s, 'depends_on'), (%s, %s, %s, 'depends_on')", (TENANT_A, web_id, api_id, TENANT_A, api_id, db_id))
                    cur.execute("INSERT INTO alert_rules (id, tenant_id, name, metric_name, condition_expr, operator, threshold, window_seconds, aggregation, severity, enabled) VALUES (%s, %s, %s, 'cpu.usage', 'cpu.usage > 90', '>', 90, 300, 'avg', 'critical', true)", (rule_id, TENANT_A, f"p5-rule-{run_id}"))
                    cur.execute("INSERT INTO incidents (id, tenant_id, title, status, severity, root_cause_entity_id, created_at) VALUES (%s, %s, %s, 'open', 'critical', %s, %s)", (incident_id, TENANT_A, f"Checkout latency spike {run_id}", web_id, now))
                    cur.execute("INSERT INTO incident_alerts (id, tenant_id, incident_id, rule_id, entity_id, host_id, metric_name, value, threshold, severity, fired_at) VALUES (%s, %s, %s, %s, %s, %s, 'http.latency_ms', 950.0, 200.0, 'critical', %s)", (str(uuid4()), TENANT_A, incident_id, rule_id, web_id, web_ext, now))
                conn.commit()

            ch = clickhouse_connect.get_client(host="127.0.0.1", port=8123, username="default", password="dev_ch_pw", database="zenvora")
            try:
                series_id = abs(hash(f"{TENANT_A}:{db_ext}:cpu.usage")) % (2**63)
                ch.insert("metrics_series", [[TENANT_A, series_id, "cpu.usage", db_ext, {"host.name": db_ext}]], column_names=["tenant_id", "series_id", "metric_name", "host_id", "labels"])
                sample_rows = [[TENANT_A, series_id, now - timedelta(minutes=25 - idx * 2), 20.0 + (idx % 3) * 0.5] for idx in range(12)]
                sample_rows.append([TENANT_A, series_id, now - timedelta(seconds=30), 98.5])
                ch.insert("metrics_samples", sample_rows, column_names=["tenant_id", "series_id", "timestamp", "value"])
                ch.insert("events", [[TENANT_A, f"evt-deploy-{run_id}", db_ext, now - timedelta(minutes=8), "deployment", "warning", "Deployed db-pool v2.4.1"]], column_names=["tenant_id", "event_id", "host_id", "timestamp", "event_type", "severity", "summary"])
            finally:
                ch.close()

            op_headers = {"Authorization": f"Bearer {operator_jwt}"}
            code, rca_resp = http_json("POST", f"{API_BASE}/api/v1/incidents/{incident_id}/rca", headers=op_headers)
            assert code == 200 and rca_resp["root_cause_entity_id"] == db_id and rca_resp["llm_provider"] == "deterministic_template"
            ev_ids = set(rca_resp["evidence_ids"])
            assert len(rca_resp["cited_evidence_ids"]) >= 1 and set(rca_resp["cited_evidence_ids"]).issubset(ev_ids)
            for ref in re.findall(r"\[([^\]]+)\]", rca_resp["llm_summary"]):
                if ref.startswith("ev:"):
                    assert ref in ev_ids

            vw_headers = {"Authorization": f"Bearer {viewer_jwt}"}
            assert http_json("GET", f"{API_BASE}/api/v1/incidents/{incident_id}/rca", headers=vw_headers)[0] == 200

            assert http_json("POST", f"{API_BASE}/api/v1/connectors/dynatrace/sync", payload={"base_url": mock_dt.base_url, "api_token": "dt0c01.mock", "allow_private": True}, headers=op_headers)[0] == 200
            assert http_json("POST", f"{API_BASE}/api/v1/connectors/manageengine/sync", payload={"base_url": mock_op.base_url, "api_key": "op-mock-key", "allow_private": True}, headers=op_headers)[0] == 200
            code, res_list = http_json("GET", f"{API_BASE}/api/v1/resolution/candidates?status=pending", headers=op_headers)
            assert code == 200
            cands = [c for c in res_list["candidates"] if 0.60 <= c["confidence"] <= 0.84]
            assert len(cands) >= 1
            cand = cands[0]
            code, merge_resp = http_json("POST", f"{API_BASE}/api/v1/resolution/merge", payload={"canonical_entity_id": cand["target_entity_id"], "merged_entity_id": cand["source_entity_id"]}, headers=op_headers)
            assert code == 200
            link_id = merge_resp["link_id"]
            assert http_json("POST", f"{API_BASE}/api/v1/resolution/{link_id}/split", headers=op_headers)[0] == 200

            for method, path, body in [
                ("POST", f"/api/v1/incidents/{incident_id}/rca", None),
                ("POST", "/api/v1/resolution/merge", {"canonical_entity_id": db_id, "merged_entity_id": api_id}),
                ("GET", "/api/v1/audit-logs", None),
                ("POST", "/api/v1/sso/providers", {"protocol": "oidc", "name": "blocked", "issuer": OIDC_ISSUER}),
            ]:
                assert http_json(method, f"{API_BASE}{path}", payload=body, headers=vw_headers)[0] == 403

            adm_headers = {"Authorization": f"Bearer {admin_jwt}"}
            assert http_json("POST", f"{API_BASE}/api/v1/sso/providers", payload={"protocol": "saml", "name": f"saml-e2e-{run_id}", "issuer": OIDC_ISSUER, "audience": "https://zenvora.local/sso", "saml_cert_pem": cert_pem}, headers=adm_headers)[0] == 200

            valid_saml = build_signed_saml_b64(private_key, tenant_id=TENANT_A, role="operator")
            saml_ctx = verify_saml_assertion(valid_saml, cert_pem=cert_pem, expected_audience="https://zenvora.local/sso")
            assert str(saml_ctx.tenant_id) == TENANT_A and saml_ctx.role == "operator"
            tampered_saml = build_signed_saml_b64(private_key, tenant_id=TENANT_A, role="operator", tamper_after_sign=True)
            try:
                verify_saml_assertion(tampered_saml, cert_pem=cert_pem, expected_audience="https://zenvora.local/sso")
                raise AssertionError("Tampered SAML accepted")
            except SamlValidationError:
                pass

            aud_headers = {"Authorization": f"Bearer {auditor_jwt}"}
            code, audit_resp = http_json("GET", f"{API_BASE}/api/v1/audit-logs?limit=50", headers=aud_headers)
            assert code == 200 and len(audit_resp["items"]) >= 1
            first_audit_id = audit_resp["items"][0]["id"]
            with psycopg.connect(PG_MIGRATE_DSN) as mconn:
                with mconn.cursor() as mcur:
                    for sql_stmt in ("UPDATE audit_logs SET action = 'tampered' WHERE id = %s", "DELETE FROM audit_logs WHERE id = %s"):
                        try:
                            mcur.execute(sql_stmt, (first_audit_id,))
                            raise AssertionError("Expected immutability error")
                        except psycopg.Error:
                            mconn.rollback()

            tb_headers = {"Authorization": f"Bearer {tenant_b_jwt}"}
            assert http_json("GET", f"{API_BASE}/api/v1/incidents/{incident_id}/rca", headers=tb_headers)[0] == 404
            code, tb_audit = http_json("GET", f"{API_BASE}/api/v1/audit-logs", headers=tb_headers)
            assert code == 200 and len(tb_audit["items"]) == 0
            print("[phase5-e2e] All Phase 5 AI/Connectors/RBAC/SAML/RLS assertions PASSED")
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
EOF

trap 'rm -f "$E2E_SCRIPT"' EXIT
echo "[phase5] 3. Running Phase 5 offline E2E verification suite..."
PYTHONPATH="$ROOT_DIR:$ROOT_DIR/api" ZENVORA_REPO_ROOT="$ROOT_DIR" ZENVORA_PHASE5_LOG_DIR="$LOG_DIR" "$PY_BIN" "$E2E_SCRIPT"
echo "[phase5] PHASE 5 AI, CONNECTORS, ENTITY RESOLUTION & ENTERPRISE SECURITY GATE PASSED"

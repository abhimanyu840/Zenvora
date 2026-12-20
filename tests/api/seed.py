"""Deterministic, idempotent API E2E seed script for Zenvora.

Provisions:
- Tenant A (11111111-1111-1111-1111-111111111111) and Tenant B (22222222-2222-2222-2222-222222222222)
- 4 RBAC roles per tenant: admin, operator, auditor, viewer
- Deterministic SHA-256 Bearer API tokens for every role in both tenants
- Local RS256 OIDC issuer keypair + JWKS stored in sso_providers (air-gap safe)
- Baseline Postgres topology entities & ClickHouse metric/log samples for both tenants

Outputs JSON credentials to stdout and optionally writes a Postman/dotenv file.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import NAMESPACE_URL, UUID, uuid5

import clickhouse_connect
import psycopg
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

TENANT_A_ID = UUID("11111111-1111-1111-1111-111111111111")
TENANT_B_ID = UUID("22222222-2222-2222-2222-222222222222")
ROLES = ("admin", "operator", "auditor", "viewer")

DEFAULT_PG_MIGRATOR_DSN = os.getenv(
    "ZENVORA_PG_MIGRATOR_DSN",
    "postgresql://zenvora_migrator:dev_migrator_pw@127.0.0.1:5432/zenvora",
)
DEFAULT_CH_HOST = os.getenv("ZENVORA_CH_HOST", "127.0.0.1")
DEFAULT_CH_PORT = int(os.getenv("ZENVORA_CH_PORT", "8123"))
DEFAULT_CH_USER = os.getenv("ZENVORA_CH_USER", "default")
DEFAULT_CH_PASSWORD = os.getenv("ZENVORA_CH_PASSWORD", "dev_ch_pw")
DEFAULT_CH_DB = os.getenv("ZENVORA_CH_DB", "zenvora")


def _det_uuid(key: str) -> UUID:
    return uuid5(NAMESPACE_URL, f"zenvora-e2e:{key}")


def _b64url_uint(val: int) -> str:
    raw = val.to_bytes((val.bit_length() + 7) // 8, "big")
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _generate_oidc_material(out_dir: Path) -> tuple[str, dict]:
    key_path = out_dir / "oidc_test_private.pem"
    if key_path.exists():
        private_key = serialization.load_pem_private_key(key_path.read_bytes(), password=None)
    else:
        private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        pem = private_key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.NoEncryption(),
        )
        key_path.write_bytes(pem)

    pub_nums = private_key.public_key().public_numbers()
    jwks = {
        "keys": [
            {
                "kty": "RSA",
                "use": "sig",
                "alg": "RS256",
                "kid": "hb-e2e-rsa-1",
                "n": _b64url_uint(pub_nums.n),
                "e": _b64url_uint(pub_nums.e),
            }
        ]
    }
    (out_dir / "oidc_jwks.json").write_text(json.dumps(jwks, indent=2), encoding="utf-8")
    return str(key_path), jwks


def seed_postgres(pg_dsn: str, jwks: dict, run_salt: str) -> dict:
    tenants = {
        "tenantA": {"id": TENANT_A_ID, "name": "E2E Tenant A", "slug": "e2e-tenant-a"},
        "tenantB": {"id": TENANT_B_ID, "name": "E2E Tenant B", "slug": "e2e-tenant-b"},
    }
    tokens: dict[str, dict[str, str]] = {"tenantA": {}, "tenantB": {}}

    with psycopg.connect(pg_dsn) as conn:
        with conn.cursor() as cur:
            for tkey, tinfo in tenants.items():
                tid = tinfo["id"]
                cur.execute(
                    """
                    INSERT INTO tenants (id, name, slug)
                    VALUES (%s, %s, %s)
                    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, slug = EXCLUDED.slug
                    """,
                    (str(tid), tinfo["name"], tinfo["slug"]),
                )
                cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tid),))

                for role in ROLES:
                    role_id = _det_uuid(f"{tkey}:role:{role}")
                    cur.execute(
                        """
                        INSERT INTO roles (id, tenant_id, name, permissions)
                        VALUES (%s, %s, %s, '[]'::jsonb)
                        ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name
                        """,
                        (str(role_id), str(tid), role),
                    )
                    raw_token = f"hb_e2e_{tkey}_{role}_{run_salt}"
                    token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
                    token_id = _det_uuid(f"{tkey}:token:{role}")
                    cur.execute(
                        """
                        INSERT INTO api_tokens (id, tenant_id, name, token_hash, token_prefix, role_id)
                        VALUES (%s, %s, %s, %s, %s, %s)
                        ON CONFLICT (id) DO UPDATE
                        SET token_hash = EXCLUDED.token_hash, token_prefix = EXCLUDED.token_prefix, role_id = EXCLUDED.role_id
                        """,
                        (str(token_id), str(tid), f"e2e-{role}", token_hash, raw_token[:12], str(role_id)),
                    )
                    tokens[tkey][role] = raw_token

                # Local OIDC provider per tenant (air-gap safe, inline jwks_json)
                sso_id = _det_uuid(f"{tkey}:sso:oidc")
                cur.execute(
                    """
                    INSERT INTO sso_providers (
                        id, tenant_id, protocol, name, issuer, audience, jwks_json, role_claim, tenant_claim, enabled
                    )
                    VALUES (%s, %s, 'oidc', %s, %s, %s, %s::jsonb, 'roles', 'tenant_id', true)
                    ON CONFLICT (id) DO UPDATE
                    SET jwks_json = EXCLUDED.jwks_json, enabled = true
                    """,
                    (
                        str(sso_id),
                        str(tid),
                        f"e2e-local-oidc-{tkey}",
                        "https://e2e-oidc.local",
                        "zenvora-api",
                        json.dumps(jwks),
                    ),
                )

                # Baseline topology entities (2 nodes + 1 edge per tenant)
                host_ent = _det_uuid(f"{tkey}:entity:host-01")
                svc_ent = _det_uuid(f"{tkey}:entity:svc-01")
                cur.execute(
                    """
                    INSERT INTO entities (id, tenant_id, entity_type, external_id, name, attributes)
                    VALUES
                      (%s, %s, 'host', %s, %s, %s::jsonb),
                      (%s, %s, 'service', %s, %s, %s::jsonb)
                    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, last_seen_at = now()
                    """,
                    (
                        str(host_ent),
                        str(tid),
                        f"{tkey}-host-01",
                        f"{tkey}-host-01",
                        json.dumps({"ip": "10.10.0.10" if tkey == "tenantA" else "10.20.0.10"}),
                        str(svc_ent),
                        str(tid),
                        f"{tkey}-svc-01",
                        f"{tkey}-svc-01",
                        json.dumps({"tier": "api"}),
                    ),
                )
                edge_id = _det_uuid(f"{tkey}:edge:01")
                cur.execute(
                    """
                    INSERT INTO entity_relationships (id, tenant_id, source_entity_id, target_entity_id, relationship_type, confidence, source)
                    VALUES (%s, %s, %s, %s, 'runs_on', 1.0, 'e2e-seed')
                    ON CONFLICT (id) DO NOTHING
                    """,
                    (str(edge_id), str(tid), str(svc_ent), str(host_ent)),
                )
        conn.commit()
    return tokens


def seed_clickhouse(host: str, port: int, user: str, password: str, database: str) -> None:
    client = clickhouse_connect.get_client(
        host=host, port=port, username=user, password=password, database=database
    )
    now = datetime.now(UTC)
    series_rows = []
    sample_rows = []
    log_rows = []
    for tkey, tid in (("tenantA", str(TENANT_A_ID)), ("tenantB", str(TENANT_B_ID))):
        host_id = f"{tkey}-host-01"
        cpu_sid = str(_det_uuid(f"{tkey}:series:cpu"))
        req_sid = str(_det_uuid(f"{tkey}:series:http"))
        series_rows.append(
            [tid, cpu_sid, host_id, "cpu.usage_pct", "percent", "gauge", {"env": "e2e", "tenant": tkey}, now]
        )
        series_rows.append(
            [tid, req_sid, host_id, "http_requests_total", "1", "counter", {"env": "e2e", "code": "200"}, now]
        )
        for i in range(5):
            ts = now - timedelta(minutes=i * 2)
            sample_rows.append(
                [tid, cpu_sid, ts, 35.0 + i * 2.5 if tkey == "tenantA" else 65.0 + i * 1.5, 0]
            )
            sample_rows.append([tid, req_sid, ts, float(100 + (5 - i) * 20), 100 + (5 - i) * 20])
        log_rows.append(
            [tid, host_id, now - timedelta(minutes=1), "INFO", "e2e-api", f"E2E seed log line for {tkey}", {"env": "e2e"}]
        )

    client.insert(
        "metrics_series",
        series_rows,
        column_names=["tenant_id", "series_id", "host_id", "metric_name", "unit", "kind", "labels", "updated_at"],
    )
    client.insert(
        "metrics_samples",
        sample_rows,
        column_names=["tenant_id", "series_id", "timestamp", "value", "counter_value"],
    )
    client.insert(
        "logs",
        log_rows,
        column_names=["tenant_id", "host_id", "timestamp", "severity", "source", "body", "attributes"],
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Seed Zenvora E2E test data")
    parser.add_argument("--pg-dsn", default=DEFAULT_PG_MIGRATOR_DSN)
    parser.add_argument("--salt", default=os.getenv("ZENVORA_E2E_SALT", "localdev"))
    parser.add_argument(
        "--out-dir",
        default="ai-workspace/e2e-seed",
        help="Directory for generated OIDC keypair and local env output (gitignored)",
    )
    args = parser.parse_args()

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    key_path, jwks = _generate_oidc_material(out_dir)
    tokens = seed_postgres(args.pg_dsn, jwks, args.salt)
    seed_clickhouse(
        DEFAULT_CH_HOST, DEFAULT_CH_PORT, DEFAULT_CH_USER, DEFAULT_CH_PASSWORD, DEFAULT_CH_DB
    )

    summary = {
        "tenantA_id": str(TENANT_A_ID),
        "tenantB_id": str(TENANT_B_ID),
        "tokens": tokens,
        "oidc_private_key_path": key_path,
        "oidc_issuer": "https://e2e-oidc.local",
        "oidc_audience": "zenvora-api",
    }
    (out_dir / "seed_output.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()

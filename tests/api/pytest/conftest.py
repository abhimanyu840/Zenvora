"""Shared fixtures for Zenvora end-to-end API pytest suites."""

from __future__ import annotations

import json
import os
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import clickhouse_connect
import httpx
import jwt
import psycopg
import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
SEED_OUTPUT_PATH = Path(
    os.getenv("ZENVORA_SEED_JSON", REPO_ROOT / "ai-workspace" / "e2e-seed" / "seed_output.json")
)
PG_DSN = os.getenv(
    "ZENVORA_PG_MIGRATOR_DSN",
    "postgresql://zenvora_migrator:dev_migrator_pw@127.0.0.1:5432/zenvora",
)
CH_HOST = os.getenv("ZENVORA_CH_HOST", "127.0.0.1")
CH_PORT = int(os.getenv("ZENVORA_CH_PORT", "8123"))
CH_USER = os.getenv("ZENVORA_CH_USER", "default")
CH_PASSWORD = os.getenv("ZENVORA_CH_PASSWORD", "dev_ch_pw")
CH_DB = os.getenv("ZENVORA_CH_DB", "zenvora")


@pytest.fixture(scope="session")
def api_base_url() -> str:
    return os.getenv("ZENVORA_API_URL", "http://127.0.0.1:8000").rstrip("/")


@pytest.fixture(scope="session")
def gateway_http_url() -> str:
    return os.getenv("ZENVORA_GATEWAY_HTTP_URL", "http://127.0.0.1:4318").rstrip("/")


@pytest.fixture(scope="session")
def seed_data() -> dict[str, Any]:
    if not SEED_OUTPUT_PATH.exists():
        pytest.fail(
            f"Seed output not found at {SEED_OUTPUT_PATH}. Run 'python tests/api/seed.py' first."
        )
    return json.loads(SEED_OUTPUT_PATH.read_text(encoding="utf-8"))


@pytest.fixture(scope="session")
def tenant_a_id(seed_data: dict[str, Any]) -> str:
    return seed_data["tenantA_id"]


@pytest.fixture(scope="session")
def tenant_b_id(seed_data: dict[str, Any]) -> str:
    return seed_data["tenantB_id"]


@pytest.fixture(scope="session")
def tokens_a(seed_data: dict[str, Any]) -> dict[str, str]:
    return seed_data["tokens"]["tenantA"]


@pytest.fixture(scope="session")
def tokens_b(seed_data: dict[str, Any]) -> dict[str, str]:
    return seed_data["tokens"]["tenantB"]


@pytest.fixture(scope="session")
def oidc_private_pem(seed_data: dict[str, Any]) -> bytes:
    key_path = Path(seed_data["oidc_private_key_path"])
    if not key_path.is_absolute():
        key_path = REPO_ROOT / key_path
    return key_path.read_bytes()


def mint_oidc_jwt(
    private_pem: bytes,
    *,
    tenant_id: str,
    role: str = "admin",
    issuer: str = "https://e2e-oidc.local",
    audience: str = "zenvora-api",
    kid: str = "hb-e2e-rsa-1",
    alg: str = "RS256",
    exp_delta_seconds: int = 300,
    include_exp: bool = True,
) -> str:
    now = datetime.now(UTC)
    payload: dict[str, Any] = {
        "sub": f"e2e-user-{role}",
        "iss": issuer,
        "aud": audience,
        "tenant_id": tenant_id,
        "roles": [role],
        "iat": int(now.timestamp()),
    }
    if include_exp:
        payload["exp"] = int((now + timedelta(seconds=exp_delta_seconds)).timestamp())
    return jwt.encode(payload, private_pem, algorithm=alg, headers={"kid": kid})


@pytest.fixture(scope="session")
def http_client() -> httpx.Client:
    with httpx.Client(timeout=10.0) as client:
        yield client


@pytest.fixture(scope="session")
def pg_conn() -> psycopg.Connection[Any]:
    with psycopg.connect(PG_DSN) as conn:
        yield conn


@pytest.fixture(scope="session")
def ch_client() -> Any:
    return clickhouse_connect.get_client(
        host=CH_HOST, port=CH_PORT, username=CH_USER, password=CH_PASSWORD, database=CH_DB
    )


def unique_suffix() -> str:
    return uuid.uuid4().hex[:8]

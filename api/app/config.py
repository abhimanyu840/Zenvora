"""Environment-driven configuration for the Zenvora control-plane API."""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlparse

VALID_DEPLOYMENT_PROFILES: tuple[str, ...] = ("lite", "standard", "distributed")


def _parse_deployment_profile(raw: str | None) -> str:
    if raw is None:
        return "standard"
    normalized = raw.strip().lower()
    if not normalized:
        return "standard"
    if normalized not in VALID_DEPLOYMENT_PROFILES:
        allowed = ", ".join(VALID_DEPLOYMENT_PROFILES)
        raise ValueError(
            f"Invalid ZENVORA_DEPLOYMENT_PROFILE {raw!r}; expected one of: {allowed}"
        )
    return normalized


def profile_capabilities(profile: str) -> dict[str, Any]:
    """Return static capability flags and topology limits for a deployment profile.

    max_hosts and max_metrics_per_sec reflect the profile contract; max_active_series
    values are conservative assumed defaults proportional to host count.
    """
    normalized = _parse_deployment_profile(profile)
    if normalized == "lite":
        return {
            "profile": "lite",
            "capabilities": {
                "kafka_streaming": False,
                "local_wal_spool": True,
                "flows_ingest": False,
                "multi_node_ha": False,
                "ai_enabled": True,
            },
            "topology_limits": {
                "max_hosts": 100,
                "max_metrics_per_sec": 10_000,
                "max_active_series": 50_000,
            },
        }
    if normalized == "distributed":
        return {
            "profile": "distributed",
            "capabilities": {
                "kafka_streaming": True,
                "local_wal_spool": False,
                "flows_ingest": True,
                "multi_node_ha": True,
                "ai_enabled": True,
            },
            "topology_limits": {
                "max_hosts": 10_000,
                "max_metrics_per_sec": 500_000,
                "max_active_series": 2_000_000,
            },
        }
    return {
        "profile": "standard",
        "capabilities": {
            "kafka_streaming": True,
            "local_wal_spool": False,
            "flows_ingest": True,
            "multi_node_ha": False,
            "ai_enabled": True,
        },
        "topology_limits": {
            "max_hosts": 2_500,
            "max_metrics_per_sec": 100_000,
            "max_active_series": 500_000,
        },
    }


def _parse_csv(raw: str) -> list[str]:
    return [item.strip() for item in raw.split(",") if item.strip()]


def _parse_open_box_mode(raw: str | None) -> str:
    normalized = (raw or "off").strip().lower()
    if normalized in {"off", "shadow", "active"}:
        return normalized
    return "off"


def _parse_valkey_endpoint() -> tuple[str, int, str]:
    raw_url = os.environ.get("ZENVORA_VALKEY_URL", "").strip()
    default_host = os.environ.get("ZENVORA_VALKEY_HOST", "127.0.0.1").strip() or "127.0.0.1"
    default_port = int(os.environ.get("ZENVORA_VALKEY_PORT", "6379"))
    env_password = os.environ.get("ZENVORA_VALKEY_PASSWORD", "").strip()
    if raw_url:
        parsed = urlparse(raw_url if "://" in raw_url else f"redis://{raw_url}")
        host = parsed.hostname or default_host
        port = parsed.port or default_port
        password = parsed.password if parsed.password is not None else env_password
        return host, port, password
    return default_host, default_port, env_password


@dataclass(frozen=True)
class Settings:
    pg_app_dsn: str
    ch_host: str
    ch_port: int
    ch_user: str
    ch_password: str
    ch_db: str
    cors_origins: list[str]
    valkey_host: str = "127.0.0.1"
    valkey_port: int = 6379
    valkey_password: str = ""
    sse_poll_interval_seconds: float = 1.5
    gateway_live_url: str = "http://127.0.0.1:4318"
    gateway_live_internal_key: str = ""
    ai_provider: str = "disabled"
    ai_base_url: str = ""
    ai_model: str = ""
    oidc_issuer: str = ""
    oidc_audience: str = ""
    oidc_jwks_url: str = ""
    allow_private_sso_urls: bool = False
    saml_enabled: bool = False
    sandbox_mode: bool = False
    license_hmac_secret: str = ""
    offline_update_manifest_path: str = ""
    platform_tenant_id: str = "00000000-0000-0000-0000-000000000001"
    open_box_correlation_mode: str = "off"
    deployment_profile: str = "standard"
    enroll_ca_cert_path: str = ""
    enroll_ca_key_path: str = ""
    enroll_trust_ca_cert_path: str = ""
    enroll_leaf_days: int = 90
    public_base_url: str = ""
    gateway_mtls_url: str = ""
    agent_dist_dir: str = ""

    @classmethod
    def from_env(cls) -> Settings:
        valkey_host, valkey_port, valkey_password = _parse_valkey_endpoint()
        return cls(
            pg_app_dsn=os.environ.get(
                "ZENVORA_PG_APP_DSN",
                "postgresql://zenvora_app:dev_app_pw@127.0.0.1:5432/zenvora",
            ),
            ch_host=os.environ.get("ZENVORA_CH_HOST", "127.0.0.1"),
            ch_port=int(os.environ.get("ZENVORA_CH_PORT", "8123")),
            ch_user=os.environ.get("ZENVORA_CH_USER", "default"),
            ch_password=os.environ.get("ZENVORA_CH_PASSWORD", "dev_ch_pw"),
            ch_db=os.environ.get("ZENVORA_CH_DB", "zenvora"),
            valkey_host=valkey_host,
            valkey_port=valkey_port,
            valkey_password=valkey_password,
            cors_origins=_parse_csv(
                os.environ.get(
                    "ZENVORA_CORS_ORIGINS",
                    "http://localhost:5173,http://127.0.0.1:5173",
                )
            ),
            sse_poll_interval_seconds=float(
                os.environ.get("ZENVORA_SSE_POLL_INTERVAL", "1.5")
            ),
            gateway_live_url=os.environ.get(
                "ZENVORA_GATEWAY_LIVE_URL", "http://127.0.0.1:4318"
            ).rstrip("/"),
            gateway_live_internal_key=os.environ.get("ZENVORA_LIVE_INTERNAL_KEY", ""),
            ai_provider=os.environ.get("ZENVORA_AI_PROVIDER", "disabled"),
            ai_base_url=os.environ.get("ZENVORA_AI_BASE_URL", ""),
            ai_model=os.environ.get("ZENVORA_AI_MODEL", ""),
            oidc_issuer=os.environ.get("ZENVORA_OIDC_ISSUER", ""),
            oidc_audience=os.environ.get("ZENVORA_OIDC_AUDIENCE", ""),
            oidc_jwks_url=os.environ.get("ZENVORA_OIDC_JWKS_URL", ""),
            allow_private_sso_urls=os.environ.get(
                "ZENVORA_ALLOW_PRIVATE_SSO_URLS", "false"
            ).lower()
            in {"1", "true", "yes"},
            saml_enabled=os.environ.get(
                "ZENVORA_SAML_ENABLED", "false"
            ).lower()
            in {"1", "true", "yes"},
            sandbox_mode=os.environ.get(
                "ZENVORA_SANDBOX_MODE", "false"
            ).lower()
            in {"1", "true", "yes"},
            license_hmac_secret=os.environ.get("ZENVORA_LICENSE_HMAC_SECRET", ""),
            offline_update_manifest_path=os.environ.get(
                "ZENVORA_OFFLINE_UPDATE_MANIFEST", ""
            ),
            platform_tenant_id=os.environ.get(
                "ZENVORA_PLATFORM_TENANT_ID",
                "00000000-0000-0000-0000-000000000001",
            ),
            open_box_correlation_mode=_parse_open_box_mode(
                os.environ.get("ZENVORA_OPEN_BOX_CORRELATION_MODE", "off")
            ),
            deployment_profile=_parse_deployment_profile(
                os.environ.get("ZENVORA_DEPLOYMENT_PROFILE")
            ),
            enroll_ca_cert_path=os.environ.get("ZENVORA_ENROLL_CA_CERT", "").strip(),
            enroll_ca_key_path=os.environ.get("ZENVORA_ENROLL_CA_KEY", "").strip(),
            enroll_trust_ca_cert_path=os.environ.get(
                "ZENVORA_ENROLL_TRUST_CA_CERT", ""
            ).strip(),
            enroll_leaf_days=max(
                1, min(365, int(os.environ.get("ZENVORA_ENROLL_LEAF_DAYS", "90")))
            ),
            public_base_url=os.environ.get("ZENVORA_PUBLIC_BASE_URL", "").strip().rstrip("/"),
            gateway_mtls_url=os.environ.get("ZENVORA_GATEWAY_MTLS_URL", "").strip().rstrip("/"),
            agent_dist_dir=os.environ.get("ZENVORA_AGENT_DIST_DIR", "").strip(),
        )


def get_settings() -> Settings:
    return Settings.from_env()

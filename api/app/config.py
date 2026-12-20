"""Environment-driven configuration for the Zenvora control-plane API."""

from __future__ import annotations

import os
from dataclasses import dataclass
from urllib.parse import urlparse


def _parse_csv(raw: str) -> list[str]:
    return [item.strip() for item in raw.split(",") if item.strip()]


def _parse_open_box_mode(raw: str | None) -> str:
    normalized = (raw or "off").strip().lower()
    if normalized in {"off", "shadow", "active"}:
        return normalized
    return "off"


def _parse_valkey_endpoint() -> tuple[str, int]:
    raw_url = os.environ.get("ZENVORA_VALKEY_URL", "").strip()
    default_host = os.environ.get("ZENVORA_VALKEY_HOST", "127.0.0.1").strip() or "127.0.0.1"
    default_port = int(os.environ.get("ZENVORA_VALKEY_PORT", "6379"))
    if raw_url:
        parsed = urlparse(raw_url if "://" in raw_url else f"redis://{raw_url}")
        host = parsed.hostname or default_host
        port = parsed.port or default_port
        return host, port
    return default_host, default_port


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

    @classmethod
    def from_env(cls) -> Settings:
        valkey_host, valkey_port = _parse_valkey_endpoint()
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
        )


def get_settings() -> Settings:
    return Settings.from_env()

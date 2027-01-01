"""Shared pointer-only secret reference validation helpers.

Ensures configuration records store Vault or environment variable pointers
(``vault://<path>``, ``<mount>/<key>``, or ``env:ZENVORA_*``) rather than
inline credentials or secrets.
"""

from __future__ import annotations

import asyncio
import os
import re

import httpx

_ENV_SECRET_REF_RE = re.compile(r"^env:ZENVORA_[A-Z0-9_]+$")
_VAULT_KEY_SEGMENT_RE = re.compile(r"^[A-Za-z0-9._-]+(#[A-Za-z0-9._-]+)?$")
_JWT_LIKE_RE = re.compile(r"^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$")
_DEFAULT_VAULT_FIELDS = ("secret", "token", "api_token", "value", "password")


class SecretResolutionError(RuntimeError):
    """Raised when resolving an env or Vault secret_ref fails.

    Error messages must never include secret values or VAULT_TOKEN.
    """


def validate_secret_ref(raw_value: str) -> str:
    """Validate pointer-only secret_ref (vault://<path>, <mount>/<key>, or env:ZENVORA_*)."""
    if raw_value is None:
        return ""
    val = raw_value.strip()
    if val == "":
        return ""
    if len(val) > 256:
        raise ValueError("secret_ref must be at most 256 characters")
    if any(ch.isspace() for ch in val):
        raise ValueError("secret_ref must not contain whitespace")
    if "\\" in val or "@" in val:
        raise ValueError(
            "secret_ref must be a Vault/env pointer, not a URL or path with backslashes"
        )

    lowered = val.lower()
    if (
        "-----begin" in lowered
        or lowered.startswith(("bearer ", "sk-", "ghp_", "akia"))
        or "password=" in lowered
        or "secret=" in lowered
        or "api_key=" in lowered
        or _JWT_LIKE_RE.match(val)
    ):
        raise ValueError("secret_ref must be a Vault/env pointer, not an inline secret")

    if val.startswith("env:"):
        if not _ENV_SECRET_REF_RE.match(val):
            raise ValueError("env secret_ref must match env:ZENVORA_[A-Z0-9_]+")
        return val

    vault_path = val
    if "://" in val:
        if not val.startswith("vault://"):
            raise ValueError("secret_ref URL scheme must be vault://")
        vault_path = val[len("vault://") :]

    if vault_path.startswith("/") or vault_path.endswith("/"):
        raise ValueError("Vault secret_ref must not have leading/trailing '/'")

    segments = vault_path.split("/")
    if len(segments) < 2:
        raise ValueError("Vault secret_ref must be a path like vault://kv/<path> or <mount>/<key>")
    for seg in segments:
        if seg in ("", ".", "..") or not _VAULT_KEY_SEGMENT_RE.match(seg):
            raise ValueError("Vault secret_ref contains invalid or traversal path segment")
    return val


# [HUMAN REVIEW] Shared runtime secret_ref resolver (env:ZENVORA_* and Vault KV v1/v2).
# Requires human security review before merge (AGENTS.md security gate).
def resolve_secret_value(secret_ref: str) -> str:
    """Resolve a validated env:ZENVORA_* or Vault KV secret_ref without logging secrets."""
    cleaned = validate_secret_ref(secret_ref)
    if not cleaned:
        raise ValueError("Empty secret_ref")

    if cleaned.startswith("env:"):
        env_key = cleaned[len("env:") :]
        secret_val = os.environ.get(env_key, "").strip()
        if not secret_val:
            raise SecretResolutionError("Configured environment secret is missing")
        return secret_val

    vault_addr = os.environ.get("VAULT_ADDR", "").strip().rstrip("/")
    vault_token = os.environ.get("VAULT_TOKEN", "").strip()
    if not vault_addr or not vault_token:
        raise SecretResolutionError("Vault configuration missing for secret_ref resolution")

    vault_path = cleaned[len("vault://") :] if cleaned.startswith("vault://") else cleaned
    field_name: str | None = None
    if "#" in vault_path:
        vault_path, field_name = vault_path.split("#", 1)

    try:
        resp = httpx.get(
            f"{vault_addr}/v1/{vault_path}",
            headers={"X-Vault-Token": vault_token},
            timeout=3.0,
        )
        resp.raise_for_status()
        body = resp.json()
    except httpx.HTTPStatusError as exc:
        raise SecretResolutionError(
            f"Vault secret lookup failed with HTTP {exc.response.status_code}"
        ) from None
    except httpx.HTTPError:
        raise SecretResolutionError("Vault secret lookup transport failure") from None
    except ValueError:
        raise SecretResolutionError("Invalid JSON response from Vault") from None

    data = body.get("data", {}) if isinstance(body, dict) else {}
    if isinstance(data, dict) and isinstance(data.get("data"), dict):
        data = data["data"]
    if not isinstance(data, dict):
        raise SecretResolutionError("Invalid Vault KV response structure")

    if field_name:
        val = data.get(field_name)
        if not isinstance(val, str) or not val:
            raise SecretResolutionError("Requested field missing in Vault secret")
        return val

    for candidate in _DEFAULT_VAULT_FIELDS:
        val = data.get(candidate)
        if isinstance(val, str) and val:
            return val
    if len(data) == 1:
        only_val = next(iter(data.values()))
        if isinstance(only_val, str) and only_val:
            return only_val
    raise SecretResolutionError("Unable to extract secret field from Vault response")


async def resolve_secret_value_async(secret_ref: str) -> str:
    """Resolve a secret_ref on a worker thread so event loops are not blocked."""
    return await asyncio.to_thread(resolve_secret_value, secret_ref)

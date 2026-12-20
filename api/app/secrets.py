"""Shared pointer-only secret reference validation helpers.

Ensures configuration records store Vault or environment variable pointers
(``vault://<path>``, ``<mount>/<key>``, or ``env:ZENVORA_*``) rather than
inline credentials or secrets.
"""

from __future__ import annotations

import re

_ENV_SECRET_REF_RE = re.compile(r"^env:ZENVORA_[A-Z0-9_]+$")
_VAULT_KEY_SEGMENT_RE = re.compile(r"^[A-Za-z0-9._-]+(#[A-Za-z0-9._-]+)?$")
_JWT_LIKE_RE = re.compile(r"^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$")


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

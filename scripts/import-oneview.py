#!/usr/bin/env python3
"""Import OneView devices.json / site entries into normalized Zenvora storage_sources.

Stdlib-only CLI (ST-19):
- Defaults to --dry-run (prints normalized JSON to stdout, never writes --output).
- Emits relative secret_ref paths ("storage/<site>/<slug>") without tenants/<tenant_id>/ prefix.
- Strips and warns on any plaintext secret keys; zero secret values ever appear in output.
- Upgrades verify=False / insecure flags to tls_mode="verify" with a warning.
- Validates URL schemes, required site fields, and duplicate (site, external_id) pairs.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any
from urllib.parse import urlparse, urlunparse

PACK_ID = "hitachi-configuration-manager"
DEFAULT_SOURCE_LEVEL = "manager"
DEFAULT_AUTH_TYPE = "session_login"

VALID_SOURCE_LEVELS = {"array", "manager"}
VALID_AUTH_TYPES = {
    "basic",
    "session_login",
    "oauth2_client_credentials",
    "bearer_static",
    "client_cert",
    "none",
}
VALID_URL_SCHEMES = {"https", "http"}

SECRET_KEYS = frozenset(
    {
        "password",
        "passwd",
        "pass",
        "token",
        "access_token",
        "refresh_token",
        "secret",
        "api_key",
        "apikey",
        "access_key",
        "secret_key",
        "client_secret",
        "credentials",
        "auth_header",
        "authorization",
        "private_key",
    }
)

_NON_SLUG_RE = re.compile(r"[^a-z0-9]+")


def slugify(value: str) -> str:
    """Convert an arbitrary identifier into a lowercase hyphenated slug."""
    cleaned = _NON_SLUG_RE.sub("-", value.strip().lower()).strip("-")
    return cleaned or "unknown"


def normalize_site_name(raw_site: Any) -> str:
    """Normalize a OneView site name (e.g. 'sify ' -> 'SIFY')."""
    if not isinstance(raw_site, str):
        return ""
    return raw_site.strip().upper()


def _is_secret_key(key: str) -> bool:
    lowered = key.strip().lower()
    if lowered in SECRET_KEYS:
        return True
    return any(
        marker in lowered
        for marker in ("password", "passwd", "secret", "api_key", "apikey", "token")
    )


def strip_secrets(
    obj: Any,
    *,
    context: str,
    warnings: list[str],
) -> Any:
    """Recursively remove plaintext secret keys from dicts/lists without logging values."""
    if isinstance(obj, dict):
        cleaned: dict[str, Any] = {}
        for k, v in obj.items():
            key_str = str(k)
            if _is_secret_key(key_str):
                warnings.append(
                    f"{context}: stripped plaintext secret key '{key_str}' (use secret_ref instead)"
                )
                continue
            cleaned[key_str] = strip_secrets(
                v, context=f"{context}.{key_str}", warnings=warnings
            )
        return cleaned
    if isinstance(obj, list):
        return [
            strip_secrets(item, context=f"{context}[{idx}]", warnings=warnings)
            for idx, item in enumerate(obj)
        ]
    return obj


def _validate_and_sanitize_url(
    raw_url: Any,
    *,
    context: str,
    warnings: list[str],
) -> tuple[str | None, str | None]:
    """Validate URL scheme/host and strip embedded userinfo credentials."""
    if not isinstance(raw_url, str) or not raw_url.strip():
        return None, f"{context}: missing endpoint URL"

    candidate = raw_url.strip()
    parsed = urlparse(candidate)
    if parsed.scheme.lower() not in VALID_URL_SCHEMES:
        return (
            None,
            f"{context}: invalid URL scheme '{parsed.scheme}' (must be http or https)",
        )
    if not parsed.hostname:
        return None, f"{context}: invalid URL '{candidate}' (missing host)"

    if parsed.username is not None or parsed.password is not None:
        warnings.append(
            f"{context}: stripped embedded credentials from endpoint URL (use secret_ref instead)"
        )
        host_port = parsed.hostname
        if ":" in host_port and not host_port.startswith("["):
            host_port = f"[{host_port}]"
        if parsed.port is not None:
            host_port = f"{host_port}:{parsed.port}"
        parsed = parsed._replace(netloc=host_port)

    return urlunparse(parsed), None


def _extract_entries(
    payload: Any,
) -> tuple[dict[str, dict[str, Any]], list[dict[str, Any]], list[str]]:
    """Extract site metadata and raw device entries from supported OneView JSON shapes."""
    site_meta: dict[str, dict[str, Any]] = {}
    devices: list[dict[str, Any]] = []
    errors: list[str] = []

    if isinstance(payload, list):
        for idx, item in enumerate(payload):
            if not isinstance(item, dict):
                errors.append(f"entry[{idx}]: expected JSON object")
                continue
            devices.append(item)
        return site_meta, devices, errors

    if not isinstance(payload, dict):
        errors.append("input root must be a JSON object or array")
        return site_meta, devices, errors

    raw_sites = payload.get("sites")
    if isinstance(raw_sites, list):
        for idx, s in enumerate(raw_sites):
            if isinstance(s, str):
                name = normalize_site_name(s)
                if name:
                    site_meta.setdefault(name, {"name": name})
            elif isinstance(s, dict):
                name = normalize_site_name(s.get("name") or s.get("site") or s.get("id"))
                if not name:
                    errors.append(f"sites[{idx}]: missing site name")
                    continue
                site_meta[name] = s
    elif isinstance(raw_sites, dict):
        for k, v in raw_sites.items():
            name = normalize_site_name(k)
            if not name:
                continue
            if isinstance(v, dict):
                site_meta[name] = v
            elif isinstance(v, list):
                site_meta.setdefault(name, {"name": name})
                for item in v:
                    if isinstance(item, dict):
                        merged = dict(item)
                        merged.setdefault("site", name)
                        devices.append(merged)
                    else:
                        errors.append(f"sites.{k}: expected device object")

    list_key = next(
        (k for k in ("devices", "arrays", "sources", "items") if k in payload),
        None,
    )
    if list_key is not None:
        raw_devices = payload[list_key]
        if not isinstance(raw_devices, list):
            errors.append(f"'{list_key}' must be a JSON array")
        else:
            for idx, item in enumerate(raw_devices):
                if not isinstance(item, dict):
                    errors.append(f"{list_key}[{idx}]: expected JSON object")
                    continue
                devices.append(item)
        return site_meta, devices, errors

    if raw_sites is None:
        # Support {"SIFY": [...], "CDVL": [...]} mapping shape.
        if payload and all(isinstance(v, list) for v in payload.values()):
            for k, v in payload.items():
                name = normalize_site_name(k)
                if not name:
                    errors.append("empty site key in top-level mapping")
                    continue
                site_meta.setdefault(name, {"name": name})
                for idx, item in enumerate(v):
                    if not isinstance(item, dict):
                        errors.append(f"{k}[{idx}]: expected JSON object")
                        continue
                    merged = dict(item)
                    merged.setdefault("site", name)
                    devices.append(merged)
            return site_meta, devices, errors
        errors.append(
            "input object must contain 'devices', 'arrays', 'sources', or site-to-devices lists"
        )

    return site_meta, devices, errors


def import_oneview(payload: Any, *, tenant_id: str) -> dict[str, Any]:
    """Parse and normalize OneView payload into Zenvora storage_sites & storage_sources."""
    warnings: list[str] = []
    errors: list[str] = []

    if not tenant_id or not tenant_id.strip():
        errors.append("--tenant-id must be non-empty")
        return {"sites": [], "sources": [], "warnings": warnings, "errors": errors}

    tenant_clean = tenant_id.strip()
    site_meta, raw_devices, extract_errors = _extract_entries(payload)
    errors.extend(extract_errors)

    sites_by_name: dict[str, dict[str, Any]] = {}
    for site_name, meta in site_meta.items():
        safe_meta = strip_secrets(
            meta, context=f"site[{site_name}]", warnings=warnings
        )
        raw_tags = safe_meta.get("tags") if isinstance(safe_meta.get("tags"), dict) else {}
        sites_by_name[site_name] = {
            "tenant_id": tenant_clean,
            "name": site_name,
            "slug": slugify(site_name),
            "region": str(safe_meta.get("region", "") or ""),
            "description": str(safe_meta.get("description", "") or ""),
            "tags": raw_tags,
        }

    sources: list[dict[str, Any]] = []
    seen_keys: set[tuple[str, str]] = set()

    for idx, raw_entry in enumerate(raw_devices):
        ctx = f"device[{idx}]"
        entry = strip_secrets(raw_entry, context=ctx, warnings=warnings)

        site_name = normalize_site_name(entry.get("site") or entry.get("site_name"))
        if not site_name:
            errors.append(f"{ctx}: missing required 'site' field")
            continue

        raw_ext_id = (
            entry.get("external_id")
            or entry.get("id")
            or entry.get("serial")
            or entry.get("name")
        )
        if not isinstance(raw_ext_id, str) or not raw_ext_id.strip():
            errors.append(f"{ctx}: missing device 'id' / 'external_id' / 'name'")
            continue
        external_id = raw_ext_id.strip()

        dedup_key = (site_name, external_id)
        if dedup_key in seen_keys:
            errors.append(
                f"{ctx}: duplicate (site={site_name!r}, external_id={external_id!r})"
            )
            continue
        seen_keys.add(dedup_key)

        raw_url = (
            entry.get("endpoint_url")
            or entry.get("url")
            or entry.get("base_url")
            or entry.get("host")
        )
        endpoint_url, url_err = _validate_and_sanitize_url(
            raw_url, context=f"{ctx}({site_name}/{external_id})", warnings=warnings
        )
        if url_err:
            errors.append(url_err)
            continue

        # Enforce tls_mode="verify"; never copy verify=False / insecure flags.
        verify_val = entry.get("verify")
        tls_verify_val = entry.get("tls_verify")
        insecure_val = entry.get("insecure")
        tls_mode_val = entry.get("tls_mode")
        if (
            verify_val is False
            or (isinstance(verify_val, str) and verify_val.strip().lower() == "false")
            or tls_verify_val is False
            or insecure_val is True
            or (isinstance(tls_mode_val, str) and "insecure" in tls_mode_val.lower())
        ):
            warnings.append(
                f"{ctx}({site_name}/{external_id}): upgraded verify=False/insecure to tls_mode='verify'"
            )

        source_level = str(entry.get("source_level") or DEFAULT_SOURCE_LEVEL).strip()
        if source_level not in VALID_SOURCE_LEVELS:
            errors.append(
                f"{ctx}({site_name}/{external_id}): invalid source_level '{source_level}'"
            )
            continue

        auth_type = str(entry.get("auth_type") or DEFAULT_AUTH_TYPE).strip()
        if auth_type not in VALID_AUTH_TYPES:
            errors.append(
                f"{ctx}({site_name}/{external_id}): invalid auth_type '{auth_type}'"
            )
            continue

        name = str(entry.get("name") or external_id).strip()
        site_slug = slugify(site_name)
        source_slug = slugify(external_id)
        secret_ref = f"storage/{site_slug}/{source_slug}"

        if site_name not in sites_by_name:
            sites_by_name[site_name] = {
                "tenant_id": tenant_clean,
                "name": site_name,
                "slug": site_slug,
                "region": "",
                "description": "",
                "tags": {},
            }

        safe_tags = dict(entry.get("tags")) if isinstance(entry.get("tags"), dict) else {}
        safe_tags.setdefault("imported_from", "oneview")

        sources.append(
            {
                "tenant_id": tenant_clean,
                "site": site_name,
                "external_id": external_id,
                "name": name,
                "pack_id": PACK_ID,
                "source_level": source_level,
                "endpoint_url": endpoint_url,
                "auth_type": auth_type,
                "secret_ref": secret_ref,
                "tls_mode": "verify",
                "enabled": bool(entry.get("enabled", True)),
                "tags": safe_tags,
            }
        )

    return {
        "sites": list(sites_by_name.values()),
        "sources": sources,
        "warnings": warnings,
        "errors": errors,
    }


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=(
            "Import OneView devices.json / site entries into normalized Zenvora "
            "storage_sources JSON records (dry-run by default)."
        )
    )
    parser.add_argument(
        "--input",
        required=True,
        type=Path,
        help="Path to OneView devices.json input file.",
    )
    parser.add_argument(
        "--tenant-id",
        required=True,
        help="Target Zenvora tenant UUID/identifier.",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Optional output JSON path (written only when --no-dry-run is set).",
    )
    parser.add_argument(
        "--dry-run",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Preview normalized output on stdout without writing --output (default: true).",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)

    if not args.input.is_file():
        print(f"ERROR: input file not found: {args.input}", file=sys.stderr)
        return 1

    try:
        payload = json.loads(args.input.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(f"ERROR: failed to read JSON input {args.input}: {exc}", file=sys.stderr)
        return 1

    result = import_oneview(payload, tenant_id=args.tenant_id)
    result["dry_run"] = bool(args.dry_run)

    for warning in result["warnings"]:
        print(f"WARNING: {warning}", file=sys.stderr)

    if result["errors"]:
        for err in result["errors"]:
            print(f"ERROR: {err}", file=sys.stderr)
        return 1

    rendered = json.dumps(result, indent=2) + "\n"
    sys.stdout.write(rendered)

    if not args.dry_run and args.output is not None:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(rendered, encoding="utf-8")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())

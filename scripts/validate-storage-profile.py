#!/usr/bin/env python3
"""Validate Zenvora declarative storage profile packs (zenvora/storage-profile/v1).

Uses Python stdlib + PyYAML (when installed; falls back to JSON for .json files) with zero
new dependencies. Enforces schema rules, budget ceilings, allowlist read safety, and
cross-checks every pipeline HTTP operation against the allowlist.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any

try:
    import yaml
except ImportError:  # pragma: no cover - fallback when PyYAML is unavailable
    yaml = None  # type: ignore[assignment]

API_VERSION = "zenvora/storage-profile/v1"

SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$")
STEP_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]*$")
PARAM_SEGMENT_RE = re.compile(r"^\{[^{}]+\}$")

VALID_SOURCE_LEVELS = {"array", "manager"}
VALID_STATUSES = {"experimental", "supported", "deprecated"}
VALID_AUTH_TYPES = {
    "none",
    "basic",
    "bearer_static",
    "session_login",
    "oauth2_client_credentials",
    "client_cert",
}
VALID_LOGIN_METHODS = {"GET", "POST"}
VALID_ALLOWLIST_METHODS = {"GET", "POST", "HEAD"}
VALID_PAGINATION_TYPES = {"none", "offset", "cursor", "next_link", "page_token"}
VALID_STEP_TYPES = {
    "request",
    "paginate",
    "foreach",
    "async_job",
    "join",
    "map",
    "derive",
    "emit",
}
VALID_EMIT_KINDS = {
    "array",
    "pool",
    "port",
    "access_group",
    "initiator",
    "volume",
    "mapping",
    "path",
    "metric",
    "health",
}

BUDGET_LIMITS: dict[str, tuple[int, int]] = {
    "max_calls": (1, 5000),
    "max_seconds": (1, 300),
    "max_fanout": (1, 128),
    "max_pages": (1, 100),
    "max_bytes": (1, 16_777_216),
}


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _path_matches(pattern: str, candidate: str) -> bool:
    """Return True if candidate path matches allowlist pattern.

    Any single path segment wrapped in `{...}` matches any non-empty segment,
    so `/ports/{item.portId}` matches `/ports/{port_id}`.
    """
    pat_parts = pattern.split("/")
    cand_parts = candidate.split("/")
    if len(pat_parts) != len(cand_parts):
        return False
    for pat_seg, cand_seg in zip(pat_parts, cand_parts):
        if pat_seg == cand_seg:
            continue
        if PARAM_SEGMENT_RE.match(pat_seg) and cand_seg:
            continue
        return False
    return True


def _is_allowlisted(
    allowlist_entries: list[tuple[str, str]], method: str, path: str
) -> bool:
    for allowed_method, allowed_path in allowlist_entries:
        if allowed_method == method and _path_matches(allowed_path, path):
            return True
    return False


def _validate_auth(auth: Any, errors: list[str]) -> None:
    if not isinstance(auth, dict):
        errors.append("auth: must be a mapping")
        return

    auth_type = auth.get("type")
    if auth_type not in VALID_AUTH_TYPES:
        errors.append(
            f"auth.type: invalid value {auth_type!r}; expected one of {sorted(VALID_AUTH_TYPES)}"
        )
        return

    if auth_type == "session_login":
        login = auth.get("login")
        if not isinstance(login, dict):
            errors.append("auth.login: required mapping when auth.type is 'session_login'")
        else:
            method = login.get("method")
            if method not in VALID_LOGIN_METHODS:
                errors.append(
                    f"auth.login.method: must be explicit 'GET' or 'POST', got {method!r}"
                )
            path = login.get("path")
            if not isinstance(path, str) or not path.startswith("/"):
                errors.append("auth.login.path: must be a string starting with '/'")

    if auth_type == "oauth2_client_credentials":
        oauth2 = auth.get("oauth2")
        if not isinstance(oauth2, dict):
            errors.append(
                "auth.oauth2: required mapping when auth.type is 'oauth2_client_credentials'"
            )
        else:
            if oauth2.get("method") != "POST":
                errors.append(
                    f"auth.oauth2.method: must be 'POST', got {oauth2.get('method')!r}"
                )
            token_path = oauth2.get("token_path")
            if not isinstance(token_path, str) or not token_path.startswith("/"):
                errors.append("auth.oauth2.token_path: must be a string starting with '/'")


def _validate_allowlist(
    allowlist: Any, errors: list[str]
) -> list[tuple[str, str]]:
    if not isinstance(allowlist, list) or len(allowlist) == 0:
        errors.append("allowlist: required non-empty list of read operations")
        return []

    valid_entries: list[tuple[str, str]] = []
    for idx, entry in enumerate(allowlist):
        prefix = f"allowlist[{idx}]"
        if not isinstance(entry, dict):
            errors.append(f"{prefix}: must be a mapping")
            continue

        method = entry.get("method")
        if method not in VALID_ALLOWLIST_METHODS:
            errors.append(
                f"{prefix}.method: invalid value {method!r}; expected one of {sorted(VALID_ALLOWLIST_METHODS)}"
            )

        path = entry.get("path")
        if not isinstance(path, str) or not path.startswith("/"):
            errors.append(f"{prefix}.path: must be a string starting with '/'")

        reads = entry.get("reads")
        if reads is not True:
            errors.append(
                f"{prefix}.reads: must be explicitly true (method={method!r}, path={path!r})"
            )

        if (
            method in VALID_ALLOWLIST_METHODS
            and isinstance(path, str)
            and path.startswith("/")
            and reads is True
        ):
            valid_entries.append((method, path))

    return valid_entries


def _validate_budgets(budgets: Any, errors: list[str]) -> None:
    if not isinstance(budgets, dict):
        errors.append("budgets: required mapping")
        return

    for key, (min_val, max_val) in BUDGET_LIMITS.items():
        if key not in budgets:
            errors.append(f"budgets.{key}: missing required integer ceiling (<= {max_val})")
            continue
        val = budgets[key]
        if not _is_int(val):
            errors.append(f"budgets.{key}: must be an integer, got {val!r}")
        elif val < min_val or val > max_val:
            errors.append(
                f"budgets.{key}: value {val} exceeds allowed range [{min_val}, {max_val}]"
            )


def _validate_pagination(pagination: Any, errors: list[str], prefix: str = "pagination") -> None:
    if not isinstance(pagination, dict):
        errors.append(f"{prefix}: must be a mapping")
        return

    pag_type = pagination.get("type")
    if pag_type not in VALID_PAGINATION_TYPES:
        errors.append(
            f"{prefix}.type: invalid value {pag_type!r}; expected one of {sorted(VALID_PAGINATION_TYPES)}"
        )

    if "max_pages" in pagination:
        mp = pagination["max_pages"]
        if not _is_int(mp) or mp < 1 or mp > BUDGET_LIMITS["max_pages"][1]:
            errors.append(
                f"{prefix}.max_pages: must be an integer in [1, {BUDGET_LIMITS['max_pages'][1]}], got {mp!r}"
            )


def _validate_request_ref(
    req: Any,
    allowlist_entries: list[tuple[str, str]],
    errors: list[str],
    prefix: str,
) -> None:
    if not isinstance(req, dict):
        errors.append(f"{prefix}: must be a mapping with method and path")
        return

    method = req.get("method")
    path = req.get("path")
    if method not in VALID_ALLOWLIST_METHODS:
        errors.append(
            f"{prefix}.method: invalid value {method!r}; expected one of {sorted(VALID_ALLOWLIST_METHODS)}"
        )
        return
    if not isinstance(path, str) or not path.startswith("/"):
        errors.append(f"{prefix}.path: must be a string starting with '/'")
        return
    if not _is_allowlisted(allowlist_entries, method, path):
        errors.append(
            f"{prefix}: operation ({method} {path}) is not permitted by allowlist (reads: true)"
        )


def _validate_pipeline(
    pipeline: Any,
    allowlist_entries: list[tuple[str, str]],
    errors: list[str],
) -> None:
    if not isinstance(pipeline, list) or len(pipeline) == 0:
        errors.append("pipeline: required non-empty list of steps")
        return

    seen_ids: set[str] = set()
    for idx, step in enumerate(pipeline):
        prefix = f"pipeline[{idx}]"
        if not isinstance(step, dict):
            errors.append(f"{prefix}: must be a mapping")
            continue

        step_id = step.get("id")
        if not isinstance(step_id, str) or not STEP_ID_RE.match(step_id):
            errors.append(f"{prefix}.id: invalid or missing step id {step_id!r}")
        elif step_id in seen_ids:
            errors.append(f"{prefix}.id: duplicate step id {step_id!r}")
        else:
            seen_ids.add(step_id)
            prefix = f"pipeline[{idx}:{step_id}]"

        step_type = step.get("type")
        if step_type not in VALID_STEP_TYPES:
            errors.append(
                f"{prefix}.type: unknown step type {step_type!r}; expected one of {sorted(VALID_STEP_TYPES)}"
            )
            continue

        if step_type == "request":
            _validate_request_ref(step.get("request"), allowlist_entries, errors, f"{prefix}.request")
        elif step_type == "foreach":
            if not isinstance(step.get("from"), str) or not step.get("from"):
                errors.append(f"{prefix}.from: required source step id")
            if "max_fanout" in step:
                mf = step["max_fanout"]
                if not _is_int(mf) or mf < 1 or mf > BUDGET_LIMITS["max_fanout"][1]:
                    errors.append(
                        f"{prefix}.max_fanout: must be integer in [1, {BUDGET_LIMITS['max_fanout'][1]}], got {mf!r}"
                    )
            _validate_request_ref(step.get("request"), allowlist_entries, errors, f"{prefix}.request")
        elif step_type == "async_job":
            aj = step.get("async_job")
            if not isinstance(aj, dict):
                errors.append(f"{prefix}.async_job: required mapping")
            else:
                for op in ("submit", "status", "result"):
                    _validate_request_ref(aj.get(op), allowlist_entries, errors, f"{prefix}.async_job.{op}")
                if "abort" in aj:
                    _validate_request_ref(
                        aj["abort"], allowlist_entries, errors, f"{prefix}.async_job.abort"
                    )
        elif step_type == "paginate":
            if "paginate" in step:
                _validate_pagination(step["paginate"], errors, f"{prefix}.paginate")
            if "request" in step:
                _validate_request_ref(step["request"], allowlist_entries, errors, f"{prefix}.request")
        elif step_type == "join":
            join_refs = step.get("join")
            if not isinstance(join_refs, list) or len(join_refs) < 2:
                errors.append(f"{prefix}.join: must be a list of at least 2 step ids")
        elif step_type == "emit":
            emit = step.get("emit")
            if not isinstance(emit, dict):
                errors.append(f"{prefix}.emit: required mapping")
            elif emit.get("kind") not in VALID_EMIT_KINDS:
                errors.append(
                    f"{prefix}.emit.kind: invalid value {emit.get('kind')!r}; expected one of {sorted(VALID_EMIT_KINDS)}"
                )


def validate_profile(data: Any) -> list[str]:
    """Validate a parsed storage profile dict and return a list of error messages."""
    errors: list[str] = []
    if not isinstance(data, dict):
        return ["profile root must be a mapping"]

    if data.get("apiVersion") != API_VERSION:
        errors.append(
            f"apiVersion: expected {API_VERSION!r}, got {data.get('apiVersion')!r}"
        )

    profile_id = data.get("id")
    if not isinstance(profile_id, str) or not SLUG_RE.match(profile_id):
        errors.append(f"id: must match {SLUG_RE.pattern!r}, got {profile_id!r}")

    for req_str in ("vendor", "product"):
        val = data.get(req_str)
        if not isinstance(val, str) or not val.strip():
            errors.append(f"{req_str}: required non-empty string")

    if data.get("source_level") not in VALID_SOURCE_LEVELS:
        errors.append(
            f"source_level: expected one of {sorted(VALID_SOURCE_LEVELS)}, got {data.get('source_level')!r}"
        )

    if data.get("status") not in VALID_STATUSES:
        errors.append(
            f"status: expected one of {sorted(VALID_STATUSES)}, got {data.get('status')!r}"
        )

    _validate_auth(data.get("auth"), errors)
    allowlist_entries = _validate_allowlist(data.get("allowlist"), errors)
    _validate_budgets(data.get("budgets"), errors)

    if "pagination" in data:
        _validate_pagination(data["pagination"], errors)

    _validate_pipeline(data.get("pipeline"), allowlist_entries, errors)

    return errors


def load_profile(path: Path) -> Any:
    """Load a YAML or JSON profile file from disk."""
    raw = path.read_text(encoding="utf-8")
    if path.suffix.lower() == ".json":
        return json.loads(raw)
    if yaml is not None:
        return yaml.safe_load(raw)
    # Fallback: attempt JSON parsing when PyYAML is not installed.
    try:
        return json.loads(raw)
    except json.JSONDecodeError as exc:
        raise RuntimeError(
            f"PyYAML is not installed; cannot parse YAML file {path}: {exc}"
        ) from exc


def validate_file(path: Path) -> list[str]:
    """Load and validate a single profile file."""
    if not path.is_file():
        return [f"file not found: {path}"]
    try:
        data = load_profile(path)
    except Exception as exc:  # noqa: BLE001
        return [f"failed to parse {path}: {exc}"]
    return validate_profile(data)


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if not args:
        print("Usage: validate-storage-profile.py <profile.yaml> [...]", file=sys.stderr)
        return 2

    exit_code = 0
    for arg in args:
        path = Path(arg)
        errors = validate_file(path)
        if errors:
            exit_code = 1
            print(f"FAIL: {path}", file=sys.stderr)
            for err in errors:
                print(f"  - {err}", file=sys.stderr)
        else:
            print(f"OK: {path}")
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())

"""Bulk CSV parser and validator for storage source onboarding (ST-24)."""

from __future__ import annotations

import csv
import io
from urllib.parse import urlparse

from pydantic import BaseModel, Field

from app.secrets import validate_secret_ref
from app.ssrf import ensure_no_url_userinfo

MAX_CSV_BYTES = 512 * 1024
MAX_CSV_ROWS = 500

REQUIRED_CSV_HEADERS: tuple[str, ...] = (
    "name",
    "site",
    "pack_id",
    "endpoint_url",
    "auth_type",
    "secret_ref",
)

FORBIDDEN_SECRET_HEADERS: frozenset[str] = frozenset(
    {
        "password",
        "passwd",
        "token",
        "secret",
        "api_key",
        "client_secret",
        "private_key",
    }
)

VALID_AUTH_TYPES: frozenset[str] = frozenset(
    {
        "basic",
        "session_login",
        "oauth2_client_credentials",
        "bearer_static",
        "client_cert",
        "none",
    }
)

VALID_SOURCE_LEVELS: frozenset[str] = frozenset({"array", "manager"})
VALID_CSV_TLS_MODES: frozenset[str] = frozenset({"verify", "custom_ca", "pin"})

_TRUE_VALUES: frozenset[str] = frozenset({"true", "1", "yes", "y"})
_FALSE_VALUES: frozenset[str] = frozenset({"false", "0", "no", "n"})


class CsvStorageSourceRow(BaseModel):
    """Normalized and validated storage source row from bulk CSV import."""

    row: int
    name: str
    site: str
    pack_id: str
    endpoint_url: str
    auth_type: str
    secret_ref: str
    source_level: str = "array"
    tls_mode: str = "verify"
    allow_private: bool = True
    inventory_interval_sec: int = 900
    capacity_interval_sec: int = 300
    perf_enabled: bool = False


class CsvRowError(BaseModel):
    """Per-row, per-field validation error from bulk CSV import."""

    row: int
    field: str
    error: str


class CsvImportResult(BaseModel):
    """Result of parsing and validating a storage source CSV payload."""

    valid_rows: list[CsvStorageSourceRow] = Field(default_factory=list)
    errors: list[CsvRowError] = Field(default_factory=list)
    total_rows: int = 0


def _parse_bool(raw_value: str, *, default: bool, field_name: str) -> bool:
    cleaned = raw_value.strip().lower()
    if cleaned == "":
        return default
    if cleaned in _TRUE_VALUES:
        return True
    if cleaned in _FALSE_VALUES:
        return False
    raise ValueError(f"{field_name} must be a boolean (true/false)")


def _parse_interval(raw_value: str, *, default: int, field_name: str) -> int:
    cleaned = raw_value.strip()
    if cleaned == "":
        return default
    try:
        parsed = int(cleaned)
    except ValueError as exc:
        raise ValueError(f"{field_name} must be an integer") from exc
    if parsed < 30 or parsed > 86400:
        raise ValueError(f"{field_name} must be between 30 and 86400 seconds")
    return parsed


def _normalize_header(header: str) -> str:
    return header.lstrip("\ufeff").strip().lower()


def parse_and_validate_storage_csv(
    csv_text: str,
    *,
    existing_keys: set[tuple[str, str]] | None = None,
) -> CsvImportResult:
    """Parse and validate storage source rows from CSV text without persisting secrets."""
    if not isinstance(csv_text, str):
        return CsvImportResult(
            errors=[CsvRowError(row=0, field="csv", error="CSV payload must be text")],
        )

    byte_size = len(csv_text.encode("utf-8"))
    if byte_size > MAX_CSV_BYTES:
        return CsvImportResult(
            errors=[
                CsvRowError(
                    row=0,
                    field="csv",
                    error=f"CSV payload exceeds maximum size of {MAX_CSV_BYTES} bytes",
                )
            ],
        )

    if not csv_text.strip():
        return CsvImportResult(
            errors=[
                CsvRowError(
                    row=0,
                    field="csv",
                    error="CSV payload is empty or missing header row",
                )
            ],
        )

    reader = csv.reader(io.StringIO(csv_text))
    try:
        raw_headers = next(reader)
    except StopIteration:
        return CsvImportResult(
            errors=[
                CsvRowError(
                    row=0,
                    field="csv",
                    error="CSV payload is empty or missing header row",
                )
            ],
        )

    normalized_headers = [_normalize_header(h) for h in raw_headers]
    if not any(normalized_headers):
        return CsvImportResult(
            errors=[
                CsvRowError(
                    row=0,
                    field="csv",
                    error="CSV header row is empty",
                )
            ],
        )

    forbidden_found = [h for h in normalized_headers if h in FORBIDDEN_SECRET_HEADERS]
    if forbidden_found:
        return CsvImportResult(
            errors=[
                CsvRowError(
                    row=0,
                    field=header,
                    error=(
                        f"Forbidden plaintext secret column '{header}'; "
                        "use secret_ref pointer instead"
                    ),
                )
                for header in forbidden_found
            ],
        )

    header_set = set(normalized_headers)
    missing_headers = [h for h in REQUIRED_CSV_HEADERS if h not in header_set]
    if missing_headers:
        return CsvImportResult(
            errors=[
                CsvRowError(
                    row=0,
                    field=header,
                    error=f"Missing required CSV header '{header}'",
                )
                for header in missing_headers
            ],
        )

    data_rows = list(reader)
    total_rows = len(data_rows)
    if total_rows > MAX_CSV_ROWS:
        return CsvImportResult(
            total_rows=total_rows,
            errors=[
                CsvRowError(
                    row=0,
                    field="csv",
                    error=f"CSV exceeds maximum of {MAX_CSV_ROWS} data rows",
                )
            ],
        )

    normalized_existing: set[tuple[str, str]] = {
        (site.strip().lower(), name.strip().lower())
        for site, name in (existing_keys or set())
    }
    seen_keys: set[tuple[str, str]] = set()
    valid_rows: list[CsvStorageSourceRow] = []
    errors: list[CsvRowError] = []

    for row_index, raw_cells in enumerate(data_rows, start=1):
        row_errors: list[CsvRowError] = []

        if len(raw_cells) > len(normalized_headers):
            row_errors.append(
                CsvRowError(
                    row=row_index,
                    field="csv",
                    error="Row has more columns than the CSV header",
                )
            )

        row_map: dict[str, str] = {}
        for idx, header in enumerate(normalized_headers):
            if header and header not in row_map:
                row_map[header] = raw_cells[idx].strip() if idx < len(raw_cells) else ""

        name = row_map.get("name", "")
        site = row_map.get("site", "")
        pack_id = row_map.get("pack_id", "")
        endpoint_url = row_map.get("endpoint_url", "")
        auth_type = row_map.get("auth_type", "").lower()
        secret_ref_raw = row_map.get("secret_ref", "")
        source_level = (row_map.get("source_level", "") or "array").lower()
        tls_mode = (row_map.get("tls_mode", "") or "verify").lower()

        if not name:
            row_errors.append(
                CsvRowError(row=row_index, field="name", error="name is required")
            )
        if not site:
            row_errors.append(
                CsvRowError(row=row_index, field="site", error="site is required")
            )
        if not pack_id:
            row_errors.append(
                CsvRowError(row=row_index, field="pack_id", error="pack_id is required")
            )

        if not endpoint_url:
            row_errors.append(
                CsvRowError(
                    row=row_index,
                    field="endpoint_url",
                    error="endpoint_url is required",
                )
            )
        else:
            parsed_url = urlparse(endpoint_url)
            if parsed_url.scheme.lower() not in ("http", "https") or not parsed_url.hostname:
                row_errors.append(
                    CsvRowError(
                        row=row_index,
                        field="endpoint_url",
                        error="endpoint_url must be a valid http or https URL",
                    )
                )
            else:
                try:
                    endpoint_url = ensure_no_url_userinfo(endpoint_url)
                except ValueError as exc:
                    row_errors.append(
                        CsvRowError(
                            row=row_index,
                            field="endpoint_url",
                            error=str(exc),
                        )
                    )

        if auth_type not in VALID_AUTH_TYPES:
            row_errors.append(
                CsvRowError(
                    row=row_index,
                    field="auth_type",
                    error=(
                        "auth_type must be one of: "
                        + ", ".join(sorted(VALID_AUTH_TYPES))
                    ),
                )
            )

        secret_ref = ""
        if auth_type != "none" and not secret_ref_raw:
            row_errors.append(
                CsvRowError(
                    row=row_index,
                    field="secret_ref",
                    error=f"secret_ref is required when auth_type is '{auth_type or 'set'}'",
                )
            )
        elif secret_ref_raw:
            try:
                secret_ref = validate_secret_ref(secret_ref_raw)
            except ValueError as exc:
                row_errors.append(
                    CsvRowError(
                        row=row_index,
                        field="secret_ref",
                        error=str(exc),
                    )
                )

        if source_level not in VALID_SOURCE_LEVELS:
            row_errors.append(
                CsvRowError(
                    row=row_index,
                    field="source_level",
                    error="source_level must be 'array' or 'manager'",
                )
            )

        if tls_mode not in VALID_CSV_TLS_MODES:
            row_errors.append(
                CsvRowError(
                    row=row_index,
                    field="tls_mode",
                    error=(
                        "tls_mode must be one of verify, custom_ca, pin "
                        "(insecure_expiring is disallowed in bulk CSV import)"
                    ),
                )
            )

        allow_private = True
        try:
            allow_private = _parse_bool(
                row_map.get("allow_private", ""),
                default=True,
                field_name="allow_private",
            )
        except ValueError as exc:
            row_errors.append(
                CsvRowError(row=row_index, field="allow_private", error=str(exc))
            )

        inventory_interval_sec = 900
        try:
            inventory_interval_sec = _parse_interval(
                row_map.get("inventory_interval_sec", ""),
                default=900,
                field_name="inventory_interval_sec",
            )
        except ValueError as exc:
            row_errors.append(
                CsvRowError(
                    row=row_index,
                    field="inventory_interval_sec",
                    error=str(exc),
                )
            )

        capacity_interval_sec = 300
        try:
            capacity_interval_sec = _parse_interval(
                row_map.get("capacity_interval_sec", ""),
                default=300,
                field_name="capacity_interval_sec",
            )
        except ValueError as exc:
            row_errors.append(
                CsvRowError(
                    row=row_index,
                    field="capacity_interval_sec",
                    error=str(exc),
                )
            )

        perf_enabled = False
        try:
            perf_enabled = _parse_bool(
                row_map.get("perf_enabled", ""),
                default=False,
                field_name="perf_enabled",
            )
        except ValueError as exc:
            row_errors.append(
                CsvRowError(row=row_index, field="perf_enabled", error=str(exc))
            )

        if site and name:
            dedup_key = (site.lower(), name.lower())
            if dedup_key in normalized_existing:
                row_errors.append(
                    CsvRowError(
                        row=row_index,
                        field="name",
                        error=f"Duplicate (site, name) pair '{site}/{name}' already exists",
                    )
                )
            elif dedup_key in seen_keys:
                row_errors.append(
                    CsvRowError(
                        row=row_index,
                        field="name",
                        error=f"Duplicate (site, name) pair '{site}/{name}' in CSV",
                    )
                )
            else:
                seen_keys.add(dedup_key)

        if row_errors:
            errors.extend(row_errors)
        else:
            valid_rows.append(
                CsvStorageSourceRow(
                    row=row_index,
                    name=name,
                    site=site,
                    pack_id=pack_id,
                    endpoint_url=endpoint_url,
                    auth_type=auth_type,
                    secret_ref=secret_ref,
                    source_level=source_level,
                    tls_mode=tls_mode,
                    allow_private=allow_private,
                    inventory_interval_sec=inventory_interval_sec,
                    capacity_interval_sec=capacity_interval_sec,
                    perf_enabled=perf_enabled,
                )
            )

    return CsvImportResult(
        valid_rows=valid_rows,
        errors=errors,
        total_rows=total_rows,
    )

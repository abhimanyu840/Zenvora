"""inventory-adapter.v1 validator and runtime adapters (Phase 53).

[HUMAN REVIEW] Enforces T-53-07 & T-53-08:
- read_only=True and arbitrary_sql_forbidden=True are hard invariants.
- standalone_no_cmdb is first-class with zero CMDB config and nullable source_instance_id.
- External CMDB URLs pass SSRF validation (validate_webhook_url).
- Credentials are pointer-only secret_ref values (validate_secret_ref).
"""

from __future__ import annotations

import copy
import csv
import io
import ipaddress
import json
import re
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any
from urllib.parse import urlparse
from uuid import UUID

from connectors.inventory.templates import (
    ALLOWLISTED_QUERY_TEMPLATES,
    MAX_TEMPLATE_ROWS,
    MAX_TEMPLATE_TIMEOUT_SECONDS,
    ResolvedQuery,
    resolve_allowlisted_template,
)
from connectors.manifests.errors import ClassifiedConnectorError

try:
    from jsonschema import Draft202012Validator, FormatChecker
except ImportError:  # pragma: no cover - fallback when jsonschema is absent
    Draft202012Validator = None  # type: ignore[assignment,misc]
    FormatChecker = None  # type: ignore[assignment,misc]

try:
    from app.secrets import validate_secret_ref as _app_validate_secret_ref
except ImportError:  # pragma: no cover - fallback when connectors run standalone
    _app_validate_secret_ref = None

try:
    from app.ssrf import validate_webhook_url as _app_validate_webhook_url
except ImportError:  # pragma: no cover - fallback when connectors run standalone
    _app_validate_webhook_url = None

VALID_ADAPTER_KINDS: frozenset[str] = frozenset(
    {
        "native_zenvora",
        "cmdb_servicenow",
        "cmdb_generic_api",
        "readonly_db_allowlisted",
        "csv_file_drop",
    }
)
VALID_ADAPTER_MODES: frozenset[str] = frozenset(
    {
        "standalone_no_cmdb",
        "cmdb_enrichment",
        "authoritative_sync",
    }
)
VALID_ENGINES: frozenset[str] = frozenset(
    {"postgres", "mysql", "mssql", "oracle", "sqlite", "rest_endpoint"}
)
VALID_SIGNAL_TYPES: frozenset[str] = frozenset({"entities", "relationships"})
FORBIDDEN_RAW_SQL_KEYS: frozenset[str] = frozenset(
    {"sql", "raw_sql", "query", "sql_query", "custom_sql", "statement"}
)

_ADAPTER_ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,127}$")
_ENV_SECRET_REF_RE = re.compile(r"^env:ZENVORA_[A-Z0-9_]+$")
_VAULT_KEY_SEGMENT_RE = re.compile(r"^[A-Za-z0-9._-]+(#[A-Za-z0-9._-]+)?$")


def _validate_secret_ref(raw_value: str) -> str:
    if _app_validate_secret_ref is not None:
        return _app_validate_secret_ref(raw_value)
    val = (raw_value or "").strip()
    if not val:
        return ""
    if len(val) > 256 or any(ch.isspace() for ch in val) or "\\" in val or "@" in val:
        raise ValueError("secret_ref must be a Vault/env pointer, not an inline secret")
    lowered = val.lower()
    if (
        "-----begin" in lowered
        or lowered.startswith(("bearer ", "sk-", "ghp_", "akia"))
        or "password=" in lowered
        or "secret=" in lowered
        or "api_key=" in lowered
    ):
        raise ValueError("secret_ref must be a Vault/env pointer, not an inline secret")
    if val.startswith("env:"):
        if not _ENV_SECRET_REF_RE.match(val):
            raise ValueError("env secret_ref must match env:ZENVORA_[A-Z0-9_]+")
        return val
    vault_path = val[len("vault://") :] if val.startswith("vault://") else val
    if "://" in val and not val.startswith("vault://"):
        raise ValueError("secret_ref URL scheme must be vault://")
    segments = vault_path.split("/")
    if len(segments) < 2 or any(
        seg in ("", ".", "..") or not _VAULT_KEY_SEGMENT_RE.match(seg)
        for seg in segments
    ):
        raise ValueError("Vault secret_ref contains invalid or traversal path segment")
    return val


def _validate_url_ssrf(url: str, *, allow_private: bool = False) -> str:
    if _app_validate_webhook_url is not None:
        return _app_validate_webhook_url(url, allow_private=allow_private)
    raw = (url or "").strip()
    if not raw:
        raise ValueError("Target URL is required")
    parsed = urlparse(raw)
    if parsed.scheme.lower() not in ("http", "https"):
        raise ValueError("Target URL scheme must be http or https")
    if parsed.username is not None or parsed.password is not None or "@" in parsed.netloc:
        raise ValueError("Target URL must not contain embedded userinfo credentials")
    if not parsed.hostname:
        raise ValueError("Target URL must include a hostname")
    try:
        ip = ipaddress.ip_address(parsed.hostname)
        if ip.is_link_local or ip.is_unspecified or ip.is_multicast:
            raise ValueError("Target URL resolves to blocked link-local/metadata IP")
        if not allow_private and (ip.is_loopback or ip.is_private or ip.is_reserved):
            raise ValueError("Target URL resolves to disallowed private/loopback IP")
    except ValueError as exc:
        if "blocked" in str(exc) or "disallowed" in str(exc):
            raise
    return raw


@lru_cache(maxsize=1)
def _load_inventory_adapter_schema() -> dict[str, Any] | None:
    root = Path(__file__).resolve().parents[2]
    schema_path = root / "contracts" / "v1" / "inventory-adapter.v1.schema.json"
    if not schema_path.exists():
        return None
    return json.loads(schema_path.read_text(encoding="utf-8"))


def _validate_against_contract_schema(payload: dict[str, Any]) -> None:
    schema = _load_inventory_adapter_schema()
    if schema is None or Draft202012Validator is None:
        return
    # Strip runtime-only helper keys before strict additionalProperties=false check
    contract_keys = set(schema.get("properties", {}).keys())
    contract_doc = {k: v for k, v in payload.items() if k in contract_keys}
    validator = Draft202012Validator(schema, format_checker=FormatChecker())
    errors = sorted(validator.iter_errors(contract_doc), key=lambda e: list(e.absolute_path))
    if errors:
        first = errors[0]
        loc = ".".join(str(p) for p in first.absolute_path) or "<root>"
        raise ValueError(f"inventory-adapter.v1 schema violation at {loc}: {first.message}")


def _validate_allowlisted_queries(raw_queries: Any) -> list[dict[str, Any]]:
    if raw_queries is None:
        return []
    if not isinstance(raw_queries, list):
        raise ValueError("allowlisted_queries must be a list")
    if len(raw_queries) > 32:
        raise ValueError("allowlisted_queries cannot exceed 32 entries")

    validated: list[dict[str, Any]] = []
    for item in raw_queries:
        if not isinstance(item, dict):
            raise ValueError("Each allowlisted_query must be an object")
        forbidden = FORBIDDEN_RAW_SQL_KEYS.intersection(item.keys())
        if forbidden:
            raise ValueError(
                f"Arbitrary SQL fields are forbidden: {', '.join(sorted(forbidden))}"
            )
        query_id = str(item.get("query_id") or "")
        if not _ADAPTER_ID_RE.match(query_id):
            raise ValueError(f"Invalid query_id: {query_id!r}")
        engine = str(item.get("engine") or "")
        if engine not in VALID_ENGINES:
            raise ValueError(f"Unsupported allowlisted query engine: {engine!r}")
        signal_type = str(item.get("signal_type") or "")
        if signal_type not in VALID_SIGNAL_TYPES:
            raise ValueError(f"Invalid signal_type: {signal_type!r}")
        template_ref = str(item.get("template_ref") or "")
        if template_ref not in ALLOWLISTED_QUERY_TEMPLATES:
            raise ValueError(f"Unknown or non-allowlisted template_ref: {template_ref!r}")

        max_rows = item.get("max_rows", 10000)
        if (
            isinstance(max_rows, bool)
            or not isinstance(max_rows, int)
            or not (1 <= max_rows <= MAX_TEMPLATE_ROWS)
        ):
            raise ValueError(f"max_rows must be between 1 and {MAX_TEMPLATE_ROWS}")
        timeout_seconds = item.get("timeout_seconds", 30)
        if (
            isinstance(timeout_seconds, bool)
            or not isinstance(timeout_seconds, int)
            or not (1 <= timeout_seconds <= MAX_TEMPLATE_TIMEOUT_SECONDS)
        ):
            raise ValueError(
                f"timeout_seconds must be between 1 and {MAX_TEMPLATE_TIMEOUT_SECONDS}"
            )
        validated.append(copy.deepcopy(item))
    return validated


def validate_inventory_adapter_config(
    config: dict[str, Any],
    *,
    allow_private_urls: bool = False,
) -> dict[str, Any]:
    """Validate an inventory-adapter.v1 config dict and enforce security invariants.

    Handles nullable/omitted ``source_instance_id`` cleanly for ``standalone_no_cmdb``.
    When ``source_instance_id`` is present alongside full contract envelope fields,
    validates against ``contracts/v1/inventory-adapter.v1.schema.json``.
    """
    if not isinstance(config, dict):
        raise ValueError("Adapter config must be a mapping")

    forbidden_root = FORBIDDEN_RAW_SQL_KEYS.intersection(config.keys())
    if forbidden_root:
        fields = ", ".join(sorted(forbidden_root))
        raise ValueError(f"Arbitrary SQL fields are forbidden in adapter config: {fields}")

    adapter_id = str(config.get("adapter_id") or "")
    if not _ADAPTER_ID_RE.match(adapter_id):
        raise ValueError(f"Invalid adapter_id: {adapter_id!r}")

    adapter_kind = str(config.get("adapter_kind") or "")
    if adapter_kind not in VALID_ADAPTER_KINDS:
        raise ValueError(f"Unsupported adapter_kind: {adapter_kind!r}")

    mode = str(config.get("mode") or "standalone_no_cmdb")
    if mode not in VALID_ADAPTER_MODES:
        raise ValueError(f"Unsupported adapter mode: {mode!r}")

    if config.get("read_only") is not True:
        raise ValueError("Inventory adapters must enforce read_only=True")
    if config.get("arbitrary_sql_forbidden") is not True:
        raise ValueError("Inventory adapters must enforce arbitrary_sql_forbidden=True")

    normalized = copy.deepcopy(config)
    normalized["mode"] = mode
    normalized.setdefault("cmdb_writeback_enabled", False)
    if not isinstance(normalized["cmdb_writeback_enabled"], bool):
        raise ValueError("cmdb_writeback_enabled must be a boolean")

    secret_ref = normalized.get("secret_ref")
    if secret_ref is not None and secret_ref != "":
        if not isinstance(secret_ref, str):
            raise ValueError("secret_ref must be a string")
        normalized["secret_ref"] = _validate_secret_ref(secret_ref)

    for url_key in ("base_url", "endpoint_url", "url"):
        raw_url = normalized.get(url_key)
        if raw_url is not None and raw_url != "":
            if not isinstance(raw_url, str):
                raise ValueError(f"{url_key} must be a string")
            normalized[url_key] = _validate_url_ssrf(
                raw_url, allow_private=allow_private_urls
            )

    if "allowlisted_queries" in normalized:
        normalized["allowlisted_queries"] = _validate_allowlisted_queries(
            normalized["allowlisted_queries"]
        )

    source_instance_id = normalized.get("source_instance_id")
    if source_instance_id is not None:
        try:
            UUID(str(source_instance_id))
        except ValueError as exc:
            raise ValueError("source_instance_id must be a valid UUID") from exc

        # Validate full inventory-adapter.v1 contract when full envelope is present
        required_envelope = {
            "schema_version",
            "tenant_id",
            "reconciliation_policy",
            "enabled",
            "created_at",
            "updated_at",
        }
        if required_envelope.issubset(normalized.keys()):
            _validate_against_contract_schema(normalized)
    else:
        if mode != "standalone_no_cmdb" and adapter_kind != "csv_file_drop":
            raise ValueError(
                "source_instance_id is required unless mode == 'standalone_no_cmdb' "
                "or adapter_kind == 'csv_file_drop'"
            )

    return normalized


def _apply_field_transform(value: str, transform: str | None) -> str:
    if transform in (None, "none"):
        return value
    if transform == "trim":
        return value.strip()
    if transform == "lowercase":
        return value.strip().lower()
    if transform == "fqdn_normalize":
        return value.strip().rstrip(".").lower()
    if transform == "ip_normalize":
        return str(ipaddress.ip_address(value.strip()))
    return value


def parse_csv_inventory_rows(
    csv_text: str,
    *,
    max_rows: int = MAX_TEMPLATE_ROWS,
    field_mappings: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Parse bounded CSV drops into normalized inventory records without a CMDB."""
    if (
        isinstance(max_rows, bool)
        or not isinstance(max_rows, int)
        or not (1 <= max_rows <= MAX_TEMPLATE_ROWS)
    ):
        raise ValueError(f"max_rows must be between 1 and {MAX_TEMPLATE_ROWS}")
    if not csv_text or not csv_text.strip():
        return []

    reader = csv.DictReader(io.StringIO(csv_text))
    records: list[dict[str, Any]] = []
    for idx, row in enumerate(reader):
        if idx >= max_rows:
            break
        cleaned = {
            str(k).strip(): (v.strip() if isinstance(v, str) else v)
            for k, v in row.items()
            if k is not None
        }
        if field_mappings:
            mapped: dict[str, Any] = {}
            for rule in field_mappings:
                src = str(rule["source_field"])
                dst = str(rule["target_attribute"])
                if src in cleaned and cleaned[src] is not None:
                    mapped[dst] = _apply_field_transform(
                        str(cleaned[src]), rule.get("transform")
                    )
                elif rule.get("required"):
                    raise ValueError(f"Missing required CSV source_field: {src}")
            records.append(mapped)
        else:
            records.append(cleaned)
    return records


@dataclass(frozen=True)
class BaseInventoryAdapter:
    """Base runtime adapter constructed from a validated inventory-adapter.v1 config."""

    config: dict[str, Any]
    adapter_id: str = field(init=False)
    adapter_kind: str = field(init=False)
    mode: str = field(init=False)
    cmdb_ref: str | None = field(init=False)

    def __post_init__(self) -> None:
        validated = validate_inventory_adapter_config(self.config)
        object.__setattr__(self, "config", validated)
        object.__setattr__(self, "adapter_id", validated["adapter_id"])
        object.__setattr__(self, "adapter_kind", validated["adapter_kind"])
        object.__setattr__(self, "mode", validated["mode"])
        object.__setattr__(
            self,
            "cmdb_ref",
            str(validated["source_instance_id"])
            if validated.get("source_instance_id") is not None
            else None,
        )

    def fetch_records(self, **kwargs: Any) -> list[dict[str, Any]]:
        raise NotImplementedError


@dataclass(frozen=True)
class StandaloneNoCmdbAdapter(BaseInventoryAdapter):
    """First-class Zenvora-native standalone adapter with zero CMDB dependency."""

    def fetch_records(self, **kwargs: Any) -> list[dict[str, Any]]:
        return list(kwargs.get("local_entities") or [])


@dataclass(frozen=True)
class ReadonlyDbAllowlistedAdapter(BaseInventoryAdapter):
    """Read-only DB adapter executing strictly static allowlisted templates."""

    def resolve_query(
        self,
        template_ref: str,
        params: dict[str, Any] | None = None,
    ) -> ResolvedQuery:
        configured = {
            q["template_ref"]: q for q in self.config.get("allowlisted_queries", [])
        }
        if configured and template_ref not in configured:
            raise ClassifiedConnectorError(
                f"Template '{template_ref}' is not enabled on adapter '{self.adapter_id}'",
                error_class="unsupported_op",
                status_code=422,
                source_type=self.adapter_kind,
            )
        spec = configured.get(template_ref, {})
        return resolve_allowlisted_template(
            template_ref,
            params,
            max_rows=spec.get("max_rows"),
            timeout_seconds=spec.get("timeout_seconds"),
        )

    def fetch_records(self, **kwargs: Any) -> list[dict[str, Any]]:
        template_ref = str(kwargs.get("template_ref") or "generic_hosts_v1")
        params = kwargs.get("params") or {}
        self.resolve_query(template_ref, params)
        return list(kwargs.get("prefetched_rows") or [])


@dataclass(frozen=True)
class CsvFileDropAdapter(BaseInventoryAdapter):
    """Bounded CSV drop inventory adapter (no external CMDB required)."""

    def fetch_records(self, **kwargs: Any) -> list[dict[str, Any]]:
        csv_text = str(kwargs.get("csv_text") or "")
        max_rows = int(kwargs.get("max_rows", MAX_TEMPLATE_ROWS))
        return parse_csv_inventory_rows(
            csv_text,
            max_rows=max_rows,
            field_mappings=self.config.get("field_mappings"),
        )


@dataclass(frozen=True)
class CmdbGenericApiAdapter(BaseInventoryAdapter):
    """Generic external CMDB REST adapter with SSRF + secret_ref enforcement."""

    def fetch_records(self, **kwargs: Any) -> list[dict[str, Any]]:
        if not self.config.get("base_url") and not self.config.get("endpoint_url"):
            raise ValueError("cmdb_generic_api requires SSRF-validated base_url or endpoint_url")
        return list(kwargs.get("prefetched_rows") or [])


@dataclass(frozen=True)
class CmdbServiceNowAdapter(BaseInventoryAdapter):
    """Optional ServiceNow CMDB adapter (one connector option, never canonical)."""

    def fetch_records(self, **kwargs: Any) -> list[dict[str, Any]]:
        return list(kwargs.get("prefetched_rows") or [])


_ADAPTER_KIND_MAP: dict[str, type[BaseInventoryAdapter]] = {
    "native_zenvora": StandaloneNoCmdbAdapter,
    "readonly_db_allowlisted": ReadonlyDbAllowlistedAdapter,
    "csv_file_drop": CsvFileDropAdapter,
    "cmdb_generic_api": CmdbGenericApiAdapter,
    "cmdb_servicenow": CmdbServiceNowAdapter,
}


def build_inventory_adapter(config: dict[str, Any]) -> BaseInventoryAdapter:
    """Construct the concrete inventory adapter for a validated adapter config."""
    validated = validate_inventory_adapter_config(config)
    cls = _ADAPTER_KIND_MAP[validated["adapter_kind"]]
    return cls(validated)

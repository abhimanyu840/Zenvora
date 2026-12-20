"""Immutable static allowlisted read-only query template registry (Phase 53).

[HUMAN REVIEW] Enforces T-53-07: arbitrary user-supplied SQL is strictly forbidden.
Only named templates in ALLOWLISTED_QUERY_TEMPLATES may be resolved, with typed
parameter validation and bounded max_rows (<= 50000) and timeout_seconds (<= 60).
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime
from types import MappingProxyType
from typing import Any, Literal
from uuid import UUID

ParamType = Literal["string", "integer", "timestamp", "uuid"]

MAX_TEMPLATE_ROWS = 50000
MAX_TEMPLATE_TIMEOUT_SECONDS = 60

_TEMPLATE_REF_RE = re.compile(r"^[a-z][a-z0-9_.-]{1,127}$")
_SQL_INJECTION_MARKERS = (";", "--", "/*", "*/", "\x00")


@dataclass(frozen=True)
class TemplateParamSpec:
    """Typed parameter specification for an allowlisted query template."""

    name: str
    param_type: ParamType
    max_length: int = 256
    required: bool = False
    default: Any = None


@dataclass(frozen=True)
class QueryTemplate:
    """Immutable read-only query template definition."""

    template_ref: str
    engine: str
    signal_type: Literal["entities", "relationships"]
    sql: str
    params: MappingProxyType[str, TemplateParamSpec]
    max_rows: int = 10000
    timeout_seconds: int = 30
    description: str = ""


@dataclass(frozen=True)
class ResolvedQuery:
    """Validated, bound read-only query ready for safe parameterized execution."""

    template_ref: str
    engine: str
    signal_type: Literal["entities", "relationships"]
    sql: str
    bound_params: MappingProxyType[str, Any]
    max_rows: int
    timeout_seconds: int


def _make_params(*specs: TemplateParamSpec) -> MappingProxyType[str, TemplateParamSpec]:
    return MappingProxyType({spec.name: spec for spec in specs})


ALLOWLISTED_QUERY_TEMPLATES: MappingProxyType[str, QueryTemplate] = MappingProxyType(
    {
        "generic_hosts_v1": QueryTemplate(
            template_ref="generic_hosts_v1",
            engine="postgres",
            signal_type="entities",
            sql=(
                "SELECT external_id, hostname, fqdn, ip_address, os_name, "
                "environment, owner_team, updated_at "
                "FROM inventory_hosts_readonly "
                "WHERE (:environment::text IS NULL OR environment = :environment) "
                "AND (:updated_since::timestamptz IS NULL OR updated_at >= :updated_since) "
                "ORDER BY updated_at DESC, external_id ASC "
                "LIMIT :limit"
            ),
            params=_make_params(
                TemplateParamSpec("environment", "string", max_length=64, required=False),
                TemplateParamSpec("updated_since", "timestamp", required=False),
                TemplateParamSpec("limit", "integer", required=False, default=1000),
            ),
            max_rows=50000,
            timeout_seconds=30,
            description="Read-only host inventory projection",
        ),
        "generic_services_v1": QueryTemplate(
            template_ref="generic_services_v1",
            engine="postgres",
            signal_type="entities",
            sql=(
                "SELECT external_id, service_name, criticality, owner_team, "
                "tier, updated_at "
                "FROM inventory_services_readonly "
                "WHERE (:tenant_key::uuid IS NULL OR tenant_key = :tenant_key) "
                "AND (:updated_since::timestamptz IS NULL OR updated_at >= :updated_since) "
                "ORDER BY updated_at DESC, external_id ASC "
                "LIMIT :limit"
            ),
            params=_make_params(
                TemplateParamSpec("tenant_key", "uuid", required=False),
                TemplateParamSpec("updated_since", "timestamp", required=False),
                TemplateParamSpec("limit", "integer", required=False, default=1000),
            ),
            max_rows=50000,
            timeout_seconds=30,
            description="Read-only service inventory projection",
        ),
        "generic_relationships_v1": QueryTemplate(
            template_ref="generic_relationships_v1",
            engine="postgres",
            signal_type="relationships",
            sql=(
                "SELECT source_external_id, target_external_id, relation_type, updated_at "
                "FROM inventory_relationships_readonly "
                "WHERE (:relation_type::text IS NULL OR relation_type = :relation_type) "
                "AND (:updated_since::timestamptz IS NULL OR updated_at >= :updated_since) "
                "ORDER BY updated_at DESC "
                "LIMIT :limit"
            ),
            params=_make_params(
                TemplateParamSpec("relation_type", "string", max_length=64, required=False),
                TemplateParamSpec("updated_since", "timestamp", required=False),
                TemplateParamSpec("limit", "integer", required=False, default=2000),
            ),
            max_rows=50000,
            timeout_seconds=45,
            description="Read-only entity relationship projection",
        ),
        "servicenow_cmdb_ci_v1": QueryTemplate(
            template_ref="servicenow_cmdb_ci_v1",
            engine="rest_endpoint",
            signal_type="entities",
            sql="/api/now/table/cmdb_ci",
            params=_make_params(
                TemplateParamSpec("sysparm_query", "string", max_length=256, required=False),
                TemplateParamSpec("limit", "integer", required=False, default=500),
            ),
            max_rows=10000,
            timeout_seconds=30,
            description="Allowlisted ServiceNow CMDB CI table projection",
        ),
    }
)


def _validate_param_value(spec: TemplateParamSpec, raw_value: Any) -> Any:
    if raw_value is None:
        if spec.required:
            raise ValueError(f"Required parameter '{spec.name}' cannot be null")
        return None

    if spec.param_type == "string":
        if not isinstance(raw_value, str):
            raise ValueError(f"Parameter '{spec.name}' must be a string")
        if "\x00" in raw_value:
            raise ValueError(f"Parameter '{spec.name}' contains invalid NUL byte")
        if len(raw_value) > spec.max_length:
            raise ValueError(
                f"Parameter '{spec.name}' exceeds max_length {spec.max_length}"
            )
        return raw_value

    if spec.param_type == "integer":
        if isinstance(raw_value, bool) or not isinstance(raw_value, int):
            raise ValueError(f"Parameter '{spec.name}' must be an integer")
        if spec.name == "limit" and (raw_value < 1 or raw_value > MAX_TEMPLATE_ROWS):
            raise ValueError(
                f"Parameter 'limit' must be between 1 and {MAX_TEMPLATE_ROWS}"
            )
        return raw_value

    if spec.param_type == "timestamp":
        if isinstance(raw_value, datetime):
            return raw_value.isoformat()
        if not isinstance(raw_value, str):
            raise ValueError(f"Parameter '{spec.name}' must be an ISO-8601 timestamp")
        candidate = raw_value.strip()
        if candidate.endswith("Z"):
            candidate = candidate[:-1] + "+00:00"
        try:
            datetime.fromisoformat(candidate)
        except ValueError as exc:
            raise ValueError(
                f"Parameter '{spec.name}' must be a valid ISO-8601 timestamp"
            ) from exc
        return raw_value.strip()

    if spec.param_type == "uuid":
        if isinstance(raw_value, UUID):
            return str(raw_value)
        if not isinstance(raw_value, str):
            raise ValueError(f"Parameter '{spec.name}' must be a UUID string")
        try:
            return str(UUID(raw_value))
        except ValueError as exc:
            raise ValueError(f"Parameter '{spec.name}' must be a valid UUID") from exc

    raise ValueError(f"Unsupported parameter type '{spec.param_type}'")


def resolve_allowlisted_template(
    template_ref: str,
    params: dict[str, Any] | None = None,
    *,
    max_rows: int | None = None,
    timeout_seconds: int | None = None,
) -> ResolvedQuery:
    """Resolve a static allowlisted read-only query template with typed parameter binding.

    Strictly forbids arbitrary SQL strings or unknown template references.
    """
    if not isinstance(template_ref, str) or not template_ref.strip():
        raise ValueError("template_ref must be a non-empty string")
    ref = template_ref.strip()
    if (
        any(ch.isspace() for ch in ref)
        or any(marker in ref for marker in _SQL_INJECTION_MARKERS)
        or not _TEMPLATE_REF_RE.match(ref)
    ):
        raise ValueError(
            f"Arbitrary SQL or invalid template_ref rejected: {template_ref!r}"
        )

    template = ALLOWLISTED_QUERY_TEMPLATES.get(ref)
    if template is None:
        raise ValueError(f"Unknown or non-allowlisted template_ref: {ref!r}")

    supplied = dict(params or {})
    unknown_keys = sorted(set(supplied.keys()) - set(template.params.keys()))
    if unknown_keys:
        raise ValueError(
            f"Unsupported parameters for template '{ref}': {', '.join(unknown_keys)}"
        )

    bound: dict[str, Any] = {}
    for name, spec in template.params.items():
        if name in supplied:
            bound[name] = _validate_param_value(spec, supplied[name])
        elif spec.required:
            raise ValueError(f"Missing required parameter '{name}' for template '{ref}'")
        else:
            bound[name] = spec.default

    effective_max_rows = template.max_rows if max_rows is None else max_rows
    if (
        isinstance(effective_max_rows, bool)
        or not isinstance(effective_max_rows, int)
        or effective_max_rows < 1
        or effective_max_rows > MAX_TEMPLATE_ROWS
    ):
        raise ValueError(f"max_rows must be between 1 and {MAX_TEMPLATE_ROWS}")
    effective_max_rows = min(effective_max_rows, template.max_rows)
    if "limit" in bound and isinstance(bound["limit"], int):
        if bound["limit"] > effective_max_rows:
            raise ValueError(
                f"Parameter 'limit' ({bound['limit']}) exceeds max_rows ({effective_max_rows})"
            )

    effective_timeout = (
        template.timeout_seconds if timeout_seconds is None else timeout_seconds
    )
    if (
        isinstance(effective_timeout, bool)
        or not isinstance(effective_timeout, int)
        or effective_timeout < 1
        or effective_timeout > MAX_TEMPLATE_TIMEOUT_SECONDS
    ):
        raise ValueError(
            f"timeout_seconds must be between 1 and {MAX_TEMPLATE_TIMEOUT_SECONDS}"
        )

    return ResolvedQuery(
        template_ref=template.template_ref,
        engine=template.engine,
        signal_type=template.signal_type,
        sql=template.sql,
        bound_params=MappingProxyType(bound),
        max_rows=effective_max_rows,
        timeout_seconds=min(effective_timeout, template.timeout_seconds),
    )


render_allowlisted_query = resolve_allowlisted_template

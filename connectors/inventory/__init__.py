"""Optional CMDB & generic read-only inventory adapter runtime (Phase 53)."""

from connectors.inventory.adapters import (
    BaseInventoryAdapter,
    CmdbGenericApiAdapter,
    CmdbServiceNowAdapter,
    CsvFileDropAdapter,
    ReadonlyDbAllowlistedAdapter,
    StandaloneNoCmdbAdapter,
    build_inventory_adapter,
    parse_csv_inventory_rows,
    validate_inventory_adapter_config,
)
from connectors.inventory.reconciler import (
    MAX_APPLY_BATCH_SIZE,
    ReconciliationEngine,
    ReconciliationPlan,
    apply_reconciliation_plan,
    approve_plan_transition,
    build_reconciliation_plan,
)
from connectors.inventory.templates import (
    ALLOWLISTED_QUERY_TEMPLATES,
    MAX_TEMPLATE_ROWS,
    MAX_TEMPLATE_TIMEOUT_SECONDS,
    QueryTemplate,
    ResolvedQuery,
    render_allowlisted_query,
    resolve_allowlisted_template,
)

__all__ = [
    "ALLOWLISTED_QUERY_TEMPLATES",
    "BaseInventoryAdapter",
    "CmdbGenericApiAdapter",
    "CmdbServiceNowAdapter",
    "CsvFileDropAdapter",
    "MAX_APPLY_BATCH_SIZE",
    "MAX_TEMPLATE_ROWS",
    "MAX_TEMPLATE_TIMEOUT_SECONDS",
    "QueryTemplate",
    "ReadonlyDbAllowlistedAdapter",
    "ReconciliationEngine",
    "ReconciliationPlan",
    "ResolvedQuery",
    "StandaloneNoCmdbAdapter",
    "apply_reconciliation_plan",
    "approve_plan_transition",
    "build_inventory_adapter",
    "build_reconciliation_plan",
    "parse_csv_inventory_rows",
    "render_allowlisted_query",
    "resolve_allowlisted_template",
    "validate_inventory_adapter_config",
]

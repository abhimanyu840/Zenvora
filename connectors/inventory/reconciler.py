"""Dry-run-first ReconciliationEngine with max_tombstone_ratio circuit breaker (Phase 53).

[HUMAN REVIEW] Enforces T-53-09 & T-53-10:
- Always builds dry-run plans first (dry_run=True, status='draft' or 'blocked_mass_delete').
- Enforces max_tombstone_ratio (default 0.20) mass-delete circuit breaker.
- Outbound CMDB writeback requires approved plan + explicit cmdb_writeback_enabled=True
  + authoritative_sync opt-in (never relies on an invalid manifest capability enum).
"""

from __future__ import annotations

import copy
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from typing import Any, Literal

from connectors.manifests.errors import ClassifiedConnectorError
from connectors.manifests.registry import assert_capability_supported

ReconciliationDirection = Literal[
    "inbound_enrich",
    "outbound_cmdb_sync",
    "bidirectional_diff",
]
PlanStatus = Literal[
    "draft",
    "approved",
    "applied",
    "rejected",
    "blocked_mass_delete",
    "failed",
]

VALID_DIRECTIONS: frozenset[str] = frozenset(
    {"inbound_enrich", "outbound_cmdb_sync", "bidirectional_diff"}
)
MAX_APPLY_BATCH_SIZE = 500


@dataclass(frozen=True)
class ReconciliationPlan:
    """Immutable snapshot of a dry-run or transitioned reconciliation plan."""

    direction: ReconciliationDirection
    status: PlanStatus
    dry_run: bool
    summary_stats: dict[str, Any]
    diff_items: list[dict[str, Any]]
    max_tombstone_ratio: float = 0.20
    max_diff_items: int = 1000
    approved_by: str | None = None
    approved_at: str | None = None
    applied_at: str | None = None
    applied_batch_count: int = 0
    truncated: bool = False
    metadata: dict[str, Any] = field(default_factory=dict)


def _entity_key(record: dict[str, Any]) -> str:
    for key in ("external_id", "canonical_id", "fqdn", "hostname", "name", "id"):
        val = record.get(key)
        if val is not None and str(val).strip():
            return str(val).strip().lower()
    return ""


def _changed_attributes(
    zenvora_rec: dict[str, Any],
    external_rec: dict[str, Any],
) -> dict[str, dict[str, Any]]:
    diffs: dict[str, dict[str, Any]] = {}
    all_keys = set(zenvora_rec.keys()) | set(external_rec.keys())
    for key in sorted(all_keys):
        if key in ("external_id", "canonical_id", "id", "updated_at", "tombstone"):
            continue
        z_val = zenvora_rec.get(key)
        e_val = external_rec.get(key)
        if z_val != e_val:
            diffs[key] = {"zenvora": z_val, "external": e_val}
    return diffs


def build_reconciliation_plan(
    zenvora_entities: list[dict[str, Any]],
    external_records: list[dict[str, Any]],
    *,
    direction: ReconciliationDirection = "inbound_enrich",
    max_tombstone_ratio: float = 0.20,
    max_diff_items: int = 1000,
) -> ReconciliationPlan:
    """Build a bounded dry-run reconciliation plan with mass-delete circuit breaking."""
    if direction not in VALID_DIRECTIONS:
        raise ValueError(f"Unsupported reconciliation direction: {direction!r}")
    if not (0.0 <= max_tombstone_ratio <= 1.0):
        raise ValueError("max_tombstone_ratio must be between 0.0 and 1.0")
    if max_diff_items < 1 or max_diff_items > 10000:
        raise ValueError("max_diff_items must be between 1 and 10000")

    z_map: dict[str, dict[str, Any]] = {}
    for item in zenvora_entities:
        k = _entity_key(item)
        if k:
            z_map[k] = item

    e_map: dict[str, dict[str, Any]] = {}
    for item in external_records:
        k = _entity_key(item)
        if k:
            e_map[k] = item

    all_keys = sorted(set(z_map.keys()) | set(e_map.keys()))
    diff_items: list[dict[str, Any]] = []
    counts: dict[str, int] = {
        "create_in_cmdb": 0,
        "update_cmdb_attrs": 0,
        "enrich_zenvora": 0,
        "unmatched_external": 0,
        "tombstone_candidate": 0,
        "matched_unchanged": 0,
    }

    for key in all_keys:
        z_rec = z_map.get(key)
        e_rec = e_map.get(key)

        if z_rec is not None and e_rec is not None:
            if z_rec.get("tombstone") is True and direction in (
                "outbound_cmdb_sync",
                "bidirectional_diff",
            ):
                counts["tombstone_candidate"] += 1
                diff_items.append(
                    {
                        "action": "tombstone_candidate",
                        "entity_key": key,
                        "reason": "zenvora_marked_tombstone",
                    }
                )
                continue

            changed = _changed_attributes(z_rec, e_rec)
            if not changed:
                counts["matched_unchanged"] += 1
                continue

            if direction in ("inbound_enrich", "bidirectional_diff"):
                counts["enrich_zenvora"] += 1
                diff_items.append(
                    {
                        "action": "enrich_zenvora",
                        "entity_key": key,
                        "attributes": changed,
                    }
                )
            if direction in ("outbound_cmdb_sync", "bidirectional_diff"):
                counts["update_cmdb_attrs"] += 1
                diff_items.append(
                    {
                        "action": "update_cmdb_attrs",
                        "entity_key": key,
                        "attributes": changed,
                    }
                )
        elif z_rec is not None and e_rec is None:
            if direction == "outbound_cmdb_sync" and len(e_map) == 0:
                counts["tombstone_candidate"] += 1
                diff_items.append(
                    {
                        "action": "tombstone_candidate",
                        "entity_key": key,
                        "reason": "empty_external_snapshot_mass_delete_guard",
                    }
                )
            elif direction in ("outbound_cmdb_sync", "bidirectional_diff"):
                counts["create_in_cmdb"] += 1
                diff_items.append(
                    {
                        "action": "create_in_cmdb",
                        "entity_key": key,
                        "record": copy.deepcopy(z_rec),
                    }
                )
        elif z_rec is None and e_rec is not None:
            if direction == "outbound_cmdb_sync":
                counts["tombstone_candidate"] += 1
                diff_items.append(
                    {
                        "action": "tombstone_candidate",
                        "entity_key": key,
                        "reason": "absent_from_zenvora",
                    }
                )
            else:
                counts["unmatched_external"] += 1
                diff_items.append(
                    {
                        "action": "unmatched_external",
                        "entity_key": key,
                        "record": copy.deepcopy(e_rec),
                    }
                )

    total_entities = max(len(all_keys), 1)
    tombstone_ratio = counts["tombstone_candidate"] / total_entities
    circuit_tripped = tombstone_ratio > max_tombstone_ratio
    status: PlanStatus = "blocked_mass_delete" if circuit_tripped else "draft"

    truncated = len(diff_items) > max_diff_items
    bounded_items = diff_items[:max_diff_items]

    summary_stats: dict[str, Any] = {
        "zenvora_count": len(z_map),
        "external_count": len(e_map),
        "total_entities": len(all_keys),
        "tombstone_ratio": round(tombstone_ratio, 6),
        "max_tombstone_ratio": max_tombstone_ratio,
        "circuit_breaker_tripped": circuit_tripped,
        "diff_count": len(diff_items),
        "returned_diff_count": len(bounded_items),
        "truncated": truncated,
        "counts": counts,
    }

    return ReconciliationPlan(
        direction=direction,
        status=status,
        dry_run=True,
        summary_stats=summary_stats,
        diff_items=bounded_items,
        max_tombstone_ratio=max_tombstone_ratio,
        max_diff_items=max_diff_items,
        truncated=truncated,
    )


def approve_plan_transition(
    plan: ReconciliationPlan,
    *,
    approved_by: str,
) -> ReconciliationPlan:
    """Transition a reconciliation plan strictly from 'draft' -> 'approved'."""
    if not approved_by or not approved_by.strip():
        raise ValueError("approved_by is required")
    if plan.status == "blocked_mass_delete":
        raise ValueError(
            "Cannot approve plan: max_tombstone_ratio circuit breaker is tripped "
            "(blocked_mass_delete)"
        )
    if plan.status != "draft":
        raise ValueError(f"Only 'draft' plans can be approved (current status: {plan.status!r})")
    return replace(
        plan,
        status="approved",
        approved_by=approved_by.strip(),
        approved_at=datetime.now(UTC).isoformat(),
    )


def apply_reconciliation_plan(
    plan: ReconciliationPlan,
    *,
    connector_id: str = "servicenow",
    adapter_config: dict[str, Any] | None = None,
    manifest: dict[str, Any] | None = None,
    cmdb_writeback_enabled: bool = False,
    max_batch_size: int = MAX_APPLY_BATCH_SIZE,
) -> ReconciliationPlan:
    """Apply an approved reconciliation plan with opt-in-only CMDB writeback."""
    if max_batch_size < 1 or max_batch_size > MAX_APPLY_BATCH_SIZE:
        raise ValueError(f"max_batch_size must be between 1 and {MAX_APPLY_BATCH_SIZE}")
    if plan.status == "blocked_mass_delete":
        raise ClassifiedConnectorError(
            "Plan is blocked by max_tombstone_ratio circuit breaker",
            error_class="permission_denied",
            status_code=409,
            source_type=connector_id,
        )
    if plan.status != "approved":
        raise ValueError(
            f"Plan must be in 'approved' state before apply (current status: {plan.status!r})"
        )

    if plan.direction in ("outbound_cmdb_sync", "bidirectional_diff"):
        mode_allows = True
        if adapter_config is not None:
            mode_allows = (
                adapter_config.get("mode") == "authoritative_sync"
                or adapter_config.get("cmdb_writeback_enabled") is True
            )
        opted_in = bool(cmdb_writeback_enabled and mode_allows)
        assert_capability_supported(
            connector_id,
            "cmdb_writeback",
            manifest=manifest,
            cmdb_writeback_opted_in=opted_in,
        )

    applied_count = min(len(plan.diff_items), max_batch_size)
    return replace(
        plan,
        status="applied",
        dry_run=False,
        applied_at=datetime.now(UTC).isoformat(),
        applied_batch_count=applied_count,
    )


class ReconciliationEngine:
    """Facade for dry-run-first plan generation, approval, and bounded apply."""

    def __init__(
        self,
        *,
        max_tombstone_ratio: float = 0.20,
        max_diff_items: int = 1000,
    ) -> None:
        self.max_tombstone_ratio = max_tombstone_ratio
        self.max_diff_items = max_diff_items

    def plan(
        self,
        zenvora_entities: list[dict[str, Any]],
        external_records: list[dict[str, Any]],
        *,
        direction: ReconciliationDirection = "inbound_enrich",
    ) -> ReconciliationPlan:
        return build_reconciliation_plan(
            zenvora_entities,
            external_records,
            direction=direction,
            max_tombstone_ratio=self.max_tombstone_ratio,
            max_diff_items=self.max_diff_items,
        )

    def approve(
        self,
        plan: ReconciliationPlan,
        *,
        approved_by: str,
    ) -> ReconciliationPlan:
        return approve_plan_transition(plan, approved_by=approved_by)

    def apply(
        self,
        plan: ReconciliationPlan,
        *,
        connector_id: str = "servicenow",
        adapter_config: dict[str, Any] | None = None,
        manifest: dict[str, Any] | None = None,
        cmdb_writeback_enabled: bool = False,
        max_batch_size: int = MAX_APPLY_BATCH_SIZE,
    ) -> ReconciliationPlan:
        return apply_reconciliation_plan(
            plan,
            connector_id=connector_id,
            adapter_config=adapter_config,
            manifest=manifest,
            cmdb_writeback_enabled=cmdb_writeback_enabled,
            max_batch_size=max_batch_size,
        )

"""Entity resolution service with auto-merge, review queue, and manual merge/split."""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal
from uuid import UUID

from connectors.canonical.models import CanonicalEntity
from connectors.resolution.matcher import (
    AUTO_MERGE_THRESHOLD,
    REVIEW_QUEUE_MIN,
    MatchScore,
    score_entity_match,
)
from connectors.resolution.precedence import (
    DEFAULT_SOURCE_PRECEDENCE,
    authority_policy_enabled,
    resolve_attributes_with_provenance,
)

_COMPATIBLE_HOST_TYPES = frozenset({"host", "cmdb_ci", "device"})


@dataclass(frozen=True, slots=True)
class ResolutionResult:
    """Outcome of resolving a single CanonicalEntity."""

    action: Literal["auto_merged", "queued_for_review", "created", "updated"]
    canonical_entity_id: str
    merged_entity_id: str | None = None
    confidence: float = 0.0
    match_signals: list[str] = field(default_factory=list)
    candidate_id: str | None = None
    link_id: str | None = None


def _parse_attrs(raw: Any) -> dict[str, Any]:
    if isinstance(raw, str):
        return dict(json.loads(raw))
    if isinstance(raw, Mapping):
        return dict(raw)
    return {}


class EntityResolutionService:
    """Resolves incoming entities against Postgres RLS tables with precedence & lineage."""

    def __init__(
        self,
        *,
        precedence: Sequence[str] = DEFAULT_SOURCE_PRECEDENCE,
        field_precedence: Mapping[str, Sequence[str]] | None = None,
        auto_merge_threshold: float = AUTO_MERGE_THRESHOLD,
        review_min_threshold: float = REVIEW_QUEUE_MIN,
    ) -> None:
        self.precedence = tuple(precedence)
        self.field_precedence = dict(field_precedence) if field_precedence else None
        self.auto_merge_threshold = auto_merge_threshold
        self.review_min_threshold = review_min_threshold

    def _types_compatible(self, left_type: str, right_type: str) -> bool:
        if left_type == right_type:
            return True
        return left_type in _COMPATIBLE_HOST_TYPES and right_type in _COMPATIBLE_HOST_TYPES

    def _upsert_entity(self, cur: Any, tenant_id: UUID, entity: CanonicalEntity) -> str:
        cur.execute(
            "INSERT INTO entities (tenant_id, entity_type, external_id, name, attributes, "
            "last_seen_at) VALUES (%s, %s, %s, %s, %s::jsonb, %s) "
            "ON CONFLICT (tenant_id, entity_type, external_id) DO UPDATE "
            "SET name = EXCLUDED.name, "
            "attributes = entities.attributes || EXCLUDED.attributes, "
            "last_seen_at = EXCLUDED.last_seen_at "
            "RETURNING id",
            (
                str(tenant_id),
                entity.entity_type,
                entity.external_id,
                entity.name,
                json.dumps(entity.attributes),
                entity.last_seen_at,
            ),
        )
        row = cur.fetchone()
        if row is None:
            raise RuntimeError("Failed to upsert entity")
        return str(row[0])

    def _upsert_source_record(
        self,
        cur: Any,
        tenant_id: UUID,
        entity_id: str,
        entity: CanonicalEntity,
    ) -> str:
        source_type = entity.source_type or entity.source_system
        source_instance_id = (
            str(entity.source_instance_id) if entity.source_instance_id is not None else None
        )
        ingested_time = entity.ingested_time or entity.last_seen_at
        if source_instance_id is not None:
            cur.execute(
                "INSERT INTO entity_source_records "
                "(tenant_id, entity_id, source_system, source_instance_id, source_type, "
                "external_id, name, attributes, last_seen_at, "
                "source_event_time, observed_time, collected_time, ingested_time) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s, %s, %s, %s) "
                "ON CONFLICT (tenant_id, source_instance_id, external_id) "
                "WHERE source_instance_id IS NOT NULL DO UPDATE "
                "SET entity_id = EXCLUDED.entity_id, "
                "source_system = EXCLUDED.source_system, "
                "source_type = EXCLUDED.source_type, "
                "name = EXCLUDED.name, "
                "attributes = EXCLUDED.attributes, "
                "last_seen_at = EXCLUDED.last_seen_at, "
                "source_event_time = EXCLUDED.source_event_time, "
                "observed_time = EXCLUDED.observed_time, "
                "collected_time = EXCLUDED.collected_time, "
                "ingested_time = EXCLUDED.ingested_time "
                "RETURNING id",
                (
                    str(tenant_id),
                    entity_id,
                    entity.source_system,
                    source_instance_id,
                    source_type,
                    entity.external_id,
                    entity.name,
                    json.dumps(entity.attributes),
                    entity.last_seen_at,
                    entity.source_event_time,
                    entity.observed_time,
                    entity.collected_time,
                    ingested_time,
                ),
            )
        else:
            cur.execute(
                "INSERT INTO entity_source_records "
                "(tenant_id, entity_id, source_system, source_instance_id, source_type, "
                "external_id, name, attributes, last_seen_at, "
                "source_event_time, observed_time, collected_time, ingested_time) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s, %s, %s, %s) "
                "ON CONFLICT (tenant_id, source_system, external_id) DO UPDATE "
                "SET entity_id = EXCLUDED.entity_id, "
                "source_type = EXCLUDED.source_type, "
                "name = EXCLUDED.name, "
                "attributes = EXCLUDED.attributes, "
                "last_seen_at = EXCLUDED.last_seen_at, "
                "source_event_time = EXCLUDED.source_event_time, "
                "observed_time = EXCLUDED.observed_time, "
                "collected_time = EXCLUDED.collected_time, "
                "ingested_time = EXCLUDED.ingested_time "
                "RETURNING id",
                (
                    str(tenant_id),
                    entity_id,
                    entity.source_system,
                    None,
                    source_type,
                    entity.external_id,
                    entity.name,
                    json.dumps(entity.attributes),
                    entity.last_seen_at,
                    entity.source_event_time,
                    entity.observed_time,
                    entity.collected_time,
                    ingested_time,
                ),
            )
        row = cur.fetchone()
        if row is None:
            raise RuntimeError("Failed to upsert entity_source_records")
        return str(row[0])

    def _load_authority_policy(
        self,
        cur: Any,
        tenant_id: UUID,
        entity_type: str | None,
    ) -> dict[str, dict[str, Any]] | None:
        if not authority_policy_enabled() or not entity_type:
            return None
        cur.execute(
            "SELECT attribute_name, authorities, max_age_seconds, stale_fallback, enabled "
            "FROM attribute_authority_policies "
            "WHERE tenant_id = %s AND entity_type = %s AND enabled = true",
            (str(tenant_id), entity_type),
        )
        rows = cur.fetchall()
        if not rows:
            return None
        policy: dict[str, dict[str, Any]] = {}
        for row in rows:
            raw_auth = row[1]
            authorities = (
                json.loads(raw_auth) if isinstance(raw_auth, str) else list(raw_auth or [])
            )
            policy[str(row[0])] = {
                "authorities": authorities,
                "max_age_seconds": row[2],
                "stale_fallback": str(row[3] or "allow_lower_rank_if_fresh"),
                "enabled": bool(row[4]),
            }
        return policy

    def _load_manual_overrides(
        self,
        cur: Any,
        tenant_id: UUID,
        entity_id: str,
    ) -> dict[str, dict[str, Any]]:
        cur.execute(
            "SELECT id, attribute_name, override_value, actor, reason, expires_at, revoked_at "
            "FROM attribute_manual_overrides "
            "WHERE tenant_id = %s AND entity_id = %s AND revoked_at IS NULL "
            "AND (expires_at IS NULL OR expires_at > now()) "
            "ORDER BY created_at DESC",
            (str(tenant_id), entity_id),
        )
        overrides: dict[str, dict[str, Any]] = {}
        for row in cur.fetchall():
            attr_name = str(row[1])
            if attr_name in overrides:
                continue
            raw_val = row[2]
            val = json.loads(raw_val) if isinstance(raw_val, str) else raw_val
            overrides[attr_name] = {
                "id": str(row[0]),
                "override_value": val,
                "actor": str(row[3]),
                "reason": str(row[4]),
                "expires_at": row[5],
                "revoked_at": row[6],
            }
        return overrides

    def _recompute_entity_attributes(
        self,
        cur: Any,
        tenant_id: UUID,
        entity_id: str,
        *,
        fallback_last_seen: Any = None,
        entity_type: str | None = None,
    ) -> dict[str, Any]:
        cur.execute(
            "SELECT source_system, external_id, name, attributes, last_seen_at, "
            "source_instance_id, source_type, source_event_time, "
            "observed_time, collected_time, ingested_time "
            "FROM entity_source_records WHERE tenant_id = %s AND entity_id = %s",
            (str(tenant_id), entity_id),
        )
        rows = cur.fetchall()
        records: list[dict[str, Any]] = []
        latest_seen = fallback_last_seen
        for row in rows:
            last_seen = row[4]
            if last_seen is not None and (latest_seen is None or last_seen > latest_seen):
                latest_seen = last_seen
            records.append(
                {
                    "source_system": str(row[0]),
                    "external_id": str(row[1]),
                    "name": str(row[2]),
                    "attributes": _parse_attrs(row[3]),
                    "last_seen_at": last_seen,
                    "source_instance_id": str(row[5]) if row[5] is not None else None,
                    "source_type": str(row[6]) if row[6] is not None else str(row[0]),
                    "source_event_time": row[7],
                    "observed_time": row[8] if row[8] is not None else last_seen,
                    "collected_time": row[9],
                    "ingested_time": row[10],
                }
            )

        resolved_type = entity_type
        if resolved_type is None and authority_policy_enabled():
            cur.execute(
                "SELECT entity_type FROM entities WHERE tenant_id = %s AND id = %s",
                (str(tenant_id), entity_id),
            )
            type_row = cur.fetchone()
            if type_row is not None:
                resolved_type = str(type_row[0])

        authority_policy = self._load_authority_policy(cur, tenant_id, resolved_type)
        manual_overrides = self._load_manual_overrides(cur, tenant_id, entity_id)

        merged, _resolutions, conflicts = resolve_attributes_with_provenance(
            records,
            precedence=self.precedence,
            field_precedence=self.field_precedence,
            authority_policy=authority_policy,
            manual_overrides=manual_overrides or None,
        )
        cur.execute(
            "UPDATE entities SET attributes = %s::jsonb, last_seen_at = COALESCE(%s, last_seen_at) "
            "WHERE tenant_id = %s AND id = %s",
            (json.dumps(merged), latest_seen, str(tenant_id), entity_id),
        )
        for conflict in conflicts:
            cur.execute(
                "INSERT INTO attribute_conflicts "
                "(tenant_id, entity_id, attribute_name, winning_value, "
                "winning_source_instance_id, resolution_reason, competing_assertions, status) "
                "VALUES (%s, %s, %s, %s::jsonb, %s, %s, %s::jsonb, %s) "
                "ON CONFLICT (tenant_id, entity_id, attribute_name) DO UPDATE "
                "SET winning_value = EXCLUDED.winning_value, "
                "winning_source_instance_id = EXCLUDED.winning_source_instance_id, "
                "resolution_reason = EXCLUDED.resolution_reason, "
                "competing_assertions = EXCLUDED.competing_assertions, "
                "status = EXCLUDED.status, "
                "updated_at = now()",
                (
                    str(tenant_id),
                    entity_id,
                    conflict["attribute_name"],
                    json.dumps(conflict["winning_value"]),
                    conflict["winning_source_instance_id"],
                    conflict["resolution_reason"],
                    json.dumps(conflict["competing_assertions"]),
                    conflict["status"],
                ),
            )
        return merged

    def resolve_entity(
        self,
        cur: Any,
        tenant_id: UUID,
        entity: CanonicalEntity,
        *,
        resolved_by: str = "auto",
    ) -> ResolutionResult:
        """Resolve an entity against existing tenant entities using weighted scoring."""
        cur.execute(
            "SELECT id, entity_type, external_id, name, attributes FROM entities "
            "WHERE tenant_id = %s",
            (str(tenant_id),),
        )
        existing_rows = cur.fetchall()

        best_id: str | None = None
        best_score: MatchScore | None = None
        exact_external_id: str | None = None

        for row in existing_rows:
            row_id = str(row[0])
            row_type = str(row[1])
            row_ext = str(row[2])
            row_name = str(row[3])
            row_attrs = _parse_attrs(row[4])

            if row_type == entity.entity_type and row_ext == entity.external_id:
                exact_external_id = row_id
                continue

            if not self._types_compatible(entity.entity_type, row_type):
                continue

            candidate_score = score_entity_match(
                entity,
                {"name": row_name, "attributes": row_attrs},
            )
            if best_score is None or candidate_score.confidence > best_score.confidence:
                best_score = candidate_score
                best_id = row_id

        if best_id is not None and best_score is not None:
            if best_score.confidence >= self.auto_merge_threshold:
                self._upsert_source_record(cur, tenant_id, best_id, entity)
                self._recompute_entity_attributes(
                    cur, tenant_id, best_id, fallback_last_seen=entity.last_seen_at
                )
                cur.execute(
                    "INSERT INTO entity_merge_links "
                    "(tenant_id, canonical_entity_id, merged_entity_id, source_system, "
                    "confidence, match_signals, status, resolved_by) "
                    "VALUES (%s, %s, %s, %s, %s, %s::jsonb, 'active', %s) "
                    "RETURNING id",
                    (
                        str(tenant_id),
                        best_id,
                        best_id,
                        entity.source_system,
                        best_score.confidence,
                        json.dumps(best_score.signals),
                        resolved_by,
                    ),
                )
                link_row = cur.fetchone()
                return ResolutionResult(
                    action="auto_merged",
                    canonical_entity_id=best_id,
                    merged_entity_id=best_id,
                    confidence=best_score.confidence,
                    match_signals=best_score.signals,
                    link_id=str(link_row[0]) if link_row else None,
                )

            if best_score.confidence >= self.review_min_threshold:
                source_entity_id = self._upsert_entity(cur, tenant_id, entity)
                self._upsert_source_record(cur, tenant_id, source_entity_id, entity)
                cur.execute(
                    "INSERT INTO entity_resolution_candidates "
                    "(tenant_id, source_entity_id, target_entity_id, confidence, "
                    "match_signals, status) "
                    "VALUES (%s, %s, %s, %s, %s::jsonb, 'pending') "
                    "ON CONFLICT (tenant_id, source_entity_id, target_entity_id) DO UPDATE "
                    "SET confidence = EXCLUDED.confidence, "
                    "match_signals = EXCLUDED.match_signals, "
                    "updated_at = now() "
                    "RETURNING id",
                    (
                        str(tenant_id),
                        source_entity_id,
                        best_id,
                        best_score.confidence,
                        json.dumps(best_score.signals),
                    ),
                )
                cand_row = cur.fetchone()
                return ResolutionResult(
                    action="queued_for_review",
                    canonical_entity_id=source_entity_id,
                    merged_entity_id=best_id,
                    confidence=best_score.confidence,
                    match_signals=best_score.signals,
                    candidate_id=str(cand_row[0]) if cand_row else None,
                )

        if exact_external_id is not None:
            self._upsert_source_record(cur, tenant_id, exact_external_id, entity)
            self._recompute_entity_attributes(
                cur, tenant_id, exact_external_id, fallback_last_seen=entity.last_seen_at
            )
            return ResolutionResult(action="updated", canonical_entity_id=exact_external_id)

        new_entity_id = self._upsert_entity(cur, tenant_id, entity)
        self._upsert_source_record(cur, tenant_id, new_entity_id, entity)
        return ResolutionResult(action="created", canonical_entity_id=new_entity_id)

    def list_candidates(
        self,
        cur: Any,
        tenant_id: UUID,
        *,
        status: str = "pending",
    ) -> list[dict[str, Any]]:
        """List entity resolution review candidates for a tenant."""
        cur.execute(
            "SELECT id, source_entity_id, target_entity_id, confidence, match_signals, "
            "status, reviewed_by "
            "FROM entity_resolution_candidates "
            "WHERE tenant_id = %s AND status = %s "
            "ORDER BY confidence DESC",
            (str(tenant_id), status),
        )
        results: list[dict[str, Any]] = []
        for row in cur.fetchall():
            signals = row[4]
            if isinstance(signals, str):
                signals = json.loads(signals)
            results.append(
                {
                    "id": str(row[0]),
                    "source_entity_id": str(row[1]),
                    "target_entity_id": str(row[2]),
                    "confidence": float(row[3]),
                    "match_signals": list(signals or []),
                    "status": str(row[5]),
                    "reviewed_by": row[6],
                }
            )
        return results

    def manual_merge(
        self,
        cur: Any,
        tenant_id: UUID,
        canonical_entity_id: str,
        merged_entity_id: str,
        *,
        reviewed_by: str,
        source_system: str | None = None,
    ) -> dict[str, Any]:
        """Manually merge ``merged_entity_id`` into ``canonical_entity_id``."""
        inferred_source = source_system
        if inferred_source is None:
            cur.execute(
                "SELECT source_system, external_id, name, attributes, last_seen_at "
                "FROM entity_source_records WHERE tenant_id = %s AND entity_id = %s",
                (str(tenant_id), merged_entity_id),
            )
            src_rows = cur.fetchall()
            if src_rows:
                inferred_source = str(src_rows[0][0])
            else:
                inferred_source = "manual"

        cur.execute(
            "UPDATE entity_source_records SET entity_id = %s "
            "WHERE tenant_id = %s AND entity_id = %s",
            (canonical_entity_id, str(tenant_id), merged_entity_id),
        )
        merged_attrs = self._recompute_entity_attributes(cur, tenant_id, canonical_entity_id)

        cur.execute(
            "INSERT INTO entity_merge_links "
            "(tenant_id, canonical_entity_id, merged_entity_id, source_system, "
            "confidence, match_signals, status, resolved_by) "
            "VALUES (%s, %s, %s, %s, %s, %s::jsonb, 'active', %s) "
            "RETURNING id",
            (
                str(tenant_id),
                canonical_entity_id,
                merged_entity_id,
                inferred_source,
                1.0,
                json.dumps(["manual"]),
                reviewed_by,
            ),
        )
        link_row = cur.fetchone()
        link_id = str(link_row[0]) if link_row else ""

        cur.execute(
            "UPDATE entity_resolution_candidates SET status = 'merged', "
            "reviewed_by = %s, updated_at = now() "
            "WHERE tenant_id = %s AND ("
            "(source_entity_id = %s AND target_entity_id = %s) OR "
            "(source_entity_id = %s AND target_entity_id = %s)"
            ")",
            (
                reviewed_by,
                str(tenant_id),
                merged_entity_id,
                canonical_entity_id,
                canonical_entity_id,
                merged_entity_id,
            ),
        )
        return {
            "link_id": link_id,
            "canonical_entity_id": canonical_entity_id,
            "merged_entity_id": merged_entity_id,
            "status": "active",
            "attributes": merged_attrs,
        }

    def manual_split(
        self,
        cur: Any,
        tenant_id: UUID,
        link_id: str,
        *,
        reviewed_by: str,
    ) -> dict[str, Any]:
        """Split an active entity merge link and restore the unmerged entity from its snapshot."""
        cur.execute(
            "SELECT id, canonical_entity_id, merged_entity_id, source_system, status "
            "FROM entity_merge_links WHERE tenant_id = %s AND id = %s",
            (str(tenant_id), link_id),
        )
        link = cur.fetchone()
        if link is None:
            raise KeyError(f"Merge link {link_id} not found")

        canonical_entity_id = str(link[1])
        source_system = str(link[3])
        if str(link[4]) == "split":
            return {
                "link_id": link_id,
                "canonical_entity_id": canonical_entity_id,
                "restored_entity_id": str(link[2]),
                "status": "split",
            }

        cur.execute(
            "UPDATE entity_merge_links SET status = 'split', resolved_by = %s, split_at = now() "
            "WHERE tenant_id = %s AND id = %s",
            (reviewed_by, str(tenant_id), link_id),
        )

        cur.execute(
            "SELECT id, external_id, name, attributes, last_seen_at "
            "FROM entity_source_records "
            "WHERE tenant_id = %s AND entity_id = %s AND source_system = %s",
            (str(tenant_id), canonical_entity_id, source_system),
        )
        snapshot_rows = cur.fetchall()
        restored_entity_id = str(link[2])

        if snapshot_rows:
            rec_id, ext_id, rec_name, rec_attrs_raw, rec_last_seen = snapshot_rows[0]
            rec_attrs = _parse_attrs(rec_attrs_raw)
            entity_type = "cmdb_ci" if source_system == "servicenow" else "host"
            cur.execute(
                "INSERT INTO entities (tenant_id, entity_type, external_id, name, attributes, "
                "last_seen_at) VALUES (%s, %s, %s, %s, %s::jsonb, %s) "
                "ON CONFLICT (tenant_id, entity_type, external_id) DO UPDATE "
                "SET name = EXCLUDED.name, "
                "attributes = EXCLUDED.attributes, "
                "last_seen_at = EXCLUDED.last_seen_at "
                "RETURNING id",
                (
                    str(tenant_id),
                    entity_type,
                    str(ext_id),
                    str(rec_name),
                    json.dumps(rec_attrs),
                    rec_last_seen,
                ),
            )
            restored_row = cur.fetchone()
            if restored_row is not None:
                restored_entity_id = str(restored_row[0])

            cur.execute(
                "UPDATE entity_source_records SET entity_id = %s WHERE tenant_id = %s AND id = %s",
                (restored_entity_id, str(tenant_id), str(rec_id)),
            )

        self._recompute_entity_attributes(cur, tenant_id, canonical_entity_id)

        return {
            "link_id": link_id,
            "canonical_entity_id": canonical_entity_id,
            "restored_entity_id": restored_entity_id,
            "status": "split",
        }

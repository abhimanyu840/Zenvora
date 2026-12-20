"""Configurable source-of-truth precedence and attribute authority resolution."""

from __future__ import annotations

import json
import os
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from typing import Any

DEFAULT_SOURCE_PRECEDENCE: tuple[str, ...] = (
    "servicenow",
    "dynatrace",
    "manageengine",
    "agent",
)

VALID_STALE_FALLBACKS: frozenset[str] = frozenset(
    {"allow_lower_rank_if_fresh", "keep_last_known", "mark_unknown"}
)


def authority_policy_enabled() -> bool:
    """Return True when dual-read attribute authority policy evaluation is enabled."""
    return os.getenv("AUTHORITY_POLICY_ENABLED", "false").strip().lower() in {
        "1",
        "true",
        "yes",
    }


def _rank_source(source: str, precedence: Sequence[str]) -> tuple[int, str]:
    normalized = source.strip().lower()
    for idx, candidate in enumerate(precedence):
        if candidate.strip().lower() == normalized:
            return (idx, normalized)
    return (len(precedence), normalized)


def _parse_datetime(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        return value if value.tzinfo is not None else value.replace(tzinfo=UTC)
    if isinstance(value, str):
        cleaned = value.strip()
        if not cleaned:
            return None
        try:
            parsed = datetime.fromisoformat(cleaned.replace("Z", "+00:00"))
        except ValueError:
            return None
        return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=UTC)
    return None


def _match_authority_rank(
    source_instance_id: str | None,
    source_type: str | None,
    source_system: str,
    authorities: Sequence[str],
) -> int:
    normalized_authorities = [str(item).strip().lower() for item in authorities]
    if source_instance_id:
        inst_norm = source_instance_id.strip().lower()
        for idx, candidate in enumerate(normalized_authorities):
            if candidate == inst_norm:
                return idx
    for label in (source_type, source_system):
        if not label:
            continue
        label_norm = label.strip().lower()
        for idx, candidate in enumerate(normalized_authorities):
            if candidate == label_norm:
                return idx
    return len(normalized_authorities)


def _is_record_stale(
    rec: Mapping[str, Any],
    max_age_seconds: Any,
    ref_time: datetime,
) -> bool:
    if max_age_seconds is None:
        return False
    observed_time = _parse_datetime(rec.get("observed_time"))
    if observed_time is None:
        return True
    return (ref_time - observed_time).total_seconds() > float(max_age_seconds)


def _authority_sort_key(
    rec: Mapping[str, Any],
    rule: Mapping[str, Any],
    ref_time: datetime,
) -> tuple[int, int, float, float, str]:
    authorities = rule.get("authorities") or ()
    max_age_seconds = rule.get("max_age_seconds")
    stale_fallback = str(rule.get("stale_fallback") or "allow_lower_rank_if_fresh")
    raw_inst_id = rec.get("source_instance_id")
    source_instance_id = str(raw_inst_id).strip() if raw_inst_id is not None else None
    raw_source_type = rec.get("source_type")
    source_type = str(raw_source_type).strip() if raw_source_type is not None else None
    source_system = str(rec.get("source_system") or "unknown")

    rank = _match_authority_rank(source_instance_id, source_type, source_system, authorities)
    observed_time = _parse_datetime(rec.get("observed_time"))
    ingested_time = _parse_datetime(rec.get("ingested_time"))
    is_stale = _is_record_stale(rec, max_age_seconds, ref_time)

    obs_sort = -observed_time.timestamp() if observed_time is not None else float("inf")
    ing_sort = -ingested_time.timestamp() if ingested_time is not None else float("inf")
    inst_sort = (source_instance_id or "").lower()
    stale_flag = 1 if is_stale else 0
    if stale_fallback == "keep_last_known":
        return (rank, stale_flag, obs_sort, ing_sort, inst_sort)
    return (stale_flag, rank, obs_sort, ing_sort, inst_sort)


def _extract_override(
    entry: Any,
    ref_time: datetime,
) -> tuple[Any, dict[str, Any]] | None:
    if isinstance(entry, Mapping):
        if entry.get("revoked_at") is not None:
            return None
        expires_at = _parse_datetime(entry.get("expires_at"))
        if expires_at is not None and expires_at <= ref_time:
            return None
        val = entry.get("override_value") if "override_value" in entry else entry.get("value")
        if val is None or val == "":
            return None
        return val, dict(entry)
    if entry is None or entry == "":
        return None
    return entry, {}


def _canonical_value_key(value: Any) -> str:
    return json.dumps(value, sort_keys=True, default=str)


def resolve_attributes_with_provenance(
    records: Sequence[tuple[str, Mapping[str, Any]] | Mapping[str, Any]],
    *,
    precedence: Sequence[str] = DEFAULT_SOURCE_PRECEDENCE,
    field_precedence: Mapping[str, Sequence[str]] | None = None,
    authority_policy: Mapping[str, Mapping[str, Any]] | None = None,
    manual_overrides: Mapping[str, Any] | None = None,
    now: datetime | None = None,
) -> tuple[dict[str, Any], dict[str, dict[str, Any]], list[dict[str, Any]]]:
    """Resolve entity attributes with provenance and conflict detection.

    Evaluates:
    1. Active unexpired ``manual_overrides`` (highest precedence).
    2. When ``AUTHORITY_POLICY_ENABLED`` is true and ``authority_policy`` has an
       enabled rule for the attribute, ranks by authority list, ``max_age_seconds``,
       and ``stale_fallback`` (``allow_lower_rank_if_fresh``, ``keep_last_known``,
       ``mark_unknown``).
    3. Otherwise falls back to ``field_precedence`` / ``precedence``.

    Returns ``(merged_attrs, resolutions_by_attr, conflicts_list)`` without dropping
    competing non-winning assertions.
    """
    normalized_records: list[tuple[str, Mapping[str, Any], Mapping[str, Any]]] = []
    for rec in records:
        if isinstance(rec, Mapping):
            src = str(rec.get("source_system") or "unknown")
            attrs = rec.get("attributes")
            if isinstance(attrs, Mapping):
                normalized_records.append((src, attrs, rec))
        else:
            src, attrs = rec
            normalized_records.append(
                (str(src), attrs, {"source_system": str(src), "attributes": attrs})
            )

    all_keys: list[str] = []
    seen_keys: set[str] = set()
    for _, attrs, _ in normalized_records:
        for key in attrs:
            if key not in seen_keys:
                seen_keys.add(key)
                all_keys.append(key)
    if manual_overrides:
        for key in manual_overrides:
            if key not in seen_keys:
                seen_keys.add(key)
                all_keys.append(key)

    use_policy = authority_policy_enabled() and authority_policy is not None
    ref_time = _parse_datetime(now) or datetime.now(UTC)

    merged: dict[str, Any] = {}
    resolutions_by_attr: dict[str, dict[str, Any]] = {}
    conflicts: list[dict[str, Any]] = []

    for key in all_keys:
        rule: Mapping[str, Any] | None = None
        if use_policy and authority_policy is not None and key in authority_policy:
            candidate_rule = authority_policy[key]
            if candidate_rule.get("enabled", True):
                rule = candidate_rule

        if rule is not None:
            ranked = sorted(
                normalized_records,
                key=lambda item: _authority_sort_key(item[2], rule, ref_time),
            )
        else:
            order = (
                field_precedence[key]
                if field_precedence is not None and key in field_precedence
                else precedence
            )
            ranked = sorted(
                normalized_records,
                key=lambda item: _rank_source(item[0], order),
            )

        max_age_seconds = rule.get("max_age_seconds") if rule is not None else None
        stale_fallback = (
            str(rule.get("stale_fallback") or "allow_lower_rank_if_fresh")
            if rule is not None
            else "allow_lower_rank_if_fresh"
        )

        assertions: list[dict[str, Any]] = []
        for src, attrs, rec in ranked:
            if key not in attrs:
                continue
            val = attrs[key]
            if val is None or val == "":
                continue
            obs_dt = _parse_datetime(rec.get("observed_time"))
            ing_dt = _parse_datetime(rec.get("ingested_time"))
            raw_inst_id = rec.get("source_instance_id")
            inst_id = str(raw_inst_id) if raw_inst_id is not None else None
            raw_src_type = rec.get("source_type")
            src_type = str(raw_src_type) if raw_src_type is not None else src
            is_stale = (
                _is_record_stale(rec, max_age_seconds, ref_time) if rule is not None else False
            )
            assertions.append(
                {
                    "source_system": src,
                    "source_type": src_type,
                    "source_instance_id": inst_id,
                    "external_id": rec.get("external_id"),
                    "value": val,
                    "observed_time": obs_dt.isoformat() if obs_dt is not None else None,
                    "ingested_time": ing_dt.isoformat() if ing_dt is not None else None,
                    "is_stale": is_stale,
                }
            )

        override_resolved = (
            _extract_override(manual_overrides[key], ref_time)
            if manual_overrides and key in manual_overrides
            else None
        )

        winning_value: Any = None
        winning_inst_id: str | None = None
        resolution_reason = "source_precedence"

        if override_resolved is not None:
            winning_value, override_meta = override_resolved
            merged[key] = winning_value
            resolution_reason = "manual_override"
            resolutions_by_attr[key] = {
                "value": winning_value,
                "resolution_reason": resolution_reason,
                "winning_source_instance_id": None,
                "override_id": override_meta.get("id"),
                "actor": override_meta.get("actor"),
                "reason": override_meta.get("reason"),
            }
        elif assertions:
            if rule is not None and stale_fallback == "mark_unknown":
                fresh_assertions = [a for a in assertions if not a["is_stale"]]
                if fresh_assertions:
                    winner = fresh_assertions[0]
                    winning_value = winner["value"]
                    winning_inst_id = winner["source_instance_id"]
                    resolution_reason = "policy_authority"
                    merged[key] = winning_value
                else:
                    resolution_reason = "stale_fallback_mark_unknown"
                    winning_value = None
                    winning_inst_id = None
            else:
                winner = assertions[0]
                winning_value = winner["value"]
                winning_inst_id = winner["source_instance_id"]
                if rule is not None:
                    if winner["is_stale"]:
                        resolution_reason = "stale_fallback_keep_last_known"
                    elif any(a["is_stale"] for a in assertions):
                        resolution_reason = "stale_fallback_lower_rank_fresh"
                    else:
                        resolution_reason = "policy_authority"
                merged[key] = winning_value

            resolutions_by_attr[key] = {
                "value": winning_value,
                "resolution_reason": resolution_reason,
                "winning_source_instance_id": winning_inst_id,
            }

        distinct_values = {_canonical_value_key(a["value"]) for a in assertions}
        if len(assertions) >= 2 and len(distinct_values) >= 2:
            conflicts.append(
                {
                    "attribute_name": key,
                    "winning_value": winning_value,
                    "winning_source_instance_id": winning_inst_id,
                    "resolution_reason": resolution_reason,
                    "competing_assertions": assertions,
                    "status": "overridden" if resolution_reason == "manual_override" else "open",
                }
            )

    return merged, resolutions_by_attr, conflicts


def merge_attributes(
    records: Sequence[tuple[str, Mapping[str, Any]] | Mapping[str, Any]],
    *,
    precedence: Sequence[str] = DEFAULT_SOURCE_PRECEDENCE,
    field_precedence: Mapping[str, Sequence[str]] | None = None,
    authority_policy: Mapping[str, Mapping[str, Any]] | None = None,
    manual_overrides: Mapping[str, Any] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Merge entity attributes across source systems using configurable per-field precedence."""
    merged, _, _ = resolve_attributes_with_provenance(
        records,
        precedence=precedence,
        field_precedence=field_precedence,
        authority_policy=authority_policy,
        manual_overrides=manual_overrides,
        now=now,
    )
    return merged

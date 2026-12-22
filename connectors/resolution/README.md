# Cross-Source Entity Resolution Engine

## Overview

Scores cross-source entity identity matches using weighted signals, merges conflicting attributes with configurable source-of-truth precedence (plus feature-flagged authority policies and manual overrides), and persists canonical entities, lineage, review candidates, and manual merge/split links under Postgres RLS.

## Interface

Re-exported from `__init__.py` (`__all__`):

- [`matcher.py:AUTO_MERGE_THRESHOLD`] (`0.85`), [`matcher.py:REVIEW_QUEUE_MIN`] (`0.60`).
- [`matcher.py:MatchScore`] — Frozen dataclass (`confidence`, `signals`, `decision: "auto_merge" | "review" | "separate"`).
- [`matcher.py:score_entity_match`] — Scores two `CanonicalEntity` or mapping records across serial/cloud ID, FQDN, short hostname, and routable IP signals.
- [`precedence.py:DEFAULT_SOURCE_PRECEDENCE`] — `("servicenow", "dynatrace", "manageengine", "agent")`.
- [`precedence.py:merge_attributes`] — Returns merged attribute dict only (thin wrapper around `resolve_attributes_with_provenance`).
- [`service.py:ResolutionResult`] — Frozen dataclass (`action: "auto_merged" | "queued_for_review" | "created" | "updated"`, `canonical_entity_id`, optional `merged_entity_id`, `confidence`, `match_signals`, `candidate_id`, `link_id`).
- [`service.py:EntityResolutionService`] — Resolves entities against Postgres RLS tables via:
  - `resolve_entity(cur, tenant_id, entity, resolved_by="auto")`
  - `list_candidates(cur, tenant_id, status="pending")`
  - `manual_merge(cur, tenant_id, canonical_entity_id, merged_entity_id, reviewed_by=..., source_system=...)`
  - `manual_split(cur, tenant_id, link_id, reviewed_by=...)`

Direct imports from `precedence.py` (not re-exported in `__init__.py`):

- [`precedence.py:VALID_STALE_FALLBACKS`] — `{"allow_lower_rank_if_fresh", "keep_last_known", "mark_unknown"}`.
- [`precedence.py:authority_policy_enabled`] — Reads env var `AUTHORITY_POLICY_ENABLED` (`"1"`, `"true"`, `"yes"`, default `"false"`).
- [`precedence.py:resolve_attributes_with_provenance`] — Returns `(merged_attrs, resolutions_by_attr, conflicts_list)` without dropping competing assertions.

## Invariants

- [`matcher.py:score_entity_match`] — Signal weights are `max`-combined (not summed): serial or cloud_id match = `1.0`, normalized FQDN match = `0.90`, IP + short hostname = `0.85`, short hostname only = `0.65`, IP only = `0.55` (`< REVIEW_QUEUE_MIN`, stays `"separate"`). Only routable IPs via `normalize_ip` participate.
- [`precedence.py:resolve_attributes_with_provenance`] — Precedence order: (1) active unexpired, unrevoked `manual_overrides` (always win); (2) when `AUTHORITY_POLICY_ENABLED` is truthy and an enabled rule exists in `authority_policy`, rank by authority list (`source_instance_id` then `source_type` then `source_system`), `max_age_seconds`, and `stale_fallback`; (3) fallback to `field_precedence` / `precedence`. Records a conflict whenever `>= 2` assertions hold `>= 2` distinct canonical JSON values.
- [`service.py:EntityResolutionService._types_compatible`] — Only exact type matches or members of `_COMPATIBLE_HOST_TYPES` (`{"host", "cmdb_ci", "device"}`) are eligible for cross-source merge scoring.
- [`service.py:EntityResolutionService.resolve_entity`] — Queries strictly within `tenant_id` (`WHERE tenant_id = %s`). Auto-merges at `>= auto_merge_threshold` (`0.85`), queues in `entity_resolution_candidates` at `>= review_min_threshold` (`0.60`), updates exact `(entity_type, external_id)` matches, or inserts a new entity.
- [`service.py:EntityResolutionService._upsert_source_record`] — Uses partial unique index `(tenant_id, source_instance_id, external_id) WHERE source_instance_id IS NOT NULL` when `source_instance_id` is present, else `(tenant_id, source_system, external_id)`.

## Side Effects

- [`precedence.py:authority_policy_enabled`] — Reads `os.getenv("AUTHORITY_POLICY_ENABLED")`.
- [`service.py:EntityResolutionService`] — Reads/writes Postgres tables using the caller-provided cursor (caller must set `app.tenant_id` GUC and commit): `entities`, `entity_source_records`, `entity_merge_links`, `entity_resolution_candidates`, `attribute_conflicts`, `attribute_manual_overrides`, and (when `AUTHORITY_POLICY_ENABLED` is truthy) `attribute_authority_policies`.

## Verification

Run from repo root (with `PYTHONPATH=.;api`):

```powershell
$env:PYTHONPATH = ".;api"
python -m pytest connectors/tests/test_resolution.py -q
```

Full connectors test suite:

```powershell
$env:PYTHONPATH = ".;api"
python -m pytest connectors/tests -q
```

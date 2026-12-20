# Phase 53: Capability-Aware Connector Framework, Attribute-Level Authority & Optional CMDB/Inventory Reconciliation Runtime - Research

**Researched:** 2026-12-17
**Domain:** External-platform aggregation, capability-aware connectors, attribute-level authority resolution, and optional CMDB/inventory reconciliation
**Confidence:** HIGH

## Summary

Phase 53 is the runtime realization of Phase 48's external-platform aggregation and CMDB reconciliation contracts: `ADR-009` (`docs/adr/ADR-009-provenance-and-attribute-authority.md`), `ADR-011` (`docs/adr/ADR-011-capability-based-connectors.md`), and `ADR-012` (`docs/adr/ADR-012-optional-cmdb-and-generic-inventory.md`), backed by Draft 2020-12 JSON Schemas in `contracts/v1/`. Much of the schema and pure-function foundation already exists on disk from Phases 48–49: `source_instances`, `freshness_states`, `sync_checkpoints`, and additive provenance columns on `entity_source_records` are in `storage/postgres/migrations/00021_canonical_source_instances_provenance.sql:8-106` `[VERIFIED: storage/postgres/migrations/00021_canonical_source_instances_provenance.sql:8-106]`, and `connectors/resolution/precedence.py:18-167` already implements `authority_policy_enabled()` and `_authority_sort_key()` behind `AUTHORITY_POLICY_ENABLED` `[VERIFIED: connectors/resolution/precedence.py:18-167]`.

However, three runtime gaps remain before Phase 53 is complete:
1. **Capability-Aware Connector Framework:** None of the Python connectors (`connectors/servicenow/`, `connectors/dynatrace/`, `connectors/manageengine/`) or Go collectors (`collectors/internal/*`) publish or validate `connector-manifest.v1` manifests at runtime, nor do they classify failures into the 5-class error taxonomy (`auth_failed`, `permission_denied`, `rate_limited`, `unsupported_op`, `transient`) with strict no-retry rules for non-transient errors.
2. **Attribute-Level Authority & Conflict Engine:** `EntityResolutionService` (`connectors/resolution/service.py:44-160`) still writes `entity_source_records` using the legacy `(tenant_id, source_system, external_id)` key without `source_instance_id`, four-timestamp provenance, `authority_policy` lookup, `stale_fallback` modes (`allow_lower_rank_if_fresh`, `keep_last_known`, `mark_unknown`), non-winning assertion/conflict logging, or audited manual attribute overrides.
3. **Optional CMDB / Inventory Reconciliation Runtime:** `api/app/routers/topology.py:739-890` has only a basic `GET /api/v1/topology/cmdb-diff` and single-record `POST /api/v1/topology/cmdb-diff/create-record` for ServiceNow. There is no `inventory-adapter.v1` runtime (`standalone_no_cmdb`, `cmdb_servicenow`, `cmdb_generic_api`, `readonly_db_allowlisted`, `csv_file_drop`), no allowlisted named-template query registry (forbidding arbitrary SQL), and no dry-run-first reconciliation plan/diff/approval/apply workflow with `max_tombstone_ratio` circuit breaking.

**Primary recommendation:** Build Phase 53 in three vertical-slice waves: (1) Postgres schema `00025_phase53_connector_authority_cmdb.sql` (with `ENABLE` + `FORCE ROW LEVEL SECURITY` and `zenvora_app` grants) + `connector-manifest.v1` registry & 5-class error classifier, (2) attribute-level authority engine + conflict/override API wired into `EntityResolutionService` and existing connectors, and (3) `inventory-adapter.v1` allowlisted read-only adapter + dry-run-first CMDB reconciliation plan/approve/apply runtime.

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| Connector manifest registration & capability matrix | API / Backend (`api/` + `connectors/`) | Database / Storage (`connector_manifests` in Postgres) | Control plane validates `connector-manifest.v1` schemas, serves capability UI, and gates unsupported ops before scheduling |
| 5-class error taxonomy & bounded retry | API / Backend (`connectors/*/client.py`) & Collectors (`collectors/`) | Database / Storage (`sync_checkpoints`, `source_instances`) | Transport clients classify HTTP/RPC errors at call time and update `health_status` / `sync_status` without retry storms |
| Attribute-level authority & conflict resolution | API / Backend (`connectors/resolution/`) | Database / Storage (`attribute_authority_policies`, `attribute_conflicts`, `entity_source_records`, `audit_logs`) | Pure deterministic resolver evaluates rank, `observed_time` decay, `stale_fallback`, and manual overrides inside tenant RLS transactions |
| Optional CMDB / generic inventory adapters | API / Backend (`connectors/inventory/` + `api/app/routers/`) | Database / Storage (`inventory_adapters`, `reconciliation_plans`) | Allowlisted `template_ref` execution, SSRF/Vault `secret_ref` enforcement, and dry-run diff generation belong in the control plane |
| Reconciliation approval UI & conflict triage | Browser / Client (`ui/packages/`) | API / Backend (`api/app/routers/`) | UI renders capability badges, attribute conflict explanations, and dry-run reconciliation diffs; never executes raw SQL or direct vendor calls |

## Existing Codebase State & Phase 48/49 Primitives on Disk

### Contracts & ADRs Already Locked (Phase 48)
- `contracts/v1/connector-manifest.v1.schema.json:1-249` — Draft 2020-12 schema defining `runtime` (`"python_connector", "go_collector", "rust_agent_plugin", "webhook_adapter"`), `capabilities` with `support_level` (`"supported", "unsupported", "conditional"`), `auth_requirements`, `error_classification`, and `limits` `[VERIFIED: contracts/v1/connector-manifest.v1.schema.json:45-248]`.
- `contracts/v1/inventory-adapter.v1.schema.json:1-265` — Draft 2020-12 schema enforcing `"read_only": { "const": true }`, `"arbitrary_sql_forbidden": { "const": true }`, `adapter_kind` (`"native_zenvora", "cmdb_servicenow", "cmdb_generic_api", "readonly_db_allowlisted", "csv_file_drop"`), `mode` (`"standalone_no_cmdb", "cmdb_enrichment", "authoritative_sync"`), `allowlisted_queries`, and `reconciliation_policy` `[VERIFIED: contracts/v1/inventory-adapter.v1.schema.json:43-250]`.
- `contracts/v1/provenance.v1.schema.json:1-146` — Four-timestamp provenance (`source_event_time`, `observed_time`, `collected_time`, `ingested_time`), `resolution_reason` enum, and `manual_override` (`actor`, `reason`, `audit_log_id`, `expires_at`) `[VERIFIED: contracts/v1/provenance.v1.schema.json:44-144]`.
- `contracts/v1/entity.v1.schema.json:74-135` — `lifecycle_state` (`"discovered_staged", "active", "absent", "tombstoned"`) and nullable `cmdb_ref` `[VERIFIED: contracts/v1/entity.v1.schema.json:74-135]`.
- `tests/contracts/test_phase48_conformance.py` — 55 conformance tests passing via `python -m pytest tests\contracts\test_phase48_conformance.py -v` `[VERIFIED: tool run 2026-12-17, 55 passed in 1.21s]`.

### Database Primitives Already on Disk (Phase 49 & Core)
- `storage/postgres/migrations/00021_canonical_source_instances_provenance.sql:8-106` — Creates `source_instances` (`id`, `tenant_id`, `instance_key`, `source_type`, `operating_mode`, `secret_ref`, `health_status`, `cadence_seconds`), `freshness_states`, `sync_checkpoints`, and adds `source_instance_id`, `source_type`, `source_event_time`, `observed_time`, `collected_time`, `ingested_time`, `mapping_profile_id`, `mapping_profile_version`, `ingestion_mode`, `raw_record_ref`, `idempotency_key` to `entity_source_records` with `uidx_entity_source_records_instance_ext` `[VERIFIED: storage/postgres/migrations/00021_canonical_source_instances_provenance.sql:8-106]`.
- `storage/postgres/migrations/00005_rca_resolution_enterprise.sql:18-103` — Defines `entity_source_records`, `entity_merge_links`, `entity_resolution_candidates`, and immutable `audit_logs` (`trg_audit_logs_immutable`) `[VERIFIED: storage/postgres/migrations/00005_rca_resolution_enterprise.sql:18-103]`.
- Latest migration on disk is `00024_phase52_event_correlation.sql` (`storage/postgres/migrations/00024_phase52_event_correlation.sql:1-243`), so Phase 53 uses `00025_phase53_connector_authority_cmdb.sql` `[VERIFIED: storage/postgres/migrations/ directory listing]`.

### Connectors & API Layer Already on Disk
- `connectors/canonical/models.py:104-120` — `CanonicalEntity` already includes `source_instance_id: UUID | None = None`, `source_type: str | None = None`, `source_event_time`, `observed_time`, `collected_time`, `ingested_time` `[VERIFIED: connectors/canonical/models.py:114-119]`.
- `connectors/resolution/precedence.py:10-167` — Has `DEFAULT_SOURCE_PRECEDENCE = ("servicenow", "dynatrace", "manageengine", "agent")`, `authority_policy_enabled()` (`AUTHORITY_POLICY_ENABLED`), `_authority_sort_key()`, and `merge_attributes()` `[VERIFIED: connectors/resolution/precedence.py:10-167]`.
- `connectors/resolution/service.py:65-151` — `EntityResolutionService` still upserts `entity_source_records` on `(tenant_id, source_system, external_id)` without `source_instance_id` or `authority_policy` `[VERIFIED: connectors/resolution/service.py:95-151]`.
- `connectors/servicenow/client.py`, `connectors/dynatrace/client.py`, `connectors/manageengine/client.py` — Have SSRF validation and 429/5xx retry logic, but raise vendor-specific `*ClientError` without the 5-class error taxonomy or `connector-manifest.v1` declaration `[VERIFIED: connectors/servicenow/client.py:42-329, connectors/dynatrace/client.py:20-258, connectors/manageengine/client.py:20-241]`.
- `api/app/routers/sources_freshness.py:24-120` — Local-first read-only freshness API reading `source_instances`, `freshness_states`, `sync_checkpoints` `[VERIFIED: api/app/routers/sources_freshness.py:1-120]`.
- `api/app/routers/topology.py:739-890` — `GET /api/v1/topology/cmdb-diff`, `POST /api/v1/connectors/servicenow/sync`, `POST /api/v1/connectors/servicenow/webhook`, `POST /api/v1/topology/cmdb-diff/create-record` `[VERIFIED: api/app/routers/topology.py:739-890]`.
- `api/app/secrets.py:17-64` — `validate_secret_ref()` enforcing `vault://...`, `<mount>/<key>`, or `env:ZENVORA_*` `[VERIFIED: api/app/secrets.py:17-64]`.
- `api/app/rbac.py:12-91` — `VALID_ROLES = {"viewer", "operator", "admin", "auditor"}` and `ROLE_PERMISSIONS` (`connectors:sync`, `topology:read`, `resolution:read`, `resolution:write`, etc.) `[VERIFIED: api/app/rbac.py:12-91]`.

## Standard Stack

### Core
| Library | Version | Purpose | Why Standard |
|---------|---------|---------|--------------|
| Python | 3.11.9 | Control plane (`api/`) & connectors (`connectors/`) | Repo runtime in `api\.venv` and `AGENTS.md` `[VERIFIED: pytest output]` |
| FastAPI + Pydantic | v2 | REST endpoints, DTO validation, RBAC dependencies | Existing API framework (`api/app/main.py:47-50`) `[VERIFIED: api/app/main.py:47-50]` |
| psycopg | v3 | Sync/async Postgres queries under RLS (`app.tenant_id`) | Existing DB driver (`api/app/routers/resolution.py:11,76`) `[VERIFIED: api/app/routers/resolution.py:11,76]` |
| httpx | existing | Async HTTP client with SSRF pinning for connectors | Existing client in `connectors/*/client.py` `[VERIFIED: connectors/servicenow/client.py:170]` |
| jsonschema | 4.26.0 | Runtime/CI validation of `connector-manifest.v1` & `inventory-adapter.v1` | Used in `tests/contracts/test_phase48_conformance.py` `[VERIFIED: 48-07-SUMMARY.md:63]` |

### Supporting
| Library | Version | Purpose | When to Use |
|---------|---------|---------|-------------|
| Go | 1.26.1 | `collectors/internal/*` manifest declarations | Adding `Manifest()` metadata to Go collectors `[ASSUMED]` |
| pytest / anyio | 9.2.0 / 4.16.0 | Unit and integration tests in `api/` and `connectors/` | All Phase 53 verification `[VERIFIED: pytest output]` |

**Installation:** No new external packages are required (`jsonschema` is already in system Python; if needed in `api/.venv`, verify with user before installing per `AGENTS.md` package rules).

## Architecture Patterns

### System Architecture Diagram

```text
  External Sources (ServiceNow / Dynatrace / ManageEngine / Allowlisted DB / CSV)
         │
         ▼  (Vault secret_ref + SSRF DNS-pinning + 5-class Error Classifier)
  Connector / Adapter Runtime  ──► connector-manifest.v1 (supported/unsupported/conditional)
         │
         ├──► source_instances + sync_checkpoints + freshness_states (00021)
         │
         ▼  (CanonicalEntity + 4-timestamp provenance + source_instance_id)
  Attribute-Level Authority Engine (connectors/resolution/)
         ├──► Active manual_override (audit_logs) ──► wins
         ├──► Ranked fresh source (observed_time <= max_age_seconds) ──► wins
         ├──► Stale fallback (allow_lower_rank_if_fresh | keep_last_known | mark_unknown)
         └──► Non-winning assertions retained in entity_source_records + attribute_conflicts
         │
         ▼
  Optional CMDB / Inventory Reconciliation Runtime (Dry-Run-First)
         ├──► Plan (POST /reconciliation/plans -> bounded diff + tombstone ratio check)
         ├──► Approve (POST /reconciliation/plans/{id}/approve -> operator/admin RBAC + audit)
         └──► Apply (POST /reconciliation/plans/{id}/apply -> explicit opt-in only)
```

### Pattern 1: Capability-Aware Connector Manifest & 5-Class Error Classifier
Every Python connector (`servicenow`, `dynatrace`, `manageengine`, `inventory_adapter`) and Go collector registers a `connector-manifest.v1` JSON document.
- **Capabilities:** Verbatim enum from `contracts/v1/connector-manifest.v1.schema.json:202-221`: `"inventory_sync"`, `"relationship_sync"`, `"metric_poll"`, `"metric_stream"`, `"log_pull"`, `"event_pull"`, `"alert_webhook_ingest"`, `"alert_ack_writeback"`, `"alert_resolve_writeback"`, `"incremental_checkpoint"`, `"full_sync_snapshot"`, `"delete_tombstone_feed"`, `"backfill_range"`, `"topology_l2_l3"`, `"topology_san"`, `"flow_ingest"`, `"autodiscovery_probe"`, `"profile_pack_execution"`.
- **Support levels:** `"supported"`, `"unsupported"`, `"conditional"` (with mandatory `condition` string).
- **5-Class Error Taxonomy:** Verbatim enum from `contracts/v1/connector-manifest.v1.schema.json:137-143`: `"auth_failed"`, `"permission_denied"`, `"rate_limited"`, `"unsupported_op"`, `"transient"`.
- **Retry discipline:** Only `"rate_limited"` and `"transient"` are retried with bounded exponential backoff; `"auth_failed"`, `"permission_denied"`, and `"unsupported_op"` fail fast and update `source_instances.health_status` (`credential_error` for auth/perm) without retry storms.
- **Unsupported op guard:** Calling an `"unsupported"` capability on a connector must raise/return `unsupported_op` immediately (HTTP `501` or structured `422`), never simulate success.

### Pattern 2: Attribute-Level Authority & Non-Destructive Conflict Quarantine
Extend `connectors/resolution/precedence.py` and `connectors/resolution/service.py`:
- **Policy resolution:** Lookup per `(tenant_id, entity_type, attribute_name)` (falling back to wildcard `entity_type = '*'` or `DEFAULT_SOURCE_PRECEDENCE` when `AUTHORITY_POLICY_ENABLED=false` or no tenant rule exists).
- **Deterministic tie-breaking:**
  1. Active, unexpired `manual_override` (backed by immutable `audit_logs` row).
  2. Highest-ranked authority (`source_instance_id` match before `source_type` match) with non-null, non-empty value and `(now - observed_time) <= max_age_seconds`.
  3. `stale_fallback` when all higher-ranked sources are stale: `"allow_lower_rank_if_fresh"`, `"keep_last_known"`, or `"mark_unknown"`.
  4. Tie-breaker for equal rank: newest `observed_time`, then newest `ingested_time`, then lexicographically smallest `source_instance_id`.
- **Non-destructive conflict logging:** Whenever two or more active `entity_source_records` disagree on an attribute value for an entity, retain all assertions in `entity_source_records` (keyed by `(tenant_id, source_instance_id, external_id)`) and record/update an `attribute_conflicts` row with `winning_value`, `winning_source_instance_id`, `resolution_reason`, and `competing_assertions` JSONB (never silently dropping losing values).

### Pattern 3: Optional CMDB / Inventory Reconciliation Runtime (Dry-Run-First)
Per `ADR-012` and `contracts/v1/inventory-adapter.v1.schema.json`:
- **Standalone first-class:** `mode = "standalone_no_cmdb"` requires zero CMDB config; `cmdb_ref` on entities remains nullable.
- **Allowlisted read-only DB adapter (`readonly_db_allowlisted`):** Strictly forbids arbitrary SQL (`read_only: true`, `arbitrary_sql_forbidden: true`). Queries reference a code-reviewed `template_ref` in a static Python registry (`ALLOWLISTED_QUERY_TEMPLATES`), with typed parameter binding (`string`, `integer`, `timestamp`, `uuid`), `max_rows <= 50000`, and `timeout_seconds <= 60`.
- **Dry-Run-First Reconciliation Plans:**
  1. **Generate Plan (Dry-Run):** Compare Zenvora canonical entities vs. external adapter/CMDB snapshot; produce bounded `diffs` (`create_in_cmdb`, `update_cmdb_attrs`, `enrich_zenvora`, `unmatched_external`, `tombstone_candidate`), enforcing `max_tombstone_ratio` (default `0.20`). Never mutates external CMDB during plan generation.
  2. **Approve Plan:** Operator/admin reviews bounded diff and explicitly approves (`status = 'approved'`), writing an immutable `audit_logs` entry.
  3. **Apply Plan (Opt-In Only):** Only if `cmdb_writeback` capability is `supported` and `apply` is explicitly invoked on an `approved` plan, execute bounded batch updates (e.g., ServiceNow `create_ci` / `update_ci`) with SSRF validation, Vault `secret_ref` resolution, and per-item audit trail.

### Recommended Project Structure
```text
connectors/
├── manifests/              # ConnectorManifest registry, validator & 5-class error classifier
├── resolution/
│   ├── precedence.py       # Existing + stale_fallback (keep_last_known, mark_unknown) & conflict builder
│   └── service.py          # Updated EntityResolutionService with source_instance_id, 4-ts, conflicts, overrides
├── inventory/
│   ├── templates.py        # Static allowlisted read-only SQL/REST template registry (no raw SQL)
│   ├── adapters.py         # cmdb_servicenow, cmdb_generic_api, readonly_db_allowlisted, csv_file_drop
│   └── reconciler.py       # Dry-run-first reconciliation planner, diff generator & opt-in apply
storage/postgres/migrations/
└── 00025_phase53_connector_authority_cmdb.sql
api/app/routers/
├── connectors_manifests.py # Manifest listing, capability check, validation probe
├── authority.py            # Per-attribute authority policies, conflict inspection, manual overrides
└── reconciliation.py       # Inventory adapters + dry-run/approve/apply reconciliation plans
```

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| Secret pointer validation | Custom regexes in new routers | `api/app/secrets.py:validate_secret_ref` | Already enforces `vault://`, `<mount>/<key>`, and `env:ZENVORA_*` and rejects inline secrets |
| SSRF protection | Ad-hoc URL checks | `api/app/ssrf.py:validate_webhook_url` & `resolve_and_pin_url` | Already handles DNS pinning, private-IP blocking, and redirect/userinfo guards |
| Audit trail immutability | Custom history tables with UPDATE | Existing `audit_logs` table (`trg_audit_logs_immutable`) | Append-only DB trigger already enforced in `00005_rca_resolution_enterprise.sql:88-103` |
| Contract validation | Manual dict key checks | `jsonschema.Draft202012Validator` against `contracts/v1/*.schema.json` | Single source of truth already tested by `test_phase48_conformance.py` |

## Common Pitfalls

### Pitfall 1: Legacy Unique Constraint Collision on `entity_source_records`
**What goes wrong:** `EntityResolutionService._upsert_source_record` (`connectors/resolution/service.py:95-104`) still uses `ON CONFLICT (tenant_id, source_system, external_id)`, which fails to separate two instances of the same vendor (`servicenow-us` vs `servicenow-eu`).
**How to avoid:** When `entity.source_instance_id` is present, upsert using `ON CONFLICT (tenant_id, source_instance_id, external_id) WHERE source_instance_id IS NOT NULL` (matching `uidx_entity_source_records_instance_ext` in `00021_canonical_source_instances_provenance.sql:104-106`), falling back to `(tenant_id, source_system, external_id)` only when `source_instance_id` is `None` during N-2 compatibility.

### Pitfall 2: Silent Arbitrary SQL via `readonly_db_allowlisted`
**What goes wrong:** Accepting a SQL string in `template_ref` or interpolating parameters directly into SQL.
**How to avoid:** `template_ref` must be a key lookup into an immutable server-side dictionary (`ALLOWLISTED_QUERY_TEMPLATES`). Any unknown `template_ref` or unvalidated parameter type must raise `422 Unprocessable Entity` before touching a DB connection.

### Pitfall 3: Auto-Mutating External CMDBs or Mass-Tombstoning on Partial Sync
**What goes wrong:** A partial CMDB response or dry-run diff accidentally writes to ServiceNow or marks >20% of entities `tombstoned`.
**How to avoid:** Enforce `plan -> approve -> apply` state machine (`draft` -> `approved` -> `applied` | `rejected` | `blocked_mass_delete`), check `proposed_tombstones / total_entities <= max_tombstone_ratio`, and require `dry_run=False` + `approved` status + `cmdb:writeback` RBAC permission for any external write.

### Pitfall 4: Retrying `auth_failed` or `permission_denied`
**What goes wrong:** HTTP 401/403 responses retried in a loop lock out enterprise service accounts.
**How to avoid:** Map 401 -> `auth_failed`, 403 -> `permission_denied`, 404/405/501 (for unimplemented endpoints) -> `unsupported_op`, 429 -> `rate_limited`, 5xx/timeouts -> `transient`. Retry strictly on `{"rate_limited", "transient"}`.

## Postgres Schema (`00025_phase53_connector_authority_cmdb.sql`)

Additive tables required (all with `tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE`, `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, `nullif(current_setting('app.tenant_id', true), '')::uuid` policies, and `GRANT SELECT, INSERT, UPDATE, DELETE ... TO zenvora_app`):
1. `connector_manifests` — `(id, tenant_id, connector_id, source_type, runtime, version, manifest_json JSONB, updated_at)`, `UNIQUE (tenant_id, connector_id)`.
2. `attribute_authority_policies` — `(id, tenant_id, entity_type, attribute_name, authorities JSONB, max_age_seconds INT, stale_fallback TEXT CHECK (...), enabled BOOLEAN, updated_by TEXT, updated_at)`, `UNIQUE (tenant_id, entity_type, attribute_name)`.
3. `attribute_manual_overrides` — `(id, tenant_id, entity_id, attribute_name, override_value JSONB, actor TEXT, reason TEXT, audit_log_id UUID, expires_at TIMESTAMPTZ, revoked_at TIMESTAMPTZ, created_at)`.
4. `attribute_conflicts` — `(id, tenant_id, entity_id, attribute_name, winning_value JSONB, winning_source_instance_id UUID, resolution_reason TEXT, competing_assertions JSONB, status TEXT CHECK (status IN ('open', 'overridden', 'resolved')), detected_at, updated_at)`, `UNIQUE (tenant_id, entity_id, attribute_name)`.
5. `inventory_adapters` — `(id, tenant_id, source_instance_id, adapter_id, adapter_kind, mode, read_only BOOLEAN CHECK (read_only = true), arbitrary_sql_forbidden BOOLEAN CHECK (arbitrary_sql_forbidden = true), secret_ref TEXT, config_json JSONB, enabled BOOLEAN, created_at, updated_at)`, `UNIQUE (tenant_id, adapter_id)`.
6. `reconciliation_plans` — `(id, tenant_id, adapter_id, source_instance_id, direction TEXT CHECK (direction IN ('inbound_enrich', 'outbound_cmdb_sync', 'bidirectional_diff')), status TEXT CHECK (status IN ('draft', 'approved', 'applied', 'rejected', 'blocked_mass_delete', 'failed')), dry_run BOOLEAN NOT NULL DEFAULT true, summary_stats JSONB, diff_items JSONB, created_by TEXT, approved_by TEXT, approved_at TIMESTAMPTZ, applied_at TIMESTAMPTZ, audit_log_id UUID, created_at)`.

## Validation Architecture

### Test Framework
| Property | Value |
|----------|-------|
| Framework | `pytest 9.2.0` (`api\.venv\Scripts\python.exe`) & `pytest 9.1.1` (system `python` with `jsonschema`) |
| Config file | `connectors/pyproject.toml` and `api/pyproject.toml` |
| Quick run command | `api\.venv\Scripts\python.exe -m pytest connectors\tests -v` |
| Full suite command | `api\.venv\Scripts\python.exe -m pytest connectors\tests api\tests\test_sources_freshness.py api\tests\test_topology.py -v; python -m pytest tests\contracts\test_phase48_conformance.py -v` |

### Phase Requirements → Test Map
| Req ID | Behavior | Test Type | Automated Command | File Exists? |
|--------|----------|-----------|-------------------|-------------|
| `48-15` | `connector-manifest.v1` registration, `unsupported_op` guard & 5-class error retry | unit | `api\.venv\Scripts\python.exe -m pytest connectors\tests\test_manifests.py -v` | ❌ Wave 1 |
| `48-11`/`48-12` | Per-attribute authority, `stale_fallback`, conflict logging & audited manual override | unit | `api\.venv\Scripts\python.exe -m pytest connectors\tests\test_resolution.py api\tests\test_authority.py -v` | ⚠️ Partial (`test_resolution.py` exists) |
| `48-16` | `standalone_no_cmdb`, `readonly_db_allowlisted` (no raw SQL), dry-run/approve/apply reconciliation | unit/api | `api\.venv\Scripts\python.exe -m pytest api\tests\test_reconciliation.py -v` | ❌ Wave 3 |

## Security Domain

### Applicable ASVS Categories
| ASVS Category | Applies | Standard Control |
|---------------|---------|-----------------|
| V2 Authentication | yes | Vault `secret_ref` only (`api/app/secrets.py:validate_secret_ref`); never persist raw credentials |
| V4 Access Control | yes | Postgres `ENABLE` + `FORCE ROW LEVEL SECURITY` (`app.tenant_id`) + RBAC (`require_permission`) on all new routes |
| V5 Input Validation | yes | Pydantic v2 models + `jsonschema` validation + allowlisted `template_ref` (arbitrary SQL forbidden) |
| V10/SSRF | yes | `api/app/ssrf.py:validate_webhook_url` & `resolve_and_pin_url` on all outbound connector/CMDB calls |

### Known Threat Patterns
| Pattern | STRIDE | Standard Mitigation |
|---------|--------|---------------------|
| Arbitrary SQL injection via generic DB adapter | Tampering / Info Disclosure | Static server-side `ALLOWLISTED_QUERY_TEMPLATES` lookup + parameterized binding; `arbitrary_sql_forbidden = true` |
| Unauthorized CMDB writeback | Elevation of Privilege / Tampering | Dry-run-first `plan -> approve -> apply`, explicit `cmdb:writeback` RBAC, and immutable `audit_logs` |
| Cross-tenant conflict/override leakage | Info Disclosure | `FORCE ROW LEVEL SECURITY` on all 6 tables in `00025_phase53_connector_authority_cmdb.sql` |

## Recommended Plan Decomposition (Tracer-First Vertical Slices)

- **Wave 1 — Schema, Manifests & Error Taxonomy (`53-01-PLAN.md`):**
  - `storage/postgres/migrations/00025_phase53_connector_authority_cmdb.sql` (`[HUMAN REVIEW]` gate for RLS, `zenvora_app` grants, and `read_only`/`arbitrary_sql_forbidden` constraints).
  - `connectors/manifests/` (`ConnectorManifestRegistry`, `connector-manifest.v1` definitions for `servicenow`, `dynatrace`, `manageengine`, `readonly_db_allowlisted`, `csv_file_drop`, plus 5-class error classifier & Go collector manifest sync).
  - `api/app/routers/connectors_manifests.py` (`GET /api/v1/connectors/manifests`, `POST /api/v1/connectors/manifests/validate`, `POST /api/v1/connectors/{connector_id}/probe`).
- **Wave 2 — Attribute-Level Authority, Conflict Logging & Manual Overrides (`53-02-PLAN.md`):**
  - Extend `connectors/resolution/precedence.py` (`mark_unknown` / `keep_last_known` / `allow_lower_rank_if_fresh` + conflict extraction) and `connectors/resolution/service.py` (`source_instance_id` conflict key, 4-timestamps, `attribute_conflicts` persistence, `attribute_manual_overrides` lookup).
  - Wire `source_instance_id` & 5-class error classification into `connectors/servicenow/`, `connectors/dynatrace/`, `connectors/manageengine/`.
  - `api/app/routers/authority.py` (`GET/PUT /api/v1/authority/policies`, `GET /api/v1/authority/conflicts`, `POST/DELETE /api/v1/authority/overrides` with `audit_logs` + `[HUMAN REVIEW]` RBAC).
- **Wave 3 — Optional CMDB / Generic Inventory Adapters & Dry-Run Reconciliation (`53-03-PLAN.md`):**
  - `connectors/inventory/` (`ALLOWLISTED_QUERY_TEMPLATES`, `readonly_db_allowlisted`, `csv_file_drop`, `cmdb_generic_api`, `cmdb_servicenow`, and dry-run-first `ReconciliationEngine` with `max_tombstone_ratio` circuit breaker).
  - `api/app/routers/reconciliation.py` (`GET/POST /api/v1/inventory/adapters`, `POST /api/v1/reconciliation/plans` dry-run, `POST /api/v1/reconciliation/plans/{id}/approve`, `POST /api/v1/reconciliation/plans/{id}/apply` with `[HUMAN REVIEW]` SSRF/RBAC/CMDB-writeback gate).
- **Wave 4 — End-to-End Verification & UI Integration (`53-04-PLAN.md`):**
  - Full pytest suite (PowerShell 5.1 commands), `ruff check`, Phase 48 conformance check, and UI capability/conflict/reconciliation panel wiring if in scope.

### Windows PowerShell 5.1 Verification Commands
```powershell
api\.venv\Scripts\python.exe -m pytest connectors\tests -v
api\.venv\Scripts\python.exe -m pytest api\tests\test_sources_freshness.py api\tests\test_topology.py api\tests\test_resolution.py -v
python -m pytest tests\contracts\test_phase48_conformance.py -v
api\.venv\Scripts\ruff.exe check connectors api
```

## Sources

### Primary (HIGH confidence)
- `contracts/v1/connector-manifest.v1.schema.json`, `contracts/v1/inventory-adapter.v1.schema.json`, `contracts/v1/provenance.v1.schema.json`, `contracts/v1/entity.v1.schema.json`
- `docs/adr/ADR-009-provenance-and-attribute-authority.md`, `docs/adr/ADR-011-capability-based-connectors.md`, `docs/adr/ADR-012-optional-cmdb-and-generic-inventory.md`
- `storage/postgres/migrations/00021_canonical_source_instances_provenance.sql`, `00005_rca_resolution_enterprise.sql`, `00024_phase52_event_correlation.sql`
- `connectors/resolution/precedence.py`, `connectors/resolution/service.py`, `connectors/canonical/models.py`
- `api/app/routers/sources_freshness.py`, `api/app/routers/resolution.py`, `api/app/routers/topology.py`, `api/app/rbac.py`, `api/app/secrets.py`

## Metadata

**Confidence breakdown:**
- Standard stack: HIGH - verified directly in `api\.venv` and `connectors\pyproject.toml`
- Architecture: HIGH - all Phase 48 ADRs and Draft 2020-12 JSON Schemas are already locked and passing 55/55 conformance tests
- Pitfalls: HIGH - directly observed in `connectors/resolution/service.py` and `api/app/routers/topology.py`

**Research date:** 2026-12-17
**Valid until:** 2027-01-16

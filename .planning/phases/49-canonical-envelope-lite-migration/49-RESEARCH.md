# Phase 49: Canonical Envelope, Source Instance Registry, Provenance & Local-First/lite Storage Migration - Research

**Researched:** 2026-12-15
**Domain:** Go gateway/sink/writer (`gateway/`, `storage/`), Protobuf (`proto/zenvora/ingest/v1/`), PostgreSQL migrations (`00021+`), ClickHouse migrations (`00003+`), Helm (`deploy/helm/zenvora/`), Python connectors (`connectors/`), CI (`.github/workflows/ci.yml`)
**Confidence:** HIGH (all primary code, migrations, Helm templates, ADRs, and JSON schemas read directly on disk this session)

## Summary

Phase 49 turns the accepted Phase 48 architecture contracts (`ADR-008`, `ADR-009`, `ADR-010`, `ADR-013`, `ADR-014`) into additive, backwards-compatible runtime primitives across the gateway, storage writer, Protobuf envelope, PostgreSQL schema, Helm `lite` profile, and CI conformance gate — without breaking existing `schema_version = 1` Rust agents or clobbering uncommitted Phases 42–47 work in the working tree.

The single highest-priority runtime blocker is the **`QUEUE_BACKEND=lite` mismatch**: Helm (`deploy/helm/zenvora/values-lite.yaml:12,23`, `templates/_helpers.tpl:116-122`, `templates/gateway.yaml:57-58`, `templates/storage-writer.yaml:35-36`) emits `QUEUE_BACKEND=lite`, while `gateway/internal/sink/sink.go:66-79` accepts only `"kafka"` (or empty) and `"none"`, returning `unsupported QUEUE_BACKEND %q (expected kafka or none)` for `"lite"`.

PostgreSQL migrations currently span `00001..00020` (`storage/postgres/migrations/00020_jit_and_team_rbac.sql`), making **`00021`** the exact next free Postgres migration number. ClickHouse migrations span `00001..00002` (`storage/clickhouse/migrations/00002_logs_events.sql`), making **`00003`** the exact next free ClickHouse migration number. All `api/` GET routes inspected are already local-first (no synchronous vendor telemetry reads); the only outbound `httpx` GET in `api/app/routers/` is the explicit OIDC JWKS reachability check at `api/app/routers/enterprise.py:643-644`.

**Primary recommendation:** Execute Phase 49 as a strictly additive expand-phase change set: (1) accept `"lite"` alongside `"none"` in `gateway/internal/sink/sink.go:66`, (2) add optional `proto3` envelope fields for `source_id`, `source_instance_id`, `collection_method`, `idempotency_key`, `ingested_at`, `source_type`, `site_id`, `batch_id`, `sequence_number`, `retry_attempt`, `mapping_profile_id`, and `mapping_profile_version` in `proto/zenvora/ingest/v1/ingest.proto` while keeping `host_id = 2` and `schema_version = 3` intact, (3) ship additive Postgres migration `00021` (`source_instances`, `freshness_states`, `sync_checkpoints`, `attribute_authority_policies`, plus nullable `source_instance_id` & four-timestamp provenance columns on `entity_source_records` and `connector_watermarks` with `FORCE ROW LEVEL SECURITY` and `zenvora_app` grants), and (4) wire `tests/contracts/test_phase48_conformance.py` into `.github/workflows/ci.yml:199-200`.

## Project Constraints (from AGENTS.md)

- **Multi-tenancy everywhere:** Every table, Kafka topic, query, Valkey key, and API endpoint enforces `tenant_id` (`FORCE ROW LEVEL SECURITY` in Postgres) `[VERIFIED: AGENTS.md:33]`.
- **Agent isolation (`SEC-11`):** Agents talk ONLY to `gateway/` over mTLS (`:9443`); never embed DB credentials or release DB drivers in `agent/` `[VERIFIED: AGENTS.md:34]`.
- **Bounded resources:** Buffers, queues, retries, JSON bodies (`<= 16 MiB` gateway, `<= 1 MiB` `local-json`), `cel-go` cost (`10,000`), and label budgets (`<= 16` labels, `<= 128` bytes/value) are hard-capped `[VERIFIED: AGENTS.md:35]`.
- **Security human-review gate:** RBAC/RLS tenancy, Vault `secret_ref`, auth/SSO, enrollment/tokens, update/check signing, SSRF, and `cel-go` sandbox rules require human review before merge `[VERIFIED: AGENTS.md:39]`.
- **Baseline commit:** `ad2a0f7 fix: update agent-core, connections router, and AddServerWizard`.
- **Dirty tree caution:** Working tree currently has **467** entries in `git status --short` (modified + untracked), including Phase 49 target areas (`gateway/internal/sink/sink.go`, `gateway/internal/ingest/server.go`, `gateway/internal/auth/*`, `storage/writer/writer.go`, `storage/postgres/migrations/*`, `.github/workflows/ci.yml`, untracked `proto/zenvora/`, `contracts/`, `deploy/helm/zenvora/`, `storage/postgres/migrations/00018..00020`). Plans must make targeted edits and NEVER revert unrelated uncommitted work.

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|---|---|---|---|
| `QUEUE_BACKEND=lite` acceptance & `LiteSink` routing | Ingestion Gateway (`gateway/internal/sink/`) | Storage Writer (`storage/writer/`) | Gateway selects `KafkaSink` vs `LiteSink` at startup (`gateway/cmd/gateway/main.go:117`) and Helm deploys `QUEUE_BACKEND=lite` (`deploy/helm/zenvora/values-lite.yaml:12,23`). |
| Canonical `Envelope` wire schema & `tenant_id` binding | Protobuf (`proto/zenvora/ingest/v1/`) + Gateway (`gateway/internal/`) | Rust Agent (`agent/`) | Gateway derives `tenant_id` from mTLS SPIFFE SAN (`mtls.go:59-86`) or Bearer token (`bearer.go:166-224`) and rejects payload mismatches. |
| `source_instances`, `freshness_states`, `sync_checkpoints`, provenance | Database / Storage (`storage/postgres/migrations/00021+`) | Connectors (`connectors/canonical/`, `connectors/resolution/`) | Postgres enforces `FORCE ROW LEVEL SECURITY` via `nullif(current_setting('app.tenant_id', true), '')::uuid` and grants DML to `zenvora_app`. |
| Local-first reads & ClickHouse hot tier | Storage (`storage/clickhouse/`) + API (`api/app/routers/`) | Helm (`deploy/helm/zenvora/`) | Hot telemetry lives in ClickHouse (`00001_init_telemetry.sql`, `00002_logs_events.sql`); UI/API reads stay local without synchronous vendor polling. |
| Contract conformance CI gate | CI (`.github/workflows/ci.yml`) | Tests (`tests/contracts/`) | Prevents contract drift across `contracts/v1/*.v1.schema.json` and `proto/`. |

## Key Findings by Area

### 1. Step 0 Blocker: `QUEUE_BACKEND=lite` Mismatch

All `QUEUE_BACKEND` occurrences across `gateway/`, `storage/`, `deploy/`, `scripts/` (`16` total hits):
- `gateway/cmd/gateway/main.go:56` — `queueBackend := envOrDefault("QUEUE_BACKEND", "kafka")` `[VERIFIED: gateway/cmd/gateway/main.go:56]`
- `gateway/cmd/gateway/main.go:177` — logs `queue_backend=%s` `[VERIFIED: gateway/cmd/gateway/main.go:177]`
- `gateway/internal/sink/sink.go:66-79` — accepts only `"kafka"` (or `""`) and `"none"`, returning `unsupported QUEUE_BACKEND %q (expected kafka or none)` `[VERIFIED: gateway/internal/sink/sink.go:66-79]`
- `deploy/helm/zenvora/templates/gateway.yaml:57-58` — injects `QUEUE_BACKEND` from `include "zenvora.queueBackend" .` `[VERIFIED: deploy/helm/zenvora/templates/gateway.yaml:57-58]`
- `deploy/helm/zenvora/templates/storage-writer.yaml:35-36` — injects `QUEUE_BACKEND` from `ternary "lite" (default "kafka" .Values.storageWriter.queueBackend) (eq .Values.global.profile "lite")` `[VERIFIED: deploy/helm/zenvora/templates/storage-writer.yaml:3,35-36]`
- `deploy/helm/zenvora/values-lite.yaml:12,23` — sets `gateway.queueBackend: lite` and `storageWriter.queueBackend: lite` `[VERIFIED: deploy/helm/zenvora/values-lite.yaml:12,23]`
- `deploy/helm/zenvora/templates/_helpers.tpl:116-122` — `zenvora.queueBackend` returns `lite` when `.Values.global.profile == "lite"` `[VERIFIED: deploy/helm/zenvora/templates/_helpers.tpl:116-122]`
- E2E scripts (`scripts/verify-api-e2e.ps1:43`, `verify-api-e2e.sh:52,55`, `verify-phase3-scale.ps1:120`, `verify-phase3-scale.sh:59`, `verify-phase4-topology.ps1:509`, `verify-phase4-topology.sh:312`, `verify-vertical-slice.ps1:90,97`, `verify-vertical-slice.sh:54,58`) all pass `QUEUE_BACKEND=kafka` `[VERIFIED: grep output]`.

**Risk note:** `storage/cmd/writer/main.go` does not read `QUEUE_BACKEND` at all — it unconditionally creates a Kafka consumer (`storage/cmd/writer/main.go:50-58`) even though `deploy/helm/zenvora/templates/storage-writer.yaml:35-36` passes `QUEUE_BACKEND=lite` and omits `ZENVORA_KAFKA_BROKERS` when `global.profile == "lite"`. Phase 49 should either gate `storage-writer` deployment on `ne $queueBackend "lite"` in Helm (since `LiteSink` writes directly inside `gateway/` to ClickHouse via `storage/writer.BatchWriter`) or make `storage/cmd/writer/main.go` exit/idle cleanly on `QUEUE_BACKEND=lite`.

### 2. Canonical Envelope & Proto (`ingestion-envelope.v1`)

Current `proto/zenvora/ingest/v1/ingest.proto:10-21`:
```protobuf
message Envelope {
  string tenant_id = 1;
  string host_id = 2;
  uint32 schema_version = 3;
  google.protobuf.Timestamp sent_at = 4;
  oneof payload {
    MetricBatch metrics = 10;
    LogBatch logs = 11;
    EventBatch events = 12;
    Heartbeat heartbeat = 13;
  }
}
```
- `proto/buf.yaml:1-13` uses `version: v2`, `lint: use: [STANDARD]`, `breaking: use: [FILE]` `[VERIFIED: proto/buf.yaml:1-13]`.
- Companion protos verified: `metrics.proto:1-25` (`MetricKind`, `MetricSample`, `MetricBatch`), `logs.proto:1-27` (`LogSeverity`, `LogRecord`, `LogBatch`), `events.proto:1-26` (`EventRecord`, `EventBatch`, `Heartbeat`).
- Target contract `contracts/v1/ingestion-envelope.v1.schema.json:8-18` requires: `schema_version`, `tenant_id`, `source_id`, `source_instance_id`, `collection_method` (`agent | agentless | site_collector | integration | external_push`), `idempotency_key`, `sent_at`, `payload_type` (`metrics | logs | events | heartbeat | flows | entities`), `payload`. Optional fields: `host_id`, `source_type`, `site_id`, `batch_id`, `sequence_number`, `ingested_at`, `retry_attempt`, `mapping_profile_id`, `mapping_profile_version`, `dlq_metadata` (`error_code`, `error_message`, `failed_stage`, `failed_at`, `original_topic_or_sink`, `attempt_count`) `[VERIFIED: contracts/v1/ingestion-envelope.v1.schema.json:8-162]`.
- **Note on `oneof payload`:** `ADR-014:26` reserves `flows = 14`, `entities = 15` as future additive arms; existing tags `1..4` and `10..13` must NEVER be renumbered or removed.
- **Auth & `tenant_id` binding across ALL gateway ingest handlers:**
  - `gateway/internal/ingest/server.go:69` calls `auth.AuthorizeEnvelope(ctx, env)` (`gateway/internal/auth/mtls.go:59-86`), which extracts `sanTenantID, sanHostID` from `spiffe://zenvora/tenant/<uuid>/host/<host_id>` and rejects `env.GetTenantId() != sanTenantID` or `env.GetHostId() != sanHostID` with `codes.PermissionDenied`.
  - `gateway/internal/otlp/server.go:81,104,164`, `gateway/internal/promwrite/handler.go:63`, `gateway/internal/jsoningest/handler.go:58`, and `gateway/internal/live/hub.go:179` all authenticate via `DualAuthenticator.AuthenticateHTTP` / `AuthenticateGRPC` (`gateway/internal/auth/bearer.go:166-224`), which verifies mTLS SPIFFE SAN first and Bearer token (`resolve_api_token($1)`) second, ignoring unauthenticated `X-Tenant-ID` headers.
- **Rust agent (`agent/crates/agent-core/src/lib.rs:328-384`):**
  - `build_envelope` (`:347-355`) and `build_log_envelope` (`:375-383`) emit `schema_version: 1` with `tenant_id`, `host_id`, `sent_at`, and `payload` only. Additive `proto3` fields on `Envelope` keep existing `schema_version = 1` agents 100% wire-compatible (`ADR-014:22-27`).
- **DLQ constants / `KafkaSink` routing (`gateway/internal/sink/sink.go:16-20,89-130`):**
  - Currently defines `TopicMetrics = "zenvora.metrics.v1"`, `TopicLogs = "zenvora.logs.v1"`, `TopicEvents = "zenvora.events.v1"`. No `TopicDLQ` (`zenvora.dlq.v1`), `TopicFlows` (`zenvora.flows.v1`), or `TopicEntities` (`zenvora.entities.v1`) yet.
  - Kafka partition key is `env.GetTenantId() + ":" + env.GetHostId()` (`sink.go:123`); fallback to `source_id` when `host_id` is empty keeps new non-host producers evenly partitioned.

### 3. Source Instance Registry & Provenance (`00021+` Additive Postgres Migration)

- **Exact migration inventory:**
  - `storage/postgres/migrations/` contains `00001_init_core.sql` through `00020_jit_and_team_rbac.sql` (`20` SQL files).
  - **Next free Postgres migration number: `00021`** (e.g., `00021_source_registry_provenance.sql`).
  - `00019_storage_module_s0.sql` creates 14 `storage_*` tables (`storage_sites`, `storage_profile_packs`, `storage_sources`, `storage_arrays`, `storage_pools`, `storage_ports`, `storage_access_groups`, `storage_initiators`, `storage_volumes`, `storage_mappings`, `storage_relationships`, `storage_change_events`, `storage_health_states`, `storage_rule_overrides`), all with `FORCE ROW LEVEL SECURITY` and `GRANT ... TO zenvora_app` `[VERIFIED: storage/postgres/migrations/00019_storage_module_s0.sql:16-539]`.
  - `00020_jit_and_team_rbac.sql` alters `teams` (`permissions`) and `users` (`auth_provider`, `external_subject`), and creates `ldap_configs` and `idp_group_mappings` with `FORCE ROW LEVEL SECURITY` and `zenvora_app` grants `[VERIFIED: storage/postgres/migrations/00020_jit_and_team_rbac.sql:5-69]`.
- **Predecessor tables to extend additively (expand-and-contract per `ADR-014:28-31`):**
  - `entity_source_records` (`00005_rca_resolution_enterprise.sql:18-28`): currently `UNIQUE (tenant_id, source_system, external_id)` at line `27`. Add nullable `source_instance_id UUID REFERENCES source_instances(id) ON DELETE SET NULL`, `source_type TEXT`, `source_event_time TIMESTAMPTZ`, `observed_time TIMESTAMPTZ`, `collected_time TIMESTAMPTZ`, `ingested_time TIMESTAMPTZ`, `mapping_profile_id TEXT`, `mapping_profile_version TEXT`, `ingestion_mode TEXT`, `raw_record_ref TEXT`, `idempotency_key TEXT`, and partial unique index `UNIQUE (tenant_id, source_instance_id, external_id) WHERE source_instance_id IS NOT NULL` — do NOT drop `UNIQUE (tenant_id, source_system, external_id)` yet in Phase 49 so legacy writers stay safe.
  - `connector_watermarks` (`00004_topology_correlation.sql:20-30`): currently `UNIQUE (tenant_id, connector_kind, connector_name)` at line `29`. Keep it intact for legacy callers while creating the new `sync_checkpoints` and `freshness_states` tables (or adding nullable `source_instance_id` column).
  - Immutable `audit_logs` (`00005_rca_resolution_enterprise.sql:88-103`) already has `trg_audit_logs_immutable` blocking UPDATE/DELETE — reuse directly for manual attribute override audit trails (`provenance.v1.schema.json:119-144`).
- **Python canonical models & precedence (`connectors/`):**
  - `connectors/canonical/models.py:104-162` defines `CanonicalEntity`, `CanonicalRelationship`, `CanonicalAlert`, `CanonicalTicket` — all currently use `source_system: str` with no `source_instance_id`, `source_type`, or four-timestamp provenance fields.
  - `connectors/resolution/precedence.py:8-13` hardcodes `DEFAULT_SOURCE_PRECEDENCE = ("servicenow", "dynatrace", "manageengine", "agent")`. `merge_attributes` (`:24-74`) accepts `precedence` and `field_precedence` but has no staleness decay, timestamps, manual override, or `source_instance_id`.
- **Contract fields for new `00021` tables:**
  - `source_instances` (`contracts/v1/source-instance.v1.schema.json:8-129`): `id` (`source_instance_id`), `tenant_id`, `instance_key`, `source_type`, `display_name`, `operating_mode` (`standalone | aggregation | coexist_day1`), `site_id`, `enabled`, `paused`, `pause_reason`, `cadence_seconds`, `endpoint_url`, `secret_ref` (Vault KVv2 only — NO raw secrets), `mapping_profile_id`, `mapping_profile_version`, `tls_verify`, `health_status` (`healthy | degraded | credential_error | unreachable | unknown`), `labels` (`JSONB`), `created_at`, `updated_at`; `UNIQUE (tenant_id, instance_key)`.
  - `freshness_states` (`contracts/v1/freshness-state.v1.schema.json:8-95`): `tenant_id`, `source_instance_id`, `signal_type` (`metrics | logs | events | alerts | flows | entities | relationships | inventory`), `freshness_state` (`fresh | delayed | stale | paused | never_seen | unavailable`), `source_health_status`, `cadence_seconds`, `delayed_after_seconds`, `stale_after_seconds`, `last_observed_time`, `last_collected_time`, `last_ingested_time`, `age_seconds`, `pause_reason`, `evaluated_at`; `UNIQUE (tenant_id, source_instance_id, signal_type)`.
  - `sync_checkpoints` (`contracts/v1/sync-checkpoint.v1.schema.json:8-183`): `tenant_id`, `source_instance_id`, `signal_type`, `stream_name`, `sync_mode` (`full_sync | incremental_watermark | event_stream`), `sync_status` (`idle | running | partial_failure | failed | blocked_mass_delete | paused`), `run_id`, `committed_watermark`, `committed_cursor`, `pending_cursor`, `overlap_seconds`, `last_successful_sync_at`, `last_full_sync_completed_at`, `records_upserted`, `records_skipped_unchanged`, `records_failed`, `last_error_code`, `last_error_message`, `tombstone_policy` (`JSONB`), `tombstone_stats` (`JSONB`), `updated_at`; `UNIQUE (tenant_id, source_instance_id, signal_type, stream_name)`.
- **RLS pattern (match `00005` / `00019` / `00020`):**
  - `GRANT SELECT, INSERT, UPDATE, DELETE ON ... TO zenvora_app;`
  - `ALTER TABLE ... ENABLE ROW LEVEL SECURITY; ALTER TABLE ... FORCE ROW LEVEL SECURITY;`
  - `CREATE POLICY tenant_isolation ON ... FOR ALL USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);`
  - Mark with `-- [HUMAN REVIEW]` comment per `AGENTS.md:39`.

### 4. Freshness & Sync Checkpoints in `api/`

- Grep for `connector_watermarks` across `api/app/` returned **0 hits** `[VERIFIED: grep output]`.
- `api/app/routers/` has `20` router files including `connections.py`, `storage_sources.py`, `storage_inventory.py`, `topology.py`, `telemetry_profiles.py`, `service_health.py`.
- Phase 49 can expose read/write endpoints (or internal helpers) backed by the new `source_instances`, `freshness_states`, and `sync_checkpoints` tables in Postgres without duplicating legacy `connector_watermarks`.

### 5. Local-First & Cold Tiering / `lite` Parity

- **ClickHouse migrations (`storage/clickhouse/migrations/`):**
  - `00001_init_telemetry.sql:3-112`: `metrics_series` (`ReplacingMergeTree(updated_at)`), `metrics_samples` (30d TTL, `Delta(8)+ZSTD(1)` ts/counter, `Gorilla+ZSTD(1)` value), `metrics_1m` (90d), `metrics_5m` (180d), `metrics_1h` (365d) + materialized views.
  - `00002_logs_events.sql:3-33`: `logs` and `events` (30d TTL, `Delta(8)+ZSTD(1)` ts, `ZSTD(1)` body/summary).
  - **Next free ClickHouse migration number: `00003`** (reserved for `network_flows` / `dlq` if needed — note `ADR-013:14` states `network_flows` is Phase 51).
- **Helm `values.yaml` vs `values-lite.yaml`:**
  - `values.yaml:37-52,116-133`: `kafka.enabled: true` (3 replicas, `20Gi`), `seaweedfs.enabled: true` (`50Gi`), `gateway.replicas: 2`, `storageWriter.replicas: 2`, `api.replicas: 2`, `ui.replicas: 2`.
  - `values-lite.yaml:4-93`: `kafka.enabled: false`, `seaweedfs.enabled: false`, `gateway.queueBackend: lite`, `storageWriter.queueBackend: lite`, all `replicas: 1`, `10Gi` CH + `5Gi` PG + `2Gi` Valkey (`17Gi` PVC total).
- **Synchronous external vendor calls audit in `api/app/routers/`:**
  - `api/app/routers/topology.py:913` — `await client.create_ci(...)` (explicit operator write action, NOT a GET read path).
  - `api/app/routers/enterprise.py:643-644` — `await client.get(safe_url)` inside SSRF-guarded OIDC JWKS reachability check (explicit operator test-connection action, NOT telemetry/inventory read).
  - `api/app/routers/alerts.py:1256-1257` & `incidents.py:1179-1180` — outbound webhook `POST` notifications.
  - `api/app/routers/metrics.py:81-82` — internal SSE proxy to gateway `/v1/live/stream`.
  - **Result:** No normal `api/` GET endpoint synchronously queries external monitoring vendor APIs for already-synced telemetry, inventory, alerts, or topology `[VERIFIED: grep + read_file]`.

### 6. CI Conformance Gate (`.github/workflows/ci.yml`)

- The `python` job at `.github/workflows/ci.yml:181-200` runs:
  - Line `198`: `ruff check api connectors ai`
  - Line `199`: `PYTHONPATH=.:api pytest api/tests connectors/tests ai/tests`
  - Line `200`: `PYTHONPATH=.:api pytest tests/api/pytest/test_rbac_matrix_api.py -k test_no_endpoint_missing_auth_dependency`
- `tests/contracts/test_phase48_conformance.py` exists (`459` lines) and validates all `17` Draft 2020-12 JSON schemas in `contracts/v1/` against positive/negative fixtures, `storage-profile.v1` compatibility, `edge_1m` invariants, `TENANT_MISMATCH` rejection, `source_instance_id` separation, freshness transitions, and open-box correlation invariants.
- **Note:** `ci.yml:196` installs `ruff pytest` (plus `api/requirements.txt`). Confirm `jsonschema`, `referencing`, and `PyYAML` are available in `api/requirements.txt` (or install them explicitly in the `python` job) when adding `PYTHONPATH=.:api pytest tests/contracts/test_phase48_conformance.py` after line `200`.
- `proto` job at `.github/workflows/ci.yml:13-41` already runs `buf lint`, `buf breaking --against '../.git#branch=main,subdir=proto'` on PRs, and `buf generate` + `git diff --exit-code proto/gen/go/`.
- `helm-and-airgap` job at `.github/workflows/ci.yml:231-248` already runs `helm lint` and `helm template` for `standard`, `lite`, and `openshift`.

## Dirty Tree Overlap (Must Not Clobber)

`git status --short` reports **467** total entries. Phase 49 target files/directories already modified (`M`), deleted (`D`), or untracked (`??`):
- `M .github/workflows/ci.yml`
- `M gateway/cmd/gateway/main.go`
- `M gateway/internal/auth/bearer.go`, `mtls.go` (+ tests)
- `M gateway/internal/ingest/server.go` (+ test)
- `M gateway/internal/sink/sink.go` (+ test)
- `M gateway/internal/otlp/server.go`, `promwrite/handler.go`, `jsoningest/handler.go`, `live/hub.go`
- `M storage/writer/writer.go` (+ test), `storage/cmd/writer/main.go`, `storage/postgres/rls_test.go`
- `M storage/postgres/migrations/00001..00017`
- `?? storage/postgres/migrations/00018..00020`
- `?? proto/zenvora/`, `?? proto/gen/go/zenvora/` (with `D proto/hummingbird/...`)
- `?? contracts/`, `?? deploy/helm/zenvora/`
- `M connectors/tests/test_canonical.py` (note: `connectors/canonical/models.py` and `connectors/resolution/precedence.py` are clean)

## Common Pitfalls

1. **Forgetting `storage-writer` in `lite` Helm deploys:** Fixing `gateway/internal/sink/sink.go:66` alone resolves the gateway startup crash, but `deploy/helm/zenvora/templates/storage-writer.yaml:35-36` still deploys `storage-writer` with `QUEUE_BACKEND=lite` and no Kafka brokers, and `storage/cmd/writer/main.go:50-58` unconditionally dials Kafka.
2. **Breaking `proto/buf.yaml` `FILE` breaking-change check:** Never reuse or renumber `Envelope` tags `1..4` or `10..13`; add new fields with fresh tags (`5..9` or `16+`) and reserve `14`/`15` for Phase 51 `FlowBatch`/`EntityBatch` if added later.
3. **Dropping `UNIQUE (tenant_id, source_system, external_id)` too early:** Existing callers/tests expect this constraint during the expand phase (`ADR-014:28-31`); add `source_instance_id` + partial unique index first, contract in a later release.
4. **Missing `FORCE ROW LEVEL SECURITY` or `zenvora_app` grants:** Every new table in `00021` must mirror `00020_jit_and_team_rbac.sql:51-69` and include a matching `-- +goose Down` rollback.
5. **Forgetting `tests/contracts` dependencies in CI:** `test_phase48_conformance.py:18-21` imports `yaml`, `jsonschema`, `pydantic`, `referencing`. Ensure `ci.yml` installs them (or verify they are in `api/requirements.txt`).
6. **Non-deterministic Kafka key when `host_id` is empty:** `gateway/internal/sink/sink.go:123` uses `env.GetTenantId() + ":" + env.GetHostId()`. When `host_id` is omitted by new non-host producers, fall back to `source_id` or `source_instance_id` so records do not all hash to one partition.

## Open Questions

1. **Should `storage-writer` be conditionally disabled in Helm when `$queueBackend == "lite"`?** Recommendation: add `{{- if and .Values.storageWriter.enabled (ne $queueBackend "lite") }}` in `storage-writer.yaml:1` (and keep `storage/cmd/writer/main.go` honoring `QUEUE_BACKEND=lite` defensively with a clean log + exit 0 or idle loop).
2. **Should `proto/zenvora/ingest/v1/ingest.proto` add `source_id`, `source_instance_id`, `collection_method`, `idempotency_key`, etc. in Phase 49 and regenerate `proto/gen/go/zenvora/ingest/v1/`?** Yes — verify `buf` CLI availability during execution before planning a step that requires `buf generate`.
3. **Should `00021` also create `lite_dlq_events` (bounded Postgres table for `lite`-mode DLQ parity per `ADR-008:37`)?** Recommended if DLQ routing is implemented in Phase 49; otherwise defer to the DLQ task.

## Sources

### Primary (HIGH confidence — read directly on disk this session)
- `docs/adr/ADR-008-ingestion-envelope-and-delivery-semantics.md`
- `docs/adr/ADR-009-provenance-and-attribute-authority.md`
- `docs/adr/ADR-010-freshness-checkpoints-and-tombstones.md`
- `docs/adr/ADR-013-local-first-storage-tiering-and-lite-parity.md`
- `docs/adr/ADR-014-contract-versioning-and-compatibility.md`
- `contracts/v1/ingestion-envelope.v1.schema.json`, `source-instance.v1.schema.json`, `provenance.v1.schema.json`, `freshness-state.v1.schema.json`, `sync-checkpoint.v1.schema.json`
- `gateway/internal/sink/sink.go`, `gateway/cmd/gateway/main.go`, `gateway/internal/ingest/server.go`, `gateway/internal/auth/mtls.go`, `gateway/internal/auth/bearer.go`
- `storage/writer/writer.go`, `storage/cmd/writer/main.go`
- `storage/postgres/migrations/00004_topology_correlation.sql`, `00005_rca_resolution_enterprise.sql`, `00019_storage_module_s0.sql`, `00020_jit_and_team_rbac.sql`
- `storage/clickhouse/migrations/00001_init_telemetry.sql`, `00002_logs_events.sql`
- `proto/zenvora/ingest/v1/{ingest,metrics,logs,events}.proto`, `proto/buf.yaml`
- `agent/crates/agent-core/src/lib.rs:325-390`
- `connectors/canonical/models.py`, `connectors/resolution/precedence.py`
- `deploy/helm/zenvora/{values.yaml,values-lite.yaml,templates/_helpers.tpl,templates/gateway.yaml,templates/storage-writer.yaml}`
- `.github/workflows/ci.yml`, `tests/contracts/test_phase48_conformance.py`
- `api/app/routers/{topology.py,enterprise.py}` (spot-checked outbound HTTP calls)

## Metadata

**Confidence breakdown:**
- Step 0 `QUEUE_BACKEND=lite` blocker: HIGH — every reference grepped and read directly.
- Proto/Envelope & Auth: HIGH — all protos and gateway auth call sites read/grepped.
- Postgres/ClickHouse migrations: HIGH — exact file list and head DDL read directly.
- CI & dirty tree: HIGH — `ci.yml` and `git status --short` verified.

**Research date:** 2026-12-15
**Valid until:** 30 days (stable repo state relative to baseline `ad2a0f7` + dirty Phases 42–47 tree)

# Phase 54: Phase 48 Handoff Baseline, Proto Envelope Completion, Durable Lite Spool & Vertical Slice Parity - Research

**Researched:** 2026-12-18  
**Domain:** Architecture Handoff, Protobuf N-2 Envelope, Durable Local WAL/Spool, Profile Parity & Vertical Slice Verification  
**Confidence:** HIGH  
**Baseline Commit:** `ad2a0f7` (`ad2a0f71b74470ecef59950d228b67ee1bd5d10f`)

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions
- **D-54-01 (`events.pb.go` Panic Already Resolved; Sync `ingest.pb.go`):** `ai-workspace/fix_proto.py:111-125` already repaired `proto/gen/go/zenvora/ingest/v1/events.pb.go:231`, and uncached `go test -count=1 ./internal/sink/... ./internal/ingest/...` passes. The actual proto gap is that `ingest.proto:16-29` fields `5..9` and `16..17` are missing from `ingest.pb.go:25-40` and stubbed behind `// TODO(buf-gen)` in `envelope_adapter.go:107-119`. Regenerate via `buf generate` (or containerised `buf`) and wire getters without breaking `schema_version = 1` agents. — **Reversibility:** `costly` (published `proto3` field numbers `5..9`, `16..17` are locked per `ADR-014`).
- **D-54-02 (Durable Local WAL/Spool for `LiteSink` & Lite `FlowsHandler`):** `LiteSink` (`gateway/internal/sink/sink.go:143-167`) currently writes synchronously with no local spool/WAL, and `FlowsHandler` (`gateway/internal/ingest/flows_handler.go:49-114`) is Kafka-only while `storage/cmd/writer/main.go:26-29` exits on `QUEUE_BACKEND=lite`. Add a bounded local WAL/spool + jittered replay to `LiteSink` and a direct `writer.FlowsWriter` path to `FlowsHandler` when Kafka is absent, reusing `sitebuf` or a shared bounded disk spool pattern.
- **D-54-03 (Profile Capability Reporting via Existing `/api/v1/workspace-status`):** Reuse `GET /api/v1/workspace-status` (`api/app/routers/overview.py:419`) rather than inventing a new parallel status endpoint to report `lite`/`standard`/`distributed` profile, enabled/disabled capabilities, and topology limits.
- **D-54-04 (Preserve Uncommitted Phases 42–53 & No Auto-Commit):** Working tree has `529` modified/untracked entries on top of `ad2a0f7`. Never reset, stash, reformat unrelated code, or run `git commit` without explicit human approval.
- **D-54-05 (No New AI/LLM & Strict Evidence Labeling):** Zero new AI/LLM features. Classify every capability as `VERIFIED_EXISTING`, `PARTIAL`, `UNVERIFIED`, `MISSING`, `CONFLICTING`, or `NOT_APPLICABLE`, and use the 9 evidence labels (`CODE_PRESENT`, `UNIT_TESTED`, `CONTRACT_TESTED`, `INTEGRATION_TESTED`, `SIMULATED`, `REAL_SYSTEM_TESTED`, `LOAD_TESTED`, `SECURITY_REVIEWED`, `PRODUCTION_VALIDATED`) without substitution.

### Agent Discretion
- Exact file layout of the gateway Lite WAL/spool package (e.g., `gateway/internal/sink/spool.go`) and DLQ/replay helper.
- Exact structure of `docs/implementation/phase-49/*.md` deliverables within the spec's required sections.

### Deferred Ideas (OUT OF SCOPE)
- Shared agentless runtime consolidation, Site Collector packaging/WAN spool, NetFlow/trap edge reduction, and fenced HA → **Phase 55**.
- ClickHouse codec/TTL benchmarks, archive restore, query budgets, security tests, and ops runbooks → **Phase 56**.
- TCO benchmark harness, competitive comparison, 17-scenario E2E matrix, and final Phase 49 completion report → **Phase 57**.
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| **P54-01** (`49-01`..`49-03`) | Reconcile Phase 48 `verification-report.md` & `decision-log.md` (`ADR-001`..`ADR-016`) against 8 TCO-first rules, flag `49-18` HA fencing ADR extension, inventory `ad2a0f7` + dirty tree, classify 17 `contracts/v1/` schemas & `49-01`..`49-34` packages in `docs/implementation/phase-49/` | Phase 48 artifacts verified (`16` ADRs, `24` docs, `17` schemas, `47` fixtures, `55` tests); `534` dirty `git status --short` entries observed; `docs/implementation/phase-49/` does not yet exist; `49-18` HA fencing gap vs `ADR-004` confirmed |
| **P54-02** (`49-04`, `49-09`) | Sync `ingest.pb.go` with `ingest.proto:16-29` fields `5..9`, `16..17`; wire getters in `envelope_adapter.go:107-119`; add bounded DLQ/quarantine & audited dry-run replay (`[HUMAN REVIEW]` on `tenant_id` derivation) | `ingest.pb.go:25-40` confirmed missing fields `5..9`, `16..17`; `envelope_adapter.go:107-119` has `// TODO(buf-gen)`; `podman.exe` available for containerized `buf generate` (`proto/buf.gen.yaml`); zero DLQ/replay code currently in `gateway/` |
| **P54-03** (`49-19`) | Upgrade `LiteSink` (`gateway/internal/sink/sink.go:143-167`) with bounded durable local WAL/spool, batching, jittered retry, and replay across ClickHouse outages; add Lite `writer.FlowsWriter` path to `FlowsHandler` (`gateway/internal/ingest/flows_handler.go:49-114`) | `LiteSink` writes synchronously via `BatchWriter.WriteEnvelopes`; `collectors/internal/sitebuf/buffer.go` provides proven `.rec`/`.tmp-` bounded FIFO disk spool pattern; `FlowsHandler` is Kafka-only, unwired in `gateway/cmd/gateway/main.go`, and its `FlowRecord` struct differs from `writer.FlowRecord` |
| **P54-04** (`49-20`, `49-21`) | Add validated `lite`/`standard`/`distributed` profile config & capability reporting to `GET /api/v1/workspace-status` (`api/app/routers/overview.py:419`) and CI contract-parity tests (`LiteSink` vs `KafkaSink`) | `api/app/config.py:21-45` has no `deployment_profile`; `api/app/services/health_probe.py:108-175` builds `WorkspaceStatusResponse`; `gateway/internal/sink/sink_test.go` only tests `LiteSink.Publish` with `noopInserter` (no parity fixture tests) |
| **P54-05** (`49-05`..`49-08`, `49-10`) | Verify and close wiring gaps across canonical entity identity (`00021`), observed-vs-inferred topology edges (`topology.py`), attribute-level authority (`authority.py`, `00025`), 4-timestamp freshness (`sources_freshness.py`), and metric/log/event/alert normalization | `00021`..`00025` migrations and `authority.py`, `sources_freshness.py`, `reconciliation.py` exist (`30` pytest pass); `topology.py:64-71` `TopologyEdge` lacks `is_inferred`/`evidence_type` and filters; `storage/writer/` does not yet persist new `Envelope` metadata fields |
| **P54-06** (`49-11`, `49-12`) | Execute and verify narrow end-to-end vertical slice (1 Rust agent + 1 Go agentless target + `connectors/servicenow/` initial/incremental sync, duplicate-delivery idempotency, simulated source outage preserving local reads with `stale`/`unavailable`) | `scripts/verify-vertical-slice.ps1` only covers `QUEUE_BACKEND=kafka` + `agent-core.exe` + metrics query/SSE; needs agentless target, `connectors/servicenow/` (`mock_server.py` + `sync.py`), duplicate-delivery idempotency, and outage/freshness assertions |
</phase_requirements>

## Summary

Phase 54 executes Workstreams A, B, C, and E (`49-01`..`49-12`, `49-19`..`49-21`) from [07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md](file:///c:/Users/abhim/code_playground/Zenvora/ai-workspace/prompts/specs/07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md) on top of baseline commit `ad2a0f7` (`534` dirty/untracked entries in `git status --short` that must be preserved untouched per `D-54-04`). All foundational Phase 48 architecture artifacts (`16` ADRs, `24` docs, `17` JSON Schemas, `47` fixtures, `55` passing conformance tests) and Phase 49–53 PostgreSQL migrations (`00021`..`00025`) + Python routers (`authority.py`, `reconciliation.py`, `sources_freshness.py`, `topology.py`) are already on disk and passing their existing unit tests (`30 passed` in `api/`, `55 passed` in `tests/contracts/`, `ok` in `gateway/internal/{sink,ingest}` and `storage/writer`).

The primary implementation gaps in Phase 54 are concrete and well-bounded: (1) `proto/gen/go/zenvora/ingest/v1/ingest.pb.go:25-40` is missing `Envelope` fields `5..9` and `16..17` defined in `proto/zenvora/ingest/v1/ingest.proto:16-29`, leaving `gateway/internal/ingest/envelope_adapter.go:107-119` stubbed behind `// TODO(buf-gen)`, and `gateway/` has no DLQ/quarantine or dry-run replay tooling yet; (2) `LiteSink` (`gateway/internal/sink/sink.go:144-167`) writes synchronously without a durable local WAL/spool, and `FlowsHandler` (`gateway/internal/ingest/flows_handler.go:49-114`) is Kafka-only, unwired in `gateway/cmd/gateway/main.go`, and uses a different `FlowRecord` schema than `storage/writer/flows_writer.go:14-35`; (3) `api/app/config.py` and `GET /api/v1/workspace-status` (`api/app/routers/overview.py:419`) do not yet report validated `lite`/`standard`/`distributed` profiles or capability flags, and no `LiteSink`-vs-`KafkaSink` fixture parity tests exist; and (4) `TopologyEdge` (`api/app/routers/topology.py:64-71`) lacks observed-vs-inferred distinction/filtering, `storage/writer/` ignores the new `Envelope` provenance fields, and `scripts/verify-vertical-slice.ps1` does not yet cover an agentless target, `connectors/servicenow/`, duplicate-delivery idempotency, or outage-induced `stale`/`unavailable` local reads.

**Primary recommendation:** Sequence Phase 54 in 4 waves: (Wave 1) `P54-01` handoff/baseline/traceability docs + `P54-02` containerized `buf generate`, `envelope_adapter.go` getter wiring, and bounded DLQ/replay; (Wave 2) `P54-03` `LiteSink` bounded WAL/spool + `FlowsHandler` Lite `FlowsWriter` path + `P54-04` profile config, `/api/v1/workspace-status` capabilities, and `LiteSink`/`KafkaSink` parity tests; (Wave 3) `P54-05` `TopologyEdge` observed-vs-inferred + `storage/writer` provenance wiring; (Wave 4) `P54-06` end-to-end vertical slice verification and report.

## Project Constraints (from AGENTS.md)

- **Multi-tenancy everywhere:** Every table, Kafka topic, query, Valkey key, and API endpoint enforces `tenant_id` (`FORCE ROW LEVEL SECURITY` in Postgres) `[VERIFIED: AGENTS.md]`.
- **Agent isolation (`SEC-11`):** Agents talk ONLY to `gateway/` over mTLS (`:9443`); never embed DB credentials or release DB drivers in `agent/` `[VERIFIED: AGENTS.md]`.
- **Bounded resources:** All buffers, queues, retries, JSON bodies (`<= 16 MiB` gateway, `<= 1 MiB` `local-json`), `cel-go` cost (`10,000`), and label budgets (`<= 16` labels, `<= 128` bytes/value) are hard-capped `[VERIFIED: AGENTS.md]`.
- **Signed execution (`SEC-15`):** Server-pushed exec/WASM checks require Ed25519 signature verification; unsigned manifests never execute `[VERIFIED: AGENTS.md]`.
- **No new AI/LLM:** Zero new AI/LLM features in Phase 54 (`D-54-05`); deterministic correlation/RCA only `[VERIFIED: 54-CONTEXT.md:27]`.
- **Security human-review gates (`[HUMAN REVIEW]`):** Auth/SSO/SAML, agent enrollment/tokens, update/check signing, RBAC/RLS tenancy (`00021`, `00025`, `authority.py`), Vault `secret_ref`, collector connect-time SSRF, `cel-go` sandbox rules, and `tenant_id` derivation (`ADR-008`) require human review before merge `[VERIFIED: AGENTS.md; decision-log.md:21]`.
- **Git & dirty tree (`D-54-04`):** Do NOT reset, stash, reformat unrelated code, or run `git commit` without explicit human approval (`534` entries in `git status --short` on top of `ad2a0f7`) `[VERIFIED: 54-CONTEXT.md:26]`.
- **Honest reporting:** Never claim scale, accuracy, HA, or test results that were not run end to end; always report failures and skipped checks; use the 9 evidence labels without substitution `[VERIFIED: AGENTS.md; 54-CONTEXT.md:27]`.

## Key Findings by Requirement (`P54-01`..`P54-06`)

### P54-01 (`49-01`..`49-03`): Phase 48 Handoff, Repository Baseline & Traceability
- **Phase 48 sign-off & inventory:** `docs/architecture/phase-48/verification-report.md:8,14-22,123-137` records Human Sign-Off `APPROVED` (`2026-12-16T01:49:09+05:30`) for `16` ADRs (`docs/adr/ADR-001`..`ADR-016`), `24` architecture docs (`docs/architecture/phase-48/`), `17` Draft 2020-12 JSON Schemas (`contracts/v1/`), `47` fixtures (`27` positive, `20` negative), and `55` passing conformance tests `[VERIFIED: docs/architecture/phase-48/verification-report.md:8,14-22,123-137]`.
- **ADR `[HUMAN REVIEW]` status:** `docs/architecture/phase-48/decision-log.md:14-29,38` marks `5` ADRs as requiring explicit security `[HUMAN REVIEW]`: `ADR-001` (SAML), `ADR-002` (Storage Module), `ADR-008` (`tenant_id` derivation), `ADR-012` (read-only CMDB allowlist), and `ADR-015` (Ed25519 + SSRF) `[VERIFIED: docs/architecture/phase-48/decision-log.md:14-29,38]`.
- **TCO-first Rule 7 vs `ADR-004` (`49-18` gap):** `07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md:96` mandates *"Consistent hashing is not, by itself, HA."* `decision-log.md:17` notes `ADR-004` specifies consistent-hash ring (`collectors/internal/shard/ring.go:7-18`). `phase-48-handoff.md` must explicitly flag the required ADR extension for lease-backed fencing (`49-18`, implemented in Phase 55) `[VERIFIED: decision-log.md:17]`.
- **Resolved vs remaining `QUEUE_BACKEND=lite` mismatch:** `verification-report.md:106-109` flagged `sink.go:39-79` rejecting `QUEUE_BACKEND=lite`. On disk today, `gateway/internal/sink/sink.go:66-75` already accepts `case "none", "lite":` and instantiates `NewLiteSink`, matching `deploy/helm/zenvora/values-lite.yaml:12,25`. Classify this as `PARTIAL` (the backend switch works, but `LiteSink` lacks durable WAL/spool and `FlowsHandler` lacks a Lite path) `[VERIFIED: gateway/internal/sink/sink.go:66-75; deploy/helm/zenvora/values-lite.yaml:12,25]`.
- **Repository dirty state:** `git status --short` has `534` modified/untracked entries on top of `ad2a0f7`, and `docs/implementation/phase-49/` does not exist yet (`Test-Path` -> `False`) `[VERIFIED: workspace command]`.

### P54-02 (`49-04`, `49-09`): Proto Envelope Completion, DLQ/Quarantine & Audited Replay
- **Proto schema vs generated Go drift:** `proto/zenvora/ingest/v1/ingest.proto:16-29` defines:
  - `string source_id = 5;`
  - `string source_instance_id = 6;`
  - `string collection_method = 7;`
  - `google.protobuf.Timestamp observed_at = 8;`
  - `google.protobuf.Timestamp collected_at = 9;`
  - `string idempotency_key = 16;`
  - `string mapping_profile_version = 17;`
  `proto/gen/go/zenvora/ingest/v1/ingest.pb.go:25-40` only contains fields `1..4` (`TenantId`, `HostId`, `SchemaVersion`, `SentAt`) and `Payload` (`10..13`) `[VERIFIED: proto/zenvora/ingest/v1/ingest.proto:16-29; proto/gen/go/zenvora/ingest/v1/ingest.pb.go:25-40]`.
- **Generation tooling:** Native `buf`, `protoc`, and `protoc-gen-go` are absent on this Windows host, while `podman.exe` is available and `proto/buf.gen.yaml:1-13` uses remote plugins (`buf.build/protocolbuffers/go:v1.36.11`, `buf.build/grpc/go:v1.5.1`) `[VERIFIED: proto/buf.gen.yaml:1-13]`. Use containerized `buf generate` (`docker.io/bufbuild/buf`) via Podman, and verify `events.pb.go:231` remains intact after regeneration (`D-54-01`).
- **Adapter wiring & N-2 safety:** `gateway/internal/ingest/envelope_adapter.go:107-119` stubs all 7 fields behind `// TODO(buf-gen)`. Wire `env.GetSourceId()`, `env.GetSourceInstanceId()`, `env.GetCollectionMethod()`, `env.GetObservedAt()`, `env.GetCollectedAt()`, `env.GetIdempotencyKey()`, and `env.GetMappingProfileVersion()`, keeping `StrictModeFromEnv()` (`envelope_adapter.go:48-58`) default `false` so `schema_version = 1` agents continue to work via `EnvelopeCompatFallbackTotal` `[VERIFIED: gateway/internal/ingest/envelope_adapter.go:48-58,107-119]`.
- **DLQ/Quarantine & Audited Replay:** `gateway/` currently has **0** DLQ, quarantine, or dry-run replay implementations (`Select-String` across `gateway/**/*.go` returned 0 hits). Implement a bounded on-disk quarantine/DLQ store (hard-capped bytes/records, never storing unredacted secrets) with counters (`accepted`, `rejected`, `duplicated`, `delayed`, `retried`, `quarantined`, `replayed`) and an audited dry-run-first replay CLI/helper (`[HUMAN REVIEW]` on `tenant_id` derivation per `ADR-008`) `[VERIFIED: gateway/internal/ingest/envelope_adapter.go:86-105]`.

### P54-03 (`49-19`): Durable Local WAL/Spool for `LiteSink` & Lite `FlowsHandler` Path
- **`LiteSink` gap:** `gateway/internal/sink/sink.go:144-167` implements `LiteSink.Publish` as a synchronous call to `l.writer.WriteEnvelopes(ctx, []*ingestv1.Envelope{env})` with zero buffering, batching, retry, or disk persistence across ClickHouse restarts/outages `[VERIFIED: gateway/internal/sink/sink.go:144-167]`.
- **Reusable spool pattern:** `collectors/internal/sitebuf/buffer.go:15-90` (`DiskBuffer`) implements a zero-dependency, mutex-protected bounded FIFO disk buffer (`DefaultMaxBytes = 64 << 20`, `DefaultMaxItemBytes = 4 << 20`, numbered `.rec` segments, atomic `.tmp-` writes, `Ack`/`Flush`, `EvictedCount`) `[VERIFIED: collectors/internal/sitebuf/buffer.go:15-90]`. Reuse this pattern in `gateway/internal/sink/spool.go` (marshaling `proto.Marshal(env)` into `.rec` segments, batching up to N envelopes, jittered exponential backoff on ClickHouse error, and background replay loop).
- **`FlowsHandler` gaps:** `gateway/internal/ingest/flows_handler.go:49-114` only accepts `FlowProducer` (Kafka) and is not wired into `gateway/cmd/gateway/main.go`. Additionally:
  1. `flows_handler.go:105` marshals `FlowBatch` (`{tenant_id, site_id, exporter_ip, records: [...]}`), whereas `storage/cmd/writer/main.go:105-106` unmarshals a single `writer.FlowRecord` `[VERIFIED: gateway/internal/ingest/flows_handler.go:105; storage/cmd/writer/main.go:105-106]`.
  2. `flows_handler.go:20-39` (`ingest.FlowRecord`) uses `TOS`, `InputIf`, `OutputIf`, `WindowStartUnixMs`, `WindowEndUnixMs` while `storage/writer/flows_writer.go:14-35` (`writer.FlowRecord`) uses `Timestamp`, `TCPFlags`, `InputSNMP`, `OutputSNMP`, `AppProtocol`, `FlowSource`, `SamplingRate` `[VERIFIED: gateway/internal/ingest/flows_handler.go:20-39; storage/writer/flows_writer.go:14-35]`.
  Add a `FlowSink` / `writer.FlowsWriter` path to `FlowsHandler` for `QUEUE_BACKEND=lite|none` with explicit field mapping from `ingest.FlowBatch` -> `[]writer.FlowRecord`, while keeping `storage/cmd/writer/main.go:25-29` exiting cleanly on `lite`/`none` `[VERIFIED: storage/cmd/writer/main.go:25-29]`.

### P54-04 (`49-20`, `49-21`): Profile Config, `/api/v1/workspace-status` Capabilities & Lite/Kafka Parity
- **Profile configuration gap:** `api/app/config.py:21-45` (`Settings`) has no `deployment_profile` (`lite`|`standard`|`distributed`) field or validator `[VERIFIED: api/app/config.py:21-45]`.
- **`/api/v1/workspace-status` extension (`D-54-03`):** `api/app/routers/overview.py:404-426` and `api/app/services/health_probe.py:108-175` return `WorkspaceStatusResponse` (`overall_status`, `checked_at`, `version`, `components`). Add optional/defaulted fields (`profile`, `capabilities`, `topology_limits`) to `WorkspaceStatusResponse` and `sanitize_workspace_status` without breaking existing assertions in `api/tests/test_workspace_status_u15.py:109-115` `[VERIFIED: api/app/routers/overview.py:404-426; api/tests/test_workspace_status_u15.py:109-115]`.
- **Lite vs Distributed parity tests:** `gateway/internal/sink/sink_test.go:97-115` only tests `LiteSink.Publish` against `noopInserter`. Add contract-parity tests feeding identical canonical fixtures (metrics, logs, events, heartbeats, flows, duplicate `idempotency_key`, tenant mismatch) through `LiteSink` and `KafkaSink` (plus `storage/writer` consumer) and asserting identical normalized output and error semantics `[VERIFIED: gateway/internal/sink/sink_test.go:97-115]`.

### P54-05 (`49-05`..`49-08`, `49-10`): Canonical Identity, Topology Evidence, Authority, Freshness & Normalization
- **Existing foundation:** Migrations `storage/postgres/migrations/00021_canonical_source_instances_provenance.sql` through `00025_phase53_connector_authority_cmdb.sql` and routers `api/app/routers/{authority.py,sources_freshness.py,reconciliation.py,topology.py}` are implemented and pass `30` unit tests `[VERIFIED: storage/postgres/migrations/00021_canonical_source_instances_provenance.sql:1-90; storage/postgres/migrations/00025_phase53_connector_authority_cmdb.sql:1-100]`.
- **Remaining wiring gaps:**
  1. `api/app/routers/topology.py:64-71` (`TopologyEdge`) only exposes `id, source, target, relationship_type, confidence, source_system` — it does not distinguish directly observed vs inferred edges (`is_inferred` / `evidence_type`) or support filtering by `source`, `confidence`, `freshness`, and `relationship_type` (`49-06`) `[VERIFIED: api/app/routers/topology.py:64-71]`.
  2. `storage/writer/` (`writer.go`) does not yet persist the new `Envelope` metadata (`SourceId`, `SourceInstanceId`, `CollectionMethod`, `ObservedAt`, `CollectedAt`, `IdempotencyKey`, `MappingProfileVersion`) (`Select-String` returned 0 hits).

### P54-06 (`49-11`, `49-12`): Narrow End-to-End Vertical Slice
- **Current script scope:** `scripts/verify-vertical-slice.ps1:25-272` runs Podman Compose (`--profile standard`), migrations, PKI, `writer`, `gateway` (`QUEUE_BACKEND=kafka`), `api`, and `agent-core.exe`, verifying ClickHouse `metrics_samples`, API `401` on spoofed `X-Tenant-ID`, `/api/v1/metrics/query`, `/api/v1/metrics/stream` SSE, agent footprint, and `ui/` build `[VERIFIED: scripts/verify-vertical-slice.ps1:25-272]`.
- **Missing vertical slice elements for `49-11`/`49-12`:**
  1. `QUEUE_BACKEND=lite` execution path (proving Kafka-absent vertical slice).
  2. 1 Go agentless target (e.g., `collectors/` SNMP/REST/local simulator).
  3. `connectors/servicenow/` initial + incremental watermark sync (`MockServiceNowServer` in `connectors/servicenow/mock_server.py` + `connectors/servicenow/sync.py`).
  4. Duplicate-delivery idempotency check and simulated source outage preserving local reads with `stale`/`unavailable` freshness markers (`api/app/routers/sources_freshness.py:93-120`) `[VERIFIED: api/app/routers/sources_freshness.py:93-120]`.

## Standard Stack

| Component | Version / Detail | Purpose | Source |
|---|---|---|---|
| Go | `go 1.26.1` | Gateway, `LiteSink`, `FlowsHandler`, `storage/writer` | `[VERIFIED: AGENTS.md]` |
| Protobuf / Buf | `buf.gen.yaml` (`protoc-gen-go v1.36.11`, `grpc/go v1.5.1`) | Regenerate `ingest.pb.go` via containerized `buf` | `[VERIFIED: proto/buf.gen.yaml:8-13]` |
| Python / FastAPI | `3.11.9` + FastAPI + Pydantic v2 + `psycopg` | Control-plane routers (`overview.py`, `topology.py`, `authority.py`, `sources_freshness.py`) | `[VERIFIED: AGENTS.md; api/app/routers/topology.py:16-18]` |
| Rust Host Agent | `rustc 1.94.0` (`agent-core`) | Native host telemetry (`<= 7 MB` binary, `<= 10 MB` RSS) | `[VERIFIED: AGENTS.md]` |
| Storage | ClickHouse `26.8 LTS` + PostgreSQL `19` (`00001..00025`) | Local-first telemetry + RLS canonical metadata | `[VERIFIED: AGENTS.md; storage/postgres/migrations/]` |

## Architecture Patterns

### Pattern 1: N-2 Dual-Accept Protobuf Envelope (`envelope_adapter.go`)
- Always derive `TenantID` from authenticated transport identity (`authTenantID` via mTLS SPIFFE SAN / JWT / API token) and reject payload `tenant_id` mismatches with `codes.PermissionDenied` (`TENANT_MISMATCH`) regardless of `ENVELOPE_STRICT_MODE` (`envelope_adapter.go:96-105`).
- Read additive fields `5..9` and `16..17` when present; fall back to `authHostID`/`GetHostId()`, `"agent"`, `GetSentAt()`, `time.Now().UTC()`, and `DeterministicIdempotencyKey(...)` when `ENVELOPE_STRICT_MODE=false` (`envelope_adapter.go:136-168`).

### Pattern 2: Bounded FIFO Disk WAL/Spool (`sitebuf` pattern)
- Write serialized `proto.Marshal(env)` records atomically via `.tmp-<seq>` + `os.Rename` to `<seq>.rec` segments under a hard byte cap (`MaxBytes`, `MaxItemBytes`), evicting or rejecting with explicit metrics/audit logs when full (`collectors/internal/sitebuf/buffer.go:15-90`).
- Replay in bounded batches with jittered exponential backoff on ClickHouse errors so transient outages do not lose data or OOM the gateway.

### Pattern 3: Local-First Control Plane (`sources_freshness.py`, `overview.py`)
- Routine GET routes (`GET /api/v1/workspace-status`, `GET /api/v1/sources/freshness`, `GET /api/v1/topology`) read strictly from local PostgreSQL/ClickHouse under `app.tenant_id` RLS and never issue synchronous outbound vendor HTTP calls.

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---|---|---|---|
| Protobuf Go structs | Hand-editing `ingest.pb.go` | Containerized `buf generate` (`proto/buf.gen.yaml`) | Descriptor raw bytes and reflection tables must match `proto3` wire format |
| Bounded disk spool | Custom ad-hoc append-only file without caps | `collectors/internal/sitebuf/buffer.go` pattern (`.rec` + `.tmp-` + `MaxBytes`) | Prevents disk exhaustion and partial-write corruption on crash |
| Freshness state machine | Ad-hoc timestamp math in UI/routers | `compute_freshness_state()` (`api/app/routers/sources_freshness.py:93-120`) | Already implements `ADR-010` precedence (`paused > unavailable > never_seen > fresh > delayed > stale`) |

## Common Pitfalls

1. **Overwriting `events.pb.go` fix during `buf generate`:** After running containerized `buf generate`, immediately run `go test -count=1 ./internal/sink/... ./internal/ingest/...` in `gateway/` to verify `events.pb.go:231` did not regress (`D-54-01`).
2. **`FlowBatch` vs `FlowRecord` struct mismatch:** `gateway/internal/ingest/flows_handler.go:20-47,105` marshals `FlowBatch` with `WindowStartUnixMs`/`InputIf`, while `storage/writer/flows_writer.go:14-35` expects `FlowRecord` with `Timestamp`/`InputSNMP`. Map explicitly in the Lite `FlowsWriter` adapter and fix/align the JSON shape.
3. **Breaking `test_workspace_status_u15.py`:** `api/tests/test_workspace_status_u15.py:109-115` asserts exact keys (`overall_status`, `checked_at`, `version`, `components` IDs). Keep new `profile`/`capabilities`/`topology_limits` fields additive with safe defaults.
4. **Touching unrelated dirty files:** `534` entries are dirty/untracked in `git status --short`. Scope edits strictly to Phase 54 files and never run `git commit`, `git reset`, or `git stash` (`D-54-04`).

## Environment Availability

| Dependency | Required By | Available | Version / Path | Fallback |
|---|---|---|---|---|
| `go` | Gateway & writer build/tests | ✓ | `C:\Program Files\Go\bin\go.exe` | — |
| `cargo` | Rust `agent-core` build/tests | ✓ | `C:\Users\abhim\.cargo\bin\cargo.exe` | — |
| `python` (`api\.venv`) | FastAPI & conformance tests | ✓ | `Python 3.11.9` | — |
| `podman` | Compose stack & containerized `buf` | ✓ | `podman.exe` | — |
| `buf` / `protoc` | `ingest.pb.go` regeneration | ✗ | — | Run `podman run --rm -v ... docker.io/bufbuild/buf generate` |

## Validation Architecture

### Test Framework
| Property | Value |
|---|---|
| Frameworks | `pytest` (`api\.venv\Scripts\python.exe -m pytest`), `go test`, `cargo test` |
| Config file | None at repo root (`tests/contracts/test_phase48_conformance.py` + `api/tests/*.py` + Go `*_test.go`) |
| Quick run command | `python -m pytest tests\contracts\test_phase48_conformance.py -q; Push-Location gateway; go test -count=1 ./internal/sink/... ./internal/ingest/...; Pop-Location` |
| Full suite command | `powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1` |

### Baseline Observed Test Results (Run This Session)
- `python -m pytest tests\contracts\test_phase48_conformance.py -q` → `55 passed in 1.37s`
- `Push-Location gateway; go test -count=1 ./internal/sink/... ./internal/ingest/...; Pop-Location` → `ok github.com/abhimanyu840/Zenvora/gateway/internal/sink 0.221s`, `ok github.com/abhimanyu840/Zenvora/gateway/internal/ingest 0.201s`
- `Push-Location storage; go test -count=1 ./writer/...; Pop-Location` → `ok github.com/abhimanyu840/Zenvora/storage/writer 0.236s`
- `Push-Location api; .\.venv\Scripts\python.exe -m pytest tests\test_authority.py tests\test_reconciliation.py tests\test_sources_freshness.py tests\test_topology.py tests\test_workspace_status_u15.py -q; Pop-Location` → `30 passed, 9 warnings in 6.87s`

### Phase Requirements → Test Map
| Req ID | Behavior | Test Type | Automated Command | File Exists? |
|---|---|---|---|---|
| **P54-01** | 17 schemas & 47 fixtures conformant | contract | `python -m pytest tests\contracts\test_phase48_conformance.py -q` | ✅ |
| **P54-02** | `Envelope` fields `5..9`, `16..17` getters, N-2 fallback, DLQ/replay | unit | `Push-Location gateway; go test -count=1 ./internal/ingest/...; Pop-Location` | ✅ (extend `envelope_adapter_test.go`) |
| **P54-03** | `LiteSink` WAL/spool + outage replay + Lite `FlowsHandler` | unit | `Push-Location gateway; go test -count=1 ./internal/sink/... ./internal/ingest/...; Pop-Location` | ✅ (extend `sink_test.go`) |
| **P54-04** | Profile config + `/api/v1/workspace-status` + `LiteSink`/`KafkaSink` parity | unit + contract | `Push-Location api; .\.venv\Scripts\python.exe -m pytest tests\test_workspace_status_u15.py -q; Pop-Location; Push-Location gateway; go test -count=1 ./internal/sink/...; Pop-Location` | ✅ / ❌ Wave 0 parity test |
| **P54-05** | Observed-vs-inferred edges, authority, 4-timestamp freshness | unit | `Push-Location api; .\.venv\Scripts\python.exe -m pytest tests\test_authority.py tests\test_sources_freshness.py tests\test_topology.py -q; Pop-Location` | ✅ |
| **P54-06** | Vertical slice (agent + agentless + ServiceNow + outage/stale) | integration / e2e | `powershell -ExecutionPolicy Bypass -File scripts\verify-vertical-slice.ps1` | ✅ (extend for `P54-06`) |

### Wave 0 Gaps
- `gateway/internal/sink/parity_test.go` — identical `contracts/v1/` fixtures run through `LiteSink` and `KafkaSink` (`P54-04`).
- `gateway/internal/ingest/dlq_test.go` — bounded quarantine & dry-run replay tests (`P54-02`).

## Security Domain

| ASVS Category | Applies | Standard Control |
|---|---|---|
| V2 Authentication | yes | mTLS SPIFFE SAN (`:9443`), SHA-256 Bearer `resolve_api_token`, OIDC (`[HUMAN REVIEW]`) |
| V4 Access Control | yes | `tenant_id` derived from auth transport (`TENANT_MISMATCH` -> `PermissionDenied`), Postgres `FORCE ROW LEVEL SECURITY` |
| V5 Input Validation | yes | Pydantic `extra="forbid"`, `MaxSamplesPerBatch = 10_000`, `MaxFlowRecordsPerBatch = 10000`, bounded spool caps |
| V10 Malicious Code / SSRF | yes | `validate_webhook_url` SSRF guard (`topology.py`), Vault `secret_ref` only (zero inline secrets) |

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|---|---|---|
| A1 | Containerized `docker.io/bufbuild/buf` can pull/run via `podman` on this host (with network access to `buf.build` remote plugins in `proto/buf.gen.yaml`). | P54-02 / Environment Availability | If air-gapped or offline, `protoc` + `protoc-gen-go` must be run inside a local container image with cached plugins. |

## Sources

### Primary (HIGH confidence — Read/Run This Session)
- [54-CONTEXT.md](file:///c:/Users/abhim/code_playground/Zenvora/.planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-CONTEXT.md)
- [07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md](file:///c:/Users/abhim/code_playground/Zenvora/ai-workspace/prompts/specs/07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md)
- [verification-report.md](file:///c:/Users/abhim/code_playground/Zenvora/docs/architecture/phase-48/verification-report.md) & [decision-log.md](file:///c:/Users/abhim/code_playground/Zenvora/docs/architecture/phase-48/decision-log.md)
- [ingest.proto](file:///c:/Users/abhim/code_playground/Zenvora/proto/zenvora/ingest/v1/ingest.proto), [ingest.pb.go](file:///c:/Users/abhim/code_playground/Zenvora/proto/gen/go/zenvora/ingest/v1/ingest.pb.go), [envelope_adapter.go](file:///c:/Users/abhim/code_playground/Zenvora/gateway/internal/ingest/envelope_adapter.go)
- [sink.go](file:///c:/Users/abhim/code_playground/Zenvora/gateway/internal/sink/sink.go), [flows_handler.go](file:///c:/Users/abhim/code_playground/Zenvora/gateway/internal/ingest/flows_handler.go), [main.go](file:///c:/Users/abhim/code_playground/Zenvora/storage/cmd/writer/main.go), [flows_writer.go](file:///c:/Users/abhim/code_playground/Zenvora/storage/writer/flows_writer.go)
- [overview.py](file:///c:/Users/abhim/code_playground/Zenvora/api/app/routers/overview.py), [health_probe.py](file:///c:/Users/abhim/code_playground/Zenvora/api/app/services/health_probe.py), [topology.py](file:///c:/Users/abhim/code_playground/Zenvora/api/app/routers/topology.py), [authority.py](file:///c:/Users/abhim/code_playground/Zenvora/api/app/routers/authority.py), [sources_freshness.py](file:///c:/Users/abhim/code_playground/Zenvora/api/app/routers/sources_freshness.py)
- [verify-vertical-slice.ps1](file:///c:/Users/abhim/code_playground/Zenvora/scripts/verify-vertical-slice.ps1), [sync.py](file:///c:/Users/abhim/code_playground/Zenvora/connectors/servicenow/sync.py)

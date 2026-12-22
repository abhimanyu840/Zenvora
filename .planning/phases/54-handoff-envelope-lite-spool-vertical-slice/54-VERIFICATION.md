---
phase: 54-handoff-envelope-lite-spool-vertical-slice
verified: 2026-12-21T20:50:37Z
status: human_needed
score: 20/20 must-haves verified
covered_files:
  - ".planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-01-PLAN.md"
  - ".planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-01-SUMMARY.md"
  - ".planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-02-PLAN.md"
  - ".planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-02-SUMMARY.md"
  - ".planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-03-PLAN.md"
  - ".planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-03-SUMMARY.md"
  - ".planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-04-PLAN.md"
  - ".planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-04-SUMMARY.md"
  - ".planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-05-PLAN.md"
  - ".planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-05-SUMMARY.md"
  - ".planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-06-PLAN.md"
  - ".planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-06-SUMMARY.md"
  - ".planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-07-PLAN.md"
  - ".planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-07-SUMMARY.md"
  - "api/app/config.py"
  - "api/app/routers/flows.py"
  - "api/app/routers/overview.py"
  - "api/app/routers/topology.py"
  - "api/app/services/health_probe.py"
  - "api/tests/test_flows.py"
  - "api/tests/test_topology.py"
  - "api/tests/test_workspace_status_u15.py"
  - "docs/implementation/phase-49/contract-to-code-matrix.md"
  - "docs/implementation/phase-49/implementation-backlog.md"
  - "docs/implementation/phase-49/lite-profile-validation.md"
  - "docs/implementation/phase-49/phase-48-handoff.md"
  - "docs/implementation/phase-49/repository-baseline.md"
  - "docs/implementation/phase-49/vertical-slice-report.md"
  - "gateway/cmd/gateway/listeners_test.go"
  - "gateway/cmd/gateway/main.go"
  - "gateway/internal/ingest/dlq.go"
  - "gateway/internal/ingest/dlq_test.go"
  - "gateway/internal/ingest/envelope_adapter.go"
  - "gateway/internal/ingest/envelope_adapter_test.go"
  - "gateway/internal/ingest/flows_handler.go"
  - "gateway/internal/ingest/flows_handler_test.go"
  - "gateway/internal/jsoningest/handler.go"
  - "gateway/internal/sink/parity_test.go"
  - "gateway/internal/sink/sink.go"
  - "gateway/internal/sink/sink_test.go"
  - "gateway/internal/sink/spool.go"
  - "proto/gen/go/zenvora/ingest/v1/events.pb.go"
  - "proto/gen/go/zenvora/ingest/v1/flows.pb.go"
  - "proto/gen/go/zenvora/ingest/v1/ingest.pb.go"
  - "proto/gen/go/zenvora/ingest/v1/ingest_grpc.pb.go"
  - "proto/gen/go/zenvora/ingest/v1/logs.pb.go"
  - "proto/gen/go/zenvora/ingest/v1/metrics.pb.go"
  - "proto/zenvora/ingest/v1/ingest.proto"
  - "scripts/verify-vertical-slice.ps1"
  - "storage/cmd/writer/main.go"
  - "storage/postgres/migrations/00027_entity_relationships_provenance.sql"
  - "storage/writer/writer.go"
  - "storage/writer/writer_test.go"
covered_digest: "v4:sha256:6c479761b64f57ab6c7d8d37427382b05cdff608a3f352c62a8aef801b0da736"
behavior_unverified: 0
overrides_applied: 0
advisory:
  - finding: "Historical baseline drift in docs/implementation/phase-49/vertical-slice-report.md:33-34,40 (and repository-baseline.md predating HEAD 8e18c2c + closeout working tree); tests/contracts/fixtures/v1/ currently contains 54 .json files (47 documented at 54-01 snapshot). Prior advisory on lite flows_ingest mismatch is CLOSED by Q1 / D-54-02 (Plan 54-06), and lite-profile-validation.md:47 was updated in Plan 54-07."
    category: other
    reason: "ZV-FIX-01..07 added migration 00027_entity_relationships_provenance.sql, LEFT JOIN freshness_states in topology.py, Idempotency-Key header propagation in jsoningest/handler.go:28-37,128-130,223, and boundedKeySet sample dedup in storage/writer/writer.go:19-87 (asserted as 2 samples in parity_test.go:300-307). Q1 / D-54-02 removed unspooled Lite POST /v1/flows at gateway/cmd/gateway/main.go:156 and replaced the specs[0] fallback with mountFlowsHandler."
    evidence_status: "verified in code and Plan 54-06 tests (TestMountFlowsHandlerProfiles 16/16 pass; api/tests 301 passed)"
human_verification:
  - test: "[HUMAN REVIEW] Review Envelope tenant_id derivation & TENANT_MISMATCH enforcement (ADR-008, T-54-03, Register #3c)"
    expected: "NormalizeAndValidateEnvelope derives TenantID exclusively from authTenantID, rejects empty authTenantID with codes.Unauthenticated, and rejects payload tenant_id mismatches with codes.PermissionDenied (TENANT_MISMATCH) regardless of strict mode; mixed N-1/N-2 agent transition tested against live gateway."
    why_human: "Security human-review gate explicitly deferred to real-server validation per AGENTS.md and docs/validation/real-server-validation-register.md #3c."
  - test: "[HUMAN REVIEW] Review bounded DLQ secret redaction, POSIX permissions & ReplayOptions.Execute safety (T-54-04, T-54-05, T-54-06, Register #6)"
    expected: "Confirm sensitiveKeyTerms/regexes in gateway/internal/ingest/dlq.go:54-57 cover required credential shapes, confirm 0o750/0o600 permissions on Linux via stat, confirm opt-in Execute: true replay audit trail, and verify RBAC enforcement on any future HTTP/CLI caller."
    why_human: "Security human-review gate explicitly deferred to real-server validation per AGENTS.md and docs/validation/real-server-validation-register.md #6."
  - test: "[HUMAN REVIEW] Review topology.py RLS isolation & migration 00027 provenance/freshness joins (T-54-12, Register #6)"
    expected: "Verify entity_relationships LEFT JOIN freshness_states under non-superuser zenvora_app RLS across multi-tenant data on PostgreSQL 19, confirm missing freshness returns 'unknown' (never 'fresh'), and review # [HUMAN REVIEW] markers at api/app/routers/topology.py:866,942."
    why_human: "Security human-review gate explicitly deferred to real-server validation per AGENTS.md and docs/validation/real-server-validation-register.md #6."
  - test: "RESOLVED (Q1 / D-54-02, Plan 54-06) — Lite flows_ingest capability-flag alignment (api/app/config.py:40 vs gateway/cmd/gateway/main.go:156)"
    expected: "Unspooled Lite POST /v1/flows removed at gateway/cmd/gateway/main.go:156 so runtime matches flows_ingest: False; mountFlowsHandler enforces lcfg.enableOTLP() and specs[i].addr == lcfg.otlpHTTPAddr (TestMountFlowsHandlerProfiles 16/16 pass). ingest.NewLiteFlowsHandler retained unmounted."
    why_human: "Resolved — no remaining action needed beyond reviewing the 4-commit split before Phase 55 (ZENVORA_FLOWS_ENABLED=false writer default tracked separately as out-of-scope follow-up)."
  - test: "Execute platform-deferred Linux CI & protobuf checks (Register #7)"
    expected: "Run go test -race -count=1 ./..., buf lint, buf breaking, buf generate (confirm clean diff in proto/gen/go/), helm lint/template (standard/lite/openshift), Linux musl/ARM64 .deb/.rpm packaging, and Windows WiX MSI signing on CI runners."
    why_human: "buf, protoc, helm, and 64-bit Linux race detector/packaging toolchains are unavailable on local Windows workstation."
  - test: "Execute real-server & external-vendor vertical slice validation (Register #8, #9)"
    expected: "Validate ServiceNow/Dynatrace/ManageEngine real sandbox sync, outage stale-read UI behavior, multi-node HA failover/DR, and sustained load/soak benchmarks against deployed infrastructure (local dev DB currently has 0 seeded entities/source_instances)."
    why_human: "Requires live external vendor sandboxes, multi-node cluster hardware, and human sign-off per docs/validation/real-server-validation-register.md."
---

# Phase 54: Handoff Envelope, Lite Spool & Vertical Slice Verification Report

**Phase Goal:** Reconcile Phase 48 handoff and repository baseline (`docs/implementation/phase-49/`), sync `ingest.pb.go` with additive `Envelope` fields `5..9` and `16..17`, equip `LiteSink` and `FlowsHandler` with a durable local WAL/spool and Kafka-free persistence, add profile capability reporting to `/api/v1/workspace-status`, and prove the representative native + external-connector vertical slice.
**Verified:** 2026-12-21T20:50:37Z
**Baseline HEAD:** `8e18c2c` (`main`, with uncommitted `ZV-FIX-01..07` + closeout `54-06`/`54-07` changes; exact counts in `docs/validation/stabilization-closeout-report.md`)
**Status:** `human_needed`
**Re-verification:** Yes — refreshed in Plan `54-07` (`2026-12-22`) incorporating Q1 / `D-54-02` closure (Plan `54-06`), full `api/tests/` (`301 passed`), `TestMountFlowsHandlerProfiles` (`16/16`), and recomputed `covered_digest` (`49` files)

## Goal Achievement

### Observable Truths

All 20 `must_haves` truths across `54-01-PLAN.md` through `54-05-PLAN.md` plus the 3 `ROADMAP.md` Success Criteria were verified directly against the live codebase (not `SUMMARY.md` claims). Note that per `AGENTS.md`, `[HUMAN REVIEW]` security sign-offs and platform-deferred checks remain explicitly `DEFERRED_TO_REAL_SERVER_VALIDATION` and are NOT marked approved, keeping overall status at `human_needed`.

| # | Plan / Req | Truth | Status | Evidence |
|---|---|---|---|---|
| 1 | `54-01` / `P54-01` | `phase-48-handoff.md` reconciles `ADR-001..ADR-016`, `verification-report.md`, and `decision-log.md` against the 8 TCO-first rules, flagging `49-18` HA fencing on `ADR-004` | ✓ VERIFIED | `docs/implementation/phase-49/phase-48-handoff.md:1-106` (19,757 B): `16/16` ADRs (`ADR-001..ADR-016`), `4` `49-18` hits, `25` `PARTIAL` hits, `ADR-004` flagged `CONFLICTING` at line 57 |
| 2 | `54-01` / `P54-01` | `repository-baseline.md` records `ad2a0f7` and dirty tree inventory without resetting/stashing/modifying unrelated files (`D-54-04`) | ✓ VERIFIED | `docs/implementation/phase-49/repository-baseline.md` (12,095 B): `4` `ad2a0f7` hits; also records `b2fa4e1` baseline divergence honestly |
| 3 | `54-01` / `P54-01` | `contract-to-code-matrix.md` classifies all 17 `contracts/v1/` schemas using the 6 status + 9 evidence labels, zero AI/LLM scope | ✓ VERIFIED | `docs/implementation/phase-49/contract-to-code-matrix.md` (11,312 B): `17/17` `contracts/v1/*.schema.json` schemas mapped (advisory: `tests/contracts/fixtures/v1/` now has `54` `.json` files vs `47` at snapshot) |
| 4 | `54-01` / `P54-01` | `implementation-backlog.md` maps `49-01..49-34` across Phases 54–57 with dependencies, `[HUMAN REVIEW]` gates, and passing conformance suite | ✓ VERIFIED | `docs/implementation/phase-49/implementation-backlog.md` (12,306 B): `34/34` work packages, `12` `[HUMAN REVIEW]` hits; `test_phase48_conformance.py` + `test_vendor_contracts.py` → `61 passed in 1.01s` (`exit 0`, orchestrator-run) |
| 5 | `54-02` / `P54-02` | `ingest.pb.go` exposes `Envelope` fields `5..9` and `16..17` matching `ingest.proto:16-29`; `events.pb.go:231` intact without nil-map panic | ✓ VERIFIED | `proto/zenvora/ingest/v1/ingest.proto:16-29`; `proto/gen/go/zenvora/ingest/v1/ingest.pb.go:110,117,124,131,138,188,195` (7/7 getters); `events.pb.go:231-260` intact (`ZIX` prefix); `flows.pb.go` tracked since `a083a00`; `buf` deferred to Linux CI (Register #7) |
| 6 | `54-02` / `P54-02` | `envelope_adapter.go` reads all 7 additive getters with `0` `TODO(buf-gen)` stubs and `StrictModeFromEnv()` defaulting to `false` | ✓ VERIFIED | `gateway/internal/ingest/envelope_adapter.go:48-58,102-116` (`0` `TODO(buf-gen)` matches); N-2 fallback preserved (`:133-165`) |
| 7 | `54-02` / `P54-02` | `[HUMAN REVIEW]` `NormalizeAndValidateEnvelope` derives `TenantID` solely from `authTenantID` and rejects mismatches with `TENANT_MISMATCH` (`codes.PermissionDenied`) | ✓ VERIFIED (auto) / **HUMAN REVIEW DEFERRED** | `gateway/internal/ingest/envelope_adapter.go:91-100,167-177`; `go test -count=1 ./internal/ingest/...` `ok 0.379s` (orchestrator-run); human review deferred (Register #3c) |
| 8 | `54-02` / `P54-02` | `dlq.go` implements bounded on-disk quarantine/DLQ store, secret redaction, atomic counters, and audited dry-run-first replay | ✓ VERIFIED (auto) / **HUMAN REVIEW DEFERRED** | `gateway/internal/ingest/dlq.go:25-29` (`16 MiB` / `10,000` / `64 KiB`), `:54-57` redaction, `:61-96` `IngestCounters`, `:433-447` **`ZV-FIX` replaced unsafe zero-value `DryRun` with opt-in `Execute bool`** (preserving `DryRun` on `ReplayAuditEvent` `:455` & `ReplayReport` `:465`); `dlq_test.go:13,35,117,227,359,393`; human review deferred (Register #6) |
| 9 | `54-03` / `P54-03` | `LiteSink` persists failed/queued Envelopes to bounded local WAL/spool (`spool.go`, `.tmp-`/`.rec`) and replays with jittered exponential backoff | ✓ VERIFIED | `gateway/internal/sink/spool.go:18-38,84-100`, `gateway/internal/sink/sink.go:428-554`; `go test -count=1 ./internal/sink/...` `ok 0.381s` (orchestrator-run) |
| 10 | `54-03` / `P54-03` | `LiteSink` enforces hard `MaxBytes` and `MaxItemBytes` caps preventing unbounded disk/memory growth | ✓ VERIFIED | `gateway/internal/sink/spool.go:20-22` (`DefaultSpoolMaxBytes = 64 << 20`, `DefaultSpoolMaxItemBytes = 4 << 20`, `0o750`/`0o600` perms at `:36-37`) |
| 11 | `54-03` / `P54-03` | `FlowsHandler` Kafka path retained; unspooled Lite `POST /v1/flows` **disabled** per Q1 / `D-54-02` (superseding the Lite `FlowsWriter` clause) | ✓ VERIFIED (Q1 closed in `54-06`) | `gateway/cmd/gateway/main.go:156` removes `NewLiteFlowsHandler` mount; `mountFlowsHandler` gates `POST /v1/flows` on `lcfg.enableOTLP()` and `specs[i].addr == lcfg.otlpHTTPAddr` (`TestMountFlowsHandlerProfiles` `16/16` pass; `go test -count=1 ./cmd/gateway/...` exit `0`). `ingest.NewLiteFlowsHandler` retained unmounted (comment-only). Matches `api/app/config.py:40` (`flows_ingest: False`). |
| 12 | `54-03` / `P54-03` | `storage/cmd/writer/main.go` exits cleanly on `QUEUE_BACKEND=lite|none` without requiring Kafka | ✓ VERIFIED | `storage/cmd/writer/main.go:27-31` |
| 13 | `54-04` / `P54-04` | `api/app/config.py` validates `ZENVORA_DEPLOYMENT_PROFILE` against `('lite', 'standard', 'distributed')` and fails fast on invalid values | ✓ VERIFIED | `api/app/config.py:10-24,133,192-194`; `test_workspace_status_u15.py` passed inside `71 passed in 13.35s` (orchestrator-run) |
| 14 | `54-04` / `P54-04` | `GET /api/v1/workspace-status` reports profile, capabilities, and topology limits without breaking existing tests | ✓ VERIFIED | `api/app/routers/overview.py:404-431`, `api/app/services/health_probe.py:83,110-186`; `test_workspace_status_u15.py` `25 passed, 2 warnings` (exit `0`, Plan `54-06`). Aligned with `main.go:156` via Q1 / `D-54-02`. |
| 15 | `54-04` / `P54-04` | `gateway/internal/sink/parity_test.go` runs identical canonical fixtures through `LiteSink` and `KafkaSink` + `storage/writer` asserting identical output and error semantics | ✓ VERIFIED | `gateway/internal/sink/parity_test.go:185-356` (**`ZV-FIX` updated lines `300-307` to assert idempotent sample dedup: `2` samples on duplicate delivery, not `4`**); `go test -count=1 ./internal/sink/...` `ok 0.381s` (orchestrator-run) |
| 16 | `54-04` / `P54-04` | `docs/implementation/phase-49/lite-profile-validation.md` records observed Lite vs Distributed parity using canonical evidence labels | ✓ VERIFIED | Updated in Plan `54-07` (`2026-12-22`) with Q1 closure, pairing invariant, `ZENVORA_FLOWS_ENABLED=false` follow-up, unmounted `NewLiteFlowsHandler`, and post-`ZV-FIX` `2`-sample dedup at line `47`. |
| 17 | `54-05` / `P54-05` | `TopologyEdge` distinguishes observed vs inferred edges (`is_inferred`, `evidence_type`) and `GET /api/v1/topology` filters by `source`, `min_confidence`, `freshness`, `relationship_type` | ✓ VERIFIED (auto) / **HUMAN REVIEW DEFERRED** | `api/app/routers/topology.py:35,42-67,102-112,310-327,433-468,648,821-855`; **`ZV-FIX` added `storage/postgres/migrations/00027_entity_relationships_provenance.sql:4-23`, `LEFT JOIN freshness_states`, and defaults missing freshness to `"unknown"` (never `"fresh"`)**; `api/tests/test_topology.py:841,921-990`; human RLS review deferred (Register #6) |
| 18 | `54-05` / `P54-05` | `storage/writer/writer.go` preserves canonical `Envelope` provenance fields in normalized log/event metadata with bounded caps | ✓ VERIFIED | `storage/writer/writer.go:21-22,653-695` (`maxEnvelopeAttributes = 16`, `maxEnvelopeAttrValueByte = 128`, UTF-8 safe `truncateUTF8Bytes`); `writer_test.go:268`; `go test -count=1 ./writer/...` `ok 0.252s` (orchestrator-run) |
| 19 | `54-05` / `P54-06` | `scripts/verify-vertical-slice.ps1` executes Rust agent-core + Go agentless target + `MockServiceNowServer` initial/incremental sync, `lite` path, duplicate-delivery idempotency, and outage stale/unavailable reads | ✓ VERIFIED | `scripts/verify-vertical-slice.ps1:3-4,21,107,116,222-261,300-407`; `PSParser::Tokenize`: `1745` tokens / `0` errors; **`ZV-FIX` fixed `PYTHONPATH` (`:116,:383`) & PowerShell 5.1 temp-file execution (`MockServiceNowServer`)**; live Podman Compose runs recorded in `54-UAT.md:52` & prior `54-VERIFICATION.md:20` (`STANDARD_EXIT=0`, `LITE_EXIT=0`, `2.82 MB` binary / `7.96–7.98 MB` idle RSS; not re-executed in this verifier pass) |
| 20 | `54-05` / `P54-06` | `docs/implementation/phase-49/vertical-slice-report.md` records exact commands, outputs, and strict evidence labels without claiming unrun scale/HA/AI capabilities | ✓ VERIFIED | `docs/implementation/phase-49/vertical-slice-report.md` (11,181 B); advisory notes doc predates `ZV-FIX` fixes in `00027`, `jsoningest/handler.go`, and `writer.go` |

**Score:** 20/20 truths verified (automated checks passed; `flows_ingest` closed via Q1 / `D-54-02`; `human_needed` because `[HUMAN REVIEW]` gates and platform/real-server checks remain `DEFERRED_TO_REAL_SERVER_VALIDATION`)

### Required Artifacts

| Artifact | Expected | Status | Details |
|---|---|---|---|
| `docs/implementation/phase-49/{phase-48-handoff,repository-baseline,contract-to-code-matrix,implementation-backlog}.md` | Phase 48 reconciliation, `ad2a0f7` baseline, 17-schema matrix, `49-01..49-34` backlog | ✓ VERIFIED | Present (19,757 / 12,095 / 11,312 / 12,306 B); `16/16` ADRs, `17/17` schemas, `34/34` WPs |
| `proto/gen/go/zenvora/ingest/v1/{ingest,events,flows,ingest_grpc,logs,metrics}.pb.go` | Additive `Envelope` fields `5..9`, `16..17`, intact `events.pb.go`, tracked `flows.pb.go` | ✓ VERIFIED | All 7 getters present in `ingest.pb.go:110..195`; `events.pb.go:231-260` intact; `flows.pb.go` tracked since `a083a00` |
| `gateway/internal/ingest/envelope_adapter.go` | Wired N-2 dual-accept adapter, `0` `TODO(buf-gen)` | ✓ VERIFIED | `envelope_adapter.go:48-178`; fail-closed `TENANT_MISMATCH` (`:98-100`) |
| `gateway/internal/ingest/dlq.go` + `dlq_test.go` | Bounded DLQ, redaction, safe opt-in `ReplayOptions.Execute` | ✓ VERIFIED | `dlq.go:1-779` (`Execute bool` at `:434`), `dlq_test.go:13..423` |
| `gateway/internal/sink/spool.go` + `sink.go` | Bounded `.tmp-`/`.rec` WAL/spool and jittered replay loop | ✓ VERIFIED | `spool.go:1-424` (`64 MiB`/`4 MiB`), `sink.go:428-600` |
| `gateway/internal/ingest/flows_handler.go` + `gateway/cmd/gateway/main.go` + `listeners_test.go` | Kafka `FlowsHandler` + `mountFlowsHandler` (`NewLiteFlowsHandler` retained unmounted per Q1) | ✓ VERIFIED | `flows_handler.go` (comment-only), `main.go:156` (Lite mount removed), `TestMountFlowsHandlerProfiles` `16/16` pass |
| `gateway/internal/jsoningest/handler.go` | `Idempotency-Key` HTTP header parsing & propagation | ✓ VERIFIED | `ZV-FIX`: `handler.go:23-37,128-130,223` propagates header into `Envelope.IdempotencyKey` |
| `api/app/config.py`, `health_probe.py`, `overview.py` | Validated `deployment_profile` + sanitized `/api/v1/workspace-status` | ✓ VERIFIED | `config.py:10-80,133,192-194`, `health_probe.py:83,110-186`, `overview.py:404-431` (advisory: `config.py:40` `flows_ingest: False`) |
| `api/app/routers/flows.py` + `api/tests/test_flows.py` | Fixed RBAC (`require_role("admin")`), DSN (`pg_app_dsn`), and `await audit.log(...)` | ✓ VERIFIED | `ZV-FIX`: `flows.py:191,195,201-209`; `api/tests/test_flows.py` passed inside `71 passed` (orchestrator-run) |
| `gateway/internal/sink/parity_test.go` | `LiteSink` vs `KafkaSink` contract parity incl. idempotent sample dedup | ✓ VERIFIED | `parity_test.go:185-356` (`2` samples on duplicate delivery at `:300-307`) |
| `storage/postgres/migrations/00027_entity_relationships_provenance.sql` | Nullable provenance columns + `source_instance_id` index | ✓ VERIFIED | `00027_entity_relationships_provenance.sql:1-23` (no fabricated backfill) |
| `api/app/routers/topology.py` + `api/tests/test_topology.py` | Observed/inferred edges, `LEFT JOIN freshness_states`, `"unknown"` default, edge filters | ✓ VERIFIED | `topology.py:35-67,102-112,310-327,433-468,648,821-855`; `test_topology.py:841-990` |
| `storage/writer/writer.go` + `writer_test.go` | `boundedKeySet` idempotency dedup + `enrichEnvelopeAttributes` caps | ✓ VERIFIED | `writer.go:19-87,653-695`; `writer_test.go:94..268` |
| `scripts/verify-vertical-slice.ps1` | `-Profile`, `-IncludeConnectorSlice`, `PYTHONPATH` fix, `MockServiceNowServer` drill | ✓ VERIFIED | `PSParser::Tokenize`: `1745` tokens / `0` errors |
| `docs/implementation/phase-49/{lite-profile-validation,vertical-slice-report}.md` | Canonical-label parity and vertical-slice reports | ✓ VERIFIED | Present (10,730 B / 11,181 B); pre-`ZV-FIX` drift noted in `advisory:` |

### Key Link Verification

| From | To | Via | Status | Details |
|---|---|---|---|---|
| `proto/zenvora/ingest/v1/ingest.proto` | `proto/gen/go/zenvora/ingest/v1/ingest.pb.go` | `buf generate` (containerized) | ✓ WIRED | Fields `5..9` & `16..17` match getters at `ingest.pb.go:110..195` (`buf` CI re-check deferred) |
| `gateway/internal/ingest/envelope_adapter.go` | `proto/gen/go/zenvora/ingest/v1/ingest.pb.go` | 7 additive `env.Get*()` calls | ✓ WIRED | `envelope_adapter.go:102-116` |
| `gateway/internal/sink/sink.go` | `gateway/internal/sink/spool.go` | `LiteSink` enqueues on write error & replays via `Flush(ctx)` | ✓ WIRED | `sink.go:428-554` |
| `gateway/internal/ingest/flows_handler.go` | `gateway/cmd/gateway/main.go` (`mountFlowsHandler`) | Kafka `FlowProducer` on `lcfg.otlpHTTPAddr` only; Lite unmounted per Q1 / `D-54-02` | ✓ WIRED | `main.go:156`, `mountFlowsHandler` (`TestMountFlowsHandlerProfiles` `16/16` pass); `NewLiteFlowsHandler` retained unmounted |
| `gateway/internal/jsoningest/handler.go` | `storage/writer/writer.go` | `Idempotency-Key` header → `Envelope.IdempotencyKey` → `boundedKeySet` | ✓ WIRED | `handler.go:28-37,128-130,223`; `writer.go:19-87` |
| `api/app/config.py` | `api/app/services/health_probe.py` → `overview.py` | `deployment_profile` & `profile_capabilities()` → `sanitize_workspace_status` | ✓ WIRED | `config.py:27-80,192-194`, `health_probe.py:83,176-185`, `overview.py:428-431` |
| `api/app/routers/topology.py` | `storage/postgres/migrations/00027` + `freshness_states` | `LEFT JOIN freshness_states` under RLS, `"unknown"` default | ✓ WIRED | `topology.py:311-327,433-468` |
| `scripts/verify-vertical-slice.ps1` | `connectors/servicenow/mock_server.py` + `sync.py` | `MockServiceNowServer` initial/incremental sync & outage drill | ✓ WIRED | `verify-vertical-slice.ps1:300-407` |

### Requirements Coverage

| Requirement | Source Plan | Description | Status | Evidence |
|---|---|---|---|---|
| `P54-01` | `54-01` | Phase 48 handoff (`ADR-001..016`), `ad2a0f7` baseline, 17-schema matrix, `49-01..49-34` backlog | ✓ SATISFIED | `docs/implementation/phase-49/*.md` (4 docs) + `61 passed` contracts |
| `P54-02` | `54-02` | `ingest.pb.go` fields `5..9`, `16..17`, `envelope_adapter.go` getters, bounded DLQ & safe replay | ? NEEDS HUMAN | Automated checks pass (`dlq.go:434` `Execute bool`); `[HUMAN REVIEW]` deferred (Register #3c, #6) |
| `P54-03` | `54-03`, `54-06` | `LiteSink` bounded WAL/spool + outage replay (Q1 / `D-54-02` supersedes Lite `FlowsWriter` clause) | ✓ SATISFIED | `spool.go`, `sink.go:428-554`, `main.go:156` (Lite `/v1/flows` disabled), `TestMountFlowsHandlerProfiles` `16/16` pass |
| `P54-04` | `54-04`, `54-06` | Validated `lite`/`standard`/`distributed` profile reporting & `LiteSink` vs `KafkaSink` parity | ✓ SATISFIED | `config.py`, `overview.py`, `parity_test.go:300-307`, `test_workspace_status_u15.py` `25 passed` (Q1 closed) |
| `P54-05` | `54-05` | Entity identity, observed/inferred topology edges, `00027` provenance, freshness join, writer enrichment | ? NEEDS HUMAN | Automated checks pass (`00027`, `topology.py:318`, `writer.go:667`); `[HUMAN REVIEW]` deferred (Register #6) |
| `P54-06` | `54-05` | End-to-end vertical slice (Rust agent + Go agentless + ServiceNow sync + idempotency + outage reads) | ? NEEDS HUMAN | Script valid (`1745` tokens / `0` errors) & local Podman runs recorded in `54-UAT.md:52`; real-server/vendor validation deferred (Register #8, #9) |

### Regression Test Results (Plan `54-06` Authoritative Full Post-Fix Battery, `2026-12-22`)

| Suite | Command | Result | Status |
|---|---|---|---|
| Full API (`32` `.py` files) | `$env:PYTHONPATH=".;api"; api\.venv\Scripts\python.exe -m pytest api\tests -q --tb=short -o faulthandler_timeout=30` | `301 passed, 18 warnings` in `104.93s` (`API_EXIT=0`) | ✓ PASS |
| Python Lint | `api\.venv\Scripts\ruff.exe check api connectors ai` | `All checks passed!` (`RUFF_EXIT=0`, `0.27s`) | ✓ PASS |
| Gateway Vet | `Push-Location gateway; go vet ./...; Pop-Location` | Clean (`GW_VET=0`, `2.31s`) | ✓ PASS |
| Gateway `cmd/gateway` | `Push-Location gateway; go test -v -count=1 ./cmd/gateway/...; Pop-Location` | `PASS` — `14` top-level tests incl. `TestMountFlowsHandlerProfiles` (`16/16`, `GW_CMD=0`, `0.358s`) | ✓ PASS |
| Gateway All | `Push-Location gateway; go test -count=1 ./...; Pop-Location` | `10` test packages `ok` (`GW_ALL=0`, `17.42s`) | ✓ PASS |
| Storage Writer (`-short`) | `Push-Location storage; go test -short -count=1 ./writer/...; Pop-Location` | `ok github.com/abhimanyu840/Zenvora/storage/writer` (`STORAGE_WRITER=0`, `0.363s`) | ✓ PASS |
| Profile Capabilities | `$env:PYTHONPATH=".;api"; api\.venv\Scripts\python.exe -m pytest api\tests\test_workspace_status_u15.py -q` | `25 passed, 2 warnings` (`CAP_EXIT=0`, `7.95s`) | ✓ PASS |
| UI Lint | `npm --prefix ui run lint` | `tsc --noEmit` + `i18n content lint passed` (`UI_LINT_EXIT=0`, `44.01s`) | ✓ PASS |
| Contracts (prior `54-VERIFICATION` run) | `python -m pytest tests/contracts/test_phase48_conformance.py tests/contracts/test_vendor_contracts.py -q` | `61 passed in 1.01s` (`exit 0`) | ✓ PASS |
| Verifier PS check (prior `54-VERIFICATION` run) | `[System.Management.Automation.PSParser]::Tokenize((Get-Content "scripts\verify-vertical-slice.ps1" -Raw), [ref]$errs)` | `PSPARSER_TOKENS=1745 ERRORS=0` | ✓ PASS |

### Anti-Patterns Found

| File | Line | Pattern | Severity | Impact |
|---|---|---|---|---|
| 15 Phase 54 files | — | `TBD`/`FIXME`/`XXX` debt-marker scan | ℹ️ Info | `DEBT_MARKERS=0` |
| `api/app/config.py` vs `gateway/cmd/gateway/main.go` | `40` / `156` | ~~`flows_ingest: False` vs `NewLiteFlowsHandler`~~ | ✓ Closed | **Closed via Q1 / `D-54-02` (Plan `54-06`):** Lite `/v1/flows` removed; `mountFlowsHandler` tested (`16/16`) |
| `docs/implementation/phase-49/vertical-slice-report.md` | `33-34,40` | Pre-`ZV-FIX` notes superseded by `00027`, `jsoningest`, `writer.go` | ℹ️ Info | Historical snapshot drift; `lite-profile-validation.md:47` updated in Plan `54-07` |

### Human Verification Required

1. **`[HUMAN REVIEW]` Envelope `tenant_id` derivation & N-2 compat (`54-02`, Register #3c):** Review `gateway/internal/ingest/envelope_adapter.go:91-100,167-177` and run mixed N-1/N-2 agent versions against a live gateway (`ENVELOPE_STRICT_MODE=false` then `true`).
2. **`[HUMAN REVIEW]` Bounded DLQ redaction, perms & replay safety (`54-02`, Register #6):** Review `gateway/internal/ingest/dlq.go:54-57,433-569` (including `Execute bool`), verify POSIX `0o750`/`0o600` perms on Linux, and verify caller RBAC + audit trail wiring.
3. **`[HUMAN REVIEW]` Topology RLS & migration `00027` (`54-05`, Register #6):** Verify `entity_relationships LEFT JOIN freshness_states` under `zenvora_app` RLS across multi-tenant PostgreSQL 19 data, confirm missing freshness returns `"unknown"`, and review `api/app/routers/topology.py:866,942`.
4. **~~Decide `lite` `flows_ingest` capability flag~~ (CLOSED via Q1 / `D-54-02`, Plan `54-06`):** Unspooled Lite `POST /v1/flows` disabled at `gateway/cmd/gateway/main.go:156`, matching `api/app/config.py:40` (`flows_ingest: False`); `mountFlowsHandler` verified (`16/16`). `storage/cmd/writer/main.go:39-43` (`ZENVORA_FLOWS_ENABLED=false`) tracked as an out-of-scope follow-up.
5. **Platform-deferred Linux CI checks (Register #7):** Run `go test -race -count=1 ./...`, `buf lint`/`buf breaking`/`buf generate`, `helm lint`/`template`, Linux `musl`/ARM64 `.deb`/`.rpm`, and Windows MSI signing on CI runners.
6. **Real-server & external-vendor validation (Register #8, #9):** Run live ServiceNow/Dynatrace/ManageEngine sync, seeded outage stale-read checks (local dev DB currently has `0` seeded `entities`/`source_instances`), HA failover/DR, and load/soak tests.

### Discrepancies / Gaps Summary

No blocking automated gaps exist (`20/20` truths verified, `0` debt markers, all Plan `54-06` verification commands exit `0`). The prior `lite` `flows_ingest` runtime/config discrepancy is **closed** via Q1 / `D-54-02` (`gateway/cmd/gateway/main.go:156`, `mountFlowsHandler`). All `[HUMAN REVIEW]` markers and platform/real-server validations remain explicitly `DEFERRED_TO_REAL_SERVER_VALIDATION` per `AGENTS.md` and `docs/validation/real-server-validation-register.md`.

---

_Verified: 2026-12-21T20:50:37Z (refreshed 2026-12-22, Plan `54-07`)_
_Verifier: the agent (gsd-verifier)_

---
phase: 49-canonical-envelope-lite-migration
plan: 04
subsystem: ingest
tags: [protobuf, grpc, envelope, idempotency, rust, go, n-2-compat]
status: complete
requires:
  - phase: 49-canonical-envelope-lite-migration
    plan: 01
    provides: canonical envelope schema and ADR foundation
provides:
  - Additive canonical fields on `proto/zenvora/ingest/v1/ingest.proto` (`5..9`, `16..17`, tags `14..15` reserved by comment)
  - Gateway N-2 dual-accept adapter (`gateway/internal/ingest/envelope_adapter.go`) with fail-closed `TENANT_MISMATCH`, deterministic SHA-256 fallback key, `envelope_compat_fallback_total`, and `ENVELOPE_STRICT_MODE=false` rollback flag
  - Rust `agent-core` `build_envelope` / `build_log_envelope` populating additive canonical fields with zero `unwrap()` and within binary/RSS budget
affects:
  - proto-ci-buf-generate
  - gateway-ingest
  - agent-core
tech-stack:
  added: []
  patterns:
    - Additive proto3 field numbering preserving 1..4, 10..13, reserving 14..15
    - Fail-closed tenant_id derivation from verified mTLS SPIFFE SAN context
    - Deterministic SHA-256 idempotency fallback (`idemp-<32 hex>`)
    - protox compile-time codegen in Rust without external protoc
key-files:
  created:
    - gateway/internal/ingest/envelope_adapter.go
    - gateway/internal/ingest/envelope_adapter_test.go
  modified:
    - proto/zenvora/ingest/v1/ingest.proto
    - gateway/internal/ingest/server.go
    - agent/crates/agent-core/src/lib.rs
    - agent/crates/agent-transport/src/clickhouse.rs
    - agent/crates/agent-transport/src/kafka.rs
    - agent/crates/agent-transport/src/otlp.rs
    - agent/crates/agent-transport/src/postgres.rs
    - agent/crates/agent-transport/src/prom_remote_write.rs
    - agent/crates/agent-transport/src/sink.rs
decisions:
  - "Did not hand-edit `proto/gen/go/zenvora/ingest/v1/ingest.pb.go` because `buf`/`protoc` are unavailable locally; Go adapter compiles against the current generated bindings with `// TODO(buf-gen)` markers for the new getters."
  - "Kept `ENVELOPE_STRICT_MODE` defaulting to `false` for N-2 rollback safety; `TENANT_MISMATCH` (`codes.PermissionDenied`) is always enforced fail-closed regardless of strict mode."
  - "Left pre-existing untracked `proto/gen/go/zenvora/ingest/v1/events.pb.go` untouched per instructions."
metrics:
  tasks: 3
  commits: 0
  completed: 2026-12-15
---

# Phase 49 Plan 04: Canonical Envelope Additive Migration Summary

Additive canonical `Envelope` fields added to `ingest.proto`, N-2 dual-accept adapter implemented in `gateway/internal/ingest/` with fail-closed `TENANT_MISMATCH`, and Rust `agent-core` / `agent-transport` updated cleanly within footprint limits.

**Human Review Flag:** `[HUMAN REVIEW]` — `gateway/internal/ingest/envelope_adapter.go` and the hook in `gateway/internal/ingest/server.go` sit on the mTLS/tenant isolation boundary (`auth.AuthorizeEnvelope` -> `NormalizeAndValidateEnvelope`) and require human security review before merge.

## Tasks Completed

1. **Task 1: Additive `ingest.proto` fields (`proto/zenvora/ingest/v1/ingest.proto`)**
   - Preserved `tenant_id = 1`, `host_id = 2`, `schema_version = 3`, `sent_at = 4`, and `oneof payload` arms `metrics = 10`, `logs = 11`, `events = 12`, `heartbeat = 13`.
   - Added `source_id = 5`, `source_instance_id = 6`, `collection_method = 7`, `observed_at = 8`, `collected_at = 9`, `idempotency_key = 16`, `mapping_profile_version = 17`.
   - Documented tags `14` and `15` as reserved for future additive `FlowBatch` / `EntityBatch` arms per `ADR-014:26`.
   - `proto/gen/go/zenvora/ingest/v1/ingest.pb.go` was **not** hand-edited (`buf`/`protoc` unavailable locally). `proto/gen/go/zenvora/ingest/v1/contract_test.go` was left unchanged and compiles cleanly.

2. **Task 2: Gateway N-2 dual-accept adapter (`gateway/internal/ingest/`)**
   - Created `gateway/internal/ingest/envelope_adapter.go`:
     - `CanonicalMeta` struct
     - `EnvelopeCompatFallbackTotal` (`atomic.Uint64`) with `CompatFallbackCount()` / `ResetCompatFallbackCount()`
     - `StrictModeFromEnv()` reading `ENVELOPE_STRICT_MODE` (defaults to `false`)
     - `DeterministicIdempotencyKey(...)` computing `idemp-<32 hex>` via SHA-256
     - `NormalizeAndValidateEnvelope(...)` enforcing `authTenantID != ""` (`Unauthenticated`), `env.GetTenantId() != authTenantID` (`PermissionDenied`, `TENANT_MISMATCH` even when `strict == false`), N-2 defaults + counter increment when `strict == false`, and `InvalidArgument` for missing canonical fields when `strict == true`.
     - Marked `// TODO(buf-gen)` where the regenerated `*ingestv1.Envelope` getters plug in once `buf generate` runs in Linux CI.
   - Created `gateway/internal/ingest/envelope_adapter_test.go` covering legacy compat fallback, deterministic key stability/discrimination, counter increment, fail-closed `TENANT_MISMATCH` in both strict and non-strict modes, strict-mode missing field rejection, empty auth tenant rejection, and `ENVELOPE_STRICT_MODE` parsing.
   - Hooked `NormalizeAndValidateEnvelope(env, sanTenantID, sanHostID, req.GetBatchId(), StrictModeFromEnv())` into `gateway/internal/ingest/server.go` `processRequest` immediately after `auth.AuthorizeEnvelope(ctx, env)`.

3. **Task 3: Rust `agent-core` and `agent-transport` updates**
   - Updated `build_envelope` and `build_log_envelope` in `agent/crates/agent-core/src/lib.rs` to populate `source_id`, `source_instance_id`, `collection_method`, `observed_at`, `collected_at`, `idempotency_key` (`agent-{host_id}-{sent_ms}`), and `mapping_profile_version`.
   - Updated all 6 `Envelope` struct literals in `agent/crates/agent-transport/src/{clickhouse.rs, kafka.rs, otlp.rs, postgres.rs, prom_remote_write.rs, sink.rs}` with `..Default::default()`.
   - Zero new crates added; `#![forbid(unsafe_code)]` and zero `unwrap()` preserved.

## Verification Results

- **`buf` / `protoc`:** SKIPPED — neither `buf` nor `protoc` is installed on this Windows host.
- **Go (`proto/gen/go`):**
  - `go vet ./...` -> exit `0`
  - `go test -c -o NUL ./zenvora/ingest/v1/...` -> exit `0`
  - `go test -v ./zenvora/ingest/v1/...` -> exit `1` (pre-existing `init()` panic in untracked `proto/gen/go/zenvora/ingest/v1/events.pb.go:313`: `runtime error: slice bounds out of range [-4:]`)
- **Go (`gateway`):**
  - `go vet ./internal/ingest/...` -> exit `0`
  - `go test -c -o NUL ./internal/ingest/...` -> exit `0`
  - `go test -v ./internal/ingest/...` -> exit `1` (same pre-existing `init()` panic in `events.pb.go:313`)
- **Rust (`agent/`):**
  - `cargo test --manifest-path agent/Cargo.toml --workspace` -> exit `0` (`agent_buffer`: 5 passed, `agent_core`: 7 passed, `agent_logs`: 2 passed, `agent_metrics`: 5 passed, `agent_transport`: 4 passed; 0 failed)
  - `powershell -ExecutionPolicy Bypass -File scripts\check-agent-footprint.ps1` -> exit `0`
    - Release binary: `2873344 bytes (2.74 MB) / limit 7340032 bytes (7.00 MB)`
    - Idle WorkingSet64: `8687616 bytes (8.29 MB) / limit 10485760 bytes (10.00 MB)`
    - Idle PrivateMemorySize64: `1417216 bytes (1.35 MB)`

## CI Caveats & Follow-ups (for `49-VERIFICATION.md`)

1. **Linux CI `proto` job:** Runs `buf generate` + `git diff --exit-code proto/gen/go/`, so CI will fail until `ingest.pb.go` (and `events.pb.go`) are regenerated via `buf generate` and committed.
2. **Do NOT enable `ENVELOPE_STRICT_MODE=true`** until `buf generate` is committed and the `// TODO(buf-gen)` getters in `gateway/internal/ingest/envelope_adapter.go` are wired up.
3. **Commits:** No `git commit` was run (explicitly forbidden by dispatch instructions).

## Deviations from Plan

- None in implementation scope. Runtime Go tests could not execute due to the pre-existing `events.pb.go:313` `init()` panic flagged by Wave 1 (`49-01`); verified Go compilation and static checks via `go vet` and `go test -c`.

## Self-Check: PASSED (with documented pre-existing Go panic and skipped buf/protoc)

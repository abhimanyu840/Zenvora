---
status: testing
phase: 54-handoff-envelope-lite-spool-vertical-slice
source:
  - 54-01-SUMMARY.md
  - 54-02-SUMMARY.md
  - 54-03-SUMMARY.md
  - 54-04-SUMMARY.md
  - 54-05-SUMMARY.md
started: "2026-12-20T21:10:00Z"
updated: "2026-12-21T04:45:30Z"
---

## Current Test
<!-- OVERWRITE each test - shows where we are -->

number: 3
name: Bounded DLQ Redaction & `ReplayQuarantine` Dry-Run Safety [HUMAN REVIEW] (54-02)
expected: |
  `gateway/internal/ingest/dlq.go` scrubs `authorization`/`token`/`password`/`secret` before persisting, enforces `0o750`/`0o600` permissions with FIFO byte/record caps, isolates replay by `opts.TenantID`, and emits `ReplayAuditEvent`. Confirm review of the Go zero-value `ReplayOptions.DryRun` nuance (`DefaultReplayOptions()` sets `DryRun: true`, whereas a zero-value `ReplayOptions{}` has `DryRun: false`) — accept as-is or switch to opt-in `Execute bool`.
awaiting: user response

## Tests

### 1. Phase 48 Handoff, Baseline Divergence & Backlog Docs (54-01)
expected: `docs/implementation/phase-49/{phase-48-handoff,repository-baseline,contract-to-code-matrix,implementation-backlog}.md` exist, reconcile all 16 ADRs (flagging the `49-18` HA fencing extension required on `ADR-004`), document both historical baseline `ad2a0f7` and actual `HEAD` `b2fa4e1`, cover all 17 `contracts/v1/` schemas and `49-01..49-34` with strict canonical labels, and `python -m pytest tests\contracts\test_phase48_conformance.py -q` passes `55/55`.
result: pass

### 2. Proto `ingest.pb.go`, `envelope_adapter.go` & `flows.pb.go` [HUMAN REVIEW] (54-02)
expected: `proto/gen/go/zenvora/ingest/v1/ingest.pb.go` exposes all 7 additive getters (`5..9`, `16..17`), `gateway/internal/ingest/envelope_adapter.go` has zero `TODO(buf-gen)` stubs, derives `TenantID` solely from `authTenantID`, rejects `TENANT_MISMATCH` (`codes.PermissionDenied`) even when `strict=false`, and defaults `StrictModeFromEnv()` to `false`. Confirm review of `envelope_adapter.go` and whether to track or ignore the newly generated untracked `proto/gen/go/zenvora/ingest/v1/flows.pb.go`.
result: pass

### 3. Bounded DLQ Redaction & `ReplayQuarantine` Dry-Run Safety [HUMAN REVIEW] (54-02)
expected: `gateway/internal/ingest/dlq.go` scrubs `authorization`/`token`/`password`/`secret` before persisting, enforces `0o750`/`0o600` permissions with FIFO byte/record caps, isolates replay by `opts.TenantID`, and emits `ReplayAuditEvent`. Confirm review of the Go zero-value `ReplayOptions.DryRun` nuance (`DefaultReplayOptions()` sets `DryRun: true`, whereas a zero-value `ReplayOptions{}` has `DryRun: false`) — accept as-is or switch to opt-in `Execute bool`.
result: [pending]

### 4. Durable `LiteSink` WAL/Spool & Outage Replay (54-03)
expected: `gateway/internal/sink/spool.go` persists failed envelopes to bounded `.tmp-*`/`.rec` FIFO segments (`64 MiB` / `4 MiB` defaults, `0o750` / `0o600`), `LiteSink` replays with jittered exponential backoff (`100ms..30s`) on ClickHouse recovery without losing data, and `Close()` stops the replay loop cleanly. Verified by `go test -count=1 ./internal/sink/...` passing.
result: [pending]

### 5. Dual-Mode `FlowsHandler` & `/v1/flows` Route (54-03)
expected: `gateway/internal/ingest/flows_handler.go` supports both direct `writer.FlowsWriter` (`lite`/`none`) and Kafka `FlowProducer` (`kafka`), fixes `authorizeFlowBatchMTLS` peer-cert `sanHostID` resolution, and mounts `POST /v1/flows` in `gateway/cmd/gateway/main.go` with `DualAuthenticator` and `16 MiB` body cap. Verified by `go test -count=1 ./internal/ingest/... ./cmd/gateway/...` and `go vet ./...` passing.
result: [pending]

### 6. Deployment Profile Capabilities & `LiteSink` vs `KafkaSink` Parity (54-04)
expected: `ZENVORA_DEPLOYMENT_PROFILE` validates strictly against `lite|standard|distributed` (`ValueError` on invalid), `GET /api/v1/workspace-status` returns sanitized `profile`, `capabilities`, and `topology_limits` (zero DSNs/secrets), `TestLiteVsKafkaSinkParity` passes 4/4 (including `LiteSink.Publish` unsupported-payload parity fix), and `docs/implementation/phase-49/lite-profile-validation.md` honestly marks duplicate `idempotency_key` sample dropping as `PARTIAL`.
result: [pending]

### 7. Observed-vs-Inferred Topology & Writer Provenance Enrichment (54-05)
expected: `GET /api/v1/topology` exposes `is_inferred`, `evidence_type`, and `freshness_state` with post-RLS filters (`source`, `min_confidence`, `freshness`, `relationship_type`) classifying by `source_system` so ManageEngine `confidence=0.95` remains `observed`; `storage/writer/writer.go` enriches `LogRow`/`EventRow` attributes (capped at 16 keys / 128 UTF-8 bytes) without modifying `SeriesRow.Labels`. Verified by `api` pytest (`54 passed`), `ruff`, `storage/writer`, and `gateway/internal/sink` passing.
result: [pending]

### 8. Vertical Slice Script & Live-Stack E2E Status (54-05)
expected: `scripts/verify-vertical-slice.ps1` parses cleanly with `-Profile` (`standard|lite`) and `-IncludeConnectorSlice` covering agentless ingest, `MockServiceNowServer` initial/incremental watermark sync, duplicate `Idempotency-Key` replay, and outage `stale`/`unavailable` local reads. Standalone `MockServiceNowServer` drill passed and `docs/implementation/phase-49/vertical-slice-report.md` records honest `UNVERIFIED` status for the live container stack (`podman compose` not running; ClickHouse `:9000` and Postgres `:5432` stopped).
result: [pending]

## Summary

total: 8
passed: 2
issues: 0
pending: 6
skipped: 0
blocked: 0

## Gaps

[none yet]

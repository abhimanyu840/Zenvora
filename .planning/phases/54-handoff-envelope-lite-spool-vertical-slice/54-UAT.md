---
status: verified_with_deferred_reviews
phase: 54-handoff-envelope-lite-spool-vertical-slice
source:
  - 54-01-SUMMARY.md
  - 54-02-SUMMARY.md
  - 54-03-SUMMARY.md
  - 54-04-SUMMARY.md
  - 54-05-SUMMARY.md
  - 54-06-SUMMARY.md
started: "2026-12-20T21:10:00Z"
updated: "2026-12-22T00:34:00Z"
---

## Current Test

number: none
name: Stabilization pass ZV-FIX-01..07 complete; human reviews deferred to real-server validation
expected: See `54-VERIFICATION.md` and `docs/validation/real-server-validation-register.md`.
awaiting: real-server validation (human/security reviews NOT marked approved)

## Tests

### 1. Phase 48 Handoff, Baseline Divergence & Backlog Docs (54-01)
expected: `docs/implementation/phase-49/{phase-48-handoff,repository-baseline,contract-to-code-matrix,implementation-backlog}.md` exist and `tests/contracts/test_phase48_conformance.py` passes `55/55`.
result: pass

### 2. Proto `ingest.pb.go`, `envelope_adapter.go` & `flows.pb.go` [HUMAN REVIEW] (54-02)
expected: `proto/gen/go/zenvora/ingest/v1/ingest.pb.go` exposes additive getters `5..9`, `16..17`, `envelope_adapter.go` enforces `TENANT_MISMATCH`. Note updated: `proto/gen/go/zenvora/ingest/v1/flows.pb.go` is already tracked in git since `a083a00`. `buf lint`/`buf generate` deferred to Linux CI (not installed locally on Windows). Human review remains `DEFERRED_TO_REAL_SERVER_VALIDATION`.
result: pass (automated checks); human review DEFERRED_TO_REAL_SERVER_VALIDATION

### 3. Bounded DLQ Redaction & `ReplayQuarantine` Dry-Run Safety [HUMAN REVIEW] (54-02)
expected: Fixed unsafe Go zero-value `ReplayOptions.DryRun` by replacing it with opt-in `Execute bool` in `gateway/internal/ingest/dlq.go` (preserving `DryRun` on `ReplayAuditEvent` and `ReplayReport` for wire compatibility). Tests in `dlq_test.go` verify zero-value safe dry-run, explicit `Execute: true`, `nil` `replayFn` rejection, malformed-record skip, replay failure retention, and secret redaction (`go test -count=1 ./internal/ingest/...` exit `0`). Human review remains `DEFERRED_TO_REAL_SERVER_VALIDATION`.
result: pass (automated checks); human review DEFERRED_TO_REAL_SERVER_VALIDATION

### 4. Durable `LiteSink` WAL/Spool & Outage Replay (54-03)
expected: `gateway/internal/sink/spool.go` persists failed envelopes to bounded `.tmp-*`/`.rec` FIFO segments, evicts corrupt segments, recovers across restart, and replays in FIFO order (`go test -count=1 ./internal/sink/...` exit `0`).
result: pass

### 5. Kafka `FlowsHandler` & Q1 `lite` `/v1/flows` Gating (54-03, 54-06)
expected: `gateway/internal/ingest/flows_handler.go` retains Kafka `FlowProducer` (with `NewLiteFlowsHandler` retained unmounted as a comment-updated helper per Q1 / `D-54-02`). Plan `54-06` removed the unspooled Lite `POST /v1/flows` mount at `gateway/cmd/gateway/main.go:156` and replaced the `specs[0]` fallback with `mountFlowsHandler` gated on `lcfg.enableOTLP()` and `specs[i].addr == lcfg.otlpHTTPAddr` (`TestMountFlowsHandlerProfiles` `16/16` subtests pass; `gateway` `go test -count=1 ./...` `10` pkgs `ok`; `api/tests/` `301 passed, 18 warnings`, exit `0`).
result: pass

### 6. Deployment Profile Capabilities & `LiteSink` vs `KafkaSink` Parity (54-04, 54-06)
expected: `TestLiteVsKafkaSinkParity` passes 4/4 — updated to assert idempotent sample deduplication (`2` samples persisted on duplicate `idempotency_key` delivery, not `4`). Prior `flows_ingest` discrepancy is **closed** via Q1 / `D-54-02` (Plan `54-06`): `api/app/config.py:40` advertises `flows_ingest: False` in `lite`, and `gateway/cmd/gateway/main.go:156` no longer mounts unspooled `NewLiteFlowsHandler` (`test_workspace_status_u15.py` `25 passed, 2 warnings`, exit `0`).
result: pass

### 7. Observed-vs-Inferred Topology & Writer Provenance Enrichment (54-05)
expected: Added forward-only migration `storage/postgres/migrations/00027_entity_relationships_provenance.sql` (`is_inferred`, `evidence_type`, `source_instance_id`, `observed_at`, `updated_at` — nullable, no fabricated backfill). Updated `api/app/routers/topology.py` to `LEFT JOIN freshness_states` under RLS and default missing freshness evidence to `"unknown"` (never `"fresh"`). Verified against live PostgreSQL (`v27`, `FORCE ROW LEVEL SECURITY`) and `api/tests/test_topology.py` (`api/tests/` `296 passed`).
result: pass (automated checks); human review DEFERRED_TO_REAL_SERVER_VALIDATION

### 8. Vertical Slice Script & Live-Stack E2E Status (54-05)
expected: Fixed two Windows PowerShell 5.1 defects in `scripts/verify-vertical-slice.ps1` (`PYTHONPATH` unset for `uvicorn`; `python -c` quote stripping for inline connector script). Both `standard` (`STANDARD_EXIT=0`, `737` ClickHouse samples, `49` query points, SSE `event: sample`, `MockServiceNowServer` drill) and `lite` (`LITE_EXIT=0`, `255` ClickHouse samples, `18` query points, `kafka_streaming=False`, `local_wal_spool=True`, SSE `event: sample`, `MockServiceNowServer` drill) passed end-to-end against live Podman Compose containers, including Rust footprint gate (`2.82 MB` binary, `7.96–7.98 MB` idle WorkingSet64) and `ui npm run build`.
result: pass (live local Podman Compose stack; real-server/HA/scale deferred)

### 9. [HUMAN REVIEW] Review Envelope tenant_id derivation & TENANT_MISMATCH enforcement (ADR-008, T-54-03, Register #3c)
expected: NormalizeAndValidateEnvelope derives TenantID exclusively from authTenantID, rejects empty authTenantID with codes.Unauthenticated, and rejects payload tenant_id mismatches with codes.PermissionDenied (TENANT_MISMATCH) regardless of strict mode; mixed N-1/N-2 agent transition tested against live gateway.
result: [pending]

### 10. [HUMAN REVIEW] Review bounded DLQ secret redaction, POSIX permissions & ReplayOptions.Execute safety (T-54-04, T-54-05, T-54-06, Register #6)
expected: Confirm sensitiveKeyTerms/regexes in gateway/internal/ingest/dlq.go:54-57 cover required credential shapes, confirm 0o750/0o600 permissions on Linux via stat, confirm opt-in Execute: true replay audit trail, and verify RBAC enforcement on any future HTTP/CLI caller.
result: [pending]

### 11. [HUMAN REVIEW] Review topology.py RLS isolation & migration 00027 provenance/freshness joins (T-54-12, Register #6)
expected: Verify entity_relationships LEFT JOIN freshness_states under non-superuser zenvora_app RLS across multi-tenant data on PostgreSQL 19, confirm missing freshness returns 'unknown' (never 'fresh'), and review # [HUMAN REVIEW] markers at api/app/routers/topology.py:866,942.
result: [pending]

### 12. Resolve lite flows_ingest capability-flag mismatch (api/app/config.py:40 vs gateway/cmd/gateway/main.go:156)
expected: Closed via Q1 / `D-54-02` (Plan `54-06`, `2026-12-22`): unspooled Lite `POST /v1/flows` removed at `gateway/cmd/gateway/main.go:156`, `mountFlowsHandler` enforces `lcfg.enableOTLP()` and `specs[i].addr == lcfg.otlpHTTPAddr` (`TestMountFlowsHandlerProfiles` `16/16` pass), matching `api/app/config.py:40` (`flows_ingest: False`). `ingest.NewLiteFlowsHandler` retained unmounted.
result: pass (closed via Q1 / D-54-02 in Plan 54-06)

### 13. Execute platform-deferred Linux CI & protobuf checks (Register #7)
expected: Run go test -race -count=1 ./..., buf lint, buf breaking, buf generate (confirm clean diff in proto/gen/go/), helm lint/template (standard/lite/openshift), Linux musl/ARM64 .deb/.rpm packaging, and Windows WiX MSI signing on CI runners.
result: [pending]

### 14. Execute real-server & external-vendor vertical slice validation (Register #8, #9)
expected: Validate ServiceNow/Dynatrace/ManageEngine real sandbox sync, outage stale-read UI behavior, multi-node HA failover/DR, and sustained load/soak benchmarks against deployed infrastructure (local dev DB currently has 0 seeded entities/source_instances).
result: [pending]

## Summary

total: 14
passed: 9 (automated/local checks incl. Q1 closure in Plan 54-06)
human_reviews: DEFERRED_TO_REAL_SERVER_VALIDATION (0 marked approved)
issues: 0
pending: 5
skipped: 0
blocked: 0

## Gaps

- *(Closed in Plan `54-06` via Q1 / `D-54-02`: `lite` `flows_ingest: False` now matches unmounted Lite `POST /v1/flows` at `gateway/cmd/gateway/main.go:156`.)*
- Live `standard`/`lite` dev DB has 0 seeded `entities`/`source_instances`, so step 10c reports `topology nodes=0, freshness items=0` (outage read behavior covered in unit/contract tests).
- `buf lint` / `buf generate`, `go test -race`, `helm lint` / `helm template`, Linux packaging, and Windows MSI are deferred to Linux/CI (`docs/validation/real-server-validation-register.md`).
- Out-of-scope follow-up: `storage/cmd/writer/main.go:39-43` defaults `ZENVORA_FLOWS_ENABLED` to `"false"`.

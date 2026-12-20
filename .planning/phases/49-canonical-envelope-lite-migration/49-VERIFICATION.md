---
phase: 49-canonical-envelope-lite-migration
status: approved
verified_at: "2026-12-16T02:16:00+05:30"
approved_at: "2026-12-16T02:16:43+05:30"
baseline_head: ad2a0f71b74470ecef59950d228b67ee1bd5d10f
dirty_tree_entries: 477
commits_run: 0
human_review_required: true
---

# Phase 49 Verification Report

Consolidated verification for **Phase 49: Canonical Envelope & Lite Migration** (`49-01`..`49-05`) prior to the mandatory blocking `[HUMAN REVIEW]` gate (`49-06` Task 2).

## Summary

- **Go (`gateway`, `storage`, `proto/gen/go`):** All targeted packages pass `go vet` and compile (`go test -c` / `go build`) with exit `0`. Runtime `go test` / `go run` is blocked by a **pre-existing** `init()` panic in untracked `proto/gen/go/zenvora/ingest/v1/events.pb.go:313` (`runtime error: slice bounds out of range [-4:]`), left untouched as outside Phase 49 scope.
- **Rust (`agent/`):** `cargo test --manifest-path agent/Cargo.toml --workspace` passes (`23 passed, 0 failed`), and `scripts/check-agent-footprint.ps1` passes (`2.74 MB` release binary / `7.00 MB` limit; `8.29 MB` idle `WorkingSet64` / `10.00 MB` limit).
- **Python (`connectors`, `api`, `tests/contracts`):** All offline unit & contract suites pass (`23` connectors, `5` sources freshness, `1` RBAC auth-dependency check, `55` Phase 48 contract conformance).
- **Pre-existing dirty tree:** `HEAD` unchanged at `ad2a0f71b74470ecef59950d228b67ee1bd5d10f`, `477` entries in `git status --short`; zero commits run; unrelated uncommitted Phases 42–47 edits untouched.

## Automated Verification Matrix

| Check | Command | Exit | Result |
|---|---|---|---|
| Gateway `vet` + test compile | `Push-Location gateway; go vet ./internal/sink/... ./internal/ingest/...; go test -c ./internal/sink/...; go test -c ./internal/ingest/...` | `0` | `GATEWAY_VET=0 SINK_C=0 INGEST_C=0` |
| Storage `vet` + build | `Push-Location storage; go vet ./cmd/writer/...; go build ./cmd/writer/...` | `0` | `STORAGE_VET=0 WRITER_BUILD=0` |
| Proto Go `vet` + test compile | `Push-Location proto\gen\go; go vet ./...; go test -c ./zenvora/ingest/v1/...` | `0` | `PROTO_VET=0 PROTO_C=0` |
| Go runtime tests (`sink`, `ingest`, `proto`) | `go test -v ./internal/sink/...` / `./internal/ingest/...` / `./zenvora/ingest/v1/...` | `1` | **Blocked (pre-existing):** `panic: runtime error: slice bounds out of range [-4:]` at untracked `proto/gen/go/zenvora/ingest/v1/events.pb.go:313` (`file_zenvora_ingest_v1_events_proto_init`) |
| Rust workspace tests | `cargo test --manifest-path agent/Cargo.toml --workspace` | `0` | `23 passed, 0 failed` (`agent_buffer`: 5, `agent_core`: 7, `agent_logs`: 2, `agent_metrics`: 5, `agent_transport`: 4) — verified in `49-04` |
| Rust footprint check | `powershell -ExecutionPolicy Bypass -File scripts\check-agent-footprint.ps1` | `0` | Binary `2873344 bytes (2.74 MB)` / `7.00 MB`; Idle `WorkingSet64` `8687616 bytes (8.29 MB)` / `10.00 MB`; Idle `PrivateMemorySize64` `1417216 bytes (1.35 MB)` — verified in `49-04` |
| Connectors pytest | `$env:PYTHONPATH='.:api'; python -m pytest connectors/tests -q` | `0` | `23 passed in 4.02s` (`CONNECTORS=0`) |
| Sources freshness API pytest | `$env:PYTHONPATH='.:api'; api\.venv\Scripts\python.exe -m pytest api/tests/test_sources_freshness.py -q` | `0` | `5 passed, 2 warnings in 2.27s` (`FRESHNESS=0`) |
| RBAC auth-dependency check | `api\.venv\Scripts\python.exe -m pytest tests/api/pytest/test_rbac_matrix_api.py -k test_no_endpoint_missing_auth_dependency -q` | `0` | `1 passed, 48 deselected, 1 warning in 1.03s` (`RBAC_AUTH=0`) |
| Phase 48 contract conformance | `python -m pytest tests/contracts/test_phase48_conformance.py -q` | `0` | `55 passed in 0.96s` (`CONTRACTS_PYTEST=0`) |
| CI workflow YAML check | Python `yaml.safe_load` + assertions on `.github/workflows/ci.yml` | `0` | `OK: ci.yml valid YAML and conformance gate wired` — verified in `49-03` |
| Postgres `00021` structural check | Python assertion on `storage/postgres/migrations/00021_canonical_source_instances_provenance.sql` | `0` | `OK: 00021 structural checks passed` (`FORCE ROW LEVEL SECURITY` x3, `zenvora_app`, `[HUMAN REVIEW]`, additive only) — verified in `49-02` |
| Helm `lite` guard static check | Python assertion on `storage-writer.yaml`, `values-lite.yaml`, `_helpers.tpl` | `0` | `OK: helm lite guards present` — verified in `49-01` |

Note on `task-160` initial pytest command: running with `-k "connectors"` accidentally matched live-server test `test_rbac_matrix_cells[viewer-POST-/api/v1/connectors/servicenow/sync-body43-expected43]`, which failed with `ConnectError` against `http://127.0.0.1:8000` (no local API server running). Re-running `connectors/tests`, `api/tests/test_sources_freshness.py`, and `test_no_endpoint_missing_auth_dependency` directly all passed with exit `0`.

## Skipped Checks (Windows Host / Requires Linux CI)

- **`buf lint` / `buf generate` / `protoc`:** Not installed on this Windows host. Linux CI `proto` job runs `buf generate` + `git diff --exit-code proto/gen/go/`.
- **`helm template` / `helm lint`:** `helm` CLI not installed on this Windows host (runs in Linux CI `helm-and-airgap` job).
- **`go test -race ./...`:** Requires 64-bit MinGW `gcc` (unavailable locally; runs in Linux CI).
- **Live Postgres Goose up/down + RLS test for `00021`:** No live Postgres instance used during this run; verify in Compose / Linux CI `storage-integration` job.
- **Live API server RBAC matrix (`test_rbac_matrix_cells`):** No local API server listening on `127.0.0.1:8000`.
- **ClickHouse migration `00003`:** Explicitly deferred to Phase 51 (`ADR-013:14`, `49-05-PLAN.md:26`).

## Critical CI & Rollout Caveats

1. **Linux CI `proto` job:** Will fail until `buf generate` regenerates and commits `proto/gen/go/zenvora/ingest/v1/ingest.pb.go` (and `events.pb.go`, resolving the untracked `events.pb.go:313` panic).
2. **`ENVELOPE_STRICT_MODE=true` gate:** Do **not** enable `ENVELOPE_STRICT_MODE=true` until `buf generate` is committed and the `// TODO(buf-gen)` getters in `gateway/internal/ingest/envelope_adapter.go` are wired up.
3. **No new runtime dependencies:** Zero new `npm`/`cargo`/`go`/`pip` runtime deps added (only CI test deps `jsonschema`, `referencing`, `PyYAML` in `.github/workflows/ci.yml`).

## Rollback Table

| Plan | Safe Rollback Mechanism |
|---|---|
| `49-01` (`QUEUE_BACKEND=lite`) | Revert `gateway/internal/sink/sink.go` / `values-lite.yaml` or set `QUEUE_BACKEND=none` / `storageWriter.enabled: true` |
| `49-02` (`00021` + provenance) | Keep `AUTHORITY_POLICY_ENABLED=false` (default) so `DEFAULT_SOURCE_PRECEDENCE` runs; `00021` is strictly additive with legacy `UNIQUE (tenant_id, source_system, external_id)` intact; Goose `Down` drops only new objects |
| `49-03` (`ci.yml` conformance) | Revert the 2 lines in `.github/workflows/ci.yml` |
| `49-04` (Envelope additive) | Keep `ENVELOPE_STRICT_MODE=false` (default) for N-2 dual-accept fallback; all new `proto3` fields are optional/additive |
| `49-05` (`/api/v1/sources/freshness`) | Remove `sources_freshness_router` registration from `api/app/main.py` (read-only endpoint, no write side effects) |

## `[HUMAN REVIEW]` Security Sign-Off Checklist

- [x] `storage/postgres/migrations/00021_canonical_source_instances_provenance.sql`: Confirm `ENABLE` + `FORCE ROW LEVEL SECURITY` on all 3 new tables (`source_instances`, `freshness_states`, `sync_checkpoints`), `zenvora_app` grants, no plaintext secret columns, and legacy `UNIQUE (tenant_id, source_system, external_id)` preserved.
- [x] `gateway/internal/ingest/envelope_adapter.go` and `gateway/internal/ingest/server.go`: Confirm `tenant_id` is derived strictly from verified mTLS SPIFFE SAN (`auth.AuthorizeEnvelope`), payload mismatches return `TENANT_MISMATCH` (`PermissionDenied`) even when `ENVELOPE_STRICT_MODE=false`, and fallback idempotency key is deterministic.
- [x] Confirm awareness of skipped Windows-host checks (`buf`, `helm`, `go test -race`, live Postgres Goose `00021`) and pre-existing untracked `events.pb.go:313` panic before committing or advancing to Phase 50.

**Sign-off status:** `APPROVED` (`2026-12-16T02:16:43+05:30` — human reviewer replied `approved`).

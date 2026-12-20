---
phase: 49-canonical-envelope-lite-migration
plan: 01
subsystem: ingestion-sink-and-helm-lite
tags: [go, helm, kafka, lite-profile, queue-backend]
requires: []
provides:
  - "QUEUE_BACKEND=\"lite\" alias normalized to LiteSink in gateway/internal/sink.NewSink"
  - "Expanded unit tests covering empty, kafka, none, lite (trimmed/case-insensitive), and unknown backends"
  - "Defensive early exit 0 in storage/cmd/writer/main.go when QUEUE_BACKEND is lite or none"
  - "Helm lite profile disables storage-writer Deployment when queueBackend != kafka"
affects:
  - gateway/internal/sink/sink.go
  - gateway/internal/sink/sink_test.go
  - storage/cmd/writer/main.go
  - deploy/helm/zenvora/values-lite.yaml
  - deploy/helm/zenvora/templates/_helpers.tpl
  - deploy/helm/zenvora/templates/storage-writer.yaml
tech-stack:
  added: []
  patterns:
    - "Fail-closed backend selection with normalized case/whitespace matching"
    - "Defensive runtime exit 0 for disabled queue consumers in lite mode"
key-files:
  created: []
  modified:
    - gateway/internal/sink/sink.go
    - gateway/internal/sink/sink_test.go
    - storage/cmd/writer/main.go
    - deploy/helm/zenvora/values-lite.yaml
    - deploy/helm/zenvora/templates/_helpers.tpl
    - deploy/helm/zenvora/templates/storage-writer.yaml
decisions:
  - "Kept git commits skipped per caller instruction (do not commit/reset/touch unrelated dirty files)."
  - "Did not modify untracked proto/gen/go/zenvora/ingest/v1/events.pb.go; reported its init() panic as a pre-existing runtime blocker."
metrics:
  tasks: 3
  completed: 2026-12-15
status: complete-with-blockers
actuals:
  tasks: 3
  commits: 0
---

# Phase 49 Plan 01: QUEUE_BACKEND=lite Blocker Fix Summary

Normalized `QUEUE_BACKEND="lite"` as an alias for direct ClickHouse writes (`LiteSink`) in the Go gateway sink, guarded the Kafka-only `storage-writer` binary with a clean exit 0 for `lite`/`none`, and gated the `storage-writer` Helm Deployment so it only renders for `kafka`.

## Changes Made

### Task 1: Normalize `QUEUE_BACKEND="lite"` in gateway sink + unit tests
- [sink.go](file:///c:/Users/abhim/code_playground/Zenvora/gateway/internal/sink/sink.go):
  - Updated `NewSink` doc comment to document `"none"` and `"lite"` as aliases for direct ClickHouse writes (`LiteSink`).
  - Changed `case "none":` to `case "none", "lite":`.
  - Updated default error message to `unsupported QUEUE_BACKEND %q (expected kafka, none, or lite)`.
- [sink_test.go](file:///c:/Users/abhim/code_playground/Zenvora/gateway/internal/sink/sink_test.go):
  - Added `strings` import.
  - Added `empty backend defaults to KafkaSink` and `lite backend selects LiteSink` (testing `" Lite "`) subtests.
  - Updated `unknown backend returns error` to assert the error mentions `kafka`, `none`, and `lite`.

### Task 2: Guard `storage-writer` binary on `QUEUE_BACKEND=lite` or `none`
- [main.go](file:///c:/Users/abhim/code_playground/Zenvora/storage/cmd/writer/main.go):
  - At start of `main()`, reads `queueBackend := strings.ToLower(strings.TrimSpace(envOrDefault("QUEUE_BACKEND", "kafka")))`.
  - Logs `"storage writer disabled for QUEUE_BACKEND=%s (gateway LiteSink writes directly to ClickHouse)"` and returns cleanly (exit 0) before opening ClickHouse or creating a Kafka consumer when `queueBackend == "lite" || queueBackend == "none"`.

### Task 3: Gate `storage-writer` Deployment in Helm `lite` profile and align helper docs
- [storage-writer.yaml](file:///c:/Users/abhim/code_playground/Zenvora/deploy/helm/zenvora/templates/storage-writer.yaml):
  - Moved `$queueBackend` definition above line 1 using `include "zenvora.queueBackend" .`, preserving `storageWriter.queueBackend` override when `global.profile != "lite"`.
  - Changed top-level guard to `{{- if and .Values.storageWriter.enabled (eq $queueBackend "kafka") }}`.
- [values-lite.yaml](file:///c:/Users/abhim/code_playground/Zenvora/deploy/helm/zenvora/values-lite.yaml):
  - Set `storageWriter.enabled: false` with inline comment referencing `ADR-013`.
- [_helpers.tpl](file:///c:/Users/abhim/code_playground/Zenvora/deploy/helm/zenvora/templates/_helpers.tpl):
  - Clarified `zenvora.queueBackend` comment that `"lite"` is accepted by `gateway/internal/sink.NewSink` as an alias for `LiteSink`.

## Verification Results

### Passed
- `Push-Location gateway; go test -c ./internal/sink/... -o $env:TEMP\sink.test.exe; ...; go vet ./internal/sink/...` → `TEST_BUILD=0 VET=0`.
- `Push-Location storage; go build -o $env:TEMP\storage-writer.exe ./cmd/writer/...; ...; go vet ./cmd/writer/...` → `WRITER_BUILD=0 VET=0`.
- Python stdin guard check on `storage-writer.yaml`, `values-lite.yaml`, and `_helpers.tpl` → `OK: helm lite guards present`.

### Blocked (Pre-existing)
- **Runtime panic in untracked `proto/gen/go/zenvora/ingest/v1/events.pb.go`:**
  - `Push-Location gateway; go test -v ./internal/sink/...` exited `1` during package init:
    `panic: runtime error: slice bounds out of range [-4:]` at `proto/gen/go/zenvora/ingest/v1/events.pb.go:313` (`file_zenvora_ingest_v1_events_proto_init` -> `google.golang.org/protobuf/internal/filedesc.(*File).unmarshalSeed`).
  - `Push-Location storage; $env:QUEUE_BACKEND="lite"; go run ./cmd/writer/main.go` exited `1` with the identical panic at `events.pb.go:313` before `main()` could execute.
  - Note: Running `go test` / `go build` from the repo root fails because `gateway/` and `storage/` are separate Go modules (`directory prefix ... does not contain main module`).

### Skipped
- **`helm template` / `helm lint`:** `helm` CLI is not installed on this Windows host (`SKIPPED: helm CLI not installed locally (verified in Linux CI helm-and-airgap job)`).
- **`git commit`:** Skipped per explicit caller constraint (no git commits / resets / touching unrelated dirty files).

## Deviations from Plan
- **Verification execution directory:** `gateway/` and `storage/` are separate Go modules, so Go commands were executed inside `gateway/` and `storage/` via `Push-Location`/`Pop-Location`.
- **Unresolved pre-existing proto blocker:** `proto/gen/go/zenvora/ingest/v1/events.pb.go` is untracked and panics during `init()`, preventing runtime execution of `sink_test.go` and `storage/cmd/writer/main.go` until regenerated. Left untouched because it is outside Plan 49-01 scope.

## Self-Check: PASSED (with pre-existing runtime blocker noted)
- All 6 target files exist and contain the specified edits.
- `gateway/internal/sink` tests compile and pass `go vet`.
- `storage/cmd/writer` builds and passes `go vet`.
- Helm template guards verified via Python assertions.
- Runtime execution of both Go binaries blocked by pre-existing `events.pb.go` `init()` panic.

---
phase: 54-handoff-envelope-lite-spool-vertical-slice
plan: 03
subsystem: gateway
tags: [go, lite-mode, wal, spool, flows, clickhouse, mtls]
status: complete
dependency_graph:
  requires: [54-02]
  provides: [EnvelopeSpool, LiteSink-outage-replay, FlowsHandler-lite-mode, flows-http-route]
  affects: [gateway/internal/sink, gateway/internal/ingest, gateway/cmd/gateway]
tech-stack:
  added: []
  patterns:
    - Bounded atomic .tmp-/.rec FIFO disk WAL adapted from collectors/internal/sitebuf/buffer.go
    - Jittered exponential backoff replay loop (100ms..30s) with serialized Flush(ctx)
    - Dual-mode FlowsHandler (FlowWriter direct ClickHouse for lite/none, Kafka FlowProducer for kafka)
    - Shared single ClickHouse driver.Conn across BatchWriter, TracesWriter, and FlowsWriter in lite mode
key-files:
  created:
    - gateway/internal/sink/spool.go
    - gateway/internal/ingest/flows_handler_test.go
  modified:
    - gateway/internal/sink/sink.go
    - gateway/internal/sink/sink_test.go
    - gateway/internal/ingest/flows_handler.go
    - gateway/cmd/gateway/main.go
decisions:
  - "D-54-04: No git commit/reset/stash/checkout executed; STATE.md and ROADMAP.md untouched."
  - "Zero new go.mod dependencies; reused stdlib os/sync/math/rand/time and existing storage/writer."
  - "Fixed mTLS SPIFFE SAN authorization bug in flows_handler.go by resolving peer cert sanHostID before calling auth.AuthorizeEnvelope so valid mTLS FlowBatch calls are not unconditionally rejected on empty HostId."
  - "Mounted POST /v1/flows on the gateway HTTP listener spec without altering buildHTTPListenerSpecs signature, preserving existing listeners_test.go compatibility."
  - "LiteSink opens an explicit SpoolDir / ZENVORA_LITE_SPOOL_DIR eagerly (recovering queued .rec segments and starting replay immediately if Depth > 0), and creates an ephemeral temp spool lazily on first write failure when unset (removing it on Close)."
metrics:
  tasks: 2
  completed: "2026-12-20"
  go_mod_changes: 0
actuals:
  tasks: 2
  commits: 0
  note: "Per D-54-04, changes are left uncommitted on disk."
---

# Phase 54 Plan 03: LiteSink Bounded WAL/Spool & Direct FlowsWriter Path Summary

Upgraded `LiteSink` with a bounded local protobuf WAL/spool (`EnvelopeSpool`) and jittered exponential backoff outage replay, and added a direct `storage/writer.FlowsWriter` persistence path plus `/v1/flows` HTTP/JSON ingest route to `FlowsHandler`, wired in `gateway/cmd/gateway/main.go` for both `lite`/`none` and `kafka` backends.

## Tasks Completed

### Task 1: Bounded local WAL/spool (`spool.go`) and outage replay loop in `LiteSink`
- Created `gateway/internal/sink/spool.go` (`10343` bytes) adapting `collectors/internal/sitebuf/buffer.go` for `*ingestv1.Envelope` (`proto.Marshal` / `proto.Unmarshal`):
  - Atomic `.tmp-*` write, `Chmod(0o600)`, `Sync()`, `Close()`, and `Rename()` to numbered `%08d.rec` segments in a `0o750` directory.
  - Enforces `MaxBytes` (default `64 MiB`) and `MaxItemBytes` (default `4 MiB`) with FIFO eviction and `SpoolStats()` (`Depth`, `TotalBytes`, `EvictedCount`, `EnqueuedCount`, `ReplayedCount`).
  - Removes stale `.tmp-*` files on open and drops missing/corrupt `.rec` segments during `PeekBatch` so replay cannot wedge.
- Updated `gateway/internal/sink/sink.go` (`15540` bytes):
  - Added `SpoolDir`, `SpoolMaxBytes`, `SpoolMaxItemBytes`, `ReplayBatchSize`, and `ReplayInterval` to `sink.Config`.
  - Added `NewLiteSinkWithConfig(cfg, closer)` while keeping `NewLiteSink` and `NewLiteSinkWithTraces` backward-compatible.
  - Upgraded `LiteSink.Publish` to spool failed `WriteEnvelopes` calls (and preserve FIFO ordering while `Depth > 0`) to `EnvelopeSpool`.
  - Added serialized `Flush(ctx)`, `SpoolStats()`, and a bounded background replay loop with jittered exponential backoff clamped to `[100ms, 30s]` (default batch size `256`, idle interval `250ms`).
  - Updated `LiteSink.Close` to cancel the replay loop, wait on `sync.WaitGroup`, perform a bounded `500ms` best-effort flush if segments remain, close the spool, remove owned temp dir (if ephemeral), and close `closer`.
  - Added `KafkaSink.PublishFlowBatch(ctx, topic, tenantID, payload)` so `main.go` can reuse the Kafka sink as `ingest.FlowProducer`.
- Added unit tests in `gateway/internal/sink/sink_test.go` (`16346` bytes):
  - `TestEnvelopeSpool_FIFOEvictionAndMaxItemBytes`
  - `TestEnvelopeSpool_RecoveryAndCorruptSegment`
  - `TestLiteSink_OutageSpoolAndReplay`
  - `TestLiteSink_CleanCloseAndRestartRecovery`

### Task 2: Dual-mode `FlowsHandler` with `writer.FlowsWriter` and `gateway/cmd/gateway/main.go` wiring
- Updated `gateway/internal/ingest/flows_handler.go` (`11141` bytes):
  - Defined `FlowWriter` interface (`WriteFlows(ctx context.Context, rows []writer.FlowRecord) error`, satisfied by `*writer.FlowsWriter`).
  - Added `NewLiteFlowsHandler(fw FlowWriter) *FlowsHandler`.
  - Implemented `MapFlowBatchToWriterRecords(batch *FlowBatch) []writer.FlowRecord` with deterministic mapping (`WindowEndUnixMs` else `WindowStartUnixMs` -> `Timestamp`, `InputIf` -> `InputSNMP`, `OutputIf` -> `OutputSNMP`, `SrcAS` -> `SrcASN`, `DstAS` -> `DstASN`, `TOS` -> `TCPFlags`, `FlowSource: "netflow"`, `SamplingRate: 1`, batch-level inheritance of `TenantID`/`SiteID`/`ExporterIP`, and bounds clamping for `uint32` -> `uint16`/`uint8`).
  - Added `SetAuthenticator`, `SetMaxBodyBytes`, `RegisterHTTP`, and `ServeHTTP` for `POST /v1/flows` with `DualAuthenticator` (mTLS/Bearer), `http.MaxBytesReader` (default `16 MiB`), `MaxFlowRecordsPerBatch` (`10000`) enforcement, and cross-tenant mismatch rejection (`403`).
  - Updated `HandleFlowBatch` to write via `h.flowWriter.WriteFlows` in Lite mode and `h.producer.PublishFlowBatch` in Kafka mode.
- Updated `gateway/cmd/gateway/main.go` (`14622` bytes):
  - For `QUEUE_BACKEND=lite|none`, opens a single `writer.OpenClickHouse` connection shared across `BatchWriter`, `TracesWriter`, and `FlowsWriter` (`defer chConn.Close()` registered before `defer s.Close()` so `s.Close()` flushes before `chConn` closes) and creates `ingest.NewLiteFlowsHandler`.
  - For `kafka`, reuses `s.(ingest.FlowProducer)` to create `ingest.NewFlowsHandler`.
  - Wires `ZENVORA_LITE_SPOOL_DIR` into `sink.Config.SpoolDir`, attaches `dualAuth` and `jsonMaxBodyBytes` to `flowsHandler`, and registers `/v1/flows` on the HTTP listener spec matching `lcfg.otlpHTTPAddr` (falling back to `specs[0]`).
- Created `gateway/internal/ingest/flows_handler_test.go` (`11934` bytes) covering:
  - `TestMapFlowBatchToWriterRecords`
  - `TestFlowsHandler_LiteMode`
  - `TestFlowsHandler_KafkaMode`
  - `TestFlowsHandler_ServeHTTP`

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Fixed `auth.AuthorizeEnvelope` empty `HostId` rejection in `flows_handler.go`**
- **Found during:** Task 2
- **Issue:** Existing `gateway/internal/ingest/flows_handler.go:80-82` called `auth.AuthorizeEnvelope(ctx, &ingestv1.Envelope{TenantId: batch.TenantID})` with empty `HostId`, which `gateway/internal/auth/mtls.go:81-83` unconditionally rejects with `codes.PermissionDenied` because valid SPIFFE SAN URIs always carry a non-empty `host_id`.
- **Fix:** Added `authorizeFlowBatchMTLS` in `gateway/internal/ingest/flows_handler.go` to extract `sanHostID` from the verified peer certificate's SPIFFE SAN before calling `auth.AuthorizeEnvelope(ctx, &ingestv1.Envelope{TenantId: tenantID, HostId: sanHostID})`. Unauthenticated, unverified, malformed SAN, and tenant-mismatch cases still fail identically via `auth.AuthorizeEnvelope`.

**2. [Rule 1 - Bug] Fixed partial-failure slice re-slicing in `EnvelopeSpool.AckBatch`**
- **Found during:** Task 1 review before verification
- **Issue:** On `os.Remove` error mid-loop, `s.segments[len(kept):]` could skip or duplicate entries after earlier removals.
- **Fix:** Switched to allocating `kept` and appending `s.segments[i:]...` on remove failure so remaining segments are preserved intact.

## Verification Output

Command executed (Windows PowerShell 5.1):
```powershell
Push-Location gateway; go test -v -count=1 -run "TestLiteSink|TestEnvelopeSpool" ./internal/sink/...; $rc1 = $LASTEXITCODE; go test -v -count=1 -run "TestFlowsHandler|TestMapFlowBatch" ./internal/ingest/...; $rc2 = $LASTEXITCODE; go test -count=1 ./internal/sink/... ./internal/ingest/... ./cmd/gateway/...; $rc3 = $LASTEXITCODE; go vet ./...; $rc4 = $LASTEXITCODE; go build -o "$env:TEMP\zenvora-gateway-test.exe" ./cmd/gateway; $rc5 = $LASTEXITCODE; Remove-Item "$env:TEMP\zenvora-gateway-test.exe" -ErrorAction SilentlyContinue; Pop-Location; Write-Host "RCS: $rc1 $rc2 $rc3 $rc4 $rc5"
```

Result (`exit code 0`):
```text
=== RUN   TestLiteSinkPublish
--- PASS: TestLiteSinkPublish (0.00s)
=== RUN   TestEnvelopeSpool_FIFOEvictionAndMaxItemBytes
--- PASS: TestEnvelopeSpool_FIFOEvictionAndMaxItemBytes (0.01s)
=== RUN   TestEnvelopeSpool_RecoveryAndCorruptSegment
--- PASS: TestEnvelopeSpool_RecoveryAndCorruptSegment (0.01s)
=== RUN   TestLiteSink_OutageSpoolAndReplay
--- PASS: TestLiteSink_OutageSpoolAndReplay (0.03s)
=== RUN   TestLiteSink_CleanCloseAndRestartRecovery
--- PASS: TestLiteSink_CleanCloseAndRestartRecovery (0.01s)
PASS
ok  	github.com/abhimanyu840/Zenvora/gateway/internal/sink	0.267s
=== RUN   TestMapFlowBatchToWriterRecords
--- PASS: TestMapFlowBatchToWriterRecords (0.00s)
=== RUN   TestFlowsHandler_LiteMode
=== RUN   TestFlowsHandler_LiteMode/writes_directly_via_FlowsWriter_with_valid_mTLS_SAN
=== RUN   TestFlowsHandler_LiteMode/rejects_unauthenticated_request
=== RUN   TestFlowsHandler_LiteMode/rejects_cross-tenant_batch_mismatch
=== RUN   TestFlowsHandler_LiteMode/rejects_cross-tenant_record_mismatch
=== RUN   TestFlowsHandler_LiteMode/rejects_batch_exceeding_MaxFlowRecordsPerBatch
=== RUN   TestFlowsHandler_LiteMode/surfaces_FlowWriter_errors_as_codes.Internal
--- PASS: TestFlowsHandler_LiteMode (0.00s)
=== RUN   TestFlowsHandler_KafkaMode
--- PASS: TestFlowsHandler_KafkaMode (0.00s)
=== RUN   TestFlowsHandler_ServeHTTP
=== RUN   TestFlowsHandler_ServeHTTP/unauthenticated_returns_401
=== RUN   TestFlowsHandler_ServeHTTP/GET_returns_405
=== RUN   TestFlowsHandler_ServeHTTP/valid_bearer_POST_persists_flows_and_returns_202
=== RUN   TestFlowsHandler_ServeHTTP/cross-tenant_bearer_POST_returns_403
=== RUN   TestFlowsHandler_ServeHTTP/oversized_body_returns_413
=== RUN   TestFlowsHandler_ServeHTTP/invalid_JSON_returns_400
--- PASS: TestFlowsHandler_ServeHTTP (0.00s)
PASS
ok  	github.com/abhimanyu840/Zenvora/gateway/internal/ingest	0.201s
ok  	github.com/abhimanyu840/Zenvora/gateway/internal/sink	0.345s
ok  	github.com/abhimanyu840/Zenvora/gateway/internal/ingest	0.338s
ok  	github.com/abhimanyu840/Zenvora/gateway/cmd/gateway	0.218s
RCS: 0 0 0 0 0
```

Not run / out of scope:
- Live ClickHouse / Kafka end-to-end integration test (unit tests used stub inserters/producers; `go test -race` is Linux/CI-only per `AGENTS.md`).
- `git commit`, `STATE.md`, and `ROADMAP.md` updates skipped per `D-54-04`.

## Threat Model Coverage

- `T-54-07`: `EnvelopeSpool` enforces `MaxBytes` (`64 MiB` default) and `MaxItemBytes` (`4 MiB` default) with FIFO eviction, `0o750` directory permissions, and `0o600` file permissions.
- `T-54-08`: `FlowsHandler.HandleFlowBatch` validates `batch.TenantID` against `auth.AuthorizeEnvelope` mTLS SPIFFE SAN and every `record[i].TenantID` against `batch.TenantID` before calling `WriteFlows` or `PublishFlowBatch`. `ServeHTTP` enforces `DualAuthenticator` fail-closed.
- `T-54-09`: `MapFlowBatchToWriterRecords` clamps `uint32` -> `uint16`/`uint8` conversions and `HandleFlowBatch`/`ServeHTTP` reject batches exceeding `MaxFlowRecordsPerBatch` (`10000`).
- `T-54-SC`: Zero changes to `gateway/go.mod` or `gateway/go.sum`.

## Self-Check: PASSED

- All 6 created/modified files verified on disk via `Get-Item`.
- All verification commands exited `0` (`RCS: 0 0 0 0 0`).
- `proto/gen/go/zenvora/ingest/v1/flows.pb.go` preserved untouched.
- Temporary build binary `$env:TEMP\zenvora-gateway-test.exe` removed after build check.

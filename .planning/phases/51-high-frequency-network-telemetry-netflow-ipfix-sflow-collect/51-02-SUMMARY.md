---
phase: 51-high-frequency-network-telemetry-netflow-ipfix-sflow-collect
plan: 02
subsystem: ingest
tags: [netflow, ipfix, sflow, protobuf, gateway, collectors, kafka, mtls]
dependency_graph:
  requires:
    - 51-01
  provides:
    - FlowBatch protobuf schema (`proto/zenvora/ingest/v1/flows.proto`)
    - mTLS `FlowsHandler` (`gateway/internal/ingest/flows_handler.go`) publishing to `zenvora.flows.v1`
    - Feature-flagged `netflow.Listener` wiring in `collectors/cmd/collectors/main.go`
  affects:
    - proto/zenvora/ingest/v1/flows.proto
    - gateway/internal/ingest/flows_handler.go
    - collectors/cmd/collectors/main.go
tech-stack:
  added: []
  patterns:
    - mTLS SPIFFE SAN tenant_id validation (`auth.AuthorizeEnvelope`)
    - Feature-flagged collector startup (`FLOW_COLLECTOR_ENABLED=false` default)
    - `sitebuf.DiskBuffer` spooling on `OnFlush`
key-files:
  created:
    - proto/zenvora/ingest/v1/flows.proto
    - gateway/internal/ingest/flows_handler.go
  modified:
    - collectors/cmd/collectors/main.go
decisions:
  - "Enforced mTLS SPIFFE SAN tenant_id matching in `FlowsHandler.HandleFlowBatch` and bounded batch size to `MaxFlowRecordsPerBatch` (10,000) to mitigate T-51-04."
  - "Kept `FLOW_COLLECTOR_ENABLED` defaulted to `false` in `collectors/cmd/collectors/main.go` and spooled flushed `AggregatedFlow` batches to `sitebuf.DiskBuffer` to mitigate T-51-05."
metrics:
  completed_date: "2026-12-15"
status: complete
---

# Phase 51 Plan 02: FlowBatch Protobuf, Gateway Ingest Handler & Collector Wiring Summary

Defined the `FlowBatch` protobuf contract, added the `gateway/` mTLS flow ingest handler publishing to `zenvora.flows.v1`, and wired `netflow.Listener` + `flowagg` into `collectors/cmd/collectors/main.go` behind `FLOW_COLLECTOR_ENABLED=false`.

## Tasks Completed

1. **Task 1: Define FlowBatch protobuf schema in `proto/zenvora/ingest/v1/flows.proto`**
   - Created `proto/zenvora/ingest/v1/flows.proto` with `FlowRecord` and `FlowBatch` messages.
   - Verified with `Test-Path "proto\zenvora\ingest\v1\flows.proto"` -> `True`.

2. **Task 2: Add `gateway/` flow ingest handler and wire `collectors/cmd/collectors/main.go`**
   - Created `gateway/internal/ingest/flows_handler.go` (`FlowsTopic = "zenvora.flows.v1"`, `MaxFlowRecordsPerBatch = 10000`, `FlowsHandler.HandleFlowBatch` validating `tenant_id` against mTLS SPIFFE SAN via `auth.AuthorizeEnvelope`).
   - Updated `collectors/cmd/collectors/main.go` to start `netflow.NewListener` + `flowagg.AggregatorConfig` when `FLOW_COLLECTOR_ENABLED=true` (default `false`), spooling flushed batches to `sitebuf.DiskBuffer`.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Fixed non-constant format string in `status.Errorf` flagged by `go vet`**
- **Found during:** Task 2 verification
- **Issue:** `gateway/internal/ingest/flows_handler.go:112` passed `fmt.Sprintf(...)` as the format argument to `status.Errorf`.
- **Fix:** Replaced with `status.Errorf(codes.Internal, "publish flow batch: %v", err)` and removed unused `fmt` import.
- **Files modified:** `gateway/internal/ingest/flows_handler.go`

## Verification

- `cd gateway; go build ./...; go vet ./...`: exited with code 0.
- `cd ..\collectors; go build ./...; go test ./internal/netflow/...`: exited with code 0 (`ok github.com/abhimanyu840/Zenvora/collectors/internal/netflow (cached)`).
- `go test ./gateway/...` was skipped per plan instructions due to pre-existing `proto/gen/go/zenvora/ingest/v1/events.pb.go:313` init panic.

## Self-Check: PASSED

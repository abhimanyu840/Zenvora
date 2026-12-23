---
phase: 57-tco-benchmarks-verification-release-gate
plan: 03
subsystem: collectors
tags: [netflow, wanbench, sitebuf, snmptrap, protobuf, gzip]
requires:
  - phase: 57-tco-benchmarks-verification-release-gate
    provides: Baseline cleanup (57-01)
provides:
  - Exported netflow.FlowBatchToEnvelope and netflow.DefaultFlowChunkBytes in collectors/internal/netflow/envelope.go
  - Shared collectors/internal/wanbench package and collectors/cmd/wan-bench CLI
  - Published 3-ratio WAN efficiency proof in docs/implementation/phase-49/wan-efficiency-proof.md
affects: [phase-57-release-gate]
tech-stack:
  added: []
  patterns: [shared-production-encoder, incremental-protobuf-chunk-sizing, decomposed-3-ratio-wan-proof]
key-files:
  created:
    - collectors/internal/netflow/envelope.go
    - collectors/internal/wanbench/wanbench.go
    - collectors/internal/wanbench/wanbench_test.go
    - collectors/cmd/wan-bench/main.go
    - docs/implementation/phase-49/wan-efficiency-proof.md
  modified:
    - collectors/cmd/collectors/main.go
    - collectors/cmd/collectors/main_test.go
key-decisions:
  - Extracted FlowBatchToEnvelope into collectors/internal/netflow with incremental protowire sizing (O(N)) after catching O(N^2) proto.Size(cur) hang on 100k flows
  - Closed snmptrap.Listener before canceling context inside wanbench so worker drains l.queue completely before shutdown
  - Kept zero new Go module dependencies (collectors/go.mod and collectors/go.sum unchanged)
status: complete
---

# Phase 57 Plan 03: WAN Efficiency Proof Summary

**Extracted shared `netflow.FlowBatchToEnvelope` encoder, built `collectors/internal/wanbench` + `collectors/cmd/wan-bench`, verified `8.73x` end-to-end WAN reduction with decomposed 3-ratio reporting and zero dropped SNMP clear/recovery pairs (`1,000 == 1,000`).**

## Tasks Completed

1. **Task 1: Extract `FlowBatchToEnvelope` into `collectors/internal/netflow` and build `wanbench` + `wan-bench` CLI**
   - Created `collectors/internal/netflow/envelope.go` exporting `DefaultFlowChunkBytes` (`2 MiB`) and `FlowBatchToEnvelope`.
   - Updated `collectors/cmd/collectors/main.go` and `collectors/cmd/collectors/main_test.go` to call `netflow.FlowBatchToEnvelope` (removed duplicate private helper and unused `timestamppb` import).
   - Created `collectors/internal/wanbench/wanbench.go`, `collectors/internal/wanbench/wanbench_test.go`, and `collectors/cmd/wan-bench/main.go`.
   - Zero new dependencies in `collectors/go.mod`.

2. **Task 2: Execute `CONTRACT_TESTED` and `SIMULATED` WAN benchmarks and publish `wan-efficiency-proof.md`**
   - Saved JSON reports to `ai-workspace/scratch/wan-bench.json` (`CONTRACT_TESTED`) and `ai-workspace/scratch/wan-bench-simulated.json` (`SIMULATED`, 50 ms RTT / 5% loss).
   - Published `docs/implementation/phase-49/wan-efficiency-proof.md` with exact measurements, `BufferStats`, delay/loss counters, zero-dropped clear/recovery proof, and Linux `tc netem` marked `DEFERRED_TO_REAL_SERVER_VALIDATION`.

## Measured 3-Ratio Breakdown (100,000 Flows / 10,000 Traps, Seed `20261224`)

| Metric | `CONTRACT_TESTED` | `SIMULATED` (50 ms RTT / 5% loss) |
| --- | ---: | ---: |
| `tuple_collapse_ratio` | `1.0071x` | `1.0071x` |
| `encoding_overhead_ratio` | `3.5823x` | `3.5823x` |
| `gzip_compression_ratio` | `8.6112x` | `8.6141x` |
| `end_to_end_ratio` | `8.7278x` | `8.7307x` |
| `max_aggregation_delay_ms` | `70.183` | `67.723` |
| `clear_recovery_pairs_in / out` | `1,000 / 1,000` | `1,000 / 1,000` |
| `replay_attempts / injected_loss / retries` | `20 / 0 / 0` | `21 / 1 / 1` |
| `outcome` | `PASS` | `PASS` |

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Fixed O(N^2) `proto.Size(cur)` bottleneck in `netflow.FlowBatchToEnvelope`**
- **Found during:** Task 2 (`wan-bench` 100k-flow run hung past `120s`)
- **Fix:** Tracked incremental envelope size using `protowire.SizeVarint` + `proto.Size(rec)` with a 16-byte varint margin and exact `proto.Size(cur)` check only near the chunk boundary.
- **Result:** Full 100k-flow / 10k-trap run completes in `24s` (`CONTRACT_TESTED`) and `14s` (`SIMULATED`); `wanbench` unit test runtime dropped from `5.525s` to `1.492s`.
- **Files modified:** `collectors/internal/netflow/envelope.go`

**2. [Rule 1 - Bug] Fixed shutdown race dropping queued traps in `wanbench.runTrapBenchmark`**
- **Found during:** Task 1 (`TestRunContractAndZeroDroppedClears` showed `clear_bypass=5/25`)
- **Fix:** Called `ln.Close()` before `lnCancel()` so `snmptrap.Listener.worker` drains `l.queue` completely before context cancellation.
- **Files modified:** `collectors/internal/wanbench/wanbench.go`

## Verification Results

- `go -C collectors test -v -count=1 ./cmd/collectors ./internal/wanbench ./internal/netflow ./internal/sitebuf` — **PASS** (exit `0`)
  - `cmd/collectors`: 7/7 PASS (`0.264s`)
  - `internal/wanbench`: 2/2 PASS (`1.492s`)
  - `internal/netflow`: 8/8 PASS (`0.169s`)
  - `internal/sitebuf`: 13/13 PASS (`0.536s`)
- `go -C collectors vet ./...` — **PASS** (exit `0`)
- `git diff collectors/go.mod` — empty (zero new dependencies)
- Git commits: none created (per instruction: leave changes cleanly in working tree).

## Self-Check: PASSED

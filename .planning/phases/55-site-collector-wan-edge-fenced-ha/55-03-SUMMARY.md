---
phase: 55-site-collector-wan-edge-fenced-ha
plan: 03
subsystem: collectors
tags: [netflow, flowagg, snmptrap, syslog, sitebuf, edge-aggregation]
status: complete
requires:
  - 55-02
provides:
  - "RawFlowMode policies, late/sampling accounting, ReductionRatio/BytesSaved, lock-free OnRawFlow in netflow/flowagg.go"
  - "Transport-dup vs repeated-occurrence dedup, clear-before-ratelimit bypass, EnqueueWithMeta(control) + EnqueueErrors, unique EventId in snmptrap/listener.go"
  - "syslog/listener.go migrated to EnqueueWithMeta(priority=bulk)"
  - "docs/implementation/phase-49/edge-aggregation-validation.md"
key_files:
  created:
    - docs/implementation/phase-49/edge-aggregation-validation.md
  modified:
    - collectors/internal/netflow/types.go
    - collectors/internal/netflow/flowagg.go
    - collectors/internal/netflow/listener.go
    - collectors/internal/netflow/netflow_test.go
    - collectors/internal/snmptrap/listener.go
    - collectors/internal/snmptrap/listener_test.go
    - collectors/internal/syslog/listener.go
decisions:
  - "D-55-01: Go stdlib only; zero new external dependencies in collectors/go.mod."
  - "D-55-03 / D-55-09: RawMode defaults to none; opt-in all, sampled (100), and on_overflow (1000/window) supported."
  - "D-55-05: OnRawFlow invoked strictly outside a.mu; clear/recovery traps checked before rate limiting and bypass suppression."
  - "sFlow v5 already scales Packets/Bytes by SamplingRate in decoder_sflow.go, so flowagg preserves input Packets/Bytes verbatim without double-multiplying."
---

# Phase 55 Plan 03: Edge Flow & Trap Aggregation Summary

Implemented configurable raw-flow preservation, sampling/late-record accounting, and bandwidth-reduction counters in `netflow/flowagg.go` (`P55-04`), plus loss-aware trap deduplication, occurrence aggregation, clear-before-ratelimit bypass, `EnqueueErrors` logging, and unique `EventId` generation in `snmptrap/listener.go` (`P55-05`), migrated `syslog/listener.go` to `sitebuf.EnqueueWithMeta(..., PriorityBulk)`, and authored `docs/implementation/phase-49/edge-aggregation-validation.md`.

## Tasks Completed

1. **Task 1 — `netflow/{types,flowagg,listener,netflow_test}.go` (`P55-04`):**
   - Added `RawFlowMode` (`RawModeNone`, `RawModeSampled`, `RawModeAll`, `RawModeOnOverflow`) and `AggregatedFlow.{SamplingRate, Late}` in `collectors/internal/netflow/types.go`.
   - Extended `AggregatorConfig` (`RawMode` default `"none"`, `RawSampleRate` default `100`, `MaxOverflowRawPerWindow` default `1000`, `LateTolerance` default `30s`, `OnRawFlow`) and `AggregatorStats` (`RecordsOut`, `LateRecords`, `SampledRecords`, `RawForwarded`, `RawBytesIn`, `AggregatedBytesOut`, `ReductionRatio()`, `BytesSaved()`) in `collectors/internal/netflow/flowagg.go`.
   - Wired `RawMode`, `RawSampleRate`, `MaxOverflowRawPerWindow`, `LateTolerance`, and `OnRawFlow` through `collectors/internal/netflow/listener.go`.
   - Added `TestFlowAggReconciliationAndLateAndSampled` and `TestFlowAggRawModePoliciesAndLockFreeCallback` in `collectors/internal/netflow/netflow_test.go`.
   - Verified `OnRawFlow` executes strictly outside `a.mu` (callback invokes `agg.Len()` without deadlock).

2. **Task 2 — `[HUMAN REVIEW]` `snmptrap/{listener,listener_test}.go`, `syslog/listener.go`, `docs/implementation/phase-49/edge-aggregation-validation.md` (`P55-05`):**
   - Extended `snmptrap.Config` (`DedupWindow` `60s`, `TransportDupWindow` `2s`, `DedupFlushInterval` `5s`, `MaxDedupEntries` `10000`) and `snmptrap.Stats` (`TransportDuplicatesSuppressed`, `RepeatedOccurrencesAggregated`, `ClearBypassed`, `DedupFlushed`, `EnqueueErrors`).
   - Added SHA-256 transport-dup fingerprinting from `(srcIP, Version, RequestID, canonical sorted varbinds)` and deterministic varbind normalization excluding volatile `sysUpTime` (`1.3.6.1.2.1.1.3.0`) and `snmpTrapOID` (`1.3.6.1.6.3.1.1.4.1.0`).
   - Moved `l.clears[trapOID]` check **before** `l.limiter.Allow(srcIP)` in `handleTrap`, immediately flushing pending matching entries and emitting clear/recovery traps with `sitebuf.PriorityControl`.
   - Replaced silent `diskBuf.Enqueue` drop with `diskBuf.EnqueueWithMeta(..., PriorityControl)` + `log.Printf` + `Stats.EnqueueErrors.Add(1)` on error.
   - Replaced raw `UnixNano()` `EventId` with `trap-<shortHash(dedupKey)>-<atomicSeq>`.
   - Migrated `collectors/internal/syslog/listener.go` (`Enqueue` -> `EnqueueWithMeta` with `Priority: sitebuf.PriorityBulk`).
   - Added `TestListener_TransportDupVsRepeatedOccurrenceAndSysUpTime`, `TestListener_ClearBypassBeforeRateLimit`, and `TestListener_EnqueueErrorAndUniqueEventID`.
   - Authored `docs/implementation/phase-49/edge-aggregation-validation.md`.

## Verification Results

Command run in Windows PowerShell 5.1:

```powershell
Push-Location collectors; go test -v -count=1 ./internal/netflow/... ./internal/snmptrap/... ./internal/syslog/...; $testRc = $LASTEXITCODE; go vet ./internal/netflow/... ./internal/snmptrap/... ./internal/syslog/...; $vetRc = $LASTEXITCODE; Pop-Location; Write-Output "TEST_EXIT=$testRc VET_EXIT=$vetRc"
```

- **Result:** `TEST_EXIT=0 VET_EXIT=0` (process exit code `0`, duration `26s`)
- **Test counts:** `16/16` passed
  - `internal/netflow`: `8` passed (`1.323s`)
  - `internal/snmptrap`: `5` passed (`0.628s`)
  - `internal/syslog`: `3` passed (`0.439s`)
- **`go vet`:** exit code `0`, zero findings.
- **Note:** `collectors/go.mod` was not modified; `agent/` was not touched; no git commit/push/clean/reset executed.

## Deferred / NOT RUN

- `go test -race ./...`: **NOT RUN** (Windows CGO/race environment; deferred to Linux/CI).
- Live NetFlow/sFlow/IPFIX & SNMP exporter soak tests: **DEFERRED_TO_REAL_SERVER_VALIDATION**.
- `[HUMAN REVIEW]` security sign-off on `collectors/internal/snmptrap/listener.go` and `collectors/internal/netflow/flowagg.go` (`T-55-06`, `T-55-07`): **DEFERRED** (not self-approved; tracked in `docs/validation/real-server-validation-register.md`).

## Self-Check: PASSED

- All owned files modified/created and verified by `go test` and `go vet`.

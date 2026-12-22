# Phase 55 / Phase 49 Edge Aggregation Validation (`P55-04` / `P55-05`)

**Status:** Unit-validated on Windows (Go stdlib only, zero new `collectors/go.mod` dependencies).
**Deferred:** `go test -race` (Linux/CI), live exporter soak testing, and `[HUMAN REVIEW]` security sign-off (`docs/validation/real-server-validation-register.md`).
**Baseline Commit:** `25d03bd` (historical context baseline: `ad2a0f7`).

## Scope

1. **Flow Pre-Aggregation (`P55-04` / `49-16`):**
   - `collectors/internal/netflow/types.go`
   - `collectors/internal/netflow/flowagg.go`
   - `collectors/internal/netflow/listener.go`
   - `collectors/internal/netflow/netflow_test.go`
2. **SNMP Trap Deduplication & Clear/Recovery Bypass (`P55-05` / `49-17`):**
   - `collectors/internal/snmptrap/listener.go`
   - `collectors/internal/snmptrap/listener_test.go`
3. **Syslog Priority Migration:**
   - `collectors/internal/syslog/listener.go` (`Enqueue` -> `EnqueueWithMeta` with `Priority: sitebuf.PriorityBulk`)

---

## 1. Flow Aggregation Validation (`netflow/flowagg.go`)

### Implemented Controls & Defaults

| Setting / Counter | Default / Formula | Decision |
| --- | --- | --- |
| `RawMode` | `RawModeNone` (`"none"`) | `D-55-09` (opt-in `"all"`, `"sampled"`, `"on_overflow"`) |
| `RawSampleRate` | `100` (1 in 100 raw records) | `D-55-03` |
| `MaxOverflowRawPerWindow` | `1000` per window (reset on `Flush()`) | `D-55-03` |
| `LateTolerance` | `30s` behind `watermark` | `D-55-05` |
| `OnRawFlow` locking | Invoked strictly outside `a.mu` | Prevents deadlocks/lock-hold stalls |
| `SamplingRate` | Preserved on `AggregatedFlow`; `SampledRecords` increments when `> 1` | Avoids double-multiplying sFlow v5 scaled counts |
| `ReductionRatio()` | `RawBytesIn / max(1, AggregatedBytesOut)`, or `0` if `RawBytesIn == 0` | Edge bandwidth accounting |
| `BytesSaved()` | `max(0, RawBytesIn - AggregatedBytesOut)` | Edge bandwidth accounting |

### Reconciliation Invariant

Across normal repeated flows, collapsed ephemeral ports (`>= 32768` at `>= 80%` capacity), sampled flows (`SamplingRate == 100`), late arrivals (`ts < watermark - 30s`), and `__overflow__` buckets:

- `sum(input.Packets) == sum(flushed.Packets)`
- `sum(input.Bytes) == sum(flushed.Bytes)`
- Late records are flagged (`AggregatedFlow.Late == true`, `Stats.LateRecords++`) and preserved — never silently dropped.
- Wire byte estimates (`estimateRawFlowBytes` / `estimateAggFlowBytes`) are deterministic and reflect key collapsing without external dependencies.

### Automated Tests Executed

- `TestV5AndFlowAgg` — NetFlow v5 decode, ephemeral port collapse, `__overflow__` bucket
- `TestTemplateCacheLRUTTL` — LRU eviction & TTL expiration
- `TestV9Decode` / `TestIPFIXDecode` / `TestSFlowV5Decode` — Protocol decoders
- `TestListenerBounds` — Required `TenantID`, UDP listener end-to-end ingestion
- `TestFlowAggReconciliationAndLateAndSampled` — Exact packet/byte reconciliation, late watermark detection, sampling rate tracking, `RecordsOut`, `ReductionRatio()`, `BytesSaved()`
- `TestFlowAggRawModePoliciesAndLockFreeCallback` — Default `none`, `all` (verifies `agg.Len()` inside `OnRawFlow` does not deadlock), `sampled` (`100` over `250` records -> `3`), `on_overflow` cap reset on `Flush()`

---

## 2. SNMP Trap Deduplication & Clear/Recovery Validation (`snmptrap/listener.go`)

### Implemented Controls & Defaults

| Setting / Counter | Default / Behavior | Decision |
| --- | --- | --- |
| `DedupWindow` | `60s` | Repeated-occurrence aggregation window |
| `TransportDupWindow` | `2s` | Exact transport-duplicate suppression window |
| `DedupFlushInterval` | `5s` | Periodic flush ticker (+ shutdown flush) |
| `MaxDedupEntries` | `10000` | Hard cap on pending dedup & transport-dup maps (oldest flushed before eviction) |
| Transport-dup fingerprint | SHA-256 of `(srcIP, Version, RequestID, canonical varbinds)` | `*gosnmp.SnmpPacket` carries no raw UDP bytes |
| Varbind normalization | Excludes volatile `sysUpTime` (`1.3.6.1.2.1.1.3.0`) and `snmpTrapOID` (`1.3.6.1.6.3.1.1.4.1.0`), sorted by OID | Prevents spurious dedup misses |
| Clear/recovery bypass | `l.clears[trapOID]` checked **before** `l.limiter.Allow(srcIP)` | Never dropped by token buckets (`D-55-05`) |
| Buffer priority & errors | `diskBuf.EnqueueWithMeta(..., Priority: sitebuf.PriorityControl)`; logs + increments `Stats.EnqueueErrors` | Fixes silent drop at prior `listener.go:297-303` |
| `EventId` | `trap-<shortHash(dedupKey)>-<atomicSeq>` | Eliminates raw `UnixNano()` collisions |

### Automated Tests Executed

- `TestListener_TrapMappingAndClearOID` — Mapping, clear OID flush + immediate emit, `sitebuf` buffering
- `TestListener_RateLimit` — Non-clear per-source token bucket enforcement
- `TestListener_TransportDupVsRepeatedOccurrenceAndSysUpTime` — Transport dup suppressed without inflating `occurrence_count`; volatile `sysUpTime` and varbind order ignored; summary carries `occurrence_count`, `first_seen`, `last_seen`, `dedup_key`
- `TestListener_ClearBypassBeforeRateLimit` — Clear trap bypasses exhausted token bucket (`ClearBypassed=1`), flushes pending critical entry, emits `severity="cleared"` immediately
- `TestListener_EnqueueErrorAndUniqueEventID` — Closed `sitebuf.DiskBuffer` logs error and increments `Stats.EnqueueErrors=2`; identical `recvAt` timestamps produce unique `EventId`s

---

## 3. Verification Status & Deferred Checks

| Check | Status |
| --- | --- |
| `go test -v -count=1 ./internal/netflow/... ./internal/snmptrap/... ./internal/syslog/...` | See `55-03-SUMMARY.md` for exact output & exit code |
| `go vet ./internal/netflow/... ./internal/snmptrap/... ./internal/syslog/...` | See `55-03-SUMMARY.md` for exact output & exit code |
| `go test -race ./...` | `NOT RUN` (Windows CGO/race environment deferred to Linux/CI) |
| Live NetFlow/sFlow/IPFIX & SNMP exporter soak test | `DEFERRED_TO_REAL_SERVER_VALIDATION` |
| `[HUMAN REVIEW]` security sign-off (`snmptrap/listener.go`, `netflow/flowagg.go`) | `DEFERRED_TO_REAL_SERVER_VALIDATION` (`docs/validation/real-server-validation-register.md`) |

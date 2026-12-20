---
phase: 50-profile-packs-snmp-autodiscovery
plan: 03
subsystem: collectors
tags: [consistent-hash, snmp, getbulk, counter-wrap, go]
requires:
  - phase: 50-01
    provides: "Profile pack schemas and SNMP bulk/counter config conventions"
provides:
  - "FNV-1a 64-bit virtual-node ConsistentHashRing with SHARD_MODE=modulo fallback"
  - "Bounded SNMP GetBulk table polling (max_repetitions <= 50, max_pages <= 100, OID allowlist)"
  - "Stateful Counter32/Counter64 wraparound delta tracker"
affects: [collectors/internal/shard, collectors/internal/snmp]
tech-stack:
  added: []
  patterns: ["SplitMix64 finalizer over FNV-1a 64-bit for uniform vnode distribution", "Bounded map eviction in CounterTracker"]
key-files:
  created:
    - collectors/internal/shard/consistent.go
    - collectors/internal/shard/consistent_test.go
    - collectors/internal/snmp/bulk.go
    - collectors/internal/snmp/counter.go
    - collectors/internal/snmp/bulk_test.go
  modified:
    - collectors/internal/snmp/collector.go
    - collectors/internal/snmp/collector_test.go
key-decisions:
  - "Applied SplitMix64 finalizer to FNV-1a 64-bit hashes in consistent.go to eliminate trailing-byte clustering on sequential collector/target names (18.35% movement vs 79.85% modulo on 4->5 scale-out)"
  - "Preserved collectors/internal/shard/ring.go untouched for instant SHARD_MODE=modulo rollback"
requirements-completed: [G3, G4, ADR-004]
status: complete
---

# Phase 50 Plan 03: Consistent Hash Sharding & Bounded SNMP GetBulk Summary

Implemented virtual-node consistent-hash sharding with `SHARD_MODE=modulo` fallback and bounded SNMP `GetBulk` table polling with `Counter32`/`Counter64` wraparound delta tracking.

## Tasks Completed

1. **Task 1 (`collectors/internal/shard/consistent.go`, `consistent_test.go`)**:
   - Implemented `ConsistentHashRing` (`DefaultVirtualNodes = 150`), `NewConsistentHashRing`, `Owner`, and `OwnsTargetByMode` (`ModeModulo`, `ModeConsistentHash`).
   - Preserved `collectors/internal/shard/ring.go` untouched.
   - `go test -v ./internal/shard/...`: PASS (6/6 tests; 4->5 scale-out moved 367/2000 = 18.35% vs modulo 1597/2000 = 79.85%).

2. **Task 2 (`collectors/internal/snmp/collector.go`, `bulk.go`, `counter.go`)**:
   - Extended `SNMPClient` and `gosnmpAdapter` with `GetBulk(oids []string, nonRepeaters uint8, maxRepetitions uint32) (*gosnmp.SnmpPacket, error)`.
   - Implemented `CounterTracker` (`DefaultMaxCounterEntries = 100_000`) with `Counter32` (2^32) and `Counter64` (2^64) wraparound delta calculation and device-reset detection.
   - Implemented `CollectBulk` with `MaxBulkRepetitions = 50`, `MaxBulkPages = 100`, `OIDAllowlist` enforcement, subtree termination, and optional `snmp.oid.counter.delta` emission.
   - `go build ./internal/snmp/...`: PASS (exit 0).

3. **Task 3 (`collectors/internal/snmp/collector_test.go`, `bulk_test.go`)**:
   - Added stub `GetBulk` to `mockSNMPClient` in `collector_test.go`.
   - Added unit tests in `bulk_test.go` for `Counter32`/`Counter64` wraparound, reset handling, `MaxRepetitions` clamping, `MaxPages` bound, subtree termination, and `OIDAllowlist` rejection.
   - `go test -v ./internal/snmp/...`: PASS (4/4 tests).

## Deviations from Plan

- **[Rule 1 - Bug] Added SplitMix64 finalizer (`mix64`) in `consistent.go`**: Raw FNV-1a 64-bit on short sequential strings (`collector-0..4`, `switch-00000..01999`) exhibited trailing-byte clustering (50.00% movement on 4->5 scale-out). Adding `mix64` over `fnv.New64a().Sum64()` reduced movement to 18.35%.

## Self-Check: PASSED

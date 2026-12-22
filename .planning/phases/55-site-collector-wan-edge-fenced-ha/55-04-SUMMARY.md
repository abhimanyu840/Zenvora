---
phase: 55-site-collector-wan-edge-fenced-ha
plan: 04
subsystem: collectors/internal/shard
tags: [ha, fencing, lease, epoch, consistent-hash, adr-004]
requires:
  - 55-01
  - 55-02
provides:
  - "Lease, LeaseStore, InMemoryLeaseStore, LeaseManager, FencingGuard, ValidateFencingEpoch"
  - "Monotonic Epoch uint64 fencing tokens, graceful rebalance, abrupt takeover, TTL - TTL/3 self-fencing"
  - "B-6 / Q-55-03 Option a: eager pre-fence flush on GracefulRelease; drop + StaleEpochDropped audit counter when fenced/stale"
  - "ADR-004 Extension (Phase 55 / 49-18) documenting local_only scope boundary"
affects:
  - collectors/internal/shard
  - docs/adr/ADR-004-collection-strategies-profile-packs-autodiscovery.md
key-files:
  created:
    - collectors/internal/shard/lease.go
    - collectors/internal/shard/lease_test.go
  modified:
    - docs/adr/ADR-004-collection-strategies-profile-packs-autodiscovery.md
decisions:
  - "B-6 / Q-55-03 (Option a, user-approved): Eager pre-fence flush on GracefulRelease; if IsFenced() == true or epoch validation fails, drop the in-flight window and increment StaleEpochDropped() without local old-epoch spooling."
  - "D-55-08: Phase 55 ships InMemoryLeaseStore ONLY (local_only scope boundary); distributed Valkey/Postgres LeaseStore adapters are deferred to real-server validation."
  - "D-55-01: Zero new external dependencies in collectors/go.mod (stdlib only: context, errors, sync, sync/atomic, time)."
status: complete
---

# Phase 55 Plan 04: Lease-Backed Ownership & Monotonic Epoch Fencing Summary

Implemented lease-backed shard ownership, monotonic `Epoch uint64` fencing tokens, graceful rebalance, abrupt lease-expiry takeover, and fail-closed partition self-fencing at `TTL - TTL/3` in `collectors/internal/shard/lease.go` using Go stdlib only (`D-55-01`, `D-55-08`), with unit tests in `collectors/internal/shard/lease_test.go` and the `ADR-004 Extension (Phase 55 / 49-18)` note in `docs/adr/ADR-004-collection-strategies-profile-packs-autodiscovery.md`.

## Decision Gate (`B-6 / Q-55-03`)

- **Approved choice:** **Option `a`** (pre-approved by user)
- **Implementation:**
  - `GracefulRelease(ctx, onDrain)` performs an eager pre-fence flush when healthy while still holding the lease, then releases leases cleanly.
  - When already fenced (`IsFenced() == true`), `GracefulRelease` and `FlushWithFencing` drop the in-flight window without invoking the flush/drain callback and increment `StaleEpochDropped` (exposed via `LeaseManager.StaleEpochDropped() uint64` and `LeaseManager.RecordStaleEpochDrop()` for metrics and `/readyz` health).
  - If `ValidateFencingEpoch` fails during `FlushWithFencing`, the window is dropped and `StaleEpochDropped` is incremented.
  - No old-epoch local spooling is performed.

## Files Changed

| File | Change |
|---|---|
| `collectors/internal/shard/lease.go` | Created (`[HUMAN REVIEW]` marker preserved). Implements sentinel errors (`ErrLeaseHeld`, `ErrStaleEpoch`, `ErrLeaseExpired`, `ErrFenced`), `Lease`, `LeaseStore`, `InMemoryLeaseStore` (`local_only`), `LeaseManager` (`Start`, `Stop`, `SafetyDeadline`, `AcquireOrRenew`, `RenewAll`, `GracefulRelease`, `FlushWithFencing`, `IsFenced`, `StaleEpochDropped`, `RecordStaleEpochDrop`, `CurrentEpoch`, `ValidateEpoch`, `ValidateEpochContext`), `ValidateFencingEpoch`, and `FencingGuard`. |
| `collectors/internal/shard/lease_test.go` | Created. Deterministic unit tests using `InMemoryLeaseStore` and injectable `fakeClock` covering acquire/renew/release, monotonic epochs across release/re-acquire, abrupt takeover with stale epoch rejection (`flowagg`), graceful rebalance (`snmptrap`) with zero overlap, fail-closed self-fencing at `TTL - TTL/3`, immediate self-fencing on renewal error, background `Start`/`Stop`, and pairing `ConsistentHashRing` with `LeaseManager`. |
| `docs/adr/ADR-004-collection-strategies-profile-packs-autodiscovery.md` | Appended `## ADR-004 Extension (Phase 55 / 49-18): Lease-Backed Ownership & Monotonic Epoch Fencing` documenting `D-55-04`, `D-55-08`, `B-6 / Q-55-03` Option `a`, and the `local_only` scope boundary. |

`collectors/go.mod` was **not** modified (zero new external dependencies). `agent/` was **not** touched.

## Verification

Exact command executed (Windows PowerShell 5.1):

```powershell
Push-Location collectors; go test -v -count=1 ./internal/shard/...; $testExit = $LASTEXITCODE; go vet ./internal/shard/...; $vetExit = $LASTEXITCODE; Pop-Location; Write-Output "TEST_EXIT=$testExit VET_EXIT=$vetExit"
```

Results:
- `TEST_EXIT=0`
- `VET_EXIT=0`
- Package: `github.com/abhimanyu840/Zenvora/collectors/internal/shard` (`0.956s`)
- Tests passed: **13 / 13**
  - Existing: `TestConsistentHashRingEmpty`, `TestConsistentHashRingDeterministic`, `TestConsistentHashRingStabilityAddAndRemoveNode` (`4->5`: `consistent_hash` moved `367/2000 (18.35%)`, `modulo` moved `1597/2000 (79.85%)`), `TestOwnsTargetByModeFallback`, `TestOwnsTarget_DeterministicAndExclusive`, `TestOwnsTarget_InvalidBounds`
  - New: `TestLeaseAcquireRenewRelease`, `TestAbruptLeaseExpiryTakeover`, `TestGracefulRebalance`, `TestPartitionSelfFencingOnSafetyMargin`, `TestPartitionSelfFencingOnRenewError`, `TestLeaseManagerStartStopBackgroundRenew`, `TestConsistentHashRingWithLeaseOwnership`

ADR-004 check:
```powershell
Select-String -Path "docs\adr\ADR-004-collection-strategies-profile-packs-autodiscovery.md" -Pattern "49-18"
```
Matched lines `56` and `59`.

Git status check (no commit/push/clean/reset executed per instructions):
```text
 M docs/adr/ADR-004-collection-strategies-profile-packs-autodiscovery.md
?? collectors/internal/shard/lease.go
?? collectors/internal/shard/lease_test.go
```

## Explicit `NOT RUN` / Deferred Disclosures

- **`go test -race`:** NOT RUN on Windows.
- **Multi-node split-brain HA failover on a real distributed `LeaseStore` (Valkey/Postgres):** NOT RUN (`DEFERRED_TO_REAL_SERVER_VALIDATION` per `D-55-08`). Phase 55 ships `InMemoryLeaseStore` (`local_only`) only.
- **`[HUMAN REVIEW]` security sign-off (`T-55-03`, `T-55-08`):** NOT APPROVED / DEFERRED to real-server validation (`docs/validation/real-server-validation-register.md`). Marker preserved in `collectors/internal/shard/lease.go`.
- **Git commit:** NOT RUN (prohibited by task instructions; orchestrator manages commits).

## Deviations from Plan

None — plan executed as written with user-approved `B-6 / Q-55-03` Option `a`.

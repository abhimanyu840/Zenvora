# Shard Ownership (`internal/shard`)

## Overview

Deterministic target-to-shard ownership partitioning for horizontally scaled collector fleets. Supports both legacy modulo hashing (`ring.go`) and virtual-node consistent hashing with SplitMix64 mixing (`consistent.go`).

## Interface

### Modulo Sharding (`ring.go`)

- [`ShardForTarget`](ring.go) (`ring.go:ShardForTarget`) — Returns FNV-1a 64-bit modulo `shardCount` in `[0, shardCount)` for `(tenantID, siteID, targetID)`, or `-1` if `shardCount <= 0`.
- [`OwnsTarget`](ring.go) (`ring.go:OwnsTarget`) — Returns true iff `shardIndex` owns `(tenantID, siteID, targetID)`.

### Consistent Hashing (`consistent.go`)

- Constants: `DefaultVirtualNodes` (`150`), `ModeModulo` (`"modulo"`), `ModeConsistentHash` (`"consistent_hash"`).
- [`ConsistentHashRing`](consistent.go) (`consistent.go:ConsistentHashRing`) — Immutable, concurrent-read-safe virtual-node ring.
- [`NewConsistentHashRing`](consistent.go) (`consistent.go:NewConsistentHashRing`) — Builds a sorted ring from `peers` (ignoring empty names) with `vnodes` per peer.
- [`ConsistentHashRing.Owner`](consistent.go) (`consistent.go:Owner`) — Returns `(peer, true)` for `(tenantID, siteID, targetID)`, or `("", false)` if nil/empty.
- [`OwnsTargetByMode`](consistent.go) (`consistent.go:OwnsTargetByMode`) — Dispatches to `OwnsTarget` for `""`, `ModeModulo`, or unrecognized modes, and to `ring.Owner(...) == selfID` for `ModeConsistentHash`.

## Invariants

- Both hashing schemes separate `tenantID`, `siteID`, and `targetID` with a `0x00` delimiter byte to prevent concatenation collisions (`ring.go:ShardForTarget`, `consistent.go:hashTargetKey`).
- `NewConsistentHashRing` deduplicates peers, defaults `vnodes <= 0` to `150`, and breaks hash ties deterministically by `peer` string order (`consistent.go:NewConsistentHashRing`).
- `OwnsTarget` returns `false` when `shardCount <= 0`, `shardIndex < 0`, or `shardIndex >= shardCount` (`ring.go:OwnsTarget`).
- `OwnsTargetByMode` returns `false` in `ModeConsistentHash` when `ring == nil` or `selfID == ""` (`consistent.go:OwnsTargetByMode`).
- `mix64` applies a SplitMix64 finalizer to eliminate FNV-1a trailing-byte clustering (`consistent.go:mix64`).

## Side Effects

None.

## Verification

- Windows (PowerShell): `cd collectors; go test ./...`
- Linux/CI: `cd collectors && go test ./...`

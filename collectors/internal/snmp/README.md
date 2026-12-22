# SNMP Collector (`internal/snmp`)

## Overview

Polls network and infrastructure devices over SNMP v2c or SNMP v3 (USM AuthPriv with SHA-256 + AES) using `gosnmp`. Supports single `Get` polling (`collector.go`), bounded `GetBulk` table walks with OID allowlisting (`bulk.go`), and wrap-safe `Counter32`/`Counter64` delta tracking (`counter.go`).

## Interface

### Core Collector (`collector.go`)

- [`SNMPClient`](collector.go) (`collector.go:SNMPClient`) — Interface abstracting `Connect`, `Close`, `Get`, and `GetBulk`.
- [`ClientFactory`](collector.go), [`DefaultClientFactory`](collector.go) (`collector.go:DefaultClientFactory`) — Builds a UDP `gosnmp.GoSNMP` client (`Timeout: 5s`, `Retries: 2`, default port `161`).
- [`Target`](collector.go) (`collector.go:Target`) — Target spec (`TenantID`, `SiteID`, `TargetID`, `Host`, `Port`, `Version`, `SecretRef`, `OIDs`).
- [`Collector`](collector.go), [`NewCollector`](collector.go), [`Collector.Collect`](collector.go) (`collector.go:Collect`) — Emits `snmp.oid.counter` (`Counter32`, `Counter64`, `TimeTicks`) and `snmp.oid.gauge` (`Integer`, `Gauge32`, `Uinteger32`) samples labeled with `collector="snmp"`, `site_id`, and `oid`.

### Bulk Table Polling (`bulk.go`)

- Constants: `MaxBulkRepetitions` (`50`), `MaxBulkPages` (`100`).
- [`BulkOptions`](bulk.go) (`bulk.go:BulkOptions`) — Configures `MaxRepetitions` (default `25`), `MaxPages` (default `20`), `OIDAllowlist`, and `CounterWrap` (`""`, `"auto"`, or `"none"`).
- [`Collector.CollectBulk`](bulk.go) (`bulk.go:CollectBulk`) — Executes bounded `GetBulk` subtree walks and optionally emits `snmp.oid.counter.delta` samples via `CounterTracker`.

### Counter Wrap Tracker (`counter.go`)

- Constants: `DefaultMaxCounterEntries` (`100_000`), `CounterKind32` (`32`), `CounterKind64` (`64`).
- Types & Functions: [`CounterKind`](counter.go), [`CounterKey`](counter.go), [`CounterTracker`](counter.go), [`NewCounterTracker`](counter.go), [`CounterTracker.ComputeDelta`](counter.go) (`counter.go:ComputeDelta`).

## Invariants

- `TenantID`, `TargetID`, and at least one OID are required; returns immediately if `ctx.Err() != nil` (`collector.go:Collect`, `bulk.go:CollectBulk`).
- SNMP v2c defaults empty `community` to `"public"`; SNMP v3 requires non-empty `username`, `auth_pass`, and `priv_pass` and enforces `AuthPriv` with `SHA256` and `AES` (`collector.go:DefaultClientFactory`).
- `BulkOptions.normalized` clamps `MaxRepetitions` to `[1, 50]` (default `25`) and `MaxPages` to `[1, 100]` (default `20`) (`bulk.go:normalized`).
- When `OIDAllowlist` is non-empty, both root OIDs and returned PDU OIDs must match an allowlisted prefix or an error is returned (`bulk.go:CollectBulk`, `bulk.go:isOIDAllowed`).
- Subtree walks terminate on `EndOfMibView`, `NoSuchObject`, `NoSuchInstance`, leaving the root OID subtree, or non-advancing cursor (`bulk.go:CollectBulk`).
- `CounterTracker.ComputeDelta` returns `hasDelta=false` on the first sample, kind change, or detected reset; treats `Counter32` wraparound only when `prev >= 2^31 && wrapped <= 2^31`, and `Counter64` wraparound only when `prev >= 2^63 && wrapped <= 2^62` (`counter.go:ComputeDelta`).
- When `len(t.entries) >= maxEntries`, `CounterTracker` evicts one existing entry before inserting a new key (`counter.go:ComputeDelta`).

## Side Effects

- Calls `c.creds.GetSecret(ctx, target.TenantID, target.SecretRef)` (`collector.go:Collect`, `bulk.go:CollectBulk`).
- Opens UDP SNMP connections and sends `Get`/`GetBulk` requests (`collector.go:DefaultClientFactory`, `collector.go:Collect`, `bulk.go:CollectBulk`).
- Mutates `CounterTracker` state when `CollectBulk` runs with a non-nil tracker and `CounterWrap != "none"` (`bulk.go:CollectBulk`).

## Verification

- Windows (PowerShell): `cd collectors; go test ./...`
- Linux/CI: `cd collectors && go test ./...`

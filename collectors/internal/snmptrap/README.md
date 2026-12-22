# SNMP Trap Listener (`internal/snmptrap`)

## Overview

Bounded passive UDP listener for unsolicited SNMP traps built on `gosnmp.TrapListener`. Applies approximate payload-size checks, per-source IP rate limiting, and a bounded worker queue; maps trap and clear OIDs using `universalpack.TrapMapping`; and emits `ingestv1.EventBatch` envelopes to `sitebuf.DiskBuffer` and/or an `OnEnvelope` callback.

## Interface

- Constants: `DefaultAddr` (`":162"`), `DefaultMaxPacketBytes` (`65535`), `DefaultPerSourceRPS` (`50.0`), `DefaultPerSourceBurst` (`100`), `DefaultQueueDepth` (`1024`).
- Types: [`Config`](listener.go) (`listener.go:Config`), [`Stats`](listener.go) (`listener.go:Stats`), [`Listener`](listener.go) (`listener.go:Listener`).
- Functions & Methods:
  - [`NewListener`](listener.go) (`listener.go:NewListener`) — Validates config, indexes trap/clear OID mappings (leading `.` stripped), and initializes rate limiter and queue.
  - [`Listener.Start`](listener.go) (`listener.go:Start`) — Starts the worker goroutine and blocks on `tl.Listen(cfg.Addr)` until context cancellation or listener error.
  - [`Listener.Close`](listener.go) (`listener.go:Close`) — Closes the `gosnmp.TrapListener`, closes the queue channel, and waits for the worker goroutine.
  - [`Listener.Stats`](listener.go) (`listener.go:Stats`) — Returns atomic counters (`Received`, `DroppedRateLimit`, `DroppedQueue`, `DroppedOversize`, `Enqueued`).

## Invariants

- `Config.TenantID` is required; emitted `Envelope.TenantId` is derived strictly from `Config.TenantID`, never from trap varbinds or community strings (`listener.go:NewListener`, `listener.go:processTrap`).
- Oversized traps (approximate varbind byte length `> MaxPacketBytes`) are dropped and counted in `Stats.DroppedOversize` (`listener.go:handleTrap`).
- Per-source IP token-bucket rate limiting drops trap storms before queuing (`Stats.DroppedRateLimit`) (`listener.go:handleTrap`).
- Bounded queue (`QueueDepth`, default `1024`) drops excess traps without blocking (`Stats.DroppedQueue`) (`listener.go:handleTrap`).
- Clear OIDs take precedence over trap OID mappings and emit `severity = "cleared"`; unmapped traps default to `event_type = "snmp_trap"`, `severity = "info"` (`listener.go:processTrap`).
- `extractTrapOID` reads varbind `1.3.6.1.6.3.1.1.4.1.0` first, falling back to `packet.Enterprise`, then `"unknown"` (`listener.go:extractTrapOID`).
- `Start` rejects calling on a closed or already-started listener (`listener.go:Start`).

## Side Effects

- Binds a UDP socket on `Config.Addr` (default `:162`) via `gosnmp.TrapListener.Listen` (`listener.go:Start`).
- Marshals protobuf `ingestv1.Envelope` records and enqueues them into `Config.Buffer` when non-nil (`listener.go:processTrap`).
- Invokes `Config.OnEnvelope(env)` when non-nil (`listener.go:processTrap`).

## Verification

- Windows (PowerShell): `cd collectors; go test ./...`
- Linux/CI: `cd collectors && go test ./...`

---
phase: 50-profile-packs-snmp-autodiscovery
plan: 04
subsystem: collectors
tags: [snmptrap, syslog, rfc5424, rfc3164, tls, ratelimit, sitebuf]
status: complete
key-files:
  created:
    - collectors/internal/snmptrap/listener.go
    - collectors/internal/snmptrap/listener_test.go
    - collectors/internal/syslog/rfc5424.go
    - collectors/internal/syslog/listener.go
    - collectors/internal/syslog/listener_test.go
---

# Phase 50 Plan 04: SNMP Trap & Syslog Listeners Summary

Bounded, rate-limited SNMP Trap (`:162` UDP) and Syslog (`:514` UDP/TCP, `:6514` TLS 1.2+) listeners wired into `ratelimit.TargetLimiter` and `sitebuf.DiskBuffer`, deriving `TenantId` strictly from `Config.TenantID`.

## Completed Tasks

1. **SNMP Trap Listener (`collectors/internal/snmptrap/{listener.go,listener_test.go}`)**
   - Configurable bind address (default `:162`), `MaxPacketBytes` (`65535`), `ratelimit.TargetLimiter` per-source IP cap, bounded worker queue (`1024`), and atomic `Stats` counters (`Received`, `DroppedRateLimit`, `DroppedQueue`, `DroppedOversize`, `Enqueued`).
   - Maps `snmpTrapOID.0` against `[]universalpack.TrapMapping`, emitting `"cleared"` severity when `ClearOID` matches.
   - Derives `TenantId` strictly from `Config.TenantID` and enqueues `EventBatch` `Envelope` into `sitebuf.DiskBuffer`.
2. **Syslog Parser & Listener (`collectors/internal/syslog/{rfc5424.go,listener.go,listener_test.go}`)**
   - `Parse` supports RFC 5424, RFC 3164, and `"raw"` fallback with `DefaultMaxFrameBytes = 65536` (`64 KiB`) and `ErrFrameTooLarge`.
   - `Listener` supports configurable UDP, TCP, and TLS 1.2+ (`MinVersion = tls.VersionTLS12`), bounded `MaxTCPConns` semaphore (`256`), RFC 6587 octet-counting bounded by `MaxFrameBytes`, `ratelimit.TargetLimiter`, and `sitebuf.DiskBuffer` `LogBatch` persistence.

## Verification

- `Push-Location collectors; go test -v ./internal/snmptrap/... ./internal/syslog/...; Pop-Location` — **PASS** (`snmptrap`: 2/2, `syslog`: 3/3).

## Self-Check: PASSED

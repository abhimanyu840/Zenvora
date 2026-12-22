---
phase: 55-site-collector-wan-edge-fenced-ha
plan: 02
subsystem: collectors/sitebuf & gateway
tags: [sitebuf, zsb1, gzip, quotas, backpressure, wan-recovery, p55-03]
status: complete
requires: []
provides:
  - ZSB1 v1 binary segment framing with legacy headerless `.rec` fallback
  - Per-tenant/source disk quotas, `ControlReserveRatio=0.10`, and `GlobalFullNoVictim`
  - Stdlib `compress/gzip` compression with bounded decompression (`io.LimitReader`) and no double compression
  - `0.80`/`0.65` hysteresis backpressure (`IsBackpressured()`)
  - Poison-pill quarantine/skip (`CorruptRecords++`) in `Flush` / `FlushWithRetry`
  - Loss audit (`OnLossAudit`) dispatched outside mutex and extended `BufferStats`
  - gRPC gzip registration on `gateway/cmd/gateway/main.go`
  - Design doc `docs/implementation/phase-49/wan-buffering-and-recovery.md`
key-files:
  created:
    - docs/implementation/phase-49/wan-buffering-and-recovery.md
  modified:
    - collectors/internal/sitebuf/buffer.go
    - collectors/internal/sitebuf/buffer_test.go
    - gateway/cmd/gateway/main.go
decisions:
  - Preserved backwards-compatible `Enqueue(payload)` (raw headerless when `!EnableGzip`) and `Flush(ctx, send)` signatures so Wave 2 (`55-03`) and Wave 3 (`55-05`) callers continue compiling unchanged.
  - Added `zsb1FlagControl` (`bit1 = 0x02`) alongside `zsb1FlagGzip` (`bit0 = 0x01`) so `priority=control` protection survives collector restarts.
  - Dispatched `OnLossAudit` callbacks outside `DiskBuffer.mu` to prevent callback deadlocks.
  - Skipped parent-dir `fsync` on Windows (`runtime.GOOS != "windows"`); Unix/Linux performs best-effort parent-dir `fsync` after `os.Rename`.
commits: [] # git commit intentionally skipped per orchestrator instruction
---

# Phase 55 Plan 02: WAN Buffering, ZSB1 Quotas, Stdlib Gzip & Recovery Summary

Zero-dependency `sitebuf` upgrade implementing `ZSB1` v1 binary segment framing, legacy `.rec` fallback, per-tenant/source quotas with `ControlReserveRatio=0.10` control headroom, `0.80`/`0.65` hysteresis backpressure, bounded stdlib `compress/gzip` (no double compression), poison-pill quarantine/skip, loss audit, jittered retry backoff, and gateway gRPC `gzip` registration.

## Changes Made

1. **[collectors/internal/sitebuf/buffer.go](file:///c:/Users/abhim/code_playground/Zenvora/collectors/internal/sitebuf/buffer.go)**
   - Implemented `ZSB1` v1 binary header: `[4B "ZSB1"][1B version=1][1B flags (bit0=gzip, bit1=control)][2B reserved][8B unix_nano][2B tenant_len][tenant_bytes][2B source_len][source_bytes][4B payload_crc32][payload]`.
   - Legacy headerless `.rec` fallback assigns `tenant_id="unknown"`, `source_id="legacy"`, `flags=0`, `priority="bulk"`.
   - Added `RecordMeta`, `LossEvent`, `RetryConfig`, `EnqueueWithMeta`, `PeekWithMeta`, `IsBackpressured`, `FlushWithRetry`, `CompressGzip`, `DecompressGzip`.
   - Enforced `MaxTenantBytes`, `TenantQuotas` (with oversubscription warning via `OnWarn`/log), `MaxSourceBytes`, and `ControlReserveRatio=0.10` protecting `priority=control` segments from bulk eviction; rejects with `ErrBufferFullNoVictim` (`GlobalFullNoVictim++`, `DroppedRecords++`).
   - Added `0.80`/`0.65` Schmitt-trigger hysteresis backpressure (`HighWaterRatio`/`LowWaterRatio`).
   - Added poison-pill quarantine/skip in `Flush` / `FlushWithRetry` on `ErrCorruptSegment` (`CorruptRecords++`, `DroppedRecords++`, `OnLossAudit` reason `corrupt_segment`).
   - Bounded gzip decompression via `io.LimitReader(gr, maxBytes+1)` (`ErrDecompressLimit`); `Peek`/`PeekWithMeta` return uncompressed payloads so gRPC wire `gzip` never double-compresses.
   - Extended `BufferStats` with `OldestRecordAge`, `ReplayRate`, `DroppedRecords`, `GlobalFullNoVictim`, `CorruptRecords`, `Backpressured`, `TenantBytes`, `SourceBytes`.
   - Added parent-dir `fsync` (Unix/Linux best-effort) and mutex-scope note in `writeFileAtomic`.
   - Preserved `Enqueue` and `Flush` backwards compatibility; zero new dependencies in `collectors/go.mod` (`D-55-01`).

2. **[collectors/internal/sitebuf/buffer_test.go](file:///c:/Users/abhim/code_playground/Zenvora/collectors/internal/sitebuf/buffer_test.go)**
   - Retained all 5 existing tests unchanged.
   - Added 8 new tests covering ZSB1 round-trip & legacy fallback, tenant/source quota isolation, `ControlReserveRatio` & `GlobalFullNoVictim`, corrupt poison-pill skip without stalling FIFO `Flush`, gzip compression round-trip & `ErrDecompressLimit`, `0.80`/`0.65` hysteresis backpressure, `FlushWithRetry` & `BufferStats` telemetry, and quota oversubscription warning.

3. **[gateway/cmd/gateway/main.go](file:///c:/Users/abhim/code_playground/Zenvora/gateway/cmd/gateway/main.go)**
   - Added 1-line blank import `_ "google.golang.org/grpc/encoding/gzip"` (only change in file).

4. **[docs/implementation/phase-49/wan-buffering-and-recovery.md](file:///c:/Users/abhim/code_playground/Zenvora/docs/implementation/phase-49/wan-buffering-and-recovery.md)**
   - Documented `ZSB1` format, legacy fallback, **rollback drain gate**, quota/control-headroom model, stdlib/gRPC gzip framing (`D-55-01`), no double compression, `0.80`/`0.65` hysteresis, poison-pill quarantine, loss audit, parent-dir `fsync`/mutex scope, `EnqueueWithMeta` caller migration map (`main.go:267`, `main.go:361`, `snmptrap/listener.go:300`, `syslog/listener.go:460`), and recovery guarantees.

## Verification Output

| Command | Exit Code | Result |
|---|---|---|
| `Push-Location collectors; go test -v -count=1 ./internal/sitebuf/...; go vet ./internal/sitebuf/...; Pop-Location` | `0` / `0` | 13/13 tests `PASS` (`1.219s`); `go vet` clean |
| `Push-Location gateway; go test -count=1 ./cmd/gateway/...; go build ./cmd/gateway/...; Pop-Location` | `0` / `0` | `ok github.com/abhimanyu840/Zenvora/gateway/cmd/gateway 0.217s`; build clean |

## Explicit NOT RUN / Deferred Disclosures

- `go test -race` — **NOT RUN** on Windows (requires CGO/Linux CI).
- Live WAN outage soak test — **NOT RUN** / `DEFERRED_TO_REAL_SERVER_VALIDATION` (`docs/validation/real-server-validation-register.md`).
- `[HUMAN REVIEW]` — Security review of bounded decompression, quota isolation, and `ZSB1` framing remains deferred to real-server validation per `AGENTS.md` (not self-approved).
- `EnqueueWithMeta` caller migration (`collectors/cmd/collectors/main.go:267,361`, `snmptrap/listener.go:300`, `syslog/listener.go:460`) — **NOT MODIFIED** in Wave 1 (outside exclusive file ownership; deferred to Waves 2–3 `55-03`/`55-05`).
- `git commit` / `git push` — **NOT RUN** per orchestrator instruction.

## Self-Check: PASSED

- All 4 owned files exist and match plan scope.
- `collectors/go.mod` untouched (zero new dependencies).
- `agent/` untouched.

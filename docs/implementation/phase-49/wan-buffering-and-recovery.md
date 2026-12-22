# Site Collector WAN Buffering and Recovery (`P55-03` / `49-15`)

## Overview

`collectors/internal/sitebuf` provides a bounded, zero-dependency on-disk FIFO queue (`DefaultMaxBytes = 64 MiB`, `DefaultMaxItemBytes = 4 MiB`) that lets the Zenvora Site Collector survive central WAN outages without unbounded memory growth, noisy-neighbor eviction of unrelated tenants, control-event loss, or double compression on gRPC egress.

**Supply-chain constraint (`D-55-01`):** `sitebuf` uses Go stdlib only (`compress/gzip`, `encoding/binary`, `hash/crc32`, `io`, `math/rand/v2`). Zero new external dependencies were added to `collectors/go.mod`. On the receiving side, `gateway/cmd/gateway/main.go` registers `google.golang.org/grpc/encoding/gzip` via a 1-line blank import so gzip-compressed gRPC `IngestBatch` RPCs are accepted.

## ZSB1 v1 Binary Segment Format

New metadata-aware writes via `DiskBuffer.EnqueueWithMeta` frame each `.rec` segment with the `ZSB1` v1 binary header (big-endian integers):

```
[4B magic "ZSB1"]
[1B version = 1]
[1B flags (bit0 = gzip, bit1 = control)]
[2B reserved = 0]
[8B unix_nano]
[2B tenant_len][tenant_bytes]
[2B source_len][source_bytes]
[4B payload_crc32]   // CRC-32 (IEEE) over the stored payload bytes
[payload]
```

- `flags & 0x01` (`zsb1FlagGzip`): payload is compressed with stdlib `compress/gzip` (only enabled when compressed length < raw length).
- `flags & 0x02` (`zsb1FlagControl`): segment has `priority=control` (preserved across restarts via `Open()`).
- `payload_crc32`: validated on every `Peek`/`PeekWithMeta` decode.

### Legacy Headerless `.rec` Fallback

Files lacking the `"ZSB1"` 4-byte magic prefix (written by older collector versions or the backwards-compatible `Enqueue(payload)` wrapper when `EnableGzip == false`) are decoded as:

- `tenant_id = "unknown"` (`LegacyTenantID`)
- `source_id = "legacy"` (`LegacySourceID`)
- `flags = 0`
- `priority = "bulk"` (`PriorityBulk`)
- `createdAt = file ModTime`

## Rollback Drain Gate

Before downgrading a Site Collector binary to a version that cannot parse `ZSB1` headers:

1. Pause new collector ingress or stop polling/trap listeners while keeping the gateway reachable.
2. Drain `sitebuf` to `Depth == 0` (`TotalBytes == 0`) via normal `Flush` / `FlushWithRetry` until all `ZSB1`-framed `.rec` files are acknowledged and removed.
3. Verify the spool directory contains no `ZSB1` `.rec` files (only then is rollback safe).

Skipping this drain gate on downgrade would cause an older collector to forward raw `ZSB1` header bytes as protobuf payloads.

## Quota, Control Headroom, and Eviction Model (`D-55-03`, `D-55-07`)

- **Per-tenant quota (`MaxTenantBytes` / `TenantQuotas`):** Overflow evicts the oldest `priority=bulk` segment from the **same tenant** first so Tenant A cannot evict Tenant B.
- **Oversubscription warning:** `Open()` logs (or calls `Config.OnWarn`) when `sum(TenantQuotas) > MaxBytes`.
- **Per-source quota (`MaxSourceBytes`):** Overflow evicts the oldest `priority=bulk` segment from the **same source** first.
- **Control reserve (`ControlReserveRatio`, default `0.10`):** Bulk writes are constrained to `MaxBytes * (1 - ControlReserveRatio)` and **never** evict `priority=control` segments (e.g., SNMP clear/recovery traps).
- **`GlobalFullNoVictim` (`D-55-07`):** When the applicable cap (tenant, source, or global) is full and no eligible `priority=bulk` victim remains, the incoming write is rejected with `ErrBufferFullNoVictim`, `GlobalFullNoVictim` and `DroppedRecords` are incremented, and `OnLossAudit` is invoked with reason `global_full_no_victim` / `tenant_quota_no_victim` / `source_quota_no_victim`.

## Compression & No Double Compression (`D-55-01`)

- When `Config.EnableGzip` is `true`, `EnqueueWithMeta` compresses payloads with stdlib `compress/gzip` (`CompressGzip`) and stores the compressed bytes only if smaller than the raw payload, setting `bit0` (`zsb1FlagGzip`).
- `Peek` / `PeekWithMeta` decompress via `DecompressGzip(data, maxItemBytes)`, which wraps the gzip reader in `io.LimitReader(gz, maxBytes+1)` to bound memory against zip-bomb payloads (`ErrDecompressLimit`).
- Because `Peek` returns **uncompressed** payloads ready for `proto.Unmarshal`, shipping them over gRPC wire `gzip` compression never double-compresses.

## Backpressure Hysteresis (`D-55-07`)

`DiskBuffer.IsBackpressured()` implements Schmitt-trigger hysteresis to prevent flapping:

- Trips `true` when `TotalBytes / MaxBytes >= HighWaterRatio` (default `0.80`).
- Clears `false` only when `TotalBytes / MaxBytes <= LowWaterRatio` (default `0.65`).

## Poison-Pill Quarantine / Skip

During `Flush` and `FlushWithRetry`, if `Peek()` returns `ErrCorruptSegment` (truncated `ZSB1` header, unsupported version, CRC-32 mismatch, corrupt gzip stream, or decompressed payload exceeding `MaxItemBytes`):

1. The corrupt head segment is removed from disk.
2. `CorruptRecords` and `DroppedRecords` are incremented.
3. `OnLossAudit` is called (outside `DiskBuffer.mu`) with reason `corrupt_segment`.
4. FIFO replay continues to the next segment without stalling.

Transient `send` errors leave the head segment unacknowledged on disk for retry.

## Loss Audit & Telemetry (`D-55-05`)

`DiskBuffer.Stats()` returns `BufferStats`:

| Field | Meaning |
|---|---|
| `Depth` | Queued segment count (`queue_depth`) |
| `TotalBytes` | Buffered on-disk bytes (`bytes_buffered`) |
| `OldestRecordAge` | Age of oldest unacked segment (`oldest_record_age`) |
| `ReplayRate` | Records/sec measured on the most recent non-empty `Flush` (`replay_rate`) |
| `DroppedRecords` | Cumulative dropped/evicted/skipped segments (`dropped_records`) |
| `EvictedCount` | Cumulative quota/global evictions |
| `GlobalFullNoVictim` | Writes rejected because no eligible bulk victim remained |
| `CorruptRecords` | Corrupt/poison-pill segments quarantined and skipped |
| `Backpressured` | Current `0.80`/`0.65` hysteresis state |
| `TenantBytes` | Per-tenant byte usage snapshot |
| `SourceBytes` | Per-source byte usage snapshot |

`Config.OnLossAudit` receives `LossEvent{TenantID, SourceID, SegmentID, Bytes, Reason, At}` **outside** `DiskBuffer.mu` to prevent callback deadlocks.

## Recovery & Retry

`FlushWithRetry(ctx, send, RetryConfig{BaseBackoff, MaxBackoff, MaxAttempts})` retries transient send errors using equal-jitter exponential backoff (`math/rand/v2`), bounded by `MaxBackoff` and `MaxAttempts`, and cancels cleanly on `ctx.Done()`.

## Durability & Mutex Scope (`writeFileAtomic`)

- Each segment is written to a `.tmp-*` file, `tmp.Sync()`'d, closed, and atomically renamed into `<seq>.rec`.
- On Unix/Linux, a best-effort parent-directory `fsync` runs after `os.Rename` for crash durability (skipped on Windows where directory `fsync` is unsupported).
- `DiskBuffer.mu` is held across `writeFileAtomic` to serialize `nextSeq` allocation and FIFO eviction ordering. Moving `tmp.Sync()` outside the mutex would require reservation slots and two-phase visibility (deferred unless contention is measured in WAN soak).

## `EnqueueWithMeta` Caller Migration Map

Wave 1 (`55-02`) preserves the legacy `Enqueue(payload)` and `Flush(ctx, send)` signatures so existing callers continue compiling unchanged until migrated in Waves 2–3 (`55-03` / `55-05`):

| Caller | Location | Intended Migration |
|---|---|---|
| Flow aggregator fallback | `collectors/cmd/collectors/main.go:267` | `EnqueueWithMeta` with tenant/source, `priority=bulk` |
| Poll fallback | `collectors/cmd/collectors/main.go:361` | `EnqueueWithMeta` with tenant/source, `priority=bulk` |
| SNMP trap listener | `collectors/internal/snmptrap/listener.go:300` | `EnqueueWithMeta` with `priority=control` for clear/recovery traps |
| Syslog listener | `collectors/internal/syslog/listener.go:460` | `EnqueueWithMeta` with tenant/source, `priority=bulk` |

## Human / Security Review Gate

Per `AGENTS.md`, live WAN outage soak testing, `go test -race` on Linux CI, and security review of bounded decompression / quota isolation remain deferred to `docs/validation/real-server-validation-register.md` (`[HUMAN REVIEW]` — not marked approved).

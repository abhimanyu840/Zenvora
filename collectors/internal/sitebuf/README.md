# Site Disk Buffer (`internal/sitebuf`)

## Overview

Zero-dependency, mutex-protected bounded on-disk FIFO queue backed by sequentially numbered `.rec` segment files (e.g. `00000001.rec`). Used by site collectors to spool telemetry across gateway outages with atomic writes, crash recovery cleanup, and drop-oldest eviction under disk pressure.

## Interface

- Constants: `DefaultMaxBytes` (`64 MiB`), `DefaultMaxItemBytes` (`4 MiB`).
- Sentinel Errors: `ErrInvalidDir`, `ErrItemTooLarge`, `ErrInvalidID`, `ErrBufferClosed`, `ErrNilSendFunc`.
- Types: [`Config`](buffer.go) (`buffer.go:Config`), [`BufferStats`](buffer.go) (`buffer.go:BufferStats`), [`DiskBuffer`](buffer.go) (`buffer.go:DiskBuffer`).
- Functions & Methods:
  - [`Open`](buffer.go) (`buffer.go:Open`) — Creates/opens `cfg.Dir`, cleans `.tmp-*` files, and rebuilds sorted segment metadata.
  - [`DiskBuffer.Enqueue`](buffer.go) (`buffer.go:Enqueue`) — Evicts oldest segments if needed and atomically writes the next `.rec` file.
  - [`DiskBuffer.Peek`](buffer.go) (`buffer.go:Peek`) — Reads the oldest unacknowledged segment without removing it.
  - [`DiskBuffer.Ack`](buffer.go) (`buffer.go:Ack`) — Deletes the named segment after delivery confirmation.
  - [`DiskBuffer.Flush`](buffer.go) (`buffer.go:Flush`) — Drains segments in FIFO order via `send`, stopping on context cancellation or first error.
  - [`DiskBuffer.EvictedCount`](buffer.go), [`DiskBuffer.Stats`](buffer.go), [`DiskBuffer.Close`](buffer.go).

## Invariants

- `Config.Dir` must be non-empty after trimming (`buffer.go:Open`).
- `MaxBytes <= 0` defaults to `64 MiB`; `MaxItemBytes <= 0` defaults to `4 MiB` and is clamped to `<= MaxBytes` (`buffer.go:Open`).
- Payloads larger than `MaxItemBytes` fail with `ErrItemTooLarge` (`buffer.go:Enqueue`).
- When `totalBytes + size > maxBytes`, oldest segments are evicted until space permits and `EvictedCount` increments per evicted record (`buffer.go:Enqueue`).
- `Ack` validates segment IDs to prevent path traversal (`filepath.Base(id) == id` and valid `<uint64>.rec` name) (`buffer.go:Ack`, `buffer.go:isValidSegmentID`).
- Segment writes write to `.tmp-*`, call `Sync()`, `Close()`, and atomically `os.Rename` to the final `.rec` path (`buffer.go:writeFileAtomic`).
- On `Flush`, failed sends leave the head segment unacknowledged on disk (`buffer.go:Flush`).
- Operations after `Close` return `ErrBufferClosed` (`buffer.go:Enqueue`, `buffer.go:Peek`, `buffer.go:Ack`).

## Side Effects

- Creates `cfg.Dir` with mode `0o750`, deletes stale `.tmp-*` files on `Open`, and creates/fsyncs/renames/reads/removes `.rec` segment files (`buffer.go:Open`, `buffer.go:Enqueue`, `buffer.go:Peek`, `buffer.go:Ack`, `buffer.go:writeFileAtomic`).

## Verification

- Windows (PowerShell): `cd collectors; go test ./...`
- Linux/CI: `cd collectors && go test ./...`

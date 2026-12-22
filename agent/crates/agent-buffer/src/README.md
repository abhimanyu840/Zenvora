# agent-buffer/src

## Overview

SQLite-backed bounded FIFO telemetry queue and persistent log-file offset store for the Zenvora host agent. Enforces `#![forbid(unsafe_code)]` at `[lib.rs:1]` and isolates queued batches by destination ID (`dest_id`) with automatic oldest-row eviction, `SQLITE_FULL` recovery, and corruption quarantine.

## Interface

- `[lib.rs:BufferConfig]` — Queue bounds (`max_rows: usize`, `max_bytes: usize`); `Default` sets `max_rows = 10_000` and `max_bytes = 16 * 1024 * 1024` (16 MiB).
- `[lib.rs:QueuedBatch]` — Dequeued batch record (`id: i64`, `created_at_ms: i64`, `payload: Vec<u8>`).
- `[lib.rs:LogOffset]` — Persisted log cursor (`path: String`, `file_id: String`, `byte_offset: u64`, `updated_at: i64`).
- `[lib.rs:BufferStats]` — Buffer telemetry (`queue_depth: usize`, `drop_count: u64`, `recovery_count: u64`).
- `[lib.rs:BufferError]` — Error enum (`Sqlite(rusqlite::Error)`, `PayloadTooLarge { size, max_bytes }`, `InvalidConfig(&'static str)`); implements `Display`, `std::error::Error`, and `From<rusqlite::Error>`.
- `[lib.rs:BoundedSqliteBuffer]` — Primary bounded queue and log-offset facade:
  - Lifecycle: `open(path, config)`, `open_or_recover(path, config)`, `open_in_memory(config)`.
  - Stats/inspection: `stats()`, `len()`, `len_for(dest_id)`, `is_empty()`, `total_bytes()`, `total_bytes_for(dest_id)`.
  - Queue ops: `enqueue(created_at_ms, payload)`, `enqueue_for(dest_id, created_at_ms, payload)`, `peek_batch(limit)`, `peek_batch_for(dest_id, limit)`, `ack_batch(ids)` (defaulting unscoped methods to `dest_id = "native-grpc"`).
  - Offset ops: `get_log_offset(path)`, `upsert_log_offset(offset)`, `delete_log_offset(path)`.
- `[lib.rs:LogOffsetStore]` — Standalone SQLite store for log offsets only (`open(path)`, `open_in_memory()`, `get_offset(path)`, `upsert_offset(offset)`).

## Invariants

- `#![forbid(unsafe_code)]` forbids unsafe Rust across the entire crate `[lib.rs:1]`.
- `max_rows` and `max_bytes` must both be `> 0`; zero values return `BufferError::InvalidConfig` `[lib.rs:BoundedSqliteBuffer::open]`, `[lib.rs:BoundedSqliteBuffer::open_or_recover]`, `[lib.rs:BoundedSqliteBuffer::open_in_memory]`.
- `dest_id` must be non-empty (`BufferError::InvalidConfig`) and single payloads cannot exceed `config.max_bytes` (`BufferError::PayloadTooLarge`) `[lib.rs:BoundedSqliteBuffer::enqueue_for]`.
- Per-destination FIFO eviction deletes the oldest rows (`ORDER BY id ASC`) for that `dest_id` inside a transaction until `count < max_rows` and `total_bytes + payload_len <= max_bytes` `[lib.rs:BoundedSqliteBuffer::try_enqueue_for]`.
- On `ErrorCode::DiskFull` (`SQLITE_FULL`), `enqueue_for` evicts the oldest half of rows globally (at least 1 row) via `evict_oldest_half`, retries once, and if still full increments `drop_count` (saturating) and returns `Ok(-1)` `[lib.rs:BoundedSqliteBuffer::enqueue_for]`, `[lib.rs:BoundedSqliteBuffer::evict_oldest_half]`, `[lib.rs:is_disk_full_error]`.
- `open_or_recover` runs `PRAGMA quick_check(1)`; only `ErrorCode::DatabaseCorrupt` or `ErrorCode::NotADatabase` triggers file quarantine and reinitialization with `recovery_count = 1` `[lib.rs:BoundedSqliteBuffer::open_or_recover]`, `[lib.rs:BoundedSqliteBuffer::try_open_healthy]`, `[lib.rs:is_corruption_error]`.
- `peek_batch_for` with `limit == 0` returns an empty `Vec`, and `ack_batch` with empty `ids` returns `Ok(0)` without executing deletes `[lib.rs:BoundedSqliteBuffer::peek_batch_for]`, `[lib.rs:BoundedSqliteBuffer::ack_batch]`.
- `byte_offset` is clamped to `>= 0` on read and saturated to `i64::MAX` on write `[lib.rs:get_log_offset_conn]`, `[lib.rs:upsert_log_offset_conn]`.
- Schema initialization idempotently migrates legacy `queue` tables missing `dest_id` by adding `dest_id TEXT NOT NULL DEFAULT 'native-grpc'` and creating `idx_queue_dest_id` `[lib.rs:init_schema]`.

## Side Effects

- Opens or creates SQLite database files (and WAL/SHM sidecar files) with `PRAGMA journal_mode=WAL`, `PRAGMA synchronous=NORMAL`, and `PRAGMA busy_timeout=5000` `[lib.rs:init_schema]`, `[lib.rs:BoundedSqliteBuffer::open]`, `[lib.rs:LogOffsetStore::open]`.
- Creates/alters tables (`queue`, `log_offsets`) and index (`idx_queue_dest_id`) `[lib.rs:init_schema]`.
- Inserts and deletes rows in `queue` and upserts/deletes rows in `log_offsets` `[lib.rs:BoundedSqliteBuffer::try_enqueue_for]`, `[lib.rs:BoundedSqliteBuffer::evict_oldest_half]`, `[lib.rs:BoundedSqliteBuffer::ack_batch]`, `[lib.rs:BoundedSqliteBuffer::delete_log_offset]`, `[lib.rs:upsert_log_offset_conn]`.
- On corruption recovery, renames existing `<db>`, `<db>-wal`, and `<db>-shm` files to `<path>.corrupt.<unix_ms>` (ignoring rename errors) `[lib.rs:quarantine_sqlite_files]`.
- Reads `SystemTime::now()` to construct quarantine timestamp suffixes `[lib.rs:quarantine_sqlite_files]`.

## Verification

- Windows: `cd agent; cargo test --workspace`
- Linux/CI: `cd agent && cargo test --workspace`

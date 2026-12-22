# agent-buffer

## Overview

Rust crate (`agent-buffer` `0.1.0`, edition `2021`) providing a bundled SQLite (`rusqlite 0.43.0`, feature `bundled`) bounded telemetry queue and log-offset persistence store (`[Cargo.toml:package]`, `[Cargo.toml:dependencies]`).

## Subdirectories & Boundaries

- [./src/README.md](./src/README.md) — `BoundedSqliteBuffer`, `LogOffsetStore`, `BufferConfig`, `QueuedBatch`, `LogOffset`, `BufferStats`, and `BufferError` implementing per-destination FIFO eviction, `SQLITE_FULL` recovery, and corruption quarantine.

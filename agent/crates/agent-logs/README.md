# agent-logs

## Overview

Rust crate (`agent-logs` `0.1.0`, edition `2021`) providing allowlisted, rotation-aware log file tailing (`[Cargo.toml:package]`). Sole dependency is the sibling workspace crate `agent-buffer` (`[Cargo.toml:dependencies]`).

## Subdirectories & Boundaries

- [./src/README.md](./src/README.md) — `LogTailer`, `LogTailerConfig`, `LogRecord`, `LogSeverity`, `LogTailError`, `OffsetStore` (implemented for `BoundedSqliteBuffer` and `LogOffsetStore`), and `resolve_start_offset`.

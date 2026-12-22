# agent/crates

## Overview

Contains all five member crates of the Zenvora Rust host agent workspace, separating persistence, log tailing, OS/local-JSON metric collection, transport/sink egress, and runtime orchestration.

## Subdirectories & Boundaries

- [./agent-buffer/README.md](./agent-buffer/README.md) — Bundled SQLite bounded FIFO queue (`BoundedSqliteBuffer`) and log cursor store (`LogOffsetStore`) with per-destination isolation, `SQLITE_FULL` recovery, and corruption quarantine.
- [./agent-core/README.md](./agent-core/README.md) — `zenvora-agent` binary and core orchestration library (`AgentConfig`, `run_once`, `run_once_multi`, `run_loop`), `SEC-15` Ed25519-verified exec/WASM checks, and Ed25519 canary self-updater with rollback window.
- [./agent-logs/README.md](./agent-logs/README.md) — Allowlisted, rotation-aware log file tailer (`LogTailer`, `OffsetStore`, `LogRecord`, `LogSeverity`) backed by `agent-buffer`.
- [./agent-metrics/README.md](./agent-metrics/README.md) — Cross-platform host/process/service metrics collector (`NativeMetricsSource`, `self_rss_bytes`) using Win32 APIs or `/proc`, plus opt-in `local-json` loopback scraper.
- [./agent-transport/README.md](./agent-transport/README.md) — Client-only `zenvora.ingest.v1` protobuf/gRPC codegen (`build.rs`), mTLS clients (`MtlsIngestClient`, `ConfigClient`), and feature-gated `OutputSink` implementations (`native-grpc`, `file`, `syslog`, `http`, `otlp`, `prom-remote-write`, `kafka`).

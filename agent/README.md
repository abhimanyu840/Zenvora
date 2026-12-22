# agent

## Overview

Cargo workspace root (`resolver = "2"`) for the Zenvora Rust host agent (`[Cargo.toml:workspace]`). Declares five member crates (`crates/agent-core`, `crates/agent-metrics`, `crates/agent-buffer`, `crates/agent-logs`, `crates/agent-transport`) and configures size-optimized release builds (`opt-level = "z"`, `lto = true`, `codegen-units = 1`, `panic = "abort"`, `strip = true`) (`[Cargo.toml:profile.release]`).

## Subdirectories & Boundaries

- [./crates/README.md](./crates/README.md) — Workspace crate grouping covering `agent-buffer` (SQLite FIFO queue and log offsets), `agent-core` (runtime loop, `SEC-15` checks, canary updater, binary), `agent-logs` (allowlisted log tailer), `agent-metrics` (Win32/`/proc` metrics and opt-in `local-json`), and `agent-transport` (mTLS gRPC client codegen and feature-gated output sinks).

# agent-core

## Overview

Rust crate and binary package (`agent-core` `0.1.0`, edition `2021`, `Apache-2.0`) packaged as `zenvora-agent` with `.deb`/`.rpm` metadata installing `/usr/bin/zenvora-agent` and `../../../deploy/agent/zenvora-agent.service` (`[Cargo.toml:package]`, `[Cargo.toml:package.metadata.deb]`, `[Cargo.toml:package.metadata.generate-rpm]`). Depends on `agent-buffer`, `agent-logs`, `agent-metrics`, `agent-transport`, `prost 0.14.6`, `prost-types 0.14.6`, `ring 0.17.14`, `tokio 1.54.1` (`rt`, `macros`, `time`, `signal`, `process`), and optional `wasmi 2.0.5` (`validate`, no default features) (`[Cargo.toml:dependencies]`). Exposes feature flags `default` (`native-grpc`, `file`, `syslog`, `http`), `otlp`, `prom-remote-write`, `kafka`, `local-json`, and `wasm-checks` (`[Cargo.toml:features]`).

## Subdirectories & Boundaries

- [./src/README.md](./src/README.md) — Runtime library (`AgentConfig`, `OutputConfig`, `run_once`, `run_once_multi`, `run_loop`, `BatchShipper`), `SEC-15` check verifier/runner (`checks.rs`), Ed25519 canary updater (`updater.rs`), and `zenvora-agent` binary entry point (`main.rs`).

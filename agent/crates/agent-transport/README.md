# agent-transport

## Overview

Rust crate (`agent-transport` `0.1.0`, edition `2021`) providing compile-time gRPC/protobuf client codegen (`build.rs`), mTLS transport, and feature-gated telemetry output sinks. Source implementation details live in [./src/README.md](./src/README.md).

## Interface

- `[Cargo.toml:features]` — Feature flags: `default = ["native-grpc", "file", "syslog", "http"]`, `native-grpc`, `file`, `syslog`, `http` (`hyper`, `hyper-util`, `http`, `http-body-util`, `tokio-rustls`, `rustls`, `rustls-pki-types`), `otlp` (`http`, `opentelemetry-proto`), `prom-remote-write` (`http`, `snap`), and `kafka` (`rskafka`).
- `[Cargo.toml:dependencies]` — Core deps: `prost 0.14.6`, `prost-types 0.14.6`, `ring 0.17.14`, `tokio 1.54.1` (`rt`, `time`, `net`, `io-util`), `tonic 0.14.9` (no default features; `channel`, `codegen`, `tls-ring`), `tonic-prost 0.14.9`; optional sink deps matching the feature flags above.
- `[Cargo.toml:build-dependencies]` — `protox 0.10.0` and `tonic-prost-build 0.14.9`.
- `[build.rs:main]` — Compiles `../../../proto/zenvora/ingest/v1/ingest.proto` (plus tracking `metrics.proto`, `logs.proto`, `events.proto`) into client-only `tonic`/`prost` Rust bindings for `zenvora.ingest.v1`.
- [./src/README.md](./src/README.md) — Runtime API (`MtlsConfig`, `MtlsIngestClient`, `ConfigClient`, `OutputSink`, `NativeGrpcSink`, `FileSink`, `SyslogSink`, `HttpSink`, `OtlpSink`, `PromRemoteWriteSink`, `KafkaSink`, `envelope_to_ndjson`).

## Invariants

- Code generation is strictly client-only (`build_server(false)`, `build_client(true)`) `[build.rs:main]`.
- TLS stacks use `ring` without default features (`tonic` `tls-ring`; `rustls`/`tokio-rustls` `ring` + `tls12`) `[Cargo.toml:dependencies]`.

## Side Effects

- Build script reads `CARGO_MANIFEST_DIR` and `../../../proto/zenvora/ingest/v1/*.proto`, emits `cargo:rerun-if-changed` instructions to stdout, and writes generated Rust protobuf/gRPC modules into Cargo's `OUT_DIR` `[build.rs:main]`.

## Verification

- Windows: `cd agent; cargo test --workspace`
- Linux/CI: `cd agent && cargo test --workspace`

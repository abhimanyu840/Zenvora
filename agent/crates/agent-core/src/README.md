# agent-core/src

## Overview

Core runtime library and binary entry point (`zenvora-agent`) for the Zenvora host agent. Orchestrates configuration loading, periodic metric collection and log tailing, multi-sink fan-out through `BoundedSqliteBuffer`, self-observability metrics, remote mTLS config polling, `SEC-15` Ed25519-verified exec/WASM checks (`checks.rs`), and Ed25519-verified canary self-updates with startup health-window rollback (`updater.rs`). All four source files enforce `#![forbid(unsafe_code)]`.

## Interface

- `[lib.rs:DEFAULT_FLUSH_BATCH_LIMIT]` — Flush cap per destination per tick (`16`).
- `[lib.rs:OutputConfig]` — Output destination configuration (`enabled`, `file_path`, `file_max_bytes`, `file_max_rotated`, `syslog_addr`, `syslog_tcp`, `http_url`, `http_bearer_token`, `http_ca_cert_path`, `otlp_endpoint`, `otlp_bearer_token`, `prom_remote_write_url`, `prom_bearer_token`, `kafka_brokers`, `kafka_topic`) with `Default`.
- `[lib.rs:AgentConfig]` — Full agent configuration with `from_env_and_args() -> Self` reading `ZENVORA_*` environment variables and CLI flags (`--gateway-addr`, `--domain-name`, `--tenant-id`, `--host-id`, `--ca-cert`, `--client-cert`, `--client-key`, `--buffer-path`, `--interval-secs`, `--log-path`, `--allowed-log-root`, `--health-check`, `--outputs`, `--file-output`).
- `[lib.rs:now_millis]`, `[lib.rs:build_envelope]`, `[lib.rs:build_log_envelope]` — Timestamp helper and protobuf `Envelope` builders for metrics and logs (`schema_version: 1`, `collection_method: "agent"`).
- `[lib.rs:run_log_tail_once]`, `[lib.rs:run_log_tail_once_for]` — Tails configured log files into destination queues.
- `[lib.rs:ShipFuture]`, `[lib.rs:BatchShipper]`, `[lib.rs:TickError]`, `[lib.rs:TickReport]` — Single-shipper trait and tick reporting/error types.
- `[lib.rs:run_once]`, `[lib.rs:run_once_multi]`, `[lib.rs:run_loop]` — Single-tick single-shipper execution, multi-sink fan-out execution (emitting 6 `agent.self.*` metrics), and interval/Ctrl-C loop.
- `[checks.rs:ExternalCheckConfig]`, `[checks.rs:CheckOutput]`, `[checks.rs:CheckError]` — External and WASM check configuration, output, and error types.
- `[checks.rs:verify_check_signature]`, `[checks.rs:verify_pull_config_checks]` — `SEC-15` Ed25519 signature verification over raw manifests and `PullConfig` JSON check definitions.
- `[checks.rs:run_signed_external_check]`, `[checks.rs:run_external_check]` — Allowlisted subprocess execution with timeout and output truncation.
- `[checks.rs:run_signed_wasm_check]`, `[checks.rs:run_wasm_check]` (`#[cfg(feature = "wasm-checks")]`) — Fuel-bounded `wasmi` execution with optional Ed25519 signature verification.
- `[updater.rs:UpdateError]`, `[updater.rs:UpdateOutcome]`, `[updater.rs:SignedUpdateManifest]`, `[updater.rs:StartupHealthWindow]` — Self-update types and multi-tick startup health window state machine.
- `[updater.rs:parse_ed25519_public_key_hex]`, `[updater.rs:decode_hex]`, `[updater.rs:decode_base64]`, `[updater.rs:parse_update_manifest]`, `[updater.rs:verify_update_signature]` — Manifest parsing, encoding helpers, and Ed25519 verification.
- `[updater.rs:staged_new_path]`, `[updater.rs:backup_binary_path]`, `[updater.rs:apply_staged_update]`, `[updater.rs:apply_staged_update_with_check]`, `[updater.rs:rollback_if_backup_exists]`, `[updater.rs:cleanup_old_binary]` — Atomic rename swap, health check, rollback, and backup cleanup helpers.
- `[main.rs:main]` — `#[tokio::main(flavor = "current_thread")]` binary entry point wiring `AgentConfig`, `SysinfoSource` (optionally wrapped with `LocalJsonSource` via `local-json` feature), `BoundedSqliteBuffer::open_or_recover`, feature-gated `OutputSink` instances, `LogTailer`, `RemoteConfigPoller`, and `StartupHealthWindow`.

## Invariants

- `#![forbid(unsafe_code)]` is enforced in all four files `[lib.rs:1]`, `[checks.rs:1]`, `[updater.rs:1]`, `[main.rs:1]`.
- `interval_secs`, `process_interval_ticks`, `file_max_bytes`, and `file_max_rotated` must be `> 0` and `max_cpu_pct` must be finite and `>= 0.0`, falling back to defaults when env values are invalid `[lib.rs:AgentConfig::from_env_and_args]`, `[lib.rs:env_u64]`.
- `run_once` and `run_once_multi` peek at most `DEFAULT_FLUSH_BATCH_LIMIT` (`16`) batches per destination per tick, stop flushing a destination on the first send error, and acknowledge (drop) undecodable protobuf payloads so corrupted entries cannot wedge the queue `[lib.rs:run_once]`, `[lib.rs:run_once_multi]`.
- `run_once_multi` emits six `agent.self.*` metrics (`rss_bytes`, `tick_duration_ms`, `buffer_queue_depth`, `buffer_drop_count`, `buffer_recovery_count`, `transport_errors`) and enqueues the encoded envelope into every configured sink's `dest_id` queue `[lib.rs:run_once_multi]`.
- `SEC-15`: `verify_check_signature` requires an exact 64-byte Ed25519 signature; `verify_pull_config_checks` rejects any non-empty `exec_checks` or `wasm_checks` array when `trusted_public_key` is `None`, the signature field is missing/empty/malformed, or Ed25519 verification fails `[checks.rs:verify_check_signature]`, `[checks.rs:verify_pull_config_checks]`.
- `run_external_check` canonicalizes both target and allowlist paths, rejects unallowlisted binaries, enforces `kill_on_drop(true)` and `timeout_ms.max(1)`, and truncates `stdout`/`stderr` to `max_output_bytes.max(64)` `[checks.rs:run_external_check]`.
- `run_wasm_check` (`wasm-checks` feature) enables fuel metering with `fuel_limit` and instantiates with an empty `Linker<()>` (no host imports) `[checks.rs:run_wasm_check]`.
- `apply_staged_update_with_check` verifies the Ed25519 signature over `new_bytes` before writing `.new` or renaming the active binary, and rolls back if rename or health check fails `[updater.rs:apply_staged_update_with_check]`. Note: `sha256_hex` is parsed in `SignedUpdateManifest` `[updater.rs:parse_update_manifest]` but is not separately verified in `updater.rs` or `main.rs`.
- `StartupHealthWindow` requires `required_healthy_ticks` (default `3`, clamped `.max(1)`) before deleting the backup binary (`.old` on Windows, `.bak` otherwise) and rolls back on any unhealthy tick while `pending_backup` is true `[updater.rs:StartupHealthWindow::from_exe]`, `[updater.rs:StartupHealthWindow::with_required_ticks]`, `[updater.rs:StartupHealthWindow::record_tick]`, `[updater.rs:backup_binary_path]`.
- `--health-check` exits `Ok(())` immediately before opening the buffer or sinks `[main.rs:main]`.
- `build_sinks` falls back to `NativeGrpcSink` when `sinks.is_empty()` and the `native-grpc` feature is enabled `[main.rs:build_sinks]`.
- In `run_agent_loop`, log tailing and remote config polling are skipped when `self_rss_bytes()` exceeds `max_memory_mb * 1024 * 1024`; remote config polling runs only when `tick_count % 6 == 1 && config.interval_secs < 60`; updates matching `CARGO_PKG_VERSION` are skipped; CPU backoff sleeps up to `5s` when tick elapsed time exceeds the `max_cpu_pct` budget `[main.rs:run_agent_loop]`, `[main.rs:RemoteConfigPoller::try_apply_update]`.

## Side Effects

- Reads environment variables and CLI arguments (`ZENVORA_*`, `ZENVORA_CHECK_PUBLIC_KEY_HEX`, `ZENVORA_UPDATE_PUBLIC_KEY_HEX`, and `ZENVORA_LOCAL_JSON_URLS` under `local-json`) `[lib.rs:AgentConfig::from_env_and_args]`, `[main.rs:RemoteConfigPoller::new]`, `[main.rs:load_check_public_key_from_env]`, `[main.rs:main]`.
- Increments global `TRANSPORT_ERRORS` `AtomicU64` on sink delivery failure `[lib.rs:TRANSPORT_ERRORS]`, `[lib.rs:run_once_multi]`.
- Opens, enqueues to, peeks from, and acknowledges SQLite buffer queues and log offsets `[lib.rs:run_log_tail_once_for]`, `[lib.rs:run_once]`, `[lib.rs:run_once_multi]`, `[main.rs:main]`.
- Spawns subprocesses with piped stdio (`tokio::process::Command`, `std::process::Command`) `[checks.rs:run_external_check]`, `[updater.rs:apply_staged_update]`.
- Reads, writes, renames, and deletes executable, `.new`, `.old`/`.bak`, and `.failed` files on disk `[updater.rs:apply_staged_update_with_check]`, `[updater.rs:rollback_binary]`, `[updater.rs:rollback_if_backup_exists]`, `[updater.rs:cleanup_old_binary]`, `[main.rs:RemoteConfigPoller::try_apply_update]`.
- Opens outbound mTLS gRPC connections for remote config polling and dispatches telemetry through enabled output sinks `[main.rs:RemoteConfigPoller::poll]`, `[main.rs:build_sinks]`, `[lib.rs:run_once_multi]`.
- Prints operational status and security/update diagnostics to stdout (`println!`) `[main.rs:RemoteConfigPoller::poll]`, `[main.rs:RemoteConfigPoller::try_apply_update]`, `[main.rs:main]`, `[main.rs:run_agent_loop]`.
- Registers Ctrl-C signal listener and async timer/sleep calls `[lib.rs:run_loop]`, `[main.rs:run_agent_loop]`.
- Reads `SystemTime::now()` and `Instant::now()` `[lib.rs:now_millis]`, `[lib.rs:run_once_multi]`, `[main.rs:run_agent_loop]`.

## Verification

- Windows: `cd agent; cargo test --workspace`
- Linux/CI: `cd agent && cargo test --workspace`

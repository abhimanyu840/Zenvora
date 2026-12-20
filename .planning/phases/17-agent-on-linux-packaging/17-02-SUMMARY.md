---
phase: 17-agent-on-linux-packaging
plan: 02
subsystem: agent
tags: [rust, sqlite, resilience, ed25519, auto-update, self-observability, mtls]
requires:
  - phase: 17-agent-on-linux-packaging
    provides: 17-01 direct DB sink removal and #![forbid(unsafe_code)] baseline
provides:
  - BoundedSqliteBuffer::open_or_recover with .corrupt.<ts> quarantine and SQLITE_FULL eviction/drop counters
  - SignedUpdateManifest, parse_update_manifest, StartupHealthWindow, and idempotent rollback_if_backup_exists
  - agent.self.* self-observability metrics emitted over :9443 mTLS in run_once_multi
  - RemoteConfigPoller canary update wiring and StartupHealthWindow tick tracking in main.rs
affects: [agent-buffer, agent-core, packaging, fleet-rollout]
tech-stack:
  added: []
  patterns:
    - Lightweight zero-dependency JSON field extraction in updater.rs (no serde_json)
    - Deterministic SQLite ENOSPC / PRAGMA max_page_count and corrupt WAL/DB fault-injection tests
key-files:
  created: []
  modified:
    - agent/crates/agent-buffer/src/lib.rs
    - agent/crates/agent-core/src/updater.rs
    - agent/crates/agent-core/src/lib.rs
    - agent/crates/agent-core/src/main.rs
decisions:
  - Kept parse_update_manifest zero-dependency without serde_json to preserve the <= 7 MiB release binary budget
  - Emitted agent.self.* metrics inside run_once_multi before Envelope encoding while keeping TickReport.collected_samples equal to external MetricsSource sample count
metrics:
  duration: ~5m
  completed_date: 2026-12-19
status: complete
---

# Phase 17 Plan 02: Agent Resilience, Self-Observability & Canary Update Summary

Hardened `agent-buffer` with deterministic SQLite `ENOSPC` / corruption recovery, wired Ed25519-signed canary update manifests with startup health-check rollback in `agent-core`, and added `agent.self.*` mTLS self-observability metrics.

## Tasks Completed

### Task 1: SQLite `ENOSPC` & Corruption Recovery (`agent/crates/agent-buffer/src/lib.rs`)
- Added `BufferStats { queue_depth, drop_count, recovery_count }` and `BoundedSqliteBuffer::stats(&self)`.
- Added `BoundedSqliteBuffer::open_or_recover` running `init_schema` + `PRAGMA quick_check(1)`, quarantining `.db`, `.db-wal`, and `.db-shm` with `.corrupt.<timestamp>` on `SQLITE_CORRUPT`/`SQLITE_NOTADB` or non-`"ok"` quick-check results, reopening a fresh DB, and recording `recovery_count = 1`.
- Handled `rusqlite::ErrorCode::DiskFull` (`SQLITE_FULL` / `ENOSPC`) in `enqueue_for` by evicting the oldest 50% of queued rows, retrying once, and incrementing `drop_count` with non-fatal `Ok(-1)` return if still full.
- Added 3 deterministic fault-injection tests: `recover_from_truncated_db_quarantines_and_reopens`, `recover_from_corrupt_wal_reopens_cleanly`, and `disk_full_simulation_evicts_and_increments_drop_count`.

### Task 2: Ed25519 Canary Auto-Update, Startup Rollback & `agent.self.*` Telemetry
- **`agent/crates/agent-core/src/updater.rs`:** Added `SignedUpdateManifest`, lightweight `parse_update_manifest` (no `serde_json`), `parse_ed25519_public_key_hex`, `decode_hex`, `decode_base64`, `StartupHealthWindow` (default 3 healthy ticks before `cleanup_old_binary`), and idempotent `rollback_if_backup_exists`, plus 4 unit tests.
- **`agent/crates/agent-core/src/lib.rs`:** Added `Instant`-based `tick_duration_ms` and atomic `TRANSPORT_ERRORS` tracking in `run_once_multi`, emitting `agent.self.rss_bytes`, `agent.self.tick_duration_ms`, `agent.self.buffer_queue_depth`, `agent.self.buffer_drop_count`, `agent.self.buffer_recovery_count`, and `agent.self.transport_errors` over the existing `:9443` mTLS `Envelope` stream, plus `self_observability_emits_agent_self_metrics`.
- **`agent/crates/agent-core/src/main.rs`:** Switched `BoundedSqliteBuffer::open` to `open_or_recover`, replaced immediate startup `cleanup_old_binary` with `StartupHealthWindow::from_exe`, and wired `RemoteConfigPoller` to parse and apply signed update manifests via `ZENVORA_UPDATE_PUBLIC_KEY_HEX` and `updater::apply_staged_update`.

## Verification Results

All commands run from `agent/` in PowerShell (`;` chaining):
- `cargo fmt --check`: passed (exit 0)
- `cargo clippy --all-targets -- -D warnings`: passed (exit 0)
- `cargo test -p agent-buffer`: 8 passed, 0 failed
- `cargo test -p agent-core updater`: 7 passed, 0 failed
- `cargo test -p agent-core self_observability`: 1 passed, 0 failed
- `cargo test -p agent-metrics --features local-json`: 8 passed, 0 failed
- `cargo test --workspace`: all passed (`agent-buffer` 8, `agent-core` 13, `agent-logs` 2, `agent-metrics` 5, `agent-transport` 4)

## Deviations from Plan

None — plan executed as specified.

## Self-Check: PASSED

- All modified files exist and compile cleanly with `#![forbid(unsafe_code)]` and zero `unwrap()` in production code.
- Left changes in working tree without running `git add` or `git commit`, and left `STATE.md`, `ROADMAP.md`, and `REQUIREMENTS.md` untouched per orchestrator instructions.

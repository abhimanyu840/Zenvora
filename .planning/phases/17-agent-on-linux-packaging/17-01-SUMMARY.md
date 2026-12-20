---
phase: 17-agent-on-linux-packaging
plan: 01
subsystem: agent
tags: [rust, sec-11, agt-21, agt-22, unsafe-code, security-audit]
requires: []
provides:
  - "Direct DB sinks (`postgres.rs`, `clickhouse.rs`, `dev-lab`, `--unsafe-dev-lab-db-sink`) removed from `agent/`"
  - "`#![cfg_attr(not(windows), forbid(unsafe_code))]` enforced in `agent-metrics` with `// SAFETY:` comments on all Windows FFI blocks"
  - "`docs/security/agent-unsafe-audit.md` documenting first-party lint posture and `agent/Cargo.lock` transitive `unsafe` crates"
affects:
  - agent/crates/agent-transport
  - agent/crates/agent-core
  - agent/crates/agent-metrics
  - docs/security/agent-unsafe-audit.md
tech-stack:
  added: []
  patterns:
    - "Platform-gated `#![cfg_attr(not(windows), forbid(unsafe_code))]` + `#![cfg_attr(windows, deny(unsafe_code))]` in `agent-metrics`"
key-files:
  created:
    - docs/security/agent-unsafe-audit.md
  modified:
    - agent/crates/agent-transport/Cargo.toml
    - agent/crates/agent-transport/src/lib.rs
    - agent/crates/agent-transport/build.rs
    - agent/crates/agent-core/Cargo.toml
    - agent/crates/agent-core/src/lib.rs
    - agent/crates/agent-core/src/main.rs
    - agent/crates/agent-metrics/src/lib.rs
  deleted:
    - agent/crates/agent-transport/src/postgres.rs
    - agent/crates/agent-transport/src/clickhouse.rs
decisions:
  - "Ran `cargo fmt` in `agent/` to resolve pre-existing formatting diffs in `agent-core/src/lib.rs` and `agent-transport/build.rs` so `cargo fmt --check` passes."
metrics:
  tasks: 2
  completed_date: "2026-12-19"
status: complete
---

# Phase 17 Plan 01: Direct DB Sink Removal & `unsafe` Audit Summary

Removed all direct DB sink code (`postgres.rs`, `clickhouse.rs`, `dev-lab`, `--unsafe-dev-lab-db-sink`) from `agent/` (`SEC-11`, `AGT-22`) and enforced `#![forbid(unsafe_code)]` on Linux across `agent/crates/*` with a `Cargo.lock`-grounded transitive `unsafe` audit (`AGT-21`).

## Tasks Completed

### Task 1: Delete direct DB sinks (`postgres.rs`, `clickhouse.rs`, `dev-lab`, `--unsafe-dev-lab-db-sink`) from `agent/`
- Deleted `agent/crates/agent-transport/src/postgres.rs` and `agent/crates/agent-transport/src/clickhouse.rs`.
- Removed `clickhouse-http`, `postgres`, and `dev-lab` feature definitions and module/type exports from `agent/crates/agent-transport/Cargo.toml` and `agent/crates/agent-transport/src/lib.rs`.
- Removed `dev-lab`, `clickhouse-http`, and `postgres` feature forwarding from `agent/crates/agent-core/Cargo.toml`.
- Removed `clickhouse_*`, `postgres_*`, and `unsafe_dev_lab_db_sink` fields, env parsing, and `--unsafe-dev-lab-db-sink` CLI flag from `agent/crates/agent-core/src/lib.rs`.
- Removed `ClickHouseHttp*` / `Postgres*` imports, `"clickhouse-http"` and `"postgres"` `build_sinks` arms, `validate_dev_lab_sinks()`, and its unit test from `agent/crates/agent-core/src/main.rs`.

### Task 2: Enforce `#![forbid(unsafe_code)]` across `agent/crates/*` and write transitive `unsafe` audit
- Updated `agent/crates/agent-metrics/src/lib.rs` to `#![cfg_attr(not(windows), forbid(unsafe_code))]` and `#![cfg_attr(windows, deny(unsafe_code))]`.
- Verified all 4 sibling crates (`agent-buffer`, `agent-core`, `agent-logs`, `agent-transport`) retain `#![forbid(unsafe_code)]` at line 1 of every `.rs` file.
- Added `// SAFETY:` comments on the remaining undocumented `unsafe` call (`wide_ptr_to_string` at `agent/crates/agent-metrics/src/lib.rs`) so all 20 `unsafe { ... }` blocks and 1 `unsafe fn` in `#[cfg(target_os = "windows")] mod platform` have explicit safety invariants.
- Created `docs/security/agent-unsafe-audit.md` documenting first-party lint posture and transitive `unsafe` dependencies (`ring` 0.17.14, `rusqlite` 0.43.0 / `libsqlite3-sys` 0.40.0, `tokio` 1.54.1, `mio` 1.2.5, `socket2` 0.6.5, `libc` 0.2.191, `windows-sys` 0.52.0 / 0.61.2, `rustls` 0.23.48 / `rustls-webpki` 0.103.17, optional `wasmi` 2.0.5) from `agent/Cargo.lock`.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] Pre-existing `cargo fmt --check` diffs in `agent-core/src/lib.rs` and `agent-transport/build.rs`**
- **Found during:** Verification
- **Issue:** `cargo fmt --check` exited with code 1 due to multi-line formatting in `agent/crates/agent-core/src/lib.rs` and `agent/crates/agent-transport/build.rs`.
- **Fix:** Ran `cargo fmt` inside `agent/` and re-ran `cargo fmt --check`.
- **Files modified:** `agent/crates/agent-core/src/lib.rs`, `agent/crates/agent-transport/build.rs`

## Verification

- `Select-String -Path agent\crates\*\Cargo.toml, agent\crates\*\src\*.rs -Pattern "dev-lab|unsafe-dev-lab-db-sink|clickhouse-http|postgres"` → exited 0 with 0 matches.
- `cd agent; cargo fmt --check; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; cargo clippy --all-targets -- -D warnings; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; cargo test --workspace` → exited 0:
  - `cargo fmt --check`: passed
  - `cargo clippy --all-targets -- -D warnings`: passed (0 warnings)
  - `cargo test --workspace`: 24 passed, 0 failed (`agent_buffer`: 5, `agent_core`: 8, `agent_logs`: 2, `agent_metrics`: 5, `agent_transport`: 4).

## Self-Check: PASSED
- `agent/crates/agent-transport/src/postgres.rs`: deleted (verified absent)
- `agent/crates/agent-transport/src/clickhouse.rs`: deleted (verified absent)
- `docs/security/agent-unsafe-audit.md`: created (verified present)
- Workspace fmt, clippy, and unit tests: all passed after final edit.

---
phase: 17-agent-on-linux-packaging
verified: 2026-12-19T18:52:00Z
status: passed
human_approved: true
human_approved_at: 2026-12-20T00:24:24+05:30
score: 11/11 must-haves verified
covered_files:
  - ".github/workflows/ci.yml"
  - ".planning/phases/17-agent-on-linux-packaging/17-01-PLAN.md"
  - ".planning/phases/17-agent-on-linux-packaging/17-01-SUMMARY.md"
  - ".planning/phases/17-agent-on-linux-packaging/17-02-PLAN.md"
  - ".planning/phases/17-agent-on-linux-packaging/17-02-SUMMARY.md"
  - ".planning/phases/17-agent-on-linux-packaging/17-03-PLAN.md"
  - ".planning/phases/17-agent-on-linux-packaging/17-03-SUMMARY.md"
  - ".planning/phases/17-agent-on-linux-packaging/17-04-PLAN.md"
  - ".planning/phases/17-agent-on-linux-packaging/17-04-SUMMARY.md"
  - "agent/crates/agent-buffer/src/lib.rs"
  - "agent/crates/agent-core/Cargo.toml"
  - "agent/crates/agent-core/src/lib.rs"
  - "agent/crates/agent-core/src/main.rs"
  - "agent/crates/agent-core/src/updater.rs"
  - "agent/crates/agent-core/wix/main.wxs"
  - "agent/crates/agent-metrics/src/lib.rs"
  - "agent/crates/agent-transport/Cargo.toml"
  - "agent/crates/agent-transport/src/lib.rs"
  - "api/app/routers/connections.py"
  - "api/tests/test_hosts_u5.py"
  - "deploy/agent/zenvora-agent.service"
  - "docs/security/agent-unsafe-audit.md"
  - "scripts/verify-linux-packages.sh"
  - "storage/postgres/migrations/00026_agent_rollout_rings.sql"
  - "tests/bench/agent-footprint-bench.sh"
  - "tests/bench/compose.bench.yml"
  - "ui/packages/mfe-hosts/src/HostDetailView.test.tsx"
  - "ui/packages/mfe-hosts/src/HostDetailView.tsx"
  - "ui/packages/mfe-hosts/src/HostInventoryView.test.tsx"
  - "ui/packages/mfe-hosts/src/HostInventoryView.tsx"
  - "ui/packages/mfe-hosts/src/hostsApi.ts"
covered_digest: "v4:sha256:a4cf9a7a56e5e0589c57989c1abe27fd284e4fdd16ea20577b43d43cc004a081"
behavior_unverified: 0
overrides_applied: 0
human_verification:
  - test: "[HUMAN REVIEW] 17-02 Ed25519 canary auto-update and startup health-check rollback"
    expected: "Review `agent/crates/agent-core/src/updater.rs` (`SignedUpdateManifest`, `parse_update_manifest`, `verify_update_signature`, `apply_staged_update_with_check`, `StartupHealthWindow`, `rollback_if_backup_exists`) and `agent/crates/agent-core/src/main.rs` (`RemoteConfigPoller::try_apply_update`, `ZENVORA_UPDATE_PUBLIC_KEY_HEX`) to confirm signature verification, atomic swap, and rollback invariants meet `AGENTS.md` security gate."
    why_human: "`AGENTS.md` mandates human security review before merge for agent update/check signing."
  - test: "[HUMAN REVIEW] 17-04 Postgres FORCE RLS migration & admin-RBAC fleet rollout endpoints"
    expected: "Review `storage/postgres/migrations/00026_agent_rollout_rings.sql` (`FORCE ROW LEVEL SECURITY`, `tenant_isolation` policy on `agent_rollout_policies`) and `api/app/routers/connections.py` (`PATCH /agents/{host_id}/ring`, `GET/PUT /agents/rollout-policy`, `POST /agents/rollout-promote`, `require_role(\"admin\")`, `audit.log`) to confirm multi-tenant RLS and RBAC isolation."
    why_human: "`AGENTS.md` mandates human security review before merge for RBAC/RLS tenancy."
  - test: "Linux-only CI packaging, footprint, and competitor benchmark execution"
    expected: "Run `.github/workflows/ci.yml` jobs `rust-linux-packaging` (`x86_64-unknown-linux-musl` + `aarch64-unknown-linux-musl` + `glibc`, `cargo-deb`, `cargo-generate-rpm`, `scripts/verify-linux-packages.sh`, `scripts/check-agent-footprint.sh`), `rust-windows-msi` (`cargo wix`), and `tests/bench/agent-footprint-bench.sh` on a Linux Docker/Podman host."
    why_human: "Linux `musl`/`glibc` cross-builds, `.deb`/`.rpm` container smoke tests, and Linux `/proc/<pid>/status` container benchmarks cannot execute natively on Windows."
---

# Phase 17: Agent on Linux & Packaging Verification Report

**Phase Goal:** Deliver production-ready Linux and Windows packaging, multi-architecture (`x86_64` + `aarch64`) static `musl` & `glibc` verification, reproducible Linux RSS/CPU competitor benchmarks, hard CI footprint gates (`<= 7 MiB` binary, `<= 10 MiB` idle RSS), canary auto-update with automatic health-check rollback, SQLite disk-full/corruption resilience, agent self-observability over mTLS, fleet rollout ring API/UI integration, `#![forbid(unsafe_code)]` + transitive `unsafe` audit, and complete removal of direct DB sinks from `agent/` (`AGT-10..22`, `D-01..11`).
**Verified:** 2026-12-19T18:52:00Z
**Status:** human_needed
**Re-verification:** No — initial verification

## Goal Achievement

### Observable Truths

| # | Truth | Status | Evidence |
|---|-------|--------|----------|
| 1 | Direct DB sinks (`postgres.rs`, `clickhouse.rs`), `dev-lab`, and `--unsafe-dev-lab-db-sink` are deleted from `agent/` (`AGT-22`, `D-04`) | ✓ VERIFIED | `Test-Path` on `postgres.rs` and `clickhouse.rs` both `False`; `Select-String` for `dev-lab\|unsafe-dev-lab-db-sink\|clickhouse-http\|postgres` across `agent\crates\*\Cargo.toml` and `src\*.rs` returned `0 matches`; `cargo clippy --all-targets -- -D warnings` & `cargo test --workspace` passed |
| 2 | `#![forbid(unsafe_code)]` enforced on Linux across `agent/crates/*` + `docs/security/agent-unsafe-audit.md` (`AGT-21`, `D-05`) | ✓ VERIFIED | `agent/crates/agent-metrics/src/lib.rs:1-2` enforces `#![cfg_attr(not(windows), forbid(unsafe_code))]`; sibling crates enforce `#![forbid(unsafe_code)]`; `docs/security/agent-unsafe-audit.md` (53 lines) inventories first-party FFI and `agent/Cargo.lock` transitive crates (`ring`, `rusqlite`/`libsqlite3-sys`, `tokio`, `mio`/`socket2`/`libc`, `windows-sys`, `rustls`, `wasmi`) |
| 3 | Ed25519-signed canary update manifests trigger atomic swap with `.bak`/`.old` backup and startup health-check rollback (`AGT-15`, `[HUMAN REVIEW]`, `D-06`) | ✓ VERIFIED | `agent/crates/agent-core/src/updater.rs:43-92, 228-371` & `main.rs:55-58, 81-148, 289-291, 391-395`; 7/7 `updater::tests::*` passed (`[HUMAN REVIEW]` required per `AGENTS.md`) |
| 4 | Agent emits `agent.self.*` self-observability metrics over `:9443` mTLS with zero extra listening ports (`AGT-18`, `D-07`) | ✓ VERIFIED | `agent/crates/agent-core/src/lib.rs:480-558` emits `agent.self.{rss_bytes,tick_duration_ms,buffer_queue_depth,buffer_drop_count,buffer_recovery_count,transport_errors}` into `Envelope`; `self_observability_emits_agent_self_metrics` passed |
| 5 | `agent-buffer` passes deterministic SQLite `ENOSPC`, corrupt WAL, and truncated DB recovery tests; `local-json` caps preserved (`AGT-17`, `AGT-20`, `D-11`) | ✓ VERIFIED | `agent/crates/agent-buffer/src/lib.rs:106-135, 162-208`; `agent_buffer` 8/8 tests passed (including 3 fault-injection tests); `agent-metrics --features local-json` 8/8 tests passed |
| 6 | Static `musl` (`x86_64`, `aarch64`) + `glibc` `.deb`/`.rpm`/`.tar.gz` packaging & container smoke test (`AGT-10`, `AGT-12`, `D-01`) | ✓ VERIFIED | `agent/crates/agent-core/Cargo.toml:8-26` (`[package.metadata.deb]`, `[package.metadata.generate-rpm]`), `.github/workflows/ci.yml:182-234`, `scripts/verify-linux-packages.sh` (`bash -n` exit 0); live Linux container execution deferred to Linux CI runner |
| 7 | Hardened unprivileged `systemd` unit `deploy/agent/zenvora-agent.service` (`AGT-10`, `D-02`) | ✓ VERIFIED | `deploy/agent/zenvora-agent.service:9-44` sets `User=zenvora-agent`, `NoNewPrivileges=true`, `ProtectSystem=strict`, `ReadOnlyPaths=/etc/zenvora`, `ReadWritePaths=/var/lib/zenvora`, `CapabilityBoundingSet=`, `ProcSubset=all` |
| 8 | Windows WiX v4 MSI definition (`agent/crates/agent-core/wix/main.wxs`) with optional CI Authenticode signing (`AGT-11`, `D-03`) | ✓ VERIFIED | `agent/crates/agent-core/wix/main.wxs:1-46` (`http://wixtoolset.org/schemas/v4/wxs`, `ServiceInstall`, `ServiceControl`); `.github/workflows/ci.yml:235-282` (`cargo wix`, `HAS_SIGN_CERT` gate) |
| 9 | Reproducible containerized Linux RSS/CPU benchmark harness comparing Zenvora vs 4 competitors (`AGT-13`, `AGT-14`, `D-09`) | ✓ VERIFIED | `tests/bench/compose.bench.yml:1-88` (5 agents at 10s scrape) + `tests/bench/agent-footprint-bench.sh:1-124` (`bash -n` exit 0, YAML valid); live benchmark execution awaits Linux Docker/Podman host |
| 10 | CI hard-fail footprint gates (`<= 7 MiB` binary, `<= 10 MiB` idle RSS) on Linux & Windows + `local-json` gate (`AGT-16`, `AGT-20`, `D-10`) | ✓ VERIFIED | `.github/workflows/ci.yml:168-180, 217-223`; local `scripts\check-agent-footprint.ps1` passed: release binary `2.82 MB` (`2,953,728 B <= 7,340,032 B`), idle `WorkingSet64: 7.95 MB` (`8,335,360 B <= 10,485,760 B`) |
| 11 | Fleet rollout rings (`canary`, `stable`, `pinned`) & canary policy in Postgres RLS, FastAPI admin RBAC, and `mfe-hosts` UI (`AGT-19`, `[HUMAN REVIEW]`, `D-08`) | ✓ VERIFIED | `storage/postgres/migrations/00026_agent_rollout_rings.sql:1-30` (`FORCE ROW LEVEL SECURITY`), `api/app/routers/connections.py:1019-1200, 2336-2425` (`require_role("admin")`, `audit.log`), `pytest` 13/13, `ruff` 0 issues, `ui` lint + Vitest 16/16 (`[HUMAN REVIEW]` required per `AGENTS.md`) |

**Score:** 11/11 must-haves verified (automated Windows checks passed; `[HUMAN REVIEW]` and Linux-only CI execution remain)

### Required Artifacts

| Artifact | Expected | Status | Details |
|---|---|---|---|
| `agent/crates/agent-transport/Cargo.toml` | No `dev-lab`, `clickhouse-http`, `postgres` | ✓ VERIFIED | 44 lines; only `native-grpc`, `file`, `syslog`, `http`, `otlp`, `prom-remote-write`, `kafka` |
| `agent/crates/agent-transport/src/postgres.rs` & `clickhouse.rs` | Deleted | ✓ VERIFIED | Both absent (`Test-Path` = `False`) |
| `agent/crates/agent-metrics/src/lib.rs` | `cfg_attr(not(windows), forbid(unsafe_code))` | ✓ VERIFIED | Lines 1-2; `// SAFETY:` comments on Win32 FFI |
| `docs/security/agent-unsafe-audit.md` | Transitive `unsafe` audit for `Cargo.lock` | ✓ VERIFIED | 53 lines; covers first-party + 7 transitive crate families |
| `agent/crates/agent-buffer/src/lib.rs` | `open_or_recover`, `stats`, `DiskFull` eviction | ✓ VERIFIED | Lines 106-208; 3 fault-injection tests pass |
| `agent/crates/agent-core/src/updater.rs` | `SignedUpdateManifest`, `StartupHealthWindow`, rollback | ✓ VERIFIED | Lines 43-371; 7 unit tests pass (`[HUMAN REVIEW]`) |
| `agent/crates/agent-core/src/lib.rs` & `main.rs` | `agent.self.*` mTLS telemetry & poller/window wiring | ✓ VERIFIED | `lib.rs:480-558`, `main.rs:55-148, 289-311, 391-395` |
| `deploy/agent/zenvora-agent.service` | Hardened unprivileged systemd unit | ✓ VERIFIED | 52 lines; `zenvora-agent`, `NoNewPrivileges=true`, `ProcSubset=all` |
| `agent/crates/agent-core/Cargo.toml` & `wix/main.wxs` | `.deb`/`.rpm` metadata & WiX v4 MSI | ✓ VERIFIED | `Cargo.toml:8-26`, `wix/main.wxs:1-46` |
| `scripts/verify-linux-packages.sh` | Multi-distro `.deb`/`.rpm`/`.tar.gz` smoke test | ✓ VERIFIED | 72 lines; `bash -n` exit 0 |
| `tests/bench/compose.bench.yml` & `agent-footprint-bench.sh` | 5-agent Linux RSS/CPU benchmark harness | ✓ VERIFIED | 88 lines YAML + 124 lines bash; YAML + `bash -n` pass |
| `.github/workflows/ci.yml` | Footprint gates, `musl`/`glibc` packaging, WiX MSI | ✓ VERIFIED | Lines 148-282; valid YAML |
| `storage/postgres/migrations/00026_agent_rollout_rings.sql` | `rollout_ring` + `agent_rollout_policies` + `FORCE RLS` | ✓ VERIFIED | 30 lines (`[HUMAN REVIEW]`) |
| `api/app/routers/connections.py` & `api/tests/test_hosts_u5.py` | 4 rollout endpoints + RBAC/audit tests | ✓ VERIFIED | `connections.py:1019-1200, 2336-2425`; 13/13 pytest pass (`[HUMAN REVIEW]`) |
| `ui/packages/mfe-hosts/src/*` | `RolloutRing` API, `HostInventoryView`, `HostDetailView` | ✓ VERIFIED | `hostsApi.ts`, `HostInventoryView.tsx`, `HostDetailView.tsx`; 16/16 Vitest pass |

### Key Link Verification

| From | To | Via | Status | Details |
|---|---|---|---|---|
| `agent-core/Cargo.toml` | `agent-transport/Cargo.toml` | Feature forwarding without DB sinks | ✓ WIRED | Only `native-grpc`, `file`, `syslog`, `http`, `otlp`, `prom-remote-write`, `kafka` |
| `agent-core/src/main.rs` | `agent-core/src/updater.rs` | `RemoteConfigPoller::poll` -> `try_apply_update` & `StartupHealthWindow` | ✓ WIRED | `main.rs:82-84, 134, 291, 392` |
| `agent-core/src/lib.rs` | `agent-buffer/src/lib.rs` | `buffer.stats()` -> `agent.self.*` | ✓ WIRED | `lib.rs:498-531` |
| `agent-core/Cargo.toml` | `deploy/agent/zenvora-agent.service` | `[package.metadata.deb]` & `[package.metadata.generate-rpm]` | ✓ WIRED | `Cargo.toml:18, 25` |
| `.github/workflows/ci.yml` | `scripts/check-agent-footprint.{sh,ps1}` | `rust` matrix job | ✓ WIRED | `ci.yml:173-180` |
| `ui/packages/mfe-hosts/src/HostDetailView.tsx` | `api/app/routers/connections.py` | `PATCH /api/v1/connections/agents/{host_id}/ring` | ✓ WIRED | `hostsApi.ts:321-334`, `HostDetailView.tsx:448` |
| `api/app/routers/connections.py` | `00026_agent_rollout_rings.sql` | `agent_rollout_policies` & `agent_enrollment_tokens.rollout_ring` under RLS | ✓ WIRED | `connections.py:1032, 1070, 1107, 1155, 1172, 1182` |

### Behavioral Spot-Checks (Freshly Executed on Windows)

| Check | Command | Result | Status |
|---|---|---|---|
| Rust fmt, clippy, workspace + `local-json` | `cd agent; cargo fmt --check; cargo clippy --all-targets -- -D warnings; cargo test --workspace; cargo test -p agent-metrics --features local-json` | 0 warnings; workspace 32/32 passed (`agent-buffer` 8, `agent-core` 13, `agent-logs` 2, `agent-metrics` 5, `agent-transport` 4); `local-json` 8/8 passed | ✓ PASS |
| Direct DB sink removal | `Select-String -Path agent\crates\*\Cargo.toml, agent\crates\*\src\*.rs -Pattern "dev-lab\|unsafe-dev-lab-db-sink\|clickhouse-http\|postgres"` + `Test-Path` | `0 matches`; `postgres.rs` `False`, `clickhouse.rs` `False` | ✓ PASS |
| Python ruff + pytest | `$env:PYTHONPATH = ".;api"; api\.venv\Scripts\python.exe -m ruff check api/app/routers/connections.py api/tests/test_hosts_u5.py; pytest api/tests/test_hosts_u5.py -v` | `All checks passed!`; `13 passed` in 4.10s | ✓ PASS |
| UI lint + Vitest | `npm --prefix ui run lint; npm --prefix ui test -- packages/mfe-hosts/src/HostInventoryView.test.tsx packages/mfe-hosts/src/HostDetailView.test.tsx` | `tsc --noEmit` + `lint-i18n-content.mjs` passed; 2 test files, `16 passed` (`HostDetailView`: 5, `HostInventoryView`: 11) | ✓ PASS |
| Shell syntax, YAML, Windows footprint | `bash.exe -n scripts/verify-linux-packages.sh`; `bash.exe -n tests/bench/agent-footprint-bench.sh`; Python `yaml.safe_load`; `scripts\check-agent-footprint.ps1` | Exit 0; binary `2.82 MB <= 7.00 MB`, idle `WorkingSet64` `7.95 MB <= 10.00 MB` | ✓ PASS |
| Debt markers scan | `Select-String` for `\b(TBD\|FIXME\|XXX)\b` across Phase 17 files | 0 matches | ✓ PASS |

### Requirements Coverage

| Requirement | Source Plan | Status | Evidence |
|---|---|---|---|
| `AGT-10` | `17-03` | ✓ SATISFIED (Linux CI runtime pending) | `zenvora-agent.service`, `Cargo.toml` deb/rpm metadata, `verify-linux-packages.sh`, `ci.yml` |
| `AGT-11` | `17-03` | ✓ SATISFIED (CI MSI build pending) | `agent/crates/agent-core/wix/main.wxs`, `ci.yml` `rust-windows-msi` |
| `AGT-12` | `17-03` | ✓ SATISFIED (Linux CI runtime pending) | `ci.yml` `x86_64-unknown-linux-musl`, `aarch64-unknown-linux-musl`, `glibc`, `verify-linux-packages.sh` |
| `AGT-13` | `17-03` | ✓ SATISFIED (Linux host bench pending) | `tests/bench/compose.bench.yml`, `tests/bench/agent-footprint-bench.sh` |
| `AGT-14` | `17-03` | ✓ SATISFIED (Linux host bench pending) | `tests/bench/agent-footprint-bench.sh` (30s RSS/CPU sampling across 5 agents) |
| `AGT-15` | `17-02` | ✓ SATISFIED (`[HUMAN REVIEW]`) | `updater.rs` + `main.rs`; 7/7 `updater` tests pass |
| `AGT-16` | `17-03` | ✓ SATISFIED | `check-agent-footprint.ps1` passes (`2.82 MB` / `7.95 MB`); `ci.yml` gates Linux + Windows |
| `AGT-17` | `17-02` | ✓ SATISFIED | `agent-buffer/src/lib.rs` `open_or_recover` + `DiskFull`; 8/8 tests pass |
| `AGT-18` | `17-02` | ✓ SATISFIED | `agent-core/src/lib.rs` `agent.self.*` over mTLS; `self_observability` test passes |
| `AGT-19` | `17-04` | ✓ SATISFIED (`[HUMAN REVIEW]`) | `00026_agent_rollout_rings.sql`, `connections.py`, `mfe-hosts`; 13 pytest + 16 Vitest pass |
| `AGT-20` | `17-02`, `17-03` | ✓ SATISFIED | `agent-metrics --features local-json` 8/8 pass; wired in `ci.yml` |
| `AGT-21` | `17-01` | ✓ SATISFIED | `#![forbid(unsafe_code)]` on Linux + `docs/security/agent-unsafe-audit.md` |
| `AGT-22` | `17-01` | ✓ SATISFIED | `postgres.rs`, `clickhouse.rs`, `dev-lab`, `--unsafe-dev-lab-db-sink` deleted (0 matches) |

### Anti-Patterns Found

None. Zero `TBD`/`FIXME`/`XXX` markers, zero `unwrap()` in new production Rust code, and zero stub implementations in Phase 17 files.

### Human Verification & Approval

**Approved by user (`approve`) on `2026-12-20T00:24:24+05:30`.**

Reviewed & acknowledged items:

1. **`[HUMAN REVIEW]` `17-02` Ed25519 Canary Update & Rollback (`AGENTS.md` security gate):**
   Review [updater.rs](file:///c:/Users/abhim/code_playground/Zenvora/agent/crates/agent-core/src/updater.rs) and [main.rs](file:///c:/Users/abhim/code_playground/Zenvora/agent/crates/agent-core/src/main.rs) for signature verification (`UnparsedPublicKey` + `ED25519`), atomic `.new` -> `.bak`/`.old` swap, and `StartupHealthWindow` rollback invariants.
2. **`[HUMAN REVIEW]` `17-04` Postgres `FORCE RLS` & Admin RBAC (`AGENTS.md` security gate):**
   Review [00026_agent_rollout_rings.sql](file:///c:/Users/abhim/code_playground/Zenvora/storage/postgres/migrations/00026_agent_rollout_rings.sql) and [connections.py](file:///c:/Users/abhim/code_playground/Zenvora/api/app/routers/connections.py#L1019-L1200) for `FORCE ROW LEVEL SECURITY` tenant isolation and `require_role("admin")` + `audit.log` coverage on `PATCH /agents/{host_id}/ring`, `PUT /agents/rollout-policy`, and `POST /agents/rollout-promote`.
3. **Linux-Only CI & Container Execution (Cannot Run Natively on Windows):**
   - `.github/workflows/ci.yml` `rust-linux-packaging` (`x86_64-unknown-linux-musl`, `aarch64-unknown-linux-musl`, `glibc`, `cargo-deb`, `cargo-generate-rpm`, `scripts/verify-linux-packages.sh`, `scripts/check-agent-footprint.sh`)
   - `.github/workflows/ci.yml` `rust-windows-msi` (`cargo wix`)
   - `tests/bench/agent-footprint-bench.sh` (live 5-agent Linux RSS/CPU comparison on a Linux Docker/Podman host)

---

_Verified: 2026-12-19T18:52:00Z_
_Verifier: the agent (gsd-verifier)_

---

## Stabilization Closeout Freshness Note (`2026-12-22`, Plan `54-07`)

- **Frontmatter-vs-body contradiction flagged (no approval forged, history preserved):** YAML frontmatter records `status: passed` / `human_approved: true` (`human_approved_at: 2026-12-20T00:24:24+05:30`), while the report body line `59` states `**Status:** human_needed` and `human_verification` still lists `17-02`, `17-04` `[HUMAN REVIEW]` items and Linux-only CI packaging/benchmark gates. Per `AGENTS.md` and `docs/validation/real-server-validation-register.md` (#7), Linux `musl`/`glibc`/ARM64 packaging, WiX MSI, and competitor benchmarks remain `DEFERRED_TO_REAL_SERVER_VALIDATION`.
- **Dirty/closeout intersection:** `ui/packages/mfe-hosts/src/HostDetailView.tsx` (removed 2 duplicate `<TagEditorBar>`/`<ActivityFeedPanel>` blocks; verified by `41-VERIFICATION.md` `HostDetailView.test.tsx` `5/5` and Plan `54-06` `npm --prefix ui run lint` exit `0`).
- **`covered_digest` recomputed (`gsd-tools.cjs query verification.fingerprint`, exit `0`, `31` files):**
  - Previous: `v4:sha256:cc7f9b33de41f02318390839a9de1fa2cc87a72a1958429cf39d0c3903ee4958`
  - Current: `v4:sha256:a4cf9a7a56e5e0589c57989c1abe27fd284e4fdd16ea20577b43d43cc004a081`

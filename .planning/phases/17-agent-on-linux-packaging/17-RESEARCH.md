# Phase 17: Agent on Linux & Packaging - Research

**Researched:** 2026-12-18
**Domain:** Rust host agent multi-arch Linux (`musl`/`glibc`) & Windows MSI packaging, `systemd` hardening, containerized benchmarks, CI footprint gates, Ed25519 canary auto-update/rollback, SQLite fault-injection resilience, mTLS self-observability, and fleet rollout ring API/UI
**Confidence:** HIGH

## Summary

Phase 17 hardens and packages the Zenvora Rust host agent (`agent/`) for production Linux (`x86_64` + `aarch64` static `musl` and `glibc`) and Windows (`x86_64` WiX v4 MSI) deployment while enforcing strict security and footprint invariants (`AGT-10..22`).

Codebase inspection reveals that substantial foundations already exist:
- `agent/crates/agent-core/src/updater.rs` already implements Ed25519 signature verification via `ring` (`verify_update_signature`), atomic `.new` -> `.bak`/`.old` binary swap (`apply_staged_update_with_check`), and rollback on failed `--health-check` (`rollback_binary`), but it is not yet wired into `RemoteConfigPoller` (`agent/crates/agent-core/src/main.rs:37-88`) for signed canary manifest polling and startup health-check window tracking.
- `scripts/check-agent-footprint.ps1` and `scripts/check-agent-footprint.sh` already enforce the `<= 7 MiB` (`7,340,032` bytes) binary and `<= 10 MiB` (`10,485,760` bytes) idle RSS limits locally (verified on Windows at `2.74 MB` binary / `7.81 MB` idle `WorkingSet64`), but `.github/workflows/ci.yml:164-179` only checks binary size — not idle RSS.
- `agent/crates/agent-metrics/src/lib.rs:1` uses `#![deny(unsafe_code)]` with `#![allow(unsafe_code)]` at line `54` for 21 Win32 FFI calls (`windows-sys`), whereas its Linux implementation (`lines 526-972`) uses 100% safe `/proc/*` reads. All other four crates (`agent-buffer`, `agent-core`, `agent-logs`, `agent-transport`) already enforce `#![forbid(unsafe_code)]`.
- Direct DB sinks (`postgres.rs`, `clickhouse.rs`, `dev-lab` feature, `--unsafe-dev-lab-db-sink`) are isolated to `agent/crates/agent-transport` and `agent/crates/agent-core` (zero references in `scripts/` or `.github/`), and `agent/Cargo.lock` contains no `postgres` or `clickhouse` crates because those sinks were hand-rolled.
- `api/app/routers/connections.py` and `ui/packages/mfe-hosts/src/` already implement enrolled agent listing (`GET /api/v1/connections/agents`) and per-host update intent (`POST /api/v1/connections/agents/{host_id}/update`), backed by `agent_enrollment_tokens` in `storage/postgres/migrations/00007_saas_connections.sql` and `00010_host_maintenance_and_metadata.sql`.

**Primary recommendation:** Execute Phase 17 in three coordinated tracks: (1) Agent hardening & resilience (`D-04` direct DB sink deletion, `D-05` `#![forbid(unsafe_code)]` + transitive audit, `D-11` SQLite `ENOSPC`/corruption recovery, `D-07` mTLS self-observability, `D-06` canary auto-update/rollback wiring); (2) Packaging, benchmarks & CI gates (`D-01`/`D-02` `x86_64`+`aarch64` `musl` `.deb`/`.rpm`/`.tar.gz` + hardened `zenvora-agent.service`, `D-03` WiX v4 MSI, `D-09` containerized Linux benchmark harness, `D-10` CI binary+RSS footprint gates); and (3) Fleet rollout rings (`D-08` migration `00026_agent_rollout_rings.sql`, `api/` rollout endpoints, and `mfe-hosts` UI controls).

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions
### Linux & ARM64 Packaging / Systemd (`AGT-10`, `AGT-11`, `AGT-12`)
- **D-01:** Build static `musl` binaries for both `x86_64-unknown-linux-musl` and `aarch64-unknown-linux-musl` to produce universal `.deb`, `.rpm`, and `.tar.gz` packages, plus `glibc` CI verification across Linux distros.
- **D-02:** Package a hardened `systemd` unit running as a dedicated unprivileged `zenvora-agent` user (`NoNewPrivileges=true`, `ReadOnlyPaths`, minimal capabilities only if required for `/proc` or log reads).
- **D-03:** Windows MSI packaging uses WiX v4 / `cargo-wix` MSI definition built in CI, with Authenticode signing gated behind an optional CI certificate secret (unsigned/test-skipped in PRs, real cert on release tags).

### Direct DB Sinks Removal & `unsafe` Audit (`SEC-11`, `SEC-12`, ROADMAP)
- **D-04:** Delete `postgres.rs`, `clickhouse.rs`, the `dev-lab` feature, and `--unsafe-dev-lab-db-sink` completely from `agent/` so the agent talks exclusively to `gateway/` over mTLS (`:9443`) — **Reversibility:** `costly` — removes all direct DB sink code and CLI flags from `agent/` workspace.
- **D-05:** Enforce `#![forbid(unsafe_code)]` across all crates in `agent/crates/*` and audit/document any `unsafe` usage in transitive dependencies (`the agent's Discretion` on exact CI tooling such as `cargo-geiger` or `cargo audit` + `Cargo.lock` review).

### Canary Auto-Update, Rollback & Fleet Scope (`AGT-15`, `AGT-18`, `AGT-19`)
- **D-06:** Canary auto-update verifies Ed25519-signed update manifests, performs an atomic binary swap with `.bak` backup, and runs a startup health-check window that automatically rolls back to `.bak` on crash or unhealthy exit.
- **D-07:** Agent self-observability metrics (RSS, CPU, SQLite buffer queue depth, drop count, transport errors) are emitted over the existing mTLS gateway telemetry stream with zero extra open listening ports.
- **D-08:** Fleet management (`AGT-19`) adds backend rollout ring (`canary` / `stable` / `pinned`) and canary policy endpoints in `api/` and wires them into the existing `mfe-hosts` views (no new MFE).

### Linux Benchmarks, Resilience & CI Footprint Gate (`AGT-13`, `AGT-14`, `AGT-16`, `AGT-17`)
- **D-09:** Provide a reproducible Linux benchmark harness (containerized via Docker/Podman + script) comparing Zenvora agent RSS and CPU against OTel Collector Contrib, Vector, Telegraf, and Prometheus `node_exporter` under identical host scrape load.
- **D-10:** Enforce a hard-fail CI footprint gate on both Linux (`x86_64` musl & `aarch64`) and Windows whenever the release binary exceeds `7 MiB` or idle RSS exceeds `10 MiB`.
- **D-11:** Add deterministic SQLite fault-injection tests (`ENOSPC`, corrupt WAL, truncated DB recovery) in `agent-buffer` CI with documented recovery guarantees.

### the agent's Discretion
- Exact transitive `unsafe` audit tooling (`cargo-geiger` or dependency inspection script) and documentation format.
- Specific Linux distro containers in the CI verification matrix (e.g., Debian/Ubuntu, RHEL/Rocky/Alma, Alpine musl).

### Deferred Ideas (OUT OF SCOPE)
None — discussion stayed within Phase 17 scope (`AGT-10..22`).
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| AGT-10 | `.deb`/`.rpm`/tarball + hardened `systemd` unit (`zenvora-agent`) | `cargo-deb` + `cargo-generate-rpm` + `.tar.gz` from `musl` targets; `deploy/storage-collector/zenvora-site-collector.service` provides the hardened systemd unit template |
| AGT-11 | Windows MSI (`WiX v4` / `cargo-wix`) + optional CI Authenticode signing | `dotnet tool install --global wix` + `cargo-wix` + `main.wxs` (`xmlns="http://wixtoolset.org/schemas/v4/wxs"`); `signtool.exe` gated on CI secret |
| AGT-12 | Real Linux distro/`musl`/`ARM64`/`glibc` testing | Matrix builds on `ubuntu-latest` (`x86_64-unknown-linux-musl` & `gnu`) and `ubuntu-24.04-arm` (`aarch64-unknown-linux-musl` & `gnu`) + container smoke checks (Debian, Rocky/Alma, Alpine) |
| AGT-13 | Linux RSS/CPU benchmarks | Containerized harness measuring `/proc/<pid>/status` `VmRSS` and CPU% under 10s host scrape load (`tests/bench/`) |
| AGT-14 | Reproducible competitor comparison | Compose/script comparing `agent-core` vs `otelcol-contrib`, `vector`, `telegraf`, and `node_exporter` under identical host scrape load |
| AGT-15 | Canary auto-update + rollback | Extend `agent/crates/agent-core/src/updater.rs` + `RemoteConfigPoller` (`main.rs:37-88`) with signed manifest verification, `.bak` swap, and startup health-check window |
| AGT-16 | CI footprint gate `<= 7 MB` binary / `<= 10 MB` idle RSS | Extend `.github/workflows/ci.yml:164-179` to run `scripts/check-agent-footprint.sh` (Linux `x86_64` + `aarch64`) and `scripts/check-agent-footprint.ps1` (Windows) |
| AGT-17 | Disk-full (`ENOSPC`)/corrupt-SQLite buffer tests | Add `open_or_recover` + `SQLITE_FULL` eviction/drop handling + fault-injection tests in `agent/crates/agent-buffer/src/lib.rs` |
| AGT-18 | Agent self-observability over mTLS | Emit `agent.self.*` samples (`rss_bytes`, `cpu_pct`, `buffer_queue_depth`, `buffer_drop_count`, `buffer_recovery_count`, `transport_errors`) via `Envelope` over `:9443` |
| AGT-19 | Fleet management UI/API (`canary`/`stable`/`pinned` rollout rings) | Migration `00026_agent_rollout_rings.sql` + `api/app/routers/connections.py` ring/policy endpoints + `ui/packages/mfe-hosts/src/` integration |
| AGT-20 | `local-json` limits (`127.0.0.1`, `<= 1 MiB`, bounded depth) | Already enforced in `agent/crates/agent-metrics/src/local_json.rs:10-12,44-48`; preserve and gate in CI |
| AGT-21 | `#![forbid(unsafe_code)]` across `agent/crates/*` + transitive `unsafe` audit | 4/5 crates already enforce `#![forbid(unsafe_code)]`; `agent-metrics/src/lib.rs:1` uses `#![deny(unsafe_code)]` due to 21 Win32 FFI calls (`lines 54-522`) while Linux (`lines 526-972`) is 100% safe |
| AGT-22 | Complete deletion of direct DB sinks (`SEC-11`, `SEC-12`) | Delete `postgres.rs`, `clickhouse.rs`, `dev-lab` feature, `--unsafe-dev-lab-db-sink`, and `validate_dev_lab_sinks` from `agent-transport` and `agent-core` |
</phase_requirements>

## Project Constraints (from AGENTS.md)

- **Agent isolation (`SEC-11`):** Agents talk ONLY to `gateway/` over mTLS (`:9443`); never embed DB credentials or release DB drivers in `agent/`.
- **Bounded resources:** All buffers, queues, retries, and `local-json` bodies (`<= 1 MiB`) are hard-capped.
- **Signed execution (`SEC-15`):** Server-pushed exec/WASM checks and updates require Ed25519 signature verification (`ring`); unsigned manifests never execute.
- **Rust agent discipline:** `[profile.release]` uses `opt-level = "z"`, `lto = true`, `codegen-units = 1`, `panic = "abort"`, `strip = true` (`agent/Cargo.toml:11-16`); `#![forbid(unsafe_code)]`; no `unwrap()` in production code.
- **Multi-tenancy everywhere:** Every new Postgres table (`agent_rollout_policies`) and API endpoint enforces `tenant_id` with `FORCE ROW LEVEL SECURITY`.
- **Security human-review gate:** Update/check signing, agent enrollment/rollout endpoints, and RBAC/RLS migrations require `[HUMAN REVIEW]` before merge.
- **Honest reporting:** Never claim scale, benchmark, or test results that were not run end to end; always report failures and skipped checks.

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| Metric/log collection, SQLite buffering, self-observability, Ed25519 update/rollback | Rust Host Agent (`agent/`) | — | Runs on target Linux/Windows hosts with `< 7 MiB` binary and `< 10 MiB` RSS; talks exclusively to `:9443` |
| Config/manifest delivery & telemetry ingestion | Go Ingestion Gateway (`gateway/`) | Control Plane (`api/`) | Terminates mTLS `:9443` (`PullConfig` + `IngestBatch`) so agents never reach Postgres/ClickHouse |
| Rollout ring state, canary policies, audit log | Control Plane (`api/` + Postgres RLS) | — | Enforces `tenant_id` RLS, admin RBAC, and immutable `audit_logs` for fleet ring changes |
| Fleet rollout ring & canary management UX | Frontend UI (`ui/packages/mfe-hosts/`) | — | Extends existing Servers & Devices / Agent Management views (`D-08`, no new MFE) |
| Packaging, systemd, MSI, benchmarks, CI gates | Build & CI (`deploy/agent/`, `scripts/`, `.github/workflows/`) | — | Produces `.deb`/`.rpm`/`.tar.gz`/`.msi` and enforces binary/RSS/distro/resilience gates |

## Standard Stack

### Core (Existing — Zero New Runtime Agent Dependencies)
| Library / Tool | Version | Purpose | Why Standard |
|----------------|---------|---------|--------------|
| `ring` | `0.17.14` [VERIFIED: agent/crates/agent-core/Cargo.toml:28] | Ed25519 signature verification for updates & checks | Already in `agent-core` and `agent-transport`; pure-Rust/assembly, no OpenSSL |
| `rusqlite` (`bundled`) | `0.43.0` [VERIFIED: agent/crates/agent-buffer/Cargo.toml:7] | Bounded WAL SQLite queue & log offset store | Already in `agent-buffer`; static C SQLite avoids distro `libsqlite3` version skew |
| `tokio` | `1.54.1` [VERIFIED: agent/crates/agent-core/Cargo.toml:29] | `current_thread` async runtime | Minimal thread/memory footprint (`<= 10 MiB` RSS) |

### CI & Packaging Tooling (Build-Time Only)
| Tool | Purpose | When to Use |
|------|---------|-------------|
| `cargo-deb` [ASSUMED] | Build `.deb` from `Cargo.toml` `[package.metadata.deb]` | Linux CI packaging (`x86_64` & `aarch64` `musl` targets) |
| `cargo-generate-rpm` [ASSUMED] | Build `.rpm` from `Cargo.toml` `[package.metadata.generate-rpm]` | Linux CI packaging (`x86_64` & `aarch64` `musl` targets) |
| `wix` (v4 .NET tool) + `cargo-wix` [ASSUMED] | Build Windows `.msi` from `wix/main.wxs` (`v4` schema) | Windows CI packaging (`x86_64-pc-windows-msvc`) |
| `signtool.exe` (Windows SDK) [ASSUMED] | Authenticode signing of `.exe`/`.msi` | Release tags when `CERT_THUMBPRINT` / `WINDOWS_CERT_PFX` secret is set |
| `musl-tools` / `gcc-aarch64-linux-musl` [ASSUMED] | C cross-compiler for `rusqlite` (`bundled` SQLite C) on `musl` | Required because `rusqlite` compiles `sqlite3.c` via `cc` |

### Alternatives Considered
| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| `cargo-deb` + `cargo-generate-rpm` | `nfpm` (Go single binary) | `nfpm` avoids `cargo install` build time and uses one YAML config for both `.deb` and `.rpm`; either works, `cargo-deb`/`cargo-generate-rpm` integrate natively with `Cargo.toml` metadata |
| `cargo-wix` + WiX v4 | WiX v3 (`candle`/`light`) | `D-03` explicitly locks WiX v4; `dotnet tool install --global wix` guarantees v4 on `windows-latest` |

## Package Legitimacy Audit

Phase 17 adds **zero** external runtime crates to `agent/Cargo.toml`, `api/requirements.txt`, or `ui/package.json`. In fact, `D-04` removes the direct DB sink modules (`postgres.rs`, `clickhouse.rs`). All CI packaging tools (`cargo-deb`, `cargo-generate-rpm`, `cargo-wix`) and benchmark images (`otel/opentelemetry-collector-contrib`, `timberio/vector`, `telegraf`, `prom/node-exporter`) are build/test-only.

## Architecture Patterns

### 1. Direct DB Sink Deletion (`AGT-22` / `D-04`)
Enumerated exact locations to remove:
- Delete files: `agent/crates/agent-transport/src/postgres.rs` and `agent/crates/agent-transport/src/clickhouse.rs`.
- `agent/crates/agent-transport/src/lib.rs:3-4,9-10,15-16,21-22`: remove `clickhouse` and `postgres` module declarations and `pub use` re-exports.
- `agent/crates/agent-transport/Cargo.toml:23-25`: remove `dev-lab = []`, `clickhouse-http = ...`, `postgres = ...`.
- `agent/crates/agent-core/Cargo.toml:15-17`: remove `dev-lab`, `clickhouse-http`, `postgres` features.
- `agent/crates/agent-core/src/lib.rs:41-47,68-74,96,138-140,162-172,240-242`: remove `clickhouse_*` and `postgres_*` fields from `OutputConfig`, `unsafe_dev_lab_db_sink` from `AgentConfig`, and `--unsafe-dev-lab-db-sink` CLI flag.
- `agent/crates/agent-core/src/main.rs:15-16,27-28,201-230,250-272,280,400-414`: remove `ClickHouseHttpSink`/`PostgresSink` imports, `build_sinks` arms, `validate_dev_lab_sinks()`, and its unit test.

### 2. `#![forbid(unsafe_code)]` & Transitive Audit (`AGT-21` / `D-05`)
- **Current state:** `agent-buffer/src/lib.rs:1`, `agent-core/src/{checks,lib,main,updater}.rs:1`, `agent-logs/src/lib.rs:1`, and `agent-transport/src/lib.rs:1` all have `#![forbid(unsafe_code)]`.
- **Gap found:** `agent/crates/agent-metrics/src/lib.rs:1` has `#![deny(unsafe_code)]` with `#![allow(unsafe_code)]` at line `54` inside `#[cfg(target_os = "windows")] mod platform` (21 `unsafe` blocks calling `windows-sys` Win32 APIs). Meanwhile, `#[cfg(not(target_os = "windows"))] mod platform` (`lines 526-972`) has **zero** `unsafe` blocks.
- **Pattern:** Enforce `#![cfg_attr(not(windows), forbid(unsafe_code))]` at the top of `agent-metrics/src/lib.rs` (zero `unsafe` on Linux), add explicit `// SAFETY:` comments to all 21 Win32 FFI call sites in `windows` `mod platform` (or evaluate `sysinfo`/safe wrappers, though `sysinfo` would increase binary/RSS footprint), and generate a committed `docs/security/agent-unsafe-audit.md` from `agent/Cargo.lock` (`204` packages) documenting transitive `unsafe` (`ring` crypto asm, `rusqlite`/`libsqlite3-sys` C FFI, `tokio` runtime, `windows-sys` FFI) alongside `cargo audit` in CI.

### 3. Static `musl` Packaging, Hardened `systemd` & WiX v4 MSI (`AGT-10`, `AGT-11`, `AGT-12`)
- **Cross-compiling `rusqlite` (`bundled`):** Because `agent-buffer` compiles SQLite's C amalgamation (`sqlite3.c`), `cargo build --release --target aarch64-unknown-linux-musl` on `x86_64` requires `CC_aarch64_unknown_linux_musl=aarch64-linux-musl-gcc` (or native `ubuntu-24.04-arm` runner with `musl-tools`, which avoids cross-C-compiler headaches — `.github/workflows/ci.yml:153` already has `ubuntu-24.04-arm`!).
- **Hardened `systemd` unit (`deploy/agent/zenvora-agent.service`):** Model on `deploy/storage-collector/zenvora-site-collector.service:1-50` with `User=zenvora-agent`, `Group=zenvora-agent`, `NoNewPrivileges=true`, `ProtectSystem=strict`, `ProtectHome=true`, `PrivateTmp=true`, `PrivateDevices=true`, `ReadOnlyPaths=/etc/zenvora`, `ReadWritePaths=/var/lib/zenvora`, `CapabilityBoundingSet=`, `AmbientCapabilities=`, `SystemCallArchitectures=native`, and **do not** set `ProtectProc=invisible` (keep `ProcSubset=all` so `/proc/stat`, `/proc/meminfo`, `/proc/loadavg`, `/proc/net/dev`, `/proc/self/statm` remain readable).
- **Distro verification matrix:** Spin up `debian:bookworm-slim`, `rockylinux:9`, and `alpine:3.20` containers in CI to install `.deb` (`dpkg -i`), `.rpm` (`rpm -i`), and `.tar.gz` (`musl`), run `zenvora-agent --health-check`, and verify `ldd` reports `not a dynamic executable` (for `musl`) or clean linkage (for `glibc`).

### 4. Canary Auto-Update & Startup Rollback (`AGT-15` / `D-06`)
- `agent/crates/agent-core/src/updater.rs` already provides `verify_update_signature`, `apply_staged_update_with_check`, and `cleanup_old_binary`.
- Extend `RemoteConfigPoller` (`main.rs:37-88`) to parse an optional `update` block in `PullConfigResponse.config_json` (`version`, `artifact_bytes`/`url`, `sha256`, `signature_hex`).
- On startup (`main.rs:282-284`), instead of immediately calling `cleanup_old_binary(&exe_path)`, track a startup health-check window (e.g., `N` successful `IngestBatch` ticks or `30s` uptime without panic/exit); only call `cleanup_old_binary` once healthy, and if `--health-check` or early startup fails while `.bak`/`.old` exists, roll back automatically.

### 5. SQLite `ENOSPC` & Corruption Recovery (`AGT-17` / `D-11`)
- In `agent/crates/agent-buffer/src/lib.rs`:
  - Add `open_or_recover(path, config)`: open SQLite and run `PRAGMA quick_check(1)`. If `Connection::open`, `init_schema`, or `quick_check` returns `SQLITE_CORRUPT` / `SQLITE_NOTADB` (e.g., truncated DB or corrupt `-wal`), rename `.db`, `.db-wal`, and `.db-shm` to `*.corrupt.<ts>` and re-open a fresh DB, incrementing `recovery_count`.
  - In `enqueue_for`: catch `rusqlite::Error::SqliteFailure(err, _)` with `err.code == rusqlite::ErrorCode::DiskFull` (`ENOSPC` / `SQLITE_FULL`), evict oldest rows (e.g., 50% of queue), retry once, and if still full increment `drop_count` and return `Ok` (or typed `BufferError::DiskFullDropped`) so the agent loop never crashes.

### 6. Self-Observability over `:9443` mTLS (`AGT-18` / `D-07`)
- Track `drop_count` & `recovery_count` in `BoundedSqliteBuffer`, `transport_errors` in `run_once_multi` (`agent-core/src/lib.rs:513-566`), and `self_rss_bytes()` (`agent-metrics/src/lib.rs:960`) + `tick_duration_ms`.
- Append these as `CollectedSample`s (`agent.self.rss_bytes`, `agent.self.tick_duration_ms`, `agent.self.buffer_queue_depth`, `agent.self.buffer_drop_count`, `agent.self.buffer_recovery_count`, `agent.self.transport_errors`) into the existing `MetricBatch` sent over `:9443` mTLS — zero new listening ports.

### 7. Fleet Rollout Rings (`AGT-19` / `D-08`)
- Migration `storage/postgres/migrations/00026_agent_rollout_rings.sql`:
  - `ALTER TABLE agent_enrollment_tokens ADD COLUMN IF NOT EXISTS rollout_ring TEXT NOT NULL DEFAULT 'stable' CHECK (rollout_ring IN ('canary', 'stable', 'pinned'));`
  - `CREATE TABLE IF NOT EXISTS agent_rollout_policies (...)` with `FORCE ROW LEVEL SECURITY` and `tenant_isolation` policy.
- `api/app/routers/connections.py`: add `PATCH /api/v1/connections/agents/{host_id}/ring`, `GET /api/v1/connections/agents/rollout-policy`, `PUT /api/v1/connections/agents/rollout-policy`, and `POST /api/v1/connections/agents/rollout-promote` (admin RBAC + `append_audit_log`, `[HUMAN REVIEW]`).
- `ui/packages/mfe-hosts/src/`: add ring badge/selector and rollout policy modal/controls in `HostInventoryView.tsx`, `HostDetailView.tsx`, and `hostsApi.ts`.

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| Ed25519 signature verification | Custom crypto or shell `openssl` | `ring::signature::UnparsedPublicKey` (`updater.rs:42-50`) | Constant-time, `no_std`-friendly, already audited in `Cargo.lock` |
| `.deb` / `.rpm` archive assembly | Custom `ar`/`cpio` scripts | `cargo-deb` + `cargo-generate-rpm` | Handles control files, maintainer scripts, systemd unit registration, and RPM headers |
| Windows MSI XML/CAB | Custom NSIS or raw `msiexec` scripts | `cargo-wix` + WiX v4 (`wix.exe`) | Produces standard Windows Installer `.msi` with service registration and upgrade codes |
| Transitive `unsafe` parsing | Ad-hoc regex over `~/.cargo` | `cargo-geiger` (or `cargo metadata` + `cargo-audit` report) | Accurate crate-graph `unsafe` counts across feature flags |

## Common Pitfalls

1. **Checking binary size without idle RSS in CI (`AGT-16`):** `.github/workflows/ci.yml:174-179` currently checks `SIZE <= 7340032` but does NOT run `scripts/check-agent-footprint.sh` or `check-agent-footprint.ps1` to measure idle RSS (`<= 10 MiB`). Both must be enforced in CI.
2. **Breaking `/proc` reads in `systemd` (`AGT-10`):** Setting `ProtectProc=invisible` in `zenvora-agent.service` hides other processes in `/proc`; omit it (or set `ProcSubset=all`) and keep `NoNewPrivileges=true` + `ProtectSystem=strict`.
3. **`rusqlite` C cross-compilation on `musl` (`AGT-12`):** `rusqlite` `bundled` compiles `sqlite3.c`; building `aarch64-unknown-linux-musl` natively on `ubuntu-24.04-arm` with `musl-tools` avoids cross-C-toolchain linker errors.
4. **Windows `agent-metrics` `#![forbid(unsafe_code)]` (`AGT-21`):** `agent-metrics/src/lib.rs:54` uses 21 Win32 FFI `unsafe` calls (`windows-sys`), so a bare `#![forbid(unsafe_code)]` at line 1 will fail `cargo test` on Windows! Use `#![cfg_attr(not(windows), forbid(unsafe_code))]` (or isolate Win32 FFI) and document the exact Windows FFI `// SAFETY:` invariants.
5. **WiX v3 vs WiX v4 schema mismatch (`AGT-11`):** `windows-latest` runners may have WiX v3 on PATH; explicitly run `dotnet tool install --global wix` and use the WiX v4 namespace `http://wixtoolset.org/schemas/v4/wxs`.

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|------------|------------|-----------|---------|----------|
| `rustc` / `cargo` | Rust agent build & tests | ✓ | `1.94.0` | — |
| `podman` / `docker` | Linux container benchmarks & distro checks | ✓ | Podman `6.2.0` / Docker `29.2.1` | — |
| `python` (`api/.venv`) | API pytest & ruff | ✓ | `3.11.9` (`pytest 9.2.0`) | — |
| `node` / `npm` | UI Vitest & build | ✓ | `v24.22.1` / `npm 11.19.1` | — |
| `wix` / `cargo-wix` | Windows MSI local build | ✗ | — | Build & test MSI in GitHub Actions `windows-latest` (`dotnet tool install --global wix`) |
| `cargo-geiger` / `cargo-audit` | Transitive `unsafe` & CVE audit | ✗ | — | Run in Linux CI (`ci.yml` already installs `cargo-audit`) |
| `x86_64-unknown-linux-musl` / `aarch64-unknown-linux-musl` | Linux static musl builds | ✗ (Windows host) | — | Build & verify in Linux CI (`ubuntu-latest` & `ubuntu-24.04-arm`) |

## Validation Architecture

### Test Framework
| Property | Value |
|----------|-------|
| Rust Agent | `cargo test --workspace` (25 tests currently passing across 5 crates; + 3 `local-json` tests with `-p agent-metrics --features local-json`) |
| Footprint Gate | `powershell -ExecutionPolicy Bypass -File scripts\check-agent-footprint.ps1` (Windows) / `bash scripts/check-agent-footprint.sh` (Linux) |
| Python API | `api\.venv\Scripts\python.exe -m pytest api/tests -k "host or connection or agent"` (`PYTHONPATH=.;api`, 34 passed currently) |
| Frontend UI | `npm --prefix ui test -- packages/mfe-hosts/src/HostInventoryView.test.tsx packages/mfe-hosts/src/HostDetailView.test.tsx` (14 passed currently) |

### Phase Requirements → Test Map
| Req ID | Behavior | Test Type | Automated Command | File Exists? |
|--------|----------|-----------|-------------------|-------------|
| AGT-10, AGT-12 | `.deb`/`.rpm`/`.tar.gz` + `systemd` unit + `musl`/`glibc` distro matrix | CI container smoke | `bash scripts/verify-linux-packages.sh` (in `.github/workflows/ci.yml`) | ❌ Wave 0 |
| AGT-11 | WiX v4 MSI build + optional Authenticode sign | CI Windows job | `cargo wix --nocapture` (in `.github/workflows/ci.yml`) | ❌ Wave 0 |
| AGT-13, AGT-14 | Containerized Linux RSS/CPU benchmark vs 4 competitors | benchmark script | `bash tests/bench/agent-footprint-bench.sh` | ❌ Wave 0 |
| AGT-15 | Ed25519 canary manifest + `.bak` startup rollback | unit | `cargo test -p agent-core updater` | ✅ (extend) |
| AGT-16 | Binary `<= 7 MiB` & idle RSS `<= 10 MiB` on Linux + Windows | CI gate | `bash scripts/check-agent-footprint.sh` / `scripts\check-agent-footprint.ps1` | ✅ (wire RSS in CI) |
| AGT-17 | `ENOSPC`, corrupt WAL, truncated DB recovery | unit / fault-injection | `cargo test -p agent-buffer` | ✅ (extend) |
| AGT-18 | `agent.self.*` metrics over `:9443` mTLS, 0 extra ports | unit | `cargo test -p agent-core self_observability` | ❌ Wave 0 |
| AGT-19 | Rollout rings (`canary`/`stable`/`pinned`) API & `mfe-hosts` UI | pytest + vitest | `pytest api/tests/test_hosts_fleet.py` + `npm --prefix ui test -- packages/mfe-hosts` | ✅ (extend) |
| AGT-20 | `local-json` loopback & `<= 1 MiB` limits | unit | `cargo test -p agent-metrics --features local-json` | ✅ |
| AGT-21 | `#![forbid(unsafe_code)]` + transitive `unsafe` audit | compile + script | `cargo clippy --all-targets -- -D warnings` + audit script | ✅ (extend) |
| AGT-22 | Direct DB sinks deleted (`postgres.rs`, `clickhouse.rs`, `dev-lab`) | compile + grep | `! Select-String -Path agent -Pattern "dev-lab|unsafe-dev-lab-db-sink"` + `cargo test --workspace` | ✅ (verify deletion) |

### Sampling Rate
- **Per task commit:** `cargo test --workspace` (agent tasks) or targeted `pytest` / `vitest` (API/UI tasks)
- **Per wave merge:** `powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1` + `scripts\check-agent-footprint.ps1`
- **Phase gate:** Full suite green + CI Linux `x86_64`/`aarch64` & Windows footprint/packaging jobs green

### Wave 0 Gaps
- [ ] `deploy/agent/zenvora-agent.service` — hardened `systemd` unit
- [ ] `agent/crates/agent-core/wix/main.wxs` — WiX v4 MSI definition
- [ ] `tests/bench/agent-footprint-bench.sh` & `compose.bench.yml` — containerized Linux competitor benchmark harness
- [ ] `docs/security/agent-unsafe-audit.md` — transitive `unsafe` dependency audit

## Security Domain

### Applicable ASVS Categories
| ASVS Category | Applies | Standard Control |
|---------------|---------|-----------------|
| V2 Authentication | yes | mTLS SPIFFE SAN (`:9443`) for agent-to-gateway; RBAC + JWT for fleet ring API |
| V4 Access Control | yes | Postgres `FORCE ROW LEVEL SECURITY` (`tenant_id`) + admin-only rollout ring endpoints + `append_audit_log` |
| V5 Input Validation | yes | Pydantic v2 enums (`canary`/`stable`/`pinned`), `local-json` loopback/1 MiB/depth=8 caps |
| V6 Cryptography | yes | `ring` Ed25519 signature verification for update manifests & remote checks |

### Known Threat Patterns
| Pattern | STRIDE | Standard Mitigation |
|---------|--------|---------------------|
| Tampered or unsigned agent update binary | Tampering | Ed25519 signature verification (`ring`) before `.new` -> `.bak` swap; reject unsigned manifests |
| Agent direct DB credential exposure | Information Disclosure | Delete `postgres.rs`, `clickhouse.rs`, `dev-lab`, `--unsafe-dev-lab-db-sink` (`SEC-11`) |
| Cross-tenant fleet rollout tampering | Elevation of Privilege | `FORCE ROW LEVEL SECURITY` on `agent_rollout_policies` + admin RBAC + `audit_logs` |

## Sources

### Primary (HIGH confidence)
- Repository source files inspected directly this session: `agent/Cargo.toml`, `agent/Cargo.lock`, `agent/crates/agent-core/src/{lib.rs,main.rs,updater.rs,checks.rs}`, `agent/crates/agent-buffer/src/lib.rs`, `agent/crates/agent-metrics/src/{lib.rs,local_json.rs}`, `agent/crates/agent-transport/{Cargo.toml,src/lib.rs,src/sink.rs}`, `scripts/check-agent-footprint.{ps1,sh}`, `.github/workflows/ci.yml`, `deploy/storage-collector/zenvora-site-collector.service`, `storage/postgres/migrations/{00007_saas_connections.sql,00010_host_maintenance_and_metadata.sql}`, `api/app/routers/{hosts.py,connections.py}`, `ui/packages/mfe-hosts/src/*`.

### Secondary (MEDIUM confidence)
- WebSearch verification for `cargo-deb` / `cargo-generate-rpm` (`musl` packaging) and `cargo-wix` + WiX v4 (`dotnet tool install --global wix`) GitHub Actions workflows.

## Metadata

**Confidence breakdown:**
- Standard stack & codebase wiring: HIGH — verified directly against `agent/`, `api/`, `ui/`, and executed baseline tests
- Packaging (`musl`/WiX v4) & Linux benchmarks: MEDIUM — CI tools (`cargo-deb`, `cargo-generate-rpm`, `wix` v4) are not installed on local Windows host and will be validated in Linux/Windows CI

**Research date:** 2026-12-18
**Valid until:** 2027-01-17 (30 days)

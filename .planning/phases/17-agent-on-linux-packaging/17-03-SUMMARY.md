---
phase: 17-agent-on-linux-packaging
plan: 03
subsystem: packaging, ci, benchmarking
tags: [rust, systemd, deb, rpm, wix, msi, musl, footprint, benchmark, ci]
requires:
  - phase: 17-02
    provides: Direct DB sink removal, #![forbid(unsafe_code)] Linux audit, self-RSS metrics
provides:
  - Hardened unprivileged systemd unit (deploy/agent/zenvora-agent.service)
  - Debian and RPM packaging metadata in agent/crates/agent-core/Cargo.toml
  - WiX v4 MSI installer definition (agent/crates/agent-core/wix/main.wxs)
  - Multi-distro Linux package smoke test (scripts/verify-linux-packages.sh)
  - Containerized 5-agent Linux RSS/CPU benchmark harness (tests/bench/)
  - CI footprint gates (<= 7 MiB binary, <= 10 MiB idle RSS), musl/glibc packaging, local-json tests, and WiX v4 MSI job in .github/workflows/ci.yml
affects: [agent-packaging, ci, benchmarking]
tech-stack:
  added: [cargo-deb metadata, cargo-generate-rpm metadata, WiX v4 XML]
  patterns: [unprivileged systemd unit with ProcSubset=all, optional CI Authenticode signing gated on WINDOWS_CERT_PFX]
key-files:
  created:
    - deploy/agent/zenvora-agent.service
    - agent/crates/agent-core/wix/main.wxs
    - scripts/verify-linux-packages.sh
    - tests/bench/compose.bench.yml
    - tests/bench/agent-footprint-bench.sh
  modified:
    - agent/crates/agent-core/Cargo.toml
    - .github/workflows/ci.yml
decisions:
  - Included EnvironmentFile=-/etc/zenvora/agent.env in zenvora-agent.service alongside --config /etc/zenvora/agent.yaml so env-var configuration works out of the box.
  - Kept ProcSubset=all (and omitted ProtectProc=invisible) in zenvora-agent.service so agent-metrics can read /proc/*.
  - Gated Windows Authenticode signing in CI on secrets.WINDOWS_CERT_PFX != '' via HAS_SIGN_CERT environment variable.
metrics:
  completed: "2026-12-19"
status: complete
---

# Phase 17 Plan 03: Linux & Windows Packaging, Competitor Benchmarks, and CI Footprint Gates Summary

Delivered multi-architecture Linux (`x86_64` / `aarch64` `musl` & `glibc`) `.deb`/`.rpm`/`.tar.gz` packaging, hardened `systemd` unit, WiX v4 Windows MSI installer definition, containerized 5-agent Linux RSS/CPU benchmark harness, and hard CI footprint gates (`<= 7 MiB` binary, `<= 10 MiB` idle RSS).

## Tasks Completed

### Task 1: Hardened `systemd` unit, `Cargo.toml` deb/rpm metadata, WiX v4 `main.wxs`, and `verify-linux-packages.sh`
- Created `deploy/agent/zenvora-agent.service` running as unprivileged `zenvora-agent` with `NoNewPrivileges=true`, `ProtectSystem=strict`, `ReadOnlyPaths=/etc/zenvora`, `ReadWritePaths=/var/lib/zenvora`, `CapabilityBoundingSet=`, `AmbientCapabilities=`, and `ProcSubset=all` (without `ProtectProc=invisible`).
- Added `description`, `license`, `[package.metadata.deb]`, and `[package.metadata.generate-rpm]` to `agent/crates/agent-core/Cargo.toml` mapping `agent-core` to `/usr/bin/zenvora-agent` and `deploy/agent/zenvora-agent.service` to systemd unit directories.
- Created `agent/crates/agent-core/wix/main.wxs` using WiX v4 schema (`http://wixtoolset.org/schemas/v4/wxs`) installing `zenvora-agent.exe` into `ProgramFiles64Folder\Zenvora\Agent` and registering the `zenvora-agent` Windows service.
- Created `scripts/verify-linux-packages.sh` to validate `.deb` (`debian:bookworm-slim`), `.rpm` (`rockylinux:9`), and `.tar.gz` (`alpine:3.20`) packages, static `musl` linkage via `ldd`, systemd unit presence, and `zenvora-agent --health-check` exit code `0`.

### Task 2: Containerized Linux competitor benchmark harness and CI footprint + packaging gates
- Created `tests/bench/compose.bench.yml` and `tests/bench/agent-footprint-bench.sh` comparing `zenvora-agent` against `otel/opentelemetry-collector-contrib:0.114.0`, `timberio/vector:0.43.1-alpine`, `telegraf:1.33-alpine`, and `prom/node-exporter:v1.8.2` under 10s host scrape load over a 30s sampling window (no fabricated benchmark numbers).
- Updated `.github/workflows/ci.yml`:
  - `rust` job (`ubuntu-latest`, `ubuntu-24.04-arm`, `windows-latest`) now runs `cargo test -p agent-metrics --features local-json`, `bash scripts/check-agent-footprint.sh` on Linux, and `powershell -ExecutionPolicy Bypass -File scripts/check-agent-footprint.ps1` on Windows.
  - Added `rust-linux-packaging` job (`x86_64-unknown-linux-musl` + `aarch64-unknown-linux-musl` + `glibc` build, `cargo-deb`, `cargo-generate-rpm`, `.tar.gz`, and `scripts/verify-linux-packages.sh`).
  - Added `rust-windows-msi` job installing WiX v4 + `cargo-wix` and running `cargo wix` with optional `signtool.exe` Authenticode signing gated on `secrets.WINDOWS_CERT_PFX`.

## Verification Results

All local verification checks passed:
- `& "C:\Program Files\Git\bin\bash.exe" -n scripts/verify-linux-packages.sh`: exit code `0` (Note: bare `bash` on this Windows host resolves to WSL with no distro installed, so Git Bash was used for `bash -n`).
- `& "C:\Program Files\Git\bin\bash.exe" -n tests/bench/agent-footprint-bench.sh`: exit code `0`.
- `api\.venv\Scripts\python.exe -c "import yaml; yaml.safe_load(open('.github/workflows/ci.yml')); yaml.safe_load(open('tests/bench/compose.bench.yml'))"`: exit code `0`.
- `cd agent; cargo check --workspace`: exit code `0` (`Finished dev profile [unoptimized + debuginfo] target(s) in 2.70s`).
- `powershell -ExecutionPolicy Bypass -File scripts\check-agent-footprint.ps1`: exit code `0`
  - `Release binary: 2953728 bytes (2.82 MB) / limit 7340032 bytes (7.00 MB)`
  - `Idle WorkingSet64: 8335360 bytes (7.95 MB) / limit 10485760 bytes (10.00 MB)`
  - `Idle PrivateMemorySize64: 1462272 bytes (1.39 MB)`
  - `PASS: Binary (2.82 MB <= 7.00 MB) and Idle RSS (7.95 MB <= 10.00 MB)`

## Deviations from Plan

None — plan executed as written (with Git Bash used for local `bash -n` syntax checks on Windows).

## Self-Check: PASSED

---
phase: 16-housekeeping-and-safety
verified: 2026-12-18T03:35:00Z
status: passed
score: 12/12 must-haves verified
covered_files:
  - .github/workflows/ci.yml
  - .planning/phases/16-housekeeping-and-safety/16-01-PLAN.md
  - .planning/phases/16-housekeeping-and-safety/16-01-SUMMARY.md
  - .planning/phases/16-housekeeping-and-safety/16-02-PLAN.md
  - .planning/phases/16-housekeeping-and-safety/16-02-SUMMARY.md
  - AGENTS.md
  - Makefile
  - agent/crates/agent-core/src/checks.rs
  - agent/crates/agent-core/src/main.rs
  - agent/crates/agent-transport/Cargo.toml
  - agent/crates/agent-transport/src/postgres.rs
  - collectors/internal/restapi/ssrf_auth_test.go
  - docs/security/phase13-14-sandbox-design.md
  - docs/trademark-check.md
  - scripts/verify-api-e2e.sh
  - scripts/verify-phase3-scale.sh
  - scripts/verify-phase4-topology.sh
  - scripts/verify-phase5-ai-enterprise.sh
  - scripts/verify-phase6-delivery.sh
  - scripts/verify-v2.2-universal-telemetry.sh
  - scripts/verify-vertical-slice.sh
covered_digest: "v4:sha256:012c82a974502aa062fb9b4fb3a9c4f95b5f8ec097e27a75045527a6b8338663"
behavior_unverified: 0
overrides_applied: 0
---

# Phase 16: Housekeeping & Safety Verification Report

**Phase Goal:** Lock down `v2.2` (Phases 12–15) with human security review (`HK-01`), sync `AGENTS.md`, establish unified cross-platform test/CI/audit entry points, port E2E verifiers to Linux bash scripts, record trademark/registry check, isolate agent direct DB sinks (`SEC-11`/`SEC-12`), enforce signed exec/WASM `PullConfig` checks (`SEC-15`), and audit/harden `SEC-13` (collector SSRF) and `SEC-14` (`cel-go` sandbox).
**Verified:** 2026-12-18T03:35:00Z
**Status:** passed
**Re-verification:** No — initial verification

## Goal Achievement

### Observable Truths

| # | Truth | Status | Evidence |
| --- | --- | --- | --- |
| 1 | `HK-01`: `v2.2` security-sensitive files exist with RLS/`secret_ref`/SSRF/sandbox controls, `.gitignore` excludes `*.db-shm`/`*.db-wal`, and human review gate approved | ✓ VERIFIED | `.gitignore:35-36` ignores `*.db-shm`/`*.db-wal`; no stray `agent/agent-buffer.db-{shm,wal}`; `00006_universal_telemetry.sql:32,65,72,79` enforces `secret_ref` + `FORCE ROW LEVEL SECURITY`; `telemetry_profiles.py`, `mapper/`, `gateway/internal/jsoningest/`, `collectors/internal/restapi/`, `local_json.rs` present; human review approved 2026-12-18 (kept uncommitted in working tree to preserve Phases 42–53 changes) |
| 2 | `HK-02`: `AGENTS.md` is synced with shipped `v1.0` + `v2.1` + `v2.2` stack, commands, and hard rules | ✓ VERIFIED | `AGENTS.md` reflects Rust `1.94.0`, Go `1.26.1`, ClickHouse `26.8 LTS`, Postgres `19`, React `19.3.1`, `scripts\test-all.ps1` / `make test`, and `SEC-11`/`SEC-15` rules |
| 3 | `HK-03`: Single cross-platform test entry point exists (`Makefile` + `scripts/test-all.{ps1,sh}`) | ✓ VERIFIED | `Makefile:3-4` (`test: bash scripts/test-all.sh`), `scripts/test-all.ps1` and `scripts/test-all.sh` exist on disk |
| 4 | `HK-04`: CI workflow covers Linux `x86_64`, Linux `aarch64`, Windows agent, `go test -race`, storage integration, Python, UI, and Helm | ✓ VERIFIED | `.github/workflows/ci.yml:44-249` defines `go` (`go test -race -v ./...`), `storage-integration`, `rust` matrix (`ubuntu-latest`, `ubuntu-24.04-arm`, `windows-latest`, `<= 7 MiB` binary gate), `python`, `ui`, `helm-and-airgap` |
| 5 | `HK-05`: Portable Linux bash E2E verifier scripts exist | ✓ VERIFIED | 7 scripts exist in `scripts/verify-*.sh`: `verify-api-e2e.sh`, `verify-phase3-scale.sh`, `verify-phase4-topology.sh`, `verify-phase5-ai-enterprise.sh`, `verify-phase6-delivery.sh`, `verify-v2.2-universal-telemetry.sh`, `verify-vertical-slice.sh` |
| 6 | `HK-06`: Dependency hygiene audit target covers Rust, Go, Python, and npm | ✓ VERIFIED | `Makefile:17-24` runs `cargo audit`, `govulncheck ./...` (`mapper`, `gateway`, `collectors`, `storage`), `pip-audit -r api/requirements.txt`, `npm --prefix ui audit --audit-level=high` |
| 7 | `HK-07`: Trademark/registry check for `Zenvora` documented with keep/rename decision | ✓ VERIFIED | `docs/trademark-check.md:1-19` records findings across DevOps/Monitoring, Swift, PyPI, npm, crates.io and formal search recommendation |
| 8 | `SEC-11`: Direct DB sinks (`clickhouse-http`, `postgres`) are isolated behind non-default `dev-lab` feature + explicit `--unsafe-dev-lab-db-sink` flag | ✓ VERIFIED | `agent/crates/agent-transport/Cargo.toml:23-25` gates `clickhouse-http` and `postgres` behind `dev-lab`; `agent/crates/agent-core/src/main.rs:250-269,401-411` (`validate_dev_lab_sinks`) refuses direct DB sinks without `--unsafe-dev-lab-db-sink` / `ZENVORA_UNSAFE_DEV_LAB_DB_SINK=1`; `dev_lab_sinks_require_explicit_unsafe_flag` passes; human review approved 2026-12-18 |
| 9 | `SEC-12`: Postgres `dev-lab` sink rejects MD5 and enforces `SCRAM-SHA-256` + TLS (`SSLRequest` + `tokio-rustls`) for non-loopback hosts | ✓ VERIFIED | `agent/crates/agent-transport/src/postgres.rs:75-84,321-350,394-432,787-994` implements `sslmode`, `SSLRequest` + `rustls` TLS handshake, MD5 rejection, and `SCRAM-SHA-256`; `cargo test -p agent-transport --features postgres` (7/7) passes; human review approved 2026-12-18 |
| 10 | `SEC-13`: REST/Redfish collector connect-time SSRF defense audited and tested (including IPv6, IPv4-mapped IPv6, and redirect caps) | ✓ VERIFIED | `collectors/internal/restapi/ssrf_auth_test.go:18-102` tests `169.254.169.254`, `127.0.0.1`, `[::1]`, `[::ffff:169.254.169.254]`, `http://` block, RFC1918 block, redirect to metadata, and `MaxRedirects`; `go test ./...` in `collectors/` passes; `docs/security/phase13-14-sandbox-design.md:8-34` documents controls; human review approved 2026-12-18 |
| 11 | `SEC-14`: Universal mapper `cel-go` sandbox (`ParserRecursionLimit`, `CostLimit`, zero I/O, `<= 16` labels / `<= 128` bytes) audited and tested | ✓ VERIFIED | `docs/security/phase13-14-sandbox-design.md:37-59` documents `mapper/engine.go` & `mapper/profile.go` limits and `FuzzMapPayload`; `go test ./...` in `mapper/` passes; human review approved 2026-12-18 |
| 12 | `SEC-15`: Server-pushed `PullConfig` exec/WASM checks require Ed25519 signature verification | ✓ VERIFIED | `agent/crates/agent-core/src/checks.rs:124,385-434` (`verify_pull_config_checks`) wired into `RemoteConfigPoller::poll` at `agent/crates/agent-core/src/main.rs:72`; `unsigned_exec_and_wasm_pull_config_checks_are_rejected` and `unsigned_wasm_check_is_rejected` pass in `cargo test -p agent-core --features wasm-checks` (11/11); human review approved 2026-12-18 |

**Score:** 12/12 truths verified (0 present, behavior-unverified)

### Required Artifacts

| Artifact | Expected | Status | Details |
| --- | --- | --- | --- |
| `AGENTS.md` | Synced project guide | ✓ VERIFIED | Up-to-date stack, commands, hard rules |
| `Makefile` | Root `test`, `lint`, `audit` targets | ✓ VERIFIED | 36 lines, all targets present |
| `.github/workflows/ci.yml` | Multi-arch CI matrix + `-race` + audits | ✓ VERIFIED | 299 lines, `ubuntu-latest`, `ubuntu-24.04-arm`, `windows-latest` |
| `scripts/verify-*.sh` | Portable Linux E2E bash scripts | ✓ VERIFIED | 7 scripts present |
| `docs/trademark-check.md` | `HK-07` registry/trademark check | ✓ VERIFIED | 19 lines, findings & recommendation recorded |
| `docs/security/phase13-14-sandbox-design.md` | `SEC-13` & `SEC-14` audit record | ✓ VERIFIED | 59 lines with `path:line` citations |
| `agent/crates/agent-transport/Cargo.toml` | `dev-lab` feature + TLS deps | ✓ VERIFIED | `postgres` enables `dev-lab` + `tokio-rustls`/`rustls`/`rustls-pki-types` |
| `agent/crates/agent-transport/src/postgres.rs` | `SCRAM-SHA-256` + TLS enforcement | ✓ VERIFIED | `SSLRequest` + `rustls` + MD5 rejection + unit tests |
| `agent/crates/agent-core/src/checks.rs` | `verify_pull_config_checks` Ed25519 gate | ✓ VERIFIED | Rejects unsigned exec/WASM configs |
| `agent/crates/agent-core/src/main.rs` | `validate_dev_lab_sinks` + poller check verification | ✓ VERIFIED | Wired at `main.rs:72,250-280` |
| `collectors/internal/restapi/ssrf_auth_test.go` | Connect-time SSRF + redirect tests | ✓ VERIFIED | IPv4, IPv6, IPv4-mapped IPv6, `MaxRedirects` |

### Behavioral Spot-Checks

| Behavior | Command | Result | Status |
| --- | --- | --- | --- |
| Rust workspace unit tests | `cargo test --workspace --quiet` (in `agent/`) | All crate test suites passed (exit 0) | ✓ PASS |
| Postgres `dev-lab` TLS & SCRAM tests | `cargo test -p agent-transport --features postgres --quiet` | 7 passed, 0 failed (exit 0) | ✓ PASS |
| Signed `PullConfig` & WASM check tests | `cargo test -p agent-core --features wasm-checks --quiet` | 10 + 1 passed, 0 failed (exit 0) | ✓ PASS |
| Rust Clippy lints | `cargo clippy --all-targets -- -D warnings` (in `agent/`) | Clean, 0 warnings/errors (exit 0) | ✓ PASS |
| Release binary footprint | `Get-Item agent/target/release/agent-core.exe` | `2,877,440` bytes (`<= 7,340,032` bytes / 7 MiB) | ✓ PASS |
| Go tests (`mapper`, `collectors`, `gateway`) | `go test ./...` in each module | All packages `ok` (exit 0) | ✓ PASS |
| Python telemetry profile & SSRF/RBAC tests | `api\.venv\Scripts\python.exe -m pytest api/tests/test_telemetry_profiles.py -v` | 4 passed in 2.22s (exit 0) | ✓ PASS |

### Requirements Coverage

| Requirement | Source Plan | Description | Status | Evidence |
| --- | --- | --- | --- | --- |
| `HK-01` | `16-01` | Human-review & lock `v2.2` security-sensitive files | ✓ SATISFIED | Human-approved 2026-12-18; files & `.gitignore` verified on disk |
| `HK-02` | `16-01` | Rewrite/sync `AGENTS.md` | ✓ SATISFIED | `AGENTS.md` synced with `v1.0`–`v2.2` |
| `HK-03` | `16-01` | Single `make test` entry point | ✓ SATISFIED | `Makefile` + `scripts/test-all.{ps1,sh}` |
| `HK-04` | `16-01` | Linux `x86_64`/`aarch64` + Windows CI matrix with `-race` | ✓ SATISFIED | `.github/workflows/ci.yml` |
| `HK-05` | `16-01` | Portable bash E2E scripts | ✓ SATISFIED | 7 `scripts/verify-*.sh` scripts |
| `HK-06` | `16-01` | Dependency hygiene audits (`cargo audit`, `govulncheck`, `pip-audit`, `npm audit`) | ✓ SATISFIED | `Makefile:17-24` |
| `HK-07` | `16-01` | Trademark/registry check | ✓ SATISFIED | `docs/trademark-check.md` |
| `SEC-11` | `16-02` | Isolate agent direct DB sinks behind `dev-lab` + `--unsafe-dev-lab-db-sink` | ✓ SATISFIED | `agent-transport/Cargo.toml`, `agent-core/src/main.rs`; human-approved 2026-12-18 |
| `SEC-12` | `16-02` | Drop MD5 in `postgres.rs`; require `SCRAM-SHA-256` + TLS | ✓ SATISFIED | `agent-transport/src/postgres.rs`; 7/7 tests pass; human-approved 2026-12-18 |
| `SEC-13` | `16-02` | Connect-time collector SSRF defense & edge-case tests | ✓ SATISFIED | `collectors/internal/restapi/ssrf_auth_test.go`, `docs/security/phase13-14-sandbox-design.md`; human-approved 2026-12-18 |
| `SEC-14` | `16-02` | `cel-go` sandbox limits & label budgets | ✓ SATISFIED | `docs/security/phase13-14-sandbox-design.md`, `mapper/` tests pass; human-approved 2026-12-18 |
| `SEC-15` | `16-02` | Ed25519 signature verification on server-pushed exec/WASM checks | ✓ SATISFIED | `agent-core/src/checks.rs`, `main.rs`; 11/11 tests pass; human-approved 2026-12-18 |

### Anti-Patterns Found

None in Phase 16 artifacts (`TBD`, `FIXME`, `XXX`, `TODO`, `PLACEHOLDER` scan returned 0 matches).

### Human Verification Required

None — all human review gates (`HK-01`, `SEC-11/12`, `SEC-13/14`, `SEC-15`) were approved by the user on 2026-12-18.

---

_Verified: 2026-12-18T03:35:00Z_
_Verifier: the agent (gsd-verifier)_

---

## Stabilization Closeout Freshness Note (`2026-12-22`, Plan `54-07`)

- **Dirty/closeout intersection:** `AGENTS.md` (updated for stabilization pass `ZV-FIX-01..07` and explicit human-review deferral policy).
- **`covered_digest` recomputation:** Retained historical `v4:sha256:012c82a974502aa062fb9b4fb3a9c4f95b5f8ec097e27a75045527a6b8338663` (`gsd-tools.cjs query verification.fingerprint` exited `1` because `agent/crates/agent-transport/src/postgres.rs` in historical `covered_files` was intentionally deleted in Phase 17 / `AGT-22`; not silently omitted or forged).
- **Human/security gates:** Per `AGENTS.md` and `docs/validation/real-server-validation-register.md`, no new approvals are granted during closeout; historical `2026-12-18` body record is preserved verbatim.

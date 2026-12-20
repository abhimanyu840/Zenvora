---
phase: "17"
slug: "agent-on-linux-packaging"
status: draft
nyquist_compliant: false
wave_0_complete: false
created: "2026-12-18"
---

# Phase 17 — Validation Strategy

> Per-phase validation contract for feedback sampling during execution.

---

## Test Infrastructure

| Property | Value |
|----------|-------|
| **Framework** | `cargo test --workspace` (Rust), `pytest` (`api\.venv\Scripts\python.exe`), `vitest` (`npm --prefix ui test`), `check-agent-footprint.{ps1,sh}` |
| **Config file** | `agent/Cargo.toml`, `api/pyproject.toml`, `ui/vitest.config.ts` |
| **Quick run command** | `cargo test --workspace` (in `agent/`) |
| **Full suite command** | `powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1` |
| **Estimated runtime** | ~45 seconds |

---

## Sampling Rate

- **After every task commit:** `cargo test --workspace` (agent tasks) or targeted `pytest` / `vitest` (API/UI tasks)
- **After every plan wave:** `powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1` + `powershell -ExecutionPolicy Bypass -File scripts\check-agent-footprint.ps1`
- **Before `/gsd-verify-work`:** Full suite green + CI Linux `x86_64`/`aarch64` & Windows footprint/packaging jobs green
- **Max feedback latency:** 60 seconds

---

## Per-Task Verification Map

| Task ID | Plan | Wave | Requirement | Threat Ref | Secure Behavior | Test Type | Automated Command | File Exists | Status |
|---------|------|------|-------------|------------|-----------------|-----------|-------------------|-------------|--------|
| 17-01-01 | 01 | 1 | AGT-22 | T-17-01 | Direct DB sinks (`postgres.rs`, `clickhouse.rs`, `dev-lab`, `--unsafe-dev-lab-db-sink`) completely deleted | compile + grep | `cd agent; cargo test --workspace` | ✅ | ⬜ pending |
| 17-01-02 | 01 | 1 | AGT-21 | T-17-02 | `#![forbid(unsafe_code)]` across `agent/crates/*` + transitive `unsafe` audit | compile + script | `cd agent; cargo clippy --all-targets -- -D warnings` | ✅ | ⬜ pending |
| 17-02-01 | 02 | 2 | AGT-17 | — | `ENOSPC`, corrupt WAL, truncated DB recovery (`open_or_recover`) | unit / fault-injection | `cd agent; cargo test -p agent-buffer` | ✅ | ⬜ pending |
| 17-02-02 | 02 | 2 | AGT-15, AGT-18, AGT-20 | T-17-03 | Ed25519 canary manifest + `.bak` startup rollback + `agent.self.*` mTLS telemetry + `local-json` caps | unit | `cd agent; cargo test -p agent-core updater; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; cargo test -p agent-core self_observability` | ✅ (extend) | ⬜ pending |
| 17-03-01 | 03 | 3 | AGT-10, AGT-11, AGT-12 | — | `.deb`/`.rpm`/`.tar.gz` + hardened `systemd` + WiX v4 MSI + `musl`/`glibc` CI matrix | CI smoke | `bash -n scripts/verify-linux-packages.sh` | ❌ W0 | ⬜ pending |
| 17-03-02 | 03 | 3 | AGT-13, AGT-14, AGT-16, AGT-20 | — | Containerized Linux RSS/CPU benchmark + hard-fail CI footprint gate (`<= 7 MiB` / `<= 10 MiB`) | CI gate | `powershell -ExecutionPolicy Bypass -File scripts\check-agent-footprint.ps1` | ✅ | ⬜ pending |
| 17-04-01 | 04 | 1 | AGT-19 | T-17-04 | Fleet rollout rings (`canary`/`stable`/`pinned`) with `FORCE ROW LEVEL SECURITY` + admin RBAC | pytest | `api\.venv\Scripts\python.exe -m pytest api/tests/test_hosts_u5.py -v` | ✅ | ⬜ pending |
| 17-04-02 | 04 | 1 | AGT-19 | — | Fleet rollout ring selector & canary policy controls in `mfe-hosts` | vitest | `npm --prefix ui test -- packages/mfe-hosts/src/HostInventoryView.test.tsx packages/mfe-hosts/src/HostDetailView.test.tsx` | ✅ | ⬜ pending |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

---

## Wave 0 Requirements

- [ ] `deploy/agent/zenvora-agent.service` — hardened `systemd` unit (`zenvora-agent` user)
- [ ] `agent/crates/agent-core/wix/main.wxs` — WiX v4 MSI definition
- [ ] `tests/bench/agent-footprint-bench.sh` & `tests/bench/compose.bench.yml` — containerized Linux competitor benchmark harness
- [ ] `docs/security/agent-unsafe-audit.md` — transitive `unsafe` dependency audit

---

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|----------|-------------|------------|-------------------|
| Release tag Authenticode MSI signing | AGT-11 | Requires real code-signing certificate secret in release CI | Trigger tagged release workflow with signing secret configured and verify `signtool verify /pa` |

---

## Validation Sign-Off

- [x] All tasks have `<automated>` verify or Wave 0 dependencies
- [x] Sampling continuity: no 3 consecutive tasks without automated verify
- [x] Wave 0 covers all MISSING references
- [x] No watch-mode flags
- [x] Feedback latency < 60s
- [ ] `nyquist_compliant: true` set in frontmatter (pending Wave 0 creation & execution)

**Approval:** pending

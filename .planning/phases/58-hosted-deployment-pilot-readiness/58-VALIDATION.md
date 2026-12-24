---
phase: "58"
slug: "hosted-deployment-pilot-readiness"
status: draft
nyquist_compliant: false
wave_0_complete: false
created: "2026-12-24"
---

# Phase 58 — Validation Strategy

> Per-phase validation contract for feedback sampling during execution.

---

## Test Infrastructure

| Property | Value |
|----------|-------|
| **Framework** | `go test` (`gateway/`, `storage/`, `collectors/`), `cargo test` (`agent/`), `pytest` (`api/.venv`), `podman compose config`, `check-agent-footprint.ps1` |
| **Config file** | `gateway/go.mod`, `storage/go.mod`, `agent/Cargo.toml`, `api/requirements-dev.txt` |
| **Quick run command** | `go -C gateway test -v -count=1 ./cmd/pki/...; go -C storage test -v -count=1 ./cmd/migrate/...; cargo test --manifest-path agent\Cargo.toml -p agent-core` |
| **Full suite command** | `go -C gateway test -count=1 ./cmd/pki/... ./internal/live/...; go -C storage test -short ./...; cargo test --manifest-path agent\Cargo.toml -p agent-core; api\.venv\Scripts\python.exe -m pytest api\tests\test_health_probe_valkey.py api\tests\test_gateway_sse_relay.py api\tests\test_workspace_status_u15.py -q; powershell -NoProfile -ExecutionPolicy Bypass -File scripts\check-agent-footprint.ps1` |
| **Estimated runtime** | ~90 seconds (local unit/static/footprint checks; excludes live Linux VM & pilot hardware) |

---

## Sampling Rate

- **After every task commit:** Run that task's targeted `<automated>` command
- **After every plan wave:** Run the wave's combined verification command (`go test`, `cargo test`, `pytest`, `podman compose config`)
- **Before `/gsd-verify-work`:** All local automated suites green; live Linux VM / pilot checks either executed with real evidence or honestly marked `DEFERRED_TO_REAL_SERVER_VALIDATION`
- **Max feedback latency:** 120 seconds (local unit checks)

---

## Per-Task Verification Map

| Task ID | Plan | Wave | Requirement | Threat Ref | Secure Behavior | Test Type | Automated Command | File Exists | Status |
|---|---|---|---|---|---|---|---|---|---|
| 58-01-01 | 01 | 1 | P58-G0 | T-58-01 | Gate 0 `S1`/`S6`/`S8` verified or explicitly excepted | integration/contract | `api\.venv\Scripts\python.exe -m pytest tests\contracts\test_phase48_conformance.py -q` | ✅ (needs `jsonschema` approval) | ⬜ pending |
| 58-01-02 | 01 | 1 | P58-G0 | T-58-02 | Register `#2a`/`#2b` split & Phase 55 6 items merged; `STATE.md` synced to `HEAD` | static | `Select-String -Path docs\validation\real-server-validation-register.md -Pattern "HOSTED_LITE_BLOCKER"` | ✅ | ⬜ pending |
| 58-02-01 | 02 | 2 | P58-S1 | T-58-04 | `pki` refuses CA overwrite, sets custom SANs, `0600` keys, distinct SPIFFE client certs | unit | `go -C gateway test -v -count=1 ./cmd/pki/...` | ❌ W2 (`main_test.go`) | ⬜ pending |
| 58-02-02 | 02 | 2 | P58-S1 | T-58-05/06 | `zenvora-agent.service` uses required `EnvironmentFile`, no `--config`, default `:9443`, footprint within caps | unit/perf | `cargo test --manifest-path agent\Cargo.toml -p agent-core; powershell -NoProfile -ExecutionPolicy Bypass -File scripts\check-agent-footprint.ps1` | ✅ | ⬜ pending |
| 58-03-01 | 03 | 2 | P58-S1 | T-58-07/08/09 | `migrate seed` fail-closed; `bootstrap-hosted` rejects empty/`dev_app_pw`, idempotent, random `token_prefix`, `0600` token | unit | `go -C storage test -v -count=1 ./cmd/migrate/...` | ❌ W2 (`bootstrap_test.go`) | ⬜ pending |
| 58-04-01 | 04 | 3 | P58-S1 | T-58-10/11 | `bootstrap-hosted-lite.sh` uses `--entrypoint /usr/local/bin/pki`, runtime `id -u`/`id -g` (`10001:101`) `0750 root:${GATEWAY_GID}` PKI dir, `--user 0:0` + `ZENVORA_APP_DB_PASSWORD_FILE`, no `set -x`/xtrace | static | `wsl sh -n scripts/bootstrap-hosted-lite.sh` | ❌ W3 | ⬜ pending |
| 58-04-02 | 04 | 3 | P58-S1 | T-58-12 | Compose fails closed without env; publishes only `443`/`9443` with env; Valkey/SSE regression green | config/unit | `podman compose -f deploy/compose/compose.hosted-lite.yml config; api\.venv\Scripts\python.exe -m pytest api\tests\test_health_probe_valkey.py api\tests\test_gateway_sse_relay.py api\tests\test_workspace_status_u15.py -q` | ✅ | ⬜ pending |
| 58-05-01 | 05 | 4 | P58-S1 | T-58-13 | Live Linux VM deploy, `ss -tlnp`, internal `/readyz`, `zenvora_app` RLS, restart persistence, backup/restore drill | manual/live | `DEFERRED_TO_REAL_SERVER_VALIDATION` until Linux VM available | ❌ W4 | ⬜ pending |
| 58-05-02 | 05 | 4 | P58-S2 | T-58-14/15 | Outbound-only real Linux host (`2a`), real SNMP/Brocade target (`2b`), operator HTTPS UI/SSE/alert (`2c`) + honest report | manual/live | `DEFERRED_TO_REAL_SERVER_VALIDATION` until pilot targets available | ❌ W4 | ⬜ pending |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

---

## Wave 0 Requirements

- [ ] User approval to install `jsonschema>=4.23.0` (`api/requirements-dev.txt:4`) into `api\.venv` for Gate 0 `S6`.
- [ ] `gateway/cmd/pki/main_test.go` (created in Wave 2 alongside `D-58-08`).
- [ ] `storage/cmd/migrate/bootstrap_test.go` (created in Wave 2 alongside `D-58-09`).

---

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|---|---|---|---|
| Hosted Linux VM Stage 1 (`HOSTED_READY`) | P58-S1 | Requires genuine Linux VM (`>= 4 GiB` RAM, Podman/Docker Compose) and human security reviewer sign-off | Follow `docs/operations/hosted-lite-deployment-guide.md`; record `ss -tlnp`, internal `/readyz`, `zenvora_app` `\du` + RLS negative query, restart counts, and `backup-hosted-lite.sh` -> `restore-hosted-lite.sh` + mTLS reconnect in `docs/validation/phase-58-pilot-report.md`. |
| Outbound Pilot Stage 2a/2b/2c (`PILOT_VALIDATED`) | P58-S2 | Requires real Linux pilot host and real SNMP/Brocade target on a separate network | Follow Stage 2a/2b/2c checks in `docs/designs/phase-58-hosted-deployment-pilot-readiness.md`; record `LIVE_SYSTEM_TESTED` or `DEFERRED_TO_REAL_SERVER_VALIDATION` honestly in `docs/validation/phase-58-pilot-report.md`. |

---

## Validation Sign-Off

- [ ] All tasks have `<automated>` verify or Wave 0 / manual-only human gates
- [ ] Sampling continuity: no 3 consecutive tasks without automated verify
- [ ] Wave 0 covers `jsonschema` approval and new Go test files
- [ ] No watch-mode flags
- [ ] Feedback latency < 120s (local unit/static)
- [ ] `nyquist_compliant: false` until Gate 0 + Wave 2/3 tests exist and pass

**Approval:** pending

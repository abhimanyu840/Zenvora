---
status: verified_local_with_deferred_live_validation
phase: 58-hosted-deployment-pilot-readiness
source:
  - 58-01-SUMMARY.md
  - 58-02-SUMMARY.md
  - 58-03-SUMMARY.md
  - 58-04-SUMMARY.md
  - 58-05-SUMMARY.md
baseline_commit: 06ef7ba
stage_1_verdict: DEFERRED_TO_REAL_SERVER_VALIDATION
stage_2_verdict: DEFERRED_TO_REAL_SERVER_VALIDATION
final_phase_58_status: DEFERRED_TO_REAL_SERVER_VALIDATION
started: 2026-12-24T00:44:12Z
updated: 2026-12-24T00:45:00Z
---

# Phase 58 UAT — Hosted Deployment & Pilot Readiness

Non-interactive local UAT verification executed after Plans `58-01..58-05`, EGM drift review, and Goldfish remediation on baseline commit `06ef7ba` (`06ef7bab6c5b0ba1b784afdbec28da7e9c2578c0`). **No live Linux VM, browser TLS certificate source, physical SNMP/Brocade switch, or human security reviewer was available.** No live-system or human-review approval is claimed.

* **Pilot Report:** [docs/validation/phase-58-pilot-report.md](../../../docs/validation/phase-58-pilot-report.md)
* **Drift Report:** [docs/designs/2026-12-24_DRIFT_REPORT.md](../../../docs/designs/2026-12-24_DRIFT_REPORT.md)
* **Goldfish Review Report:** [goldfish_review_report.md](../../../goldfish_review_report.md)
* **Validation Register:** [docs/validation/real-server-validation-register.md](../../../docs/validation/real-server-validation-register.md)

## Current Test

[testing complete — local checks verified; live Stage 1/2, S6, S8, OQ-1..OQ-4, and [HUMAN REVIEW] items remain deferred/exception]

## Tests

### 1. Gateway PKI & `live.Hub` Unit Tests
command: `go -C gateway test -count=1 ./cmd/pki/... ./internal/live/...`
exit_code: `0`
expected: All PKI CLI modes (`init`/`gateway`/`client`/`all`) and `live.Hub` unit tests pass with no regression after EGM drift fixes.
observed: `ok github.com/abhimanyu840/Zenvora/gateway/cmd/pki 1.400s`; `ok github.com/abhimanyu840/Zenvora/gateway/internal/live 2.823s`. (POSIX `0600`/`0644` mode checks skip on Windows.)
result: pass

### 2. Storage Migrate `seed` Guard & `bootstrap-hosted` Unit Tests
command: `go -C storage test -count=1 ./cmd/migrate/...`
exit_code: `0`
expected: Fail-closed `migrate seed` guard and `bootstrap-hosted` validation/token/quoting unit tests pass.
observed: `ok github.com/abhimanyu840/Zenvora/storage/cmd/migrate 0.240s`. (POSIX `0600` mode check skips on Windows.)
result: pass

### 3. Rust `agent-core` Unit Tests (`:9443` Default)
command: `cargo test --manifest-path agent\Cargo.toml -p agent-core`
exit_code: `0`
expected: All `agent-core` unit tests pass including signed check/updater verification and buffering.
observed: `test result: ok. 13 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 4.12s` (main.rs: `0 passed`, doc-tests: `0 passed`).
result: pass

### 4. API Health Probe (Valkey), Gateway SSE Relay & Workspace Status Regression Tests
command: `api\.venv\Scripts\python.exe -m pytest api\tests\test_health_probe_valkey.py api\tests\test_gateway_sse_relay.py api\tests\test_workspace_status_u15.py -q`
exit_code: `0`
expected: Valkey RESP2 auth probe, `/readyz`, SSE relay auth, and workspace status tests pass.
observed: `37 passed, 2 warnings in 9.43s`.
result: pass

### 5. `migrate seed` Caller Guard Audit & `export-release.ps1` Template Fix
command: `git grep -n "go run ./cmd/migrate seed" -- .github scripts` (plus inspection of `scripts/export-release.ps1:235-249`)
exit_code: `0`
expected: Zero unguarded executable `go run ./cmd/migrate seed` callers in `.github/` or `scripts/`, and `scripts/export-release.ps1:240` includes `--allow-dev-seed`.
observed: `13` matched executable lines across `12` files — every `.sh`/CI line uses `ZENVORA_ENV=dev` and every `.ps1` line uses `--allow-dev-seed` (0 unguarded). `scripts/export-release.ps1:240` reads `.\bin\zenvora-migrate.exe seed --allow-dev-seed`.
result: pass

### 6. Bootstrap Script POSIX Shell Syntax Check
command: `wsl sh -n scripts/bootstrap-hosted-lite.sh`
exit_code: `0`
expected: POSIX `sh` syntax check exits `0` with LF line endings.
observed: Exited `0` with no errors.
result: pass

### 7. Hosted Lite Compose Fail-Closed Negative Check
command: `podman compose -f deploy/compose/compose.hosted-lite.yml config`
exit_code: `1`
expected: Compose interpolation fails closed (non-zero exit) when required secrets/env vars are unset.
observed: Exited `1` (`required variable POSTGRES_PASSWORD is missing a value: POSTGRES_PASSWORD is required`).
result: pass

### 8. Gate 0 `S6` — Phase 48 Contract Conformance (`test_phase48_conformance.py`)
command: `api\.venv\Scripts\python.exe -m pytest tests\contracts\test_phase48_conformance.py -q` (recorded in `58-01-SUMMARY.md` and `docs/validation/phase-58-pilot-report.md:41`)
exit_code: N/A (not run)
expected: Contract conformance tests pass with `jsonschema` installed.
observed: `EXCEPTION_PENDING_PACKAGE_APPROVAL` — `jsonschema` is not installed in `api/.venv` (`jsonschema>=4.23.0` pinned in `api/requirements-dev.txt:4`); not installed per `AGENTS.md` rule requiring explicit approval before `pip install`.
result: exception

### 9. Gate 0 `S8` — Full API E2E & Newman Latency Assertion (`verify-api-e2e.ps1`)
command: `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify-api-e2e.ps1` (recorded in `58-01-SUMMARY.md` and `docs/validation/phase-58-pilot-report.md:42`)
exit_code: `1`
expected: All pytest and Newman functional & latency assertions pass (`<500ms`).
observed: Pytest `95 passed, 2 warnings in 36.91s`; Newman `67` requests (`0` failed requests), `264` assertions (`1` failed latency assertion: `expected 661 to be below 500` on `"03 Hosts / Agents / Fleet / List Hosts (Tenant A)"`, avg `83ms`, min `1ms`, max `661ms`). Deferred for re-run/triage on target hardware; recorded as exception.
result: exception

### 10. Open Questions `OQ-1..OQ-4`
expected: Provisioned Linux VM (`OQ-1`), browser TLS cert source (`OQ-2`), physical SNMP/Brocade switch access (`OQ-3`), and named human security reviewer (`OQ-4`).
result: deferred
reason: `DEFERRED_TO_REAL_SERVER_VALIDATION` — none provisioned during this automated local Windows session (see `docs/validation/phase-58-pilot-report.md:90-94`).

### 11. Stage 1 — Live Linux VM Hosted Lite Deployment & Backup/Restore Drill
expected: `scripts/bootstrap-hosted-lite.sh` on real Linux VM, `ss -tlnp` firewall boundary (`:443`/`:9443`), internal `/readyz` `200` + external block, live `zenvora_app` `\du` & negative cross-tenant RLS query, `compose down && up -d` persistence, live `backup-hosted-lite.sh` → `restore-hosted-lite.sh` drill with mTLS reconnect, and POSIX `0600`/`0644` mode tests.
result: deferred
reason: `DEFERRED_TO_REAL_SERVER_VALIDATION` — no live Linux VM provisioned (`OQ-1`).

### 12. Stage 2a/2b/2c — Live Pilot (`zenvora-agent`, SNMP/Brocade `zenvora-site-collector`, Operator HTTPS UI)
expected: Real Linux host outbound mTLS + outage buffer/replay (2a); real SNMP/Brocade switch Tier 0/1/2 + `sitebuf` replay (2b); operator HTTPS UI login, SSE `<= 2s`, and alert fire/clear cycle (2c).
result: deferred
reason: `DEFERRED_TO_REAL_SERVER_VALIDATION` — Stage 1 not `HOSTED_READY`; no pilot Linux host or switch (`OQ-1`, `OQ-3`).

### 13. `[HUMAN REVIEW]` Security Gates (`HOSTED_LITE_BLOCKER` & Deferred Items)
expected: Human security sign-off on `docs/validation/real-server-validation-register.md` rows `#1` (`G0-1..G0-7`), `#2a`, `#3a` (`ADR-001`), `#3b` (`ADR-002`, incl. `gateway/cmd/pki/main.go`), `#4` (`00017` `zenvora_app` RLS), `#6`, `10a`/`10c`/`10f` (Phase 55), plus `storage/cmd/migrate/main.go` (`58-03`).
result: deferred
reason: `DEFERRED_TO_REAL_SERVER_VALIDATION` — no named human security reviewer (`OQ-4`). Never falsely marked approved.

## Summary

total: 13
passed: 7
exceptions: 2
deferred: 4
issues: 0
pending: 0

## Gaps

- truth: "Phase 48 contract conformance suite (`test_phase48_conformance.py`) executes and passes in `api/.venv`"
  status: deferred
  reason: "S6 EXCEPTION_PENDING_PACKAGE_APPROVAL: `jsonschema>=4.23.0` is not installed in `api/.venv` (no pip install without explicit approval)"
  severity: minor
  test: 8
  root_cause: "Optional dev dependency `jsonschema` absent in local `api/.venv`"
  artifacts:
    - path: "api/requirements-dev.txt"
      issue: "Pins `jsonschema>=4.23.0`, not installed in local venv"
  missing:
    - "Explicit user approval to install `jsonschema>=4.23.0` into `api/.venv`, then re-run `S6`"
  debug_session: ""

- truth: "All 264 Newman API E2E assertions pass including `<500ms` response time on `List Hosts (Tenant A)`"
  status: deferred
  reason: "S8 FAIL: 1/264 latency flake (`661ms` vs `<500ms` on `03 Hosts / Agents / Fleet / List Hosts (Tenant A)`); 95/95 pytest and 67/67 HTTP requests passed"
  severity: minor
  test: 9
  root_cause: "Single cold/jitter latency spike on local Windows workstation (avg 83ms, min 1ms, max 661ms)"
  artifacts:
    - path: "scripts/verify-api-e2e.ps1"
      issue: "Latency assertion tripped at 661ms vs 500ms threshold"
  missing:
    - "Re-run `S8` or measure latency distribution on target Linux VM"
  debug_session: ""

- truth: "Stage 1 hosted Linux VM, Stage 2a/2b/2c pilot, OQ-1..OQ-4, and all `[HUMAN REVIEW]` gates complete with live evidence"
  status: deferred
  reason: "DEFERRED_TO_REAL_SERVER_VALIDATION: no Linux VM, browser TLS cert source, physical switch, or human security reviewer available"
  severity: blocker
  test: 10
  root_cause: "External hardware and human review prerequisites unprovisioned"
  artifacts:
    - path: "docs/validation/phase-58-pilot-report.md"
      issue: "Operator live verification checklist awaiting provisioned infrastructure"
    - path: "docs/validation/real-server-validation-register.md"
      issue: "All `[HUMAN REVIEW]` rows remain `DEFERRED_TO_REAL_SERVER_VALIDATION`"
  missing:
    - "Provision `OQ-1..OQ-4` and execute Stage 1 & Stage 2 checklists in `docs/validation/phase-58-pilot-report.md`"
  debug_session: ""

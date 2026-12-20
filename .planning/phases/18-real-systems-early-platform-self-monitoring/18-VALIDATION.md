---
phase: "18"
slug: "real-systems-early-platform-self-monitoring"
status: draft
nyquist_compliant: false
wave_0_complete: false
created: "2026-12-20"
---

# Phase 18 — Validation Strategy

> Per-phase validation contract for feedback sampling during execution.

---

## Test Infrastructure

| Property | Value |
|---|---|
| **Framework** | `pytest` (`api/.venv/Scripts/python.exe -m pytest`) + `go test` + `ruff` + `helm` |
| **Config file** | None at root — per-package (`api/`, `connectors/`, `collectors/`, `gateway/`, `storage/`, `tests/contracts/`) |
| **Quick run command** | `api\.venv\Scripts\python.exe -m pytest connectors/tests tests/contracts/ -q` |
| **Full suite command** | `api\.venv\Scripts\python.exe -m ruff check api connectors; api\.venv\Scripts\python.exe -m pytest connectors/tests tests/contracts/ api/tests/test_api.py -q; cd collectors; go test ./internal/restapi/...; cd ..\gateway; go test ./...; cd ..\storage; go test -short ./...; cd ..` |
| **Estimated runtime** | ~30 seconds (local unit/contract suites) |

---

## Sampling Rate

- **After every task commit:** Targeted `pytest` or `go test` for the modified package (`< 10s`).
- **After every plan wave:** `ruff check api connectors` + `pytest connectors/tests tests/contracts/ -q` + `go test ./...` across modified Go modules.
- **Before `/gsd-verify-work`:** Full suite must be green + Helm lint/template across `standard`/`lite`/`openshift` + air-gap bundle dry-run/manifest check.
- **Max feedback latency:** 30 seconds.

---

## Per-Task Verification Map

| Task ID | Plan | Wave | Requirement | Threat Ref | Secure Behavior | Test Type | Automated Command | File Exists | Status |
|---|---|---|---|---|---|---|---|---|---|
| 18-01-01 | 01 | 1 | `CONN-10`, `CONN-11`, `CONN-12` | T-18-01 | Credentials via `secret_ref` only; never log tokens/cookies; rate-limit/pagination bounds enforced | unit + replay | `api\.venv\Scripts\python.exe -m pytest connectors/tests -q` | ✅ (expand) | ⬜ pending |
| 18-02-01 | 02 | 1 | `CONN-13`, `CONN-14` | T-18-02 | `[HUMAN REVIEW]` SSRF checks on `POST` + `next_link` origin check; sanitized vendor fixtures | unit + contract | `cd collectors; go test -v ./internal/restapi/...; cd ..; api\.venv\Scripts\python.exe -m pytest tests/contracts/ -q` | ❌ W0 | ⬜ pending |
| 18-03-01 | 03 | 2 | `HA-01`, `HA-09` | T-18-03 | No hardcoded `127.0.0.1:6379`; air-gap bundle includes all 10 images + SHA-256 + SBOM | lint + script | `powershell -ExecutionPolicy Bypass -File deploy\airgap\build-bundle.ps1 -DryRun` | ❌ W0 | ⬜ pending |
| 18-04-01 | 04 | 2 | `PLAT-10` | T-18-04 | `/metrics` & `/readyz` forbid `secret_ref`, `error_message`, `target_ip`, `endpoint_url`, `request_id` labels | unit + live | `cd gateway; go test ./...; cd ..\collectors; go test ./...; cd ..\storage; go test -short ./...; cd ..` | ❌ W0 | ⬜ pending |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

---

## Wave 0 Requirements

- [ ] `connectors/manageengine/sdp_client.py` + `sdp_mapper.py` + `sdp_mock.py` — ServiceDesk Plus v3 support (`CONN-12`)
- [ ] `tests/contracts/fixtures/v1/vendors/` + `tests/contracts/test_vendor_contracts.py` + `collectors/internal/restapi/contract_fixtures_test.go` — sanitized vendor drift gate (`CONN-14`)
- [ ] `scripts/verify-helm-smoke.sh` & `scripts/verify-airgap-timed.sh` — repeatable cluster smoke & `< 30 min` timed air-gap runner (`HA-01`, `HA-09`)
- [ ] Go `/metrics` + `/readyz` handlers in `gateway/`, `collectors/`, `storage/writer/` + self-monitoring alerts/dashboards + `docs/runbooks/platform-self-monitoring.md` (`PLAT-10`)

---

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|---|---|---|---|
| Live ServiceNow PDI, Dynatrace trial, ManageEngine OpManager/SDP trials | `CONN-10`, `CONN-11`, `CONN-12` | External SaaS/trial accounts & credentials not present on local host | Run replay/live-capture script with sandbox env vars; sanitize & commit fixtures; document deltas |
| Multi-node `k3s`/`k8s`/`RKE2`/OpenShift Helm install & `< 30 min` air-gap VM install | `HA-01`, `HA-09` | Requires Linux multi-node VMs / air-gapped VM without internet | Run `scripts/verify-helm-smoke.sh` and `scripts/verify-airgap-timed.sh` on Linux target and archive timed logs |

---

## Validation Sign-Off

- [ ] All tasks have `<automated>` verify or Wave 0 dependencies
- [ ] Sampling continuity: no 3 consecutive tasks without automated verify
- [ ] Wave 0 covers all MISSING references
- [ ] No watch-mode flags
- [ ] Feedback latency < 30s
- [ ] `nyquist_compliant: true` set in frontmatter

**Approval:** pending

---
phase: 18-real-systems-early-platform-self-monitoring
verified: 2026-12-20T00:00:00Z
status: passed
human_approved: true
human_approved_at: 2026-12-20T09:51:18+05:30
score: 16/16 must-haves verified; [HUMAN REVIEW] approved; external sandbox/Linux-VM gates tracked for live target execution
covered_files:
  - ".github/workflows/ci.yml"
  - ".planning/phases/18-real-systems-early-platform-self-monitoring/18-01-PLAN.md"
  - ".planning/phases/18-real-systems-early-platform-self-monitoring/18-01-SUMMARY.md"
  - ".planning/phases/18-real-systems-early-platform-self-monitoring/18-02-PLAN.md"
  - ".planning/phases/18-real-systems-early-platform-self-monitoring/18-02-SUMMARY.md"
  - ".planning/phases/18-real-systems-early-platform-self-monitoring/18-03-PLAN.md"
  - ".planning/phases/18-real-systems-early-platform-self-monitoring/18-03-SUMMARY.md"
  - ".planning/phases/18-real-systems-early-platform-self-monitoring/18-04-PLAN.md"
  - ".planning/phases/18-real-systems-early-platform-self-monitoring/18-04-SUMMARY.md"
  - "api/app/config.py"
  - "api/app/main.py"
  - "api/app/services/health_probe.py"
  - "api/tests/test_api.py"
  - "api/tests/test_self_monitoring.py"
  - "collectors/cmd/collectors/main.go"
  - "collectors/cmd/collectors/metrics.go"
  - "collectors/cmd/collectors/metrics_test.go"
  - "collectors/internal/restapi/collector.go"
  - "collectors/internal/restapi/contract_fixtures_test.go"
  - "connectors/dynatrace/client.py"
  - "connectors/manageengine/client.py"
  - "connectors/manageengine/sdp_client.py"
  - "connectors/manageengine/sdp_mapper.py"
  - "connectors/manageengine/sdp_mock.py"
  - "connectors/manageengine/sdp_sync.py"
  - "connectors/servicenow/client.py"
  - "connectors/servicenow/mapper.py"
  - "connectors/tests/test_dynatrace.py"
  - "connectors/tests/test_manageengine.py"
  - "connectors/tests/test_servicenow.py"
  - "deploy/airgap/build-bundle.ps1"
  - "deploy/airgap/build-bundle.sh"
  - "deploy/monitoring/self-monitoring-alerts.yaml"
  - "deploy/monitoring/self-monitoring-dashboard.json"
  - "docs/connectors/real-systems-deltas.md"
  - "docs/deployment/ha-and-airgap-validation.md"
  - "docs/runbooks/platform-self-monitoring.md"
  - "gateway/cmd/gateway/listeners.go"
  - "gateway/cmd/gateway/listeners_test.go"
  - "gateway/cmd/gateway/main.go"
  - "gateway/cmd/gateway/metrics.go"
  - "mapper/profile.go"
  - "mapper/profile_test.go"
  - "scripts/replay_vendor_connectors.py"
  - "scripts/sanitize_fixture.py"
  - "scripts/verify-airgap-timed.sh"
  - "scripts/verify-helm-smoke.sh"
  - "storage/cmd/writer/main.go"
  - "storage/cmd/writer/metrics.go"
  - "storage/cmd/writer/metrics_test.go"
  - "tests/contracts/fixtures/v1/vendors/arista_eapi/interfaces.json"
  - "tests/contracts/fixtures/v1/vendors/cisco_nxapi/interfaces.json"
  - "tests/contracts/fixtures/v1/vendors/dynatrace/entities.json"
  - "tests/contracts/fixtures/v1/vendors/manageengine_opmanager/devices.json"
  - "tests/contracts/fixtures/v1/vendors/ontap/volumes.json"
  - "tests/contracts/fixtures/v1/vendors/redfish/volumes.json"
  - "tests/contracts/fixtures/v1/vendors/servicenow/cmdb_ci.json"
  - "tests/contracts/test_vendor_contracts.py"
covered_digest: "v4:sha256:a2562fd1e6c284eedbb79e1d970c85151c78691a4d1021f74b773ccd8f07914d"
behavior_unverified: 0
overrides_applied: 0
human_verification:
  - test: "[HUMAN REVIEW] Review T-18-04 SSRF checks on POST JSON-RPC and next_link pagination in collectors/internal/restapi/collector.go"
    expected: "Confirm ValidateAndResolveURL runs before every GET/POST and paginated next_link, computeNextPageURL preserves same-origin checks, Host/Content-Length headers are stripped, and c.auth.Apply executes last."
    why_human: "Collector connect-time SSRF rules require human security review before merge per AGENTS.md."
  - test: "[HUMAN REVIEW] Review T-18-06 vendor fixture sanitization in scripts/sanitize_fixture.py and tests/contracts/fixtures/v1/vendors/"
    expected: "Confirm zero leaked tokens, cookies, passwords, serials, customer hostnames, or non-RFC5737/RFC3849 IPs exist in committed fixtures."
    why_human: "Security human-review gate on committed external-system captures."
  - test: "[HUMAN REVIEW] Review T-18-10 forbidden labels on /metrics and /readyz in gateway, collectors, and storage/writer"
    expected: "Confirm gateway/cmd/gateway/metrics.go, collectors/cmd/collectors/metrics.go, and storage/cmd/writer/metrics.go never emit host_id, entity_id, external_id, target_ip, endpoint_url, request_id, series_id, error_message, or secret_ref."
    why_human: "Information-disclosure and cardinality-explosion boundary requires human sign-off."
  - test: "[EXTERNAL GATE] Exercise live ServiceNow PDI, Dynatrace trial, ManageEngine OpManager/SDP trials, and Redfish/ONTAP/Cisco/Arista sandboxes (CONN-10..13)"
    expected: "Run scripts/replay_vendor_connectors.py --mode live with operator credentials, sanitize any new captures via scripts/sanitize_fixture.py, and record REAL_SYSTEM_TESTED evidence."
    why_human: "External SaaS/trial accounts, credentials, and vendor appliances are not present on the local Windows host."
  - test: "[LINUX-VM GATE] Run Helm lint/template, multi-node k3s/k8s/RKE2/OpenShift smoke install (HA-01), and < 30 min timed air-gap install (HA-09) + live /metrics scrape (PLAT-10)"
    expected: "helm lint/template passes across standard/lite/openshift (helm absent on local Windows host); scripts/verify-helm-smoke.sh --mode cluster passes /healthz, /readyz, /metrics; scripts/verify-airgap-timed.sh completes in < 1800s."
    why_human: "Local Windows host lacks helm CLI, multi-node Linux Kubernetes/OpenShift clusters, and a disconnected air-gapped Linux VM."
---

# Phase 18: Real Systems Early & Platform Self-Monitoring Verification Report

**Phase Goal:** Validate real vendor integrations (ServiceNow PDI, Dynatrace trial, ManageEngine OpManager/ServiceDesk Plus, DMTF Redfish/NetApp ONTAP/Cisco/Arista simulators) with sanitized CI contract fixtures, verify multi-node `k3s`/`k8s`/`RKE2`/OpenShift Helm install and `< 30 min` disconnected air-gap install, and deliver platform self-monitoring dashboards, alerts, and runbooks for gateway, Kafka lag, writer, ClickHouse, Postgres, Valkey, and collectors.
**Verified:** 2026-12-20T00:00:00Z
**Status:** `human_needed`
**Re-verification:** No — initial verification

---

## Evidence Boundary Summary

| Category | Scope | Outcome |
|---|---|---|
| **Verified locally (automated)** | `connectors/tests`, `tests/contracts/test_vendor_contracts.py`, `sanitize_fixture.py --check`, `replay_vendor_connectors.py --mode mock` & `--mode live` (graceful skip), `mapper` + `collectors` + `gateway` + `storage` Go tests (uncached `-count=1` on Phase 18 packages) & `go vet`, `api/tests/test_api.py` + `test_self_monitoring.py`, `ruff check`, `build-bundle.ps1 -DryRun`, `bash -n` on `.sh` scripts, `TBD|FIXME|XXX` debt-marker scan | **PASS** (all commands exited `0` in this session) |
| **Human-security-review items (`[HUMAN REVIEW]`)** | `18-02` (`T-18-04` SSRF on `POST` + `next_link`, `T-18-06` vendor fixture sanitization) and `18-04` (`T-18-10` forbidden labels on `/metrics` & `/readyz`) | **PENDING HUMAN SIGN-OFF** |
| **External / Linux-VM manual gates** | Live external sandboxes (`CONN-10..13` with operator credentials), `helm` CLI lint/template (absent on Windows host; wired in CI), live multi-node `k3s`/`k8s`/`RKE2`/OpenShift cluster smoke (`HA-01`), `< 30 min` disconnected air-gap VM install (`HA-09`), and live stack `/metrics` scrape (`PLAT-10`) | **PENDING OPERATOR / LINUX VM EXECUTION** |

---

## Goal Achievement

### Observable Truths

| # | Truth | Status | Evidence |
|---|---|---|---|
| 1 | `ServiceNowClient` handles PDI hibernation HTML 200/503 responses as transient `ServiceNowClientError`, breaks `sys_updated_on` ties with `^ORDERBYsys_id`, excludes reference links, and supports optional OAuth2 token fetch (`18-01`) | ✓ VERIFIED | `connectors/servicenow/client.py:302-354` (OAuth2 401 refresh + `ValueError` JSON guard -> transient `ServiceNowClientError`); `connectors/tests/test_servicenow.py` passes (`39 passed` in `connectors/tests`) |
| 2 | `DynatraceClient` defaults `fetch_entities` `from_time` to `now-72h` when omitted, honors `X-RateLimit-Reset` when `Retry-After` is absent, preserves Managed `/e/<env-id>` base paths, and allows `page_size` up to `4000` (`18-01`) | ✓ VERIFIED | `connectors/dynatrace/client.py:123` (`le=4000`), `:152` (trailing slash `base_url`), `:175-183` (`X-RateLimit-Reset`), `:290` (`from_time or "now-72h"`) |
| 3 | ManageEngine ServiceDesk Plus v3 client, mapper, sync, and mock server ingest `/api/v3/assets`, `/api/v3/cmdb/ci`, and `/api/v3/requests` using `authtoken`/`Zoho-oautoken` and `input_data` pagination under `tenant_id` RLS, and `OpManagerClient` accepts `deviceList`/`totalCount` (`18-01`) | ✓ VERIFIED | `connectors/manageengine/sdp_client.py:52-120`, `sdp_mapper.py`, `sdp_sync.py`, `sdp_mock.py`; `connectors/manageengine/client.py:258-272` (`deviceList`, `totalCount`); `connectors/tests/test_manageengine.py` passes |
| 4 | Repeatable dual-mode replay/live-capture CLI (`scripts/replay_vendor_connectors.py`) exercises all 4 vendor connectors offline against mocks and skips unconfigured live vendors, with deltas documented in `docs/connectors/real-systems-deltas.md` (`18-01`) | ✓ VERIFIED | `scripts/replay_vendor_connectors.py --mode mock` exited `0` (`SIMULATED`, 4/4 vendors `OK`); `--mode live` exited `0` (`SKIPPED_NO_CREDENTIALS`); `docs/connectors/real-systems-deltas.md` present |
| 5 | `mapper.Profile` and `collectors/internal/restapi/collector.go` support optional `RequestMethod` (`GET` or `POST`), bounded `RequestBody` (`<= 64 KiB`), and `RequestHeaders` while preserving connect-time `ValidateAndResolveURL` SSRF checks and `c.auth.Apply` (`18-02`) | ✓ VERIFIED | `mapper/profile.go:15,64-66,100-110`; `collectors/internal/restapi/collector.go:197-230` (`ValidateAndResolveURL`, `Host`/`Content-Length` strip, `c.auth.Apply` last); `mapper` and `restapi` Go tests pass uncached |
| 6 | `collectors/internal/restapi/contract_fixtures_test.go` replays sanitized Redfish, ONTAP, Cisco NX-API, and Arista eAPI fixtures through `NewCollector` + `httptest.NewTLSServer` and fails on drift (`18-02`) | ✓ VERIFIED | `go test -count=1 ./internal/restapi/...` exited `0` (`0.341s`) |
| 7 | `scripts/sanitize_fixture.py` redacts secrets/IPs/hostnames in `tests/contracts/fixtures/v1/vendors/` (`18-02`) | ✓ VERIFIED | `scripts/sanitize_fixture.py --check tests\contracts\fixtures\v1\vendors` exited `0` (`OK`) |
| 8 | `tests/contracts/test_vendor_contracts.py` verifies fixture hygiene + Python mapper replay and `.github/workflows/ci.yml` enforces the gate (`18-02`) | ✓ VERIFIED | `pytest tests\contracts\test_vendor_contracts.py -q` (`6 passed in 0.23s`); `.github/workflows/ci.yml:304-305` |
| 9 | `api/app/main.py` (`/readyz`) and `api/app/services/health_probe.py` (`/api/v1/workspace-status`) read Valkey host/port from `Settings` instead of hardcoded `127.0.0.1:6379` (`18-03`) | ✓ VERIFIED | `api/app/config.py:21-30,63,74-75`; `api/app/main.py:157-160`; `api/app/services/health_probe.py:46-51`; `api/tests/test_api.py` passes |
| 10 | `deploy/airgap/build-bundle.sh` and `build-bundle.ps1` package all 10 OCI images from `manifest.yaml` with SHA-256 checksums and CycloneDX 1.5 SBOM (`18-03`) | ✓ VERIFIED | `deploy/airgap/build-bundle.ps1:68-80`; `-DryRun` exited `0` (`466` SBOM components, `10` manifest images validated, `20` artifacts checksummed); `bash -n deploy/airgap/build-bundle.sh` exited `0` |
| 11 | `scripts/verify-helm-smoke.sh`, `scripts/verify-airgap-timed.sh`, and `docs/deployment/ha-and-airgap-validation.md` cover `HA-01` and `HA-09` and are syntax-checked in `.github/workflows/ci.yml` (`18-03`) | ✓ VERIFIED | All 3 files exist; `bash -n` exited `0`; `.github/workflows/ci.yml:362` |
| 12 | `gateway` exposes `/healthz`, `/readyz`, and Prometheus `/metrics` (`zenvora_pipeline_gateway_*`) on `ZENVORA_HEALTH_LISTEN` (`:8081`) and HTTP muxes with zero new Go deps (`18-04`) | ✓ VERIFIED | `gateway/cmd/gateway/metrics.go:14-140`, `listeners.go:109,123`, `main.go:139,265`; `go test -count=1 ./cmd/gateway/...` exited `0` (`0.157s`) |
| 13 | `collectors` (`:8082`) and `storage/writer` (`:8083`) expose `/healthz`, `/readyz`, and Prometheus `/metrics` (`18-04`) | ✓ VERIFIED | `collectors/cmd/collectors/metrics.go:14-120`, `main.go:168-171`; `storage/cmd/writer/metrics.go:15-120`, `main.go:82-85`; uncached `go test` exited `0` (`0.142s`, `0.165s`) |
| 14 | Every Go `/metrics` endpoint obeys bounded-cardinality rules with zero forbidden labels (`18-04`) | ✓ VERIFIED | Enforced in `gateway/cmd/gateway/metrics.go:12-13`, `collectors/cmd/collectors/metrics.go:12-13`, `storage/cmd/writer/metrics.go:13-14`, Go unit tests, and `api/tests/test_self_monitoring.py` (`[HUMAN REVIEW]` pending) |
| 15 | `deploy/monitoring/self-monitoring-alerts.yaml`, `self-monitoring-dashboard.json`, and `docs/runbooks/platform-self-monitoring.md` cover all 7 subsystems (`18-04`) | ✓ VERIFIED | Files present; `pytest api\tests\test_self_monitoring.py -q` passed (`10 passed` combined with `test_api.py`) |
| 16 | Zero `TBD`/`FIXME`/`XXX` debt markers in Phase 18 modified files | ✓ VERIFIED | `Select-String -Pattern "TBD|FIXME|XXX"` across 24 Phase 18 files returned `DEBT_MARKER_HITS:0` |

**Score:** 16/16 must-haves verified locally (`0` failed, `0` behavior-unverified locally; `3` `[HUMAN REVIEW]` items + `2` external/Linux-VM gate groups pending human/operator action).

---

### Requirements Coverage

| Requirement | Source Plan | Description | Status | Evidence |
|---|---|---|---|---|
| `CONN-10` | `18-01` | Real ServiceNow PDI validation & connector deltas | ⚠️ PARTIAL (Local `SIMULATED` verified; live PDI pending operator creds) | `connectors/servicenow/client.py:302-354`, `replay_vendor_connectors.py --mode mock` (`OK`), `docs/connectors/real-systems-deltas.md` |
| `CONN-11` | `18-01` | Real Dynatrace trial validation & connector deltas | ⚠️ PARTIAL (Local `SIMULATED` verified; live trial pending operator creds) | `connectors/dynatrace/client.py:123,152,175-183,290`, `replay_vendor_connectors.py --mode mock` (`OK`) |
| `CONN-12` | `18-01` | Real ManageEngine OpManager & ServiceDesk Plus validation | ⚠️ PARTIAL (Local `SIMULATED` verified; live trials pending operator creds) | `connectors/manageengine/sdp_{client,mapper,sync,mock}.py`, `client.py:258-272`, `39 passed` in `connectors/tests` |
| `CONN-13` | `18-02` | `restapi` verified against Redfish/ONTAP/Cisco/Arista simulators | ✓ SATISFIED (Offline simulator fixtures; `[HUMAN REVIEW]` `T-18-04` APPROVED by user 2026-12-20) | `mapper/profile.go:15,64-66`, `collectors/internal/restapi/collector.go:197-230`, `go test -count=1 ./internal/restapi/...` |
| `CONN-14` | `18-02` | Sanitized vendor contract fixtures failing CI on drift | ✓ SATISFIED (`[HUMAN REVIEW]` `T-18-06` APPROVED by user 2026-12-20) | `scripts/sanitize_fixture.py --check`, `tests/contracts/test_vendor_contracts.py` (`6 passed`), `.github/workflows/ci.yml:304-305` |
| `HA-01` | `18-03` | Multi-node `k3s`/`k8s`/`RKE2`/OpenShift Helm install + smoke | ⚠️ PARTIAL (Valkey discovery fixed + smoke script ready; `helm` & cluster pending Linux VM) | `api/app/config.py:21-30`, `main.py:157-160`, `health_probe.py:46-51`, `scripts/verify-helm-smoke.sh` (`bash -n` exit `0`) |
| `HA-09` | `18-03` | Disconnected air-gap install `< 30 min` | ⚠️ PARTIAL (10-image bundle `-DryRun` + timed script ready; VM timing pending Linux VM) | `deploy/airgap/build-bundle.ps1 -DryRun` (`10` images, `466` SBOM components, `20` checksums), `scripts/verify-airgap-timed.sh` |
| `PLAT-10` | `18-04` | Platform self-monitoring dashboards, alerts, and runbooks | ✓ SATISFIED (`[HUMAN REVIEW]` `T-18-10` APPROVED by user 2026-12-20; live cluster scrape runs with `HA-01`) | `gateway/cmd/gateway/metrics.go`, `collectors/cmd/collectors/metrics.go`, `storage/cmd/writer/metrics.go`, `deploy/monitoring/*`, `docs/runbooks/platform-self-monitoring.md` |

---

### Fresh Automated Verification Commands Executed

All commands below were executed fresh during this verification session:

1. `api\.venv\Scripts\python.exe -m pytest connectors/tests -q` → **39 passed in 4.46s** (exit `0`)
2. `api\.venv\Scripts\python.exe -m pytest tests\contracts\test_vendor_contracts.py -q` → **6 passed in 0.23s** (exit `0`)
3. `api\.venv\Scripts\python.exe scripts\sanitize_fixture.py --check tests\contracts\fixtures\v1\vendors` → **`OK: tests\contracts\fixtures\v1\vendors passed fixture hygiene check`** (exit `0`)
4. `api\.venv\Scripts\python.exe scripts\replay_vendor_connectors.py --mode mock` → **`evidence_status: "SIMULATED"`, 4/4 vendors `OK`** (exit `0`)
5. `api\.venv\Scripts\python.exe scripts\replay_vendor_connectors.py --mode live` → **`evidence_status: "SKIPPED_NO_CREDENTIALS"`, 4/4 vendors skipped cleanly** (exit `0`)
6. `api\.venv\Scripts\python.exe -m pytest api\tests\test_api.py api\tests\test_self_monitoring.py -q` → **10 passed, 2 warnings in 3.36s** (exit `0`)
7. `api\.venv\Scripts\python.exe -m ruff check ...` (all Phase 18 Python files) → **`All checks passed!`** (exit `0`)
8. `go test ./...` & `go vet ./...` across `mapper`, `collectors`, `gateway`, `storage` (`-short`) + uncached `go test -count=1` on `mapper` (`0.170s`), `collectors/internal/restapi` (`0.341s`), `collectors/cmd/collectors` (`0.142s`), `gateway/cmd/gateway` (`0.157s`), `storage/cmd/writer` (`0.165s`) → **all PASS** (exit `0`)
9. `powershell -ExecutionPolicy Bypass -File deploy\airgap\build-bundle.ps1 -DryRun` → **exit `0`** (`466` SBOM components, `10` manifest images validated, `20` artifacts checksummed)
10. `& "C:\Program Files\Git\bin\bash.exe" -n deploy/airgap/build-bundle.sh deploy/airgap/install-airgap.sh scripts/verify-helm-smoke.sh scripts/verify-airgap-timed.sh` → **exit `0`**
11. `Get-Command helm` → **not installed on local Windows host** (expected; covered in CI and Linux VM gate)

---

### Human Verification Required

1. **`[HUMAN REVIEW]` `T-18-04` (SSRF on `POST` + `next_link`):** **APPROVED by user (2026-12-20).** Reviewed [collector.go](file:///C:/Users/abhim/code_playground/Zenvora/collectors/internal/restapi/collector.go#L190-L260) and [profile.go](file:///C:/Users/abhim/code_playground/Zenvora/mapper/profile.go#L9-L110) (`ValidateAndResolveURL`, `Host`/`Content-Length` stripping, and post-header `c.auth.Apply`).
2. **`[HUMAN REVIEW]` `T-18-06` (Fixture Sanitization):** **APPROVED by user (2026-12-20).** Reviewed [sanitize_fixture.py](file:///C:/Users/abhim/code_playground/Zenvora/scripts/sanitize_fixture.py) and `tests/contracts/fixtures/v1/vendors/*` (secret/PII/IP redaction).
3. **`[HUMAN REVIEW]` `T-18-10` (Forbidden Labels on `/metrics` & `/readyz`):** **APPROVED by user (2026-12-20).** Reviewed [gateway metrics.go](file:///C:/Users/abhim/code_playground/Zenvora/gateway/cmd/gateway/metrics.go), [collectors metrics.go](file:///C:/Users/abhim/code_playground/Zenvora/collectors/cmd/collectors/metrics.go), and [writer metrics.go](file:///C:/Users/abhim/code_playground/Zenvora/storage/cmd/writer/metrics.go) (bounded-cardinality label compliance).
4. **`[EXTERNAL GATE]` Live Vendor Sandboxes (`CONN-10..13`):** Run `scripts/replay_vendor_connectors.py --mode live` with operator credentials for ServiceNow PDI, Dynatrace trial, ManageEngine OpManager/SDP, and vendor appliances, sanitize captures, and record `REAL_SYSTEM_TESTED` evidence.
5. **`[LINUX-VM GATE]` Multi-Node Helm (`HA-01`), `< 30 min` Air-Gap VM Install (`HA-09`), and Live `/metrics` Scrape (`PLAT-10`):** Run `scripts/verify-helm-smoke.sh --mode lint`, `scripts/verify-helm-smoke.sh --mode cluster`, and `scripts/verify-airgap-timed.sh` on target Linux multi-node/air-gapped VMs and archive the timed logs.

---

_Verified: 2026-12-20T00:00:00Z_
_Verifier: the agent (gsd-verifier)_

---

## Stabilization Closeout Freshness Note (`2026-12-22`, Plan `54-07`)

- **Frontmatter-vs-body contradiction flagged (no approval forged, history preserved):** YAML frontmatter records `status: passed` / `human_approved: true` (`human_approved_at: 2026-12-20T09:51:18+05:30`), while the report body line `92` states `**Status:** human_needed`, line `102` states `PENDING HUMAN SIGN-OFF`, and `human_verification` lists `3` `[HUMAN REVIEW]` items (`T-18-04`, `T-18-06`, `T-18-10`) plus external sandbox (`CONN-10..13`) and Linux-VM (`HA-01`, `HA-09`, `PLAT-10`) gates. External/Linux-VM gates remain `DEFERRED_TO_REAL_SERVER_VALIDATION` in `docs/validation/real-server-validation-register.md` (#7, #8, #9).
- **Dirty/closeout intersection:** `gateway/cmd/gateway/main.go` and `gateway/cmd/gateway/listeners_test.go` (updated in Plan `54-06` for Q1 removal of unspooled Lite `POST /v1/flows` and `mountFlowsHandler`, verified by `TestMountFlowsHandlerProfiles` `16/16` subtests and `go test -count=1 ./cmd/gateway/...` exit `0`).
- **`covered_digest` recomputed (`gsd-tools.cjs query verification.fingerprint`, exit `0`, `58` files):**
  - Previous: `v4:sha256:f6dc198d6734bddbd8771e35221b8b01062b1a8e1f57e4f5342243b35f36eb44`
  - Current: `v4:sha256:a2562fd1e6c284eedbb79e1d970c85151c78691a4d1021f74b773ccd8f07914d`

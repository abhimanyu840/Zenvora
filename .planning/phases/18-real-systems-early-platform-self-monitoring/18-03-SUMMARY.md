---
phase: 18-real-systems-early-platform-self-monitoring
plan: 03
subsystem: api, deploy, ci
tags: [valkey, helm, airgap, kubernetes, openshift, strimzi, sbom, sha256]
requires:
  - phase: 18-02
    provides: Contract fixtures and Phase 18 wave 1 foundation
provides:
  - Configurable Valkey service discovery (ZENVORA_VALKEY_URL / ZENVORA_VALKEY_HOST / ZENVORA_VALKEY_PORT) in api/app/config.py, main.py, and health_probe.py
  - Complete 10-image air-gap bundle builders (deploy/airgap/build-bundle.sh and build-bundle.ps1) matching deploy/airgap/manifest.yaml
  - Cluster smoke runner (scripts/verify-helm-smoke.sh), < 30 min timed air-gap runner (scripts/verify-airgap-timed.sh), and docs/deployment/ha-and-airgap-validation.md
  - CI script syntax and 10-image manifest parity checks in .github/workflows/ci.yml
affects: [HA-01, HA-09, PLAT-10]
tech-stack:
  added: []
  patterns:
    - "ZENVORA_VALKEY_URL parsed via urllib.parse.urlparse with ZENVORA_VALKEY_HOST/PORT fallback"
    - "10-image air-gap bundle parity (5 infra + 5 zenvora/*) with local OCI image check / Dockerfile build"
key-files:
  created:
    - scripts/verify-helm-smoke.sh
    - scripts/verify-airgap-timed.sh
    - docs/deployment/ha-and-airgap-validation.md
  modified:
    - api/app/config.py
    - api/app/main.py
    - api/app/services/health_probe.py
    - api/tests/test_api.py
    - deploy/airgap/build-bundle.sh
    - deploy/airgap/build-bundle.ps1
    - .github/workflows/ci.yml
decisions:
  - "No git commits created per workspace rules (uncommitted prior-phase changes present in working tree)."
  - "Local Windows environment lacks helm CLI and Linux multi-node VMs; live k3s/k8s/RKE2/OpenShift cluster install and < 1800s air-gap VM timing remain Linux VM gates."
metrics:
  tasks: 3
  completed_date: "2026-12-20"
status: complete
---

# Phase 18 Plan 03: Configurable Valkey Readiness, 10-Image Air-Gap Bundle & HA Validation Summary

**Valkey readiness probes in `api/` now resolve `ZENVORA_VALKEY_URL` / `ZENVORA_VALKEY_HOST` / `ZENVORA_VALKEY_PORT` instead of hardcoded `127.0.0.1:6379`, `build-bundle.{sh,ps1}` handle all 10 OCI images from `manifest.yaml`, and `verify-helm-smoke.sh` / `verify-airgap-timed.sh` provide repeatable cluster and `< 30 min` air-gap validation.**

## Accomplishments

### Task 1: Configurable Valkey Service Discovery (`HA-01`)
- **`api/app/config.py`**: Added `valkey_host: str = "127.0.0.1"`, `valkey_port: int = 6379`, and `_parse_valkey_endpoint()` using `urllib.parse.urlparse` on `ZENVORA_VALKEY_URL` (supporting `redis://` and `valkey://` URLs) with fallback to `ZENVORA_VALKEY_HOST` and `ZENVORA_VALKEY_PORT`.
- **`api/app/main.py`**: Updated `_check_valkey()` in `/readyz` to connect to `(cfg.valkey_host, cfg.valkey_port)`.
- **`api/app/services/health_probe.py`**: Updated `_check_valkey()` in `probe_system_health()` to connect to `(settings.valkey_host, settings.valkey_port)`.
- **`api/tests/test_api.py`**: Added `test_settings_valkey_url_and_host_port_fallback` and `test_readyz_and_health_probe_use_configured_valkey_endpoint`.

### Task 2: Complete 10-Image Air-Gap Bundle Builders (`HA-09`)
- **`deploy/airgap/build-bundle.sh`** & **`deploy/airgap/build-bundle.ps1`**:
  - Added all 5 `zenvora/*` images (`zenvora/gateway:0.1.0`, `zenvora/storage-writer:0.1.0`, `zenvora/collectors:0.1.0`, `zenvora/api:0.1.0`, `zenvora/ui:0.1.0`) alongside the 5 infrastructure images (`apache/kafka`, `clickhouse-server`, `pgvector`, `valkey`, `seaweedfs`).
  - Added `--build-zenvora` / `-BuildZenvora` support to check local OCI image existence (`podman image exists` / `docker image inspect`), build from `Containerfile`/`Dockerfile` when present, and `save` all 10 tarballs.
  - Updated `--dry-run` / `-DryRun` to validate all 10 expected image tarballs in `deploy/airgap/manifest.yaml` while generating `sbom.cdx.json` and `checksums.sha256`.

### Task 3: Cluster Smoke, Timed Air-Gap Runner, CI Checks & Runbook
- **`scripts/verify-helm-smoke.sh`**: Supports `--mode lint` (lint + template across `standard`, `lite`, `openshift`), `--mode cluster` (Strimzi CRD check for `standard`/`openshift`, `helm upgrade --install`, `kubectl wait --for=condition=Ready`, port-forwarded `/healthz`, `/readyz`, `/metrics` probes), and `--mode probe`.
- **`scripts/verify-airgap-timed.sh`**: Wraps `deploy/airgap/install-airgap.sh` with wall-clock timing, pod readiness wait, and smoke probes, writing a timestamped report to `ai-workspace/scratch/airgap-install-timed.log` and failing if elapsed time `>= 1800s` (30 minutes).
- **`docs/deployment/ha-and-airgap-validation.md`**: Documents `HA-01` (`k3s`, `k8s`, `RKE2`, `OpenShift`, Strimzi CRD vs zero-CRD `lite` profile, Valkey env config) and `HA-09` (`< 30 min` disconnected install), separating local CI/Windows checks from Linux VM cluster execution.
- **`.github/workflows/ci.yml`**: Extended `helm-and-airgap` job with `bash -n` syntax validation on `verify-helm-smoke.sh`, `verify-airgap-timed.sh`, `build-bundle.sh`, and `install-airgap.sh`, plus 10-image tarball parity checks against `deploy/airgap/manifest.yaml`.

## Verification Results

### Local Automated Checks (Executed & Observed)

1. **`api\.venv\Scripts\python.exe -m pytest api\tests\test_api.py -q`**:
   - Result: `6 passed, 2 warnings in 2.33s` (exit code `0`).
2. **`api\.venv\Scripts\python.exe -m ruff check api\app\config.py api\app\main.py api\app\services\health_probe.py api\tests\test_api.py`**:
   - Result: `All checks passed!` (exit code `0`).
3. **`powershell -ExecutionPolicy Bypass -File deploy\airgap\build-bundle.ps1 -DryRun`**:
   - Result: exit code `0`. Output:
     - `[sbom] wrote 466 components to C:\Users\abhim\code_playground\Zenvora\ai-workspace\scratch\airgap-bundle\sbom.cdx.json`
     - `[airgap] -DryRun active: validated all 10 manifest images; skipping OCI save, pip download, and cargo vendor`
     - `[airgap] Bundle ready: 20 artifacts checksummed in C:\Users\abhim\code_playground\Zenvora\ai-workspace\scratch\airgap-bundle\checksums.sha256`
4. **`& "C:\Program Files\Git\bin\bash.exe" -n scripts/verify-helm-smoke.sh scripts/verify-airgap-timed.sh deploy/airgap/build-bundle.sh deploy/airgap/install-airgap.sh`**:
   - Result: exit code `0` (no syntax errors).

### Linux Multi-Node VM / Cluster Gates (Not Executed Locally)
- **`helm lint` / `helm template`**: `helm` CLI is not installed on the local Windows host (`Get-Command helm` returned exit code `1`); covered in GitHub Actions `helm-and-airgap` job and `scripts/verify-helm-smoke.sh --mode lint`.
- **Live cluster install & `< 1800s` air-gap VM timing**: Requires a multi-node Linux cluster (`k3s` / `k8s` / `RKE2` / `OpenShift`) and an air-gapped Linux VM with `podman`/`docker` and `kubectl`. Run `scripts/verify-helm-smoke.sh --mode cluster` and `scripts/verify-airgap-timed.sh` on the target Linux environment to record live timing evidence.

## Deviations from Plan
- **No git commits**: Skipped `git add` / `git commit` per workspace instructions to preserve uncommitted prior-phase changes in the working tree.

## Self-Check: PASSED
- Created/modified files verified on disk: `api/app/config.py`, `api/app/main.py`, `api/app/services/health_probe.py`, `api/tests/test_api.py`, `deploy/airgap/build-bundle.sh`, `deploy/airgap/build-bundle.ps1`, `scripts/verify-helm-smoke.sh`, `scripts/verify-airgap-timed.sh`, `docs/deployment/ha-and-airgap-validation.md`, `.github/workflows/ci.yml`.
- All local automated `<verify>` commands ran after the final edit and exited `0`.

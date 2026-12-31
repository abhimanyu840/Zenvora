---
phase: 19b-ha-dr-matrix-promql
plan: "04"
subsystem: ha-dr-helm-runbooks
tags: [helm, readyz, valkey, pdb, hpa, chaos-drill, dr-drill, upgrade-drill, ha-05, ha-06, ha-07, ha-08]
requires:
  - "19b-01"
  - "19b-02"
provides:
  - "API /readyz degraded-200 handling for Valkey and Valkey env injection in api.yaml"
  - "RollingUpdate, terminationGracePeriodSeconds, preStop, topologySpreadConstraints, PDB, and HPA across api, ui, storage-writer (collectors at replicas: 1, no HPA)"
  - "Executable chaos-drill.sh, dr-backup-restore-drill.sh, and upgrade-drill.sh scripts with --mode dry-run | k8s | compose"
  - "HA-02..08 validation runbooks and evidence boundaries in docs/deployment/ha-and-airgap-validation.md"
affects:
  - api/app/main.py
  - api/tests/test_health_probe_valkey.py
  - deploy/helm/zenvora/templates/api.yaml
  - deploy/helm/zenvora/templates/ui.yaml
  - deploy/helm/zenvora/templates/storage-writer.yaml
  - deploy/helm/zenvora/templates/collectors.yaml
  - deploy/helm/zenvora/values.yaml
  - deploy/helm/zenvora/values-ha.yaml
  - scripts/chaos-drill.sh
  - scripts/dr-backup-restore-drill.sh
  - scripts/upgrade-drill.sh
  - docs/deployment/ha-and-airgap-validation.md
key-files:
  created:
    - scripts/chaos-drill.sh
    - scripts/dr-backup-restore-drill.sh
    - scripts/upgrade-drill.sh
  modified:
    - api/app/main.py
    - api/tests/test_health_probe_valkey.py
    - deploy/helm/zenvora/templates/api.yaml
    - deploy/helm/zenvora/templates/ui.yaml
    - deploy/helm/zenvora/templates/storage-writer.yaml
    - deploy/helm/zenvora/templates/collectors.yaml
    - deploy/helm/zenvora/values.yaml
    - deploy/helm/zenvora/values-ha.yaml
    - docs/deployment/ha-and-airgap-validation.md
decisions:
  - "Kept Postgres and ClickHouse as HTTP 503 hard dependencies in /readyz; Valkey failures return HTTP 200 with {\"status\": \"ready\", \"valkey\": \"degraded\"} (and include \"valkey\": \"degraded\" in 503 payload if PG/CH also failed)."
  - "Kept collectors.replicas: 1 with no HPA in both values.yaml and values-ha.yaml until P55-06 lease sharding lands (SHARD_INDEX hardcoded to \"0\")."
  - "Standardized ClickHouse DR drill on BACKUP DATABASE / RESTORE DATABASE (no FREEZE), wrapping scripts/backup-hosted-lite.sh and scripts/restore-hosted-lite.sh in compose mode."
metrics:
  completed: "2026-12-31"
status: complete
---

# Phase 19b Plan 04: Stateless HA, DR/Chaos/Upgrade Drills & Runbooks Summary

API `/readyz` now treats Valkey as a soft degraded-`200` dependency while keeping Postgres and ClickHouse as `503` hard dependencies; Helm stateless workloads (`api`, `ui`, `storage-writer`) reuse `_helpers.tpl` PDB/HPA/spread helpers with `RollingUpdate`; three executable drill scripts (`chaos-drill.sh`, `dr-backup-restore-drill.sh`, `upgrade-drill.sh`) and `HA-02..08` runbooks are in place.

## Tasks Completed

1. **Task 1 — API `/readyz` Valkey handling & Helm stateless HA configuration**
   - Updated `api/app/main.py` `/readyz` to return `503` only on `postgres`/`clickhouse` failures and `200` with `"valkey": "degraded"` when Valkey fails.
   - Updated `api/tests/test_health_probe_valkey.py` (`test_readyz_endpoint_uses_valkey_auth`) where `app_bad` and `app_noauth` previously asserted `503` on Valkey failure, now asserting `200` with `{"status": "ready", "valkey": "degraded"}`.
   - Updated `deploy/helm/zenvora/templates/api.yaml` to inject `ZENVORA_VALKEY_HOST` (`{{ $fullname }}-valkey`) and `ZENVORA_VALKEY_PORT` (`{{ .Values.valkey.service.port | quote }}`) gated on `.Values.valkey.enabled`, switch `readinessProbe.httpGet.path` to `/readyz`, and document the pre-existing `Containerfile.api:22-23` `--port 8000` vs `values.yaml` `api.service.port: 8080` mismatch.
   - Added `RollingUpdate` (`maxUnavailable: 0`, `maxSurge: 1`), `terminationGracePeriodSeconds: 30`, configurable `preStop` (`enabled: true` default for `api`/`ui`, `false` for `storage-writer`/`collectors`), `zenvora.topologySpread`, `zenvora.pdb`, and `zenvora.hpa` across `api.yaml`, `ui.yaml`, and `storage-writer.yaml` (with note that `maxUnavailable: 0` is advisory without a `readinessProbe` on `storage-writer`).
   - Kept `collectors.yaml` at `replicas: 1` with no HPA (optional PDB and `preStop: false` only) until `P55-06` lease sharding lands.
   - Updated `deploy/helm/zenvora/values.yaml` and `deploy/helm/zenvora/values-ha.yaml`.

2. **Task 2 — Drill Scripts (`HA-06`, `HA-07`, `HA-08`)**
   - Created `scripts/chaos-drill.sh` (`chmod +x`)
   - Created `scripts/dr-backup-restore-drill.sh` (`chmod +x`) using ClickHouse `BACKUP DATABASE` / `RESTORE DATABASE` (no `FREEZE`) and wrapping `scripts/backup-hosted-lite.sh` / `scripts/restore-hosted-lite.sh` in `compose` mode with `COMPOSE_FILE=deploy/compose/compose.hosted-lite.yml`, `ENV_FILE=/etc/zenvora/.env.hosted`, and `CLICKHOUSE_USER=zenvora`.
   - Created `scripts/upgrade-drill.sh` (`chmod +x`) with `--max-5xx` (default `0`), background `/healthz` + `/readyz` probe, and optional `--verify-rollback`.
   - All three scripts accept `--mode dry-run | k8s | compose` (default `dry-run`), `--namespace`, `--release`, `--timeout` (default `120`), and `--log-file`, and emit `DRY_RUN` labels in `dry-run` mode.

3. **Task 3 — Validation Runbook Update**
   - Updated `docs/deployment/ha-and-airgap-validation.md` with `HA-02..08` runbooks, evidence classification (`Local/CI Automated` vs `Real Cluster Required`), and cross-reference to `docs/implementation/phase-49/upgrade-and-rollback-guide.md`.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Test Alignment] Updated existing `/readyz` Valkey failure assertions in `api/tests/test_health_probe_valkey.py`**
- **Found during:** Task 1
- **Issue:** `test_readyz_endpoint_uses_valkey_auth` asserted HTTP `503` for bad/missing Valkey auth, contradicting the new degraded-`200` contract.
- **Fix:** Updated the two assertions (`app_bad`, `app_noauth`) to expect HTTP `200` and `{"status": "ready", "valkey": "degraded"}`.
- **Files modified:** `api/tests/test_health_probe_valkey.py`

## Verification Results

All commands executed after edits:

1. `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_api.py api/tests/test_health_probe_valkey.py -q`
   - Result: exit `0` — `10 passed, 2 warnings in 3.29s`
2. `bash -n scripts/chaos-drill.sh scripts/dr-backup-restore-drill.sh scripts/upgrade-drill.sh && bash scripts/chaos-drill.sh --mode dry-run && bash scripts/dr-backup-restore-drill.sh --mode dry-run && bash scripts/upgrade-drill.sh --mode dry-run`
   - Result: exit `0` — all three scripts passed `bash -n` and emitted `STATUS=DRY_RUN` labels (never `PASS`).
3. Helm & runbook grep checks:
   - Result: exit `0` — `PDB_COUNT=11` (`>= 4`), `GREP_CHECKS=OK` (`path: /readyz`, `ZENVORA_VALKEY_HOST`, `chaos-drill.sh`, `dr-backup-restore-drill.sh`, `upgrade-drill.sh`).
4. `python3 -c "import yaml; [yaml.safe_load(open(p)) for p in ('deploy/helm/zenvora/values.yaml', 'deploy/helm/zenvora/values-ha.yaml')]; print('YAML_LOAD=OK')"`
   - Result: exit `0` — `YAML_LOAD=OK`.

## Deferred / Real Cluster Validation Required

- Live Kubernetes cluster execution of `helm upgrade`, PDB/HPA/rolling drain behavior (`HA-02..05`), `chaos-drill.sh --mode k8s` (`HA-06`), `dr-backup-restore-drill.sh --mode k8s|compose` (`HA-07`), and `upgrade-drill.sh --mode k8s` (`HA-08`).
- Pre-existing port alignment between `deploy/containers/Containerfile.api:22-23` (`--port 8000`) and `deploy/helm/zenvora/values.yaml` (`api.service.port: 8080`).
- `collectors` horizontal scaling remains gated on `P55-06` lease sharding.
- No `git commit` or `git push` was run (per orchestrator instructions).

## Self-Check: PASSED

- All created/modified files exist on disk and passed automated verification commands above.

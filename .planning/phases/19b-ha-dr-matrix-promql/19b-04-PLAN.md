---
phase: 19b-ha-dr-matrix-promql
plan: "04"
type: execute
wave: 3
depends_on:
  - "19b-01"
  - "19b-02"
files_modified:
  - api/app/main.py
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
autonomous: true
requirements:
  - HA-05
  - HA-06
  - HA-07
  - HA-08

must_haves:
  truths:
    - "api.yaml injects ZENVORA_VALKEY_HOST and ZENVORA_VALKEY_PORT (gated on .Values.valkey.enabled) and switches readinessProbe to /readyz; api/app/main.py /readyz treats Valkey failure as degraded (HTTP 200) while Postgres and ClickHouse remain 503 hard dependencies"
    - "api.yaml, ui.yaml, and storage-writer.yaml support RollingUpdate (maxUnavailable: 0, maxSurge: 1), terminationGracePeriodSeconds: 30, configurable preStop (enabled: true default for api/ui, false for storage-writer/collectors), topologySpreadConstraints, PDB, and HPA reusing _helpers.tpl; collectors.yaml stays at replicas: 1 (no HPA, optional PDB only) until P55-06 lease sharding lands"
    - "scripts/chaos-drill.sh (HA-06), scripts/dr-backup-restore-drill.sh (HA-07), and scripts/upgrade-drill.sh (HA-08) each support --mode dry-run | k8s | compose, concrete flags (--namespace, --release, --timeout, --rto-max-seconds, --rpo-max-seconds, --max-5xx default 0, --log-file), emit DRY_RUN labels in dry-run mode, and standardize ClickHouse DR on BACKUP DATABASE / RESTORE DATABASE"
    - "docs/deployment/ha-and-airgap-validation.md documents HA-02..08 runbooks and separates Local/CI Automated from Real Cluster Required evidence"
  artifacts:
    - path: "scripts/chaos-drill.sh"
      provides: "Pod/broker/DB kill & recovery chaos drill script (dry-run, k8s, compose)"
      contains: "--mode"
    - path: "scripts/dr-backup-restore-drill.sh"
      provides: "Backup/restore DR drill measuring RTO/RPO and row-count/checksum integrity using BACKUP DATABASE"
      contains: "BACKUP DATABASE"
    - path: "scripts/upgrade-drill.sh"
      provides: "N -> N+1 rolling upgrade & rollback drill with continuous availability probe and --max-5xx threshold"
      contains: "--max-5xx"
  key_links:
    - from: "scripts/dr-backup-restore-drill.sh"
      to: "scripts/backup-hosted-lite.sh"
      via: "reuses existing backup/restore scripts with explicit COMPOSE_FILE, ENV_FILE, and CLICKHOUSE_USER overrides"
    - from: "docs/deployment/ha-and-airgap-validation.md"
      to: "docs/implementation/phase-49/upgrade-and-rollback-guide.md"
      via: "cross-references N-2 expand-and-contract rollback rules"
---

<objective>
Configure stateless Helm workloads to reduce downtime during rolling upgrades (`HA-05`), fix API `/readyz` Valkey wiring and degradation semantics, author runnable chaos (`HA-06`), DR backup/restore (`HA-07`), and N→N+1 upgrade (`HA-08`) drill scripts, and update `docs/deployment/ha-and-airgap-validation.md`.

Purpose: Reduce disruption during voluntary node drains, pod restarts, and upgrades (`maxUnavailable: 0`, PDB, HPA, `/readyz`), and provide repeatable drill scripts for real-cluster validation.
Output: Updated `api/app/main.py` and stateless Helm templates + `values*.yaml`, 3 drill scripts (`scripts/{chaos,dr-backup-restore,upgrade}-drill.sh`), and updated `docs/deployment/ha-and-airgap-validation.md`.
</objective>

<context>
@.planning/ROADMAP.md
@.planning/phases/19b-ha-dr-matrix-promql/19b-RESEARCH.md

@api/app/main.py
@deploy/helm/zenvora/templates/_helpers.tpl
@deploy/helm/zenvora/templates/api.yaml
@deploy/helm/zenvora/templates/ui.yaml
@deploy/helm/zenvora/templates/storage-writer.yaml
@deploy/helm/zenvora/templates/collectors.yaml
@scripts/backup-hosted-lite.sh
@scripts/restore-hosted-lite.sh
@docs/deployment/ha-and-airgap-validation.md
</context>

<tasks>

<task type="auto">
  <name>Task 1: Fix API /readyz Valkey handling and add RollingUpdate/preStop/spread/PDB/HPA</name>
  <files>api/app/main.py, deploy/helm/zenvora/templates/api.yaml, deploy/helm/zenvora/templates/ui.yaml, deploy/helm/zenvora/templates/storage-writer.yaml, deploy/helm/zenvora/templates/collectors.yaml, deploy/helm/zenvora/values.yaml, deploy/helm/zenvora/values-ha.yaml</files>
  <action>
    1. In `api/app/main.py` `/readyz`: keep `postgres` and `clickhouse` as HTTP `503` hard dependencies, and return HTTP `200` with `"valkey": "degraded"` when Valkey is unreachable so a single-node Valkey restart does not drop all API pods simultaneously.
    2. In `deploy/helm/zenvora/templates/api.yaml`:
       - Inject `ZENVORA_VALKEY_HOST` (`{{ $fullname }}-valkey`) and `ZENVORA_VALKEY_PORT` (`{{ .Values.valkey.service.port }}`) gated on `.Values.valkey.enabled`.
       - Change `readinessProbe.httpGet.path` from `/healthz` to `/readyz` (keep `livenessProbe` on `/healthz`).
       - *Note pre-existing port mismatch:* `deploy/containers/Containerfile.api:22-23` runs `uvicorn` on `--port 8000` while `values.yaml:298` sets `api.service.port: 8080`. Verify/document alignment during execution so `/readyz` hits the listening port.
    3. Reuse `zenvora.pdb`, `zenvora.hpa`, and `zenvora.topologySpread` from `_helpers.tpl` across `api.yaml`, `ui.yaml`, `storage-writer.yaml`, and `collectors.yaml`.
    4. Add `strategy.type: RollingUpdate` (`maxUnavailable: 0`, `maxSurge: 1`) and `terminationGracePeriodSeconds: 30` across `api`, `ui`, and `storage-writer`. Add configurable `preStop` (`["sh", "-c", "sleep 5"]`) defaulting to `preStop.enabled: true` for `api`/`ui` (Debian-slim/Alpine) and `false` for `storage-writer`/`collectors` (no `Containerfile` in `deploy/containers/`). Note that `maxUnavailable: 0` is advisory for `storage-writer` and `collectors` because neither currently defines a `readinessProbe`.
    5. **Do not scale `collectors.yaml` to `replicas >= 2` or enable HPA** (`collectors.yaml:41-44` hardcodes `SHARD_INDEX: "0"`). Keep `collectors.replicas: 1` (optional PDB only) in `values-ha.yaml` until `P55-06` lease sharding lands. Enable `pdb`, `hpa`, and `replicas >= 2` for `api`, `ui`, and `storage-writer` in `values-ha.yaml`.
  </action>
  <verify>
    <automated>grep -q "path: /readyz" deploy/helm/zenvora/templates/api.yaml && grep -q "ZENVORA_VALKEY_HOST" deploy/helm/zenvora/templates/api.yaml && test "$(grep -rn 'zenvora.pdb' deploy/helm/zenvora/templates/ | wc -l)" -ge 4</automated>
  </verify>
  <done>
    `api.yaml` probes `/readyz` with Valkey env vars and degraded-`200` handling; `api`, `ui`, and `storage-writer` support `RollingUpdate`/PDB/HPA/spread; `collectors` stays at `replicas: 1` with no HPA.
  </done>
</task>

<task type="auto">
  <name>Task 2: Create chaos-drill.sh, dr-backup-restore-drill.sh, and upgrade-drill.sh</name>
  <files>scripts/chaos-drill.sh, scripts/dr-backup-restore-drill.sh, scripts/upgrade-drill.sh</files>
  <action>
    Create 3 executable bash scripts (`set -euo pipefail`), each accepting `--mode dry-run | k8s | compose` (default `dry-run`), `--namespace <ns>`, `--release <rel>`, `--timeout <sec>` (default `120`), and `--log-file <path>`:
    1. `scripts/chaos-drill.sh` (`HA-06`): orchestrates controlled kills of API pod, gateway pod, Kafka broker, ClickHouse replica, and Postgres primary (CNPG failover check), measuring time-to-recovery and verifying `/readyz` + zero persistent ingest drop.
    2. `scripts/dr-backup-restore-drill.sh` (`HA-07`): accepts `--rto-max-seconds` and `--rpo-max-seconds` (configurable targets). Executes Postgres (`pg_dump`/`pg_restore`), ClickHouse (`BACKUP DATABASE` / `RESTORE DATABASE` — do **not** use `FREEZE`), and SeaweedFS sync restore drill. In `compose` mode, wrap `scripts/backup-hosted-lite.sh` and `scripts/restore-hosted-lite.sh` with explicit `COMPOSE_FILE=deploy/compose/compose.hosted-lite.yml`, `ENV_FILE=/etc/zenvora/.env.hosted`, and `CLICKHOUSE_USER=zenvora` overrides. Record measured `RTO_SECONDS`, `RPO_ESTIMATE`, and row-count/checksum parity.
    3. `scripts/upgrade-drill.sh` (`HA-08`): accepts `--max-5xx <count>` (default `0`). Runs a background `/healthz`+`/readyz` availability probe during N→N+1 rolling `helm upgrade` (or Compose image swap) and optional rollback verification, failing when HTTP 5xx responses exceed `--max-5xx` or migration compatibility checks fail.
    Every script in `--mode dry-run` prints the exact commands and emits `DRY_RUN` status labels (never `PASS` for real cluster HA).
  </action>
  <verify>
    <automated>bash -n scripts/chaos-drill.sh scripts/dr-backup-restore-drill.sh scripts/upgrade-drill.sh && bash scripts/chaos-drill.sh --mode dry-run && bash scripts/dr-backup-restore-drill.sh --mode dry-run && bash scripts/upgrade-drill.sh --mode dry-run</automated>
  </verify>
  <done>
    All 3 drill scripts exit `0` under `bash -n` and `--mode dry-run` and emit `DRY_RUN` status labels.
  </done>
</task>

<task type="auto">
  <name>Task 3: Update docs/deployment/ha-and-airgap-validation.md with HA-02..08 runbooks</name>
  <files>docs/deployment/ha-and-airgap-validation.md</files>
  <action>
    Add sections covering ClickHouse HA (`HA-02`), Kafka KRaft 3-broker topics (`HA-03`), Postgres CNPG (`HA-04`), stateless rolling upgrades/PDB/HPA (`HA-05`, noting `collectors` stays at `replicas: 1`), chaos drill (`HA-06`), DR backup/restore RTO/RPO drill (`HA-07`), and N→N+1 upgrade drill (`HA-08`), cross-referencing `docs/implementation/phase-49/upgrade-and-rollback-guide.md`. Mark each check as `Local/CI Automated` or `Real Cluster Required`.
  </action>
  <verify>
    <automated>grep -q "chaos-drill.sh" docs/deployment/ha-and-airgap-validation.md && grep -q "dr-backup-restore-drill.sh" docs/deployment/ha-and-airgap-validation.md && grep -q "upgrade-drill.sh" docs/deployment/ha-and-airgap-validation.md</automated>
  </verify>
  <done>
    Runbook covers all `HA-02..08` procedures with explicit evidence boundaries.
  </done>
</task>

</tasks>

<success_criteria>
- `api.yaml` injects Valkey env vars, probes `/readyz`, and `api/app/main.py` returns `200` (`degraded`) when Valkey is down.
- `api`, `ui`, and `storage-writer` reuse `_helpers.tpl` PDB/HPA/spread helpers; `collectors` stays at `replicas: 1`.
- All 3 drill scripts exit `0` under `bash -n` and `--mode dry-run` with concrete CLI flags and `BACKUP DATABASE` alignment.
</success_criteria>

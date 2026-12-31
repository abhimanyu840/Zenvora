# HA & Air-Gap Deployment Validation Runbook (`HA-01`–`HA-09`)

This document describes how to validate Zenvora's Kubernetes/Helm deployments (`standard`, `lite`, `openshift`, and `values-ha.yaml`), HA/DR/upgrade drills, and disconnected `< 30 min` air-gap installation.

## Evidence Boundary (Honest Reporting)

| Verification Tier | Environment | What It Proves |
|---|---|---|
| **Local / CI Automated** | Windows 11 / GitHub Actions `ubuntu-latest` | `helm lint` + `helm template` across `standard`, `lite`, and `openshift`; `api/` `/readyz` & `health_probe` unit tests with configurable `ZENVORA_VALKEY_URL` / `ZENVORA_VALKEY_HOST` / `ZENVORA_VALKEY_PORT`; `deploy/airgap/build-bundle.{sh,ps1} -DryRun` 10-image manifest parity, CycloneDX 1.5 SBOM, and SHA-256 checksums; `bash -n` syntax checks. |
| **Linux VM / Cluster Gate** | Multi-node `k3s` / `k8s` / `RKE2` / `OpenShift` + disconnected Linux VM | Live `helm upgrade --install`, pod `Ready` status, `/healthz`, `/readyz`, `/metrics` HTTP probes, and wall-clock `< 1800s` (`30 min`) air-gap bundle load + install timing. **Requires Linux cluster/VM execution; never claimed from local dry-run.** |

---

## 1. Prerequisites: `standard` vs `lite` vs `openshift` (`HA-01`)

| Profile | Values File | Kafka / Strimzi CRD Required? | Intended Target |
|---|---|---|---|
| `lite` | `deploy/helm/zenvora/values-lite.yaml` | **No** (zero-CRD single-node / small cluster) | Single-node `k3s`, dev/pilot clusters |
| `standard` | `deploy/helm/zenvora/values.yaml` | **Yes** (`kafkas.kafka.strimzi.io` CRD must be installed) | Multi-node `k3s`, upstream `k8s`, `RKE2` |
| `openshift` | `deploy/helm/zenvora/values-openshift.yaml` | **Yes** (Strimzi Operator + restricted SCC) | Red Hat OpenShift 4.x |

### Strimzi Operator Prerequisite (`standard` / `openshift`)

Before installing the `standard` or `openshift` profile, verify the Strimzi CRD is present:

```bash
kubectl get crd kafkas.kafka.strimzi.io
```

If absent, either install the Strimzi Cluster Operator first or use `--profile lite`.

### Valkey Service Discovery (`ZENVORA_VALKEY_URL` / `ZENVORA_VALKEY_HOST`)

`api/app/config.py` resolves Valkey from:
1. `ZENVORA_VALKEY_URL` (e.g., `redis://zenvora-valkey:6379/0` or `valkey://zenvora-valkey:6379`), or
2. `ZENVORA_VALKEY_HOST` (default `127.0.0.1`) + `ZENVORA_VALKEY_PORT` (default `6379`).

Both `/readyz` (`api/app/main.py`) and `/api/v1/workspace-status` (`api/app/services/health_probe.py`) probe the configured `(valkey_host, valkey_port)` rather than hardcoded `127.0.0.1:6379`.

---

## 2. Helm Lint, Template & Cluster Smoke (`HA-01`)

### Local / CI Lint & Template

```bash
bash scripts/verify-helm-smoke.sh --mode lint
```

### Live Cluster Install & Smoke (`k3s` / `k8s` / `RKE2` / `OpenShift`)

```bash
# Zero-CRD lite profile:
bash scripts/verify-helm-smoke.sh --mode cluster --profile lite --namespace zenvora

# Multi-node standard profile (requires Strimzi CRD):
bash scripts/verify-helm-smoke.sh --mode cluster --profile standard --namespace zenvora
```

This runs `helm upgrade --install`, `kubectl wait --for=condition=Ready pod`, and curls `/healthz`, `/readyz`, and `/metrics` on both `api` (`8000`) and `gateway` (`8081`).

---

## 3. Disconnected Air-Gap Bundle & `< 30 min` Install (`HA-09`)

### Build the 10-Image Bundle (Connected Build Host)

`deploy/airgap/manifest.yaml` requires **10 OCI image tarballs** (5 infrastructure + 5 `zenvora/*`):
- Infrastructure: `kafka-4.3.2.tar`, `clickhouse-server-26.8.55-alpine.tar`, `pgvector-0.8.7-pg19-trixie.tar`, `valkey-9.2.1-alpine.tar`, `seaweedfs-4.56.tar`
- Zenvora: `zenvora-gateway-0.1.0.tar`, `zenvora-storage-writer-0.1.0.tar`, `zenvora-collectors-0.1.0.tar`, `zenvora-api-0.1.0.tar`, `zenvora-ui-0.1.0.tar`

```bash
# Linux:
bash deploy/airgap/build-bundle.sh --build-zenvora

# Windows PowerShell:
powershell -ExecutionPolicy Bypass -File deploy\airgap\build-bundle.ps1 -BuildZenvora
```

### Timed Disconnected Install (Air-Gapped Linux VM)

Transfer `ai-workspace/scratch/airgap-bundle/` to the air-gapped VM, then run:

```bash
bash scripts/verify-airgap-timed.sh \
  --bundle-dir /opt/zenvora/airgap-bundle \
  --profile lite \
  --namespace zenvora
```

`verify-airgap-timed.sh` wraps `install-airgap.sh` (SHA-256 verification, OCI image load, Helm install), waits for pod readiness, runs `/healthz`, `/readyz`, and `/metrics` probes, writes a timestamped log to `ai-workspace/scratch/airgap-install-timed.log`, and fails if total elapsed time is `>= 1800s` (30 minutes).

---

## 4. High-Availability Matrix & Drill Runbooks (`HA-02`–`HA-08`)

### Evidence Classification

| Requirement | Component / Drill | Evidence Boundary | Notes |
|---|---|---|---|
| `HA-02` | ClickHouse HA (3-node Keeper + 2 replicated ClickHouse) | **Real Cluster Required** (`values-ha.yaml` rendering is `Local/CI Automated`) | Enabled via `clickhouse.ha.enabled: true`, `clickhouse.replicas: 2`, `clickhouse.ha.keeperReplicas: 3`. |
| `HA-03` | Kafka KRaft 3-broker topics & PDB | **Real Cluster Required** (manifest/PDB rendering is `Local/CI Automated`) | Enabled via `kafka.ha.strictAntiAffinity: true`, `kafka.pdb.enabled: true`, `minAvailable: 2`. |
| `HA-04` | Postgres CNPG 3-instance HA & failover | **Real Cluster Required** (manifest/PDB rendering is `Local/CI Automated`) | Enabled via `postgres.ha.mode: "cnpg"`, `postgres.ha.instances: 3`, `postgres.pdb.enabled: true`. |
| `HA-05` | Stateless rolling upgrades, `/readyz`, PDB, HPA, topology spread | **Local/CI Automated** (unit + template checks); live drain is **Real Cluster Required** | `api`, `ui`, and `storage-writer` use `RollingUpdate` (`maxUnavailable: 0`, `maxSurge: 1`), `terminationGracePeriodSeconds: 30`, PDB, HPA, and spread helpers from `_helpers.tpl`. **`collectors` stays at `replicas: 1` (no HPA)** until `P55-06` lease sharding lands (`SHARD_INDEX` is hardcoded to `"0"`). |
| `HA-06` | Controlled kill & recovery chaos drill | **Local/CI Automated** (`--mode dry-run` + `bash -n`); live kill/recovery is **Real Cluster Required** | `scripts/chaos-drill.sh` |
| `HA-07` | Backup/restore DR drill (RTO/RPO + parity) | **Local/CI Automated** (`--mode dry-run` + `bash -n`); live backup/restore is **Real Cluster Required** | `scripts/dr-backup-restore-drill.sh` (ClickHouse `BACKUP DATABASE` / `RESTORE DATABASE` — no `FREEZE`). |
| `HA-08` | N → N+1 rolling upgrade & rollback drill | **Local/CI Automated** (`--mode dry-run` + `bash -n`); live upgrade/rollback is **Real Cluster Required** | `scripts/upgrade-drill.sh` (cross-reference `docs/implementation/phase-49/upgrade-and-rollback-guide.md`). |

### `HA-02`: ClickHouse HA (`Real Cluster Required`)

Deploy with `deploy/helm/zenvora/values-ha.yaml` and verify Keeper quorum and replica health:

```bash
helm upgrade --install zenvora deploy/helm/zenvora -n zenvora -f deploy/helm/zenvora/values-ha.yaml
kubectl -n zenvora exec zenvora-clickhouse-0 -- clickhouse-client --query "SELECT * FROM system.clusters WHERE cluster = 'zenvora_ha'"
kubectl -n zenvora exec zenvora-clickhouse-0 -- clickhouse-client --query "SELECT table, is_readonly, active_parts FROM system.replicas"
```

### `HA-03`: Kafka KRaft 3-Broker Topics (`Real Cluster Required`)

Verify all 3 Strimzi KRaft brokers are `Ready` and PDB permits safe drains:

```bash
kubectl -n zenvora get kafka zenvora-kafka -o jsonpath='{.status.conditions[?(@.type=="Ready")].status}'
kubectl -n zenvora get pdb zenvora-kafka-kafka
```

### `HA-04`: PostgreSQL CNPG HA (`Real Cluster Required`)

Verify CNPG cluster readiness and automatic failover status:

```bash
kubectl -n zenvora get cluster.postgresql.cnpg.io zenvora-postgres
kubectl -n zenvora get pods -l cnpg.io/cluster=zenvora-postgres -L role
```

### `HA-05`: Stateless Rolling Upgrades, `/readyz`, PDB & HPA (`Local/CI Automated` + `Real Cluster Required`)

- `api.yaml` injects `ZENVORA_VALKEY_HOST` and `ZENVORA_VALKEY_PORT` (when `valkey.enabled: true`) and probes `/readyz` for readiness while keeping `/healthz` for liveness.
- `api/app/main.py` `/readyz` returns HTTP `503` when Postgres or ClickHouse fails, and HTTP `200` with `{"status": "ready", "valkey": "degraded"}` when Valkey is unreachable so a single-node Valkey restart does not evict all API pods.
- **Pre-existing port mismatch note:** `deploy/containers/Containerfile.api:22-23` runs `uvicorn` with `--port 8000` while `deploy/helm/zenvora/values.yaml` sets `api.service.port: 8080`. Align them before running live cluster readiness probes.
- `storage-writer` and `collectors` default `preStop.enabled: false`; `maxUnavailable: 0` on `storage-writer` is advisory until a `readinessProbe` is added.
- **`collectors` remains at `replicas: 1` (no HPA)** until `P55-06` lease sharding replaces the hardcoded `SHARD_INDEX: "0"`.

### `HA-06`: Chaos Drill (`scripts/chaos-drill.sh`)

```bash
# Local / CI dry-run (emits DRY_RUN labels, never PASS):
bash scripts/chaos-drill.sh --mode dry-run

# Real Kubernetes cluster:
bash scripts/chaos-drill.sh --mode k8s --namespace zenvora --release zenvora --timeout 120 --log-file ai-workspace/scratch/chaos-drill.log
```

### `HA-07`: DR Backup & Restore Drill (`scripts/dr-backup-restore-drill.sh`)

Uses `pg_dump`/`pg_restore` for PostgreSQL, **`BACKUP DATABASE` / `RESTORE DATABASE`** (not `FREEZE`) for ClickHouse, and SeaweedFS volume verification. In `compose` mode, it wraps `scripts/backup-hosted-lite.sh` and `scripts/restore-hosted-lite.sh` with `COMPOSE_FILE=deploy/compose/compose.hosted-lite.yml`, `ENV_FILE=/etc/zenvora/.env.hosted`, and `CLICKHOUSE_USER=zenvora`.

```bash
# Local / CI dry-run:
bash scripts/dr-backup-restore-drill.sh --mode dry-run --rto-max-seconds 900 --rpo-max-seconds 300

# Real Kubernetes cluster:
bash scripts/dr-backup-restore-drill.sh --mode k8s --namespace zenvora --release zenvora --rto-max-seconds 900 --rpo-max-seconds 300 --log-file ai-workspace/scratch/dr-drill.log

# Hosted Lite Compose wrapper:
bash scripts/dr-backup-restore-drill.sh --mode compose --rto-max-seconds 900 --rpo-max-seconds 300 --log-file ai-workspace/scratch/dr-drill-compose.log
```

### `HA-08`: N → N+1 Rolling Upgrade & Rollback Drill (`scripts/upgrade-drill.sh`)

Follows the N-2 expand-and-contract migration and rollback rules documented in [upgrade-and-rollback-guide.md](../implementation/phase-49/upgrade-and-rollback-guide.md).

```bash
# Local / CI dry-run:
bash scripts/upgrade-drill.sh --mode dry-run --max-5xx 0

# Real Kubernetes cluster (with rollback verification):
bash scripts/upgrade-drill.sh --mode k8s --namespace zenvora --release zenvora --max-5xx 0 --verify-rollback --log-file ai-workspace/scratch/upgrade-drill.log
```

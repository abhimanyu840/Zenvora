# HA & Air-Gap Deployment Validation Runbook (`HA-01`, `HA-09`)

This document describes how to validate Zenvora's Kubernetes/Helm deployments (`standard`, `lite`, `openshift`) and disconnected `< 30 min` air-gap installation.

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

# Zenvora

**Zenvora** is a lightweight, hybrid, self-hosted enterprise observability and correlation platform that sits on top of existing tools (Dynatrace, ManageEngine, ServiceNow CMDB) with AI that never leaves the customer network.

It pairs a sub-10 MB Rust host agent and Go agentless/universal collectors with unified multi-source topology, deterministic-first root cause analysis (RCA), and air-gapped LLM explanations — targeting 10,000 hosts (~500k metrics/sec) on-prem/air-gapped first, plus a single-node `lite` profile.

---

## Architecture

| Component | Path | Stack | Purpose |
|---|---|---|---|
| **Host Agent** | `agent/` | Rust (`rustc 1.94.0`) | Sub-10 MB static binary, `tokio` `current_thread`, Win32/`/proc` direct reads, `rusqlite` bounded buffer, Ed25519 signature verification |
| **Ingestion Gateway** | `gateway/` | Go (`1.26`) | mTLS SPIFFE SAN (`:9443`), OTLP gRPC (`:4317`), OTLP HTTP / PromRW / Universal JSON push (`:4318`), `live.Hub` SSE |
| **Universal Mapper** | `mapper/` | Go (`1.26`) | Shared telemetry mapping engine (`tidwall/gjson` + sandboxed `cel-go`) |
| **Collectors** | `collectors/` | Go (`1.26`) | Sharded agentless collectors (`snmp`, `winrm`, `ssh`, `k8s`, `cloud`, `restapi`) |
| **Storage** | `storage/` | Go (`1.26`) + SQL | ClickHouse `26.8 LTS`, PostgreSQL `19` + `pgvector`, Valkey `9.2.1`, SeaweedFS `4.x`, Kafka `4.3.x` KRaft |
| **Control Plane & AI** | `api/`, `connectors/`, `ai/` | Python `3.11+`, FastAPI | PromQL compiler, alerts, topology, CMDB connectors, deterministic BFS/z-score RCA, PII-masked RAG, OIDC/SAML, RBAC |
| **Frontend Console** | `ui/` | React `19.3.1`, TypeScript, Vite, StyleX, RTK | Micro-frontend console (`design-system`, `shell`, `mfe-*` workspaces) |
| **Deployment** | `deploy/` | Podman Compose, Helm v2 | Local dev Compose (`deploy/compose/compose.yml`), Helm chart (`deploy/helm/zenvora/`), air-gap bundle (`deploy/airgap/`) |

---

## Quick Start

### 1. Start Backing Stores

```powershell
# Standard profile (with Kafka KRaft)
podman compose -f deploy/compose/compose.yml --profile standard up -d --wait

# Lite profile (no Kafka, for 2 GiB RAM hosts)
podman compose -f deploy/compose/compose.yml --profile lite up -d --wait
```

### 2. Run Tests

```powershell
# Windows
powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1

# Linux / CI
make test
```

For full local development setup, prerequisites, and contribution guidelines, see [CONTRIBUTING.md](CONTRIBUTING.md).

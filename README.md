# Zenvora Blueprint

## System Overview
**Zenvora** is a lightweight, hybrid, self-hosted enterprise observability and correlation platform that sits on top of existing tools (Dynatrace, ManageEngine, ServiceNow CMDB) with AI that never leaves the customer network.

It pairs a sub-10 MB Rust host agent and Go agentless/universal collectors with unified multi-source topology, deterministic-first root cause analysis (RCA), and air-gapped LLM explanations — targeting 10,000 hosts (~500k metrics/sec) on-prem/air-gapped first, plus a single-node `lite` profile.

| Component | Path | Stack | Purpose |
|---|---|---|---|
| **Host Agent** | `agent/` | Rust (`rustc 1.94.0`) | Sub-10 MB static binary, `tokio` `current_thread`, Win32/`/proc` direct reads, `rusqlite` bounded buffer, Ed25519 signature verification |
| **Ingestion Gateway** | `gateway/` | Go (`1.26.0`) | mTLS SPIFFE SAN (`:9443`), OTLP gRPC (`:4317`), OTLP HTTP / PromRW / Universal JSON / Kafka-backed `POST /v1/flows` (`:4318`; disabled in `lite`/`none`), `live.Hub` SSE |
| **Universal Mapper** | `mapper/` | Go (`1.26.0`) | Shared telemetry mapping engine (`tidwall/gjson` + sandboxed `cel-go`) |
| **Collectors** | `collectors/` | Go (`1.26.0`) | Sharded agentless collectors (`snmp`, `winrm`, `ssh`, `k8s`, `cloud`, `restapi`, `storageengine`) + passive listeners (`snmptrap`, `syslog`, `netflow`) + auto-discovery |
| **Proto Contracts** | `proto/` | Protobuf / Buf v2 | `zenvora.ingest.v1` wire schemas and generated Go gRPC/protobuf stubs |
| **Storage** | `storage/` | Go (`1.26.0`) + SQL | ClickHouse `26.8 LTS`, PostgreSQL `19` + `pgvector`, Valkey `9.2.1`, SeaweedFS `4.x`, Kafka `4.3.x` KRaft |
| **Control Plane** | `api/` | Python `3.11+`, FastAPI | 29 mounted `/api/v1/*` routers, PromQL compiler, alerts, topology, RBAC, OIDC/SAML, audit, offline PDF/CSV exports |
| **Connectors** | `connectors/` | Python `3.11+`, Pydantic v2 | Canonical models, manifest registry, inventory adapters, entity resolution, Dynatrace / ManageEngine / ServiceNow connectors |
| **AI & Correlation** | `ai/` | Python `3.11+` | Deterministic alert correlation/suppression, BFS/z-score RCA, PII-masked vLLM/Ollama/template RAG explanations |
| **Frontend Console** | `ui/` | React `19.3.1`, TypeScript, Vite, StyleX, RTK | 15 npm workspace packages (`design-system`, `shell`, and 13 `mfe-*` micro-frontends) |
| **Deployment** | `deploy/` | Podman Compose, Helm v2 | Local dev Compose, Helm chart, and air-gap bundle + CycloneDX 1.5 SBOM (`deploy/airgap/`) |
| **Scripts** | `scripts/` | PowerShell, Bash, Python | 29 local dev, build, release, sanitization, footprint, benchmark, and E2E verification scripts |

## Subdirectories & System Boundaries
- **agent**: [./agent/README.md](./agent/README.md) - Cargo workspace root for 5 Rust crates (`agent-buffer`, `agent-core`, `agent-logs`, `agent-metrics`, `agent-transport`) with size-optimized release profile.
- **ai**: [./ai/README.md](./ai/README.md) - `zenvora-ai` Python package grouping deterministic correlation/suppression (`ai/correlation`), BFS/z-score RCA (`ai/rca`), and PII-masked air-gapped LLM RAG (`ai/llm`).
- **api**: [./api/README.md](./api/README.md) - `zenvora-api` FastAPI control plane (15 core modules, `promql` SQL compiler, 29 mounted `/api/v1/*` routers, and `services/health_probe.py`).
- **collectors**: [./collectors/README.md](./collectors/README.md) - Go collectors daemon (`cmd/collectors`) and 19 internal packages covering agentless pollers, passive network listeners, storage/universal profile packs, Vault credentials, SSRF pinning, and disk spooling.
- **connectors**: [./connectors/README.md](./connectors/README.md) - `zenvora-connectors` Python package for canonical models, manifest registry, read-only inventory adapters, weighted entity resolution, and Dynatrace/ManageEngine/ServiceNow connectors.
- **deploy**: [./deploy/README.md](./deploy/README.md) - Deployment grouping root indexing `./airgap/README.md` (OCI bundle builders, CycloneDX 1.5 SBOM generator, and disconnected Helm installer).
- **gateway**: [./gateway/README.md](./gateway/README.md) - Go ingestion gateway daemon (`cmd/gateway`), dev PKI CLI (`cmd/pki`), and 9 internal packages (`auth`, `budget`, `config`, `ingest`, `jsoningest`, `live`, `otlp`, `promwrite`, `sink`).
- **mapper**: [./mapper/README.md](./mapper/README.md) - Shared Go library compiling and evaluating `gjson` + sandboxed `cel-go` JSON telemetry mapping profiles and generic JSON flattening.
- **proto**: [./proto/README.md](./proto/README.md) - Buf v2 config, `zenvora.ingest.v1` `.proto` wire contracts, and generated Go module (`proto/gen/go`).
- **scripts**: [./scripts/README.md](./scripts/README.md) - 29 operational, build, release, sanitization, benchmark, and E2E verification scripts (`.ps1`, `.sh`, `.py`).
- **storage**: [./storage/README.md](./storage/README.md) - Go module embedding ClickHouse (`00001..00004`) and PostgreSQL (`00001..00027`, 88 FORCE RLS tables) Goose migrations plus `migrate` CLI, Kafka `writer` daemon, and ClickHouse/SeaweedFS batch writer library.
- **ui**: [./ui/README.md](./ui/README.md) - React/Vite/StyleX/RTK workspace root indexing 15 packages (`ui/packages/`), build-time i18n linter (`ui/scripts/`), and standalone legacy metrics viewer (`ui/src/`).

## Global Invariants
- **Strict multi-tenancy (`tenant_id`)**: Enforced across PostgreSQL (`FORCE ROW LEVEL SECURITY` scoped to `app.tenant_id` on all 88 tables with `NOBYPASSRLS` `zenvora_app`), ClickHouse (`ORDER BY` leads with `tenant_id UUID` and queries bind `tenant_id`), Kafka partition keys, Valkey live relay channels (`tenant_id` equality), SPIFFE SANs, Bearer token resolution, and collector passive listeners (config-derived `tenant_id`, never payload-derived).
- **Agent isolation (`SEC-11`)**: `agent/` communicates strictly with `gateway/` over mTLS (`:9443`); direct database drivers live exclusively in `storage/`.
- **Signed execution & packs (`SEC-15`)**: Agent exec/WASM checks, canary self-updates, and `storageprofile`/`universalpack` packs require Ed25519 signature verification before execution or decoding.
- **Bounded resources**: Hard caps enforced across gateway HTTP bodies (`16 MiB` default), `promwrite` decompression (`64 MiB`), agent `local-json` (`1 MiB`), `cel-go` cost (`10,000`), label budgets (`<= 16` labels, `<= 128` bytes/value), `sitebuf` (`64 MiB`), agent SQLite buffer, token/profile/LRU caches, and PDF/CSV exports (with formula-injection neutralization).
- **SSRF & credential pointers**: Outbound collector, webhook, CMDB, and LLM URLs validate against SSRF policies (with connect-time DNS pinning in `restapi` and `api/app/ssrf.py`); credentials use `secret_ref` pointers only (`vault://` or `env:ZENVORA_*`), never raw secrets.
- **Deterministic-first AI**: Alert correlation and RCA run deterministically without LLMs (`AuditPolicy.llm_enabled=False`); LLMs only summarize cited `[ev:...]` evidence after PII masking with offline template fallback.
- **Cross-subsystem review findings**: Generated leaf contracts flag concrete code mismatches for follow-up triage (e.g., `audit.emit(...)` called in `api/app/routers/autodiscovery.py` and `profile_packs.py` vs. `async def log(...)`; `netflow` JSON written to protobuf `sitebuf` in `collectors/cmd/collectors`; `tenant_id` UUID validation asymmetry in `storage/writer`; reversed args in `ui/packages/mfe-admin/src/sections/DataPrivacySection.tsx` calling `deleteTenantData`; missing `react-router` direct dep in `ui/packages/mfe-incidents/package.json`; and `00017` migration lacking `-- +goose Down`).

## Global Side Effects
- **Databases & Queues**: PostgreSQL + `pgvector` (88 RLS tables, 8 `SECURITY DEFINER` functions, append-only `audit_logs`), ClickHouse (11 telemetry tables, 5 materialized views, TTL retention), Kafka KRaft (`zenvora.metrics.v1`, `logs`, `events`, `traces`, `flows`), Valkey Pub/Sub (`live.Hub` SSE relay), and SeaweedFS S3 (zstd JSONL cold flow archives).
- **Local Disk & Sockets**: Agent SQLite buffer/log offsets and canary binary swaps; collector `sitebuf` `.rec` segments; gateway WAL spool and DLQ `.dlq.json` quarantine files; mTLS gRPC/HTTP/UDP/TCP/TLS listeners.
- **External Integrations**: Outbound read-only HTTP/SNMP/SSH/WinRM/K8s/Cloud polling, Vault KV v2 secret reads, OIDC/SAML/JWKS verification, ServiceNow/Dynatrace/ManageEngine sync (writeback gated), and optional air-gapped vLLM/Ollama requests.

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

## System Verification
- Windows: `powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1`
- Linux / CI: `make test` (`bash scripts/test-all.sh`)
- Linters (Linux / CI): `make lint`
- Rust footprint check: `powershell -ExecutionPolicy Bypass -File scripts\check-agent-footprint.ps1`

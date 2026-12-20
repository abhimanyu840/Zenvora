# Zenvora Onboarding Guide

This guide provides complete details for onboarding onto **Zenvora** — a lightweight, hybrid, self-hosted enterprise observability and correlation platform. It pairs a sub-10 MB Rust host agent and Go agentless/universal collectors with unified multi-source topology, deterministic-first root cause analysis (RCA), and air-gapped LLM explanations.

---

## 1. Architecture & Subsystem Map

| Directory | Stack / Version | Purpose & Key Ports |
|---|---|---|
| `agent/` | Rust (`rustc 1.94.0` / `cargo 1.94.0`) | Host agent workspace (`agent-core`, `agent-metrics`, `agent-logs`, `agent-buffer`, `agent-transport`). Static binary (`2.75 MiB` release / `7.36 MiB` idle RSS), `tokio` `current_thread`, Win32/`/proc` direct reads, `rusqlite` bounded buffer, `ring` Ed25519 update & check signature verification, opt-in `local-json` loopback puller. |
| `gateway/` | Go (`1.26.1`) | Ingestion gateway: mTLS SPIFFE SAN (`:9443`), OTLP gRPC (`:4317`), OTLP HTTP / Prometheus remote-write / Universal JSON push (`:4318`), `live.Hub` SSE. |
| `mapper/` | Go (`1.26.1`) | Shared telemetry mapping engine (`tidwall/gjson` + sandboxed `cel-go` with `10,000` cost cap). |
| `collectors/` | Go (`1.26.1`) | Sharded agentless collectors (`snmp`, `winrm`, `ssh`, `k8s`, `cloud`, `restapi`). |
| `storage/` | Go (`1.26.1`) + SQL | ClickHouse `26.8 LTS` & PostgreSQL `19` + `pgvector 0.8.7` (`FORCE ROW LEVEL SECURITY`, Goose migrations `00001`..`00006`), `cmd/migrate`, and Kafka-to-ClickHouse `cmd/writer`. |
| `proto/` | Protobuf (`buf`) | Canonical gRPC/Protobuf ingest & config contracts and generated Go stubs (`proto/gen/go/`). |
| `api/` | Python (`3.11.9`), FastAPI, Pydantic v2 | Control-plane API (`:8000`), PromQL compiler, alerts, topology, RBAC/OIDC/SAML, `/api/v1/telemetry/*`. |
| `connectors/` | Python (`3.11.9`) | ServiceNow CMDB, Dynatrace, ManageEngine connectors & weighted entity resolution. |
| `ai/` | Python (`3.11.9`) | Deterministic BFS/z-score RCA and PII-masked RAG (vLLM / Ollama / template fallback). |
| `ui/` | React `19.3.1`, TypeScript, Vite `8.3.8`, StyleX, Redux Toolkit | Micro-frontend console (`:5173`) with `npm` workspaces: `design-system`, `shell`, `mfe-metrics`, `mfe-hosts`, `mfe-logs`, `mfe-alerts`, `mfe-incidents`, `mfe-topology`, `mfe-admin`. |
| `deploy/` | Podman Compose, Helm v2, Bash/PS1 | Local dev Compose (`deploy/compose/`), Helm chart (`deploy/helm/zenvora/` for `standard`, `lite`, `openshift`), air-gap bundle & CycloneDX 1.5 SBOM (`deploy/airgap/`). |
| `tests/` | Go (`1.26.1`) | Cross-tenant isolation & load test suites. |
| `scripts/` | PowerShell & Bash | Unified test runners (`test-all.ps1`, `test-all.sh`), footprint checks, E2E verification scripts. |

---

## 2. Prerequisites

Install the toolchains for the subsystems you will work on:

- **Git** & **Buf** (only required if modifying `.proto` files under `proto/`)
- **Rust**: `rustup` stable with `rustfmt` and `clippy` (tested with `1.94.0`)
- **Go**: `1.26+`
- **Python**: `3.11+` (`python`, not `python3` on Windows)
- **Node.js**: `24+` and **npm** `11+`
- **Podman**: `6.2+` with `podman compose` (or Docker Compose) for backing stores

---

## 3. Local Development Setup

### 3.1 Start Backing Stores (Podman Compose)

The Compose stack (`deploy/compose/compose.yml`) provisions pinned rootless OCI images with `:Z` volume labels. Choose a profile:

- **`standard` (full stack with Kafka 4.3.2 KRaft):**
  Starts `kafka` (`:9092`), `clickhouse` (`:8123`, `:9000`), `postgres` (`:5432`), `valkey` (`:6379`), and `seaweedfs` (`:8333`).
  ```powershell
  podman compose -f deploy/compose/compose.yml --profile standard up -d --wait
  ```

- **`lite` (no Kafka — for 2 GiB RAM hosts):**
  Starts `clickhouse`, `postgres`, `valkey`, and `seaweedfs` without Kafka.
  ```powershell
  podman compose -f deploy/compose/compose.yml --profile lite up -d --wait
  ```

> **Windows 11 Podman Memory Note:** The default Podman WSL2 VM (`podman-machine-default`) ships with 2 GiB RAM. All services in `deploy/compose/compose.yml` have tight `mem_limit` caps (`1792m` total in `standard`, `1280m` in `lite`), including `KAFKA_HEAP_OPTS="-Xmx384m -Xms256m"`. To resize the Podman VM for extra headroom:
> ```powershell
> podman machine stop
> podman machine set --memory 4096
> podman machine start
> ```

Copy `deploy/compose/.env.example` to `deploy/compose/.env` only if you want to override the dev-only fallback credentials. Never commit `.env` or production secrets.

### 3.2 Run Database Migrations & Dev Seed

Once the backing stores are healthy:

```powershell
cd storage
go run ./cmd/migrate up
go run ./cmd/migrate seed
```

`seed` is idempotent and provisions:
- Dev tenant: `00000000-0000-0000-0000-000000000001`
- Admin role and dev API token

### 3.3 Set Up Python Virtual Environment

```powershell
cd api
python -m venv .venv
.\.venv\Scripts\Activate.ps1   # Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt ruff pytest
```

### 3.4 Set Up Frontend Dependencies

```powershell
cd ui
npm ci
```

---

## 4. Running Services Locally

Run each service in its own terminal (from the repository root):

1. **Storage Writer** (consumes Kafka and writes to ClickHouse):
   ```powershell
   cd storage; go run ./cmd/writer
   ```
2. **Ingestion Gateway** (mTLS `:9443`, OTLP gRPC `:4317`, OTLP HTTP / PromRW / Universal JSON `:4318`):
   ```powershell
   cd gateway; $env:QUEUE_BACKEND="kafka"; go run ./cmd/gateway
   ```
3. **Control-Plane API** (`http://127.0.0.1:8000`):
   ```powershell
   cd api; .\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
   ```
4. **Frontend UI** (`http://localhost:5173`):
   ```powershell
   npm --prefix ui run dev
   ```
5. **Host Agent** (connects to Gateway over mTLS using dev certs in `deploy/certs/`):
   ```powershell
   cd agent; cargo run --release -- --gateway-addr https://127.0.0.1:9443 --tenant-id 00000000-0000-0000-0000-000000000001 --host-id dev-host-01 --interval-secs 5
   ```

---

## 5. Testing, Linting & Verification

### Unified Test Suites

- **Windows (PowerShell):**
  ```powershell
  powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1
  ```
  Runs `cargo test --workspace`, `go test ./...` (with `-short` for `storage` and `tests`), `pytest api/tests connectors/tests ai/tests -q`, and `npm --prefix ui test`.

- **Linux / macOS / CI:**
  ```bash
  make test    # runs bash scripts/test-all.sh (includes go test -race ./...)
  make lint    # cargo fmt/clippy, go vet, ruff check, npm run lint
  make audit   # cargo audit, govulncheck, pip-audit, npm audit
  ```

### Per-Subsystem Commands

| Subsystem | Lint / Format | Test / Verify |
|---|---|---|
| **Rust Agent (`agent/`)** | `cargo fmt --check` & `cargo clippy --all-targets -- -D warnings` | `cargo test --workspace` |
| **Rust Footprint** | — | `powershell -ExecutionPolicy Bypass -File scripts\check-agent-footprint.ps1` (release binary `<= 7 MB`, idle RSS `<= 10 MB`) |
| **Go Modules** (`proto/gen/go`, `mapper`, `gateway`, `collectors`, `storage`, `tests`) | `go vet ./...` | `go test -race ./...` (`-short` for `storage` and `tests` without live DBs) |
| **Python (`api/`, `connectors/`, `ai/`)** | `ruff check api connectors ai` | `PYTHONPATH=.;api pytest api/tests connectors/tests ai/tests` |
| **Frontend (`ui/`)** | `npm --prefix ui run lint` | `npm --prefix ui test` & `npm --prefix ui run build` |
| **Protobuf (`proto/`)** | `buf lint` | `buf generate` (verify `git diff --exit-code proto/gen/go/`) |

### End-to-End Verification Scripts

Additional verification scripts live in `scripts/` (both `.ps1` and `.sh` variants):
- `scripts/verify-api-e2e.ps1` (`make api-e2e` / `make api-e2e-quick`)
- `scripts/verify-vertical-slice.ps1`
- `scripts/verify-phase3-scale.ps1`
- `scripts/verify-phase4-topology.ps1`
- `scripts/verify-phase5-ai-enterprise.ps1`
- `scripts/verify-phase6-delivery.ps1` (`make e2e-delivery`)
- `scripts/verify-v2.2-universal-telemetry.ps1`

---

## 6. Conventions & Security Hard Rules

- **Multi-tenancy everywhere:** Every table, Kafka topic, query, Valkey key, and API endpoint enforces `tenant_id` (`FORCE ROW LEVEL SECURITY` in PostgreSQL).
- **Agent isolation (`SEC-11`):** Agents talk ONLY to `gateway/` over mTLS (`:9443`). Never embed DB credentials or release DB drivers in `agent/`. Direct DB sinks are isolated behind non-release `dev-lab` + `--unsafe-dev-lab-db-sink` and reject MD5 in favor of `SCRAM-SHA-256`.
- **Bounded resources:** All buffers, queues, retries, JSON bodies (`<= 16 MiB` gateway, `<= 1 MiB` `local-json`), `cel-go` cost (`10,000`), and label budgets (`<= 16` labels, `<= 128` bytes/value) are hard-capped.
- **Signed execution (`SEC-15`):** Server-pushed exec/WASM checks require Ed25519 signature verification; unsigned manifests never execute.
- **Rust agent discipline:** `[profile.release]` uses `opt-level = "z"`, `lto = true`, `codegen-units = 1`, `panic = "abort"`, `strip = true`; `#![forbid(unsafe_code)]`; no `unwrap()` in production code.
- **AI discipline:** Deterministic topology/ML RCA runs first; the LLM only summarizes with PII masking and cited evidence, and never auto-executes destructive actions.
- **Security human-review gate:** Auth/SSO/SAML, agent enrollment/tokens, update/check signing, RBAC/RLS tenancy, Vault `secret_ref`, collector connect-time SSRF, and `cel-go` sandbox rules require human review before merge.

---

## 7. Deployment Profiles

- **Helm v2 (`deploy/helm/zenvora/`):** Supports `values.yaml` (`standard`), `values-lite.yaml` (`lite`), and `values-openshift.yaml` (`openshift`).
- **Air-Gap Bundle (`deploy/airgap/`):** `build-bundle.ps1` / `build-bundle.sh`, `install-airgap.sh`, `generate-sbom.py` (CycloneDX 1.5 SBOM), `gguf-models.yaml`, and `backup-restore.md`.

# Contributing to Zenvora

Thank you for contributing to **Zenvora** — a lightweight, hybrid, self-hosted enterprise observability and correlation platform with a sub-10 MB Rust host agent, Go ingestion gateway and universal collectors, FastAPI control plane + air-gapped AI, and a React/TypeScript micro-frontend console.

This guide covers repository layout, local environment setup, running tests and linters, coding and security conventions, CI/CD checks, and pull request workflow.

---

## 1. Repository Architecture

| Directory | Language / Stack | Purpose |
|---|---|---|
| `agent/` | Rust (`rustc 1.94.0` / `cargo 1.94.0`) | Host agent workspace (`agent-core`, `agent-metrics`, `agent-logs`, `agent-buffer`, `agent-transport`) |
| `gateway/` | Go (`1.26`) | Ingestion gateway: mTLS SPIFFE SAN (`:9443`), OTLP gRPC (`:4317`), OTLP HTTP / PromRW / Universal JSON push (`:4318`), `live.Hub` SSE |
| `mapper/` | Go (`1.26`) | Shared telemetry mapping engine (`tidwall/gjson` + sandboxed `cel-go`) |
| `collectors/` | Go (`1.26`) | Sharded agentless collectors (`snmp`, `winrm`, `ssh`, `k8s`, `cloud`, `restapi`) |
| `storage/` | Go (`1.26`) + SQL | ClickHouse (`26.8 LTS`) & PostgreSQL (`19` + `pgvector`) Goose migrations (`00001`..`00006`), `cmd/migrate`, and Kafka-to-ClickHouse `cmd/writer` |
| `proto/` | Protobuf (`buf`) | Canonical gRPC/Protobuf ingest & config contracts and generated Go stubs (`proto/gen/go/`) |
| `api/` | Python (`3.11+`), FastAPI, Pydantic v2 | Control-plane API, PromQL compiler, alerts, topology, RBAC/OIDC/SAML, `/api/v1/telemetry/*` |
| `connectors/` | Python (`3.11+`) | ServiceNow CMDB, Dynatrace, ManageEngine connectors & weighted entity resolution |
| `ai/` | Python (`3.11+`) | Deterministic BFS/z-score RCA and PII-masked RAG (vLLM / Ollama / template fallback) |
| `ui/` | React `19.3.1`, TypeScript, Vite, StyleX, RTK | Micro-frontend console (`design-system`, `shell`, `mfe-*` workspaces) |
| `deploy/` | Podman Compose, Helm v2, Bash/PS1 | Local dev Compose (`deploy/compose/`), Helm chart (`deploy/helm/zenvora/`), air-gap bundle & CycloneDX SBOM (`deploy/airgap/`) |
| `tests/` | Go (`1.26`) | Cross-tenant isolation & load test suites |
| `scripts/` | PowerShell & Bash | Unified test runners (`test-all.ps1`, `test-all.sh`), footprint checks, E2E verification scripts |

---

## 2. Prerequisites

Install the toolchains for the subsystems you plan to work on:

- **Git** & **Buf** (only needed if modifying `.proto` files under `proto/`)
- **Rust** (`rustup` stable with `rustfmt` and `clippy`, tested with `1.94.0`)
- **Go** (`1.26+`)
- **Python** (`3.11+`) with virtual environment (`api/.venv`)
- **Node.js** (`24+`) and **npm** (`11+`)
- **Podman** (`6.2+`) with `podman compose` (or Docker Compose) for backing stores

---

## 3. Local Development Setup

### 3.1 Start Backing Stores (Podman Compose)

Use `standard` (full stack with Kafka KRaft) or `lite` (no Kafka, for 2 GiB RAM hosts):

```powershell
# Full stack: kafka (:9092), clickhouse (:8123/:9000), postgres (:5432), valkey (:6379), seaweedfs (:8333)
podman compose -f deploy/compose/compose.yml --profile standard up -d --wait

# Lite stack (no Kafka)
podman compose -f deploy/compose/compose.yml --profile lite up -d --wait
```

> **Windows 11 Podman Note:** The default Podman WSL2 VM ships with 2 GiB RAM. All services in `deploy/compose/compose.yml` have `mem_limit` caps, or you can increase VM memory:
> `podman machine stop; podman machine set --memory 4096; podman machine start`

### 3.2 Run Database Migrations & Dev Seed

```powershell
cd storage
go run ./cmd/migrate up
go run ./cmd/migrate seed
```

`seed` is idempotent and provisions the dev tenant (`00000000-0000-0000-0000-000000000001`), admin role, and dev API token.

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

### 3.5 Running Services Locally

- **Storage Writer:** `cd storage; go run ./cmd/writer`
- **Ingestion Gateway:** `cd gateway; $env:QUEUE_BACKEND="kafka"; go run ./cmd/gateway`
- **Control-Plane API:** `cd api; .\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000`
- **Frontend UI:** `npm --prefix ui run dev` (serves on `http://localhost:5173`)
- **Host Agent:** `cd agent; cargo run --release -- --gateway-addr https://127.0.0.1:9443 --tenant-id 00000000-0000-0000-0000-000000000001 --host-id dev-host-01 --interval-secs 5`

---

## 4. Testing & Verification

Run the unified test suite before opening a PR:

- **Windows (PowerShell):**
  ```powershell
  powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1
  ```
- **Linux / macOS:**
  ```bash
  make test   # runs bash scripts/test-all.sh (includes go test -race)
  ```

### Per-Subsystem Commands

| Subsystem | Lint / Format | Test |
|---|---|---|
| **Rust Agent (`agent/`)** | `cargo fmt --check` & `cargo clippy --all-targets -- -D warnings` | `cargo test --workspace` |
| **Rust Footprint** | — | `powershell -ExecutionPolicy Bypass -File scripts\check-agent-footprint.ps1` (release binary `<= 7 MiB`, idle RSS `<= 10 MiB`) |
| **Go Modules** (`proto/gen/go`, `mapper`, `gateway`, `collectors`, `storage`, `tests`) | `go vet ./...` | `go test -race ./...` (`-short` for `storage` and `tests` without live DBs) |
| **Python (`api/`, `connectors/`, `ai/`)** | `ruff check api connectors ai` | `PYTHONPATH=.:api pytest api/tests connectors/tests ai/tests` |
| **Frontend (`ui/`)** | `npm --prefix ui run lint` (`tsc --noEmit`) | `npm --prefix ui test` (`vitest run`) & `npm --prefix ui run build` |
| **Protobuf (`proto/`)** | `buf lint` | `buf generate` (verify `git diff --exit-code proto/gen/go/`) |
| **Helm & Airgap** | `helm lint deploy/helm/zenvora` (all values files) | `python3 deploy/airgap/generate-sbom.py --dry-run` & `bash deploy/airgap/build-bundle.sh --dry-run` |

### Storage Integration Tests (ClickHouse + PostgreSQL RLS)

With `deploy/compose/compose.yml` running and migrated:

```powershell
cd storage
go test -v ./...
```

---

## 5. Engineering & Security Conventions

All contributions must respect Zenvora's hard architectural and security invariants:

1. **Multi-Tenancy Everywhere:**
   Every table, Kafka topic, query, Valkey key, and API endpoint must enforce `tenant_id`. PostgreSQL tables use `FORCE ROW LEVEL SECURITY`. Cross-tenant isolation tests are mandatory for new data paths.
2. **Agent Isolation (`SEC-11`):**
   `agent/` must communicate **only** with `gateway/` over mTLS (`:9443`). Never embed DB credentials or release DB drivers in `agent/` (direct DB sinks are gated behind non-release `dev-lab` + `--unsafe-dev-lab-db-sink` and reject MD5).
3. **Bounded Resources:**
   All buffers, queues, retries, JSON bodies (`<= 16 MiB` gateway, `<= 1 MiB` `local-json`), `cel-go` evaluation cost (`10,000`), and label budgets (`<= 16` labels, `<= 128` bytes/value) must be hard-capped.
4. **Signed Execution (`SEC-15`):**
   Server-pushed exec/WASM checks require Ed25519 signature verification; unsigned manifests must never execute.
5. **Rust Agent Discipline:**
   - `#![forbid(unsafe_code)]` — no `unsafe` blocks.
   - No `unwrap()` in production paths (use explicit error handling).
   - Release profile (`opt-level = "z"`, `lto = true`, `codegen-units = 1`, `panic = "abort"`, `strip = true`) must remain `<= 7 MiB` binary and `<= 10 MiB` idle RSS.
6. **AI Discipline:**
   Deterministic topology/ML RCA comes first; LLMs only summarize with PII masking and cited evidence and must never auto-execute destructive actions.
7. **Human Security Review Gate:**
   Changes touching auth/SSO/SAML, agent enrollment/tokens, update/check signing, RBAC/RLS tenancy, Vault `secret_ref`, collector connect-time SSRF protection, or `cel-go` sandbox rules require explicit human security review before merge.
8. **No Secrets in Git:**
   Never commit `.env`, `*.pem`, `*.key`, `*.crt`, credentials, tokens, or `ai-workspace/scratch/` artifacts.

---

## 6. CI Pipeline Overview

GitHub Actions (`.github/workflows/ci.yml`) runs on every push to `main` and every pull request:

- **`proto`**: `buf lint`, `buf breaking` (on PRs), and `buf generate` freshness check.
- **`go`**: `go vet` and `go test -race` across `proto/gen/go`, `mapper`, `storage` (`-short`), `gateway`, `collectors`, and `tests` (`-short`).
- **`storage-integration`**: Spins up PostgreSQL (`pgvector:0.8.7-pg19-trixie`) + ClickHouse (`26.8.55-alpine`), runs `migrate up`, runs `migrate seed` twice (idempotency), and executes full `storage` RLS/rollup tests.
- **`rust`**: Matrix across `ubuntu-latest`, `ubuntu-24.04-arm`, and `windows-latest` running `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test --workspace`, `cargo build --release`, and the `<= 7 MiB` binary size gate.
- **`python`**: `ruff check api connectors ai` and `pytest api/tests connectors/tests ai/tests`.
- **`ui`**: `npm ci`, `npm run lint`, `npm test`, and `npm run build`.
- **`helm-and-airgap`**: `helm lint` + `helm template` for `standard`, `lite`, and `openshift` values, plus `generate-sbom.py --dry-run` and `build-bundle.sh --dry-run`.
- **`dependency-audit`**: `cargo audit`, `govulncheck`, `pip-audit`, and `npm audit --audit-level=high`.

---

## 7. Commit & Pull Request Guidelines

- Use **Conventional Commits**: `feat:`, `fix:`, `docs:`, `refactor:`, `chore:`, `perf:`, `ci:`, `test:`.
- Keep PRs focused and atomic; include unit/integration tests for new behavior or bug fixes.
- If you modify `.proto` files, commit the regenerated stubs under `proto/gen/go/`.
- Do not commit generated artifacts (`node_modules/`, `dist/`, `target/`, `.venv/`, `__pycache__/`, `ai-workspace/scratch/`).
- Ensure all local checks (`scripts/test-all.ps1` or `make test`, plus `make lint`) pass before requesting review.

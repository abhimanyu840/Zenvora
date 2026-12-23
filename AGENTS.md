# Zenvora

Zenvora is a lightweight, hybrid, self-hosted enterprise observability and correlation platform that sits on top of existing tools (Dynatrace, ManageEngine, ServiceNow CMDB) with AI that never leaves the customer network. It pairs a sub-10 MB Rust host agent and Go agentless/universal collectors with unified multi-source topology, deterministic-first RCA, and air-gapped LLM explanations — targeting 10,000 hosts (~500k metrics/sec) on-prem/air-gapped first, plus a single-node `lite` profile.

**Status:**
- ✅ **v1.0 MVP** (Phases 1–6) & **v2.1 Agent Power & Optimization** shipped.
- ✅ **v2.2 Universal Telemetry Ingestion & Custom JSON** (Phases 12–15) implemented on disk (shared Phase 16 verification; human security review deferred).
- 🚧 **Stabilization pass (`ZV-FIX-01..07`)** — fixing Phase 54 UAT, API test isolation, data-integrity idempotency/dedup, and topology provenance/freshness before next architecture phases.
- ⏸️ **Phases 55–57** plans exist on disk (unexecuted). See `docs/validation/real-server-validation-register.md` and `docs/validation/engineering-stabilization-report.md`.

## Stack

- **Host agent (`agent/`):** Rust (`rustc 1.94.0` / `cargo 1.94.0`) — static binary (`2.75 MiB` release / `7.36 MiB` idle RSS), `tokio` `current_thread`, Win32/`/proc` direct reads, `rusqlite` bounded buffer, `ring` Ed25519 update & check signature verification, opt-in `local-json` loopback puller.
- **Ingestion gateway, universal mapper & collectors (`gateway/`, `mapper/`, `collectors/`):** Go (`go 1.26.1`) — mTLS SPIFFE SAN (`:9443`), OTLP gRPC (`:4317`), OTLP HTTP / Prometheus remote-write / Universal JSON push (`:4318`), `live.Hub` SSE, shared `mapper/` (`tidwall/gjson` + sandboxed `cel-go`), and sharded agentless collectors (`snmp`, `winrm`, `ssh`, `k8s`, `cloud`, `restapi`).
- **Storage (`storage/`):** ClickHouse `26.8 LTS` (`Gorilla`+`ZSTD` gauges, `Delta`+`ZSTD` counters/timestamps, 1m/5m/1h rollups, `00001..00004` migrations) + PostgreSQL `19` + `pgvector 0.8.7` (`FORCE ROW LEVEL SECURITY`, `00001..00027` Goose migrations) + Valkey `9.2.1` + SeaweedFS `4.x` + Kafka `4.3.x` KRaft (via `franz-go`).
- **Control plane, connectors & AI (`api/`, `connectors/`, `ai/`):** Python `3.11.9` + FastAPI + Pydantic v2 — PromQL compiler, alerts, topology, ServiceNow/Dynatrace/ManageEngine + weighted entity resolution, deterministic BFS/z-score RCA, PII-masked vLLM/Ollama/template RAG, OIDC/SAML, RBAC, and `/api/v1/telemetry/*`.
- **Frontend (`ui/`):** React `19.3.1` + TypeScript + Vite `8.3.8` + StyleX + Redux Toolkit `combineSlices` (`npm` workspaces: `design-system`, `shell`, `mfe-metrics`, `mfe-hosts`, `mfe-logs`, `mfe-alerts`, `mfe-incidents`, `mfe-topology`, `mfe-admin`).
- **Deployment (`deploy/`):** Podman Compose (`deploy/compose/compose.yml`), single Helm v2 chart (`deploy/helm/zenvora/` for `standard`, `lite`, `openshift`), and air-gap bundle + CycloneDX 1.5 SBOM (`deploy/airgap/`).

## Commands

| Task | Command | Notes |
|---|---|---|
| Full test suite (Windows) | `powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1` | Runs `cargo test`, `go test`, `pytest`, `vitest` |
| Full test suite (Linux/CI) | `make test` (`bash scripts/test-all.sh`) | Includes `go test -race ./...` |
| Linters (Linux/CI) | `make lint` | `cargo fmt/clippy`, `go vet`, `ruff`, `npm run lint` |
| Security audits (CI) | `make audit` | `cargo audit`, `govulncheck`, `pip-audit`, `npm audit` |
| Rust footprint check | `powershell -ExecutionPolicy Bypass -File scripts\check-agent-footprint.ps1` | Release binary `<= 7 MB`, idle RSS `<= 10 MB` |
| Local dev stack | `podman compose -f deploy/compose/compose.yml --profile standard up -d` | Full stack (Kafka KRaft, ClickHouse, Postgres+pgvector, Valkey, SeaweedFS); `--profile lite` excludes Kafka and SeaweedFS |

## Conventions & Hard Rules

- **Multi-tenancy everywhere:** Every table, Kafka topic, query, Valkey key, and API endpoint enforces `tenant_id` (`FORCE ROW LEVEL SECURITY` in Postgres).
- **Agent isolation (`SEC-11`):** Agents talk ONLY to `gateway/` over mTLS (`:9443`); never embed DB credentials or release DB drivers in `agent/` (direct DB sinks are isolated behind non-release `dev-lab` + `--unsafe-dev-lab-db-sink` and reject MD5 in favor of `SCRAM-SHA-256`).
- **Bounded resources:** All buffers, queues, retries, JSON bodies (`<= 16 MiB` gateway, `<= 1 MiB` `local-json`), `cel-go` cost (`10,000`), and label budgets (`<= 16` labels, `<= 128` bytes/value) are hard-capped.
- **Signed execution (`SEC-15`):** Server-pushed exec/WASM checks require Ed25519 signature verification; unsigned manifests never execute.
- **Rust agent discipline:** `[profile.release]` uses `opt-level = "z"`, `lto = true`, `codegen-units = 1`, `panic = "abort"`, `strip = true`; `#![forbid(unsafe_code)]`; no `unwrap()` in production code.
- **AI discipline:** Deterministic topology/ML RCA first; LLM only summarizes with PII masking and cited evidence; never auto-execute destructive actions.
- **Security human-review gate:** Auth/SSO/SAML, agent enrollment/tokens, update/check signing, RBAC/RLS tenancy, Vault `secret_ref`, collector connect-time SSRF, and `cel-go` sandbox rules require human review before merge. **Human/security reviews are deferred to real-server validation (`docs/validation/real-server-validation-register.md`) and must never be falsely marked complete or approved.**
- **Directory contracts (`README.md`):** Before editing files in a subdirectory, read the root blueprint ([README.md](README.md)) and the target directory's `README.md` (if present) for documented `Interface`, `Invariants`, and `Side Effects` contracts.
- **Honest reporting:** Never claim scale, accuracy, HA, or test results that were not run end to end; always report failures and skipped checks.

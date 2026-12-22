# Repository Scripts

## Overview

Collection of 29 operational, build, release, sanitization, scale-benchmark, and end-to-end verification scripts (`13` `.ps1`, `12` `.sh`, `4` `.py`). PowerShell and Bash pairs mirror Windows and Linux/CI workflows for testing, agent footprint checks, vertical-slice E2E, phase verification gates, and v2.2 universal telemetry.

## Interface

### Build, Dev, Test & Release

- [`start-all.ps1`] — Starts full local dev stack: Podman Compose (`standard`), storage migrations/seed, dev PKI certs (if missing), Go gateway (`:9443`, `:4317`, `:4318`), FastAPI uvicorn (`:8000 --reload`), and Vite UI (`:5173`). No parameters.
- [`test-all.ps1`] / [`test-all.sh`] — Runs all 4 test suites: Rust (`cargo test --workspace`), Go (`proto/gen/go`, `mapper`, `gateway`, `collectors`, plus `-short` on `storage`, `tests`; `-race` in `.sh`), Python (`pytest api/tests connectors/tests ai/tests -q` with `PYTHONPATH=.;api`), and UI (`npm --prefix ui test`). No parameters.
- [`export-release.ps1`] — Builds and stages a self-contained `windows-amd64` release bundle + CycloneDX 1.5 SBOM + `RELEASE_MANIFEST.json` + `checksums.sha256` + zip archive. Flags: `-Version` (default `"0.2.0"`), `-OutputRoot` (default `"dist"`), `-SkipRustBuild`, `-SkipUiBuild`, `-SkipZip`.
- [`check-agent-footprint.ps1`] / [`check-agent-footprint.sh`] — Builds release `agent-core` binary and verifies binary size `<= 7 MiB` (`7340032` bytes) and 5-second idle RSS / `WorkingSet64` `<= 10 MiB` (`10485760` bytes). No parameters.

### Python Data, Profile & Connector Utilities

- [`import-oneview.py`] — Stdlib-only CLI converting OneView `devices.json` shapes into normalized `storage_sources` / `storage_sites` JSON. Flags: `--input <path>` (required), `--tenant-id <id>` (required), `--output <path>`, `--dry-run` / `--no-dry-run` (default `True`).
- [`validate-storage-profile.py`] — Validates `zenvora/storage-profile/v1` YAML/JSON profile packs (schema, budgets, allowlist `reads: true`, pipeline cross-check). Positional args: `<profile.yaml> [...]` (exit `2` if omitted, `1` on failure).
- [`replay_vendor_connectors.py`] — Runs ServiceNow, Dynatrace, OpManager, and SDP connectors in mock or live-sandbox mode. Flags: `--mode mock|live` (default `"mock"`), `--capture-dir <path>`. Env vars (live mode): `SERVICENOW_URL`, `SERVICENOW_TOKEN` or `SERVICENOW_USER`/`SERVICENOW_PASSWORD`, `DYNATRACE_URL`, `DYNATRACE_API_TOKEN`, `OPMANAGER_URL`, `OPMANAGER_API_KEY`, `SDP_URL`, `SDP_AUTH_TOKEN`, `SDP_AUTH_MODE`.
- [`sanitize_fixture.py`] — Deterministic JSON fixture redactor & hygiene checker (redacts sensitive keys to `"REDACTED"`, maps non-doc IPs to RFC 5737/3849 `198.51.100.x` / `2001:db8::x`, maps FQDNs to `sanitized-host-N.example.invalid`). Flags: `--in <file>` + `--out <file>`, or `--check <path>`.

### Scale Benchmarks

- [`run-scale-benchmark.ps1`] — Windows benchmark wrapper. Flags: `-Profile smoke|1h-500k|24h-soak|churn-1m` (default `"smoke"`), `-GatewayAddr`, `-GatewayMetricsUrl`, `-WriterMetricsUrl`, `-ApiUrl`, `-ClickHouseDsn`, `-VerifyClickHouse`. Env: `ZENVORA_API_TOKEN` (presence checked, never logged), `ZENVORA_CA_CERT`, `ZENVORA_CA_KEY`, `ZENVORA_TENANT_ID`.
- [`run-scale-benchmark.sh`] — Linux/Bash benchmark wrapper. Flags: `--profile smoke|1h-500k|24h-soak|churn-1m`, `-h|--help`. Env: `ZENVORA_GATEWAY_ADDR`, `ZENVORA_API_URL`, `ZENVORA_CH_DSN`, `ZENVORA_GATEWAY_METRICS_URL`, `ZENVORA_WRITER_METRICS_URL`, `ZENVORA_CA_CERT`, `ZENVORA_CA_KEY`, `ZENVORA_TENANT_ID`, `ZENVORA_VERIFY_CLICKHOUSE`, `ZENVORA_API_TOKEN`.

### Packaging, Air-Gap & Helm Verification

- [`verify-airgap-timed.sh`] — Times `install-airgap.sh` + `verify-helm-smoke.sh --mode probe` against a 30-minute (`1800s`) SLA. Flags: `--bundle-dir`, `--profile` (default `"lite"`), `--namespace`, `--release`, `--registry`, `--timeout` (default `"25m"`), `--report`.
- [`verify-helm-smoke.sh`] — Helm lint/template validator (`standard`, `lite`, `openshift`) and in-cluster port-forward `/healthz`, `/readyz`, `/metrics` probe runner. Flags: `--mode lint|cluster|probe` (default `"lint"`), `--profile` (default `"lite"`), `--namespace`, `--release`, `--timeout` (default `"15m"`).
- [`verify-linux-packages.sh`] — Container smoke test verifying `.deb` (`debian:bookworm-slim`), `.rpm` (`rockylinux:9`), and `.tar.gz` (`alpine:3.20`) static musl linkage (`ldd`), systemd unit presence, and `zenvora-agent --health-check`. Positional arg: `<dist_dir>` (default `dist`).

### End-to-End & Phase Verification Gates

- [`verify-api-e2e.ps1`] / [`verify-api-e2e.sh`] — Boots Compose, runs migrations/seed, generates PKI, launches JWKS/writer/gateway/API, runs `tests/api/pytest` + Newman. `.ps1` flags: `-Quick`, `-ApiPort`, `-GatewayHttpPort`, `-GatewayGrpcPort`, `-GatewayOtlpPort`, `-JwksPort`. `.sh` env: `API_PORT`, `GW_HTTP_PORT`, `GW_GRPC_PORT`, `GW_OTLP_PORT`, `JWKS_PORT`, `QUICK`.
- [`verify-vertical-slice.ps1`] / [`verify-vertical-slice.sh`] — Full agent-to-gateway-to-Kafka-to-ClickHouse-to-API/SSE slice + agent footprint + UI build. `.ps1` flags: `-Profile standard|lite` (default `"standard"`), `-IncludeConnectorSlice` (adds mock ServiceNow sync/outage check). `.sh` runs `standard` profile only.
- [`verify-phase3-scale.ps1`] / [`verify-phase3-scale.sh`] — 1,000-host `>= 50k` metrics/sec load test with mid-stream gateway/writer restart + `tests/isolation/...` (`ZENVORA_INTEGRATION=1`).
- [`verify-phase4-topology.ps1`] / [`verify-phase4-topology.sh`] — Migrations + Postgres RLS tests, ServiceNow mock sync + CMDB diff, OTLP HTTP & Prometheus Snappy remote-write ingest, 100-alert storm correlation (`<= 5` incidents), and `/api/v1/topology` check.
- [`verify-phase5-ai-enterprise.ps1`] / [`verify-phase5-ai-enterprise.sh`] — Offline mock JWKS + Dynatrace + OpManager E2E: deterministic RCA (`ZENVORA_AI_PROVIDER=disabled`), entity resolution merge/split, RBAC 403s, SAML XML-DSig accept/tamper-reject, audit log immutability, and cross-tenant isolation.
- [`verify-phase6-delivery.ps1`] / [`verify-phase6-delivery.sh`] — Footprint gate, PromQL pytest, Helm lint/template, air-gap `--dry-run`, `tests/load` tests, and optional 10s soak burst if `:9443` is listening. `.ps1` flags: `-SkipFootprint`, `-RunSoakIfGatewayUp`. `.sh` flags: `--skip-footprint`, `--no-soak`.
- [`verify-v2.2-universal-telemetry.ps1`] / [`verify-v2.2-universal-telemetry.sh`] — Seeds vendor mapping presets, registers `hitachi-ops-push`, pushes generic & profile-mapped JSON to `:4318`, and queries `/api/v1/query`. `.ps1` flags: `-ApiBaseUrl`, `-GatewayHttpUrl`, `-BearerToken` (defaults to `ZENVORA_API_TOKEN`). `.sh` positional args: `<api_base> <gateway_http> <token>` (or `ZENVORA_API_TOKEN`).

## Invariants

- [`check-agent-footprint.ps1`] / [`check-agent-footprint.sh`] — Hard limits: release binary `<= 7 MiB` (`7340032` B) and idle RSS `<= 10 MiB` (`10485760` B).
- [`export-release.ps1:Copy-CleanTree`] — Intentionally excludes `deploy/certs/`, `.env`, `.key`/`.pem`/`.crt`/`.db*`/`.pyc`, caches, `tests`, `node_modules`, and `target` from release archives.
- [`import-oneview.py`] — Defaults to `--dry-run` (writes `--output` only with `--no-dry-run`), recursively strips plaintext secret keys, strips embedded URL credentials, upgrades `verify=False`/`insecure=True` to `tls_mode="verify"`, emits relative `secret_ref` (`storage/<site>/<slug>`), and rejects duplicate `(site, external_id)` pairs.
- [`validate-storage-profile.py`] — Enforces `apiVersion == "zenvora/storage-profile/v1"`, allowlist `reads: true`, HTTP methods `GET`/`POST`/`HEAD`, budget ceilings (`max_calls <= 5000`, `max_seconds <= 300`, `max_fanout <= 128`, `max_pages <= 100`, `max_bytes <= 16777216`), and cross-checks every pipeline request step against the allowlist.
- [`run-scale-benchmark.ps1`] — Refuses non-`smoke` profiles (`1h-500k`, `24h-soak`, `churn-1m`) on Windows with exit code `2` (`PENDING_RUN`); writes `SKIPPED` report if gateway or CA certs are absent. Never logs `ZENVORA_API_TOKEN`.
- [`run-scale-benchmark.sh`] — Flags non-Linux or `< 16 CPU / 32 GiB RAM` hosts as `NON-CERTIFYING` for `1h-500k`/`24h-soak` profiles; never echoes `ZENVORA_API_TOKEN` or DSN credentials.
- [`verify-airgap-timed.sh`] — Fails if elapsed install + probe time `>= 1800s` (30-minute SLA).
- [`verify-helm-smoke.sh`] — Requires Strimzi CRD `kafkas.kafka.strimzi.io` in `--mode cluster` for `standard`/`openshift` profiles; asserts rendered standard manifests include `app.kubernetes.io/profile:`.
- [`verify-linux-packages.sh`] — Rejects any dynamically linked binary (`=>`, `Error loading shared library`, `not found`) across Debian, Rocky, and Alpine containers.
- [`replay_vendor_connectors.py`] — Uses `allow_private=True` only in `mock` mode and `allow_private=False` in `live` mode; labels evidence `SIMULATED` (mock), `SKIPPED_NO_CREDENTIALS`, or `REAL_SYSTEM_TESTED` (live).

## Side Effects

- **Process/container orchestration:** `start-all.ps1` kills processes listening on ports `5173`, `8000`, `9443`, `4317`, `4318` via `taskkill /F /T` and starts Podman Compose + app processes. `verify-api-e2e.*`, `verify-vertical-slice.*`, `verify-phase3-scale.*`, `verify-phase4-topology.*`, and `verify-phase5-ai-enterprise.*` start Podman Compose, run DB migrations/seeds, generate dev PKI certs in `deploy/certs/`, build binaries, spawn temporary servers, write logs/binaries/temp scripts under `ai-workspace/scratch/`, and insert/clean up synthetic DB/ClickHouse test data (note: `verify-phase5-ai-enterprise.*` inserts a Tenant B row via migrator DSN and cleans up Tenant A entities/rules/incidents on exit).
- **Release & packaging:** `export-release.ps1` deletes/recreates `<OutputRoot>/zenvora-<Version>-windows-amd64` and writes `.zip` + `.zip.sha256`. `check-agent-footprint.*` builds `agent/target/release/agent-core`, launches it briefly with a temp SQLite DB in `ai-workspace/scratch/`, kills it, and deletes the temp DB.
- **Benchmarks & cluster probes:** `run-scale-benchmark.*` writes JSON/MD (and RSS logs on Linux) under `ai-workspace/scale-reports/`. `verify-airgap-timed.sh` writes logs under `ai-workspace/scratch/airgap-install-timed.log` and invokes `install-airgap.sh` + `kubectl port-forward`. `verify-helm-smoke.sh` runs `helm upgrade --install` in `cluster` mode and `kubectl port-forward` in `probe`/`cluster` modes. `verify-linux-packages.sh` runs ephemeral `docker`/`podman` containers mounting package files read-only.
- **Python utilities & telemetry checks:** `import-oneview.py` writes `--output` only with `--no-dry-run`. `sanitize_fixture.py` writes `--out` (creating parents). `replay_vendor_connectors.py` connects to mock or live vendor APIs and writes `<vendor>-raw-capture.json` when `--capture-dir` is passed. `verify-v2.2-universal-telemetry.*` mutates the live API/ClickHouse instance (seeds presets, registers `hitachi-ops-push`, ingests test metrics).

## Verification

Repo-wide test suites:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1
```

```bash
make test   # runs bash scripts/test-all.sh (includes go test -race ./...)
```

Quick standalone checks for Python utilities (no running stack required):

```powershell
python scripts\import-oneview.py --help
python scripts\sanitize_fixture.py --help
python scripts\replay_vendor_connectors.py --mode mock
```

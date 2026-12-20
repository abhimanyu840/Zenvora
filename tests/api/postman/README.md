# Zenvora Postman Collection & Newman Suite

## Structure

- `zenvora.postman_collection.json` — 17-folder API E2E collection covering health, auth, RBAC, tenancy, ingestion, metrics/PromQL/logs, alerts/incidents, topology/RCA, connections hub, telemetry profiles, connectors/resolution, admin/audit, security negatives, and teardown.
- `env.local.postman_environment.json` / `env.ci.postman_environment.json` — Secret-free environments. Tokens are injected at runtime from `tests/api/seed.py` output (`ai-workspace/e2e-seed/seed_output.json`) or CI secrets via `--env-var`.
- `data/rbac_roles.json` & `data/negative_inputs.json` — Iteration datasets for data-driven Newman runs.

## Import into Postman

1. Import `zenvora.postman_collection.json` and `env.local.postman_environment.json`.
2. Run `python tests/api/seed.py` (with Postgres & ClickHouse up).
3. Copy the generated tokens from `ai-workspace/e2e-seed/seed_output.json` into your active Postman environment (`tenantA_token`, `tenantB_token`, `admin_token`, `operator_token`, `auditor_token`, `viewer_token`).

## Run via Newman

- **Linux/macOS/CI:** `bash tests/api/newman/run.sh`
- **Windows PowerShell:** `powershell -ExecutionPolicy Bypass -File tests/api/newman/run.ps1`

Reports are written to `tests/api/newman/reports/` (gitignored):
- `newman.xml` (JUnit XML)
- `newman.html` (HTMLExtra report when `newman-reporter-htmlextra` is installed)

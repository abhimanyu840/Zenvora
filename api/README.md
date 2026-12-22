# Control Plane API (`api`)

## Overview

Python package `zenvora-api` (`0.1.0`, `requires-python = ">=3.11"`) housing Zenvora's FastAPI control plane ([pyproject.toml](./pyproject.toml#L1-L5)). Runtime dependencies are pinned in [requirements.txt](./requirements.txt#L1-L12) (`fastapi==0.165.1`, `uvicorn[standard]==0.55.0`, `pydantic==2.14.4`, `clickhouse-connect==1.14.0`, `psycopg[binary]==3.3.9`, `prometheus-client==0.26.0`, `httpx>=0.28.0`, `PyJWT[crypto]==2.15.1`, `defusedxml==0.7.1`, `cryptography==51.0.1`, plus dev tools `pytest>=8.3.0` and `ruff>=0.9.0`).

Linting targets `py311` with `line-length = 100` and Ruff rule sets `E`, `F`, `I`, `UP`, `B` ([pyproject.toml](./pyproject.toml#L11-L16)). Tests live under `api/tests` (excluded from package contract READMEs; configured with `testpaths = ["tests"]`, `pythonpath = [".", ".."]` in [pyproject.toml](./pyproject.toml#L7-L9)):

```powershell
$env:PYTHONPATH = ".;api"
python -m pytest api/tests -q
```

*(Note: Test command not executed during documentation bootstrap because no shell tool was available in this worker session.)*

## Subdirectories & Boundaries

- [app](./app/README.md) — Core FastAPI application (`create_app`), configuration, auth/OIDC/SAML, RBAC, audit logger, JIT enrollment, SSRF guard, secret-ref validation, ClickHouse telemetry storage, alert evaluator, service health analytics, offline PDF/CSV writer, bulk storage CSV validator, and telemetry presets.
  - [app/promql](./app/promql/README.md) — PromQL lexer, parser, and ClickHouse SQL compiler.
  - [app/routers](./app/routers/README.md) — 29 mounted FastAPI router modules serving `/api/v1/*`.
  - [app/services](./app/services/README.md) — Backend health probe and workspace-status sanitization services.

### Cross-Package Boundaries
- Depends on sibling `ai/` packages (`ai.correlation`, `ai.llm`, `ai.rca`) for alert correlation, PII masking, RAG retrieval, and RCA explanation.
- Depends on sibling `connectors/` packages (`connectors.servicenow`, `connectors.manifests`, `connectors.resolution`, etc.) for CMDB sync, connector manifest validation/probing, and entity resolution.
- Reads/writes PostgreSQL with tenant Row-Level Security (`app.tenant_id`), queries ClickHouse with explicit `tenant_id` filters, probes Valkey on `/readyz`, and relays live SSE streams from `gateway/`.

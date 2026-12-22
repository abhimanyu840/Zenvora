# Zenvora Connectors (`zenvora-connectors`)

## Overview

Python `>=3.11` package (`pyproject.toml`: `name = "zenvora-connectors"`, `version = "0.1.0"`) providing OpenTelemetry-aligned canonical inventory/alert/ticket models, capability manifests with a 5-class error taxonomy, optional CMDB/allowlisted inventory adapters with dry-run-first reconciliation, weighted cross-source entity resolution, and read-only vendor connectors (ServiceNow, Dynatrace, ManageEngine OpManager & ServiceDesk Plus).

## Interface

Top-level package marker [`__init__.py`] declares only the module docstring. Functional interfaces live in 7 child packages:

- [`./canonical/README.md`](./canonical/README.md) — Canonical OTel-aligned models (`CanonicalEntity`, `CanonicalRelationship`, `CanonicalAlert`, `CanonicalTicket`) and FQDN/hostname/IP normalization helpers.
- [`./dynatrace/README.md`](./dynatrace/README.md) — Read-only Dynatrace Environment v2 / Smartscape async client, mappers, mock server, and Postgres RLS sync.
- [`./inventory/README.md`](./inventory/README.md) — Optional `inventory-adapter.v1` validator, runtime adapters (`standalone_no_cmdb`, `readonly_db_allowlisted`, `csv_file_drop`, `cmdb_generic_api`, `cmdb_servicenow`), static allowlisted SQL templates, and dry-run-first `ReconciliationEngine`.
- [`./manageengine/README.md`](./manageengine/README.md) — Read-only ManageEngine OpManager and ServiceDesk Plus v3 async clients, mappers, mock servers, and Postgres RLS sync runners.
- [`./manifests/README.md`](./manifests/README.md) — `connector-manifest.v1` Draft 2020-12 registry (6 built-in manifests), capability guard, and 5-class error taxonomy.
- [`./resolution/README.md`](./resolution/README.md) — Confidence-scored cross-source entity matching (`0.85` auto-merge / `0.60` review queue), attribute precedence/authority policy resolver, and Postgres RLS `EntityResolutionService`.
- [`./servicenow/README.md`](./servicenow/README.md) — Incremental ServiceNow Table API client (plus `[HUMAN REVIEW]` opt-in `create_ci`), mappers, webhook parser, mock server, and Postgres RLS sync.

Tooling configuration in [`pyproject.toml`]:

- `[tool.pytest.ini_options]`: `testpaths = ["tests"]`, `pythonpath = [".", ".."]`.
- `[tool.ruff]`: `target-version = "py311"`, `line-length = 100`, lint rules `["E", "F", "I", "UP", "B"]`.

## Invariants

- **Tenant isolation:** All canonical models require `tenant_id: UUID` ([`canonical/models.py`]), and every Postgres sync/resolution path executes `SELECT set_config('app.tenant_id', %s, true)` before reading or writing RLS-protected tables.
- **SSRF & secret hygiene:** Vendor clients validate target URLs against `app.ssrf.validate_webhook_url` (with DNS-resolving private/loopback/metadata fallback unless `allow_private=True`) and mark secret fields `repr=False`. Inventory adapters enforce pointer-only `secret_ref` values and forbid raw SQL keys (`[HUMAN REVIEW]` gates `T-53-07..10`).
- **Fail-fast error classification:** Non-retryable error classes (`auth_failed`, `permission_denied`, `unsupported_op`) never retry; only `rate_limited` and `transient` retry with bounded backoff ([`manifests/errors.py`]).
- **Read-only by default:** Write-back paths (`ServiceNowClient.create_ci`, outbound CMDB reconciliation) require explicit opt-in (`authoritative_sync` / `cmdb_writeback_opted_in=True`) and `[HUMAN REVIEW]`.

## Side Effects

- Outbound HTTP `GET` (and opt-in `POST` for ServiceNow OAuth2 / `create_ci`) and DNS lookups during SSRF validation in vendor clients.
- Postgres reads/writes (watermarks, entities, source records, merge links, review candidates, relationships, conflicts, authority/override policies) inside sync and resolution services.
- Schema file reads from `contracts/v1/` (cached via `@lru_cache(maxsize=1)`) in `manifests/registry.py` and `inventory/adapters.py`.
- Local TCP binds and daemon threads when mock servers are started.

## Verification

Run from repo root (with `PYTHONPATH=.;api`):

```powershell
$env:PYTHONPATH = ".;api"
python -m pytest connectors/tests -q
```

Repo-wide suite:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1
```

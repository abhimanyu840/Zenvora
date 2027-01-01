# Phase 20 Drift Report (2027-01-01)

Target: `.planning/phases/20-enterprise-differentiators/` vs. live codebase (read-only audit; no production files modified).

## 20-CONTEXT.md

- **Missing live schema support for hardened ticket approval (`DIFF-02`):** `storage/postgres/migrations/00012_problems_u9.sql:61-76` defines `incident_tickets.status CHECK (status IN ('pending_approval', 'created', 'rejected', 'failed'))` without `'dispatching'` and has no `idempotency_key` column. `claim_ticket_for_dispatch` (`api/app/routers/incidents.py:1118-1150`) executes `UPDATE incident_tickets SET status = 'dispatching', idempotency_key = %s ...`, which will fail against live PostgreSQL until a forward migration alters `incident_tickets`.
- **Vault `secret_ref` runtime gap (`CONN-18`):** `20-CONTEXT.md` references `validate_secret_ref()` supporting `env:ZENVORA_*` and `vault://`. While format validation accepts `vault://`, live Vault secret resolution is not wired in this runtime — `_validate_and_resolve_secret_ref` (`api/app/routers/topology.py:1066-1069`) returns HTTP `503` for `vault://` pointers.

## 20-RESEARCH.md

- **Missing live schema support for hardened ticket approval:** Same divergence as above (`storage/postgres/migrations/00012_problems_u9.sql:61-76` vs. `api/app/routers/incidents.py:1118-1150`).
- **ServiceNow SSRF guard not migrated to fail-closed pinning:** `connectors/jira/client.py:67-97` enforces fail-closed `app.ssrf.resolve_and_pin_url()`, whereas `connectors/servicenow/client.py:92-120` still retains `_fallback_validate_url` and `validate_webhook_url` only.
- **Vault `secret_ref` runtime gap:** `api/app/routers/topology.py:1066-1069` returns HTTP `503` when given a `vault://` pointer.
- **Line-range drift:** `remediation_router.router` and `finops_router.router` are registered at `api/app/main.py:120-121` (outside the cited `89-117` range).
- **Stale docstring:** `api/app/schema_compat.py:6` still reads `Repo baseline at HEAD (576ba11):` while updated to `CURRENT_PG_SCHEMA_HEAD = 30` (`api/app/schema_compat.py:27`).

## 20-VALIDATION.md

- **Unverified pre-existing schema-head assertions:** Two existing test files outside the Phase 20 verification command still assert `CURRENT_PG_SCHEMA_HEAD == 29` while `api/app/schema_compat.py:27` is now `30`:
  - `api/tests/test_schema_compat.py:25`
  - `api/tests/test_dashboards_migration_00029.py:28`

## 20-01-PLAN.md

- **Broken pre-existing test assertions from `CURRENT_PG_SCHEMA_HEAD = 30`:** `api/tests/test_schema_compat.py:25` and `api/tests/test_dashboards_migration_00029.py:28` still assert `CURRENT_PG_SCHEMA_HEAD == 29` and were not updated by `20-01`.
- **Missing `incident_tickets` alteration for `20-03`:** `storage/postgres/migrations/00030_phase20_remediation_finops.sql:1-206` creates the 4 new tables and `uq_change_events_servicenow_sys_id`, but does not alter `incident_tickets` (`00012_problems_u9.sql:61-76`) to allow `'dispatching'` or add `idempotency_key`.
- **Stale docstring:** `api/app/schema_compat.py:6` still cites `HEAD (576ba11)`.

## 20-02-PLAN.md

- **Pre-existing ServiceNow SSRF fallback retained:** `connectors/servicenow/client.py:92-120` still keeps `_fallback_validate_url` (while `connectors/jira/client.py:67-97` enforces fail-closed `resolve_and_pin_url()`).

## 20-03-PLAN.md

- **Live PostgreSQL incompatibility in `claim_ticket_for_dispatch`:** `api/app/routers/incidents.py:1118-1150` updates `status = 'dispatching'` and `idempotency_key`, neither of which exists in `storage/postgres/migrations/00012_problems_u9.sql:61-76`.
- **Vault `secret_ref` returns `503` at runtime:** `api/app/routers/topology.py:1066-1069` rejects live `vault://` resolution with HTTP `503` (`"Vault secret_ref resolution is not available in this runtime"`).

## 20-04-PLAN.md

No drift detected.

## 20-05-PLAN.md

No drift detected.

## 20-06-PLAN.md

- **Register `Updated:` metadata line stale:** `docs/validation/real-server-validation-register.md:4` still reads `Updated: 2026-12-31 (Phase 19c 19c-05 release-gate registration)` even though line `8` was updated to `30` PG migrations and rows `13a`/`13b` were appended.
- **Line-range citation drift:** `api/app/main.py:120-121` sits immediately past the cited `89-117` range (`remediation_router` import at `:42`, `finops_router` import at `:31` match `22-50`).

## Drift Closure (2027-01-01)

- **Closed:**
  - Added `ALTER TABLE incident_tickets` (`idempotency_key TEXT` and `'dispatching'` in `incident_tickets_status_check`) to uncommitted `storage/postgres/migrations/00030_phase20_remediation_finops.sql` (`-- +goose Up` / `-- +goose Down`) with assertions in `api/tests/test_phase20_schema_rbac.py`.
  - Updated `api/tests/test_schema_compat.py:25` (`== 30`) and `api/tests/test_dashboards_migration_00029.py:28` (`>= 29`).
  - Cleaned stale `HEAD (576ba11)` note in `api/app/schema_compat.py:6`.
  - Hardened `_fallback_validate_url` in `connectors/servicenow/client.py` to always reject embedded credentials and link-local/metadata/unspecified/multicast IPs even when `allow_private=True`.
  - Updated `docs/validation/real-server-validation-register.md:4` `Updated:` header, `docs/validation/phase-20-differentiators-gate.md`, and `20-VERIFICATION.md`.
- **Closed (follow-up):**
  - Promoted `resolve_secret_value()` (`env:ZENVORA_*` + Vault KV v1/v2 + `#field` + redacted `SecretResolutionError`) into `api/app/secrets.py`, re-exported from `api/app/routers/webhooks_alerts.py`, and wired into `api/app/routers/topology.py` (`sync-changes`) and `api/app/routers/incidents.py` (Jira dispatch) via `asyncio.to_thread`. Fails closed with HTTP `503` when `VAULT_ADDR`/`VAULT_TOKEN` are unset. Live Vault server integration remains deferred.

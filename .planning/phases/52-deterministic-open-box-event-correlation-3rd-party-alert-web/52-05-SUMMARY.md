---
phase: 52-deterministic-open-box-event-correlation-3rd-party-alert-web
plan: 05
subsystem: api
tags: [fastapi, webhooks, hmac, rbac, rls, correlation-policy, open-box]
requires:
  - phase: 52-03
    provides: "8-source deterministic webhook normalizers and CATALOG_TEMPLATES"
  - phase: 52-04
    provides: "6-stage process_webhook_batch and evaluate_policy_dry_run pipeline"
provides:
  - "Inbound 3rd-party alert webhook receiver, catalog, and endpoint CRUD (api/app/routers/webhooks_alerts.py)"
  - "Tenant-scoped open-box correlation policy & AlertEvent inspection endpoints (api/app/routers/correlation_policies.py)"
  - "FastAPI router registration in api/app/main.py"
affects: [phase-52-tests, ui-alert-webhooks, ui-correlation-policy]
tech-stack:
  added: []
  patterns:
    - "Streaming 1 MiB body size guard (MAX_WEBHOOK_BODY_BYTES = 1_048_576) before json.loads"
    - "Pre-RLS SECURITY DEFINER resolve_webhook_endpoint(UUID) + constant-time hmac.compare_digest"
    - "Strict SET LOCAL app.tenant_id transaction scoping and pointer-only validate_secret_ref"
key-files:
  created:
    - api/app/routers/webhooks_alerts.py
    - api/app/routers/correlation_policies.py
  modified:
    - api/app/main.py
key-decisions:
  - "Used Annotated[..., Depends(...)] / Annotated[..., Query(...)] in both new routers to satisfy ruff B008 without noqa suppressions."
  - "Verified registered paths via app.openapi()['paths'] in addition to router.routes because FastAPI 0.135+ wraps include_router entries as _IncludedRouter in app.routes."
  - "Left pre-existing E501 line in api/app/main.py:58 untouched per scope boundary."
patterns-established:
  - "Inbound webhook receiver derives tenant_id exclusively from resolve_webhook_endpoint(endpoint_id) and rejects payload tenant_id spoofing with HTTP 403."
requirements-completed:
  - P52-WEBHOOK-01
  - P52-POLICY-API-01
  - P52-SEC-WEBHOOK-01
status: complete
completed: 2026-12-17
---

# Phase 52 Plan 05: Webhook & Correlation Policy API Summary

**Implemented the inbound 3rd-party alert webhook receiver, catalog/endpoint CRUD (`api/app/routers/webhooks_alerts.py`), and tenant-scoped open-box correlation policy & AlertEvent inspection router (`api/app/routers/correlation_policies.py`), wired into `api/app/main.py`.**

## Accomplishments

1. **`api/app/routers/webhooks_alerts.py`** (`[HUMAN REVIEW]`):
   - Enforces `MAX_WEBHOOK_BODY_BYTES = 1_048_576` (1 MiB) via streaming body reader `_read_bounded_body` returning HTTP `413` before `json.loads`.
   - Implements `resolve_secret_value(secret_ref)` supporting `env:ZENVORA_*` and Vault KVv1/KVv2 (`vault://` / `<mount>/<key>[#field]`) without logging or returning plaintext secrets.
   - Implements `POST /api/v1/webhooks/alerts/{source_type}/{endpoint_id}`:
     - Validates `source_type` against `SUPPORTED_SOURCE_TYPES` and `endpoint_id` UUID.
     - Resolves endpoint via `resolve_webhook_endpoint(UUID)` (`404` if missing, `403` if disabled or client IP not in `allowed_ips`).
     - Verifies `hmac_sha256` (`X-Zenvora-Signature-256`, `X-PagerDuty-Signature`, `DD-WEBHOOK-SIGNATURE` with 300s timestamp replay guard), `bearer`, and `basic` auth using `hmac.compare_digest`.
     - Rejects payload `tenant_id` spoofing with HTTP `403`.
     - Sets `SET LOCAL app.tenant_id` (`SELECT set_config('app.tenant_id', ..., true)`) and executes `process_webhook_batch`.
   - Implements `GET /api/v1/webhooks/alerts/catalog` (`webhooks:read`) and `GET/POST/PATCH/DELETE /api/v1/webhooks/alerts/endpoints` (`webhooks:read` / `webhooks:write`) enforcing `validate_secret_ref()`.

2. **`api/app/routers/correlation_policies.py`** (`[HUMAN REVIEW]`):
   - `GET /api/v1/correlation/policy` (`alerts:read`): returns active `OpenBoxCorrelationPolicy` for `auth.tenant_id` (falling back to `default_open_box_policy`).
   - `PUT /api/v1/correlation/policy` (`alerts:write`): validates `OpenBoxCorrelationPolicy`, rejects `audit.llm_enabled != False` or `audit.require_explanation != True` with HTTP `422`, forces `tenant_id = auth.tenant_id` and `updated_by = auth.subject`, and upserts into `open_box_correlation_policies` under `SET LOCAL app.tenant_id`.
   - `POST /api/v1/correlation/policy/dry-run` (`alerts:read`): runs `evaluate_policy_dry_run` against recent tenant `alert_events` without mutating DB.
   - `GET /api/v1/correlation/events` & `GET /api/v1/correlation/events/{alert_event_id}` (`alerts:read`): returns paginated/single `AlertEvent` records with `suppression_state`, `enrichment`, and `correlation_explanation`.

3. **`api/app/main.py`**:
   - Registered `webhooks_alerts_router.router` and `correlation_policies_router.router` in `create_app()`.

## Verification Results

- `webhooks_alerts.py` import & route check + `ruff check api/app/routers/webhooks_alerts.py`: **PASSED** (`webhooks_alerts router verified`, `All checks passed!`).
- `create_app()` OpenAPI path verification (187 paths including all 7 Phase 52 endpoints) + `ruff check api/app/routers/correlation_policies.py`: **PASSED** (`All checks passed!`). Note: `ruff check api/app/main.py` reports 1 pre-existing `E501` on `api/app/main.py:58` (untouched by this plan).
- `TestClient` functional security verification (1 MiB `413` cap, `>300s` HMAC replay `401`, spoofed `tenant_id` `403`, valid signed webhook `200` with mocked DB resolution/ingest): **PASSED** (`Functional security checks passed`).

## `[HUMAN REVIEW]` Items for Phase Gate

1. `api/app/routers/webhooks_alerts.py`:
   - `resolve_webhook_endpoint(UUID)` pre-RLS lookup, `allowed_ips` CIDR/IP check, `MAX_WEBHOOK_BODY_BYTES = 1_048_576` streaming cap, `resolve_secret_value` (`env:ZENVORA_*` / Vault KV), constant-time `hmac.compare_digest` verification (HMAC-SHA256 + 300s replay guard, Bearer, Basic), payload `tenant_id` anti-spoofing (`403`), `SET LOCAL app.tenant_id`, and `validate_secret_ref()` on endpoint CRUD.
2. `api/app/routers/correlation_policies.py`:
   - RBAC (`alerts:read`, `alerts:write`), `SET LOCAL app.tenant_id` on every transaction, `llm_enabled == False` and `require_explanation == True` (`422` enforcement), and `auth.tenant_id` scoping.

## Deviations from Plan

- **Git commits:** Skipped per orchestrator instruction (`Do NOT run git commit or touch unrelated dirty files`).
- **Human-verify checkpoint:** Deferred to orchestrator phase-completion gate per instruction.

## Self-Check: PASSED
- `api/app/routers/webhooks_alerts.py`: FOUND
- `api/app/routers/correlation_policies.py`: FOUND
- `api/app/main.py`: FOUND
- `.planning/phases/52-deterministic-open-box-event-correlation-3rd-party-alert-web/52-05-SUMMARY.md`: FOUND

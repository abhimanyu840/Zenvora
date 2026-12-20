# Zenvora API E2E Findings

> Findings discovered during API discovery, E2E testing, tenant isolation, RBAC, security, and contract verification.
> Security fixes touching auth, RBAC, tenancy, SSRF, secrets, or signing are marked **[HUMAN REVIEW]**.

| ID | Severity | Area | Summary | Status | Fix / Commit |
|---|---|---|---|---|---|
| `FINDING-01` | **Critical** | Gateway SSE Auth (`gateway/internal/live/hub.go:155-195`) | Unauthenticated `GET /v1/live/stream?tenant_id=<uuid>` bypassed auth when `internalKey == ""`; hardened with mutually exclusive internal-key vs `DualAuthenticator` paths, constant-time compare, and tenant-mismatch rejection. **[HUMAN REVIEW]** | **Fixed (Pending Human Review)** | `gateway/internal/live/hub.go`, `gateway/cmd/gateway/main.go`, `hub_test.go`, `test_ssrf_api.py` |
| `FINDING-02` | **High** | Control-Plane RBAC (`api/app/routers/alerts.py`, `topology.py`, `hosts.py`, `logs.py`, `metrics.py`, `promql.py`) | Enforced `require_permission(...)` on all authenticated routes (`webhooks:write` admin-only) + `SYS-01` `__authz__` default-deny test. **[HUMAN REVIEW]** | **Fixed (Pending Human Review)** | `rbac.py`, `alerts.py`, `topology.py`, `test_rbac_matrix_api.py` |
| `FINDING-06` | **High** | Telemetry Profiles RBAC (`api/app/routers/telemetry_profiles.py`) | Migrated from exact-match `require_role` to `require_permission("telemetry:read" | "telemetry:test" | "telemetry:write")` (`operator`/`admin` for `/test` and writes). **[HUMAN REVIEW]** | **Fixed (Pending Human Review)** | `rbac.py`, `telemetry_profiles.py`, `test_rbac_matrix_api.py` |
| `FINDING-09` | **High** | Error Handling (`api/app/routers/rca.py`, `api/app/main.py`) | `POST /api/v1/incidents/{id}/rca` returns 404 on missing/cross-tenant incident; added global `Exception` handler with `X-Request-ID`. | **Fixed** | `rca.py`, `main.py` |
| `FINDING-07` | **Medium** | Secrets Hygiene (`api/app/routers/connections.py`, `alerts.py`, `telemetry_profiles.py`, `main.py`) | Enforced strict allowlist (`vault://<mount>/<path>`, `<mount>/<key>`, `env:ZENVORA_*`), rejected single-token/inline secrets, and scrubbed validation error `input` for secret fields. **[HUMAN REVIEW]** | **Fixed (Pending Human Review)** | `connections.py`, `alerts.py`, `telemetry_profiles.py`, `main.py`, `test_ssrf_api.py` |
| `FINDING-10` | **Medium** | ClickHouse Pooling & Backpressure (`api/app/storage.py`) | Shared pooled `clickhouse_connect` client (`autogenerate_session_id=False`), `asyncio.Semaphore(8)` concurrency cap, per-query memory/time limits, and 503 `Retry-After` mapping for codes 241/159/202. | **Fixed** | `api/app/storage.py` |
| `FINDING-03` | **Medium** | PromQL Route Mismatch (`scripts/verify-v2.2-universal-telemetry.ps1`/`.sh`) | Fixed `/api/v1/promql/query` -> `/api/v1/query` and added `SYS-04` OpenAPI route-reference CI check. | **Fixed** | `scripts/verify-v2.2-universal-telemetry.*`, `test_route_references.py` |
| `FINDING-05` | **Low** | Token Lifecycle (`api/app/routers/enterprise.py`, `00008_api_token_lifecycle.sql`) | Added `POST/GET/DELETE /api/v1/auth/tokens` with `hb_<prefix>_<secret>`, SHA-256 hash storage, `revoked_at` check in `resolve_api_token`, and audit logging. **[HUMAN REVIEW]** | **Fixed (Pending Human Review)** | `enterprise.py`, `00008_api_token_lifecycle.sql`, `test_ssrf_api.py` |
| `FINDING-04` | **Low** | Health / Readiness (`api/app/main.py`) | Added `GET /readyz` probing Postgres, ClickHouse, and Valkey in parallel (200 / 503). | **Fixed** | `api/app/main.py`, `test_ssrf_api.py` |
| `FINDING-08` | **Low** | Contract Consistency (`api/app/routers/telemetry_profiles.py`, `connections.py`) | Standardized `/telemetry/targets` SSRF rejection to `422` and `DELETE .../enrollment-tokens/{id}` to include `deleted: true`. | **Fixed** | `telemetry_profiles.py`, `connections.py`, `zenvora.postman_collection.json` |

---

## Detailed Reproductions

### FINDING-01: Unauthenticated Tenant-Arbitrary SSE Stream Bypass [Critical] **[HUMAN REVIEW]**
- **Location:** `gateway/internal/live/hub.go:180-194`, `gateway/cmd/gateway/main.go:105`
- **Root Cause:** `live.NewHub()` initializes `internalKey = ""`. In `RegisterHTTP`, when `h.internalKey == ""` and the caller omits the `Authorization` header while supplying `?tenant_id=<target-uuid>`, the `else if dualAuth != nil && tenantID == ""` branch is false, so execution falls through to `h.subscribe(tenantID, ...)` without authenticating.
- **Impact:** Any unauthenticated network client reaching `:4318` can subscribe to live metric events for any tenant UUID.
- **Recommended Fix:** Require `dualAuth.AuthenticateHTTP(r)` unconditionally whenever `X-Internal-Live-Key` is not configured or does not match; never trust `?tenant_id=` from an unauthenticated request.

### FINDING-02: Missing RBAC Enforcement on Alerts, Incidents, and Topology Endpoints [High] **[HUMAN REVIEW]**
- **Location:** `api/app/routers/alerts.py` (all 11 routes), `api/app/routers/topology.py` (all 4 routes)
- **Root Cause:** Routes depend only on `get_current_tenant` instead of `require_role(...)` / `require_permission(...)` (unlike `connections.py`, `enterprise.py`, `resolution.py`, `rca.py`, `telemetry_profiles.py`, `overview.py`).
- **Impact:** A `viewer` or `auditor` token can mutate alert rules, register/delete webhook targets, acknowledge/resolve incidents, and trigger ServiceNow sync/webhook ingestion.
- **Recommended Fix:** Enforce `require_permission("alerts:read")` / `require_permission("alerts:write")` / `require_permission("incidents:read")` / `require_permission("incidents:write")` on `alerts.py`, and `require_permission("topology:read")` / `require_permission("connectors:sync")` on `topology.py`.

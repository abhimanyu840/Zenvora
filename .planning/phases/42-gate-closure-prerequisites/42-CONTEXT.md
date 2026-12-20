# Phase 42 Context: Gate-Closure Prerequisites (`G0-1`–`G0-7`)

**Baseline commit:** `ad2a0f7 fix: update agent-core, connections router, and AddServerWizard`
**Goal:** Close the remaining technical gates and prepare the `VER-01` human security sign-off package required before starting **LDAP Login** (`LDAP-01..13`) or **InfluxDB Compatibility** (`INF-01..15`).

## Verified Starting State (from repo audit at `ad2a0f7`)
- **G0-1 (`FINDING-01`, `02`, `06`):** Code fixes present (`gateway/internal/live/hub.go:159-193`, `api/app/rbac.py:106-123`); marked `Fixed (Pending Human Review)` in `tests/api/FINDINGS.md:8-10`.
- **G0-2 (`FINDING-07`, `08`):** `validate_secret_ref` lives inside `api/app/routers/connections.py:59-100` (imported by `alerts.py` and `telemetry_profiles.py`); global error handler + secret input scrubbing live in `api/app/main.py:79-100`. Marked `Fixed (Pending Human Review)` in `tests/api/FINDINGS.md:12-17`.
- **G0-3 (Linux CI / `go test -race`):** Configured in `.github/workflows/ci.yml:43-96`; no green Linux CI run recorded in-repo yet.
- **G0-4 (SAML / `SEC-10`):** `saml_enabled: bool = False` (`api/app/config.py:32`), `503` gate in `api/app/routers/enterprise.py:677-681`, tested in `api/tests/test_saml_disabled.py`. Hand-rolled `verify_saml_assertion` (`api/app/auth.py:269`) remains in-tree behind the flag; ADR not yet committed.
- **G0-5 (Default-deny RBAC & cross-tenant tests):** `tests/api/pytest/test_rbac_matrix_api.py:29-60` and `test_tenant_isolation_api.py:1-80` exist and run via `.github/workflows/api-e2e.yml`, but `.github/workflows/ci.yml:199` does not run the DB-free static `__authz__` check.
- **G0-6 (`GW-01`, `GW-02`):** **Not implemented.** `gateway/cmd/gateway/main.go:142-148` mounts OTLP HTTP, Prometheus remote-write, JSON push, and Live SSE on one listener (`:4318`). Zero rate-limit / concurrency budget / `429` / `Retry-After` code exists in `gateway/*.go`.
- **G0-7 (Token lifecycle, `FINDING-05`):** Implemented in `api/app/routers/enterprise.py:801-972` and `storage/postgres/migrations/00008_api_token_lifecycle.sql:1-26`; `gateway/internal/auth/bearer.go:26,66` uses a `60s` TTL cache and does not yet read or enforce `scopes`.

## Scope Fences
- **In scope:** `GW-01`, `GW-02`, extracting `validate_secret_ref` to `api/app/secrets.py`, backwards-compatible `resolve_api_token_v2` with `scopes` + configurable cache TTL, static RBAC gate in `ci.yml`, `SEC-10` SAML ADR, local verification, and `VER-01` sign-off checklist.
- **Out of scope:** Do **not** implement LDAP bind/search, `ldap_directories` migrations, InfluxDB `:8086` routes, line protocol parsing, or UI changes for LDAP/Influx.
- **Hard constraints:** No new Go/Python dependencies; preserve backwards compatibility of default single-process `all` gateway mode; every security-sensitive change carries `[HUMAN REVIEW]`.

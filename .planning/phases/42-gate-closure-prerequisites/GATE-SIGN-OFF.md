# Phase 42 Gate Sign-Off Package (`VER-01`)

> **Purpose:** Consolidate `G0-1` through `G0-7` verification evidence and `[HUMAN REVIEW]` checkboxes required before starting **LDAP Login** (`LDAP-01..13`) or **InfluxDB Compatibility** (`INF-01..15`).
> **Baseline commit:** `ad2a0f7 fix: update agent-core, connections router, and AddServerWizard` (Phase 42 edits are currently **uncommitted** on disk).

---

## 1. Gate Matrix (`G0-1`–`G0-7`)

| Gate | Requirement | Status | Evidence (`path:line`) | Human Sign-Off |
|---|---|---|---|---|
| **G0-1** | `FINDING-01`, `02`, `06` fixed & reviewed | **Code fixed — pending review** | `gateway/internal/live/hub.go:159-193`, `api/app/rbac.py:106-123`, `tests/api/FINDINGS.md:8-10` | `[ ]` Approved |
| **G0-2** | `FINDING-07`, `08` fixed; shared `validate_secret_ref` | **Code fixed — pending review** | `api/app/secrets.py` (extracted in `42-03`), re-exported by `api/app/routers/connections.py`; `api/app/main.py:79-100`; `tests/api/FINDINGS.md:12-17` | `[ ]` Approved |
| **G0-3** | Green Linux CI (`go test -race`, `ruff check`) | **Blocked / Not green yet** | `.github/workflows/ci.yml:43-96,198`. Windows run has **39 pre-existing `ruff check api` errors** (see §3); Linux `go test -race` not executed on this Windows host. | `[ ]` Green Linux CI run URL attached |
| **G0-4** | SAML decision locked (`SEC-10`) | **ADR written — pending sign-off** | `docs/adr/ADR-001-saml-disposition.md`; `api/app/config.py:32` (`saml_enabled=False`); `api/app/routers/enterprise.py:677-681` (`503`); `api/tests/test_saml_disabled.py` (4/4 pass) | `[ ]` Approved |
| **G0-5** | Default-deny RBAC & cross-tenant tests in CI | **Wired (`SYS-01`) — pending CI run** | `.github/workflows/ci.yml:200` runs `test_no_endpoint_missing_auth_dependency` (`tests/api/pytest/test_rbac_matrix_api.py:29-30`); full matrix + `test_tenant_isolation_api.py` run in `.github/workflows/api-e2e.yml`. | `[ ]` Approved |
| **G0-6** | Gateway listener split (`GW-01`) & per-tenant budgets (`GW-02`) | **Implemented — pending review & Linux `-race`** | `gateway/cmd/gateway/listeners.go`, `gateway/cmd/gateway/main.go`, `gateway/cmd/gateway/listeners_test.go` (`42-01`); `gateway/internal/budget/limiter.go`, `limiter_test.go`, `promwrite/handler.go`, `jsoningest/handler.go`, `otlp/server.go` (`42-02`). | `[ ]` Approved |
| **G0-7** | Token lifecycle (`FINDING-05`) & scope-ready lookup | **Implemented — pending review** | `api/app/routers/enterprise.py:801-972`; `00008_api_token_lifecycle.sql`; additive `storage/postgres/migrations/00018_token_scopes_resolve.sql` (`resolve_api_token_v2`); `gateway/internal/auth/bearer.go` (`WithCacheTTLFromEnv`, wired in `main.go`). **Note:** `bearer.go` enforcement of `ingest:influx` scopes is deferred to the Influx phase (`INF-08`). | `[ ]` Approved |

---

## 2. Explicit `[HUMAN REVIEW]` Checklist

- [ ] `FINDING-01`: Gateway SSE auth (`gateway/internal/live/hub.go:159-193`)
- [ ] `FINDING-02`: Control-plane RBAC (`api/app/rbac.py`, `alerts.py`, `topology.py`)
- [ ] `FINDING-05`: Token lifecycle API & `resolve_api_token` (`enterprise.py:801-972`, `00008_api_token_lifecycle.sql`)
- [ ] `FINDING-06`: Telemetry profiles RBAC (`telemetry_profiles.py`)
- [ ] `FINDING-07`: Shared `validate_secret_ref` (`api/app/secrets.py` + `connections.py` re-export)
- [ ] `SEC-10`: SAML disposition (`docs/adr/ADR-001-saml-disposition.md`)
- [ ] `GW-01`: Gateway listener split & role profiles (`gateway/cmd/gateway/listeners.go`, `main.go`)
- [ ] `GW-02`: Post-auth tenant-keyed budget limiter (`gateway/internal/budget/limiter.go`, `promwrite`, `jsoningest`, `otlp`)
- [ ] Migration: `storage/postgres/migrations/00018_token_scopes_resolve.sql` (`SECURITY DEFINER`, `SET search_path = public`, `GRANT EXECUTE`)

---

## 3. Exact Local Verification Outputs (2026-12-13, Windows 11 / PowerShell 5.1)

### `go -C gateway vet ./...; go -C gateway test ./...` — **PASS (exit 0)**
```text
ok  	github.com/abhimanyu840/HummingBird/gateway/cmd/gateway	0.460s
?   	github.com/abhimanyu840/HummingBird/gateway/cmd/pki	[no test files]
ok  	github.com/abhimanyu840/HummingBird/gateway/internal/auth	0.596s
ok  	github.com/abhimanyu840/HummingBird/gateway/internal/budget	1.212s
ok  	github.com/abhimanyu840/HummingBird/gateway/internal/config	0.219s
ok  	github.com/abhimanyu840/HummingBird/gateway/internal/ingest	0.402s
ok  	github.com/abhimanyu840/HummingBird/gateway/internal/jsoningest	0.417s
ok  	github.com/abhimanyu840/HummingBird/gateway/internal/live	0.443s
ok  	github.com/abhimanyu840/HummingBird/gateway/internal/otlp	0.405s
ok  	github.com/abhimanyu840/HummingBird/gateway/internal/promwrite	0.401s
ok  	github.com/abhimanyu840/HummingBird/gateway/internal/sink	0.427s
```

### `$env:PYTHONPATH='.:api'; api\.venv\Scripts\python.exe -m pytest api/tests/test_saml_disabled.py tests/api/pytest/test_rbac_matrix_api.py -k "saml or test_no_endpoint_missing_auth_dependency"` — **PASS (exit 0)**
```text
api\tests\test_saml_disabled.py ....                                     [ 80%]
api .                                                                    [100%]
================ 5 passed, 48 deselected, 2 warnings in 1.15s =================
```

### `python -m ruff check api/app/secrets.py api/app/routers/connections.py` — **PASS (exit 0)**
```text
All checks passed!
```

### `python -m ruff check api` — **FAIL (exit 1, 39 pre-existing errors)**
- **Zero** errors in Phase 42 files (`api/app/secrets.py`, `api/app/routers/connections.py`).
- **39 pre-existing errors** in `api/app/main.py:50` (`E501`), `api/app/routers/saas_completeness.py` (`UP017`, `E501`, `B008`), and `api/tests/test_saas_completeness_u20.py` (`F401`, `E501`). Must be fixed before `G0-3` Linux CI (`ruff check api connectors ai`) turns green.

### Skipped / Not Verified Here
- **Linux `go test -race ./...` (`G0-3`)**: not run on Windows (no 64-bit MinGW gcc). Run via `.github/workflows/ci.yml` on Linux.
- **Live Postgres apply/rollback of `00018_token_scopes_resolve.sql`**: not run (no Compose DB running during this check).
- **Full Compose API E2E (`api-e2e.yml`)**: not run locally in this turn.

---

## 4. Next-Action Trigger
Once all checkboxes above are signed off and a green Linux CI run (`G0-3`) is recorded:
- **Reviewer:** `______________________` &nbsp; **Date:** `______________________`
- **Verdict:** `[ ] APPROVED — unlock LDAP-01 and INF-01 ADRs` &nbsp; `[ ] BLOCKED`

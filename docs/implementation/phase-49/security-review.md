# Phase 49–56 Security & Trust-Boundary Verification Report (`P56-04`)

**Date:** 2026-12-23  
**Phase / Plan:** Phase 56 — `56-03-PLAN.md` (Requirement `P56-04`, Decisions `D-56-03`, `D-56-04`)  
**Baseline Commit:** `576ba11` (`feat(phase-55): implement site collector, WAN edge buffer, and fenced HA [HUMAN REVIEW]`)  
**Closes / Tracks:** `docs/architecture/phase-48/threat-and-failure-review.md` (all 8 matrix items & 4 open risks)  
**Automated Verification Status:** `PASSED` (Python `pytest` 58/58, `ruff check` 0 errors, Go `mapper/` + `collectors/internal/restapi/` PASS)  
**Human Security Sign-Off Gate:** `[HUMAN REVIEW]` **`PENDING — DEFERRED TO REAL-SERVER VALIDATION`** (per `AGENTS.md` and `docs/validation/real-server-validation-register.md`; automated proof does NOT substitute for human security approval).

---

## 1. Closure Mapping: Phase 48 Security Trust-Boundary Matrix (Items 1–8)

| # | Threat Surface / Control (`threat-and-failure-review.md:10-22`) | Implemented Controls (`path:line`) | Automated Proof Executed | Human Review Gate |
|---|---|---|---|---|
| 1 | **Authenticated `tenant_id` derivation** | `api/app/auth.py:521-582` (`get_current_tenant` derives `AuthContext.tenant_id` strictly from verified Bearer SHA-256 token via `resolve_api_token()`, OIDC RS256/ES256 JWT, or SAML 2.0 assertion — never `X-Tenant-ID` or query params). Postgres migrations `storage/postgres/migrations/00001..00027` enforce `FORCE ROW LEVEL SECURITY` on all `88` created tables. | `api/tests/test_trust_boundaries.py`: `test_spoofed_tenant_header_and_query_param_cannot_leak_foreign_source_instance`, `test_cross_tenant_reconciliation_plan_and_resolution_split_denied`, `test_cross_tenant_correlation_event_read_denied`, `test_unauthenticated_request_rejected_even_with_spoofed_tenant_header`, `test_postgres_audit_logs_immutable_and_force_rls_across_all_migrations` (`PASSED`). | `[HUMAN REVIEW]` `PENDING — DEFERRED TO REAL-SERVER VALIDATION` |
| 2 | **Vault `secret_ref` hygiene & zero inline secrets** | `api/app/secrets.py:17-64` (`validate_secret_ref` allows only `vault://<path>`, `<mount>/<key>`, or `env:ZENVORA_[A-Z0-9_]+`; rejects inline passwords, JWTs, PEM blocks, `sk-`/`ghp_`/`AKIA`, traversal, `@`, backslashes). `api/app/routers/admin.py:288-307` (`_redact_value` masks `password`, `secret`, `token`, `dsn`, `api_key`, `private_key` + `ai/llm/pii.py:39-76` `mask_pii`). `api/app/ssrf.py:39-41` (`scrub_url_userinfo`). | `api/tests/test_trust_boundaries.py`: `test_validate_secret_ref_rejects_inline_secrets_and_invalid_pointers` (16 payloads), `test_validate_secret_ref_accepts_pointer_formats` (3 payloads), `test_redact_value_masks_secret_keys_and_pii_patterns`, `test_scrub_url_userinfo_redacts_embedded_credentials`; Go `TestAuthLifecycleSecretRedaction`, `TestSessionLoginCacheAndRedaction` (`PASSED`). | `[HUMAN REVIEW]` `PENDING — DEFERRED TO REAL-SERVER VALIDATION` |
| 3 | **Ed25519 signed Universal Profile Packs (`SEC-15`)** | `storage/postgres/migrations/00019_storage_module_s0.sql`, `storage/postgres/migrations/00022_phase50_profile_packs_autodiscovery.sql`, `api/app/routers/profile_packs.py`, `collectors/internal/storageprofile/` & `collectors/internal/universalpack/` (`crypto/ed25519` signature verification over canonical pack bytes before load/execution). | Contract & unit tests in `api/tests/test_phase50_control_plane.py` (`test_profile_pack_bounds_and_secret_ref_enforced`) and Go collector pack tests; offline key rotation/revocation remains tracked under Open Risk #3 (`PASSED` locally). | `[HUMAN REVIEW]` `PENDING — DEFERRED TO REAL-SERVER VALIDATION` |
| 4 | **Auto-Discovery CIDR SSRF allowlists & connect-time DNS pinning** | Python: `api/app/ssrf.py:16-193` (`_ALWAYS_BLOCKED_NETWORKS`, `resolve_and_pin_url`, `validate_webhook_url`, `ensure_no_url_userinfo`). Go: `collectors/internal/restapi/ssrf.go:57-192` (`ValidateAndResolveURL`, `checkIPAllowed`, `NewSSRFClient` connect-time IP dial pinning + redirect re-validation, `DefaultMaxRedirects = 5`, `DefaultMaxResponseBytes = 16 MiB`). | Python `api/tests/test_trust_boundaries.py`: `test_ssrf_resolve_and_pin_blocks_metadata_loopback_private_and_userinfo` (13 vectors), `test_ssrf_always_blocks_metadata_and_unspecified_even_when_allow_private_true` (5 vectors), `test_ensure_no_url_userinfo_rejects_empty_and_embedded_credentials` (4 vectors). Go: `collectors/internal/restapi` `TestConnectTimeSSRFDefense` (`PASSED`). | `[HUMAN REVIEW]` `PENDING — DEFERRED TO REAL-SERVER VALIDATION` |
| 5 | **`cel-go` sandbox & `10,000` cost cap + label budget** | `mapper/engine.go:24-75` (`defaultCELCostLimit = 10_000`, `cel.CostLimit(defaultCELCostLimit)`, `cel.ParserRecursionLimit(32)`), `mapper/profile.go:9-19,70-120` (`DefaultMaxLabels = 16`, `DefaultMaxValueBytes = 128`, `MaxRulesPerProfile = 128`, `MaxItemsPerPayload = 10_000`, `MaxRequestBodyBytes = 64 KiB`). | Go `mapper/`: `TestCompileAndEvaluateVendorPresets` (incl. `Hitachi_Ops_Center_host_id_override_&_label_budget` and `Redfish_CEL_ISO-8601_duration_conversion`), `TestFlattenGenericJSONVariants`, `TestProfileValidateRequestMethodAndBody`, `FuzzMapPayload` (`PASSED`). | `[HUMAN REVIEW]` `PENDING — DEFERRED TO REAL-SERVER VALIDATION` |
| 6 | **Read-only generic CMDB/inventory adapter guard & gated writeback** | `api/app/routers/reconciliation.py:555-630` gates `approve` and `apply` behind `require_permission("cmdb:writeback")` (admin-only in `api/app/rbac.py:72-86`), requires explicit `confirm_writeback=true`, enforces `blocked_mass_delete` circuit breaker, and writes immutable `audit_logs`. `storage/postgres/migrations/00005_rca_resolution_enterprise.sql:88-102` revokes `UPDATE, DELETE` from `zenvora_app` and installs `trg_audit_logs_immutable`. | `api/tests/test_trust_boundaries.py`: `test_non_admin_roles_denied_cmdb_writeback_and_diagnostics_bundle` (`viewer`/`operator`/`auditor` -> `403`), `test_postgres_audit_logs_immutable_and_force_rls_across_all_migrations` (`PASSED`). | `[HUMAN REVIEW]` `PENDING — DEFERRED TO REAL-SERVER VALIDATION` |
| 7 | **Deterministic-first correlation (no opaque LLM gating)** | `api/app/routers/correlation_policies.py:39-84` (`_enforce_open_box_guardrails` & `_validate_policy_payload` reject `audit.llm_enabled != False` or `audit.require_explanation != True` with HTTP `422`). Webhook HMAC replay window `WEBHOOK_REPLAY_WINDOW_SECONDS = 300` enforced in `api/app/routers/webhooks_alerts.py:35,206-258`. | `api/tests/test_trust_boundaries.py`: `test_open_box_correlation_rejects_llm_enabled_true`, `test_webhook_hmac_replay_window_rejects_stale_and_forged_signatures` (`PASSED`). | `[HUMAN REVIEW]` `PENDING — DEFERRED TO REAL-SERVER VALIDATION` |
| 8 | **Auth / SAML 2.0 / RBAC / JIT surface** | `api/app/auth.py:557-575` keeps SAML 2.0 disabled (`503 SAML SSO is disabled (SEC-10a)`) by default per `ADR-001`. `api/app/rbac.py:13-146` enforces role/permission matrices (`viewer`, `operator`, `auditor`, `admin`). `api/app/routers/admin.py:1683-1689` requires `admin` for `/diagnostics/bundle`; `api/app/routers/resolution.py:390-450` requires `operator`/`admin` for merge/split. | `api/tests/test_enterprise_security.py` + `api/tests/test_trust_boundaries.py`: `58 passed, 0 failed` (`PASSED` locally; SAML stays disabled until vetted XML-DSig library replaces hand-rolled verifier). | `[HUMAN REVIEW]` `PENDING — DEFERRED TO REAL-SERVER VALIDATION` |

---

## 2. Closure Tracking: Phase 48 Open Security Risks (`threat-and-failure-review.md:39-44`)

| # | Phase 48 Open Risk | Current Status | Evidence & Disposition |
|---|---|---|---|
| 1 | **Uncommitted Phase 42–47 security surface (`00018..00020`, `jit.py`, `rbac.py`, `storage_sources.py`, `restapi/auth_lifecycle_test.go`, `storageprofile/`)** | Committed to git history (`00001..00027` on disk); automated negative tests passing; human review **deferred** | Covered by `test_trust_boundaries.py`, `test_enterprise_security.py`, `test_storage_sources_rbac.py`, and `go test ./internal/restapi/...`. Human sign-off explicitly tracked in `docs/validation/real-server-validation-register.md` items `#1`, `#4`, `#5` (`DEFERRED_TO_REAL_SERVER_VALIDATION`). |
| 2 | **Linux `go test -race ./...` gap on Windows host** | **Open — CI / Linux required** | Windows workstation runs `go test -count=1 ./...` without CGO race detector. Tracked in `docs/validation/real-server-validation-register.md` item `#7` (`HARDWARE_OR_CLUSTER_REQUIRED`, `DEFERRED_TO_REAL_SERVER_VALIDATION`); must pass in Linux 64-bit CI before release. |
| 3 | **Ed25519 key rotation & offline revocation procedure** | **Tracked for air-gap operations** | Signed pack verification (`SEC-15`) is enforced at load/execute time; offline key-ring rotation and air-gapped revocation drill must be validated on real server hosts (`docs/validation/real-server-validation-register.md` item `#3b`, `DEFERRED_TO_REAL_SERVER_VALIDATION`). |
| 4 | **SAML 2.0 enterprise timeline (`ADR-001`)** | **Fail-closed (`503` disabled by default)** | `api/app/auth.py:558-563` returns `503 Service Unavailable` when `saml_enabled=False` (default). Remains disabled until a vetted XML-DSig library replaces the hand-rolled verifier and passes human security review. |

---

## 3. Exact Verification Commands & Outputs (Executed 2026-12-23)

### 3.1 Python Trust-Boundary & Enterprise Security Suite + Ruff Lint

```powershell
$env:PYTHONPATH = ".;api"
api\.venv\Scripts\python.exe -m pytest api/tests/test_trust_boundaries.py api/tests/test_enterprise_security.py -q
api\.venv\Scripts\ruff.exe check api/tests/test_trust_boundaries.py
```

Observed output (`exit 0`):

```text
..........................................................               [100%]
58 passed, 3 warnings in 6.52s
All checks passed!
```

### 3.2 Go `mapper/` (`cel-go` `10,000` cost cap & label budget) and `collectors/internal/restapi/` (connect-time SSRF pinning)

```powershell
Push-Location mapper; go test -count=1 ./... -v; Pop-Location
Push-Location collectors; go test -count=1 ./internal/restapi/... -v; Pop-Location
```

Observed output (`exit 0`):

```text
PASS
ok  	github.com/abhimanyu840/Zenvora/mapper	0.217s
...
=== RUN   TestAuthLifecycleSecretRedaction
--- PASS: TestAuthLifecycleSecretRedaction (0.00s)
...
=== RUN   TestConnectTimeSSRFDefense
--- PASS: TestConnectTimeSSRFDefense (0.01s)
=== RUN   TestSessionLoginCacheAndRedaction
--- PASS: TestSessionLoginCacheAndRedaction (0.00s)
PASS
ok  	github.com/abhimanyu840/Zenvora/collectors/internal/restapi	0.323s
```

### 3.3 Postgres Migrations `FORCE ROW LEVEL SECURITY` Inventory (`00001..00027`)

Static audit across `storage/postgres/migrations/00001..00027` (`27` migration files, `88` `CREATE TABLE` statements, `>= 88` `FORCE ROW LEVEL SECURITY` statements) verified by `test_postgres_audit_logs_immutable_and_force_rls_across_all_migrations` (`PASSED`).

---

## 4. `[HUMAN REVIEW]` Sign-Off Checklist

> **POLICY (`AGENTS.md` & `docs/validation/real-server-validation-register.md`):**
> All human security reviews below are **`PENDING — DEFERRED TO REAL-SERVER VALIDATION`**. No item is approved or signed off by automated tests alone.

- [ ] **Auth / OIDC / SAML 2.0 (`ADR-001`, `api/app/auth.py`)** — `PENDING — DEFERRED TO REAL-SERVER VALIDATION`
- [ ] **RBAC / Team Scoping / Postgres `FORCE ROW LEVEL SECURITY` (`00001..00027`, `api/app/rbac.py`)** — `PENDING — DEFERRED TO REAL-SERVER VALIDATION`
- [ ] **Immutable `audit_logs` (`trg_audit_logs_immutable`, `api/app/audit.py`)** — `PENDING — DEFERRED TO REAL-SERVER VALIDATION`
- [ ] **Vault `secret_ref` & Diagnostics/Error Redaction (`api/app/secrets.py`, `api/app/routers/admin.py`, `collectors/internal/vault/`)** — `PENDING — DEFERRED TO REAL-SERVER VALIDATION`
- [ ] **Python & Go Connect-Time SSRF DNS Pinning (`api/app/ssrf.py`, `collectors/internal/restapi/ssrf.go`)** — `PENDING — DEFERRED TO REAL-SERVER VALIDATION`
- [ ] **`cel-go` `10,000` Cost Cap & Label Budgets (`mapper/engine.go`, `mapper/profile.go`)** — `PENDING — DEFERRED TO REAL-SERVER VALIDATION`
- [ ] **Ed25519 Signed Packs & Offline Key Rotation (`SEC-15`)** — `PENDING — DEFERRED TO REAL-SERVER VALIDATION`
- [ ] **Linux CI `go test -race -count=1 ./...` Gate** — `PENDING — DEFERRED TO REAL-SERVER VALIDATION`

---
phase: 56-storage-retention-query-security-ops
plan: 03
subsystem: security-trust-boundaries
tags: [security, rbac, rls, ssrf, secret-ref, cel-go, audit-logs, human-review]
dependency_graph:
  requires: [56-02]
  provides: [P56-04, trust-boundary-negative-tests, phase-48-security-review-closure]
  affects: [api/tests, docs/implementation/phase-49]
tech-stack:
  added: []
  patterns: [fail-closed-negative-security-tests, static-rls-migration-audit, connect-time-dns-pinning]
key-files:
  created:
    - api/tests/test_trust_boundaries.py
    - docs/implementation/phase-49/security-review.md
  modified: []
decisions:
  - "D-56-03: Consolidated Python trust-boundary negative test suite covers cross-tenant/forged source_instance_id, RBAC denials, webhook replay window, deterministic open-box correlation guardrail, trg_audit_logs_immutable + FORCE RLS across 00001..00027, secret_ref hygiene + _redact_value, and Python SSRF guards."
  - "D-56-04: No git commit performed; [HUMAN REVIEW] security sign-off remains explicitly PENDING — DEFERRED TO REAL-SERVER VALIDATION per AGENTS.md and docs/validation/real-server-validation-register.md."
metrics:
  completed_date: "2026-12-23"
  tasks_completed: 2
  tasks_total: 2
status: complete
---

# Phase 56 Plan 03: Trust-Boundary Security Suite & Phase 48 Security Review Summary

`[HUMAN REVIEW]` Consolidated Python trust-boundary negative test suite (`api/tests/test_trust_boundaries.py`), verified Go `mapper/` (`cel-go` `10,000` cost cap + `16`-label / `128`-byte budgets) and `collectors/internal/restapi/` (connect-time DNS-pinning SSRF defense), and authored `docs/implementation/phase-49/security-review.md` mapping all 8 matrix items and 4 open risks from `docs/architecture/phase-48/threat-and-failure-review.md`.

## Tasks Executed

1. **Task 1 (`[HUMAN REVIEW]`): Consolidated trust-boundary negative test suite**
   - Created `api/tests/test_trust_boundaries.py` covering:
     - Cross-tenant isolation & forged `source_instance_id` / spoofed `X-Tenant-ID` / `tenant_id` query rejection across `/api/v1/sources/freshness`, `/api/v1/reconciliation/plans/{plan_id}` (`GET`/`approve`/`apply`), `/api/v1/resolution/{link_id}/split`, and `/api/v1/correlation/events/{alert_event_id}`.
     - RBAC negative checks: `viewer`, `operator`, and `auditor` denied (`403`) on `cmdb:writeback` (`approve`/`apply`), `/api/v1/admin/diagnostics/bundle`, and `/api/v1/webhooks/alerts/endpoints`; `viewer` and `auditor` denied (`403`) on `/api/v1/resolution/merge`, `/api/v1/resolution/{link_id}/split`, and `PUT /api/v1/correlation/policy`.
     - Deterministic open-box correlation guardrail rejecting `audit.llm_enabled: True` (`422`) and webhook HMAC replay window (`WEBHOOK_REPLAY_WINDOW_SECONDS = 300`) rejecting stale timestamps and forged signatures.
     - Static SQL audit verifying `REVOKE UPDATE, DELETE ON audit_logs FROM zenvora_app` + `CREATE TRIGGER trg_audit_logs_immutable` in `00005_rca_resolution_enterprise.sql` and `FORCE ROW LEVEL SECURITY` coverage for all `88` `CREATE TABLE` statements across Postgres migrations `00001..00027` (`27` files).
     - `validate_secret_ref` (`api/app/secrets.py:17`) rejecting 16 inline secret/traversal/bad-scheme payloads and accepting valid `vault://`, `<mount>/<key>`, and `env:ZENVORA_*` pointers; `_redact_value` (`api/app/routers/admin.py:288`) masking secret keys and PII (emails, IPs, Bearer tokens); `scrub_url_userinfo` stripping embedded credentials.
     - Python SSRF guards (`resolve_and_pin_url`, `validate_webhook_url`, `ensure_no_url_userinfo`) blocking cloud metadata (`169.254.169.254`, `fd00:ec2::254`, `fe80::1`), loopback (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`), unspecified (`0.0.0.0`, `::`), private RFC1918 by default, non-http(s) schemes, and URL userinfo — with metadata/unspecified always blocked even when `allow_private=True`.
   - Zero production Python files modified (`admin.py`, `auth.py`, `rbac.py`, `audit.py`, `secrets.py`, `ssrf.py` untouched).

2. **Task 2 (`[HUMAN REVIEW]`): Go SSRF & `cel-go` verification + Phase 48 Security Review Closure**
   - Executed `go test -count=1 ./... -v` in `mapper/` and `go test -count=1 ./internal/restapi/... -v` in `collectors/`.
   - Authored `docs/implementation/phase-49/security-review.md` mapping all 8 matrix items (`threat-and-failure-review.md:10-22`) and all 4 open risks (`:39-44`) with exact `path:line` citations, command outputs, and `[HUMAN REVIEW]` sign-off checklist marked `PENDING — DEFERRED TO REAL-SERVER VALIDATION`.

## Verification Results

### Python Trust-Boundary & Enterprise Security Suite + Ruff
Command:
```powershell
$env:PYTHONPATH = ".;api"; api\.venv\Scripts\python.exe -m pytest api/tests/test_trust_boundaries.py api/tests/test_enterprise_security.py -q; api\.venv\Scripts\ruff.exe check api/tests/test_trust_boundaries.py
```
Output (`exit 0`):
```text
..........................................................               [100%]
58 passed, 3 warnings in 6.52s
All checks passed!
```

### Go `mapper/` & `collectors/internal/restapi/`
Command:
```powershell
Push-Location mapper; go test -count=1 ./... -v; Pop-Location; Push-Location collectors; go test -count=1 ./internal/restapi/... -v; Pop-Location
```
Output (`exit 0`):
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

## Deviations from Plan

- **Postgres migration count updated accurately (`00001..00027`):** Plan text mentioned `00001..00025`, while the repository on disk has `27` migrations (`00001..00027`, `88` `CREATE TABLE` statements). `test_postgres_audit_logs_immutable_and_force_rls_across_all_migrations` verifies all `27` migration files (`00001..00027`).
- **No `git commit` run (per D-56-04 / orchestrator instruction):** All created files remain uncommitted in the working tree for orchestrator review/commit.
- **`[HUMAN REVIEW]` gate preserved:** Automated checks are marked `PASSED`; human security sign-off is explicitly marked `PENDING — DEFERRED TO REAL-SERVER VALIDATION` per `AGENTS.md` and `docs/validation/real-server-validation-register.md`.

## Self-Check: PASSED

- `api/tests/test_trust_boundaries.py`: FOUND (`Test-Path` = `True`)
- `docs/implementation/phase-49/security-review.md`: FOUND (`Test-Path` = `True`)
- Protected files (`admin.py`, `auth.py`, `rbac.py`, `audit.py`, `secrets.py`, `ssrf.py`): UNMODIFIED by this plan
- All automated verification commands executed and passed (`58 passed`, `ruff` 0 errors, Go `mapper` PASS, Go `collectors/internal/restapi` PASS)

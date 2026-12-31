---
phase: 61
plan: 01
status: complete
requirements: [DB1-01, DB1-05, DB4-01, DB4-04, DB4-06]
security_review: "[HUMAN REVIEW] HR-D1, HR-D2, HR-D3 — NOT REVIEWED"
baseline_commit: de4e111
completed: 2026-12-29
commits: 0
---

# Phase 61 Plan 01: Migration `00029`, `.znv` v1 Contract, Strict Validator & `scripts/znv` CLI Summary

Implemented the reversible PostgreSQL migration `00029`, Draft 2020-12 `.znv` v1 JSON Schema, strict Pydantic v2 runtime validator (no runtime `jsonschema` dependency) with canonical UTF-8 JSON hashing and optional Ed25519 signature verification, 13 conformance/hostile fixtures, `scripts/znv` CLI, and unit/contract tests. No `git commit` was run (per orchestrator instructions).

## Files Created / Modified

**Created:**
- `storage/postgres/migrations/00029_dashboards_v2_schema.sql` — reversible Goose migration adding `schema_version` (`DEFAULT 1 CHECK IN (1, 2)`), `template_version`, and `znv_id` (plus partial index `idx_dashboards_tenant_znv_id` on `(tenant_id, znv_id) WHERE znv_id IS NOT NULL`) to `dashboards`, reusing existing `template_key` (`00015_u13_dashboards_reports.sql:12`), and adding `schema_version` to `dashboard_versions`. Existing `FORCE ROW LEVEL SECURITY` policies, `zenvora_app` grants, and `dashboard_kiosk_tokens` are preserved untouched.
- `contracts/v1/znv-dashboard.v1.schema.json` — Draft 2020-12 schema for `.znv` v1 envelope, canonical 13 widget types (`chart`, `table`, `number`, `health_list`, `problem_list`, `text`, `gauge`, `bar_gauge`, `alerts_list`, `logs_panel`, `slo_panel`, `heatmap`, `status_grid`), `additionalProperties: false`, `x-*` extensions via `patternProperties: { "^x-": {} }`, and limits `24 / 4 / 20`.
- `api/app/services/znv_format.py` — Pydantic v2 runtime validator (zero runtime `jsonschema` import), `object_pairs_hook` duplicate-key rejection, `1 MiB` pre-parse byte cap, JSON depth `12` guard, imports `MAX_WIDGETS_PER_DASHBOARD` (24) / `MAX_QUERIES_PER_WIDGET` (4) / `MAX_SERIES_PER_CHART` (20) from `api/app/dashboard_query.py`, reuses `validate_regex` from `api/app/promql/parser.py`, enforces Unicode `NFC` normalization and control-character rejection, secret scanner, XSS/HTML rejection, canonical JSON (`sort_keys=True, separators=(",", ":"), ensure_ascii=False`), SHA-256 integrity verification, optional Ed25519 verification via `cryptography` with empty `PINNED_PUBLIC_KEYS` returning `signature_status="unsigned"`, separate `origin` and `signature_status`, and rejection of untrusted `zenvora.builtin.*` imports.
- `scripts/znv` (`chmod +x`) — Python CLI supporting `validate <files...>`, `fmt --update-hash <files...>`, and `sign --key <priv.pem> --key-id <id> <file>`.
- `tests/contracts/fixtures/v1/znv/` (13 fixtures):
  - `valid_minimal.znv`, `valid_with_x_meta.znv`
  - `invalid_oversized.znv`, `invalid_deep_nesting.znv`, `invalid_duplicate_keys.znv`, `invalid_unknown_field.znv`, `invalid_version.znv`, `invalid_tampered_hash.znv`, `invalid_bad_signature.znv`, `invalid_xss_text.znv`, `invalid_catastrophic_regex.znv`, `invalid_secret_leak.znv`, `invalid_25_widgets.znv`
- `api/tests/test_dashboards_migration_00029.py` — SQL structure tests for `00029` Up/Down, `template_key` reuse, RLS/grant/kiosk-token preservation, and `CURRENT_PG_SCHEMA_HEAD == 29`.
- `api/tests/test_znv_format.py` — conformance and security tests across all 13 fixtures against both Pydantic v2 runtime validator and Draft 2020-12 `jsonschema` (test-only), Ed25519 sign/verify/tamper roundtrip, reserved `zenvora.builtin.*` guard, NFC/control-char guards, and `scripts/znv` CLI tests.

**Modified:**
- `api/app/schema_compat.py` — updated `CURRENT_PG_SCHEMA_HEAD = 29` (was `27`).

**Not modified (explicitly out of scope):**
- `api/app/dashboard_query.py` (owned by Plan 61-02).
- `api/tests/test_schema_compat.py:25` still asserts `CURRENT_PG_SCHEMA_HEAD == 27` (not modified because it is outside Plan 61-01's file scope — should be updated to `29` in a follow-up or during verification).

## Verification Results

1. `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_znv_format.py api/tests/test_dashboards_migration_00029.py -q`
   ```
   .........................                                                [100%]
   25 passed in 1.08s
   ```
2. `PYTHONPATH=.:api api/.venv/bin/python scripts/znv validate tests/contracts/fixtures/v1/znv/valid_minimal.znv`
   ```
   OK tests/contracts/fixtures/v1/znv/valid_minimal.znv (id=minimal-host-overview, widgets=1, signature=unsigned)
   ```

## Deviations from Plan

- `api/tests/test_dashboards_migration_00029.py` initially checked raw SQL text including `--` comment lines (`dashboard_kiosk_tokens` appeared in a preservation comment); added `_strip_comments()` to assert against actual SQL statements.

## `[HUMAN REVIEW]` Gates (All Remain NOT REVIEWED)

- `HR-D1` (Migration `00029` v1 → v2, RLS, reversibility, data preservation): **NOT REVIEWED**
- `HR-D2` (`.znv` validator and import path, limits, hostile fixtures, no code/HTML/SQL): **NOT REVIEWED**
- `HR-D3` (Ed25519 signing/verification, empty `PINNED_PUBLIC_KEYS`, unsigned labeling, no private key in repo): **NOT REVIEWED**

## Self-Check: PASSED

- All 7 created artifacts and 1 modified file exist on disk.
- Both verification commands exited 0 with output captured above.
- No packages installed; no `git commit` run; no `[HUMAN REVIEW]` gate marked approved.

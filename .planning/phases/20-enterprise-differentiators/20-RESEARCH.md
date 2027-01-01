# Phase 20: Enterprise Differentiators — Research

**Researched:** 2027-01-01
**Phase:** `20-enterprise-differentiators`
**Milestone:** `v2.4 Enterprise Differentiators` (`DIFF-01..07`, `CONN-18`)
**Status:** Ready for execution (EGM-reviewed & resolved)
**Companion docs:** [20-CONTEXT.md](20-CONTEXT.md) · [20-VALIDATION.md](20-VALIDATION.md)

## 1. Locked Decisions (`20-CONTEXT.md`)

- **D-01 (Gap Closure + Unimplemented Requirements):** Preserve existing `DIFF-01..04` and `DIFF-06` core implementations; focus Phase 20 on wiring `DIFF-01`/`DIFF-02`/`DIFF-06` gaps, adding `CONN-18`, and building `DIFF-05` (`dry_run_only` approval workflow) and `DIFF-07` (hybrid FinOps).
- **D-02 (`CONN-18` — ServiceNow Change + Jira Outbound Write-Back):** Extend `connectors/servicenow/client.py` with `fetch_changes()` (`change_request` table) feeding `change_events` (`DIFF-01`), and add `connectors/jira/` (`create_issue` + `get_issue_status`) for pinned-SSRF, approval-gated Jira Cloud/Data Center outbound ticket creation (`DIFF-02`, `[HUMAN REVIEW]`). Automated inbound status sync/transitions are deferred.
- **D-03 (`DIFF-05` — Dry-Run Approval Workflow & Runbook Catalog Only):** Implement tenant-scoped runbook catalog (`remediation_runbooks`) and approval queue (`remediation_requests`) with `remediation:approve` admin-only RBAC, per-runbook `requires_two_person` (default `true`; admin-only change, immutable once submitted), DB `BEFORE UPDATE/DELETE` immutability trigger on decided requests, `ON DELETE RESTRICT`, deterministic dry-run preview, and unconditional `AuditLogger` logging (`[HUMAN REVIEW]`). No live shell/agent/webhook execution in Phase 20.
- **D-04 (`DIFF-07` — Hybrid FinOps):** Tenant-scoped versioned on-prem unit rate cards (`currency`, `effective_from`), streaming `text/csv` FOCUS 1.0 import (`row_sha256` dedup, `<= 2 MiB` / `<= 10,000` rows), per-currency summaries (`totals_by_currency`), and ClickHouse `metrics_1h` utilization-based rightsizing (`insufficient_data` when `< 24` hourly samples or `< 24h` window).
- **D-05 (`DIFF-06` — CMDB Accuracy Reports):** Accuracy scoring (matched vs. stale vs. `missing_from_cmdb` vs. `unmonitored_in_cmdb`, nullable `attribute_mismatch_count`, `accuracy_pct`) and CSV/PDF/JSON export reusing `api/app/pdf_writer.py`.
- **D-06 (Migrations & Multi-Tenancy):** New PostgreSQL migration `00030_phase20_remediation_finops.sql` (never edit `00001..00029`), enforcing `tenant_id`, `FORCE ROW LEVEL SECURITY`, composite tenant-scoped FKs, pinned SSRF, `secret_ref`, and bounded-resource rules.

## 2. Verified Codebase Baseline

| Req | Existing Asset (Verified `path:line`) | Status | Phase 20 Delta |
|---|---|---|---|
| `DIFF-01` | `storage/postgres/migrations/00016_u14_service_health_slos.sql:51-71` (`change_events`); `api/app/service_health_math.py:570-662` (`correlate_incidents_with_changes`); `api/app/routers/service_health.py:424-431,2059-2162` | Core built | ServiceNow `change_request` ingest (`CONN-18`) + partial unique index in `00030` + surface `correlated_changes` on `GET /incidents/{incident_id}` (`get_problem_detail` at `incidents.py:1244`) |
| `DIFF-02` | `api/app/routers/incidents.py:52-56,903-931,1022-1065,1159-1192,1403-1512`; `api/app/routers/topology.py:953-957` | Core built (bugs noted) | Add `connectors/jira/client.py` (`create_issue` + `get_issue_status`, `[HUMAN REVIEW]`), wire `connector_configs` lookup, harden `incidents.py` approval (`requires_approval=True` default, atomic transition, `422` when unconfigured) |
| `DIFF-03` | `00016_u14_service_health_slos.sql:5-50`; `service_health.py:1681-2003`; `dashboards.py:1215`; `AppShell.tsx:197` | Built | Preserve as-is (out of scope to rebuild) |
| `DIFF-04` | `service_health_math.py` (`compute_capacity_forecast`); `service_health.py:2022`; `dashboards.py:1376` | Built | Preserve as-is (out of scope to rebuild) |
| `DIFF-05` | None | Missing | `remediation_runbooks` + `remediation_requests` (`00030`), RBAC (`remediation:*`), `api/app/routers/remediation.py` (`dry_run_only`, `[HUMAN REVIEW]`) |
| `DIFF-06` | `api/app/routers/topology.py:136-157,869`; `api/app/pdf_writer.py:21-22,45-96` | Core built | `api/app/cmdb_accuracy.py` + `GET /topology/cmdb-accuracy` & `/export` (`csv`, `pdf`, `json`) reusing `pdf_writer.py` |
| `DIFF-07` | None | Missing | `finops_rate_cards` + `finops_cost_records` (`00030`), RBAC (`finops:*`), `api/app/finops_math.py`, `api/app/routers/finops.py` |
| `CONN-18` | `connectors/servicenow/client.py:374-462`; `connectors/servicenow/sync.py:29-37,211-274`; `api/app/secrets.py:17-64`; `api/app/ssrf.py:143-193` | Partial | `fetch_changes()` + `sync_servicenow_changes()` (`ServiceNowChangeSyncResult`) + `connectors/jira/` |

## 3. RBAC 4-Role Permission Matrix (`api/app/rbac.py`)

| Permission | `viewer` | `operator` | `auditor` | `admin` |
|---|---|---|---|---|
| `remediation:read` | ✅ | ✅ (inherited) | ✅ (inherited) | ✅ (inherited) |
| `remediation:write` | — | ✅ | — | ✅ (inherited) |
| `remediation:approve` | — | — | — | ✅ **only** |
| `finops:read` | ✅ | ✅ (inherited) | ✅ (inherited) | ✅ (inherited) |
| `finops:write` | — | ✅ | — | ✅ (inherited) |

*Note:* `_AUDITOR_PERMISSIONS` (`api/app/rbac.py:58`) inherits `_VIEWER_PERMISSIONS` (which pre-existing includes `saved_views:write` at line `29`). Phase 20 tests scope assertions strictly to `remediation:*` and `finops:*`. `POST /topology/cmdb-diff/create-record` (`topology.py:957`) currently checks `connectors:sync` rather than admin-only `cmdb:writeback` (`rbac.py:85`); changing it is tracked separately so existing `test_topology.py` operator tests do not silently regress.

## 4. Technical Design Decisions & Contracts

1. **Migration `00030_phase20_remediation_finops.sql` (`[HUMAN REVIEW]`):**
   - Adds partial unique index `uq_change_events_servicenow_sys_id` on `change_events (tenant_id, source, (metadata->>'sys_id')) WHERE source = 'servicenow' AND metadata ? 'sys_id'`.
   - Creates `remediation_runbooks`, `remediation_requests` (with composite FK `(tenant_id, runbook_id)`, `ON DELETE RESTRICT`, `BEFORE UPDATE/DELETE` immutability trigger on decided requests, `CHECK (action_type IN ('dry_run_only'))`, `CHECK (status IN ('pending_approval', 'approved_dry_run', 'rejected'))`), `finops_rate_cards` (`currency CHAR(3)`, `effective_from`), and `finops_cost_records` (`row_sha256` + `UNIQUE (tenant_id, row_sha256)`).
   - Every table enforces `FORCE ROW LEVEL SECURITY` + `tenant_isolation` policy + `GRANT SELECT, INSERT, UPDATE, DELETE ... TO zenvora_app` + `-- +goose Down`.
   - Bump `CURRENT_PG_SCHEMA_HEAD = 30` in `api/app/schema_compat.py:27`.
2. **ServiceNow `change_request` Ingestion (`CONN-18` / `DIFF-01`):**
   - Reuses `fetch_table_incremental("change_request", watermark=..., fields=DEFAULT_CHANGE_FIELDS, ...)`.
   - Strict timestamp helper (never calls `parse_servicenow_timestamp()` at `mapper.py:77-94`, which silently returns `datetime.now(UTC)`). Returns `None` when no parseable timestamp exists so `sync_servicenow_changes` skips the row and increments `skipped`.
   - Uses distinct `connector_kind = 'servicenow_changes'` in `connector_watermarks` and does **not** advance watermark when fetch hits `max_pages`.
   - Uses `cur.execute("SELECT set_config('app.tenant_id', %s, true)", (str(tenant_id),))` and atomic `INSERT ... ON CONFLICT`.
3. **Jira Cloud/Data Center Connector (`CONN-18` / `DIFF-02`, `[HUMAN REVIEW]`):**
   - Enforces `app.ssrf.validate_webhook_url` + `resolve_and_pin_url()` (fail closed if `app.ssrf` is unavailable; no fallback skipping metadata/link-local/userinfo).
   - Credentials resolved via `app.secrets.validate_secret_ref()` (`env:ZENVORA_*` or `vault://`); never logged or accepted raw in request bodies.
   - Supports Cloud Basic (`email` + `api_token`, `/rest/api/3`) and DC Bearer (`bearer_token`, `/rest/api/2`).
   - Scoped to `create_issue` and `get_issue_status` (automated inbound sync & `transition_issue` deferred). Respects `Retry-After` capped by total deadline; never blindly retries `POST` on read timeout/502/504.
4. **CMDB Accuracy Report (`DIFF-06`):**
   - `compute_cmdb_accuracy()` computes `matched_count`, `missing_from_cmdb_count`, `unmonitored_in_cmdb_count`, `stale_count`, `attribute_mismatch_count: None` (`attribute_mismatch_evaluated: False` until comparator populates it), `total_evaluated`, and `accuracy_pct` (`None` when `total_evaluated == 0`).
   - Reuses `app.pdf_writer.build_csv_bytes` and `app.pdf_writer.build_offline_pdf` for `format: Literal["csv", "pdf", "json"] = "csv"`.
5. **Dry-Run Remediation Approval Gate (`DIFF-05`, `[HUMAN REVIEW]`):**
   - `requires_two_person` defaults to `True`; only `remediation:approve` admins may set `False` on runbook creation; immutable once submitted on a request.
   - Self-approval check normalizes `str(auth.actor_id) == str(existing["requested_by"])` and fails closed with `403` when `auth.actor_id is None`.
   - Atomic `UPDATE ... WHERE status = 'pending_approval'` returns `409` on replay/race.
   - Calls `await audit.log(...)` unconditionally (tests override `get_audit_logger`).
   - Unified AST banned-import check forbids `subprocess`, `pty`, `httpx`, and `os.system`.
6. **Hybrid FinOps (`DIFF-07`):**
   - `POST /api/v1/finops/focus-import` accepts `Content-Type: text/csv` with streaming `2 MiB + 1` cap (`413`), max `10,000` rows / `64` columns / `1,024` B per cell (`422`), `math.isfinite()`, `row_sha256` dedup (`ON CONFLICT DO NOTHING`), `totals_by_currency` (scalar total `None` when mixed currencies), and formula escaping on export.
   - Rightsizing contract: ClickHouse `metrics_1h` rollup (`cpu_usage_pct`, `memory_usage_pct`), `lookback_days = 7`, `MIN_UTILIZATION_SAMPLES = 24` AND `min_window_hours = 24.0`, nearest-rank `p95`, `idle` (`p95_cpu < 5%` and `p95_mem < 15%`, savings `100%` compute cost), `rightsize_down` (`p95_cpu < 25%` and `p95_mem < 40%`, savings `50%` compute cost), `healthy` (`0.0`), `insufficient_data` or no rate card (`None`). Returns `sample_count`, `window_start`, `window_end`, `coverage_pct`.

## 5. Failure Modes & Edge Cases

| Failure Mode | Handling |
|---|---|
| ServiceNow `max_pages` reached during `change_request` sync | Commit fetched batch via `ON CONFLICT`, do **not** advance `connector_watermarks`. |
| Unconfigured Jira/ITSM channel during ticket approval | Return HTTP `422` (`no_itsm_connector_configured`); do **not** invent `JIRA-*` keys. |
| Concurrent double-approve on ticket or remediation request | Atomic `WHERE status = 'pending_approval'` update returns HTTP `409`. |
| Jira `POST` timeout / `502` / `504` | Fail without blind retry to prevent duplicate ticket creation. |
| Missing/unsupported `secret_ref` | Return HTTP `422` / `503` (never silently pass `None`). |
| Mixed currencies in `GET /finops/summary` | Populate `totals_by_currency`; return `None` for scalar `total_billed_cost` / `total_effective_cost`. |
| ClickHouse unavailable / `< 24h` host telemetry | Return `status = "insufficient_data"`, `estimated_monthly_savings = None`. |

## 6. Security & Human Review Matrix

| Surface | Gate | Status |
|---|---|---|
| `00030_phase20_remediation_finops.sql` + `api/app/rbac.py` | RLS, triggers, composite FK, `remediation:approve` admin-only | `[HUMAN REVIEW]` (`autonomous: false`) |
| `connectors/jira/client.py` + `connectors/servicenow/` | Pinned SSRF, `secret_ref`, no credential logging | `[HUMAN REVIEW]` (`autonomous: false`) |
| `api/app/routers/incidents.py` + `topology.py` | Atomic approval, `422` unconfigured, no caller `allow_private` | `[HUMAN REVIEW]` (`autonomous: false`) |
| `api/app/routers/remediation.py` | Dry-run boundary, four-eyes check, AST banned-import check | `[HUMAN REVIEW]` (`autonomous: false`) |

## 7. Glossary / Legend

- **FOCUS 1.0:** FinOps Open Cost and Usage Specification v1.0 CSV billing schema.
- **CMDB / CI:** Configuration Management Database / Configuration Item.
- **ITSM:** IT Service Management (ServiceNow / Jira).
- **SLO:** Service Level Objective.
- **RCA:** Root Cause Analysis.
- **CUR:** AWS Cost and Usage Report.
- **DC / PAT:** Jira Data Center / Personal Access Token.
- **`autonomous: false` with `<task type="auto">`:** Task authoring and offline unit tests run automatically; plan status remains pending merge until `[HUMAN REVIEW]` completes.
- **`DEFERRED_TO_REAL_SERVER_VALIDATION`:** Requires live infrastructure or human security review before GA sign-off.

## 8. Wave & Dependency Map

- **Wave 1 (parallel):**
  - `20-01-PLAN.md` (`[HUMAN REVIEW]`, `autonomous: false`) — Migration `00030`, `api/app/rbac.py`, `api/app/schema_compat.py`
  - `20-02-PLAN.md` (`[HUMAN REVIEW]`, `autonomous: false`) — ServiceNow `fetch_changes`/`sync_servicenow_changes` + `connectors/jira/` (`create_issue`, `get_issue_status`)
- **Wave 2 (parallel; `20-03` depends on `20-02`; `20-04`/`20-05` depend on `20-01`):**
  - `20-03-PLAN.md` (`[HUMAN REVIEW]`, `autonomous: false`) — `cmdb_accuracy.py` (`pdf_writer.py`), `topology.py` routes, `incidents.py` `get_problem_detail` + hardened ticket approval + `connector_configs` Jira dispatch
  - `20-04-PLAN.md` (`[HUMAN REVIEW]`, `autonomous: false`) — `api/app/routers/remediation.py`
  - `20-05-PLAN.md` (`autonomous: true`) — `api/app/finops_math.py`, `api/app/routers/finops.py`
- **Wave 3 (depends on `20-02..20-05`):**
  - `20-06-PLAN.md` (`autonomous: true`) — Mount routers in `api/app/main.py`, OpenAPI tests, gate doc, register rows `13a`/`13b`, `docs/README.md`

## EGM Review Changelog

- **2027-01-01** (`20_goldfish_review_report.md` — `auto accept`: `23` `PROPOSE FIX` applied, `1` `DECLINE` skipped):
  - **Wave ordering (`B-01`):** Moved `20-03-PLAN.md` to Wave 2 with `depends_on: ["20-02"]`.
  - **Production wiring (`B-02`, `B-03`, `M-01`, `M-02`, `M-03`, `M-06`):** Fixed `get_problem_detail`, `list_changes`, `connector_configs` Jira lookup, hardened `incidents.py` ticket approval (`requires_approval=True`, atomic guard, `422` when unconfigured), reused `pdf_writer.py` (CSV/PDF/JSON), dropped unused `transition_issue`, enforced `validate_secret_ref()`, dropped `"/ RCA responses"`, returned nullable `attribute_mismatch_count`.
  - **Security & DB correctness (`B-04`, `B-05`, `B-06`, `B-07`, `M-10`, `N-01`):** Enforced fail-closed `resolve_and_pin_url()`, removed caller-controlled `allow_private`, added `uq_change_events_servicenow_sys_id` + `servicenow_changes` watermark + strict timestamp helper, replaced `SET LOCAL` with `SELECT set_config(...)`, hardened `DIFF-05` trigger/FK/`ON DELETE RESTRICT`/normalized four-eyes/unconditional `audit.log`/AST import check, added `currency` + `effective_from` on `finops_rate_cards` and `row_sha256` dedup on `finops_cost_records`.
  - **FinOps & contracts (`B-08`, `M-04`, `M-05`, `M-07`, `M-08`, `M-09`, `N-02..05`):** Locked ClickHouse `metrics_1h` `lookback_days=7` / `MIN_UTILIZATION_SAMPLES=24` / `min_window_hours=24.0` / nearest-rank `p95` / savings formula; switched FOCUS import to `text/csv` with streaming `2 MiB` (`413`) and `10,000`-row (`422`) caps + `totals_by_currency`; added 4-role RBAC matrix, `schema_compat.py` bump, priority override & `CONN-18`/`PLAT-16` boundary, Failure Modes, Security Matrix, Glossary, and fixed line citations.
  - **Deferred/declined:** `N-06` (`DECLINE`, verified-accurate check). Stage 8 option to defer `DIFF-05` tables was noted; `D-03` kept with full safety hardening.

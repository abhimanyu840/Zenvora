# Phase 20: Change Correlation, Approval-Gated ITSM Write-Back, SLOs, Capacity, Remediation & FinOps - Context

**Gathered:** 2027-01-01
**Status:** Ready for execution (EGM-reviewed & resolved)
**Companion docs:** [20-RESEARCH.md](20-RESEARCH.md) · [20-VALIDATION.md](20-VALIDATION.md)

<domain>
## Phase Boundary

Deliver Phase 20 (`v2.4 Enterprise Differentiators`: `DIFF-01..07`, `CONN-18`) scoped to **gap closure and unimplemented requirements (`DIFF-05`, `DIFF-07`)**, without rebuilding capabilities already delivered in Phase 30 (U9) and Phase 35 (U14).

> **Priority override:** `.planning/REQUIREMENTS.md:54` marks `v2.4` as Priority 4 (after validation). Per explicit user request on 2027-01-01, Phase 20 planning and execution proceed in parallel with remaining `v2.3` (`19a/19b/19c`) and `v3.0` (`60–62`) deferred real-server validation items.

### Already Built (Preserve & Wire Gaps Only)
- **`DIFF-01` (Change correlation core):** `storage/postgres/migrations/00016_u14_service_health_slos.sql:51-71` (`change_events`), `api/app/service_health_math.py:58-662` (`correlate_incidents_with_changes`), `api/app/routers/service_health.py:2059-2162` (`GET /api/v1/changes/correlations`, CRUD `/api/v1/changes`), `ui/packages/mfe-service-health/src/tabs/ChangesTab.tsx`.
- **`DIFF-02` (Approval-gated ITSM write-back core):** `api/app/routers/incidents.py:1403-1512` (`POST /incidents/{incident_id}/tickets`, `POST /incidents/{incident_id}/tickets/{ticket_id}/approve`, `[HUMAN REVIEW]`), `api/app/routers/topology.py:953-957` (`POST /topology/cmdb-diff/create-record`), `connectors/servicenow/client.py:374` (`create_ci`).
- **`DIFF-03` (Business service & SLO views):** `service_definitions` / `service_slos` (`00016_u14_service_health_slos.sql`), `api/app/routers/service_health.py:1681-2003`, `api/app/routers/dashboards.py:1215` (`sla_slo` report), `ui/packages/mfe-service-health/src/tabs/{ExecutiveTab,ServicesTab,SlosTab}.tsx`, `ui/packages/shell/src/layout/AppShell.tsx:197` (`/slos`).
- **`DIFF-04` (Predictive capacity):** `api/app/service_health_math.py` (`compute_capacity_forecast`), `api/app/routers/service_health.py:2022` (`GET /api/v1/capacity/forecasts`), `api/app/routers/dashboards.py:1376` (`capacity` report), `ui/packages/mfe-service-health/src/tabs/CapacityTab.tsx`.
- **`DIFF-06` (CMDB diff & reconciliation core):** `api/app/routers/topology.py:869` (`GET /topology/cmdb-diff`), `api/app/routers/reconciliation.py:491-606`, `storage/postgres/migrations/00025_phase53_connector_authority_cmdb.sql`.

### In-Scope Phase 20 Deliverables (Backend / API / Connectors)
1. **`DIFF-01` + `CONN-18` (Part A):** ServiceNow `change_request` incremental ingestion into `change_events` (with partial unique index and separate `servicenow_changes` watermark), plus surfacing `correlated_changes` on `GET /incidents/{incident_id}` (`get_problem_detail`).
2. **`DIFF-02` + `CONN-18` (Part B):** Jira Cloud/Data Center outbound ticket creation client (`connectors/jira/client.py`: `create_issue` + `get_issue_status`, `[HUMAN REVIEW]`, pinned SSRF guard, `secret_ref` lookup from `connector_configs`), plus hardening `incidents.py` ticket approval (default `requires_approval=True`, atomic transition, `422` when unconfigured instead of fake `JIRA-*` keys).
3. **`DIFF-06`:** Exportable CMDB accuracy & drift report (matched / `missing_from_cmdb` / `unmonitored_in_cmdb` / stale counts, `accuracy_pct`, nullable `attribute_mismatch_count`), with CSV/PDF/JSON export reusing `api/app/pdf_writer.py`.
4. **`DIFF-05`:** Approval-gated remediation **catalog & approval workflow only (`dry_run_only` mode)** — runbook catalog, bounded parameter validation, least-privilege RBAC, immutable `requires_two_person` four-eyes approval queue (default `true`; admin-only change), append-only DB trigger, and audit log; **live executor (agent/webhook dispatch) deferred to post-real-server `[HUMAN REVIEW]`**.
5. **`DIFF-07`:** Hybrid FinOps — tenant-configurable versioned on-prem unit rate cards (`currency`, `effective_from`), streaming `text/csv` FOCUS 1.0 import with `row_sha256` deduplication, per-currency cost summary (`totals_by_currency`), and ClickHouse `metrics_1h` utilization-based rightsizing recommendations (`insufficient_data` when `< 24` hourly samples or `< 24h` window).

### Boundary Note (`CONN-18` vs `PLAT-16`)
- **`CONN-18`** covers interactive, approval-gated ITSM ticket write-back (`incidents.py` + `connectors/jira/client.py`) and ServiceNow `change_request` ingestion.
- **`PLAT-16`** (deferred out of Phase 19c) covers automated alert-rule notification routing (syslog/email/Jira alert webhooks).

### Out of Scope / Deferred
- Rebuilding `DIFF-03` (SLOs) or `DIFF-04` (predictive capacity) — preserved from Phase 35/U14; multi-window burn-rate alerting and seasonal decomposition deferred.
- Frontend UI tabs for `DIFF-05`/`DIFF-06`/`DIFF-07` — Phase 20 is backend/API/connectors only.
- Automated inbound Jira status sync and `transition_issue` automation — deferred until scheduled.
- Live auto-remediation execution (`DIFF-05` live agent/webhook runner) — deferred until real-server `[HUMAN REVIEW]` sign-off.
- Live cloud billing API polling (AWS CUR API / Azure Cost Management / GCP BigQuery billing) — deferred; Phase 20 uses on-prem rate cards + FOCUS 1.0 CSV import.
- Phase 19c deferred items (`PLAT-15`/`PLAT-16` syslog/flap, `PLAT-14` cardinality wiring, `ADM-01` live metering) remain separate follow-up work.

</domain>

<decisions>
## Implementation Decisions

### Scope & Reuse
- **D-01 (Gap Closure + Unimplemented Requirements):** Preserve existing `DIFF-01..04` and `DIFF-06` core implementations; focus Phase 20 on wiring `DIFF-01`/`DIFF-02`/`DIFF-06` gaps, adding `CONN-18`, and building `DIFF-05` (`dry_run_only` approval workflow) and `DIFF-07` (hybrid FinOps).

### Connectors (`CONN-18`)
- **D-02 (ServiceNow Change + Jira Outbound Write-Back):** Extend `connectors/servicenow/client.py` with `fetch_changes()` (`change_request` table) feeding `change_events` (`DIFF-01`), and add `connectors/jira/` (`create_issue` + `get_issue_status`) for pinned-SSRF, approval-gated Jira Cloud/Data Center outbound ticket creation (`DIFF-02`, `[HUMAN REVIEW]`). Automated inbound status sync and transitions are deferred.

### Remediation (`DIFF-05`)
- **D-03 (Dry-Run Approval Workflow & Runbook Catalog Only):** Implement tenant-scoped runbook catalog (`remediation_runbooks`) and approval queue (`remediation_requests`) with strict RBAC (`remediation:approve` admin-only), per-runbook `requires_two_person` flag (default `true`; only `remediation:approve` admins may set `false`, immutable once submitted), DB `BEFORE UPDATE/DELETE` immutability trigger on decided requests, `ON DELETE RESTRICT`, deterministic dry-run preview, and unconditional `AuditLogger` logging (`[HUMAN REVIEW]`). No live shell/agent/webhook execution in Phase 20.

### FinOps (`DIFF-07`)
- **D-04 (Hybrid FinOps Rate Cards + FOCUS 1.0 CSV + Rightsizing):** Implement tenant-scoped versioned on-prem unit rate cards (`finops_rate_cards` with `currency` + `effective_from`), streaming `text/csv` FOCUS 1.0 import (`finops_cost_records` with `row_sha256` unique dedup, `<= 2 MiB`, `<= 10,000` rows), per-currency summaries (`totals_by_currency`), and ClickHouse `metrics_1h` utilization-based rightsizing (`insufficient_data` when `< 24` samples or `< 24h` window).

### CMDB Accuracy (`DIFF-06`)
- **D-05 (CMDB Accuracy Reports):** Add structured CMDB accuracy scoring (matched vs. stale vs. `missing_from_cmdb` vs. `unmonitored_in_cmdb`, nullable `attribute_mismatch_count`, `accuracy_pct`) and CSV/PDF/JSON export reusing `api/app/pdf_writer.py` (`build_csv_bytes` + `build_offline_pdf`).

### Database & Security Discipline
- **D-06 (Migrations & Multi-Tenancy):** New PostgreSQL migration is `00030_phase20_remediation_finops.sql` (never edit `00001..00029`), enforcing `tenant_id` + `FORCE ROW LEVEL SECURITY` + composite FK `(tenant_id, runbook_id)` and following `AGENTS.md` pinned-SSRF (`resolve_and_pin_url`), `secret_ref` (`validate_secret_ref`), and bounded-resource rules.

</decisions>

<canonical_refs>
## Canonical References

- `api/app/routers/incidents.py` — approval-gated ticket creation/approval flow & `get_problem_detail` (`DIFF-01`, `DIFF-02`, `[HUMAN REVIEW]`)
- `api/app/routers/topology.py` — unified topology, CMDB diff, ServiceNow sync (`DIFF-06`, `CONN-18`)
- `api/app/pdf_writer.py` — shared formula-safe CSV (`build_csv_bytes`, `sanitize_csv_cell`) and offline PDF (`build_offline_pdf`) helpers (`DIFF-06`)
- `api/app/secrets.py` — `validate_secret_ref()` supporting `env:ZENVORA_*` and `vault://` (`CONN-18`)
- `api/app/ssrf.py` — `validate_webhook_url()` and `resolve_and_pin_url()` (`CONN-18`)
- `api/app/rbac.py` — 4-role RBAC permission definitions (`DIFF-05`, `DIFF-07`)
- `api/app/main.py` — FastAPI app factory `create_app()` and router registration
- `api/app/schema_compat.py` — `CURRENT_PG_SCHEMA_HEAD` (`29` → `30`)
- `connectors/servicenow/client.py`, `connectors/servicenow/mapper.py`, `connectors/servicenow/sync.py` — ServiceNow REST client, mappers, watermarked sync (`CONN-18`)
- `storage/postgres/migrations/00016_u14_service_health_slos.sql` — `service_definitions`, `service_slos`, `change_events` schema (reference only)
- `storage/postgres/migrations/00029_dashboards_v2_schema.sql` — latest existing migration before `00030` (reference only)
- `api/app/routers/service_health.py`, `api/app/service_health_math.py`, `api/app/routers/reconciliation.py`, `api/app/routers/dashboards.py`, `storage/postgres/migrations/00025_phase53_connector_authority_cmdb.sql`, `ui/packages/mfe-service-health/` — existing core assets (reference only)

</canonical_refs>

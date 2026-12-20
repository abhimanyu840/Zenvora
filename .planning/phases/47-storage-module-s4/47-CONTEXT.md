# Phase 47: Storage Module — Phase S4 (Storage UI & Inventory/Capacity API) — Context

**Gathered:** 2026-12-13
**Status:** Ready for planning & verification
**Spec:** [04-storage-module.md](../../../ai-workspace/prompts/specs/04-storage-module.md) (Sections 12, 13, Phase S4 `ST-30..ST-36`)
**Upstream Phases:**
- Phase 43 (S0): `storage_sites`, `storage_sources`, `storage_arrays`, `storage_pools`, `storage_ports`, `storage_access_groups`, `storage_initiators`, `storage_volumes`, `storage_mappings`, `storage_relationships`, `storage_change_events`, `storage_health_states` in `storage/postgres/migrations/00019_storage_module_s0.sql` (`FORCE ROW LEVEL SECURITY`).
- Phase 44 (S1): Collector pipeline normalizing vendor payloads into neutral storage entities & ClickHouse metrics.
- Phase 45 (S2): Hitachi Configuration Manager pack & 12 storage health rules (`STR-01..STR-12`).
- Phase 46 (S3): `storage:read`, `storage:write`, `storage:credentials`, `storage:admin` RBAC permissions in `api/app/rbac.py`; `/api/v1/storage/sites` and `/api/v1/storage/sources*` in `api/app/routers/storage_sources.py`; Storage Onboarding Wizard in `ui/packages/mfe-connections`.

## Phase Goal & Scope (`ST-30..ST-36`)

Deliver the full read-only Storage Operations UI (`@hummingbird/mfe-storage`), backing read-only FastAPI inventory/capacity/paths/initiators endpoints, and Service Map topology integration:

1. **`ST-30` Storage Overview & Arrays Inventory:**
   - Site health strip, capacity totals (raw, usable, used, free, virtual allocated), stale/not-reporting sources banner, array list with site/vendor/state/search filters.
2. **`ST-31` Array Detail View:**
   - Tabbed inspection: Pools, Ports, Access Groups, Volumes/LUNs, Health States & Change Timeline.
3. **`ST-32` Capacity & Growth Forecast:**
   - Binary (`GiB`/`TiB`, `1024^n`) vs Decimal (`GB`/`TB`, `1000^n`) unit toggle, thin-provisioning subscription ratio, deterministic days-to-80% and days-to-95% forecast (explicitly labeled `insufficient_history` when < 2 samples), and formula-safe CSV export.
4. **`ST-33` Paths & Access Triage (OneView-parity) + Initiators / Hosts:**
   - Triage filters: All, Degraded (`active_paths < configured_paths`), Zero Active Paths (`active_paths == 0`), Unlinked Initiators (`!logged_in` or ungrouped).
   - Linked LUNs, initiators, OS personality, and non-destructive remediation guidance.
   - Dedicated Initiators/Hosts table (WWPN/IQN/NQN, protocol, `logged_in`, login port, access group).
5. **`ST-34` Service Map / Topology Integration:**
   - Project `storage_arrays`, `storage_pools`, `storage_ports`, `storage_access_groups`, `storage_volumes`, `storage_initiators`, and `storage_relationships` into `GET /api/v1/topology`.
   - Recognize `storage_*` entity types in `mfe-topology` icons and link to `/storage/arrays/:id` in `TopologyDrawer`.
6. **`ST-35` Honest Empty / Loading / Error / Stale States:**
   - Explicit UI states in every view; never mask backend errors or empty inventories with fake data unless `dataMode === 'demo'`.
7. **`ST-36` Demo Data Pack:**
   - Realistic multi-site, multi-vendor (Hitachi VSP 5500, NetApp ONTAP, Dell PowerStore) demo fixtures isolated to `dataMode === 'demo'`.

## Guardrails & Constraints

- **PowerShell 5.1 only:** No `&&` or `||` in verification commands.
- **Zero new dependencies:** Use existing `@hummingbird/design-system`, `@stylexjs/stylex`, `@tanstack/react-table`, `react-router`, `echarts`, `vitest`.
- **RBAC & Multi-tenancy:** All new read endpoints require `require_permission("storage:read")` and scope queries via `app.tenant_id` (Postgres RLS) or `tenant_id` in `InMemoryStorageInventoryStore`.
- **Do not touch pre-existing dirty files:** `scripts/start-all.ps1`, `ui/packages/mfe-connections/src/components/AddServerWizard.tsx`, `ui/packages/mfe-dashboards/src/DashboardsView.tsx`, `test-results/`.
- **Do not apply DB migrations** (`00018`, `00019`) to a live DB without human review.

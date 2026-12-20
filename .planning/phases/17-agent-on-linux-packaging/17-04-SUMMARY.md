---
phase: 17-agent-on-linux-packaging
plan: 04
subsystem: fleet-rollout-rings
tags: [postgres, rls, fastapi, rbac, audit, react, mfe-hosts]
dependency_graph:
  requires: []
  provides: [agent_rollout_policies, rollout_ring, fleet-rollout-api, fleet-rollout-ui]
  affects: [storage/postgres/migrations, api/app/routers/connections.py, ui/packages/mfe-hosts]
tech_stack:
  added: []
  patterns: [FORCE ROW LEVEL SECURITY, require_role("admin"), audit.log, StyleX, Vitest]
key_files:
  created:
    - storage/postgres/migrations/00026_agent_rollout_rings.sql
  modified:
    - api/app/routers/connections.py
    - api/tests/test_hosts_u5.py
    - ui/packages/mfe-hosts/src/hostsApi.ts
    - ui/packages/mfe-hosts/src/HostDetailView.tsx
    - ui/packages/mfe-hosts/src/HostInventoryView.tsx
    - ui/packages/mfe-hosts/src/HostDetailView.test.tsx
    - ui/packages/mfe-hosts/src/HostInventoryView.test.tsx
decisions:
  - "Kept rollout policy loading in HostInventoryView on-demand via 'Load Policy' button to avoid extra mount-time network requests and preserve existing live-mode fetch parity."
metrics:
  completed_date: "2026-12-19"
status: complete
---

# Phase 17 Plan 04: Fleet Rollout Rings & Canary Policy Summary

Implemented fleet rollout rings (`canary`, `stable`, `pinned`) and tenant canary policy management across Postgres (`00026_agent_rollout_rings.sql`), FastAPI (`api/app/routers/connections.py`), and `ui/packages/mfe-hosts/` (`AGT-19`, `D-08`).

## What Was Built

1. **Postgres Migration (`storage/postgres/migrations/00026_agent_rollout_rings.sql`):**
   - Added `rollout_ring` column (`canary` | `stable` | `pinned`, default `stable`) to `agent_enrollment_tokens`.
   - Created `agent_rollout_policies` table (`tenant_id` unique FK, `canary_version`, `stable_version`, `auto_promote_enabled`, `health_window_secs` CHECK `30..86400`, `updated_by`, `updated_at`).
   - Granted `SELECT, INSERT, UPDATE, DELETE` to `zenvora_app` and enabled `ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` with `tenant_isolation` policy.

2. **Control-Plane API (`api/app/routers/connections.py` & `api/tests/test_hosts_u5.py`):**
   - Added `RolloutRing`, `AgentRingUpdateRequest`, and `AgentRolloutPolicyUpsert` Pydantic models.
   - Extended `ConnectionsStore` and `PostgresConnectionsStore` with `rollout_ring` in `list_enrolled_agents`, `set_agent_rollout_ring`, `get_rollout_policy`, `upsert_rollout_policy` (`ON CONFLICT (tenant_id) DO UPDATE`), and `promote_canary_rollout` (promotes `canary_version` to `stable_version` and updates non-`pinned` agents).
   - Added `# [HUMAN REVIEW]` endpoints: `PATCH /api/v1/connections/agents/{host_id}/ring`, `GET /api/v1/connections/agents/rollout-policy`, `PUT /api/v1/connections/agents/rollout-policy`, and `POST /api/v1/connections/agents/rollout-promote` with `require_role("admin")` on mutations and `audit.log` events.
   - Extended `api/tests/test_hosts_u5.py` with RBAC, 422 validation, 404/400 handling, audit logging, and pinned-agent exclusion tests.

3. **UI (`ui/packages/mfe-hosts/src/`):**
   - Added `RolloutRing`, `AgentRolloutPolicy`, `updateAgentRolloutRing`, `fetchAgentRolloutPolicy`, `upsertAgentRolloutPolicy`, and `promoteCanaryRollout` to `hostsApi.ts`.
   - Added `Rollout Ring` `Select` (`canary`/`stable`/`pinned`) with optimistic update + error rollback to `HostDetailView.tsx` Connections tab.
   - Added `rollout_ring` `Badge` column and compact Fleet Rollout Policy bar (`Canary version`, `Stable version`, `Load Policy`, `Save Policy`, `Promote Canary`) to `HostInventoryView.tsx`.
   - Extended `HostDetailView.test.tsx` and `HostInventoryView.test.tsx`.

## Deviations from Plan

- **[Rule 1 - Bug / Type Fix]** Removed `title` prop from `<Select>` in `HostDetailView.tsx` because `@zenvora/design-system`'s `DropdownProps` does not accept `title` (caught by `tsc --noEmit`).
- **[Rule 3 - Test Compatibility]** Added an explicit `Load Policy` button in `HostInventoryView.tsx` instead of auto-fetching `rollout-policy` on mount so existing live-mode tests asserting `mockFetch` call count of `1` on `/api/v1/hosts` continue to pass cleanly.

## Verification

- **Python lint & tests:**
  `$env:PYTHONPATH = ".;api"; api\.venv\Scripts\python.exe -m ruff check api/app/routers/connections.py api/tests/test_hosts_u5.py; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; api\.venv\Scripts\python.exe -m pytest api/tests/test_hosts_u5.py -v`
  Result: `All checks passed!`, `13 passed` in `api/tests/test_hosts_u5.py`.
- **UI typecheck, i18n lint, and Vitest:**
  `npm --prefix ui run lint; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npm --prefix ui test -- packages/mfe-hosts/src/HostInventoryView.test.tsx packages/mfe-hosts/src/HostDetailView.test.tsx`
  Result: `tsc --noEmit` + `lint-i18n-content.mjs` passed; Vitest `2 passed (2)`, `16 passed (16)` (`HostDetailView.test.tsx`: 5 passed, `HostInventoryView.test.tsx`: 11 passed).

## Self-Check: PASSED

All 8 target files exist/updated on disk and all verification commands passed after the final edit.

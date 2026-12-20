---
phase: 51-high-frequency-network-telemetry-netflow-ipfix-sflow-collect
plan: 04
subsystem: api-and-postgres
tags: [postgres, rls, fastapi, helm, flows, netflow, ipfix, sflow]
requires:
  - 51-02
provides:
  - flow_collector_configs, flow_tier_policies, flow_tier_archives with FORCE ROW LEVEL SECURITY
  - Tenant-scoped /api/v1/flows/{top-talkers,conversations,exporters,policies} FastAPI router
  - Helm collectors.flows configuration (enabled: false, ports 2055/udp, 4739/udp, 6343/udp)
affects:
  - storage/postgres/migrations/00023_phase51_flow_policies.sql
  - api/app/routers/flows.py
  - api/app/main.py
  - api/tests/test_flows.py
  - deploy/helm/zenvora/values.yaml
tech-stack:
  added: []
  patterns:
    - Postgres FORCE ROW LEVEL SECURITY on tenant_id using nullif(current_setting('app.tenant_id', true), '')::uuid
    - FastAPI RBAC via require_permission('metrics:read') and require_permission('admin:write')
key-files:
  created:
    - storage/postgres/migrations/00023_phase51_flow_policies.sql
    - api/app/routers/flows.py
    - api/tests/test_flows.py
  modified:
    - api/app/main.py
    - deploy/helm/zenvora/values.yaml
decisions:
  - "Disabled collectors.flows by default in Helm values.yaml (enabled: false) with explicit UDP ports 2055/4739/6343."
status: complete
---

# Phase 51 Plan 04: Flow Policy Migration, FastAPI Router, and Helm Values Summary

Implemented Postgres RLS-enforced flow policy tables (`00023_phase51_flow_policies.sql`), tenant-scoped `/api/v1/flows/*` FastAPI endpoints (`api/app/routers/flows.py`), and Helm `collectors.flows` configuration (`deploy/helm/zenvora/values.yaml`).

## Tasks Completed

1. **Task 1 [HUMAN REVIEW]: Postgres migration `00023_phase51_flow_policies.sql`**
   - Created `flow_collector_configs`, `flow_tier_policies`, and `flow_tier_archives` with `zenvora_app` grants, `ENABLE ROW LEVEL SECURITY`, and `FORCE ROW LEVEL SECURITY` on `tenant_id`.
   - Verified: `Select-String -Path "storage\postgres\migrations\00023_phase51_flow_policies.sql" -Pattern "FORCE ROW LEVEL SECURITY" | Measure-Object | Select-Object -ExpandProperty Count` -> `3`.

2. **Task 2 [HUMAN REVIEW]: FastAPI `flows` router and Helm `values.yaml`**
   - Created `api/app/routers/flows.py` with `GET /api/v1/flows/top-talkers`, `GET /api/v1/flows/conversations`, `GET /api/v1/flows/exporters`, and RBAC-protected `PUT /api/v1/flows/policies`.
   - Registered `flows_router.router` in `api/app/main.py`.
   - Added `collectors.flows` (`enabled: false`, `netflow: 2055/udp`, `ipfix: 4739/udp`, `sflow: 6343/udp`) to `deploy/helm/zenvora/values.yaml`.
   - Added `api/tests/test_flows.py` and verified: `api\.venv\Scripts\python.exe -m pytest api/tests -k flows` -> `4 passed, 244 deselected`.

## Deviations from Plan

- Added `api/tests/test_flows.py` so `pytest api/tests -k flows` exercises the new endpoints and RBAC enforcement.

## Human Review Items

- `[HUMAN REVIEW]` `storage/postgres/migrations/00023_phase51_flow_policies.sql`: `zenvora_app` grants and `FORCE ROW LEVEL SECURITY` tenant isolation policies.
- `[HUMAN REVIEW]` `api/app/routers/flows.py`: RBAC permission enforcement (`metrics:read`, `admin:write`) and `app.tenant_id` session setting.

## Self-Check: PASSED

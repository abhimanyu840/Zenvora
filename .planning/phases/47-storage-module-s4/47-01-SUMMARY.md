---
phase: 47-storage-module-s4
plan: 01
subsystem: api
tags: [fastapi, storage-inventory, capacity-forecast, csv-export, topology, rbac, rls]
requires:
  - phase: 43-storage-module-s0
    provides: storage_* tables with FORCE ROW LEVEL SECURITY in 00019_storage_module_s0.sql
  - phase: 46-storage-module-s3
    provides: storage:read RBAC permission and storage_sources router pattern
provides:
  - Read-only /api/v1/storage/* inventory, capacity, CSV export, paths triage, and initiators router
  - Storage entity & relationship projection into GET /api/v1/topology and blast-radius traversal
  - Comprehensive pytest suite in api/tests/test_storage_inventory.py
affects: [47-02, 47-03, mfe-storage, mfe-topology]
tech-stack:
  added: []
  patterns:
    - "PostgresStorageInventoryStore with set_config('app.tenant_id', ..., true) + asyncio.to_thread + UndefinedTable safety"
    - "Deterministic capacity forecasting with insufficient_history / unlimited / threshold_reached / ok states"
    - "CSV formula-injection neutralization (=, +, -, @, tab, CR) with binary/decimal unit scaling"
key-files:
  created:
    - api/app/routers/storage_inventory.py
    - api/tests/test_storage_inventory.py
  modified:
    - api/app/main.py
    - api/app/routers/topology.py
decisions:
  - "Used _optional_savepoint(conn) helper in PostgresTopologyStore so optional storage table queries use SAVEPOINTs on real psycopg connections while remaining compatible with test _FakeConn mocks."
  - "Preserved backward compatibility with existing TopologyStore fakes by inspecting get_topology signature before passing include_storage."
metrics:
  tasks: 3
  commits: 0
  completed_date: 2026-12-13
status: complete
---

# Phase 47 Plan 01: Storage Inventory, Capacity, Paths & Topology Projection Summary

**Read-only `/api/v1/storage/*` FastAPI router with `storage:read` RBAC, deterministic capacity forecasting, formula-safe CSV export, paths triage, and `GET /api/v1/topology` storage projection.**

## Tasks Completed

1. **Task 1: Create `api/app/routers/storage_inventory.py` and mount in `api/app/main.py`**
   - Implemented `StorageOverviewResponse`, `StorageArraySummary`, `StorageArrayDetailResponse`, `StoragePoolCapacityItem`, `StoragePathAccessItem`, `StorageInitiatorItem`, and supporting models.
   - Implemented `InMemoryStorageInventoryStore` and `PostgresStorageInventoryStore` (`set_config('app.tenant_id', ...)` + `asyncio.to_thread` + `UndefinedTable` guard).
   - Mounted `storage_inventory.router` in `api/app/main.py`.
   - Added 8 `storage:read`-gated endpoints: `/overview`, `/arrays`, `/arrays/{array_id}`, `/volumes`, `/capacity`, `/capacity/export`, `/paths`, `/initiators`.

2. **Task 2: Project storage entities & relationships into `GET /api/v1/topology` (`ST-34`)**
   - Extended `PostgresTopologyStore.get_topology` to query `storage_arrays`, `storage_pools`, `storage_ports`, `storage_access_groups`, `storage_volumes`, `storage_initiators`, and `storage_relationships` with `UndefinedTable` safety and `_optional_savepoint(conn)`.
   - Extended `PostgresTopologyStore.get_blast_radius` to fall back to storage entity tables and traverse `storage_relationships`.
   - Added `include_storage: bool = Query(default=True)` on `GET /api/v1/topology`.

3. **Task 3: Add pytest suite `api/tests/test_storage_inventory.py`**
   - Covered RBAC (`viewer` allowed, unauthenticated 401), cross-tenant isolation (404 on cross-tenant array detail), overview & array detail, deterministic capacity & forecast math, binary/decimal CSV export + formula neutralization, paths triage (`degraded`, `no_active_paths`, `unlinked`) + initiators filters, and topology storage projection + blast radius.

## Deviations from Plan

- **[_FakeConn compatibility in `topology.py`]:** `api/tests/test_topology.py` uses a `_FakeConn` mock without `.transaction()`. Added `_optional_savepoint(conn)` in `api/app/routers/topology.py` so real `psycopg.Connection` uses `SAVEPOINT`s while `_FakeConn` works without modification.
- **No git commits made:** Per orchestrator instructions, changes were left uncommitted on disk.

## Verification Results

- `python -m ruff check api/app/routers/storage_inventory.py api/app/routers/topology.py api/tests/test_storage_inventory.py` -> `All checks passed!` (exit code 0).
- `api\.venv\Scripts\python.exe -m pytest api\tests\test_storage_inventory.py api\tests\test_topology.py -v` -> `19 passed, 5 warnings in 6.69s` (7 passed in `test_storage_inventory.py`, 12 passed in `test_topology.py`).

## Self-Check: PASSED

- `api/app/routers/storage_inventory.py`: FOUND
- `api/app/main.py`: FOUND (modified)
- `api/app/routers/topology.py`: FOUND (modified)
- `api/tests/test_storage_inventory.py`: FOUND
- `.planning/phases/47-storage-module-s4/47-01-SUMMARY.md`: FOUND

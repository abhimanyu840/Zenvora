---
phase: 48-architecture-data-contracts
plan: "01"
subsystem: architecture
tags: [phase-48, baseline, inventory, gap-matrix, zenvora]
requires: []
provides:
  - docs/architecture/phase-48/repository-baseline.md
  - docs/architecture/phase-48/current-architecture.md
  - docs/architecture/phase-48/gap-matrix.md
affects:
  - 48-02
  - 48-03
  - 48-04
  - 48-05
  - 48-06
  - 48-07
  - 48-08
  - 48-09
key-files:
  created:
    - docs/architecture/phase-48/repository-baseline.md
    - docs/architecture/phase-48/current-architecture.md
    - docs/architecture/phase-48/gap-matrix.md
    - .planning/phases/48-architecture-data-contracts/48-01-SUMMARY.md
decisions:
  - Use live disk paths (`proto/zenvora/ingest/v1/`, `zenvora/storage-profile/v1`, `zenvora_migrator`/`zenvora_app`) in Phase 48 contracts rather than stale `hummingbird` references in `48-RESEARCH.md` / `48-CONTEXT.md`.
  - Keep existing dirty/untracked runtime files (464 entries) untouched; zero commits executed per orchestrator instruction.
metrics:
  tasks: 3
  files: 4
  completed: "2026-12-16"
status: complete
actuals:
  tasks: 3
  commits: 0
  plan_head_before: ad2a0f71b74470ecef59950d228b67ee1bd5d10f
  plan_head_after: ad2a0f71b74470ecef59950d228b67ee1bd5d10f
---

# Phase 48 Plan 01: Repository Baseline, As-Built Architecture & Gap Matrix Summary

Read-only Workstream A audit executed at `HEAD` `ad2a0f7` (`527` commits, `464` dirty/untracked entries: `382 M`, `55 ??`, `27 D`), documenting the exact `hummingbird` → `zenvora` rename drift, verified subsystem counts across 11 layers, Mermaid data-flow inventory, negative greps for missing flow/trap/GetBulk code, and the 17+6 competitor-replacement gap and mandatory reuse matrix.

## Deliverables Created

1. [`docs/architecture/phase-48/repository-baseline.md`](../../../docs/architecture/phase-48/repository-baseline.md) — `101` lines
2. [`docs/architecture/phase-48/current-architecture.md`](../../../docs/architecture/phase-48/current-architecture.md) — `112` lines
3. [`docs/architecture/phase-48/gap-matrix.md`](../../../docs/architecture/phase-48/gap-matrix.md) — `61` lines

## Key Findings

- **Dirty working tree is `464` entries (not `89` as stated in `48-RESEARCH.md:11`):** `382 M`, `55 ??`, `27 D`. All `27 D` entries are `hummingbird`-named files replaced on disk by `zenvora`-named counterparts (`deploy/helm/zenvora/`, `proto/zenvora/ingest/v1/`, `proto/gen/go/zenvora/`, `zenvora.postman_collection.json`, `ZenvoraLogo.tsx`).
- **Stale planning/schema references caught:**
  - `48-CONTEXT.md:54-57` and `48-RESEARCH.md:18-20` reference deleted `proto/hummingbird/ingest/v1/`; live files are `proto/zenvora/ingest/v1/{events,ingest,logs,metrics}.proto`.
  - `48-RESEARCH.md:29` cites `hummingbird/storage-profile/v1`; live schema (`storage/profiles/schema/storage-profile.v1.schema.json:22`) specifies `zenvora/storage-profile/v1`.
  - `STATE.md:92` cites `hummingbird_migrator`/`hummingbird_app`; live SQL (`storage/postgres/migrations/00001_init_core.sql:5,8`) creates `zenvora_migrator`/`zenvora_app`.
  - `AGENTS.md:7,15,17` lists Phase 16, `00001..00006` migrations, and `9` UI workspaces; disk has Phase 48 planned, `20` Postgres migrations (`00001..00020`), and `14` UI workspace packages.
  - Untracked `api/app/jit.py` and `storage/postgres/migrations/00020_jit_and_team_rbac.sql` are not enumerated in Phase 42–47 `ROADMAP.md` lines.
- **Measured subsystem counts:** `5` Rust agent crates, `9` gateway internal packages, `14` collector internal packages, `4` mapper Go files, `4` `.proto` files, `20` Postgres migrations, `2` ClickHouse migrations, `5` connector runtime packages, `3` AI runtime packages, `19` FastAPI routers, `14` UI workspace packages.
- **Verified negative greps:** `0` hits for `FlowRecord|NetFlow|IPFIX|sFlow` across `collectors/`, `gateway/`, `proto/`, `agent/`, `storage/`; `0` hits for `GetBulk|snmptrap|TrapListener|ListenSyslog` across `collectors/`, `gateway/`, `proto/`.
- **ADR convention:** Existing `docs/adr/ADR-001-saml-disposition.md` and `docs/adr/ADR-002-storage-module-architecture.md` establish `Status / Date / Requirements / Context / Decision / Rejected Alternatives / Consequences`; next free ADR number is `ADR-003`.

## Deviations from Plan

None — plan executed as written without modifying or committing any existing runtime files.

## Unrun Checks / Gaps

- No unit, integration, or E2E tests were executed (read-only documentation/audit plan). Historical verification claims from `STATE.md`/`ROADMAP.md` are explicitly labeled as historical.
- `git commit` was intentionally skipped per orchestrator instruction.

## Self-Check: PASSED

- `docs/architecture/phase-48/repository-baseline.md`: FOUND (101 lines)
- `docs/architecture/phase-48/current-architecture.md`: FOUND (112 lines)
- `docs/architecture/phase-48/gap-matrix.md`: FOUND (61 lines)

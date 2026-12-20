# Phase 48 Repository Baseline & Uncommitted Overlap Matrix (`48-01`)

**Date:** 2026-12-16  
**Plan:** `48-01-PLAN.md` (Wave 1, Requirement `48-01`)  
**Workspace:** `c:/Users/abhim/code_playground/Zenvora`  
**Status:** Read-only baseline captured — **0 runtime files modified, staged, reverted, or committed**

---

## 1. Git Baseline

| Field | Value (verified via `git`) |
|---|---|
| `HEAD` commit | `ad2a0f71b74470ecef59950d228b67ee1bd5d10f` (`ad2a0f7`) |
| `HEAD` subject | `fix: update agent-core, connections router, and AddServerWizard` |
| Total commits reachable from `HEAD` | `527` |
| Dirty/untracked entries (`git status --short`) | `464` total (`382 M`, `55 ??`, `27 D`) |

### Recent Commit History (`git log -n 15 --oneline`)

```text
ad2a0f7 fix: update agent-core, connections router, and AddServerWizard
a8bdaad feat: add service-health demo data, topology updates, docs, and start/export scripts
22b918f docs(41): add 41-VERIFICATION.md (gaps_found, 9/10 U20 verified)
ef62328 feat(41-04): add usage meters, bulk config promotion, invite polish, and /status page
50b8658 docs(41-03): add 41-03-SUMMARY.md
ff493d2 feat(41-03): add team-shared saved views with permissions and GovernanceU20 tests
7f6d667 feat(41-03): wire ActivityFeedPanel and TagEditorBar into HostDetail, AlertRuleBuilder, and ProblemDetail
4562ac0 feat(41-03): add ActivityFeedPanel and TagEditorBar to design-system
db6e133 feat(41-02): implement notification center, user preferences modal, and workspace switcher
3336c14 fix(41-01): make emit_notification best-effort when Postgres is unavailable
a2f0679 docs(41-01): add 41-01-SUMMARY.md
7eb5128 feat(41-01): implement U20 SaaS completeness endpoints, team views, tags, and usage
d4e73a5 feat(41-01): add RLS migration 00017 and saas_completeness tracer
f956506 docs(41): create Phase 41 (U20 SaaS-Grade Completeness) research and plans
4feff0b docs(40): verify Phase 40 (U19: Pitch Kit and Demo Mode) complete
```

---

## 2. Dirty Working Tree Breakdown (`464` entries)

### 2.1 By Git Status

| Status | Count | Meaning |
|---|---|---|
| `M` | `382` | Tracked files modified on disk (dominated by the in-progress `hummingbird` → `zenvora` rename and Phases 42–47 integration) |
| `??` | `55` | Untracked files/directories (Phases 42–48 plans, ADRs, storage module, gateway listeners/budget, JIT/RBAC, Zenvora proto/Helm/logo) |
| `D` | `27` | Tracked `hummingbird`-named files deleted on disk (replaced by `zenvora`-named counterparts) |
| **Total** | **`464`** | |

### 2.2 By Top-Level Path

| Top-Level Path | Entry Count | Notes |
|---|---|---|
| `ui` | `199` | MFE rename updates + new `mfe-storage` + `mfe-connections` storage onboarding tab/wizard + `ZenvoraLogo.tsx` |
| `api` | `38` | Storage routers (`storage_inventory.py`, `storage_sources.py`), `jit.py`, `secrets.py`, `storage_csv_import.py`, and 7 new pytest files |
| `storage` | `29` | New PG migrations `00018..00020`, `storage/profiles/`, `storage/rules/` |
| `deploy` | `28` | `deploy/helm/hummingbird/` (15 `D`) replaced by `deploy/helm/zenvora/` (`??`) + `deploy/storage-collector/` (`??`) |
| `gateway` | `25` | New `cmd/gateway/listeners.go` (`+ _test.go`) and `internal/budget/` |
| `collectors` | `24` | New `sitebuf/`, `storageengine/`, `storagepacks/`, `storageprofile/`, `storagerules/`, `restapi/auth_lifecycle_test.go` |
| `scripts` | `19` | New `import-oneview.py`, `validate-storage-profile.py`, plus modified scripts |
| `e2e` | `18` | Modified Playwright E2E specs |
| `tests` | `18` | `hummingbird.postman_collection.json` (`D`) → `zenvora.postman_collection.json` (`??`) + modified test suites |
| `proto` | `14` | `proto/hummingbird/` + `proto/gen/go/hummingbird/` (10 `D`) replaced by `proto/zenvora/` + `proto/gen/go/zenvora/` (`??`) |
| `docs` | `14` | New `docs/adr/` (`ADR-001`, `ADR-002`) and 6 `docs/storage-*.md` files |
| `agent` | `10` | Modified Rust agent files |
| `.planning` | `9` | Untracked phase dirs `42..48` + modified `STATE.md`, `ROADMAP.md` |
| `connectors` | `9` | Modified connector files |
| `mapper` | `4` | Modified mapper files |
| `test-results` | `1` | Untracked test artifact directory |
| `ai` | `1` | Modified AI file |
| `.github`, `AGENTS.md`, `CONTRIBUTING.md`, `README.md` | `4` | 1 each (`README.md` is `??`) |

### 2.3 Deleted Tracked Files (`27 D`)

All 27 deletions are `hummingbird` → `zenvora` renames with untracked `zenvora` replacements on disk:

- `deploy/helm/hummingbird/*` (15 files) → replaced by `deploy/helm/zenvora/`
- `proto/hummingbird/ingest/v1/{events,ingest,logs,metrics}.proto` (4 files) → replaced by `proto/zenvora/ingest/v1/`
- `proto/gen/go/hummingbird/ingest/v1/{contract_test,events.pb,ingest.pb,ingest_grpc.pb,logs.pb,metrics.pb}.go` (6 files) → replaced by `proto/gen/go/zenvora/`
- `tests/api/postman/hummingbird.postman_collection.json` (1 file) → replaced by `tests/api/postman/zenvora.postman_collection.json`
- `ui/packages/design-system/src/primitives/HummingbirdLogo.tsx` (1 file) → replaced by `ui/packages/design-system/src/primitives/ZenvoraLogo.tsx`

---

## 3. Uncommitted Overlap Matrix (Phases 42–48)

| Phase | Scope | Key Untracked / New Paths on Disk | Status per `.planning/ROADMAP.md` | Overlap Risk for Phase 48 |
|---|---|---|---|---|
| **42** | Gate-Closure Prerequisites (`G0-1..G0-7`, `GW-01..02`, `SEC-10`, `SYS-01`) | `gateway/cmd/gateway/listeners.go`, `gateway/cmd/gateway/listeners_test.go`, `gateway/internal/budget/`, `api/app/secrets.py`, `storage/postgres/migrations/00018_token_scopes_resolve.sql`, `docs/adr/ADR-001-saml-disposition.md` | `42-01`, `42-02`, `42-03` checked; `42-04` pending human sign-off (`VER-01`) | **Low** (Phase 48 is docs/contracts only; must cite `listeners.go` and `budget/limiter.go` as implemented-uncommitted) |
| **43** | Storage Module S0 (`ST-01..ST-07`) | `docs/adr/ADR-002-storage-module-architecture.md`, `storage/postgres/migrations/00019_storage_module_s0.sql`, `storage/profiles/`, `storage/rules/`, `scripts/validate-storage-profile.py`, `docs/storage-*.md` | Completed on disk; pending `[HUMAN REVIEW]` on `00019_storage_module_s0.sql` | **High (Contract Reuse)** — `universal-profile-pack.v1` must adapt `storage-profile.v1.schema.json` (`zenvora/storage-profile/v1`) |
| **44** | Storage Module S1 (`ST-10..ST-15`) | `collectors/internal/restapi/auth_lifecycle_test.go`, `collectors/internal/sitebuf/`, `collectors/internal/storageprofile/`, `collectors/internal/storageengine/`, `deploy/storage-collector/` | Completed on disk; pending `[HUMAN REVIEW]` on `44-01`/`44-02` | **Medium (Reuse)** — Reuse `sitebuf` (`64 MiB` FIFO) and `storageengine` |
| **45** | Storage Module S2 (`ST-16..ST-19`) | `collectors/internal/storagepacks/hitachicm/`, `collectors/internal/storagerules/`, `scripts/import-oneview.py`, `docs/storage-hitachi-cm-validation.md` | Completed on disk (`hitachi-configuration-manager` kept `experimental`) | **Medium (Reuse)** — Reuse `storagerules` evaluator pattern |
| **46** | Storage Module S3 (`ST-20..ST-25`) | `api/app/routers/storage_sources.py`, `api/app/storage_csv_import.py`, `ui/packages/mfe-connections/src/{storageSourcesApi.ts,tabs/StorageSourcesTab.tsx,components/StorageOnboardingWizard.tsx}` | Completed on disk; pending `[HUMAN REVIEW]` on `api/app/rbac.py` & `storage_sources.py` | **Low** — Onboarding UX already exists |
| **47** | Storage Module S4 (`ST-30..ST-36`) | `api/app/routers/storage_inventory.py`, `ui/packages/mfe-storage/` | Completed on disk (note: `ROADMAP.md:129` notes 1 pre-existing failure in `SaasCompletenessShell.test.tsx`) | **Low** — Storage UI already exists |
| **42–47 (untracked extras)** | JIT & Team RBAC | `api/app/jit.py`, `storage/postgres/migrations/00020_jit_and_team_rbac.sql` | Not listed in Phase 42–47 task lines of `ROADMAP.md` | **Note for Wave 6 (`48-09`)** — Include in migration baseline |
| **48** | Canonical Architecture & Data Contracts | `.planning/phases/48-architecture-data-contracts/` + `docs/architecture/phase-48/` | Active (Wave 1 executing) | **None** — Zero runtime edits |

---

## 4. Stale & Conflicting Planning Statements Reconciliation

| Source Location | Stale / Conflicting Statement | Actual Verified State on Disk |
|---|---|---|
| `AGENTS.md:6` | Says v2.2 "implemented on disk (pending `HK-01` human security review & commit)" | `.planning/ROADMAP.md:8` says v2.2 "committed at `7d963e1`, pending `HK-01` human security review" |
| `AGENTS.md:7` | Says "**Phase 16 in progress**" | `.planning/STATE.md:5-7` says `current_phase: 48` (`planned`); Phases 42–47 exist on disk |
| `AGENTS.md:15` | Lists Postgres migrations "`00001..00006`" | `storage/postgres/migrations/` contains **20** SQL files: `00001_init_core.sql` through `00020_jit_and_team_rbac.sql` |
| `AGENTS.md:17` | Lists 9 `ui/` workspaces (`design-system`, `shell`, `mfe-metrics`, `mfe-hosts`, `mfe-logs`, `mfe-alerts`, `mfe-incidents`, `mfe-topology`, `mfe-admin`) | `ui/packages/` contains **14** directories (also includes `mfe-connections`, `mfe-dashboards`, `mfe-overview`, `mfe-service-health`, `mfe-storage`) |
| `.planning/STATE.md:3-6` | Frontmatter says `milestone: v2.3` while `current_phase: 48` | `.planning/ROADMAP.md:136-140` places Phase 48 under **`v3.0`** |
| `.planning/STATE.md:14-18` | Frontmatter progress says `total_phases: 1`, `completed_phases: 2`, `total_plans: 2`, `completed_plans: 4`, `percent: 100` | Nonsensical counters; Phase 48 has 9 plans (`48-01..48-09`) and Phases 42–47 are on disk |
| `.planning/STATE.md:92` | Refers to Postgres roles `hummingbird_migrator` / `hummingbird_app` | `storage/postgres/migrations/00001_init_core.sql:5,8` creates `zenvora_migrator` / `zenvora_app` |
| `.planning/phases/48-architecture-data-contracts/48-CONTEXT.md:54-57` & `48-RESEARCH.md:18-20` | Cite `proto/hummingbird/ingest/v1/*.proto` | Deleted in working tree; live files are `proto/zenvora/ingest/v1/{events,ingest,logs,metrics}.proto` |
| `.planning/phases/48-architecture-data-contracts/48-RESEARCH.md:11` | States "`89` uncommitted/untracked entries across Phases 42–47" | Live `git status --short` count is **`464`** entries (`382 M`, `55 ??`, `27 D`) due to the `hummingbird` → `zenvora` rename |
| `.planning/phases/48-architecture-data-contracts/48-RESEARCH.md:29` | States `apiVersion: "hummingbird/storage-profile/v1"` | `storage/profiles/schema/storage-profile.v1.schema.json:22` specifies `"const": "zenvora/storage-profile/v1"` |
| `.planning/ROADMAP.md:65-69` | Leaves Phase 25 sub-plans `[ ]` unchecked even though line 63 marks Phase 25 `[x]` completed | Cosmetic checkbox drift |
| `AGENTS.md` / `docs/adr/ADR-002-storage-module-architecture.md:11` | `AGENTS.md` brands the platform **Zenvora**; `ADR-002` and `05`/`06` specs still use **Hummingbird** | Rename is in progress across the dirty tree; Phase 48 docs/contracts use `zenvora` for live disk paths (`proto/zenvora/`, `zenvora/storage-profile/v1`) and note legacy `hummingbird` references |

---

## 5. Verification Notes

- Commands executed (read-only): `git rev-parse HEAD`, `git rev-list --count HEAD`, `git log -n 15 --oneline`, `git status --short` aggregation via PowerShell.
- No tests were executed in Task 1 (documentation baseline task).
- Existing dirty/untracked runtime files remain untouched.

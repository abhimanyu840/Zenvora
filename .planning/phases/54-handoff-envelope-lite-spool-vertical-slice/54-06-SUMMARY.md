---
phase: 54-handoff-envelope-lite-spool-vertical-slice
plan: 06
subsystem: gateway, docs, testing
tags: [stabilization, flows-ingest, lite-profile, readme-audit, verification]
status: complete
requires:
  - phase: 54-05
    provides: Prior Phase 54 verification baseline on commit 8e18c2c
provides:
  - Frozen read-only pre-closeout working-tree snapshot (179 porcelain / 181 -uall)
  - Deterministic structural + secret/IPv4/link audit of all 145 untracked directory README.md contracts plus 20-file stratified sample
  - Disabled unspooled Lite POST /v1/flows in gateway/cmd/gateway/main.go:156 and replaced specs[0] fallback with mountFlowsHandler
  - TestMountFlowsHandlerProfiles route-mounting parity test across ProfileAll, ProfileIngest, ProfilePromWrite, ProfileJSON
  - Authoritative full post-fix verification battery results for Wave 6 (54-07-PLAN.md)
affects:
  - 54-07-PLAN.md
  - docs/validation/stabilization-closeout-report.md
  - .planning/STATE.md
  - .planning/ROADMAP.md
  - .planning/REQUIREMENTS.md
tech-stack:
  added: []
  patterns:
    - Package-private mountFlowsHandler gate matching lcfg.enableOTLP() and specs[i].addr == lcfg.otlpHTTPAddr (zero specs[0] fallback)
key-files:
  created:
    - .planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-06-SUMMARY.md
  modified:
    - gateway/cmd/gateway/main.go
    - gateway/cmd/gateway/listeners_test.go
    - gateway/internal/ingest/flows_handler.go
    - README.md
decisions:
  - "No git commits, pushes, .gitignore edits, or deletions executed per D-54-04 and docs/designs/stabilization-closeout.md"
  - "Unspooled Lite POST /v1/flows mount removed per Q1 / D-54-02; ingest.NewLiteFlowsHandler retained unmounted with comment-only updates"
  - "Flagged collectors/internal/storagepacks/hitachicm/README.md:14 (mock simulator DefaultPassword constant) for Commit 4 triage without printing literal value"
  - "Noted gateway/cmd/gateway/README.md:28 as stale post-Task-2 (still mentions specs[0] fallback; left untouched as untracked README outside Task 2 scope)"
metrics:
  duration: 3m 27s
  started: 2026-12-22T00:26:56Z
  completed: 2026-12-22T00:30:23Z
actuals:
  tokens: 4632
  tasks: 3
  commits: 0
plan_head_before: 8e18c2c97f077fbd9e2dc863d2d236a313df25ae
plan_head_after: 8e18c2c97f077fbd9e2dc863d2d236a313df25ae
---

# Phase 54 Plan 06: Stabilization Closeout Workstreams 2 & 1 Summary

**Read-only pre-closeout snapshot and 145-file `README.md` audit frozen; unspooled Lite `POST /v1/flows` removed and `specs[0]` listener leak replaced by `mountFlowsHandler` in `gateway/cmd/gateway/main.go`; full verification battery passed (`301 passed, 18 warnings` in `api/tests`, `RUFF=0`, `GW_VET=0`, `GW_CMD=0`, `GW_ALL=0`, `STORAGE_WRITER=0`, `CAP=0`, `UI_LINT=0`).**

> **No-Commit Safety Compliance (`D-54-04`):** `commits: 0` is intentional. No `git commit`, `git push`, `git clean`, `git reset`, `git checkout --`, `.gitignore` edit, or file deletion was executed. `HEAD` remains `8e18c2c97f077fbd9e2dc863d2d236a313df25ae`.

## Task 1 — Workstream 2: Read-Only Pre-Closeout Snapshot & 145-File `README.md` Audit

*(Note: `README.md` appears in Task 1's `<files>` solely because Task 2 edits line 11. Zero files were modified or deleted during Task 1.)*

### 1.1 Working-Tree Count Reconciliation

- **Baseline `HEAD`:** `8e18c2c97f077fbd9e2dc863d2d236a313df25ae` (`8e18c2c`)
- **Snapshot reconciliation:**
  - PRD snapshot (`docs/designs/stabilization-closeout.md:29`): `175` porcelain / `177` `-uall`
  - Pre-plan snapshot (before adding `54-06-PLAN.md` & `54-07-PLAN.md`): `177` porcelain / `179` `-uall` (`25` modified tracked + `154` untracked = `145` subdir `README.md` + `9` other)
  - **Live Task 1 entry snapshot (frozen before edits):** `179` porcelain / `181` `-uall` (`25` modified tracked + `156` untracked = `145` subdir `README.md` + `11` non-README untracked; exact delta `+2` = `54-06-PLAN.md` and `54-07-PLAN.md`)
  - **Post-Task-2 snapshot (before writing `54-06-SUMMARY.md`):** `182` porcelain / `184` `-uall` (`+3` newly modified tracked files: `gateway/cmd/gateway/main.go`, `gateway/cmd/gateway/listeners_test.go`, `gateway/internal/ingest/flows_handler.go`; `README.md` was already modified)

**25 Modified Tracked Files (Task 1 entry):**
- `.planning/REQUIREMENTS.md`
- `.planning/ROADMAP.md`
- `.planning/STATE.md`
- `.planning/phases/41-saas-grade-completeness/41-VERIFICATION.md`
- `.planning/phases/51-high-frequency-network-telemetry-netflow-ipfix-sflow-collect/51-VERIFICATION.md`
- `.planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-CONTEXT.md`
- `.planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-UAT.md`
- `AGENTS.md`
- `README.md`
- `api/app/routers/flows.py`
- `api/app/routers/topology.py`
- `api/tests/test_alerts.py`
- `api/tests/test_dashboards_u13.py`
- `api/tests/test_flows.py`
- `api/tests/test_incidents_u9.py`
- `api/tests/test_topology.py`
- `gateway/internal/ingest/dlq.go`
- `gateway/internal/ingest/dlq_test.go`
- `gateway/internal/jsoningest/handler.go`
- `gateway/internal/jsoningest/handler_test.go`
- `gateway/internal/sink/parity_test.go`
- `scripts/verify-vertical-slice.ps1`
- `storage/writer/writer.go`
- `ui/packages/mfe-hosts/src/HostDetailView.tsx`
- `ui/packages/shell/src/AppShell.test.tsx`

**11 Non-README Untracked Files (Task 1 entry):**
- `.planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-06-PLAN.md`
- `.planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-07-PLAN.md`
- `.planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-DISCUSSION-LOG.md`
- `.planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-VERIFICATION.md`
- `docs/designs/stabilization-closeout.md`
- `docs/validation/engineering-stabilization-report.md`
- `docs/validation/project-status-detailed.md`
- `docs/validation/real-server-validation-register.md`
- `storage/postgres/migrations/00027_entity_relationships_provenance.sql`
- `storage/writer/writer_idemp_test.go`
- `test-results/.last-run.json`

### 1.2 Deterministic Audit — All 145 Untracked Directory `README.md` Contracts

Distribution across 12 top-level directories (`TOTAL_READMES=145`, exact match):
`ui: 56`, `collectors: 24`, `gateway: 14`, `agent: 12`, `storage: 9`, `proto: 9`, `connectors: 8`, `api: 5`, `ai: 4`, `deploy: 2`, `mapper: 1`, `scripts: 1`.

| Check | Result |
|---|---|
| Total bytes | `516511` (min `294`, max `19251`, avg `3562`) |
| Empty (`Length == 0`) | `0` |
| Strict UTF-8 decode failures | `0` |
| Missing Markdown heading (`^#{1,6}\s+\S+`) | `0` |
| Missing contract/summary keyword (`Interface\|Invariants\|Side Effects\|Purpose\|Overview\|Summary\|Modules\|Files\|Contracts`) | `0` |
| Exact 3 leaf headings (`## Interface`, `## Invariants`, `## Side Effects`) | `103/145` (remaining `42/145` are parent/index directory READMEs with `## Overview` + `## Subdirectories & Boundaries`) |
| Relative Markdown links checked (fenced code stripped) | `555` checked, `0` skipped, **`0` broken** |
| Secret/credential regex flags | **`1`** (`collectors/internal/storagepacks/hitachicm/README.md:14` `[pattern=Password]`) |
| Private IPv4 regex flags (excl. `127.0.0.1`, `0.0.0.0`, RFC 5737) | **`0`** |

### 1.3 Stratified 20-File Sample Across All 12 Top-Level Directories

| # | Top-Level Dir | Sampled File | Inspection Result |
|---|---|---|---|
| 1 | `agent` (12) | `agent/crates/agent-buffer/README.md` | OK (index README, 9 lines) |
| 2 | `agent` (12) | `agent/crates/agent-metrics/README.md` | OK (index README, 9 lines) |
| 3 | `ai` (4) | `ai/correlation/README.md` | OK (54 lines; exact 3 sections) |
| 4 | `api` (5) | `api/app/promql/README.md` | OK (42 lines; exact 3 sections) |
| 5 | `api` (5) | `api/app/routers/README.md` | OK (149 lines; exact 3 sections; lists known gaps incl. `audit.emit`) |
| 6 | `collectors` (24) | `collectors/cmd/collectors/README.md` | OK (59 lines; exact 3 sections; notes `netflow` JSON in protobuf `sitebuf`) |
| 7 | `collectors` (24) | `collectors/internal/snmptrap/README.md` | OK (36 lines; exact 3 sections) |
| 8 | `connectors` (8) | `connectors/canonical/README.md` | OK (46 lines; exact 3 sections) |
| 9 | `connectors` (8) | `connectors/manifests/README.md` | OK (52 lines; exact 3 sections) |
| 10 | `deploy` (2) | `deploy/airgap/README.md` | OK (46 lines; exact 3 sections) |
| 11 | `gateway` (14) | `gateway/cmd/gateway/README.md` | **Note (stale post-Task-2):** line 28 still describes `specs[0]` fallback |
| 12 | `gateway` (14) | `gateway/internal/jsoningest/README.md` | OK (40 lines; exact 3 sections) |
| 13 | `mapper` (1) | `mapper/README.md` | OK (45 lines; exact 3 sections) |
| 14 | `proto` (9) | `proto/gen/go/README.md` | OK (index README, 18 lines) |
| 15 | `proto` (9) | `proto/gen/README.md` | OK (index README, 9 lines) |
| 16 | `scripts` (1) | `scripts/README.md` | OK (82 lines; exact 3 sections) |
| 17 | `storage` (9) | `storage/clickhouse/migrations/README.md` | OK (35 lines; exact 3 sections) |
| 18 | `storage` (9) | `storage/cmd/writer/README.md` | OK (54 lines; exact 3 sections) |
| 19 | `ui` (56) | `ui/packages/design-system/README.md` | OK (index README, 10 lines) |
| 20 | `ui` (56) | `ui/packages/mfe-service-health/README.md` | OK (index README, 11 lines) |

### 1.4 Flagged Outliers for Commit 4 Triage (Plan `54-07`)

1. **`collectors/internal/storagepacks/hitachicm/README.md:14`** — Triggered secret regex (`[pattern=Password]`). Verified to document `DefaultPassword` constant of the in-process `httptest` mock simulator (`simulator.go`), not a live credential; literal value omitted here. Route to triage decision in `54-07` (`Commit 4` exclusion vs. benign mock doc note).
2. **`gateway/cmd/gateway/README.md:28`** — Became stale after Task 2 removed the `specs[0]` fallback in `gateway/cmd/gateway/main.go`. Left untouched in Plan `54-06` (outside Task 2 `<files>`); flag for update before/with `Commit 4`.

### 1.5 Read-Only Check of `test-results/.last-run.json`

- **Exists:** `true` (untouched)
- **Size:** `45` bytes
- **Contents:**
```json
{
  "status": "failed",
  "failedTests": []
}
```

### 1.6 Six Cross-Subsystem Follow-Ups Extracted Verbatim from `README.md:44`

1. `audit.emit(...)` called in `api/app/routers/autodiscovery.py` and `profile_packs.py` vs. `async def log(...)`
2. `netflow` JSON written to protobuf `sitebuf` in `collectors/cmd/collectors`
3. `tenant_id` UUID validation asymmetry in `storage/writer`
4. reversed args in `ui/packages/mfe-admin/src/sections/DataPrivacySection.tsx` calling `deleteTenantData`
5. missing `react-router` direct dep in `ui/packages/mfe-incidents/package.json`
6. `00017` migration lacking `-- +goose Down`

---

## Task 2 — Workstream 1: Disable Unspooled Lite `POST /v1/flows` & Fix `specs[0]` Leak

### Changes Applied

1. **[`gateway/cmd/gateway/main.go`](../../../../gateway/cmd/gateway/main.go):**
   - Removed `flowsHandler = ingest.NewLiteFlowsHandler(writer.NewFlowsWriter(writer.NewClickHouseFlowInserter(chConn)))` (old line `156`) inside `if backend == "lite" || backend == "none"`, leaving `BatchWriter`, `TracesWriter`, and the `s.(ingest.FlowProducer)` type assertion intact. Added comment: `// Unspooled Lite /v1/flows mount removed per Q1.`
   - Replaced inline blind `specs[0]` fallback (old lines `354-363`) with package-private `mountFlowsHandler(lcfg listenerConfig, specs []httpListenerSpec, flowsHandler *ingest.FlowsHandler)` that returns immediately when `flowsHandler == nil || !lcfg.enableOTLP()` and registers `POST /v1/flows` **only** on the spec where `specs[i].addr == lcfg.otlpHTTPAddr`.
2. **[`gateway/internal/ingest/flows_handler.go`](../../../../gateway/internal/ingest/flows_handler.go):**
   - Comment-only edits at lines `73`, `79-80`, `98`, and `210-211` marking `FlowWriter` / `NewLiteFlowsHandler` as retained unmounted library helpers pending future WAL-backed Lite flow support; zero executable statements altered.
3. **[`README.md`](../../../../README.md):**
   - Updated line `11` (`Ingestion Gateway` table row) to state: ``OTLP HTTP / PromRW / Universal JSON / Kafka-backed `POST /v1/flows` (`:4318`; disabled in `lite`/`none`)``.
4. **[`gateway/cmd/gateway/listeners_test.go`](../../../../gateway/cmd/gateway/listeners_test.go):**
   - Added `TestMountFlowsHandlerProfiles` covering `ProfileAll` (combined + split overrides), `ProfileIngest` (combined + split overrides with non-nil `otlpSrv`), `ProfilePromWrite` (default + override addr), and `ProfileJSON` (default + override addr) — `16` subtests verifying exact `404` when `flowsHandler == nil`, exact `404` on `ProfilePromWrite`/`ProfileJSON` when `flowsHandler != nil` (zero `specs[0]` leak), and exact `401` (with non-nil `DualAuthenticator`) exclusively on `lcfg.otlpHTTPAddr` when OTLP is enabled (and `404` on non-OTLP split listeners).

### Task 2 Gate Checks

- `MAIN_LITE=0` (0 non-comment `NewLiteFlowsHandler` hits in `gateway/cmd/gateway/main.go`)
- `MAIN_FALLBACK=0` (0 `target := 0` hits in `gateway/cmd/gateway/main.go`)
- `TEST_CALLS=7` (all `7` `NewLiteFlowsHandler` call sites preserved in `gateway/internal/ingest/flows_handler_test.go`)
- `STRICT_FORBIDDEN_DIFF_LINES=0` (`gateway/cmd/gateway/listeners.go`, `storage/cmd/writer/main.go`, `.gitignore`, `api/tests/test_workspace_status_u15.py` untouched)
- `go vet ./...` (`gateway`): exit `0`
- `go test -v -count=1 -run TestMountFlowsHandlerProfiles ./cmd/gateway/...`: exit `0`, `PASS` (`16/16` subtests, `0.373s`)
- Python raw Go source-text reads added: `0`

---

## Task 3 — Authoritative Post-Fix Verification Battery

All commands executed from Windows PowerShell 5.1 on `2026-12-22`.

| Suite | Command | Exit Code | Result / Counts | Duration |
|---|---|---|---|---|
| Full Python API (`32` `.py` files) | `$env:PYTHONPATH = ".;api"; api\.venv\Scripts\python.exe -m pytest api\tests -q --tb=short -o faulthandler_timeout=30` | `0` (`API_EXIT=0`) | **`301 passed, 18 warnings`** (`0` failed, `0` skipped) | `104.93s` pytest (`107.79s` wall) |
| Python Lint | `api\.venv\Scripts\ruff.exe check api connectors ai` | `0` (`RUFF_EXIT=0`) | `All checks passed!` | `0.27s` |
| Go Gateway Vet | `Push-Location gateway; go vet ./...; Pop-Location` | `0` (`GW_VET=0`) | Clean | `2.31s` |
| Go Gateway `cmd/gateway` | `Push-Location gateway; go test -v -count=1 ./cmd/gateway/...; Pop-Location` | `0` (`GW_CMD=0`) | `PASS` — `14` top-level tests (incl. `16` subtests of `TestMountFlowsHandlerProfiles`) | `0.358s` pkg (`6.43s` wall) |
| Go Gateway All | `Push-Location gateway; go test -count=1 ./...; Pop-Location` | `0` (`GW_ALL=0`) | `10` test packages `ok` (`cmd/gateway`, `auth`, `budget`, `config`, `ingest`, `jsoningest`, `live`, `otlp`, `promwrite`, `sink`); `cmd/pki` `[no test files]` | `17.42s` |
| Storage Writer (`-short`) | `Push-Location storage; go test -short -count=1 ./writer/...; Pop-Location` | `0` (`STORAGE_WRITER=0`) | `ok github.com/abhimanyu840/Zenvora/storage/writer` | `0.363s` pkg (`19.46s` wall) |
| API Profile Capabilities | `$env:PYTHONPATH = ".;api"; api\.venv\Scripts\python.exe -m pytest api\tests\test_workspace_status_u15.py -q` | `0` (`CAP_EXIT=0`) | `25 passed, 2 warnings` (zero raw Go source-text reads) | `7.95s` pytest (`10.39s` wall) |
| UI Lint | `npm --prefix ui run lint` | `0` (`UI_LINT_EXIT=0`) | `tsc --noEmit` + `i18n content lint passed` | `44.01s` |

### `NOT RUN` Platform-Unavailable Checks

- `go test -race` (Linux/CGO toolchain unavailable on this Windows host)
- `buf lint` / `buf breaking` / `buf generate`
- `helm lint` / `helm template`
- Linux `musl` / ARM64 packaging
- Windows WiX MSI packaging
- Live vendor sandboxes (ServiceNow / Dynatrace / ManageEngine)
- Multi-node cluster install / soak benchmarks

### Warnings Summary (`api/tests`, 18 warnings)

- `1` `DeprecationWarning` (`opentelemetry._logs` deprecated in FastAPI telemetry import)
- `1` `StarletteDeprecationWarning` (`httpx` with `starlette.testclient`)
- `16` `StarletteDeprecationWarning` (`HTTP_422_UNPROCESSABLE_ENTITY` deprecated in favor of `HTTP_422_UNPROCESSABLE_CONTENT` across `test_admin_u12.py`, `test_alerts.py`, `test_enterprise_security.py`, `test_reconciliation.py`, `test_storage_sources_rbac.py`, `test_telemetry_profiles.py`, `test_topology.py`, `test_incidents_u9.py`)

## Deviations from Plan

None — Tasks 1, 2, and 3 executed exactly as written with zero regressions and zero edits to forbidden files.

## Known Stubs

None introduced by this plan.

## Self-Check: PASSED

- **Files verified:** `gateway/cmd/gateway/main.go`, `gateway/cmd/gateway/listeners_test.go`, `gateway/internal/ingest/flows_handler.go`, `README.md`, and `.planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-06-SUMMARY.md` exist on disk.
- **Forbidden files untouched:** `STRICT_FORBIDDEN_DIFF_LINES=0` for `gateway/cmd/gateway/listeners.go`, `storage/cmd/writer/main.go`, `.gitignore`, and `api/tests/test_workspace_status_u15.py`.
- **`test-results/.last-run.json` intact:** `45` bytes, untouched.
- **Commits:** `0` commits created (`HEAD` unchanged at `8e18c2c97f077fbd9e2dc863d2d236a313df25ae`) per `D-54-04`.
- **Gate status for Plan `54-07`:** `API_EXIT=0`, `RUFF_EXIT=0`, `GW_VET=0`, `GW_CMD=0`, `GW_ALL=0`, `STORAGE_WRITER=0`, `CAP_EXIT=0`, `UI_LINT_EXIT=0` — all green; Plan `54-07` may set `STATE.md` `status` to `stabilization_closeout_complete` once reconciliation completes.

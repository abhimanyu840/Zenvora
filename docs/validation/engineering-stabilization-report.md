# Zenvora Engineering Fix & Stabilization Report

**Date:** 2026-12-21  
**Spec Executed:** `ai-workspace/prompts/specs/08-ZENVORA-ENGINEERING-FIX-AND-STABILIZATION.md`  
**Branch / Baseline HEAD:** `main` / `8e18c2c97f077fbd9e2dc863d2d236a313df25ae` (2 commits ahead of report baseline `a083a00`)  
**Working Tree:** For authoritative live working-tree counts, added/modified file lists, and the mutually exclusive `5`-bucket commit split, see [stabilization-closeout-report.md](stabilization-closeout-report.md) (single source of truth). Additional validation docs created during/after this pass:
- `storage/postgres/migrations/00027_entity_relationships_provenance.sql`
- `storage/writer/writer_idemp_test.go`
- `docs/validation/real-server-validation-register.md`
- `docs/validation/engineering-stabilization-report.md`
- `docs/validation/project-status-detailed.md`
- `docs/validation/stabilization-closeout-report.md`
- Pre-existing untracked `test-results/.last-run.json` (Playwright artifact, preserved as `Excluded`) and root `agent-buffer*.db*` files (gitignored SQLite files from Dec 13–14, preserved — not deleted).
*(Note: `.planning/phases/54-handoff-envelope-lite-spool-vertical-slice/54-{UAT,VERIFICATION}.md` were updated/created on disk; `.planning/phases/` is tracked normally in git — see `stabilization-closeout-report.md` for exact classification.)*

## Environment & Toolchain Versions

| Component | Version / Detail |
|---|---|
| OS / Architecture | Windows 11 (`windows/amd64`, PowerShell 5.1) |
| Go | `go1.26.1 windows/amd64` |
| Rust / Cargo | `rustc 1.94.0` / `cargo 1.94.0` |
| Python | `3.11.9` (`api\.venv\Scripts\python.exe` + system `python`) |
| Node / npm | `v24.22.1` / `11.19.1` |
| Ruff | `0.15.20` |
| Podman | `6.2.0` |
| `buf` / `protoc` / `helm` | Not installed locally (`NOT RUN` — deferred to Linux/CI) |

---

## Work Package Status (`ZV-FIX-01..07`)

| ID | Work Package | Status | Outcome |
|---|---|---|---|
| `ZV-FIX-01` | Close repository Phase 54 UAT (tests 3–8 + `54-VERIFICATION.md`) | `PASS` (local automated); human reviews `DEFERRED_TO_REAL_SERVER_VALIDATION` | Replaced unsafe `ReplayOptions.DryRun` with opt-in `Execute bool`; fixed `verify-vertical-slice.ps1`; verified live `standard` and `lite` vertical slices; closed `lite` `flows_ingest` via Q1 / `D-54-02` (Plan `54-06` removed unspooled Lite `POST /v1/flows` at `gateway/cmd/gateway/main.go:156`); updated `54-UAT.md` and `54-VERIFICATION.md`. |
| `ZV-FIX-02` | Fix Python API Ruff & stabilize API tests (resolve hang) | `PASS` | `ruff check api connectors ai` exited `0`. Resolved all **3** reproducible `psycopg.connect` test hangs (`test_alerts.py:392`, `test_dashboards_u13.py:1579`, `test_incidents_u9.py:562`). During follow-up audit-fix verification on `8e18c2c`, fixed 3 production bugs in `api/app/routers/flows.py` (`require_permission("admin:write")` → `require_role("admin")`, `settings.postgres_dsn` → `settings.pg_app_dsn`, unawaited/wrong-kwargs `audit.log` → `await audit.log(...)`) and verified `require_permission` usage across `api/app` (`checked=174 bad=0`). Authoritative full post-fix `api/tests/` run is recorded in [stabilization-closeout-report.md](stabilization-closeout-report.md) (all green, exit `0`). |
| `ZV-FIX-03` | Verify Go, protobuf, and UI regressions | `PARTIAL` (`buf`/Linux `-race` `NOT RUN`) | All 4 Go modules passed on `8e18c2c` (`gateway`, `collectors`, `mapper`, `storage` — all `exit 0`); post-Q1 gateway & writer reruns are recorded in [stabilization-closeout-report.md](stabilization-closeout-report.md). `flows.pb.go` confirmed tracked since `a083a00`; `buf lint`/`generate` not installed on Windows. UI: removed 2 duplicate `<TagEditorBar>` + `<ActivityFeedPanel>` blocks from `HostDetailView.tsx` (`overview` tab); `npm run lint` passed (`exit 0`), `npm run build` passed (`exit 0`). Earlier Windows parallel `vitest` run timed out on 5 heavy jsdom files due to default `5000ms`/`1000ms` worker contention; re-running those 5 files with `--no-file-parallelism` passed `5/5` (`61/61`). See [stabilization-closeout-report.md](stabilization-closeout-report.md) for authoritative totals. |
| `ZV-FIX-04` | Data-integrity & topology defects | `PASS` | (04.1) Validated & propagated HTTP `Idempotency-Key` in `gateway/internal/jsoningest/handler.go`. (04.2) Added bounded FIFO ring (`maxSeenIdempEntries=100_000`) + deadlock-free `inFlightIdemp` coordination in `storage/writer/writer.go`; updated `parity_test.go` to expect `2` samples (not `4`) on replay; confirmed **1 row/run** in live ClickHouse across both `standard` and `lite`. (04.3) Added forward-only migration `00027_entity_relationships_provenance.sql` (nullable provenance, `FORCE ROW LEVEL SECURITY`, applied `pg_version=27`); updated `topology.py` to `LEFT JOIN freshness_states` and return `"unknown"` instead of fabricating `"fresh"`. (04.4) Benchmarked `seenSeries` at 100k/500k/1M — flat memory (`11.14–11.18 MB`), so `maxSeenSeriesEntries=100_000` retained without speculative redesign. |
| `ZV-FIX-05` | Local runtime & deployment verification (`standard` & `lite`) | `PASS` (local Podman Compose) | All 5 containers healthy (`kafka`, `clickhouse`, `postgres`, `valkey`, `seaweedfs`). PG migrated to `v27`, CH at `v4`, double-seed idempotent, `storage/` integration RLS/rollup tests passed. Fixed `verify-vertical-slice.ps1` (`PYTHONPATH` for `uvicorn` + temp `.py` file for PowerShell 5.1 quoting). `standard` (`STANDARD_EXIT=0`) and `lite` (`LITE_EXIT=0`) both passed end-to-end with Rust footprint gate (`2.82 MB` binary, `7.96–7.98 MB` idle WorkingSet64) and `ui npm run build`. |
| `ZV-FIX-06` | Documentation & repository consistency | `PASS` | Updated `AGENTS.md` (removed stale `85e4df2`/`00001..00006` claims, added explicit human-review deferral policy), `STATE.md`, `ROADMAP.md`, `REQUIREMENTS.md` (fixed Hummingbird title/path refs). Corrected `51-VERIFICATION.md` header contradiction (`Approved` → `DEFERRED_TO_REAL_SERVER_VALIDATION`). Preserved `wip/stabilize-v2.3` (1 commit `2064812`, `0` commits ahead of `main` — already merged/superseded), `test-results/`, and `agent-buffer*.db*`. |
| `ZV-FIX-07` | Real-server validation register | `PASS` | Created `docs/validation/real-server-validation-register.md` covering all 9 required items with classifications and `DEFERRED_TO_REAL_SERVER_VALIDATION` status (zero sign-offs claimed). |

---

## Key Surface Status

| Surface | Status | Evidence |
|---|---|---|
| DLQ redaction & safe replay | `PASS` (automated); human review deferred | `ReplayOptions.Execute` (`bool`, zero-value `false` = dry-run); `gateway/internal/ingest/dlq_test.go` passed |
| Lite spool & outage replay | `PASS` | `gateway/internal/sink/...` passed; live `lite` vertical slice `LITE_EXIT=0` |
| Flows API & dual-mode handler | `PASS` | `gateway/internal/ingest/flows_handler_test.go` (`exit 0`); fixed 3 bugs in `api/app/routers/flows.py` (`pg_app_dsn`, `require_role("admin")`, `await audit.log(...)`); `api/tests/test_flows.py` (`9 passed in 13.06s`, `exit 0`) |
| Profile capability parity | `PASS` (closed via Q1 / `D-54-02`) | `api/app/config.py:40` reports `flows_ingest: False` in `lite`, and Plan `54-06` removed the unspooled `NewLiteFlowsHandler` mount at `gateway/cmd/gateway/main.go:156` and replaced the `specs[0]` fallback with `mountFlowsHandler` (`TestMountFlowsHandlerProfiles` `16/16` subtests pass). See [stabilization-closeout-report.md](stabilization-closeout-report.md). |
| Topology provenance & freshness | `PASS` (automated); human review deferred | Migration `00027` applied (`pg_version=27`); `topology.py` returns `"unknown"` on missing evidence; `test_topology.py` passed |
| Ruff (`api`, `connectors`, `ai`) | `PASS` | `All checks passed!` (`exit 0`) |
| API pytest hang | `PASS` | Fixed 3 `psycopg.connect` hangs and 3 bugs in `api/app/routers/flows.py`; authoritative full post-fix `api/tests/` result recorded in [stabilization-closeout-report.md](stabilization-closeout-report.md) (`exit 0`) |
| Go suites (`gateway`, `collectors`, `mapper`, `storage`) | `PASS` (Windows; `-race` deferred to Linux) | All 4 modules `exit 0` with live Podman ClickHouse + Postgres |
| Protobuf (`buf lint`/`generate`) | `NOT RUN` | `buf`/`protoc` not installed locally; `flows.pb.go` already tracked at `a083a00` |
| UI (`npm test`, `npm run lint`, `npm run build`) | `PASS` | `35/40` files passed in parallel run (`5` files hit default `5000ms`/`1000ms` timeouts), and those `5/5` files (`61/61` tests) passed with `--no-file-parallelism` (`exit 0`); `tsc --noEmit` + i18n lint (`exit 0`), Vite build (`exit 0`) |
| Idempotency propagation & sample dedup | `PASS` | `jsoningest` unit tests + `writer_idemp_test.go` + `parity_test.go` + live ClickHouse verification (**1 row per run** on duplicate `Idempotency-Key` replay) |
| Migrations & seed idempotency | `PASS` | PG `00001..00027` (`pg_version=27`), CH `00001..00004` (`ch_version=4`), `migrate seed` twice `exit 0` |
| Standard & Lite local vertical slices | `PASS` | `STANDARD_EXIT=0` (`737` CH samples), `LITE_EXIT=0` (`255` CH samples), footprint gate `2.82 MB` / `7.96–7.98 MB` |

---

## Exact Commands & Key Outputs

```text
# Ruff
ruff check api connectors ai
-> All checks passed! (exit 0)

# Python suites (authoritative post-fix api/tests result is in docs/validation/stabilization-closeout-report.md)
# See stabilization-closeout-report.md Section 3 for Plan 54-06 full api/tests/ output, exit code, and duration.

PYTHONPATH=".;api" api\.venv\Scripts\python.exe -m pytest connectors/tests ai/tests -q
-> 61 passed in 5.56s (exit 0)

python -m pytest tests/contracts/test_phase48_conformance.py tests/contracts/test_vendor_contracts.py -q
-> 61 passed in 1.50s (exit 0)

PYTHONPATH=".;api" api\.venv\Scripts\python.exe -m pytest tests/api/pytest/test_rbac_matrix_api.py -k test_no_endpoint_missing_auth_dependency -q
-> 1 passed, 48 deselected, 1 warning in 1.63s (exit 0)

# Go suites & benchmark
gateway:    go test -count=1 ./...  -> exit 0 (re-run on ingest/jsoningest/sink after edits -> exit 0)
collectors: go test -count=1 ./...  -> exit 0
mapper:     go test -count=1 ./...  -> exit 0
storage:    go run ./cmd/migrate up -> PG v27, CH v4 (exit 0)
            go run ./cmd/migrate seed (x2) -> exit 0
            go test -count=1 ./...  -> exit 0 (clickhouse 0.671s, cmd/writer 0.229s, postgres 0.847s, writer 0.225s)

go test -run=^$ -bench=BenchmarkBatchWriterSeenSeriesCardinality -benchtime=1x ./writer/...
-> series_100000:  11.86 ms/op  11135992 B/op  538 allocs/op
-> series_500000:  36.21 ms/op  11135992 B/op  538 allocs/op
-> series_1000000: 77.13 ms/op  11175224 B/op  543 allocs/op

# UI (Windows parallel vitest hits default 5000ms/1000ms contention on 5 heavy jsdom files; see stabilization-closeout-report.md)
ui: npm run lint  -> i18n content lint passed (exit 0)
ui: npm run build -> built in 11.91s (exit 0)

# Live vertical slices (Podman Compose)
.\scripts\verify-vertical-slice.ps1 -Profile standard -IncludeConnectorSlice -> STANDARD_EXIT=0
  (737 CH samples, 49 query pts, 401 auth isolation, SSE event: sample, 2.82 MB bin, 7.96 MB idle RSS)
.\scripts\verify-vertical-slice.ps1 -Profile lite -IncludeConnectorSlice     -> LITE_EXIT=0
  (255 CH samples, 18 query pts, kafka_streaming=False, local_wal_spool=True, SSE event: sample, 2.82 MB bin, 7.98 MB idle RSS)

# Live ClickHouse dedup verification (no ReplacingMergeTree fanout)
SELECT timestamp, value FROM metrics_samples WHERE series_id IN (SELECT DISTINCT series_id FROM metrics_series WHERE host_id = 'agentless-target-01') ORDER BY timestamp DESC LIMIT 12;
-> 4 rows total (1 row per run across 4 runs that each POSTed twice with the same Idempotency-Key)
```

---

## Documented Limitations & Follow-Ups

1. **Platform-dependent CI checks not run on Windows:** `go test -race`, `buf lint` / `buf breaking` / `buf generate`, `helm lint` / `helm template`, Linux Rust packaging (`musl`/ARM64 `.deb`/`.rpm`), and Windows WiX v4 MSI build.
2. **Real-server & external validation deferred:** See [real-server-validation-register.md](real-server-validation-register.md). **No `[HUMAN REVIEW]` gate is marked approved or completed.**
3. **Minor pre-existing UI observations (non-blocking):** Duplicate `<TagEditorBar>` + `<ActivityFeedPanel>` blocks in `ui/packages/mfe-hosts/src/HostDetailView.tsx` (`overview` tab) have been **removed** (single block retained; `demoEntries` is optional). Leftover broken junctions under `ui/node_modules/@hummingbird/*` can be cleared on the next clean `npm ci`. `vitest` default parallel worker contention on Windows causes `5000ms`/`1000ms` timeouts on 5 heavy jsdom files; `--no-file-parallelism` passes `5/5` (`61/61`).
4. **`lite` `flows_ingest` alignment (CLOSED via Q1 / `D-54-02`, 2026-12-22):** Plan `54-06` removed the unspooled `NewLiteFlowsHandler` mount at `gateway/cmd/gateway/main.go:156` and replaced the `specs[0]` fallback with `mountFlowsHandler`, matching `api/app/config.py:40` (`flows_ingest: False`). `ingest.NewLiteFlowsHandler` remains retained unmounted in `gateway/internal/ingest/flows_handler.go`. For `standard`/`distributed`, `storage/cmd/writer/main.go:39-43` (`ZENVORA_FLOWS_ENABLED=false` default) is tracked as an out-of-scope follow-up in [stabilization-closeout-report.md](stabilization-closeout-report.md) (see also [project-status-detailed.md](project-status-detailed.md)).
5. **Dev DB topology seed:** Step 10c of `verify-vertical-slice.ps1` reports `topology nodes=0, freshness items=0` against the bare dev DB (covered by unit/contract tests).
6. **Future architecture backlog unchanged:** Phases 55–57 remain unexecuted on disk.

---

## Final Decision

**`READY_WITH_DOCUMENTED_LIMITATIONS`**

Local code, unit/contract/integration tests, migrations (`PG v27`, `CH v4`), UI build/tests, data-integrity idempotency, topology provenance/freshness, and live Podman Compose `standard` + `lite` vertical slices all pass. Platform-specific CI gates (`-race`, `buf`, `helm`, Linux/MSI packaging), live vendor sandboxes, HA/scale/soak benchmarks, and all `[HUMAN REVIEW]` sign-offs remain explicitly deferred in [real-server-validation-register.md](real-server-validation-register.md).

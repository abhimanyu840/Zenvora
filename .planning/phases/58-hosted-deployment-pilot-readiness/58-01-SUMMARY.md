# Phase 58 Plan `58-01` Summary — Pre-Entry Gate 0 (`P58-G0`)

* **Date:** 2026-12-24
* **Baseline Commit:** `06ef7ba` (`06ef7bab6c5b0ba1b784afdbec28da7e9c2578c0`, `main`)
* **Gate 0 Verdict:** `PARTIAL` (`S1=PASS`, `S6=EXCEPTION_PENDING_PACKAGE_APPROVAL`, `S8=FAIL` — 1/264 Newman latency assertion)
* **Git State:** Uncommitted (per dispatch instruction; no commit created)

## Changes Made

1. **`docs/validation/real-server-validation-register.md` (updated)**
   - Updated `Baseline HEAD` from `8e18c2c` to `06ef7ba` (`06ef7bab6c5b0ba1b784afdbec28da7e9c2578c0`).
   - Added migration count note correcting `27` → `28` PostgreSQL migrations (`00001..00028`, ending at `00028_grant_goose_db_version_select.sql`).
   - Added `Phase 58 Lite Classification` column (`HOSTED_LITE_BLOCKER` vs `DEFERRED_NON_BLOCKER`).
   - Split row `#2` into `#2a` (`Single-node live.Hub + bearer authentication`, `HOSTED_LITE_BLOCKER`) and `#2b` (`Multi-pod Valkey relay / 500+ SSE / OTLP trace path`, `DEFERRED_NON_BLOCKER`).
   - Classified all existing rows (`#1`, `#2a`, `#3a`, `#3b`, `#4`, `#6` = `HOSTED_LITE_BLOCKER`; `#2b`, `#3c`, `#3d`, `#3e`, `#5`, `#7`, `#8`, `#9` = `DEFERRED_NON_BLOCKER`).
   - Merged all 6 Phase 55 `[HUMAN REVIEW]` / deferred items from `.planning/phases/55-site-collector-wan-edge-fenced-ha/55-VERIFICATION.md` as rows `10a..10f` covering `T-55-01, T-55-02, T-55-03, T-55-06, T-55-08, T-55-09, T-55-10`, Linux `go test -race`, `zenvora-site-collector.service` systemd validation, `linux/arm64` runtime execution, multi-node split-brain HA failover (`InMemoryLeaseStore`), and live WAN outage soak (`sitebuf`).
   - Preserved `DEFERRED_TO_REAL_SERVER_VALIDATION` and `[HUMAN REVIEW]` markers on every deferred row (zero approvals forged).
   - Added `## Gate 0 Status (Phase 58 Pre-Entry)` documenting `S1`/`S6`/`S8` exact results, `OQ-1..OQ-4` status, and linking `docs/validation/phase-58-blocker-remediation-report.md` (`B-1..B-5`).

2. **`.planning/STATE.md` (updated)**
   - Reconciled `state_head` and `Baseline HEAD` from `e4cd2d8` to `06ef7bab6c5b0ba1b784afdbec28da7e9c2578c0` (`06ef7ba`).
   - Recorded Phase 58 Plan `58-01` Gate 0 status (`partial`) and `OQ-1..OQ-4` as `DEFERRED_TO_REAL_SERVER_VALIDATION`.
   - Preserved historical shipped decisions and deferred human-review flags verbatim.

3. **`.planning/phases/58-hosted-deployment-pilot-readiness/58-01-SUMMARY.md` (created)**

## Gate 0 Verification Outcomes

| Check | Command | Exit | Duration | Verdict | Detail |
|---|---|---|---|---|---|
| `S1` | `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify-vertical-slice.ps1` | `0` | `117168 ms` | `PASS` | Podman `standard` healthy; PG `28`, CH `4`; CH `metrics_samples=966`; auth `401` on spoofed `X-Tenant-ID`; `/query` `9` points; idempotency replay `202/202`; SSE `: connected \| event: sample`; agent footprint `2.82 MB <= 7.00 MB` binary / `7.97 MB <= 10.00 MB` idle RSS; UI build `1440` modules (`13.97s`). |
| `S6` | `api\.venv\Scripts\python.exe -m pytest tests\contracts\test_phase48_conformance.py -q` | N/A | N/A | `EXCEPTION_PENDING_PACKAGE_APPROVAL` | `jsonschema` is not installed in `api/.venv` (`jsonschema= False yaml= True`). Pinned in `api/requirements-dev.txt:4` (`jsonschema>=4.23.0`); no package installed without explicit user approval. |
| `S8` | `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify-api-e2e.ps1` | `1` | `124477 ms` | `FAIL` | No 180s hang. Pytest: `95 passed, 2 warnings in 36.91s`. Newman: `67` requests (`0` failed), `264` assertions (`1` failed): `Response time is below 500ms (expected 661 to be below 500)` on `"03 Hosts / Agents / Fleet / List Hosts (Tenant A)"` (avg `83ms`, min `1ms`, max `661ms`). |

## Open Blockers & Deferred Items

- **`S6` (`jsonschema>=4.23.0`):** Pending explicit user approval to install into `api/.venv`.
- **`S8` (Newman latency assertion):** `List Hosts (Tenant A)` returned `661ms` against `<500ms` threshold (all 95 pytest tests and 67/67 HTTP requests succeeded).
- **`OQ-1..OQ-4`:** All recorded as `DEFERRED_TO_REAL_SERVER_VALIDATION` awaiting target Linux VM provisioning, browser TLS choice, Stage 2b switch access, and named human security reviewer.
- **Human/Security Reviews:** All `HOSTED_LITE_BLOCKER` items (`#1`, `#2a`, `#3a`, `#3b`, `#4`, `#6`, `10a`, `10c`, `10f`) remain `DEFERRED_TO_REAL_SERVER_VALIDATION`.

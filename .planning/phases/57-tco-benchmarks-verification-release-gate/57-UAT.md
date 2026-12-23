---
status: verified_with_deferred_reviews
phase: 57-tco-benchmarks-verification-release-gate
source:
  - 57-01-SUMMARY.md
  - 57-02-SUMMARY.md
  - 57-03-SUMMARY.md
  - 57-04-SUMMARY.md
  - 57-05-SUMMARY.md
started: "2026-12-23T22:26:00Z"
updated: "2026-12-23T22:26:00Z"
---

## Current Test

number: none
name: Phase 57 UAT complete (6/6 confirmed); S1/S6/S8 open local failures + human/real-server reviews deferred
expected: See `docs/implementation/phase-49/phase-49-completion-report.md` and `docs/validation/real-server-validation-register.md`.
awaiting: S1/S6/S8 fixes (Stage 1 LOCAL_COMPLETE) and real-server validation (Stage 2)

## Tests

### 1. Compose lite/standard parity & rollback ClickHouse table names (57-01)
expected: `deploy/compose/compose.yml` gates both `kafka` and `seaweedfs` on `profiles: [standard]` (matching Helm `values-lite.yaml`), `deploy/compose/compose.bench.yml` defines the opt-in `7,424 MiB` benchmark override, and `docs/implementation/phase-49/upgrade-and-rollback-guide.md` targets valid ClickHouse tables (`metrics_samples`, `logs`, `events`, `flows_raw`, `otel_traces`).
result: pass

### 2. Local load, agent footprint & ClickHouse codec benchmarks (57-02)
expected: `docs/implementation/phase-49/tco-benchmark-methodology.md` and `capacity-guidance.md` publish grounded `LOCAL_WINDOWS_PODMAN` measurements (`agent-core.exe` `2.82 MiB` / `8.43 MiB` RSS; gateway mTLS burst `360,655.42 metrics/sec`; live CH `ZSTD(1)` `6.97 B/sample` / `8.04x`, `LZ4` `6.63 B/sample` / `8.45x`) with non-running `storage-writer` (`:8083`) honestly noted.
result: pass

### 3. WAN reduction proof & zero dropped clear/recovery pairs (57-03)
expected: `netflow.FlowBatchToEnvelope` is shared with `collectors/internal/wanbench` and `collectors/cmd/wan-bench` (zero new deps in `collectors/go.mod`), and `docs/implementation/phase-49/wan-efficiency-proof.md` reports 3 decomposed ratios (`tuple_collapse=1.0071x`, `encoding_overhead=3.5823x`, `gzip=8.6112x`, `end_to_end=8.7278x`) with `1,000/1,000` clear/recovery pairs preserved (`CONTRACT_TESTED` & `SIMULATED`; Linux `tc netem` deferred).
result: pass

### 4. Deterministic stdlib TCO calculator & `traces: 7d` alignment (57-04 + review fix)
expected: `scripts/tco_calculator.py` (stdlib-only) is wired into `scripts/test-all.ps1:37` (`9 passed in 0.15s`), uses `traces: 7` retention in `tco-assumptions.json`, preserves `PUBLICLY_VERIFIED` / `ESTIMATED` / `UNKNOWN` provenance with `1x`/`5x` breakeven thresholds, and produces byte-identical `tco-results.{md,csv}` across consecutive runs.
result: pass

### 5. 17-scenario E2E matrix & honest open failures (57-05)
expected: `scripts/verify-phase57-matrix.ps1` and `docs/implementation/phase-49/end-to-end-test-report.md` report `5/5` pre-flight PASS and `13 PASS, 3 FAIL (S1, S6, S8), 2 DEFERRED (4b, 17)`. Known failures: S1 `goose_db_version` `SQLSTATE 42501`, S6 missing `jsonschema` in `api\.venv`, S8 180s timeout.
result: pass (accurately reported; S1/S6/S8 tracked as open failures in completion report)

### 6. Independent review & two-stage release gate honesty (57-05)
expected: `independent-review-report.md` records `SECURED_LOCAL` / `PASS_WITH_FINDINGS` (`0` Critical, `0` High) with human security review still `DEFERRED_TO_REAL_SERVER_VALIDATION`, and `phase-49-completion-report.md` honestly gates Stage 1 as `LOCAL_PARTIAL_WITH_OPEN_FAILURES` and Stage 2 as `NOT_READY`.
result: pass

## Summary

total: 6
passed: 6
issues: 0
pending: 0
skipped: 0
blocked: 0

## Post-UAT EGM Drift Reconciliation (`2026-12-24`)
- Fixed silent `sitebuf.EnqueueWithMeta` drop in `collectors/internal/syslog/listener.go` (added `EnqueueErrors` counter + log line).
- Fixed ClickHouse migration paths & `goose_db_version` table name in `docs/implementation/phase-49/operational-runbooks.md:140,145`.
- Fixed stale `specs[0]` fallback claim in `gateway/cmd/gateway/README.md:28`.
- Updated baseline commit `576ba11` → `e4cd2d8` in `docs/implementation/phase-49/upgrade-and-rollback-guide.md`.
- Synced status banners/changelogs across `docs/designs/{phase-55-site-collector,phase-56-storage-reliability,phase-57-tco-benchmarks-release-gate,stabilization-closeout}.md`, `.planning/STATE.md`, and marked `ai-workspace/goldfish_review_report.md` `Status: resolved`.
- Remaining architectural/code drift (requiring deeper implementation, tracked in `docs/designs/2026-12-24_DRIFT_REPORT.md`): Phase 56 `FlowsColdArchiver` SigV4/manifest/`00005_flows_restored.sql`, `health_probe.py` TTL cache + HTTP fan-out, Phase 55 unwired `sitebuf`/`netflow`/`snmptrap` tuning fields, and Phase 57 E2E failures (`S1`, `S6`, `S8`).

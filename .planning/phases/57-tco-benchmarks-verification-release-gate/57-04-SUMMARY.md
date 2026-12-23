---
phase: 57-tco-benchmarks-verification-release-gate
plan: 04
subsystem: tco-calculator
tags: [python, stdlib, tco, benchmarks, determinism, pytest]
dependency-graph:
  requires: ["57-02", "57-03"]
  provides: ["scripts/tco_calculator.py", "docs/implementation/phase-49/tco-assumptions.json", "docs/implementation/phase-49/tco-results.md", "docs/implementation/phase-49/tco-results.csv"]
  affects: ["scripts/test-all.ps1", "57-05"]
tech-stack:
  added: []
  patterns: ["stdlib-only Python CLI", "strict JSON assumptions schema validation", "byte-identical deterministic rendering", "breakeven thresholds for UNKNOWN competitor pricing"]
key-files:
  created:
    - scripts/tco_calculator.py
    - scripts/tests/test_tco_calculator.py
    - docs/implementation/phase-49/tco-assumptions.json
    - docs/implementation/phase-49/tco-results.md
    - docs/implementation/phase-49/tco-results.csv
  modified:
    - scripts/test-all.ps1
decisions:
  - "Used strict stdlib-only Python (zero new packages) for scripts/tco_calculator.py with typed flags --scale-report, --ch-bench, and --wan-bench (no untyped --bench-json)."
  - "Used LF line endings and assumptions generated_date (no wall-clock timestamps) so consecutive CLI runs are byte-identical."
  - "Left unpriced competitors (IBM SevOne, BigPanda, Moogsoft, ScienceLogic SL1) with empty cost cells and computed 1x/5x breakeven $/host/month thresholds instead of fabricating prices."
metrics:
  completed: "2026-12-23"
status: complete
actuals:
  tasks: 2
  commits: 0
  note: "Per orchestrator instruction, no git commit was executed; changes left cleanly in working tree against baseline e4cd2d8."
---

# Phase 57 Plan 04: Editable JSON TCO Calculator Summary

Stdlib-only 5-component TCO CLI (`scripts/tco_calculator.py`), editable `tco-assumptions.json` seed, pytest unit suite wired into `scripts/test-all.ps1:37`, and byte-identical `tco-results.{md,csv}` generated from measured Wave 2 JSON artifacts.

## Tasks Completed

| Task | Description | Status | Key Files |
| ---- | ----------- | ------ | --------- |
| 1 | Create `scripts/tco_calculator.py`, `docs/implementation/phase-49/tco-assumptions.json`, `scripts/tests/test_tco_calculator.py`, and wire `scripts/tests` into `scripts/test-all.ps1:37` | Complete | `scripts/tco_calculator.py`, `docs/implementation/phase-49/tco-assumptions.json`, `scripts/tests/test_tco_calculator.py`, `scripts/test-all.ps1` |
| 2 | Generate `tco-results.md` and `tco-results.csv` from Wave 2 measured JSON inputs and verify byte-identical SHA-256 determinism across 2 consecutive runs | Complete | `docs/implementation/phase-49/tco-results.md`, `docs/implementation/phase-49/tco-results.csv` |

## Verification Results

### 1. Pytest (`scripts/tests/test_tco_calculator.py`)

Command:
```powershell
$env:PYTHONPATH = ".;api"; api\.venv\Scripts\python.exe -m pytest scripts\tests\test_tco_calculator.py -v
```
Result: **`9 passed in 0.17s`**
- `test_seed_assumptions_valid` PASSED
- `test_schema_rejects_missing_confidence_or_source_date_on_competitor[confidence]` PASSED
- `test_schema_rejects_missing_confidence_or_source_date_on_competitor[source_date]` PASSED
- `test_schema_rejects_invalid_confidence_label` PASSED
- `test_schema_rejects_missing_citation` PASSED
- `test_five_component_summation_and_csv_header` PASSED
- `test_unknown_vendor_breakeven_math` PASSED
- `test_assumptions_override_propagation` PASSED
- `test_cli_byte_identical_determinism` PASSED

### 2. Determinism & SHA-256 Verification

Wave 2 measured inputs used:
- `--scale-report ai-workspace\scratch\scale-50.json` (`burst`, step `0.5`, `100` hosts, `200,000` accepted samples, `346,004.00` sustained RPS, `PASS`, `LOAD_TESTED`)
- `--ch-bench ai-workspace\scratch\ch-bench.json` (`ZSTD(1)`, `LIVE_COMPOSE`, `8.0374x` compression ratio, `10,000` rows, `LOCAL_INTEGRATION_TESTED`)
- `--wan-bench ai-workspace\scratch\wan-bench.json` (`8.7278x` end-to-end ratio, `1.0071x` tuple collapse, `3.5823x` encoding overhead, `8.6112x` gzip wire, `1000/1000` clear/recovery pairs, `CONTRACT_TESTED`)

SHA-256 hashes (Run 1 `docs/implementation/phase-49/tco-results.*` vs Run 2 `ai-workspace/scratch/tco-results-run2.*`):
- `tco-results.md`: `5AEF25D41A206B4F9E10E1EF3AA42F9912E858138955996A2215A048573F2574` (identical)
- `tco-results.csv`: `5323921024595D45D29A4CDDAF61A76A55AE73D9604852C2D8144E3464459F67` (identical)

All 5 competitors (`ScienceLogic SL1`, `LogicMonitor`, `IBM SevOne`, `BigPanda`, `Moogsoft`) and `UNKNOWN` labels verified present in both outputs.

## TCO Highlights (Monthly USD, Modeled Signal Volumes + Measured Compression/WAN)

| Profile | Hosts | Zenvora Total ($/mo) | Zenvora $/host/mo | LogicMonitor Midpoint ($34.50/host/mo, licensing-only) | Multiple vs Zenvora | UNKNOWN 1x / 5x Breakeven ($/host/mo) |
| ------- | ----: | -------------------: | ----------------: | -----------------------------------------------------: | ------------------: | ------------------------------------: |
| `lite` | 50 | $3,521.26 | $70.43 | $1,725.00 | 0.49x | $70.43 / $352.13 |
| `lite` | 1,000 | $7,041.22 | $7.04 | $34,500.00 | 4.90x | $7.04 / $35.21 |
| `lite` | 10,000 | $22,377.53 | $2.24 | $345,000.00 | 15.42x | $2.24 / $11.19 |
| `distributed` | 50 | $3,862.27 | $77.25 | $1,725.00 | 0.45x | $77.25 / $386.23 |
| `distributed` | 1,000 | $7,581.34 | $7.58 | $34,500.00 | 4.55x | $7.58 / $37.91 |
| `distributed` | 10,000 | $24,754.74 | $2.48 | $345,000.00 | 13.94x | $2.48 / $12.38 |

## Deviations from Plan

None — plan executed exactly as written (with `git commit` intentionally skipped per orchestrator instruction).

## Known Stubs

None.

## Self-Check: PASSED

- All 5 created files exist and `scripts/test-all.ps1:37` includes `scripts/tests`.
- Pytest passed (`9 passed in 0.17s`).
- Both output files matched Run 2 SHA-256 hashes identically.

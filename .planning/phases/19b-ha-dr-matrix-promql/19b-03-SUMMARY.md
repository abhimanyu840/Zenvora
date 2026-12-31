---
phase: 19b-ha-dr-matrix-promql
plan: "03"
subsystem: promql
tags: [promql, conformance, testing, ci, docs]
status: complete
requires: []
provides:
  - "Prometheus-aligned PromQL conformance test suite (api/tests/test_promql_conformance.py)"
  - "Offline/live differential compliance runner (scripts/verify-promql-compliance.sh) and fixed live query file (scripts/promql-live-queries.json)"
  - "Expanded PromQL conformance matrix and semantic deltas documentation (docs/promql-support.md)"
  - "Explicit 'PromQL conformance tests' step in .github/workflows/ci.yml python job"
affects:
  - api/tests/test_promql_conformance.py
  - scripts/verify-promql-compliance.sh
  - scripts/promql-live-queries.json
  - docs/promql-support.md
  - .github/workflows/ci.yml
tech-stack:
  added: []
  patterns:
    - "Reuses FakeTokenVerifier, FakeClickHouseClient, _make_client, and _auth_headers from api/tests/test_promql.py"
    - "Parameterized pytest matrix covering selectors, durations, range functions, aggregations, rollup boundaries, security/ReDoS guards, and 400 bad_data envelopes"
key-files:
  created:
    - api/tests/test_promql_conformance.py
    - scripts/verify-promql-compliance.sh
    - scripts/promql-live-queries.json
  modified:
    - docs/promql-support.md
    - .github/workflows/ci.yml
decisions:
  - "Did not modify api/app/promql/compiler.py or api/app/routers/promql.py per plan scope; documented semantic deltas as-is."
  - "Used --ignore=api/tests/test_promql_conformance.py on the broad pytest invocation in .github/workflows/ci.yml so the new 'PromQL conformance tests' step runs without duplicate execution."
metrics:
  tasks_completed: 3
  tasks_total: 3
  completed: "2026-12-31"
---

# Phase 19b Plan 03: PromQL Conformance Matrix Summary

Implemented a Prometheus-aligned PromQL conformance test suite, offline/live differential verification script with a fixed query file, explicit CI step wiring, and expanded conformance/semantic-delta documentation without modifying `api/app/promql/compiler.py` or `api/app/routers/promql.py`.

## Files Created / Modified

- `api/tests/test_promql_conformance.py` (created): 112 new parameterized test cases (148 total with `api/tests/test_promql.py`'s 36 tests) reusing `FakeTokenVerifier`, `FakeClickHouseClient`, `TENANT_A`, `_make_client`, and `_auth_headers` from `api/tests/test_promql.py`. Covers:
  - Selectors & label matchers (`=`, `!=`, `=~`, `!~`, escaped quotes/backslashes/newlines, `__name__`, `host_id`, empty matchers, empty `{}` rejection, `parse_matchers` rejecting non-vectors)
  - Durations (`1s`, `30s`, `5m`, `1h`, `1h30m`, `1h2m3s`, `1d`, `1w`, `1y`, numeric seconds, rejection of zero/negative/invalid durations and non-positive `step_seconds`)
  - Range functions (`rate()` forcing `metrics_samples` + `greatest(0.0, ...)`, `avg_over_time()` on raw and rollup tables for range and instant queries)
  - Aggregations (`sum`, `avg`, `min`, `max`, `quantile` with `by ()` and suffix `by`, rollup direct `*Merge`, `sum` over `rate()` subquery, quantile bounds `(0, 1)`)
  - Rollup routing boundaries (`<60s`, `<300s`, `<3600s`, `>=3600s`, `force_raw=True`, instant bare selector raw-table routing at `compiler.py:283`)
  - Edge & security cases (lowercase `"nan"`/`"inf"`/`"-inf"` at `promql.py:114`, empty series, forbidden `tenant_id`, 256-char identifier/regex caps, ReDoS nested/stacked quantifiers and backreferences, `400 bad_data` envelopes for `without`, binary ops, subqueries, `histogram_quantile`, `increase`, `irate`, `count`, and invalid HTTP query params)
- `scripts/promql-live-queries.json` (created): Fixed list of 12 PromQL expressions (`instant`/`range`, `step`, `match` mode `value_tol` or `error_400_bad_data`).
- `scripts/verify-promql-compliance.sh` (created, `chmod +x`): Supports `--mode unit` (default) and `--mode live --zenvora-url <url> --prom-url <url> [--zenvora-token <tok>] [--prom-token <tok>] [--queries scripts/promql-live-queries.json] [--rel-tol 1e-4] [--abs-tol 1e-6] [--window-seconds 900]`.
- `.github/workflows/ci.yml` (modified): Updated the `python` job to run `api/tests/test_promql_conformance.py` in a dedicated `PromQL conformance tests` step while passing `--ignore=api/tests/test_promql_conformance.py` to the broad pytest step to avoid duplicate runs.
- `docs/promql-support.md` (expanded): Added Supported/Partial/Unsupported matrix, `## Semantic Deltas from Upstream Prometheus` (`rate()` at `compiler.py:199-203`, lowercase `nan`/`inf`/`-inf` at `promql.py:114`, `compile_query()` raw-table routing at `compiler.py:283`, rollup boundaries, `tenant_id` prohibition, ReDoS/length caps), and reproducible verification commands.

## Verification Output

```text
$ api/.venv/bin/ruff check api/tests/test_promql_conformance.py
All checks passed!

$ bash scripts/verify-promql-compliance.sh --mode unit
........................................................................ [ 48%]
........................................................................ [ 97%]
....                                                                     [100%]
148 passed, 2 warnings in 1.88s

$ bash -n scripts/verify-promql-compliance.sh && python3 -m json.tool scripts/promql-live-queries.json >/dev/null && grep -q "Semantic Deltas" docs/promql-support.md && grep -q "verify-promql-compliance.sh" docs/promql-support.md && grep -q "counter-reset" docs/promql-support.md && echo "ALL_CHECKS_PASSED"
ALL_CHECKS_PASSED
```

The 2 warnings are pre-existing dependency deprecations (`opentelemetry._logs` and `starlette.testclient` `httpx2` warning).

## Self-Check: PASSED

- Protected files `api/app/promql/compiler.py` and `api/app/routers/promql.py` were not modified.
- `git commit` / `git push` were not run per orchestrator instruction.
- Live differential mode (`--mode live`) was **not** executed against live Prometheus/Zenvora instances (offline unit mode only).

## Deviations from Plan

None - plan executed as written (with a minor `ruff` `I001` import-sort fix in `api/tests/test_promql_conformance.py` applied before final verification).

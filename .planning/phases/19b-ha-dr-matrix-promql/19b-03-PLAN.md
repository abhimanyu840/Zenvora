---
phase: 19b-ha-dr-matrix-promql
plan: "03"
type: execute
wave: 1
depends_on: []
files_modified:
  - api/tests/test_promql_conformance.py
  - scripts/verify-promql-compliance.sh
  - scripts/promql-live-queries.json
  - docs/promql-support.md
  - .github/workflows/ci.yml
autonomous: true
requirements:
  - PLAT-11

must_haves:
  truths:
    - "api/tests/test_promql_conformance.py exercises Prometheus-aligned compliance categories supported by api/app/promql/ (reusing FakeTokenVerifier and FakeClickHouseClient from api/tests/test_promql.py) plus negative tenant_id/ReDoS guards and 400 bad_data envelopes"
    - "scripts/verify-promql-compliance.sh supports --mode unit (offline pytest) and --mode live (using scripts/promql-live-queries.json, rel_tol=1e-4/abs_tol=1e-6, timestamp rounding to step, and --zenvora-token / --prom-token flags)"
    - "docs/promql-support.md documents Supported / Partial / Unsupported constructs, Semantic Deltas (including rate() gaps, lowercase nan/inf formatting, and compile_query() raw-table routing), rollup routing, and verification commands"
    - ".github/workflows/ci.yml python job runs api/tests/test_promql_conformance.py with an explicit step name"
  artifacts:
    - path: "api/tests/test_promql_conformance.py"
      provides: "Prometheus-aligned compliance test matrix for Zenvora PromQL lexer, parser, compiler, and router"
      contains: "test_promql_conformance"
    - path: "scripts/verify-promql-compliance.sh"
      provides: "Offline unit and live differential PromQL compliance runner"
      contains: "--mode"
    - path: "scripts/promql-live-queries.json"
      provides: "Fixed query list executed by verify-promql-compliance.sh --mode live"
      contains: "query"
    - path: "docs/promql-support.md"
      provides: "Expanded PromQL conformance matrix and semantic delta documentation"
      contains: "Semantic Deltas"
  key_links:
    - from: "api/tests/test_promql_conformance.py"
      to: "api/app/promql/compiler.py"
      via: "compile_query, compile_query_range, select_rollup_table, and negative tenant_id/ReDoS tests"
    - from: ".github/workflows/ci.yml"
      to: "api/tests/test_promql_conformance.py"
      via: "python CI job pytest invocation"
---

<objective>
Create a Prometheus-aligned PromQL conformance test suite, offline/live differential verification script with a fixed query list, CI step wiring, and expanded `docs/promql-support.md` conformance matrix (`PLAT-11`). Do not modify `api/app/promql/compiler.py` or `api/app/routers/promql.py` in Phase 19b.

Purpose: Replace the 18-line support note with measurable compliance coverage and accurate documentation of every supported, partial, and unsupported PromQL construct and semantic delta.
Output: `api/tests/test_promql_conformance.py`, `scripts/verify-promql-compliance.sh`, `scripts/promql-live-queries.json`, expanded `docs/promql-support.md`, and CI step label in `.github/workflows/ci.yml`.
</objective>

<context>
@.planning/ROADMAP.md
@.planning/phases/19b-ha-dr-matrix-promql/19b-RESEARCH.md

@api/app/promql/README.md
@api/app/promql/compiler.py
@api/app/routers/promql.py
@api/tests/test_promql.py
@docs/promql-support.md
@.github/workflows/ci.yml
</context>

<tasks>

<task type="auto">
  <name>Task 1: Create api/tests/test_promql_conformance.py reusing test_promql.py fakes</name>
  <files>api/tests/test_promql_conformance.py</files>
  <action>
    Reuse `FakeTokenVerifier` and `FakeClickHouseClient` from `api/tests/test_promql.py` (do not duplicate test fakes or assertions already covered in `test_promql.py`). Write parameterized pytest cases organized by Prometheus-aligned compliance category:
    1. **Selectors & label matchers:** `=`, `!=`, `=~`, `!~`, escaped quotes/backslashes, `__name__`, `host_id`, empty matchers.
    2. **Durations:** simple & compound (`30s`, `5m`, `1h30m`, `1d`, `1w`), rejection of zero/negative/invalid durations.
    3. **Range functions:** `rate()` forces `metrics_samples` and emits `greatest(0.0, ...)` non-negative clamping; `avg_over_time()` compiles to valid ClickHouse SQL.
    4. **Aggregations:** `sum`, `avg`, `min`, `max`, `quantile(q, ...)` with `by (...)`, boundary validation for `q` outside `(0, 1)`.
    5. **Rollup routing:** `<60s` -> `metrics_samples`, `<300s` -> `metrics_1m`, `<3600s` -> `metrics_5m`, `>=3600s` -> `metrics_1h`, `force_raw=True` -> `metrics_samples`.
    6. **Edge & security cases:** current lowercase `"nan"`/`"inf"`/`"-inf"` formatting (`api/app/routers/promql.py:114`), empty series, forbidden `tenant_id` in matchers/`by ()`/label-values, ReDoS nested quantifier rejection, >256-char identifier/regex rejection, and `400 bad_data` envelopes for unsupported constructs (`without`, binary ops, subqueries, `histogram_quantile`, `increase`, `irate`, `count`).
  </action>
  <verify>
    <automated>PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_promql_conformance.py -q</automated>
  </verify>
  <done>
    All conformance test cases pass offline against `api/app/promql/` and router endpoints.
  </done>
</task>

<task type="auto">
  <name>Task 2: Add scripts/verify-promql-compliance.sh, fixed live query file, and CI step label</name>
  <files>scripts/verify-promql-compliance.sh, scripts/promql-live-queries.json, .github/workflows/ci.yml</files>
  <action>
    1. Create `scripts/promql-live-queries.json` containing the fixed list of PromQL expressions, query type (`instant` / `range`), `step`, and expected match mode.
    2. Create `scripts/verify-promql-compliance.sh` supporting:
       - `--mode unit` (default): runs `pytest api/tests/test_promql.py api/tests/test_promql_conformance.py -q`.
       - `--mode live --zenvora-url <url> --prom-url <url> [--zenvora-token <tok>] [--prom-token <tok>] [--queries scripts/promql-live-queries.json] [--rel-tol 1e-4] [--abs-tol 1e-6]`: executes the fixed query list against both APIs with separate auth bearer tokens, rounds timestamps to `step`, compares values using `rel_tol`/`abs_tol`, prints a pass/fail delta table, and exits non-zero on any mismatch exceeding tolerance.
    3. In `.github/workflows/ci.yml` `python` job, add an explicit step name (e.g., `PromQL conformance tests`) running `api/tests/test_promql_conformance.py` (while avoiding redundant duplicate runs).
  </action>
  <verify>
    <automated>bash -n scripts/verify-promql-compliance.sh && python3 -m json.tool scripts/promql-live-queries.json >/dev/null</automated>
  </verify>
  <done>
    `scripts/verify-promql-compliance.sh` passes `bash -n`, `scripts/promql-live-queries.json` parses as valid JSON, and CI has an explicit PromQL conformance step.
  </done>
</task>

<task type="auto">
  <name>Task 3: Expand docs/promql-support.md into full conformance matrix</name>
  <files>docs/promql-support.md</files>
  <action>
    Expand `docs/promql-support.md` with:
    1. Supported / Partial / Unsupported table covering every tested operator, function, matcher, duration, aggregation, and HTTP endpoint.
    2. **Semantic Deltas from Upstream Prometheus:**
       - `rate()` (`api/app/promql/compiler.py:199-203`) computes `greatest(0.0, (max(counter_value) - min(counter_value)) / %(range_s)s)` in fixed `step_s` buckets: mark `rate()` as **Partial** (no counter-reset handling, fixed `range_s` divisor ignores actual elapsed sample span under sparse scrapes, tumbling `step_s` buckets instead of sliding `[t - range_s, t]` windows).
       - `api/app/routers/promql.py:114` emits lowercase `"nan"`, `"inf"`, `"-inf"` instead of Prometheus JSON's `"NaN"`, `"+Inf"`, `"-Inf"`.
       - `compile_query()` (`api/app/promql/compiler.py:283`) passes `force_raw=is_rate or range_s is None` to `select_rollup_table`, so instant queries on bare vector selectors always read `metrics_samples` even with `_DEFAULT_INSTANT_LOOKBACK_S = 300`.
       - Rollup table selection boundaries, `tenant_id` isolation prohibition, and ReDoS/length caps.
    3. Reproducible verification commands (`--mode unit` and `--mode live`).
  </action>
  <verify>
    <automated>grep -q "Semantic Deltas" docs/promql-support.md && grep -q "verify-promql-compliance.sh" docs/promql-support.md && grep -q "counter-reset" docs/promql-support.md</automated>
  </verify>
  <done>
    `docs/promql-support.md` matches `api/app/promql/`, `api/app/routers/promql.py`, and `api/tests/test_promql_conformance.py`.
  </done>
</task>

</tasks>

<success_criteria>
- `api/tests/test_promql_conformance.py` passes offline and runs in CI.
- `scripts/verify-promql-compliance.sh` supports `--mode unit` and `--mode live` with concrete query file, tolerance, and separate auth flags.
- `docs/promql-support.md` documents compliance coverage and exact semantic deltas (`rate()`, `nan`/`inf`, `compile_query()`).
</success_criteria>

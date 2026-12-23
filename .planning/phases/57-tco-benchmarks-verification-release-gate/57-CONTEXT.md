# Phase 57: Reproducible TCO Benchmark Harness, WAN Reduction Proof, Competitive Analysis & Release Readiness - Context

**Gathered:** 2026-12-24
**Status:** Ready for replanning
**Baseline Commit:** `e4cd2d8` pre-cleanup (single Wave 0 cleanup commit SHA becomes execution baseline)

<domain>
## Phase Boundary

Deliver Workstreams H and I (`49-28`..`49-34` / `P57-01`..`P57-07`) from `ai-workspace/prompts/specs/07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md` using `docs/designs/phase-57-tco-benchmarks-release-gate.md` (reviewed and resolved with `## EGM Review Changelog`) as the single source of truth:
- Reproducible load & ClickHouse storage benchmarks (`tests/load/main.go` + `tests/load/ch_benchmark.go`) executed locally on `LOCAL_WINDOWS_PODMAN` with bounded probe + warmup + hold + post-drain checks (`49-28`, `49-29`).
- End-to-end WAN byte-reduction benchmark (`collectors/internal/netflow` `FlowBatchToEnvelope` extraction + `collectors/internal/wanbench` + `collectors/cmd/wan-bench`) reporting 3 decomposed byte ratios and SNMP clear/recovery preservation (`49-30`).
- Editable JSON-backed stdlib-only Python TCO CLI (`scripts/tco_calculator.py` + `scripts/tests/test_tco_calculator.py`) implementing `TCO = licensing + hardware + storage + WAN + operations` across `lite` and `distributed` profiles at `50`, `1,000`, and `10,000` hosts with `1x`/`5x` breakeven thresholds for `UNKNOWN` competitors (`49-31`).
- 17-scenario E2E conformance & failure matrix (`scripts/verify-phase57-matrix.ps1` → `docs/implementation/phase-49/end-to-end-test-report.md`) splitting Scenario 4 into local `MockServiceNowServer` (`CONTRACT_TESTED`) vs live SaaS (`DEFERRED_TO_REAL_SERVER_VALIDATION`) (`49-32`).
- Independent non-author AI review against the 11-point `49-33` checklist (`docs/implementation/phase-49/independent-review-report.md`) (`49-33`).
- Two-stage release-readiness report (`docs/implementation/phase-49/phase-49-completion-report.md`): Stage 1 `LOCAL_COMPLETE` vs Stage 2 Production `NOT_READY` / `DEFERRED_TO_REAL_SERVER_VALIDATION` linked to `docs/validation/real-server-validation-register.md` (`49-34`).

</domain>

<decisions>
## Implementation Decisions

### Evidence Taxonomy, Outcomes & Release Gate
- **D-57-01 (8-Label Evidence Taxonomy):** Retain all 8 labels consistently across scripts, JSON outputs, and reports: `UNIT_TESTED`, `CONTRACT_TESTED`, `LOCAL_INTEGRATION_TESTED`, `SIMULATED`, `LOAD_TESTED` (paired with `environment: "LOCAL_WINDOWS_PODMAN"` on Windows Podman), `SECURITY_REVIEWED`, `LIVE_SYSTEM_TESTED`, and `DEFERRED_TO_REAL_SERVER_VALIDATION`. — **Reversibility:** costly — shared across all harnesses, JSON schemas, and reports.
- **D-57-02 (Two-Stage Release Gate):** Separate Stage 1 Local Scope Gate (`LOCAL_COMPLETE`) from Stage 2 Production Release Gate (`NOT_READY` / `DEFERRED_TO_REAL_SERVER_VALIDATION`). Never mark `[HUMAN REVIEW]` or deferred real-server validations as passed.

### Canonical Output Paths & Test Wiring
- **D-57-03 (Canonical Filenames & Pytest Path):** Keep `57-05-PLAN.md` canonical report filenames under `docs/implementation/phase-49/`: `end-to-end-test-report.md`, `independent-review-report.md`, `phase-49-completion-report.md` (alongside `tco-benchmark-methodology.md`, `capacity-guidance.md`, `wan-efficiency-proof.md`, `tco-assumptions.json`, `tco-results.md`, `tco-results.csv`). Keep `scripts/tests/test_tco_calculator.py` and wire `scripts/tests` into `scripts/test-all.ps1:37`.

### Script Consolidation & Harness Reuse
- **D-57-04 (3-Script PowerShell Consolidation):** Cap Phase 57 PowerShell scripts to 3: `scripts/check-agent-footprint.ps1` (`-SkipBuild -JsonOut`), `scripts/collect-bench-env.ps1`, and `scripts/verify-phase57-matrix.ps1`. Drop `57-02-PLAN.md`'s `sample-resource-budgets.ps1`, `run-tco-benchmark.ps1`, and `resource-budgets.json`. Feed typed Go JSON outputs (`--scale-report`, `--ch-bench`, `--wan-bench`) directly into `scripts/tco_calculator.py`.
- **D-57-05 (Reuse `tests/load/` Harness):** Extend `ScaleReport` (`tests/load/main.go:252-282`) and `-report-path` (`:1182`) with `-env-json`, `-step-fraction`, `-ch-bench`, and `-ch-bench-json`; add snake_case `json:"..."` tags and `evidence_label` mapping to `tests/load/ch_benchmark.go:28-41`. Do not introduce duplicate `BenchmarkResult`, `-json-out`, or `-cardinality` flags.

### Step-Load Leak Rule, `INCONCLUSIVE_HOST_LIMIT` & Compose Profile
- **D-57-06 (Post-Drain Leak Rule & Non-Blocking 100% Limit):** Use a bounded knee probe plus `10% -> 25% -> 50% -> 100%` steps with warmup, hold, and post-drain snapshots on `ScaleReport.Stages []StageSnapshot`. Monotonic post-drain RSS/queue growth across `25% -> 50%` classifies as `FAIL_ZENVORA`. `INCONCLUSIVE_HOST_LIMIT` at `100%` on `LOCAL_WINDOWS_PODMAN` does **not** block Stage 1 `LOCAL_COMPLETE` when `25%` and `50%` pass cleanly.
- **D-57-07 (Compose `lite` Profile & `compose.bench.yml`):** Gate `seaweedfs` (`deploy/compose/compose.yml:83-96`) on `profiles: [standard]` (matching `kafka` at `:4-5` and Helm `values-lite.yaml:7-8`), update `AGENTS.md:29` to document `--profile standard` vs `--profile lite`, preserve stock `mem_limit` values (`2,304 MiB`), and add opt-in `deploy/compose/compose.bench.yml` (`7,424 MiB` total, `KAFKA_HEAP_OPTS <= 75%`) with an 85% WSL2 RAM pre-flight check.

### TCO Scope, WAN Decomposition & E2E Scenario 4
- **D-57-08 (5-Component TCO, 3-Ratio WAN & Scenario 4 Split):**
  - Implement `TCO = licensing + hardware + storage + WAN + operations` across `lite` and `distributed` profiles at `50`, `1,000`, and `10,000` hosts using editable `tco-assumptions.json`, custom `--assumptions` CLI override, pricing confidence labels (`PUBLICLY_VERIFIED`, `ESTIMATED`, `UNKNOWN`), and `1x`/`5x` breakeven thresholds for `UNKNOWN` vendors.
  - Extract `FlowBatchToEnvelope` and `DefaultFlowChunkBytes` out of `collectors/cmd/collectors/main.go:425-513` into `collectors/internal/netflow` and report 3 decomposed WAN ratios (tuple collapse, `EventRecord` protobuf overhead, `gzip` wire compression) on pinned `100,000` flows / `10,000` traps (`--seed 20261224`), preserving clear/recovery pairs.
  - Split E2E Scenario 4 into 4a local `MockServiceNowServer` (`CONTRACT_TESTED`) and 4b live SaaS (`DEFERRED_TO_REAL_SERVER_VALIDATION`); keep Scenario 17 multi-node HA `DEFERRED_TO_REAL_SERVER_VALIDATION`.

### Agent Discretion
- Exact Markdown table layout and internal helper decomposition inside `scripts/tco_calculator.py` and `collectors/internal/wanbench` (within locked schemas, flags, and determinism requirements).

</decisions>

<canonical_refs>
## Canonical References

**Downstream agents MUST read these before planning or implementing.**

### Phase 57 Design & Spec
- `docs/designs/phase-57-tco-benchmarks-release-gate.md` — Single source of truth for Phase 57 (includes `## Risks & Mitigations`, 17-row E2E table, Plan Reconciliation Matrix, and `## EGM Review Changelog`).
- `ai-workspace/prompts/specs/07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md` — Work packages `49-28`..`49-34` and §8 definition of done.
- `ai-workspace/competitor-replacement-research.md` — Dated competitor pricing structure and rate-card status.
- `docs/validation/real-server-validation-register.md` — Open human security, Linux `-race`, real WAN `tc netem`, HA, and scale gates.

### Repository Contracts & Reused Phase 56 Docs
- `AGENTS.md` — Honest reporting rules, multi-tenancy, and local dev stack command (`:29`).
- `README.md` — Root blueprint contract (`:45` stale netflow warning to remove).
- `docs/implementation/phase-49/upgrade-and-rollback-guide.md` — ClickHouse `FREEZE` commands (`:42, 43, 44, 46` to fix; `:45` `flows_raw` valid).
- `docs/implementation/phase-49/storage-benchmark-report.md` — Reused Phase 56 storage benchmark evidence.

</canonical_refs>

<code_context>
## Existing Code Insights

### Reusable Assets
- `tests/load/main.go:252-282` (`ScaleReport`, `-report-path` `:1182`, `-series-target` `:1177`, `-churn-interval` `:1178`).
- `tests/load/ch_benchmark.go:28-41` (`BenchmarkReport`, `Mode` at `:39`, no `json:"..."` tags yet).
- `collectors/cmd/collectors/main.go:425-513` (`flowBatchToEnvelope`, called `:784-802`; tested by `TestFlowBatchToEnvelopeSitebufRoundTrip` at `main_test.go:190`).
- `collectors/internal/netflow/flowagg.go:42-77` (counters / `ReductionRatio()`), `:114-124` (heuristic byte estimators).

### Established Patterns
- Multi-module Go repo with no root `go.mod` / `go.work`: always invoke `go -C collectors` / `go -C tests`.
- Windows PowerShell 5.1 only (no `&&`/`||`); Python interpreter is `api\.venv\Scripts\python.exe`.
- `scripts/test-all.ps1:37` currently runs `pytest api/tests connectors/tests ai/tests -q`.

### Integration Points
- `deploy/compose/compose.yml` (`kafka` already has `profiles: [standard]` at `:4-5`; `seaweedfs` `:83-96` needs `profiles: [standard]`).
- `.gitignore:48` already ignores `ui/test-results/`; add root `/test-results/` in Wave 0 cleanup.

</code_context>

<specifics>
## Specific Ideas

- Include `1x` (parity) and `5x` breakeven `$/host/month` thresholds in `tco-results.md` and `tco-results.csv` for `UNKNOWN` competitors so stakeholders can compare private renewal quotes directly.
- Run `scripts/tco_calculator.py` twice during verification and compare SHA256 hashes with `Get-FileHash -Algorithm SHA256` to prove byte-identical determinism.

</specifics>

<deferred>
## Deferred Ideas

- Web UI, desktop app, or spreadsheet TCO calculator (reconsider after hosted pilot and frontend usability milestone).
- Real Linux `tc netem` WAN impairment testing, Linux `go test -race ./...`, multi-node HA failover (Scenario 17), live SaaS connector testing (Scenario 4b), 10k-host soak, and human security sign-offs — all tracked in `docs/validation/real-server-validation-register.md`.

</deferred>

---

*Phase: 57-tco-benchmarks-verification-release-gate*
*Context gathered: 2026-12-24*

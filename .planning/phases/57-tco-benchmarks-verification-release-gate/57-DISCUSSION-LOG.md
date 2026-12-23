# Phase 57: Reproducible TCO Benchmark Harness, WAN Reduction Proof, Competitive Analysis & Release Readiness - Discussion Log

> **Audit trail only.** Do not use as input to planning, research, or execution agents.
> Decisions are captured in CONTEXT.md — this log preserves the alternatives considered.

**Date:** 2026-12-24
**Phase:** 57-tco-benchmarks-verification-release-gate
**Areas discussed:** Canonical report filenames & TCO pytest path, PowerShell script consolidation, Step-load leak rule / INCONCLUSIVE_HOST_LIMIT gate / Compose profile, TCO 5-component scope / 3-ratio WAN decomposition / Scenario 4 split

---

## 1. Canonical Report Filenames & TCO Pytest Path (`ACT-6`, `ACT-12`)

| Option | Description | Selected |
|--------|-------------|----------|
| Keep `57-05` canonical report names & `scripts/tests/test_tco_calculator.py` | Retain `end-to-end-test-report.md`, `independent-review-report.md`, `phase-49-completion-report.md`, and `scripts/tests/test_tco_calculator.py`; wire `scripts/tests` into `scripts/test-all.ps1:37`. | ✓ |
| Adopt EGM draft report names & `tests/test_tco_calculator.py` | Rename reports to `e2e-matrix-report.md`, `security-and-code-review.md`, `release-readiness-report.md` and move pytest file to `tests/test_tco_calculator.py`. | |

**User's choice:** Keep `57-05` canonical report names (`end-to-end-test-report.md`, `independent-review-report.md`, `phase-49-completion-report.md`) and `scripts/tests/test_tco_calculator.py`, and wire `scripts/tests` into `scripts/test-all.ps1`.
**Notes:** Aligns directly with `57-04-PLAN.md` and `57-05-PLAN.md` and closes the `scripts/test-all.ps1:37` coverage gap.

---

## 2. PowerShell Script Consolidation (`ACT-11`, `ACT-13`)

| Option | Description | Selected |
|--------|-------------|----------|
| Consolidate to 3 PowerShell scripts | Keep `check-agent-footprint.ps1`, `collect-bench-env.ps1`, and `verify-phase57-matrix.ps1`; pass typed Go JSON outputs (`--scale-report`, `--ch-bench`, `--wan-bench`) directly to `scripts/tco_calculator.py`. | ✓ |
| Keep `57-02`'s 5-script orchestrator | Keep `sample-resource-budgets.ps1`, `run-tco-benchmark.ps1`, and `resource-budgets.json` feeding `scripts/tco_calculator.py`. | |

**User's choice:** Consolidate to 3 PowerShell scripts and pass typed Go JSON outputs directly to `tco_calculator.py`.
**Notes:** Eliminates duplicate intermediate JSON wrapper layers.

---

## 3. Step-Load Leak Rule, `INCONCLUSIVE_HOST_LIMIT` Gate & Compose Profile (`ACT-7`, `ACT-8`)

| Option | Description | Selected |
|--------|-------------|----------|
| Post-drain leak check, non-blocking 100% `INCONCLUSIVE_HOST_LIMIT`, Compose fix | Check monotonic post-drain RSS/queue growth across `25% -> 50%`; allow Stage 1 `LOCAL_COMPLETE` if `100%` hits `INCONCLUSIVE_HOST_LIMIT` on Windows WSL2 (when `25%`/`50%` pass); gate `seaweedfs` on `[standard]`, update `AGENTS.md:29`, add `compose.bench.yml` with 85% RAM pre-flight. | ✓ |
| Require `PASS` at 100% for Stage 1 | Same post-drain check and Compose fix, except `INCONCLUSIVE_HOST_LIMIT` at `100%` blocks Stage 1 `LOCAL_COMPLETE`. | |

**User's choice:** Lock post-drain RSS leak check across `25% -> 50%`, allow Stage 1 `LOCAL_COMPLETE` if `100%` hits `INCONCLUSIVE_HOST_LIMIT` on Windows WSL2 (when `25%`/`50%` pass), gate `seaweedfs` on `[standard]`, update `AGENTS.md:29`, and add `compose.bench.yml` with 85% RAM pre-flight.
**Notes:** Keeps `LOCAL_COMPLETE` falsifiable on real leaks without blocking local scope on host RAM ceilings.

---

## 4. TCO Formula Scope, 3-Ratio WAN Decomposition & Scenario 4 Split (`ACT-4`, `ACT-9`, `ACT-10`)

| Option | Description | Selected |
|--------|-------------|----------|
| 5-component TCO + breakeven, 3-ratio WAN, Scenario 4 split | Restore full `licensing + hardware + storage + WAN + operations` across `lite`/`distributed` + `1x`/`5x` breakeven math; decompose WAN into tuple collapse / `EventRecord` protobuf overhead / `gzip` compression on 100k flows & 10k traps; split Scenario 4 into local `MockServiceNowServer` (`CONTRACT_TESTED`) vs live SaaS (`DEFERRED`). | ✓ |
| Single WAN ratio & wholly deferred Scenario 4 | Keep 5-component TCO + breakeven, use single end-to-end WAN ratio, and mark Scenario 4 wholly `DEFERRED_TO_REAL_SERVER_VALIDATION`. | |

**User's choice:** Lock 5-component `lite`/`distributed` TCO + breakeven math, 3-ratio WAN decomposition on 100k flows & 10k traps, and Scenario 4 split.
**Notes:** Accounts for double-encoding overhead in `collectors/cmd/collectors/main.go:467-492` and preserves existing local contract test coverage.

---

## Agent Discretion

- Internal helper decomposition and Markdown formatting inside `scripts/tco_calculator.py` and `collectors/internal/wanbench`.

## Deferred Ideas

- Web UI, desktop app, or spreadsheet TCO calculator (after hosted pilot milestone).
- Real Linux `tc netem`, Linux `-race` CI, Scenario 17 multi-node HA, Scenario 4b live SaaS, 10k-host soak, and human security sign-offs (`docs/validation/real-server-validation-register.md`).

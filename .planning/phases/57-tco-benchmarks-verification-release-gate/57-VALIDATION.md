---
phase: "57"
slug: "tco-benchmarks-verification-release-gate"
status: ready
nyquist_compliant: true
wave_0_complete: false
created: "2026-12-24"
---

# Phase 57 — Validation Strategy

> Per-phase validation contract for feedback sampling during execution.
> Baseline rule: `e4cd2d8` pre-cleanup (Wave 0 cleanup commit SHA becomes execution baseline).

---

## Test Infrastructure

| Property | Value |
|----------|-------|
| **Framework** | `go -C tests test`, `go -C collectors test`, `api\.venv\Scripts\python.exe -m pytest`, PowerShell 5.1 `PSParser` |
| **Config file** | `tests/go.mod`, `collectors/go.mod` (no root `go.mod`/`go.work`) |
| **Quick run command** | `go -C tests test -count=1 ./load/... ./isolation/...; go -C collectors test -count=1 ./cmd/collectors ./internal/wanbench ./internal/netflow ./internal/sitebuf` |
| **Full suite command** | `powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1` |
| **Estimated runtime** | ~45 seconds (unit/contract); longer for live Podman Compose step-load |

---

## Sampling Rate

- **After every task commit:** Run quick run command for modified Go/Python/PowerShell targets
- **After every plan wave:** Run wave verification command
- **Before Stage 1 `LOCAL_COMPLETE`:** `scripts\test-all.ps1` green + live Compose E2E matrix + `49-33` non-author review
- **Max feedback latency:** 30 seconds for unit/contract checks

---

## Per-Task Verification Map

| Task ID | Plan | Wave | Requirement | Threat Ref | Secure Behavior | Test Type | Automated Command | File Exists | Status |
|---|---|---|---|---|---|---|---|---|---|
| 57-01-01 | 01 | 1 | P57-01 | T-57-01 | Contract parity, fixed CH rollback tables, Compose `lite`/`standard`/`bench` | config | `podman compose -f deploy\compose\compose.yml --profile lite config --services` | ✅ | ⬜ pending |
| 57-01-02 | 01 | 1 | P57-01 | T-57-01 | Footprint provenance & env collector with 85% WSL2 RAM check | unit/smoke | `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\collect-bench-env.ps1 -JsonOut ai-workspace\scratch\bench-env-check.json` | ❌ W1 | ⬜ pending |
| 57-01-03 | 01 | 1 | P57-01 | T-57-SC | `ScaleReport` / `BenchmarkReport` JSON tags & post-drain leak logic | unit | `go -C tests test -v -count=1 ./load/...; go -C tests vet ./...` | ✅ | ⬜ pending |
| 57-02-01 | 02 | 2 | P57-02 | T-57-02 | Step-load + post-drain + ClickHouse codec JSON outputs (`LOCAL_WINDOWS_PODMAN`) | load | `foreach ($f in @("ai-workspace\scratch\footprint.json","ai-workspace\scratch\bench-env.json","ai-workspace\scratch\scale-25.json","ai-workspace\scratch\scale-50.json","ai-workspace\scratch\ch-bench.json")) { $null = Get-Content -Raw $f \| ConvertFrom-Json }` | ❌ W2 | ⬜ pending |
| 57-02-02 | 02 | 2 | P57-02 | T-57-02 | Methodology & capacity guidance with 8-label taxonomy | doc-check | `Test-Path docs\implementation\phase-49\tco-benchmark-methodology.md; Test-Path docs\implementation\phase-49\capacity-guidance.md` | ❌ W2 | ⬜ pending |
| 57-03-01 | 03 | 2 | P57-03 | T-57-03 | Shared `netflow.FlowBatchToEnvelope` + 3-ratio `wanbench` + clear/recovery preservation | unit/contract | `go -C collectors test -v -count=1 ./cmd/collectors ./internal/wanbench ./internal/netflow ./internal/sitebuf` | ❌ W2 | ⬜ pending |
| 57-03-02 | 03 | 2 | P57-03 | T-57-03 | `CONTRACT_TESTED` & `SIMULATED` WAN runs + report | contract/sim | `go -C collectors run ./cmd/wan-bench -flows 100000 -traps 10000 -seed 20261224 -gzip=true -json-out ..\ai-workspace\scratch\wan-bench.json` | ❌ W2 | ⬜ pending |
| 57-04-01 | 04 | 3 | P57-04 | T-57-04 | Stdlib TCO CLI, schema validation, `scripts/tests` wired into `test-all.ps1:37` | unit | `$env:PYTHONPATH=".;api"; api\.venv\Scripts\python.exe -m pytest scripts\tests\test_tco_calculator.py -v` | ❌ W3 | ⬜ pending |
| 57-04-02 | 04 | 3 | P57-04 | T-57-04 | Byte-identical `tco-results.md` / `tco-results.csv` SHA256 determinism | determinism | `Get-FileHash docs\implementation\phase-49\tco-results.csv -Algorithm SHA256` | ❌ W3 | ⬜ pending |
| 57-05-01 | 05 | 4 | P57-05 | T-57-05 | 17-scenario E2E matrix (4a `MockServiceNowServer` vs 4b/17 deferred) | integration | `Select-String -Path docs\implementation\phase-49\end-to-end-test-report.md -SimpleMatch -Pattern "MockServiceNowServer" -Quiet` | ❌ W4 | ⬜ pending |
| 57-05-02 | 05 | 4 | P57-06 | T-57-05 | Independent non-author 11-point `49-33` review + `test-all.ps1` rerun | review | `powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1` | ❌ W4 | ⬜ pending |
| 57-05-03 | 05 | 4 | P57-07 | T-57-05 | Two-stage gate (`LOCAL_COMPLETE` vs Stage 2 `NOT_READY`) | doc-check | `Select-String -Path docs\implementation\phase-49\phase-49-completion-report.md -SimpleMatch -Pattern "NOT_READY" -Quiet` | ❌ W4 | ⬜ pending |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

---

## Wave 0 Prerequisites

- Commit isolated Wave 0 cleanup before executing Wave 1 (`concepts_brief.md` / `design_draft.md` cleanup after diffing against `docs/designs/phase-56-storage-reliability.md`, root `/test-results/` in `.gitignore`, README contract reviews, `gsd-progress-status-2026-12-24.md`).

---

## Deferred Real-Server Verifications (`DEFERRED_TO_REAL_SERVER_VALIDATION`)

| Behavior | Requirement | Why Deferred | Tracking Register |
|----------|-------------|--------------|-------------------|
| Linux `go test -race ./...`, `tc netem`, Scenario 4b live SaaS, Scenario 17 multi-node HA, 10k-host soak, human security sign-offs | P57-03, P57-05, P57-06, P57-07 | Requires Linux/staging host, multi-node cluster, vendor sandbox, or human reviewer | `docs/validation/real-server-validation-register.md` |

---

## Validation Sign-Off

- [x] All tasks have `<automated>` verify commands
- [x] Sampling continuity: no 3 consecutive tasks without automated verify
- [x] Multi-module Go uses `go -C collectors` / `go -C tests`
- [x] No watch-mode flags
- [x] Uses 8-label evidence taxonomy and 3 benchmark outcomes
- [x] `nyquist_compliant: true` set in frontmatter

**Approval:** ready (pending Wave 0 cleanup commit)

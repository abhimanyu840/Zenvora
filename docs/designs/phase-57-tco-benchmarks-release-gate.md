# Zenvora Phase 57 — Reproducible Benchmarks, WAN Efficiency, TCO Methodology, E2E Validation & Release Readiness

*   **Author:** Abhimanyu Kumar
*   **Status:** Executed (uncommitted on `e4cd2d8`) — **Stage 1: `LOCAL_PARTIAL_WITH_OPEN_FAILURES` (`13 PASS, 3 FAIL [S1, S6, S8], 2 DEFERRED [4b, 17]`); Stage 2: `NOT_READY` / `DEFERRED_TO_REAL_SERVER_VALIDATION`**; UAT `6/6` passed (`57-UAT.md`).
*   **Date:** 2026-12-24
*   **Baseline Commit:** `e4cd2d8` (`feat(phase-56): implement storage recovery, bounded reads, schema compat, and ops diagnostics [HUMAN REVIEW]`). Executed uncommitted on `e4cd2d8` (no Wave 0 commit created).

--------------------------------------------------------------------------------

## Overview

Phase 57 covers Workstreams H and I (`49-28` through `49-34` from `ai-workspace/prompts/specs/07-HUMMINGBIRD-PHASE-49-IMPLEMENTATION-AND-TCO.md`). Its purpose is to establish a reproducible local baseline for hosted deployment and customer pilots without making unverified performance or cost claims.

Locally executable integration tests, benchmarks, and end-to-end scenarios run on the Windows development machine using Podman Compose against real local services (ClickHouse, PostgreSQL, SeaweedFS, Kafka, and Valkey). Linux-specific, multi-node, production-scale, hardware-dependent, and human security checks remain deferred until executed on a staging or production-like host.

### Requirement Mapping (`49-28`..`49-34` ↔ `P57-01`..`P57-07`)

| Work Package | GSD Req | Phase 57 Deliverable | Canonical Output Path |
| --- | --- | --- | --- |
| `49-28` | `P57-01` | Reproducible benchmark harness & methodology | `tests/load/main.go`, `tests/load/ch_benchmark.go`, `docs/implementation/phase-49/tco-benchmark-methodology.md` |
| `49-29` | `P57-02` | Measured profile capacity & resource budgets | `docs/implementation/phase-49/capacity-guidance.md` |
| `49-30` | `P57-03` | End-to-end WAN byte-reduction & trap dedup proof | `collectors/internal/wanbench/`, `collectors/cmd/wan-bench/`, `docs/implementation/phase-49/wan-efficiency-proof.md` |
| `49-31` | `P57-04` | Editable JSON TCO CLI & 5-competitor comparison | `scripts/tco_calculator.py`, `docs/implementation/phase-49/tco-assumptions.json`, `tco-results.md`, `tco-results.csv` |
| `49-32` | `P57-05` | 17-scenario E2E conformance & failure matrix | `scripts/verify-phase57-matrix.ps1`, `docs/implementation/phase-49/end-to-end-test-report.md` |
| `49-33` | `P57-06` | Independent non-author AI code & security review | `docs/implementation/phase-49/independent-review-report.md` |
| `49-34` | `P57-07` | Two-stage release-readiness & completion report | `docs/implementation/phase-49/phase-49-completion-report.md` |

### Component Glossary

*   **`sitebuf`**: Disk-backed bounded ring/queue buffer (`collectors/internal/sitebuf`) with optional gzip payload framing (`zsb1FlagGzip`) and `BufferStats` telemetry (`Depth`, `TotalBytes`, `EvictedCount`, `GlobalFullNoVictim`, `Backpressured`, `ReplayRate`).
*   **`GlobalFullNoVictim`**: `BufferStats` counter incremented when `sitebuf` is at capacity and no lower-priority item is eligible for eviction.
*   **`flowagg`**: Windowed NetFlow/IPFIX edge pre-aggregator (`collectors/internal/netflow/flowagg.go`) that collapses duplicate flow tuples and tracks `AggregatorStats`.
*   **`flowBatchToEnvelope`**: Function currently unexported in `collectors/cmd/collectors/main.go:425-513` that chunks aggregated flows into `ingestv1.Envelope.Events` protobuf batches and calls `proto.Marshal` prior to `sitebuf` enqueue.
*   **Clear/recovery pairs**: Paired fault/clear SNMP trap events (for example, link-down followed by link-up) that deduplication must retain without dropping the recovery transition.
*   **`GSD`**: Get Stuff Done phase planning/execution workflow (`.planning/`).
*   **`EGM`**: Elephant-Goldfish Model design review workflow (`docs/designs/`).
*   **`PO`**: Product Owner approving production release-readiness gates.
*   **Phases 54–56 context**: Phase 54 completed stabilization closeout (`ZV-FIX-01..07`); Phase 55 added `sitebuf` gzip framing and protobuf flow encoding; Phase 56 added storage recovery, bounded reads, schema compatibility, and ops diagnostics (`docs/designs/phase-56-storage-reliability.md`).

### Shared Evidence Taxonomy (8 Labels)

All Phase 57 scripts, JSON outputs, and reports use one consistent taxonomy:

| Label | Meaning |
| --- | --- |
| `UNIT_TESTED` | Verified by isolated unit tests with mocked or in-memory dependencies. |
| `CONTRACT_TESTED` | Verified against frozen schemas, fixtures, or cross-service wire contracts (including local `MockServiceNowServer`). |
| `LOCAL_INTEGRATION_TESTED` | Verified locally against real running services (Podman Compose ClickHouse, Postgres, SeaweedFS, Kafka, Valkey). |
| `SIMULATED` | Verified with synthetic or in-process fault injection (for example, 50ms RTT / 5% loss in Go) that does not reproduce real network physics. |
| `LOAD_TESTED` | Verified under sustained, burst, overload, or drain load runs with recorded hardware and limit metadata. Local Windows runs pair this label with `environment: "LOCAL_WINDOWS_PODMAN"` (sibling value for staging/prod: `STAGING_LINUX_K8S`). |
| `SECURITY_REVIEWED` | Reviewed by an independent non-author reviewer (automated/AI in Phase 57; human security sign-off remains deferred). |
| `LIVE_SYSTEM_TESTED` | Verified on a deployed multi-node or staging environment with live integrations. |
| `DEFERRED_TO_REAL_SERVER_VALIDATION` | Not executed locally; tracked in `docs/validation/real-server-validation-register.md` until Linux, staging, hardware, or human access is available. |

### Benchmark Outcome Classification (3 Outcomes)

| Outcome | Trigger | Action |
| --- | --- | --- |
| `PASS` | Meets correctness, tenant isolation, bounded-resource, and expected behavior criteria under recorded limits. | Record evidence and unit ratios. |
| `FAIL_ZENVORA` | Wrong data, missing events, tenant leakage, broken retry/buffering/backpressure, monotonic post-drain RSS/queue growth across `25% -> 50%`, query failure, corruption, crash, or reproducible failure within documented limits. | Investigate and fix in Phase 57. |
| `INCONCLUSIVE_HOST_LIMIT` | WSL2 OOM, host I/O or loopback saturation, or host resource contention — confirmed only after stepping down load (`25%` / `50%`) and inspecting service metrics. (Unavailable multi-node or Linux-only capabilities are classified `DEFERRED_TO_REAL_SERVER_VALIDATION`, not `INCONCLUSIVE_HOST_LIMIT`.) | Document and defer to Linux/staging. Do not publish as a Zenvora limit. |

### TCO Pricing Confidence Labels (3 Labels)

| Label | Meaning |
| --- | --- |
| `PUBLICLY_VERIFIED` | Grounded in a dated, cited public source. |
| `ESTIMATED` | Modeled range derived from partial public data or explicit engineering assumptions. |
| `UNKNOWN` | No verifiable public rate card; modeled with breakeven thresholds instead of guessed point prices. |

## The Problem

Zenvora has completed v1.0, v2.1, v2.2, and Phase 56 implementations in the repository, but six specific gaps prevent using it as a measurable baseline for hosted pilots:

1.  **Stale Phase 57 plans:** Existing `57-CONTEXT.md` and `57-01-PLAN.md`..`57-05-PLAN.md` pin baseline commit `ad2a0f7` (2026-12-18) and predate Phases 54–56 (while `STATE.md:10,33` lists `8e18c2c` and repository `HEAD` is `e4cd2d8`). Those plans also use inconsistent evidence labels (`INTEGRATION_TESTED`, `REAL_SYSTEM_TESTED`, `PRODUCTION_VALIDATED`), duplicate harness flags (`BenchmarkResult`, `-json-out`, `-cardinality`) already present in `tests/load/main.go`, and define redundant PowerShell orchestrator scripts (`sample-resource-budgets.ps1`, `run-tco-benchmark.ps1`).
2.  **Broken backup/rollback commands in reusable Phase 56 docs:** `docs/implementation/phase-49/upgrade-and-rollback-guide.md:42, 43, 44, 46` runs `ALTER TABLE ... FREEZE` against nonexistent ClickHouse tables (`metrics_raw`, `logs_raw`, `events_raw`, `traces_raw`). Line `45` (`flows_raw`) is valid. The actual ClickHouse tables per `docs/implementation/phase-49/storage-benchmark-report.md` and `storage/clickhouse/migrations/00001..00004` are `metrics_samples`, `logs`, `events`, `flows_raw`, and `otel_traces`.
3.  **Heuristic WAN byte ratios, unexported encoder, and stale bug note:** `collectors/internal/netflow/flowagg.go:114-124` calculates `estimateRawFlowBytes` / `estimateAggFlowBytes` using a fixed header plus string lengths, while `flowagg.go:42-77` exposes counters and `ReductionRatio()` based on those estimates. Meanwhile, `README.md:45` retains a stale warning claiming `netflow` JSON is written to protobuf `sitebuf`, even though `flowBatchToEnvelope` (`collectors/cmd/collectors/main.go:425-513`, called at `:784-802`) already encodes `ingestv1.Envelope.Events` and calls `proto.Marshal` (`TestFlowBatchToEnvelopeSitebufRoundTrip` at `collectors/cmd/collectors/main_test.go:190`). Because `flowBatchToEnvelope` and `defaultFlowChunkBytes` are unexported in `package main`, a shared benchmark package cannot import them until extracted into `collectors/internal/netflow`.
4.  **Compose resource caps and `lite` profile drift:** `deploy/compose/compose.yml` caps containers at `2,304 MiB` total (`kafka: 512m` `:8`, `clickhouse: 1024m` `:37`, `postgres: 384m` `:56`, `valkey: 128m` `:74`, `seaweedfs: 256m` `:88`), causing container OOMs before WSL2 host memory fills. `kafka` already specifies `profiles: [standard]` (`:4-5`), whereas `seaweedfs` (`:83-96`) omits it, contradicting `deploy/helm/zenvora/values-lite.yaml:7-8` (`seaweedfs.enabled: false`). Adding `profiles: [standard]` to `seaweedfs` also requires updating the unprofiled `podman compose -f deploy/compose/compose.yml up -d` command documented in `AGENTS.md:29`.
5.  **Unbounded competitor pricing assumptions:** Three of the five target competitors (IBM SevOne, BigPanda, Moogsoft) do not publish verifiable rate cards. Guessing point prices undermines stakeholder credibility.
6.  **Conflated release gate:** `57-05-PLAN.md:107` marks Phase 57 completion with `gate="blocking-human"` awaiting human PO sign-off, which prevents closing locally executable engineering scope while keeping production release `NOT_READY` until external validations finish.

## Prerequisite Cleanup (Isolated Before Phase 57)

Execute and commit these items separately (Wave 0) before starting Phase 57 implementation:

*   Verify baseline commit `e4cd2d8` and isolate or commit Wave 0 cleanup so its resulting commit SHA becomes the clean Phase 57 execution baseline in `57-CONTEXT.md`.
*   Diff untracked root `concepts_brief.md` and `design_draft.md` against `docs/designs/phase-56-storage-reliability.md`; merge any unique decisions into the canonical Phase 56 doc, then delete the root duplicates.
*   Add root `/test-results/` to `.gitignore` (note: `.gitignore:48` already ignores `ui/test-results/`, whereas `test-results/.last-run.json` at repo root is an untracked Playwright artifact per `STATE.md:83`).
*   Review `collectors/internal/storagepacks/hitachicm/README.md` and `gateway/cmd/gateway/README.md` against sibling directory contracts. Retain accurate docs in a separate commit; if factual inaccuracies are found, either correct them in the Wave 0 commit with cited `path:line` evidence or log them as follow-up issues rather than committing known-wrong contracts.
*   Commit `docs/validation/gsd-progress-status-2026-12-24.md` separately from Phase 57 implementation.

## Goals

*   **G1 — Reproducible Benchmark Harness & Capacity Guidance (`49-28`, `49-29`, `P57-01`, `P57-02` → `§1`, `§2`):** Extend `ScaleReport` (`tests/load/main.go:252-282`) and `-report-path` (`:1182`), add `-ch-bench` / `-ch-bench-json` to `tests/load/main.go` calling `tests/load/ch_benchmark.go`, add `-SkipBuild` and `-JsonOut` to `scripts/check-agent-footprint.ps1`, and capture host/WSL2/container metadata via `scripts/collect-bench-env.ps1` with `LOCAL_WINDOWS_PODMAN` metadata.
*   **G2 — Compose Profile Parity & Benchmark Override (`§1`):** Gate `seaweedfs` (`deploy/compose/compose.yml:83-96`) on `profiles: [standard]` to match `kafka` (`:4-5`) and Helm `lite`, update `AGENTS.md:29` to document `--profile standard` vs `--profile lite`, preserve stock `mem_limit` values (`2,304 MiB`), and add optional `deploy/compose/compose.bench.yml`.
*   **G3 — Phase 56 Documentation Repair & Reuse (`49-34`, `P57-07` → `§5`):** Fix ClickHouse `ALTER TABLE ... FREEZE` table names in `docs/implementation/phase-49/upgrade-and-rollback-guide.md:42, 43, 44, 46` and link to (do not duplicate) Phase 56 storage benchmark, security review, runbook, and rollback artifacts.
*   **G4 — End-to-End WAN Efficiency Proof (`49-30`, `P57-03` → `§3`):** Extract `flowBatchToEnvelope` and `defaultFlowChunkBytes` out of `collectors/cmd/collectors/main.go:425-513` into `collectors/internal/netflow`, remove the stale `README.md:45` warning, build shared `collectors/internal/wanbench` + `collectors/cmd/wan-bench`, report 3 decomposed byte ratios (tuple collapse, `EventRecord` protobuf overhead, `gzip` wire compression) plus SNMP clear/recovery preservation, and label in-process 50ms RTT / 5% loss `SIMULATED` and Linux `tc netem` `DEFERRED_TO_REAL_SERVER_VALIDATION`.
*   **G5 — Editable JSON TCO Calculator (`49-28`, `49-31`, `P57-04` → `§4`):** Deliver stdlib-only `scripts/tco_calculator.py`, `scripts/tests/test_tco_calculator.py` (wired into `scripts/test-all.ps1:37`), `docs/implementation/phase-49/tco-assumptions.json`, `tco-results.md`, and `tco-results.csv`, implementing `TCO = licensing + hardware + storage + WAN + operations` across `lite` and `distributed` profiles at 50 / 1,000 / 10,000 hosts with breakeven thresholds for `UNKNOWN` vendors.
*   **G6 — 17-Scenario E2E Conformance & Failure Matrix (`49-32`, `P57-05` → `§5`):** Execute all locally feasible scenarios via `scripts/verify-phase57-matrix.ps1` (including local `MockServiceNowServer` for Scenario 4a) and write `docs/implementation/phase-49/end-to-end-test-report.md` with traceable outputs and `DEFERRED_TO_REAL_SERVER_VALIDATION` for external/hardware/multi-node checks.
*   **G7 — Non-Author Review & Two-Stage Release Gate (`49-33`, `49-34`, `P57-06`, `P57-07` → `§6`):** Dispatch independent non-author `gsd-code-reviewer` and `gsd-security-auditor` against the 11-point `49-33` checklist (`docs/implementation/phase-49/independent-review-report.md`) and publish `docs/implementation/phase-49/phase-49-completion-report.md` separating Stage 1 (`LOCAL_COMPLETE`) from Stage 2 Production Release (`NOT_READY` / `DEFERRED_TO_REAL_SERVER_VALIDATION`).

### Pre-Execution Gate

Phase 57 execution begins only after all four checks pass:

1.  Wave 0 cleanup commit SHA is confirmed and recorded as the Phase 57 baseline.
2.  Working tree is clean or remaining non-Phase-57 items are isolated outside Phase 57 commits.
3.  `57-CONTEXT.md`, `57-VALIDATION.md`, `STATE.md`, and `57-01-PLAN.md`..`57-05-PLAN.md` agree with this design.
4.  Acceptance criteria, report filenames, script count, and 8-label evidence classifications match across all five plans.

## Non-Goals

*   Building a web UI, desktop app, or spreadsheet workbook for the TCO calculator in Phase 57.
*   Fabricating point list prices for competitors without public rate cards.
*   Building PowerShell multi-node HA simulators or external SaaS sandboxes for Scenarios 4b and 17.
*   Claiming production capacity, multi-node HA, or SLA compliance from `LOCAL_WINDOWS_PODMAN` measurements.
*   Marking human security reviews, Linux `-race` CI runs, real WAN `tc netem` tests, or production soak tests as passed or approved.
*   Rewriting or duplicating completed Phase 56 benchmark, security, or runbook documents.
*   Mixing Wave 0 untracked file cleanup into Phase 57 deliverable commits.

## Open Questions

None. All architectural, taxonomy, path, script-consolidation, and gate decisions are locked for planning.

## Critical User Journeys (CUJs)

### CUJ 1: Reproducible Local Load & Storage Benchmark (`G1`, `G2`)

*   **Given**: Wave 0 baseline commit is verified, Compose services are healthy, and pre-flight captures host CPU/RAM, WSL2 limits, container limits (stock or `compose.bench.yml`), and a single `check-agent-footprint.ps1 -SkipBuild -JsonOut` snapshot.
*   **When**: An operator runs the bounded probe + warmup + hold + post-drain step-load sequence (`10% -> 25% -> 50% -> 100%`) using `tests/load` (`-report-path`, `-env-json`, `-step-fraction`) and `-ch-bench -ch-bench-json`.
*   **Then**: The harness writes JSON metrics tagged `LOAD_TESTED` with `LOCAL_WINDOWS_PODMAN` metadata, computes hardware-normalized unit ratios (`bytes/sample`, `CPU-ms/1k samples`, `RSS MB/10k active series`), and classifies each workload as `PASS`, `FAIL_ZENVORA` (monotonic post-drain RSS/queue growth across `25% -> 50%`), or `INCONCLUSIVE_HOST_LIMIT` (exhaustion at `100%` after clean `25%`/`50%` drain; non-blocking for Stage 1 `LOCAL_COMPLETE`).

### CUJ 2: End-to-End WAN Efficiency Verification (`G4`)

*   **Given**: `flowBatchToEnvelope` and `defaultFlowChunkBytes` are extracted from `collectors/cmd/collectors/main.go:425-513` into `collectors/internal/netflow` and called by both production code (`main.go:784-802`) and `collectors/internal/wanbench`.
*   **When**: An engineer runs `go -C collectors run ./cmd/wan-bench -json-out ..\ai-workspace\scratch\wan-bench.json` against the pinned `100,000`-flow / `10,000`-trap deterministic corpus with optional in-process 50ms RTT / 5% loss fault injection.
*   **Then**: The CLI validates `proto.Unmarshal` on dequeue, reports the 3 decomposed byte ratios (tuple collapse, `EventRecord` protobuf overhead, `gzip` wire compression), confirms zero dropped clear/recovery pairs, tags fault-injection runs `SIMULATED`, and lists Linux `tc netem` as `DEFERRED_TO_REAL_SERVER_VALIDATION`.

### CUJ 3: Editable JSON TCO Calculation & Customer Quote Rerun (`G5`)

*   **Given**: `docs/implementation/phase-49/tco-assumptions.json` holds editable infrastructure, storage, backup, WAN, stepped ops/DBA FTE, and dated competitor pricing entries (`PUBLICLY_VERIFIED`, `ESTIMATED`, or `UNKNOWN`).
*   **When**: A stakeholder edits a copy of the JSON file and runs `api\.venv\Scripts\python.exe scripts\tco_calculator.py --assumptions <path> --scale-report <path> --ch-bench <path> --wan-bench <path>`.
*   **Then**: The CLI deterministically regenerates `tco-results.md` and `tco-results.csv` with the 5-component equation across `lite` and `distributed` profiles at 50, 1,000, and 10,000 hosts, preserving every confidence label and computing breakeven thresholds for `UNKNOWN` vendors.

### CUJ 4: 17-Scenario E2E Matrix & Two-Stage Release Gate (`G3`, `G6`, `G7`)

*   **Given**: Local Podman Compose services are running, WAN and load benchmarks are complete, and `upgrade-and-rollback-guide.md:42, 43, 44, 46` table names are fixed.
*   **When**: The operator runs `scripts\verify-phase57-matrix.ps1`, dispatches non-author `gsd-code-reviewer` and `gsd-security-auditor` reviews against the 11-point `49-33` checklist, and compiles `phase-49-completion-report.md`.
*   **Then**: All 17 scenarios appear in `end-to-end-test-report.md` with evidence labels and traceable paths. Stage 1 (`LOCAL_COMPLETE`) requires passing local checks with zero open Critical/High local findings (`INCONCLUSIVE_HOST_LIMIT` at `100%` does not block when `25%`/`50%` pass). Stage 2 (Production Release Gate) stays `NOT_READY` / `DEFERRED_TO_REAL_SERVER_VALIDATION`, linking to `docs/validation/real-server-validation-register.md`.

## Technical Plan (Architecture)

Phase 57 connects existing repository harnesses into one measurement-to-report pipeline with three consolidated PowerShell scripts (`check-agent-footprint.ps1`, `collect-bench-env.ps1`, `verify-phase57-matrix.ps1`) and zero duplicate load or WAN generators.

```mermaid
flowchart LR
    subgraph PreFlight["Pre-Flight & Infra"]
        PF["collect-bench-env.ps1<br/>(Host / WSL2 / Podman Limits)"]
        FP["check-agent-footprint.ps1<br/>(-SkipBuild -JsonOut)"]
        CMP["deploy/compose/compose.yml<br/>(+ optional compose.bench.yml)"]
        UPG["upgrade-and-rollback-guide.md<br/>(Fixed CH FREEZE tables)"]
    end

    subgraph Measure["Local Measurements (LOCAL_WINDOWS_PODMAN)"]
        LH["tests/load/main.go<br/>(ScaleReport, -report-path)<br/>probe + 10%→25%→50%→100%"]
        CH["tests/load/ch_benchmark.go<br/>(-ch-bench -ch-bench-json)"]
        WB["collectors/internal/wanbench<br/>(netflow→flowagg→proto sitebuf<br/>+ snmptrap + SIMULATED fault)"]
    end

    subgraph TCO["TCO Model (Python Stdlib CLI)"]
        AS["docs/implementation/phase-49/<br/>tco-assumptions.json<br/>(+ custom --assumptions)"]
        TC["scripts/tco_calculator.py"]
        TR["tco-results.md<br/>tco-results.csv"]
    end

    subgraph Gate["E2E, Review & Two-Stage Gate"]
        E2E["verify-phase57-matrix.ps1<br/>→ end-to-end-test-report.md"]
        REV["Non-Author AI Review (49-33)<br/>→ independent-review-report.md"]
        REL["phase-49-completion-report.md<br/>Stage 1: LOCAL_COMPLETE<br/>Stage 2: NOT_READY (DEFERRED)"]
    end

    PF --> LH
    PF --> CH
    PF --> E2E
    FP --> REL
    CMP --> LH
    CMP --> CH
    CMP --> E2E
    UPG --> E2E
    UPG --> REL
    LH -->|"--scale-report JSON"| TC
    CH -->|"--ch-bench JSON"| TC
    WB -->|"--wan-bench JSON"| TC
    AS --> TC
    TC --> TR
    TR --> REL
    E2E --> REL
    REV --> REL
```

### §1. Pre-Flight Snapshot, Script Consolidation & Compose Profile Parity

*   **PowerShell script cap (3 scripts total):** Phase 57 retains only `scripts/check-agent-footprint.ps1`, `scripts/collect-bench-env.ps1`, and `scripts/verify-phase57-matrix.ps1`. Older `57-02-PLAN.md` scripts (`sample-resource-budgets.ps1`, `run-tco-benchmark.ps1`, and intermediate `resource-budgets.json`) are dropped; typed Go JSON outputs feed `scripts/tco_calculator.py` and `capacity-guidance.md` directly.
*   **Agent footprint (`scripts/check-agent-footprint.ps1`):** Add `-SkipBuild` and `-JsonOut <path>`.
    *   If `-SkipBuild` is set and the release binary is missing, fail fast (exit code `1`) rather than silently rebuilding.
    *   Auto-create the parent directory for `-JsonOut` if absent.
    *   Emit secret-free JSON containing `timestamp` (ISO 8601 UTC), `git_head`, `binary_path`, `binary_sha256`, `binary_mtime_utc`, `measured_process`, `binary_bytes`, `working_set_bytes`, `private_bytes`, `max_binary_bytes`, `max_rss_bytes`, and `pass`.
    *   Preserve existing console text output and exit codes when `-JsonOut` is omitted.
*   **Environment collector (`scripts/collect-bench-env.ps1`):**
    *   Parameters: `-JsonOut <path>` (required), `-ComposeFiles <string[]>` (default `@("deploy\compose\compose.yml")`), `-Profile <string>` (default `"standard"`).
    *   JSON schema: `environment` (`"LOCAL_WINDOWS_PODMAN"`), `timestamp_utc`, `git_head`, `cpu_logical_cores`, `host_ram_total_mb`, `host_ram_free_mb`, `wslconfig_present`, `wsl2_mem_limit_mb` (with note defaulting to 50% host RAM when `%USERPROFILE%\.wslconfig` is absent), `compose_files`, `compose_profile`, `wsl2_ram_headroom_ok` (boolean checking total container `mem_limit <= 0.85 * wsl2_mem_limit_mb`), `containers` (name, `status`, `health`, `mem_limit_mb`, `mem_usage_mb`, `cpu_pct`), and `warnings[]`.
    *   Missing-tool fallback: if `podman` is unavailable or stopped, record `containers: []` and append a warning entry instead of throwing or fabricating metrics. Handle both JSON array and NDJSON output from `podman stats --no-stream --format json`.
*   **Compose `lite` profile fix (`deploy/compose/compose.yml` + `AGENTS.md:29`):**
    *   `kafka` is already gated on `profiles: [standard]` (`deploy/compose/compose.yml:4-5`).
    *   Add `profiles: [standard]` to `seaweedfs` (`:83-96`) so `--profile lite` matches `deploy/helm/zenvora/values-lite.yaml:7-8` (`seaweedfs.enabled: false`).
    *   Update `AGENTS.md:29` so the local dev stack command specifies `--profile standard` for full stack (Kafka + SeaweedFS) and notes `--profile lite` excludes both.
*   **Stock limits vs. `deploy/compose/compose.bench.yml`:**
    *   Preserve stock `mem_limit` values in `deploy/compose/compose.yml` (`kafka: 512m`, `clickhouse: 1024m`, `postgres: 384m`, `valkey: 128m`, `seaweedfs: 256m`; total `2,304 MiB`).
    *   Define concrete opt-in allocations in `deploy/compose/compose.bench.yml` anchored to Helm `values-lite.yaml` / `standard` ratios, keeping `KAFKA_HEAP_OPTS <= 75%` of container cap:
        *   `kafka`: `mem_limit: 1536m`, `KAFKA_HEAP_OPTS: "-Xmx1024m -Xms512m"` (`66.7%` heap ratio).
        *   `clickhouse`: `mem_limit: 4096m`.
        *   `postgres`: `mem_limit: 1024m`.
        *   `valkey`: `mem_limit: 256m`.
        *   `seaweedfs`: `mem_limit: 512m`.
        *   Total `standard` bench cap: `7,424 MiB` (`5,376 MiB` under `lite`, excluding Kafka and SeaweedFS).
    *   Pre-flight enforces `total_mem_limit_mb <= 0.85 * wsl2_mem_limit_mb` (on a 16 GiB WSL2 limit, `7,424 / 16,384 = 45.3%`; on an 8 GiB limit, `7,424 / 8,192 = 90.6%`, flagging `wsl2_ram_headroom_ok: false` so the operator runs stock or `lite` instead of triggering a WSL2 OOM).

### §2. Load & ClickHouse Storage Benchmark Harness (`49-28`, `49-29`)

*   **`tests/load/main.go` flags and `ScaleReport` extension (`:252-282`):**
    *   Reuse `-report-path` (`:1182`), `-series-target` (`:1177`), and `-churn-interval` (`:1178`).
    *   Add flags:
        *   `-env-json <path>` — optional path to `collect-bench-env.ps1` JSON embedded in `ScaleReport.Environment`.
        *   `-step-fraction <float>` — optional fraction tag (`0.10`, `0.25`, `0.50`, `1.00`) for step-load runs.
        *   `-ch-bench` — runs `RunClickHouseBenchmark` against the live ClickHouse endpoint (or simulated codec mode when `-ch-bench-mode simulated`).
        *   `-ch-bench-json <path>` — writes `BenchmarkReport` JSON with snake_case tags.
    *   Extend `ScaleReport` with:
        *   `EvidenceLabel string` (`json:"evidence_label"`, default `"LOAD_TESTED"`).
        *   `Outcome string` (`json:"outcome"`, one of `PASS`, `FAIL_ZENVORA`, `INCONCLUSIVE_HOST_LIMIT`).
        *   `StepFraction float64` (`json:"step_fraction,omitempty"`).
        *   `Environment *BenchEnv` (`json:"environment,omitempty"`).
        *   `CPUMsPer1kSamples float64` (`json:"cpu_ms_per_1k_samples,omitempty"`): `(delta_cpu_seconds * 1000.0) / (accepted_samples / 1000.0)`.
        *   `RSSMBPer10kSeries float64` (`json:"rss_mb_per_10k_series,omitempty"`): `(steady_rss_bytes / 1048576.0) / (active_series / 10000.0)`.
    *   Extend `StageSnapshot` (referenced by `ScaleReport.Stages []StageSnapshot` at `tests/load/main.go:279`) with phase markers: `phase` (`"probe" | "warmup" | "hold" | "post_drain"`), `step_fraction`, `baseline_rss_mb`, `post_drain_rss_mb`, `post_drain_queue_depth`, and `drain_duration_ms`.
*   **ClickHouse benchmark (`tests/load/ch_benchmark.go:28-41`):**
    *   Add snake_case `json:"..."` tags to all `BenchmarkReport` fields (`codec`, `async_insert`, `rows`, `bytes_on_disk`, `uncompressed_bytes`, `compression_ratio`, `insert_rows_per_sec`, `query_p95_ms`, `parts_count`, `rollup_delta_pct`, `mode`, `evidence_label`, `notes`).
    *   Map `Mode` (`:39`, `"SIMULATED" | "LIVE_COMPOSE"`) to `evidence_label`: `"SIMULATED"` -> `"SIMULATED"`, `"LIVE_COMPOSE"` -> `"LOCAL_INTEGRATION_TESTED"` (or `"LOAD_TESTED"` when run as part of sustained step load).
*   **Bounded knee-probe & post-drain leak rule:**
    *   Step 0 (`probe`): run a bounded 60-second ramp starting at the target pilot rate (`500 samples/s` default) doubling until p95 ingest latency exceeds `500ms`, drop rate exceeds `1%`, or container memory hits `85%` of `mem_limit` — capped at `10,000 samples/s` local ceiling. The achieved rate is `local_knee_rps`.
    *   Steps 1–4: run `10%`, `25%`, `50%`, and `100%` of `local_knee_rps`, each consisting of `warmup` (30s) -> `hold` (120s) -> `drain` until `queue_depth <= baseline + 5%` (max 60s), recording `post_drain` RSS and queue depth.
    *   Outcome mapping matrix:
        *   Any wrong data, missing events, tenant leakage, query failure, crash, or monotonic `post_drain_rss_mb` / `post_drain_queue_depth` growth across `25% -> 50%` (> `5%` net growth after drain) → `FAIL_ZENVORA`.
        *   Flat `post_drain` baseline at `25%` and `50%` followed by container OOM, WSL2 exhaustion, or host saturation at `100%` → `INCONCLUSIVE_HOST_LIMIT` (does **not** block Stage 1 `LOCAL_COMPLETE`).
        *   All steps pass correctness and bounded post-drain checks → `PASS`.
*   **Signal coverage boundary:**
    *   Measured locally: `metrics` (`tests/load/main.go`), `flows` and `snmptrap` (`collectors/internal/wanbench`), and ClickHouse storage codecs (`tests/load/ch_benchmark.go`).
    *   Modeled (not load-generated locally): `logs`, `events`, and `traces` volume assumptions in `tco-assumptions.json`, clearly tagged as modeled.
*   **Unit tests:** Extend `tests/load/load_test.go` to test `Outcome` classification, `CPUMsPer1kSamples`/`RSSMBPer10kSeries` formulas, `post_drain` leak detection, and JSON marshaling tags for both `ScaleReport` and `BenchmarkReport`.

### §3. End-to-End WAN Efficiency Benchmark (`49-30`)

*   **Extract `flowBatchToEnvelope` out of `package main`:**
    *   `collectors/cmd/collectors/main.go:425-513` (`flowBatchToEnvelope` and `defaultFlowChunkBytes`) is currently unexported inside `package main`, so Go forbids importing it from `collectors/internal/wanbench`.
    *   Move `flowBatchToEnvelope` and `defaultFlowChunkBytes` into an exported helper (`FlowBatchToEnvelope`, `DefaultFlowChunkBytes`) in `collectors/internal/netflow`.
    *   Update `collectors/cmd/collectors/main.go:784-802` to call `netflow.FlowBatchToEnvelope`. Keep `TestFlowBatchToEnvelopeSitebufRoundTrip` (`collectors/cmd/collectors/main_test.go:190`) passing unchanged.
    *   Remove the stale warning in `README.md:45` (`netflow JSON written to protobuf sitebuf in collectors/cmd/collectors`).
*   **Shared `collectors/internal/wanbench` package + `collectors/cmd/wan-bench` CLI:**
    *   Pinned deterministic corpus (defaults configurable via flags):
        *   `--flows 100000` (synthetic NetFlow v9/IPFIX tuples with realistic repeat ratios across 50 exporters).
        *   `--traps 10000` (synthetic SNMP traps including 1,000 paired clear/recovery transitions).
        *   `--seed 20261224` (deterministic PRNG).
        *   `--gzip=true` (exercises `sitebuf` `zsb1FlagGzip` at `gzip.DefaultCompression` level `6`).
        *   `--simulate-wan` (optional in-process 50ms RTT / 5% packet loss injector; labels output `SIMULATED`).
        *   `--sitebuf-max-bytes 67108864` (64 MiB bounded temp dir cleaned up after run).
        *   `--json-out <path>` (secret-free JSON report).
    *   Raw JSON baseline shape: `json.Marshal` of the unaggregated `[]netflow.FlowRecord` slice.
    *   **Decompose WAN byte reduction into 3 separate ratios** (because `collectors/cmd/collectors/main.go:467-492` double-encodes each flow into `Summary` plus a 14-entry `map[string]string`):
        1.  `tuple_collapse_ratio`: `RecordsIn / max(1, RecordsOut)` from `flowagg.AggregatorStats` (`flowagg.go:42-77`).
        2.  `encoding_overhead_ratio`: `proto.Marshal(ingestv1.Envelope)` bytes / heuristic `flowagg.AggregatedBytesOut` (`flowagg.go:114-124`).
        3.  `gzip_compression_ratio`: uncompressed `Envelope` protobuf bytes / `sitebuf` on-wire gzipped bytes (`zsb1FlagGzip`).
        *   Also report `end_to_end_ratio` = `raw_json_bytes / sitebuf_wire_bytes`.
    *   Fidelity & delay counters: assert `proto.Unmarshal` succeeds on every dequeued envelope; assert `clear_recovery_pairs_in == clear_recovery_pairs_out` (`0` dropped); record `max_aggregation_delay_ms`, `evicted_count`, `global_full_no_victim`, `backpressured`, and `replay_rate` from `sitebuf.BufferStats`.
    *   Evidence labels: non-fault-injected run = `CONTRACT_TESTED`; in-process 50ms RTT / 5% loss run = `SIMULATED`; Linux `tc netem` testing = `DEFERRED_TO_REAL_SERVER_VALIDATION`.

### §4. Editable JSON TCO Calculator (`49-28`, `49-31`)

*   **5-component TCO equation:**
    $$\text{TCO}_{\text{monthly}} = \text{licensing} + \text{hardware} + \text{storage} + \text{WAN} + \text{operations}$$
    Reported per component, total monthly, annual, and `$/host/month` across `lite` (single-node, no Kafka/SeaweedFS) and `distributed` (Kafka KRaft + SeaweedFS cold archive) profiles at **50**, **1,000**, and **10,000** hosts.
*   **Canonical artifact paths (`docs/implementation/phase-49/`):**
    *   `tco-assumptions.json` — all editable inputs outside Python source.
    *   `tco-results.md` — generated human-readable report.
    *   `tco-results.csv` — generated machine-readable comparison table.
*   **Python stdlib-only CLI (`scripts/tco_calculator.py`):**
    *   Flags:
        *   `--assumptions <path>` (default `docs/implementation/phase-49/tco-assumptions.json`).
        *   `--md-out <path>` (default `docs/implementation/phase-49/tco-results.md`).
        *   `--csv-out <path>` (default `docs/implementation/phase-49/tco-results.csv`).
        *   `--scale-report <path>` (optional typed `ScaleReport` JSON from `tests/load/main.go`).
        *   `--ch-bench <path>` (optional typed `BenchmarkReport` JSON from `tests/load/main.go -ch-bench-json`).
        *   `--wan-bench <path>` (optional typed WAN report JSON from `collectors/cmd/wan-bench`).
*   **`tco-assumptions.json` schema:**
    ```json
    {
      "schema_version": "1.0",
      "generated_date": "2026-12-24",
      "currency": "USD",
      "estate_tiers_hosts": [50, 1000, 10000],
      "profiles": {
        "lite": { "kafka_enabled": false, "seaweedfs_enabled": false, "max_recommended_hosts": 500 },
        "distributed": { "kafka_enabled": true, "seaweedfs_enabled": true, "max_recommended_hosts": 10000 }
      },
      "zenvora_unit_costs": {
        "vcpu_monthly_usd": { "value": 30.0, "source_date": "2026-12-24", "source": "internal_assumption", "confidence": "ESTIMATED" },
        "ram_gb_monthly_usd": { "value": 4.0, "source_date": "2026-12-24", "source": "internal_assumption", "confidence": "ESTIMATED" },
        "nvme_gb_monthly_usd": { "value": 0.12, "source_date": "2026-12-24", "source": "internal_assumption", "confidence": "ESTIMATED" },
        "object_gb_monthly_usd": { "value": 0.023, "source_date": "2026-12-24", "source": "internal_assumption", "confidence": "ESTIMATED" },
        "wan_egress_gb_usd": { "value": 0.05, "source_date": "2026-12-24", "source": "internal_assumption", "confidence": "ESTIMATED" },
        "fte_annual_loaded_usd": { "value": 160000.0, "source_date": "2026-12-24", "source": "internal_assumption", "confidence": "ESTIMATED" }
      },
      "retention_days": { "metrics_raw": 30, "metrics_rollups": 365, "logs": 14, "events": 90, "flows_hot": 7, "flows_cold": 180 },
      "modeled_signals_per_host_day_mb": { "logs": 50, "events": 5, "traces": 25 },
      "ops_fte_by_tier": { "50": 0.25, "1000": 0.5, "10000": 1.5 },
      "competitors": [
        { "name": "LogicMonitor", "confidence": "PUBLICLY_VERIFIED", "source_date": "2026-12-16", "source_url": "ai-workspace/competitor-replacement-research.md", "price_per_unit_month_low": 16.0, "price_per_unit_month_high": 53.0 },
        { "name": "ScienceLogic SL1", "confidence": "ESTIMATED", "source_date": "2026-12-16", "source_url": "ai-workspace/competitor-replacement-research.md", "price_per_unit_month_low": null, "price_per_unit_month_high": null },
        { "name": "IBM SevOne", "confidence": "UNKNOWN", "source_date": "2026-12-16", "source_url": "ai-workspace/competitor-replacement-research.md" },
        { "name": "BigPanda", "confidence": "UNKNOWN", "source_date": "2026-12-16", "source_url": "ai-workspace/competitor-replacement-research.md" },
        { "name": "Moogsoft", "confidence": "UNKNOWN", "source_date": "2026-12-16", "source_url": "ai-workspace/competitor-replacement-research.md" }
      ]
    }
    ```
*   **Breakeven formula for `UNKNOWN` vendors:**
    $$\text{breakeven\_per\_host\_month}(\text{target\_multiple}) = \frac{\text{Zenvora TCO}_{\text{monthly}} \times \text{target\_multiple}}{\text{hosts}}$$
    Emit breakeven thresholds at `1x` (parity) and `5x` savings so buyers can compare private vendor quotes directly without fabricated list prices.
*   **CSV schema (`tco-results.csv`):**
    *   Header: `profile,hosts,vendor,confidence,source_date,licensing_usd_mo,hardware_usd_mo,storage_usd_mo,wan_usd_mo,operations_usd_mo,total_usd_mo,per_host_usd_mo,savings_multiple_vs_zenvora,breakeven_1x_usd_host_mo,breakeven_5x_usd_host_mo`
    *   Ordering: sorted by `(profile, hosts, vendor)` with `Zenvora` first per `(profile, hosts)`.
    *   Rounding: currency rounded to 2 decimal places (`%.2f`); multiples rounded to 2 decimals; empty cell for unavailable `UNKNOWN` vendor cost columns.
*   **Unit tests (`scripts/tests/test_tco_calculator.py`):**
    *   Canonical path matches `57-04-PLAN.md:10`. Wire `scripts/tests` into `scripts/test-all.ps1:37` (`api/tests connectors/tests ai/tests scripts/tests -q`).
    *   Assert schema validation rejects missing `confidence` / `source_date`, byte-identical output across repeated runs, custom `--assumptions` override propagation, exact `5`-component summation, and `UNKNOWN` breakeven math.

### §5. Phase 56 Doc Repair & 17-Scenario E2E Matrix (`49-32`)

*   **Phase 56 rollback doc fix:** Edit `docs/implementation/phase-49/upgrade-and-rollback-guide.md:42, 43, 44, 46` to replace nonexistent `metrics_raw`, `logs_raw`, `events_raw`, `traces_raw` with `metrics_samples`, `logs`, `events`, `otel_traces` (leaving valid `flows_raw` on line `45`).
*   **Phase 54–56 artifact pre-flight checks in `scripts/verify-phase57-matrix.ps1`:** Verify presence of `LiteSink` durable WAL, `sitebuf` gzip framing, `shard/lease.go`, and `RestoreFlows` before running scenarios; mark any unmet dependency `BLOCKED_ON_PHASE_54_56` rather than reporting a pass.
*   **17-Scenario E2E Disposition Table (`scripts/verify-phase57-matrix.ps1` → `docs/implementation/phase-49/end-to-end-test-report.md`):**

| # | Scenario | Runner / Command | Output / Artifact | Evidence Label | Disposition |
| --- | --- | --- | --- | --- | --- |
| 1 | Native host agent ingestion | `scripts\verify-vertical-slice.ps1` | `end-to-end-test-report.md#s1` | `LOCAL_INTEGRATION_TESTED` | Local |
| 2 | Agentless collector polling | `go -C collectors test ./internal/...` | `end-to-end-test-report.md#s2` | `UNIT_TESTED` | Local |
| 3 | Site Collector forwarding | `go -C collectors run ./cmd/wan-bench` | `ai-workspace/scratch/wan-bench.json` | `CONTRACT_TESTED` | Local |
| 4a | External connector sync (`MockServiceNowServer`) | `api\.venv\Scripts\python.exe -m pytest connectors/tests -q` | `end-to-end-test-report.md#s4a` | `CONTRACT_TESTED` | Local |
| 4b | External connector sync (live SaaS tenant) | N/A (requires vendor sandbox) | `real-server-validation-register.md` | `DEFERRED_TO_REAL_SERVER_VALIDATION` | Deferred |
| 5 | Entity resolution & provenance | `api\.venv\Scripts\python.exe -m pytest connectors/tests -k resolution` | `end-to-end-test-report.md#s5` | `UNIT_TESTED` | Local |
| 6 | Attribute conflict handling | `api\.venv\Scripts\python.exe -m pytest tests/contracts/test_phase48_conformance.py -q` | `end-to-end-test-report.md#s6` | `CONTRACT_TESTED` | Local |
| 7 | Metric/log/event normalization | `api\.venv\Scripts\python.exe -m pytest api/tests -k normalize` | `end-to-end-test-report.md#s7` | `UNIT_TESTED` | Local |
| 8 | Local persistence & local-first reads | `scripts\verify-api-e2e.ps1` | `end-to-end-test-report.md#s8` | `LOCAL_INTEGRATION_TESTED` | Local |
| 9 | Cross-tenant isolation | `go -C tests test -count=1 ./isolation/...` | `end-to-end-test-report.md#s9` | `LOCAL_INTEGRATION_TESTED` | Local |
| 10 | Duplicate delivery, retry, replay & tombstones | `go -C collectors test ./internal/sitebuf/...` | `end-to-end-test-report.md#s10` | `UNIT_TESTED` | Local |
| 11 | Stale source, auth expiry, outage & recovery | `api\.venv\Scripts\python.exe -m pytest connectors/tests -k auth` | `end-to-end-test-report.md#s11` | `SIMULATED` | Local |
| 12 | Site Collector disk-full, restart & WAN outage | `go -C collectors run ./cmd/wan-bench -simulate-wan` | `ai-workspace/scratch/wan-bench-sim.json` | `SIMULATED` | Local |
| 13 | Lite profile (Kafka & SeaweedFS absent) | `podman compose -f deploy/compose/compose.yml --profile lite config --services` | `end-to-end-test-report.md#s13` | `LOCAL_INTEGRATION_TESTED` | Local |
| 14 | Distributed profile (Kafka + SeaweedFS present) | `podman compose -f deploy/compose/compose.yml --profile standard config --services` | `end-to-end-test-report.md#s14` | `LOCAL_INTEGRATION_TESTED` | Local |
| 15 | Schema evolution & mixed-version compatibility | `go -C storage test -short ./...` | `end-to-end-test-report.md#s15` | `CONTRACT_TESTED` | Local |
| 16 | Retention, rollup & archive restore | `go -C tests test -count=1 ./load/...` + `upgrade-and-rollback-guide.md` | `end-to-end-test-report.md#s16` | `LOCAL_INTEGRATION_TESTED` | Local |
| 17 | Multi-node HA rebalance & fenced failover | N/A (requires multi-node cluster) | `real-server-validation-register.md` | `DEFERRED_TO_REAL_SERVER_VALIDATION` | Deferred |

### §6. Independent Non-Author Review & Two-Stage Release Gate (`49-33`, `49-34`)

*   **Reviewer isolation (`49-33`):** Dispatch independent fresh-context subagents (`gsd-code-reviewer` and `gsd-security-auditor`) that did not author Phase 57 code or scripts.
*   **11-point `49-33` checklist** (recorded in `docs/implementation/phase-49/independent-review-report.md`):
    1.  ADR and contract conformance
    2.  Duplication and abandoned paths
    3.  API and schema compatibility
    4.  Migration and rollback correctness (including fixed `upgrade-and-rollback-guide.md`)
    5.  Identity and tenant boundaries
    6.  Secret handling and outbound network controls
    7.  Queue and spool resource limits
    8.  HA ownership and replay correctness
    9.  Data retention and deletion
    10. Observability and operational runbooks
    11. Benchmark, WAN, and TCO assumption validity (explicitly reviewing generated `tco-results.md` and `capacity-guidance.md`)
*   **Remediation loop:** Fix any Critical or High findings, then re-run `scripts\test-all.ps1` and paste exact post-remediation pass/fail/skip output into `independent-review-report.md`.
*   **Conditional verdicts & two-stage release gate (`49-34` → `docs/implementation/phase-49/phase-49-completion-report.md`):**
    *   `SECURITY_REVIEWED` is applied **only if** both independent reviewers complete with zero open Critical/High local findings.
    *   **Stage 1 — Local Scope Gate:** Reaches `LOCAL_COMPLETE` **only if** all locally executable scenarios, WAN proof, TCO CLI determinism check, `25%`/`50%` step-load checks, and `49-33` review pass (`INCONCLUSIVE_HOST_LIMIT` at `100%` on `LOCAL_WINDOWS_PODMAN` does not block Stage 1).
    *   **Stage 2 — Production Release Gate:** Remains `NOT_READY` / `DEFERRED_TO_REAL_SERVER_VALIDATION`, linking every unresolved human security, Linux `-race`, real WAN `tc netem`, multi-node HA, live SaaS (4b), and 10k-host soak item to `docs/validation/real-server-validation-register.md`.

## Alternatives Considered

### Alternative A: Web UI, Desktop App, or Spreadsheet Workbook for the TCO Calculator

*   **Pros**: Interactive sliders and charts are easier for non-technical buyers to explore without running Python.
*   **Cons**: Adds frontend build/test maintenance, styling decisions, and state duplication before the underlying TCO model and pricing assumptions are validated with stakeholders.
*   **Reason for Rejection**: Keeping Phase 57 on a stdlib-only Python CLI (`scripts/tco_calculator.py`) with editable JSON and deterministic Markdown/CSV avoids UI scope drift until after the hosted pilot milestone.

### Alternative B: Parallel `BenchmarkResult`, `-json-out`, and `-cardinality` Flags in `tests/load/main.go`

*   **Pros**: Matches older `57-01-PLAN.md` draft text without updating flag names.
*   **Cons**: Duplicates the existing `ScaleReport` struct (`tests/load/main.go:252-282`), `-report-path` (`:1182`), `-series-target` (`:1177`), and `-churn-interval` (`:1178`), splitting callers across two JSON formats.
*   **Reason for Rejection**: Extending `ScaleReport` and `-report-path` in place preserves one schema and one CLI contract.

### Alternative C: Point-Price Estimates for Competitors Without Public Rate Cards

*   **Pros**: Produces a single bar-chart comparison across all five competitors.
*   **Cons**: Estimating point list prices for IBM SevOne, BigPanda, or Moogsoft without public citations undermines auditability and violates repository honest-reporting rules.
*   **Reason for Rejection**: Tagging every competitor entry `PUBLICLY_VERIFIED`, `ESTIMATED`, or `UNKNOWN` and emitting `1x`/`5x` breakeven thresholds for `UNKNOWN` vendors gives buyers actionable math without guessed prices.

### Alternative D: Single Fixed-RPS Benchmark Run

*   **Pros**: Shorter runtime and simpler runner script than a four-step ramp.
*   **Cons**: Cannot distinguish a memory leak or unbounded queue (`FAIL_ZENVORA`) from a container `mem_limit` or WSL2 host ceiling (`INCONCLUSIVE_HOST_LIMIT`).
*   **Reason for Rejection**: A bounded probe plus `10% -> 25% -> 50% -> 100%` ramp with post-drain checks isolates leaks at `25%`/`50%` from saturation at `100%`.

### Alternative E: Blocking Phase 57 Completion on Human PO / Security Sign-Off

*   **Pros**: Keeps a single release-gate status value.
*   **Cons**: Leaves Phase 57 perpetually open even when every locally executable deliverable passes, conflicting with the deferral policy in `docs/validation/real-server-validation-register.md`.
*   **Reason for Rejection**: Separating Stage 1 (`LOCAL_COMPLETE`) from Stage 2 (`NOT_READY` / `DEFERRED_TO_REAL_SERVER_VALIDATION`) records local completion accurately without implying production approval.

### Alternative F: Duplicate Synthetic NetFlow/SNMP Generators in Test and CLI

*   **Pros**: Avoids adding one internal package.
*   **Cons**: Allows test assertions and CLI measurements to drift when updating packet layouts or clear/recovery trap sequences.
*   **Reason for Rejection**: Extracting `FlowBatchToEnvelope` to `collectors/internal/netflow` and sharing `collectors/internal/wanbench` keeps production code, unit tests, and CLI runs on one code path.

### Alternative G: Collapsing the Evidence Taxonomy from 8 Labels to 4

*   **Pros**: Shorter legends in summary tables.
*   **Cons**: Merges distinct guarantees (for example, collapsing `CONTRACT_TESTED` with `LOCAL_INTEGRATION_TESTED` or `SIMULATED` with `LOAD_TESTED`), obscuring what each check actually proved.
*   **Reason for Rejection**: Retaining all 8 labels preserves exact audit precision across scripts, JSON reports, and release gates.

### Alternative H: New Top-Level `config/` and `docs/benchmarks/` Directories

*   **Pros**: Generic top-level paths decoupled from Phase 49 naming.
*   **Cons**: Introduces a parallel documentation hierarchy alongside existing Phase 55–56 files under `docs/implementation/phase-49/`.
*   **Reason for Rejection**: Keeping TCO artifacts under `docs/implementation/phase-49/` maintains one directory for Phase 49/55–57 evidence while `--assumptions` supports custom customer files anywhere on disk.

### Alternative I: Reserving `LOAD_TESTED` Solely for Dedicated Linux/Staging Hardware

*   **Pros**: Visually separates local tests from cluster benchmarks using the label name alone.
*   **Cons**: Leaves local sustained/burst load tests mislabeled as unit or simulated runs rather than actual load execution.
*   **Reason for Rejection**: Pairing `LOAD_TESTED` with `environment: "LOCAL_WINDOWS_PODMAN"` distinguishes where load ran while reserving `LIVE_SYSTEM_TESTED` for staging/production hosts.

### Alternative J: Benchmarking Solely Inside Stock `2,304 MiB` Compose Caps (or Silently Raising Stock Limits)

*   **Pros**: Maintains a single Compose file with no override.
*   **Cons**: Stock `2,304 MiB` total caps trigger container OOMs early during load ramps; raising stock limits permanently alters the documented local-dev footprint and can mask memory growth.
*   **Reason for Rejection**: Keeping stock `compose.yml` limits intact, gating `seaweedfs` on `profiles: [standard]`, and adding opt-in `deploy/compose/compose.bench.yml` documents both configurations explicitly.

### Alternative K: Testing `flowagg`, `snmptrap`, and `sitebuf` in Isolation

*   **Pros**: Avoids touching `collectors/cmd/collectors/main.go`.
*   **Cons**: Misses serialization overhead (`Summary` + 14-entry attribute map double-encoding) and leaves the stale `README.md:45` warning unresolved.
*   **Reason for Rejection**: Exercising `netflow` → `flowagg` → `FlowBatchToEnvelope` → `proto.Marshal` → `sitebuf` measures actual wire bytes and validates end-to-end decoding.

## Risks & Mitigations

| Risk | Category | Likelihood / Impact | Mitigation | Verification Check |
| --- | --- | --- | --- | --- |
| WSL2 VM OOM during `standard` bench run | Infra / Memory | Medium / High | Enforce `total_mem_limit_mb <= 0.85 * wsl2_mem_limit_mb` pre-flight check in `collect-bench-env.ps1`; fall back to stock caps or `lite` profile. | `wsl2_ram_headroom_ok` flag in `bench-env.json` |
| Windows host background noise skews latency/CPU | Measurement | High / Medium | Run `check-agent-footprint.ps1 -SkipBuild` once pre-flight; record baseline CPU/RAM; use `25% -> 50%` post-drain checks to isolate real leaks. | `ScaleReport.Stages` `post_drain` delta |
| Unexported `flowBatchToEnvelope` blocks `wanbench` import | Build | Certain / High (if unaddressed) | Extract `FlowBatchToEnvelope` and `DefaultFlowChunkBytes` into `collectors/internal/netflow`. | `go -C collectors test ./...` |
| Multi-module Go commands fail from repo root | Tooling | Certain / Medium (if unaddressed) | Use `go -C collectors` / `go -C tests` with adjusted `../ai-workspace/scratch/...` output paths. | Verification Plan commands |
| Competitor pricing goes stale or appears guessed | Business / Trust | Medium / High | Require `source_date`, `source_url`, and `confidence` label on every JSON entry; emit `1x`/`5x` breakeven thresholds for `UNKNOWN` vendors. | `scripts/tests/test_tco_calculator.py` |
| AI non-author review misses subtle security/concurrency bugs | Security | Medium / High | Explicitly defer human security sign-off and Linux `-race` CI to `docs/validation/real-server-validation-register.md`; Stage 2 stays `NOT_READY`. | `phase-49-completion-report.md` Stage 2 table |
| Metrics-only load generator masks log/event/trace sizing errors | Capacity | Medium / Medium | Document measured vs modeled signals clearly in `tco-benchmark-methodology.md` and `tco-assumptions.json`. | Review checklist item 11 (`49-33`) |

## Non-Functional Requirements

*   **Security & Privacy**: Benchmark JSON reports, WAN bench outputs, and TCO files must contain zero secrets, API tokens, or private infrastructure IPs. `scripts/tco_calculator.py` uses Python standard library only. Non-author AI review does not replace human security sign-off on `[HUMAN REVIEW]` gates.
*   **Performance & Reproducibility**: Every load and storage run records hardware/WSL2/Compose limits and baseline usage. `check-agent-footprint.ps1 -SkipBuild` runs once in pre-flight so Rust compilation does not skew CPU/disk telemetry. `scripts/tco_calculator.py` produces byte-identical Markdown and CSV outputs for identical inputs.
*   **Rollout & Rollback**: Fixing `docs/implementation/phase-49/upgrade-and-rollback-guide.md:42, 43, 44, 46` restores valid ClickHouse `ALTER TABLE ... FREEZE` table names. `deploy/compose/compose.bench.yml` is strictly opt-in; stock `deploy/compose/compose.yml` stays unchanged for default local development.

## Detailed Implementation Plan

All files are grouped into 5 execution waves. `ai-workspace/scratch/` is temporary scratch space (gitignored/uncommitted).

### Plan Reconciliation Matrix (vs. Existing Repo State)

| File | Current State | Phase 57 Resolution |
| --- | --- | --- |
| `.planning/STATE.md:10,33` | Lists `8e18c2c` | Update after Wave 0 cleanup commit to match execution baseline. |
| `.planning/phases/57-.../57-CONTEXT.md` | Pins stale `ad2a0f7`, legacy labels | Realigned in `/gsd-discuss-phase` with 8 labels, 3 outcomes, canonical paths, 3 scripts, and two-stage gate. |
| `.planning/phases/57-.../57-VALIDATION.md` | Missing from prior design draft | Align validation commands (`go -C`, `api\.venv\Scripts\python.exe`, `scripts/tests/test_tco_calculator.py`). |
| `57-01-PLAN.md` | Uses `BenchmarkResult`, `-json-out`, `-cardinality` | Replan to extend `ScaleReport`, `-report-path`, `-env-json`, `-step-fraction`, `-ch-bench`, `-ch-bench-json`. |
| `57-02-PLAN.md` | Defines `sample-resource-budgets.ps1`, `run-tco-benchmark.ps1`, `resource-budgets.json` | Drop those 3 artifacts; consolidate into `collect-bench-env.ps1` + typed Go JSON inputs + `capacity-guidance.md`. |
| `57-03-PLAN.md` | Does not list `collectors/cmd/collectors/main.go` extraction | Add `FlowBatchToEnvelope` extraction + 3 decomposed WAN ratios + pinned 100k/10k corpus. |
| `57-04-PLAN.md` | Points to `resource-budgets.json` and `scripts/tests/test_tco_calculator.py` | Keep `scripts/tests/test_tco_calculator.py` (wire into `scripts/test-all.ps1:37`); consume typed `--scale-report` / `--ch-bench` / `--wan-bench` + `tco-assumptions.json`. |
| `57-05-PLAN.md` | Uses `gate="blocking-human"` (`:107`), canonical names `end-to-end-test-report.md`, `independent-review-report.md`, `phase-49-completion-report.md` | Keep all 3 canonical filenames; replace single blocking gate with two-stage gate (`LOCAL_COMPLETE` vs `NOT_READY`). |

### Execution Waves & Target Files

#### Wave 0 — Prerequisite Cleanup (Separate Commit Before Phase 57)

1.  **`concepts_brief.md` & `design_draft.md` (repo root)** ([Delete]) — Diff against `docs/designs/phase-56-storage-reliability.md`, merge any unique decisions, delete root duplicates.
2.  **`.gitignore`** ([Modify]) — Append `/test-results/` (preserving existing `ui/test-results/` at `.gitignore:48`).
3.  **`collectors/internal/storagepacks/hitachicm/README.md` & `gateway/cmd/gateway/README.md`** ([Retain / Verify]) — Verify against sibling contracts; fix inaccuracies if found or log as follow-up issues before committing separately.
4.  **`docs/validation/gsd-progress-status-2026-12-24.md`** ([Retain / Isolate]) — Commit separately from Phase 57 deliverables.

#### Wave 1 — Plan & Contract Alignment

5.  **`.planning/phases/57-tco-benchmarks-verification-release-gate/57-CONTEXT.md`, `57-VALIDATION.md`, `57-01..05-PLAN.md`, `.planning/STATE.md`** ([Modify]) — Align baseline SHA to Wave 0 commit, taxonomy, flags, script count, filenames, and two-stage gate per Plan Reconciliation Matrix.
6.  **`README.md`** ([Modify]) — Remove stale `netflow JSON written to protobuf sitebuf in collectors/cmd/collectors` clause at line `45`.
7.  **`AGENTS.md`** ([Modify]) — Update line `29` local dev stack command to document `--profile standard` vs `--profile lite`.
8.  **`docs/implementation/phase-49/upgrade-and-rollback-guide.md`** ([Modify]) — Fix lines `42, 43, 44, 46` ClickHouse `ALTER TABLE ... FREEZE` table names (`metrics_samples`, `logs`, `events`, `otel_traces`; keep `flows_raw` on line `45`).

#### Wave 2 — Infra & Load/Storage Harnesses

9.  **`deploy/compose/compose.yml`** ([Modify]) — Add `profiles: [standard]` to `seaweedfs` (`:83-96`). Preserve all stock `mem_limit` values (`2,304 MiB` total).
10. **`deploy/compose/compose.bench.yml`** ([Create]) — Opt-in Compose override (`kafka: 1536m` / `KAFKA_HEAP_OPTS: "-Xmx1024m -Xms512m"`, `clickhouse: 4096m`, `postgres: 1024m`, `valkey: 256m`, `seaweedfs: 512m`).
11. **`scripts/check-agent-footprint.ps1`** ([Modify]) — Add `-SkipBuild` (fail fast if binary missing) and `-JsonOut <path>` (auto-create parent dir, emit provenance fields `timestamp`, `git_head`, `binary_sha256`, `binary_mtime_utc`, `measured_process`).
12. **`scripts/collect-bench-env.ps1`** ([Create]) — Pre-flight host/WSL2/Podman metadata collector with 85% RAM headroom check, missing-tool fallback, and NDJSON/array `podman stats` parser.
13. **`tests/load/main.go`** ([Modify]) — Extend `ScaleReport` (`:252-282`) and `StageSnapshot`, add `-env-json`, `-step-fraction`, `-ch-bench`, `-ch-bench-json`, unit ratios, and post-drain outcome logic.
14. **`tests/load/ch_benchmark.go`** ([Modify]) — Add snake_case `json:"..."` tags and `evidence_label` mapping to `BenchmarkReport` (`:28-41`, `Mode` at `:39`).
15. **`tests/load/load_test.go`** ([Modify]) — Unit tests for `Outcome` matrix, `post_drain` leak detection, ratio formulas, and JSON tags.

#### Wave 3 — WAN Benchmark & TCO Calculator

16. **`collectors/internal/netflow/`** ([Modify]) — Export `FlowBatchToEnvelope` and `DefaultFlowChunkBytes` moved from `collectors/cmd/collectors/main.go:425-513`.
17. **`collectors/cmd/collectors/main.go`** ([Modify]) — Update call site (`:784-802`) to use `netflow.FlowBatchToEnvelope`.
18. **`collectors/internal/wanbench/` (`wanbench.go`, `wanbench_test.go`)** ([Create]) — Shared deterministic 100k-flow / 10k-trap generator, 3 decomposed byte ratios, `BufferStats`, clear/recovery preservation check, and optional `SIMULATED` 50ms RTT / 5% loss injector.
19. **`collectors/cmd/wan-bench/main.go`** ([Create]) — Thin CLI wrapper around `collectors/internal/wanbench`.
20. **`scripts/tco_calculator.py`** ([Create]) — Stdlib-only CLI implementing the 5-component equation, `lite`/`distributed` profiles, `50`/`1,000`/`10,000` tiers, typed `--scale-report` / `--ch-bench` / `--wan-bench` flags, `--assumptions` override, and `1x`/`5x` breakeven thresholds.
21. **`scripts/tests/test_tco_calculator.py`** ([Create]) — `pytest` unit tests for schema validation, determinism, `--assumptions` override, 5-component math, and `UNKNOWN` breakeven thresholds.
22. **`scripts/test-all.ps1`** ([Modify]) — Add `scripts/tests` to line `37` (`pytest api/tests connectors/tests ai/tests scripts/tests -q`).
23. **`docs/implementation/phase-49/tco-assumptions.json`** ([Create]) — Editable JSON seed assumptions with dated citations and confidence labels.

#### Wave 4 — Live Runs, E2E Matrix, Review & Reports

24. **`scripts/verify-phase57-matrix.ps1`** ([Create]) — Runs Phase 54–56 pre-flight checks and locally executable E2E matrix scenarios, writing `docs/implementation/phase-49/end-to-end-test-report.md`.
25. **`docs/implementation/phase-49/tco-benchmark-methodology.md` & `capacity-guidance.md` & `wan-efficiency-proof.md`** ([Create]) — Measured methodology, unit ratios, decomposed WAN ratios, and links to Phase 56 docs.
26. **`docs/implementation/phase-49/tco-results.md` & `tco-results.csv`** ([Create / Generated]) — Generated strictly by `scripts/tco_calculator.py`.
27. **`docs/implementation/phase-49/end-to-end-test-report.md`** ([Create]) — 17-scenario E2E report (`49-32`).
28. **`docs/implementation/phase-49/independent-review-report.md`** ([Create]) — 11-point non-author AI review report (`49-33`) with post-remediation `scripts\test-all.ps1` output.
29. **`docs/implementation/phase-49/phase-49-completion-report.md`** ([Create]) — Two-stage release-readiness report (`49-34`): Stage 1 `LOCAL_COMPLETE` vs Stage 2 `NOT_READY` (`DEFERRED_TO_REAL_SERVER_VALIDATION`).

### Verification Plan

Run all commands in Windows PowerShell 5.1 from repo root (`c:\Users\abhim\code_playground\Zenvora`):

*   **Pre-flight & Footprint:**
    *   `git status --short; git log -n 1 --oneline`
    *   `powershell -ExecutionPolicy Bypass -File scripts\check-agent-footprint.ps1 -SkipBuild -JsonOut ai-workspace\scratch\footprint.json`
    *   `powershell -ExecutionPolicy Bypass -File scripts\collect-bench-env.ps1 -JsonOut ai-workspace\scratch\bench-env.json -ComposeFiles deploy\compose\compose.yml,deploy\compose\compose.bench.yml -Profile standard`
*   **Compose Profile Check:**
    *   `podman compose -f deploy\compose\compose.yml --profile lite config --services` (must exclude both `kafka` and `seaweedfs`).
    *   `podman compose -f deploy\compose\compose.yml -f deploy\compose\compose.bench.yml --profile standard config --services`
*   **Go Multi-Module Tests, Vet & WAN Benchmark:**
    *   `go -C collectors test ./cmd/collectors ./internal/wanbench ./internal/netflow ./internal/sitebuf`
    *   `go -C collectors run ./cmd/wan-bench -flows 100000 -traps 10000 -seed 20261224 -gzip=true -json-out ..\ai-workspace\scratch\wan-bench.json`
    *   `go -C collectors run ./cmd/wan-bench -flows 100000 -traps 10000 -seed 20261224 -gzip=true -simulate-wan -json-out ..\ai-workspace\scratch\wan-bench-sim.json`
    *   `go -C tests test -count=1 ./load/... ./isolation/...`
    *   `go -C collectors vet ./...; go -C tests vet ./...`
*   **Live Compose Load & ClickHouse Codec Run:**
    *   `go -C tests run ./load -env-json ..\ai-workspace\scratch\bench-env.json -step-fraction 0.25 -report-path ..\ai-workspace\scratch\scale-25.json`
    *   `go -C tests run ./load -env-json ..\ai-workspace\scratch\bench-env.json -step-fraction 0.50 -report-path ..\ai-workspace\scratch\scale-50.json`
    *   `go -C tests run ./load -ch-bench -ch-bench-json ..\ai-workspace\scratch\ch-bench.json`
*   **TCO Calculator Tests & Byte-Identical Determinism Check:**
    *   `$env:PYTHONPATH = ".;api"; api\.venv\Scripts\python.exe -m pytest scripts\tests\test_tco_calculator.py -v`
    *   `api\.venv\Scripts\python.exe scripts\tco_calculator.py --assumptions docs\implementation\phase-49\tco-assumptions.json --scale-report ai-workspace\scratch\scale-50.json --ch-bench ai-workspace\scratch\ch-bench.json --wan-bench ai-workspace\scratch\wan-bench.json --md-out docs\implementation\phase-49\tco-results.md --csv-out docs\implementation\phase-49\tco-results.csv`
    *   `api\.venv\Scripts\python.exe scripts\tco_calculator.py --assumptions docs\implementation\phase-49\tco-assumptions.json --scale-report ai-workspace\scratch\scale-50.json --ch-bench ai-workspace\scratch\ch-bench.json --wan-bench ai-workspace\scratch\wan-bench.json --md-out ai-workspace\scratch\tco-results-run2.md --csv-out ai-workspace\scratch\tco-results-run2.csv`
    *   `(Get-FileHash docs\implementation\phase-49\tco-results.md -Algorithm SHA256).Hash -eq (Get-FileHash ai-workspace\scratch\tco-results-run2.md -Algorithm SHA256).Hash`
    *   `(Get-FileHash docs\implementation\phase-49\tco-results.csv -Algorithm SHA256).Hash -eq (Get-FileHash ai-workspace\scratch\tco-results-run2.csv -Algorithm SHA256).Hash`
*   **Full Suite (Post-Remediation):**
    *   `powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1`
*   **Deferred External Checks (Not Claimed Locally):**
    *   Linux `go test -race ./...`, Linux `tc netem` WAN impairment, multi-node HA failover (Scenario 17), live SaaS connector sandbox (Scenario 4b), 10k-host soak, and human security sign-offs remain tracked in `docs/validation/real-server-validation-register.md`.

--------------------------------------------------------------------------------

## EGM Review Changelog

### 2026-12-24 — Goldfish Review (`ACT-1..ACT-25`) & `/gsd-discuss-phase` Resolution
- **Changed / locked:**
  - Kept `57-05-PLAN.md` canonical report filenames under `docs/implementation/phase-49/` (`end-to-end-test-report.md`, `independent-review-report.md`, `phase-49-completion-report.md`) and `scripts/tests/test_tco_calculator.py` wired into `scripts/test-all.ps1:37` (`ACT-6`, `ACT-12`).
  - Consolidated PowerShell scripts to 3 (`check-agent-footprint.ps1`, `collect-bench-env.ps1`, `verify-phase57-matrix.ps1`), dropping `sample-resource-budgets.ps1`, `run-tco-benchmark.ps1`, and `resource-budgets.json` in favor of typed Go JSON inputs (`--scale-report`, `--ch-bench`, `--wan-bench`) (`ACT-11`, `ACT-13`).
  - Replaced circular `"100% of local knee"` rule with bounded probe + warmup + hold + post-drain snapshot on `ScaleReport.Stages []StageSnapshot`; `INCONCLUSIVE_HOST_LIMIT` at `100%` does not block Stage 1 `LOCAL_COMPLETE` when `25%`/`50%` pass (`ACT-7`).
  - Added `AGENTS.md:29` update note alongside `seaweedfs` `profiles: [standard]` (`kafka` already gated at `compose.yml:4-5`) and specified concrete `compose.bench.yml` memory limits (`7,424 MiB` total, `KAFKA_HEAP_OPTS <= 75%`) with an 85% WSL2 RAM pre-flight check (`ACT-8`).
  - Restored full 5-component TCO equation (`licensing + hardware + storage + WAN + operations`), `lite`/`distributed` mapping, JSON/CSV schemas, seed assumptions, and `1x`/`5x` breakeven thresholds (`ACT-4`).
  - Decomposed WAN benchmark into 3 ratios (tuple collapse, `EventRecord` protobuf overhead, `gzip` wire compression) on pinned 100k flows / 10k traps (`ACT-10`).
  - Inlined the 17-row E2E scenario table with Scenario 4 split into local `MockServiceNowServer` (`CONTRACT_TESTED`) vs live SaaS (`DEFERRED_TO_REAL_SERVER_VALIDATION`) (`ACT-9`).
- **Resolved gaps:**
  - Added `FlowBatchToEnvelope` / `DefaultFlowChunkBytes` extraction from `collectors/cmd/collectors/main.go:425-513` into `collectors/internal/netflow` (`ACT-1`).
  - Fixed multi-module Go verification commands to use `go -C collectors` / `go -C tests` (`ACT-2`), added `-ch-bench` / `-ch-bench-json` + snake_case JSON tags for `tests/load/ch_benchmark.go` (`ACT-3`), added `## Risks & Mitigations` (`ACT-5`), removed bare author-rejection attributions (`ACT-14`), completed `49-33` 11-point review spec (`ACT-15`), added `49-28..49-34` mapping and component glossary (`ACT-16`), fixed line citations (`upgrade-and-rollback-guide.md:42, 43, 44, 46`, `ch_benchmark.go:39`, `main.go:252-282`, `flowagg.go:42-77`, `AGENTS.md:29`) (`ACT-17`), clarified root `/test-results/` vs `.gitignore:48` `ui/test-results/` (`ACT-18`), added SHA256 TCO determinism check and live Compose commands (`ACT-19`), hardened `check-agent-footprint.ps1 -SkipBuild` provenance (`ACT-20`), fixed Mermaid `<br/>` and missing edges (`ACT-21`), organized Waves 0–4 and Plan Reconciliation Matrix (`ACT-22`), applied taxonomy table/structural polish (`ACT-23`), separated measured vs modeled signals and standardized `api\.venv\Scripts\python.exe` (`ACT-24`), and completed copy-editing pass (`ACT-25`).
- **Contested / declined:** None. All 25 action items (`ACT-1..ACT-25`) were accepted and resolved in place.
- **Open for GSD / human:** Zero unresolved planning gray areas. All human security reviews, Linux `-race` CI, real WAN `tc netem`, multi-node HA (Scenario 17), live SaaS (Scenario 4b), and 10k-host soak remain tracked in `docs/validation/real-server-validation-register.md`.

### 2026-12-24 — Post-Execution EGM Sync (`egm-review-loop` Round 1 + `egm-drift-report`)
- **Executed artifacts (uncommitted on `e4cd2d8`):**
  - Reports: `docs/implementation/phase-49/{tco-benchmark-methodology,capacity-guidance,wan-efficiency-proof,tco-results,end-to-end-test-report,independent-review-report,phase-49-completion-report}.md`, `tco-assumptions.json`, `tco-results.csv`.
  - Code & scripts: `collectors/internal/netflow/envelope.go:17-127` (called from `collectors/cmd/collectors/main.go:688`, O(N) `protowire.SizeVarint` sizing fix), `collectors/internal/wanbench/wanbench.go` (`4` exporters `10.0.0.1`–`10.0.0.4`, `liveClearOut == decodedClear` assertion), `collectors/cmd/wan-bench/main.go`, `scripts/tco_calculator.py` (`traces: 7` retention, nested validation, null-safe `_fmt_md_num`), `scripts/verify-phase57-matrix.ps1`, `deploy/compose/compose.bench.yml`.
- **Stage 1 / Stage 2 reconciliation (`B1`, `N3`):** Actual Stage 1 status is **`LOCAL_PARTIAL_WITH_OPEN_FAILURES`** (`13 PASS, 3 FAIL, 2 DEFERRED`: S1 `goose_db_version` `SQLSTATE 42501`, S6 missing `jsonschema` in `api\.venv`, S8 180s timeout). Stage 2 remains **`NOT_READY` / `DEFERRED_TO_REAL_SERVER_VALIDATION`**.
- **Landed defects (`B2`):** `upgrade-and-rollback-guide.md:42-46`, `deploy/compose/compose.yml:84-85`, `AGENTS.md:29`, `README.md:45`, and `netflow.FlowBatchToEnvelope` extraction are all completed on disk.
- **Wave 2 & schema deltas (`B3`, `M1–M7`, `N1–N2`):**
  - Wave 2 containers ran on stock `compose.yml` (`2,304.27 MiB`) rather than `compose.bench.yml` (`7,424 MiB`); `storage-writer` (`:8083`) was not running (burst gateway mTLS throughput only; 120s holds / 60s post-drain leak checks / `CPU-ms/1k` / `RSS MB/10k` deferred); `tests/load/main.go:1458` hardcodes `hostSaturatedAtFull = false`.
  - `scripts/collect-bench-env.ps1:220-221` hardcodes `status="running"` / `health="unknown"`; `tco-assumptions.json` now includes `traces: 7`, `metrics_raw`/`flows_raw`, `default_compression_ratio`, `default_wan_reduction_ratio`, and `profiles.*.{base_vcpu,base_ram_gb,vcpu_per_1k_hosts,ram_gb_per_1k_hosts}`; `LogicMonitor` CSV emits `0.00` (licensing-only SaaS floor disclosure).
  - `§5` has `17 scenarios / 18 rows` (`4a`/`4b` split); `§6` 11-point checklist maps to `independent-review-report.md:11-25`.
  - Security audit residual items (non-blocking): `compose.yml` `0.0.0.0` dev binds + dev passwords; unbounded local CLI file/row inputs (`loadBenchEnv`, `loadCASigner`, `CodecComparisonConfig.Rows`, `cfg.Flows`/`cfg.Traps`).
- **Full cross-doc drift ledger:** `docs/designs/2026-12-24_DRIFT_REPORT.md` and `ai-workspace/goldfish_review_report.md` (`Status: resolved`).

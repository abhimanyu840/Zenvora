---
phase: 57-tco-benchmarks-verification-release-gate
plan: 02
subsystem: benchmarks, docs, capacity
tags: [benchmarks, clickhouse, load-test, tco, phase-57, local-windows-podman]
requires:
  - 57-01 (Compose parity, pre-flight tooling, extended tests/load harness)
provides:
  - Grounded local benchmark JSON artifacts under ai-workspace/scratch/
  - docs/implementation/phase-49/tco-benchmark-methodology.md
  - docs/implementation/phase-49/capacity-guidance.md
affects:
  - 57-04-PLAN.md (TCO calculator assumptions grounded in measured ClickHouse ratios)
  - 57-05-PLAN.md (release gate and completion report)
key-files:
  created:
    - docs/implementation/phase-49/tco-benchmark-methodology.md
    - docs/implementation/phase-49/capacity-guidance.md
    - .planning/phases/57-tco-benchmarks-verification-release-gate/57-02-SUMMARY.md
    - ai-workspace/scratch/footprint.json
    - ai-workspace/scratch/bench-env.json
    - ai-workspace/scratch/scale-10.json
    - ai-workspace/scratch/scale-25.json
    - ai-workspace/scratch/scale-50.json
    - ai-workspace/scratch/scale-100.json
    - ai-workspace/scratch/ch-bench.json
    - ai-workspace/scratch/ch-bench-lz4.json
decisions:
  - Left all changes uncommitted in the working tree per orchestrator instruction (baseline HEAD remains e4cd2d8).
  - Recorded both configured compose.bench.yml total (7,424 MiB) and actually running container caps (stock compose.yml, 2,304.27 MiB) honestly in capacity-guidance.md.
  - Executed live ClickHouse codec benchmarks (ZSTD(1) and LZ4) against running compose-clickhouse-1 (:9000) rather than simulated fallback.
  - Marked CPU-ms/1k samples, RSS MB/10k active series, and writer-to-ClickHouse zero-drop post-drain leak checks as DEFERRED_TO_REAL_SERVER_VALIDATION because storage-writer (:8083) was not running during this local burst pass.
metrics:
  tasks: 2
  files_created: 11
  commits: 0
status: complete
---

# Phase 57 Plan 02: Local Load Benchmarks, ClickHouse Codecs & Capacity Guidance Summary

Executed the consolidated 3-script local benchmark toolchain (`check-agent-footprint.ps1 -SkipBuild`, `collect-bench-env.ps1`, `tests/load/main.go`) on `LOCAL_WINDOWS_PODMAN` against the live gateway (`:9443`, `:8081`) and live ClickHouse (`:9000`), generated all typed JSON reports under `ai-workspace/scratch/`, and published `tco-benchmark-methodology.md` and `capacity-guidance.md` linking completed Phase 56 docs without duplicating them.

**Baseline HEAD:** `e4cd2d8` (`feat(phase-56): implement storage recovery, bounded reads, schema compat, and ops diagnostics [HUMAN REVIEW]`)  
**Commit status:** Changes intentionally left uncommitted in working tree per orchestrator instruction.

## Task 1: Benchmark Artifacts Generated (`ai-workspace/scratch/`)

| File | Command / Scope | Key Measured Values | Evidence Label | Outcome |
| --- | --- | --- | --- | --- |
| `footprint.json` | `scripts\check-agent-footprint.ps1 -SkipBuild -JsonOut ai-workspace\scratch\footprint.json` | Binary `2,953,728 B` (`2.82 MiB` <= `7 MiB`), Idle RSS `8,839,168 B` (`8.43 MiB` <= `10 MiB`), Private `1,986,560 B` (`1.89 MiB`) | `LOCAL_INTEGRATION_TESTED` | `PASS` |
| `bench-env.json` | `scripts\collect-bench-env.ps1 -JsonOut ai-workspace\scratch\bench-env.json -ComposeFiles deploy\compose\compose.yml,deploy\compose\compose.bench.yml -Profile standard` | `12` cores, `32,094 MiB` host RAM, `16,047 MiB` WSL2 cap (default 50%), merged `compose.bench.yml` `7,424 MiB` (`headroom_ok=true`), running stock `compose.yml` containers `2,304.27 MiB` cap / `1,293.05 MiB` usage | `LOCAL_WINDOWS_PODMAN` | `PASS` |
| `scale-10.json` | `go -C tests run ./load ... -step-fraction 0.10 -hosts 20 -samples-per-batch 100 -batches-per-host 1 -workers 10` | `2,000` samples in `730 ms` (`2,738.53 metrics/sec`), `0` gateway errors | `LOAD_TESTED` (`LOCAL_WINDOWS_PODMAN`) | `PASS` |
| `scale-25.json` | `go -C tests run ./load ... -step-fraction 0.25 -hosts 50 -samples-per-batch 100 -batches-per-host 20 -workers 20 -writer-metrics-url=` | `100,000` samples in `431 ms` (`231,759.16 metrics/sec`), `0` gateway errors | `LOAD_TESTED` (`LOCAL_WINDOWS_PODMAN`) | `PASS` |
| `scale-50.json` | `go -C tests run ./load ... -step-fraction 0.50 -hosts 100 -samples-per-batch 100 -batches-per-host 20 -workers 40 -writer-metrics-url=` | `200,000` samples in `578 ms` (`346,004.00 metrics/sec`), `0` gateway errors | `LOAD_TESTED` (`LOCAL_WINDOWS_PODMAN`) | `PASS` |
| `scale-100.json` | `go -C tests run ./load ... -step-fraction 1.00 -hosts 200 -samples-per-batch 100 -batches-per-host 20 -workers 80 -writer-metrics-url=` | `400,000` samples in `1.109 s` (`360,655.42 metrics/sec`), `0` gateway errors | `LOAD_TESTED` (`LOCAL_WINDOWS_PODMAN`) | `PASS` |
| `ch-bench.json` | `go -C tests run ./load -ch-bench -ch-bench-mode live -ch-bench-codec "ZSTD(1)" -ch-bench-rows 10000 -ch-bench-batch-size 1000 -ch-bench-json ..\ai-workspace\scratch\ch-bench.json` | `10,000` rows, `560,000 B` -> `69,674 B` (`8.04x`, **`6.97 B/sample`**), `14,483.88 rows/s`, p95 `213.27 ms`, `10` parts, rollup delta `1.82%` | `LOCAL_INTEGRATION_TESTED` (`LIVE_COMPOSE`) | `PASS` |
| `ch-bench-lz4.json` | `go -C tests run ./load -ch-bench -ch-bench-mode live -ch-bench-codec "LZ4" -ch-bench-rows 10000 -ch-bench-batch-size 1000 -ch-bench-json ..\ai-workspace\scratch\ch-bench-lz4.json` | `10,000` rows, `560,000 B` -> `66,300 B` (`8.45x`, **`6.63 B/sample`**), `16,123.70 rows/s`, p95 `54.70 ms`, `10` parts, rollup delta `1.82%` | `LOCAL_INTEGRATION_TESTED` (`LIVE_COMPOSE`) | `PASS` |

## Task 2: Published Documentation

- [docs/implementation/phase-49/tco-benchmark-methodology.md](file:///c:/Users/abhim/code_playground/Zenvora/docs/implementation/phase-49/tco-benchmark-methodology.md): Covers the 5-component TCO equation (`licensing + hardware + storage + WAN + operations`), all 8 shared evidence labels, 3 benchmark outcomes, 3-script execution protocol, measured vs modeled signal table, and links to Phase 56 `storage-benchmark-report.md` and `upgrade-and-rollback-guide.md`.
- [docs/implementation/phase-49/capacity-guidance.md](file:///c:/Users/abhim/code_playground/Zenvora/docs/implementation/phase-49/capacity-guidance.md): Publishes exact `LOCAL_WINDOWS_PODMAN` host/WSL2/container limits (distinguishing `compose.bench.yml` `7,424 MiB` config from actually running stock `compose.yml` `2,304.27 MiB` containers), agent footprint, step-load burst results, live ClickHouse `ZSTD(1)` vs `LZ4` codec metrics, unit ratios, and explicit non-extrapolation boundaries.

## Verification Output

```text
All benchmark JSON artifacts valid
All methodology docs and 8 evidence labels valid
```

## Honest Notes / Deferred Items

- **`storage-writer` (`:8083`) was not running** during this session, so `scale-*.json` measures gateway mTLS ingest acceptance burst throughput only — end-to-end `-verify-clickhouse` writer zero-drop durability, `120s` sustained hold, and `60s` post-drain leak detection across `25% -> 50%` are marked `DEFERRED_TO_REAL_SERVER_VALIDATION`.
- **Running container limits vs `compose.bench.yml`:** `compose-clickhouse-1`, `compose-kafka-1`, `compose-postgres-1`, `compose-seaweedfs-1`, and `compose-valkey-1` were already up under stock `compose.yml` limits (`2,304.27 MiB` total). We did not tear down/recreate running containers.
- **No `FAIL_ZENVORA` outcomes occurred** across any executed step.
- **PowerShell CLI note:** On the first attempt of `scale-25`/`50`/`100`, passing `-writer-metrics-url ""` caused PowerShell to strip the empty string argument, making Go `flag` consume `-report-path` as its value. Re-ran cleanly with `-writer-metrics-url=` so all three JSON files were written and validated.

## Self-Check: PASSED
- All 8 benchmark JSON files under `ai-workspace/scratch/` exist and pass `ConvertFrom-Json`.
- Both markdown docs exist under `docs/implementation/phase-49/` and contain all 8 evidence labels plus `LOCAL_WINDOWS_PODMAN` non-extrapolation boundaries.
- Zero `git commit` commands executed; baseline HEAD remains `e4cd2d8`.

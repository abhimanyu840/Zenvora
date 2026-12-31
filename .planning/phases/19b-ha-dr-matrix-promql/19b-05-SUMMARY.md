---
phase: 19b-ha-dr-matrix-promql
plan: "05"
subsystem: ci-ha-matrix-docs
tags:
  - ci
  - github-actions
  - postgres
  - clickhouse
  - pgvector
  - helm
  - validation-register
dependency_graph:
  requires:
    - "19b-01"
    - "19b-02"
    - "19b-03"
    - "19b-04"
  provides:
    - "3-entry N/N-1/N-2 storage-integration CI matrix in .github/workflows/ci.yml"
    - "values-ha.yaml Helm lint/template and Phase 19b script bash -n checks in helm-and-airgap CI job"
    - "docs/deployment/db-version-matrix.md"
    - "Real-server validation register rows 11a and 11b"
  affects:
    - ".github/workflows/ci.yml"
    - "docs/deployment/db-version-matrix.md"
    - "docs/validation/real-server-validation-register.md"
key_files:
  created:
    - docs/deployment/db-version-matrix.md
  modified:
    - .github/workflows/ci.yml
    - docs/validation/real-server-validation-register.md
status: complete
commits: 0
commit_note: "No git commit/push executed per caller instruction."
---

# Phase 19b Plan 05: N/N-1/N-2 DB Matrix CI, Docs, and Validation Register Summary

## One-Liner

Parameterized the `storage-integration` CI job into a 3-entry N/N-1/N-2 `pgvector` + ClickHouse matrix with Docker Hub-resolved OCI digests, extended `helm-and-airgap` with `values-ha.yaml` and Phase 19b script syntax checks, published `docs/deployment/db-version-matrix.md` (`PENDING_CI_RUN`), and appended rows `11a` and `11b` (`DEFERRED_TO_REAL_SERVER_VALIDATION`) to `docs/validation/real-server-validation-register.md`.

## Tasks Completed

| Task | Description | Status |
|---|---|---|
| 1 | Resolve N-1/N-2 tags/digests from Docker Hub API, convert `storage-integration` in `.github/workflows/ci.yml` to a 3-entry `strategy.matrix` (`fail-fast: false`, preserving `PromQL conformance tests` step in `python` job), and extend `helm-and-airgap` with `values-ha.yaml` lint/template and `bash -n` on `chaos-drill.sh`, `dr-backup-restore-drill.sh`, `upgrade-drill.sh`, `verify-promql-compliance.sh` | Complete |
| 2 | Create `docs/deployment/db-version-matrix.md` matching `.github/workflows/ci.yml` tags/digests, documenting `Gorilla`/`Delta`/`ZSTD` codecs, RLS/`goose_db_version` (`00001..00029` PG, `00001..00004` CH), upgrade paths, skewed-version/replicated-CH CI coverage limits, and `PENDING_CI_RUN` status | Complete |
| 3 | Append rows `11a` (`[HUMAN REVIEW]` CNPG role/secret bootstrap & `--ch-replicated` wiring) and `11b` (live multi-node HA drills `HA-02..08`) as `DEFERRED_TO_REAL_SERVER_VALIDATION` in `docs/validation/real-server-validation-register.md` | Complete |

## Resolved Image Tags & Digests (Docker Hub API, 2026-12-31)

- **N** (kept as pinned):
  - `pgvector/pgvector:0.8.7-pg19-trixie`
  - `clickhouse/clickhouse-server:26.8.55-alpine`
- **N-1** (tag + OCI index digest pinned in `.github/workflows/ci.yml`):
  - `pgvector/pgvector:0.8.7-pg18-trixie@sha256:ab49524d18df7200b74ac9a475e1db6297fc1eb57da4c214c63d10ecc4b754fa`
  - `clickhouse/clickhouse-server:25.8.33-alpine@sha256:87e0a5b72f5465b18eacca7c76850e7ff551c9795c50e451f5646299e5e24146`
- **N-2** (tag + OCI index digest pinned in `.github/workflows/ci.yml`):
  - `pgvector/pgvector:0.8.7-pg17-trixie@sha256:89947206f52eac3a9df9b663df7e76987cbdc623be6576b3a524953d568700d7`
  - `clickhouse/clickhouse-server:24.8.14-alpine@sha256:b002e56ed5c16e224c312527f6fcba7e77216fec5d7a88a7828f59efc614feb5`

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Fixed pre-existing YAML syntax error in `.github/workflows/ci.yml` (`dependency-audit` job)**
- **Found during:** Task 1 verification (`yaml.safe_load`)
- **Issue:** Line 433 contained an unquoted colon in `run: bun install --frozen-lockfile && (bun audit --audit-level=high || echo "note: bun audit unsupported")`, causing `yaml.scanner.ScannerError: mapping values are not allowed here`.
- **Fix:** Converted the single-line `run:` to a block scalar (`run: |`) so `.github/workflows/ci.yml` parses cleanly as valid YAML.
- **Files modified:** `.github/workflows/ci.yml`
- **Commit:** Uncommitted (per caller instruction)

## Verification Output

- **Task 1:** `(python3 -c "import yaml; yaml.safe_load(open('.github/workflows/ci.yml'))" || api/.venv/bin/python -c "import yaml; yaml.safe_load(open('.github/workflows/ci.yml'))") && grep -q "fail-fast: false" .github/workflows/ci.yml && grep -q "values-ha.yaml" .github/workflows/ci.yml` → **exit 0 (`TASK1_VERIFY=PASS`)**
- **Task 2:** `grep -q "pg17" docs/deployment/db-version-matrix.md && grep -q "24.8" docs/deployment/db-version-matrix.md && grep -q "PENDING_CI_RUN" docs/deployment/db-version-matrix.md` → **exit 0 (`TASK2_VERIFY=PASS`)**
- **Task 3:** `grep -q "11a" docs/validation/real-server-validation-register.md && grep -q "11b" docs/validation/real-server-validation-register.md` → **exit 0 (`TASK3_VERIFY=PASS`)**
- **Script syntax check:** `bash -n scripts/chaos-drill.sh scripts/dr-backup-restore-drill.sh scripts/upgrade-drill.sh scripts/verify-promql-compliance.sh` → **exit 0**
- **PromQL step preserved:** `grep -n "PromQL conformance tests" .github/workflows/ci.yml` → `327:      - name: PromQL conformance tests`
- **Skipped locally:**
  - `helm lint`/`helm template` with `values-ha.yaml` — `helm` is not installed locally (`HELM_UNAVAILABLE_LOCALLY`); executes in GitHub Actions `helm-and-airgap` job.
  - `storage-integration` 3-entry matrix — `PENDING_CI_RUN` (requires GitHub Actions runner).

## Self-Check: PASSED

- `.github/workflows/ci.yml` exists and parses cleanly with `yaml.safe_load`
- `docs/deployment/db-version-matrix.md` exists and passes grep verification
- `docs/validation/real-server-validation-register.md` contains rows `11a` and `11b` with `DEFERRED_TO_REAL_SERVER_VALIDATION`
- No `git commit` or `git push` was performed

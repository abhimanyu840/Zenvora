---
phase: 19b-ha-dr-matrix-promql
plan: "05"
type: execute
wave: 4
depends_on:
  - "19b-01"
  - "19b-02"
  - "19b-03"
  - "19b-04"
files_modified:
  - .github/workflows/ci.yml
  - docs/deployment/db-version-matrix.md
  - docs/validation/real-server-validation-register.md
autonomous: true
requirements:
  - HA-10

must_haves:
  truths:
    - ".github/workflows/ci.yml parameterizes the existing storage-integration job into a 3-entry strategy.matrix (fail-fast: false) covering N / N-1 / N-2 Postgres (pg19, pg18, pg17 with pgvector) and ClickHouse (26.8, 25.8, 24.8) without duplicating the N leg"
    - "Exact image patch tags/digests for N-1/N-2 are resolved and pinned during Task 1 before merging CI (N already pinned: pgvector/pgvector:0.8.7-pg19-trixie, clickhouse/clickhouse-server:26.8.55-alpine)"
    - "helm-and-airgap job in .github/workflows/ci.yml lints/templates values-ha.yaml and runs bash -n on chaos-drill.sh, dr-backup-restore-drill.sh, upgrade-drill.sh, and verify-promql-compliance.sh"
    - "docs/deployment/db-version-matrix.md documents the resolved image tags, skewed-version and replicated-ClickHouse CI coverage limits, and upgrade paths"
    - "docs/validation/real-server-validation-register.md tracks live multi-node HA-02..08 execution and 19b-02 CNPG [HUMAN REVIEW] as DEFERRED_TO_REAL_SERVER_VALIDATION"
  artifacts:
    - path: ".github/workflows/ci.yml"
      provides: "Parameterized 3-entry storage-integration matrix and extended helm-and-airgap validation"
      contains: "strategy:"
    - path: "docs/deployment/db-version-matrix.md"
      provides: "N / N-1 / N-2 Postgres & ClickHouse compatibility matrix"
      contains: "pgvector"
  key_links:
    - from: ".github/workflows/ci.yml"
      to: "docs/deployment/db-version-matrix.md"
      via: "pinned Postgres and ClickHouse container tags match documented matrix"
    - from: "docs/validation/real-server-validation-register.md"
      to: "deploy/helm/zenvora/templates/postgres-cnpg.yaml"
      via: "CNPG [HUMAN REVIEW] entry tracked as DEFERRED_TO_REAL_SERVER_VALIDATION"
---

<objective>
Parameterize the existing `storage-integration` CI job into an N/N-1/N-2 Postgres & ClickHouse compatibility matrix (`HA-10`), extend `helm-and-airgap` CI to validate `values-ha.yaml` and Phase 19b scripts, publish `docs/deployment/db-version-matrix.md`, and register live cluster HA/DR/upgrade + CNPG `[HUMAN REVIEW]` items in `docs/validation/real-server-validation-register.md`.

Purpose: Catch schema, codec, or `pgvector` regressions across supported N / N-1 / N-2 database versions in CI while recording unexecuted live cluster drills in the validation register.
Output: Updated `.github/workflows/ci.yml`, new `docs/deployment/db-version-matrix.md`, and updated `docs/validation/real-server-validation-register.md`.
</objective>

<context>
@.planning/ROADMAP.md
@.planning/phases/19b-ha-dr-matrix-promql/19b-RESEARCH.md

@.github/workflows/ci.yml
@docs/validation/real-server-validation-register.md
</context>

<tasks>

<task type="auto">
  <name>Task 1: Pin N-1/N-2 tags, parameterize storage-integration matrix, and extend helm-and-airgap in ci.yml</name>
  <files>.github/workflows/ci.yml</files>
  <action>
    1. Resolve and pin exact immutable patch tags (or SHA-256 digests) for N-1 and N-2 `pgvector/pgvector` (PG 18, PG 17) and `clickhouse/clickhouse-server` (25.8, 24.8 LTS) before editing `ci.yml`. Keep N pinned to `pgvector/pgvector:0.8.7-pg19-trixie` and `clickhouse/clickhouse-server:26.8.55-alpine`.
    2. Convert the existing `storage-integration` job (`.github/workflows/ci.yml:98-146`) into a 3-entry `strategy.matrix` (`fail-fast: false`) running `go run ./cmd/migrate up`, idempotent `seed` twice, and `go test -race -v ./...` on N, N-1, and N-2 pairs (do **not** duplicate the N leg in a sibling job).
    3. In `helm-and-airgap` (`.github/workflows/ci.yml:346-378`), add `helm lint deploy/helm/zenvora -f deploy/helm/zenvora/values-ha.yaml`, `helm template zenvora deploy/helm/zenvora -f deploy/helm/zenvora/values-ha.yaml >/dev/null`, and `bash -n` on `scripts/chaos-drill.sh`, `scripts/dr-backup-restore-drill.sh`, `scripts/upgrade-drill.sh`, and `scripts/verify-promql-compliance.sh`.
  </action>
  <verify>
    <automated>(python3 -c "import yaml; yaml.safe_load(open('.github/workflows/ci.yml'))" || api/.venv/bin/python -c "import yaml; yaml.safe_load(open('.github/workflows/ci.yml'))") && grep -q "fail-fast: false" .github/workflows/ci.yml && grep -q "values-ha.yaml" .github/workflows/ci.yml</automated>
  </verify>
  <done>
    `.github/workflows/ci.yml` parses as valid YAML and defines the 3-entry `storage-integration` matrix with pinned tags plus HA Helm/script checks.
  </done>
</task>

<task type="auto">
  <name>Task 2: Author docs/deployment/db-version-matrix.md</name>
  <files>docs/deployment/db-version-matrix.md</files>
  <action>
    Document the N / N-1 / N-2 Postgres (`19`, `18`, `17` with `pgvector`) and ClickHouse (`26.8`, `25.8`, `24.8` LTS) matrix with the exact resolved patch tags/digests from Task 1, `Gorilla`/`Delta`/`ZSTD` codec notes, RLS / `goose_db_version` compatibility notes, and upgrade paths referencing `docs/implementation/phase-49/upgrade-and-rollback-guide.md`. Explicitly note that skewed-version pairs (e.g., PG 19 + CH 24.8) and replicated ClickHouse + Keeper are not covered by the paired standalone matrix. Mark CI verification status `PENDING_CI_RUN` until GitHub Actions executes.
  </action>
  <verify>
    <automated>grep -q "pg17" docs/deployment/db-version-matrix.md && grep -q "24.8" docs/deployment/db-version-matrix.md && grep -q "PENDING_CI_RUN" docs/deployment/db-version-matrix.md</automated>
  </verify>
  <done>
    `docs/deployment/db-version-matrix.md` matches `.github/workflows/ci.yml` and records coverage limits.
  </done>
</task>

<task type="auto">
  <name>Task 3: Register Phase 19b live cluster & CNPG [HUMAN REVIEW] items in real-server-validation-register.md</name>
  <files>docs/validation/real-server-validation-register.md</files>
  <action>
    Append rows to `docs/validation/real-server-validation-register.md` using status `DEFERRED_TO_REAL_SERVER_VALIDATION`:
    - `11a`: `[HUMAN REVIEW]` Phase 19b CloudNativePG role/secret bootstrap (`deploy/helm/zenvora/templates/postgres-cnpg.yaml`, `<fullname>-postgres-rw` `dsn` Secret contract) and `storage/cmd/migrate/main.go` `--ch-replicated` wiring — `REAL_SERVER_REQUIRED` / `DEFERRED_NON_BLOCKER` (single-VM Hosted Lite uses standalone Postgres).
    - `11b`: Live multi-node HA drills (`HA-02..08`: ClickHouse Keeper + replicated tables, 3-broker Kafka topics, CNPG failover, rolling upgrade, chaos/DR/upgrade scripts) — `HARDWARE_OR_CLUSTER_REQUIRED` / `DEFERRED_NON_BLOCKER`.
  </action>
  <verify>
    <automated>grep -q "11a" docs/validation/real-server-validation-register.md && grep -q "11b" docs/validation/real-server-validation-register.md</automated>
  </verify>
  <done>
    Register records Phase 19b deferred live-cluster drills (`11b`) and CNPG/replicated-migrate `[HUMAN REVIEW]` (`11a`) as `DEFERRED_TO_REAL_SERVER_VALIDATION`.
  </done>
</task>

</tasks>

<success_criteria>
- Parameterized 3-entry `storage-integration` matrix (with resolved patch tags/digests) and HA Helm checks parse as valid YAML in `.github/workflows/ci.yml`.
- `docs/deployment/db-version-matrix.md` matches CI matrix tags and states coverage limits.
- `real-server-validation-register.md` tracks `11a` and `11b` as `DEFERRED_TO_REAL_SERVER_VALIDATION`.
</success_criteria>

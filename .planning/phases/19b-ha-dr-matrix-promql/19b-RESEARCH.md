# Phase 19b: HA, DR, Version Matrix & PromQL — Research

**Researched:** 2026-12-31
**Baseline commit:** `aae43f4` (`docs(planning): record Phases 61-62 plans, EGM review, drift closure, and code review`)
**Requirements:** `HA-02`, `HA-03`, `HA-04`, `HA-05`, `HA-06`, `HA-07`, `HA-08`, `HA-10`, `PLAT-11`

## Summary

Phase 19b closes the high-availability (HA), disaster-recovery (DR), database-compatibility, and PromQL conformance gaps between Zenvora's single-node deployments and multi-node Kubernetes/OpenShift clusters. Existing foundations at `aae43f4` include Strimzi KRaft `KafkaNodePool`, Helm chart profiles (`standard`/`lite`/`openshift`), split gateway HPAs/PDBs, hosted-lite backup/restore scripts, an upgrade guide, and the pure-Python PromQL engine. The remaining work adds opt-in HA manifests (`values-ha.yaml`), an opt-in replicated ClickHouse DDL rewriter scoped to `00001..00004`, stateless rolling-upgrade/PDB/HPA configuration, three drill scripts, a parameterized N/N-1/N-2 DB CI matrix, and a Prometheus-aligned PromQL conformance suite.

**Key architectural rule:** Preserve backwards compatibility with `values.yaml` (zero new required CRDs for `lite` and default `standard`), never mutate applied SQL migrations (`00001..00004` ClickHouse, `00001..00029` Postgres — `29` files verified on disk), and separate automated offline/CI checks from live multi-node cluster validations (`DEFERRED_TO_REAL_SERVER_VALIDATION`).

## Goals & Non-Goals

- **Goals:**
  - Opt-in 3-node ClickHouse Keeper + 2-replica replicated ClickHouse (`HA-02`).
  - 3-broker Kafka KRaft topic CRs, strict anti-affinity, `unclean.leader.election.enable: false`, and PDB (`HA-03`).
  - Opt-in 3-instance CloudNativePG (`cnpg`) Postgres cluster using existing `dsn` Secret contract (`HA-04`, `[HUMAN REVIEW]`).
  - Stateless rolling-upgrade, PDB, HPA, and `/readyz` configuration for `api`, `ui`, and `storage-writer` (`HA-05`).
  - Runnable chaos, DR backup/restore, and N→N+1 upgrade drill scripts (`HA-06..08`).
  - Parameterized N/N-1/N-2 Postgres and ClickHouse CI matrix (`HA-10`).
  - Prometheus-aligned PromQL conformance suite, differential runner, and expanded support matrix (`PLAT-11`).
- **Non-Goals (explicitly out of scope for Phase 19b):**
  - `HA-01` (multi-node `k3s`/`k8s`/OpenShift install) and `HA-09` (disconnected `< 30 min` air-gap install) — already delivered in Phase 18.
  - Multi-region active-active failover or multi-shard ClickHouse scaling.
  - Valkey Sentinel/Cluster HA (single-node Valkey stays in `values.yaml`; API `/readyz` treats Valkey as degraded-only HTTP `200`).
  - Scaling `collectors.yaml` to `replicas >= 2` or converting it to a `StatefulSet` (waits on `P55-06` lease-based sharding).
  - Rewriting `api/app/promql/compiler.py` `rate()` SQL or `api/app/routers/promql.py` `NaN`/`Inf` casing (documented as semantic deltas in `docs/promql-support.md`).
- **Incremental HA Footprint Delta (vs. default `standard`):** +3 ClickHouse Keeper pods/PVCs (`10Gi` each, `100m/256Mi` req, `500m/512Mi` lim), +1 ClickHouse replica pod/PVC (`50Gi`), +2 CNPG Postgres pods/PVCs (`20Gi` each), and spare capacity for `1` surge pod per Deployment during `RollingUpdate` (`maxSurge: 1`).

## Glossary & Requirement IDs

| Term / ID | Meaning |
|---|---|
| `HA-02..08`, `HA-10` | High-availability, rolling-upgrade, chaos, DR backup/restore, upgrade drill, and N-1/N-2 DB matrix requirements (`.planning/REQUIREMENTS.md:12`). |
| `PLAT-11` | PromQL support matrix (`docs/promql-support.md`) and Prometheus-aligned conformance suite (`.planning/REQUIREMENTS.md:17`). |
| `DEFERRED_TO_REAL_SERVER_VALIDATION` | Status for checks requiring real multi-node clusters, live appliances, or deferred human security review (`docs/validation/real-server-validation-register.md`). |
| `PENDING_CI_RUN` | Status for automated checks executed in GitHub Actions CI (`storage-integration` matrix, `helm-and-airgap`). |
| `REAL_SERVER_REQUIRED` / `HARDWARE_OR_CLUSTER_REQUIRED` | Register classifications distinguishing single-host staging tests from multi-node cluster/load hardware. |
| `W0` | Wave-0 test/artifact file that does not yet exist on disk before the plan executes. |
| `hosted-lite` vs. `lite` vs. `standard` | `hosted-lite` is the single-VM Compose pilot (`deploy/compose/compose.hosted-lite.yml`); `lite` is the zero-CRD Helm profile (`values-lite.yaml`); `standard` is the default Kafka KRaft + SeaweedFS Helm profile (`values.yaml`). |

## Current State Inventory (Verified at `aae43f4`)

| Subsystem | Current State | Key Gap for Phase 19b | Source (`path:line`) |
|---|---|---|---|
| **ClickHouse** | Single `StatefulSet` (`replicas: 1`), `clickhouse/clickhouse-server:26.8.55-alpine`, no Keeper, no `remote_servers`/`macros` ConfigMap, no PDB/anti-affinity. | Needs opt-in 3-node ClickHouse Keeper, replicated cluster XML config, PDB, `podAntiAffinity`, `preStop` hook. | `deploy/helm/zenvora/values.yaml:57-61`, `deploy/helm/zenvora/templates/clickhouse.yaml:1-119` |
| **ClickHouse Migrations** | `00001..00004` (`4` files) use non-replicated engines: `ReplacingMergeTree(updated_at)`, `MergeTree()`, `AggregatingMergeTree()`, `SummingMergeTree()`. | Applied SQL files must not be edited (`upgrade-and-rollback-guide.md:62`); need an opt-in DDL rewriter scoped to `00001..00004`. | `storage/clickhouse/migrations/00001_init_telemetry.sql:14,25,40,68,96`, `00002_logs_events.sql:13,30`, `00003_flows.sql:26,45,81`, `00004_otel_traces.sql:22` |
| **Kafka KRaft** | Strimzi `KafkaNodePool` (`replicas: 3`, `default.replication.factor: 3`, `min.insync.replicas: 2`, `kafka: 4.3.2`). `values.yaml:44` lists 4 topics (omits `zenvora.flows.v1`). | Missing explicit `KafkaTopic` CRs, strict `podAntiAffinity`, `unclean.leader.election.enable: false`, and `PodDisruptionBudget`. | `deploy/helm/zenvora/templates/kafka-kraft.yaml:1-55`, `deploy/helm/zenvora/values.yaml:36-46` |
| **PostgreSQL + pgvector** | Single `StatefulSet` (`replicas: 1`), `pgvector/pgvector:0.8.7-pg19-trixie`. `29` SQL migrations on disk (`00001..00029`). `api.yaml` and `gateway.yaml` consume `ZENVORA_PG_APP_DSN` via opaque `secretKeyRef` (`key: dsn`). | Missing opt-in CloudNativePG (`postgresql.cnpg.io/v1`) `Cluster` mode and documented `<fullname>-postgres-rw` `dsn` Secret contract. | `deploy/helm/zenvora/templates/postgres.yaml:1-106`, `deploy/helm/zenvora/values.yaml:77-83`, `api.yaml:53-57`, `gateway.yaml:78-82` |
| **Valkey** | Single `StatefulSet` (`replicas: 1`), `valkey/valkey:9.2.1-alpine`. `api.yaml` injects no `ZENVORA_VALKEY_*` env vars. | Missing opt-in PDB/spread, and `api/app/main.py` `/readyz` treats Valkey failure as hard `503`. | `deploy/helm/zenvora/templates/valkey.yaml:12,38,43`, `api/app/main.py:162-212` |
| **Gateway (stateless)** | Split profiles already support `HorizontalPodAutoscaler` and `PodDisruptionBudget`. | Reference template pattern to extract into `_helpers.tpl` and reuse across stateless workloads. | `deploy/helm/zenvora/templates/gateway.yaml:349,374` |
| **API / UI / Writer / Collectors** | `api.yaml:92` uses `/healthz` for `readinessProbe`; `collectors.yaml:41-44` hardcodes `SHARD_INDEX: "0"`; `storage-writer.yaml` and `collectors.yaml` have no readiness probes. | Switch `api.yaml` to `/readyz` (with Valkey degraded `200` + `ZENVORA_VALKEY_*` env), add `RollingUpdate`/PDB/HPA/spread to `api`/`ui`/`storage-writer`, keep `collectors` at `replicas: 1`. | `deploy/helm/zenvora/templates/api.yaml:11,84-92`, `ui.yaml:11,40-48`, `storage-writer.yaml:15`, `collectors.yaml:11,41-44` |
| **Backup / Restore / Upgrade** | Hosted-lite scripts (`backup-hosted-lite.sh`, `restore-hosted-lite.sh` using ClickHouse `BACKUP DATABASE`), `upgrade-and-rollback-guide.md`, and `ha-and-airgap-validation.md` exist. | Missing unified `chaos-drill.sh`, `dr-backup-restore-drill.sh`, and `upgrade-drill.sh` supporting `--mode dry-run \| k8s \| compose`. | `scripts/backup-hosted-lite.sh:11-35`, `scripts/restore-hosted-lite.sh:11-35`, `docs/implementation/phase-49/upgrade-and-rollback-guide.md` |
| **DB Version Matrix (CI)** | `storage-integration` job tests only PG `19` (`0.8.7-pg19-trixie`) and ClickHouse `26.8` (`26.8.55-alpine`). | Needs parameterization into a 3-entry `strategy.matrix` covering N / N-1 / N-2 PG (`19`, `18`, `17`) and CH (`26.8`, `25.8`, `24.8`). | `.github/workflows/ci.yml:98-146` |
| **PromQL** | Pure-Python `lexer.py`, `parser.py`, `compiler.py`, `api/tests/test_promql.py`, and 18-line `docs/promql-support.md`. | Missing Prometheus-aligned compliance suite (`test_promql_conformance.py`), live differential script, and expanded `docs/promql-support.md`. | `api/app/promql/README.md`, `api/tests/test_promql.py`, `docs/promql-support.md:1-18` |

## Local Environment Constraints (Verified)

| Tool | Status on Local Host | Implication |
|---|---|---|
| `go` | `/usr/bin/go` | Go unit tests (`storage/clickhouse/...`) run locally; `-race` verified in Linux CI. |
| `python3` | `/usr/bin/python3` (`api/.venv/bin/` present) | Run `pytest` and `ruff` via `api/.venv/bin/` when installed. |
| `helm` | **MISSING** locally | `helm lint`/`helm template` runs in GitHub Actions `helm-and-airgap` job (`.github/workflows/ci.yml:346-378`) or via container image. |
| `podman` / `docker` | Present | Local Compose smoke tests can run; multi-node k8s/OpenShift chaos/DR/upgrade drills require a real cluster. |

## Architectural Decisions & Rejected Alternatives

1. **Dedicated 3-node ClickHouse Keeper reusing `clickhouse-server` image (`HA-02`):**
   - *Decision:* Run ClickHouse Keeper using `clickhouse/clickhouse-server:26.8.55-alpine` in keeper mode (`clickhouse-keeper --config-file=...`). Trade-off: 2 ClickHouse + 3 Keeper = `5` pods / `5` PVCs, chosen over 3-pod embedded Keeper to isolate Raft heartbeats from ClickHouse server OOMs and heavy background merges.
   - *Rejected:* Adding Apache ZooKeeper or a separate `clickhouse/clickhouse-keeper` image (adds an 11th OCI tarball to `deploy/airgap/manifest.yaml`); 3-pod embedded Keeper (shares process lifecycle with ClickHouse server).
2. **Opt-in replicated ClickHouse migration rewriter scoped to `00001..00004` (`HA-02`):**
   - *Decision:* Add `storage/clickhouse/replicated.go` wired to `--ch-replicated` / `ZENVORA_CH_REPLICATED=true` and `--ch-cluster` in `storage/cmd/migrate/main.go`. It transforms `MergeTree()`, `ReplacingMergeTree(updated_at)`, `AggregatingMergeTree()`, and `SummingMergeTree()` to `Replicated*MergeTree(...)` and emits `ON CLUSTER <clusterName>` on `CREATE TABLE` and `CREATE MATERIALIZED VIEW` statements. Fails closed on unknown `MergeTree` variants.
   - *Rejected:* Editing `storage/clickhouse/migrations/00001..00004.sql` in place (violates `upgrade-and-rollback-guide.md:62`); building a general ClickHouse SQL AST parser.
3. **Postgres HA mode toggle preserving opaque `dsn` Secret (`HA-04`):**
   - *Decision:* Add `postgres.ha.mode: "standalone" | "cnpg"` (default `"standalone"` in `values.yaml`, `"cnpg"` in `values-ha.yaml`). Render `postgresql.cnpg.io/v1` `Cluster` in `postgres-cnpg.yaml` only when `mode == "cnpg"` with native `enablePDB: true`. Reuse the existing `zenvora.postgresSecretName` (`key: dsn`) contract pointing to `<fullname>-postgres-rw`.
   - *Rejected:* Making CloudNativePG mandatory (breaks zero-CRD `values-lite.yaml`); adding a dead `zenvora.postgresHost` helper or plumbing parallel host/DSN env vars into `api` and `gateway`.
4. **Explicit Evidence Boundaries (`HA-06..08`, `HA-10`):**
   - *Decision:* Provide runnable `--mode dry-run | k8s | compose` drill scripts and a parameterized `storage-integration` CI matrix (`PENDING_CI_RUN`). Record live multi-node chaos/DR/upgrade executions and CNPG `[HUMAN REVIEW]` in `docs/validation/real-server-validation-register.md` as `DEFERRED_TO_REAL_SERVER_VALIDATION`.
   - *Rejected:* Claiming cluster HA/DR pass from local unit tests or dry-run output.

## Key Risks & Human Review Gates

- **`[HUMAN REVIEW]` (`19b-01` Task 3):** `storage/cmd/migrate/main.go:3-7` carries a security header; `--ch-replicated` / `WrapReplicatedFS` changes require review before merge.
- **`[HUMAN REVIEW]` (`19b-02` Task 2):** CloudNativePG role/secret bootstrap (`postgres-cnpg.yaml`) touches database credential plumbing and RLS role boundaries (`zenvora_migrator` vs. `zenvora_app` `NOBYPASSRLS`).
- **ClickHouse Keeper quorum:** Requires odd replica count (`3`) and `PodDisruptionBudget` (`minAvailable: 2`) to prevent split-brain during voluntary node drains.
- **Zero-downtime rolling upgrades:** `RollingUpdate` with `maxUnavailable: 0` + `maxSurge: 1` requires spare cluster capacity for `1` additional pod per Deployment; `preStop` sleep gives in-flight connections time to drain after EndpointSlice removal.
- **N-1/N-2 DB images:** Exact patch tags/digests for PG 17/18 and ClickHouse 24.8/25.8 must be resolved and pinned during `19b-05` Task 1 before merging CI (`N` already pinned: `pgvector/pgvector:0.8.7-pg19-trixie`, `clickhouse/clickhouse-server:26.8.55-alpine`).

## EGM Review Changelog

- **2026-12-31 (`egm-resolve`):** Applied `25` accepted fixes (`6` Blocker, `12` Major, `7` Nit) and declined `2` Nits (`Nit-8` `files_modified` verbs/acronym expansions, `Nit-9` pre-existing register baseline/`Hummingbird` references). Key changes: serialized waves (`19b-02`→Wave 2, `19b-04`→Wave 3, `19b-05`→Wave 4); removed `zenvora.postgresHost` in favor of CNPG `dsn` Secret contract; kept `collectors` at `replicas: 1` (no HPA); injected `ZENVORA_VALKEY_*` and scoped API `/readyz` Valkey check to degraded `200`; scoped `replicated.go` to `00001..00004` with `ON CLUSTER` for tables and MVs; drove `KafkaTopic` CRs from `values.yaml` `kafka.topics` + CNPG `enablePDB: true`; renamed PromQL suite to `"Prometheus-aligned"` and documented `rate()`/`nan` deltas; standardized ClickHouse DR on `BACKUP DATABASE`; parameterized `storage-integration` into a 3-entry CI matrix.

---
phase: 19b-ha-dr-matrix-promql
plan: "01"
type: execute
wave: 1
depends_on: []
files_modified:
  - deploy/helm/zenvora/values.yaml
  - deploy/helm/zenvora/values-ha.yaml
  - deploy/helm/zenvora/templates/_helpers.tpl
  - deploy/helm/zenvora/templates/clickhouse-keeper.yaml
  - deploy/helm/zenvora/templates/clickhouse.yaml
  - storage/clickhouse/replicated.go
  - storage/clickhouse/replicated_test.go
  - storage/cmd/migrate/main.go
autonomous: true
requirements:
  - HA-02

must_haves:
  truths:
    - "clickhouse.ha.enabled defaults to false in values.yaml (preserving standalone replicas: 1) and is true in values-ha.yaml with keeperReplicas: 3 and clusterName: 'zenvora_ha'"
    - "clickhouse-keeper.yaml renders a 3-node StatefulSet, headless Service, ConfigMap, and PDB (reusing zenvora.pdb in _helpers.tpl, minAvailable: 2) reusing clickhouse/clickhouse-server:26.8.55-alpine (zero new air-gap images) with PSS restricted / OpenShift restricted-v2 securityContext"
    - "clickhouse.yaml renders HA headless Service, remote_servers/zookeeper/macros ConfigMap (Downward API POD_NAME, <replica from_env='POD_NAME'/>, <internal_replication>true</internal_replication>, optional insert_quorum), podAntiAffinity, PDB, and preStop hook when clickhouse.ha.enabled is true"
    - "storage/clickhouse/replicated.go is scoped strictly to 00001..00004 (failing closed on unknown MergeTree variants), rewrites MergeTree, ReplacingMergeTree(updated_at), AggregatingMergeTree, and SummingMergeTree to Replicated*MergeTree, emits ON CLUSTER <clusterName> on CREATE TABLE and CREATE MATERIALIZED VIEW statements, and leaves applied SQL files untouched"
  artifacts:
    - path: "deploy/helm/zenvora/values-ha.yaml"
      provides: "Opt-in HA Helm values overlay enabling ClickHouse Keeper + replicated ClickHouse"
      contains: "clusterName: \"zenvora_ha\""
    - path: "deploy/helm/zenvora/templates/clickhouse-keeper.yaml"
      provides: "3-node ClickHouse Keeper StatefulSet, headless Service, ConfigMap, and PDB"
      contains: "zenvora.pdb"
    - path: "storage/clickhouse/replicated.go"
      provides: "Opt-in ClickHouse Replicated*MergeTree + ON CLUSTER DDL rewriter scoped to 00001..00004"
      contains: "RewriteReplicatedDDL"
    - path: "storage/clickhouse/replicated_test.go"
      provides: "Unit tests verifying engine rewrite, ON CLUSTER on tables & MVs, ReplacingMergeTree(updated_at), idempotency, and fail-closed unknown engines"
      contains: "TestRewriteReplicatedDDL"
  key_links:
    - from: "deploy/helm/zenvora/templates/clickhouse.yaml"
      to: "deploy/helm/zenvora/templates/clickhouse-keeper.yaml"
      via: "zookeeper XML block pointing to <fullname>-clickhouse-keeper-{0..2} headless DNS"
    - from: "storage/cmd/migrate/main.go"
      to: "storage/clickhouse/replicated.go"
      via: "--ch-replicated flag / ZENVORA_CH_REPLICATED env var and --ch-cluster wrapping ClickHouse migration FS before runGoose"
---

<objective>
Deliver opt-in ClickHouse Keeper HA, replicated ClickHouse Helm manifests (`values-ha.yaml`), reusable `_helpers.tpl` PDB/HPA/spread helpers, and an opt-in `Replicated*MergeTree` + `ON CLUSTER` migration rewriter scoped to `00001..00004` without adding new OCI images or editing applied SQL migrations (`HA-02`).

Purpose: Enable 2+ ClickHouse replicas with quorum-backed Keeper coordination in multi-node HA deployments while leaving `values.yaml` and `values-lite.yaml` single-node defaults unchanged.
Output: `values-ha.yaml`, `clickhouse-keeper.yaml`, `_helpers.tpl` HA helpers, HA-aware `clickhouse.yaml`, `storage/clickhouse/replicated.go` + unit tests, and `--ch-replicated` wiring in `storage/cmd/migrate/main.go` (`[HUMAN REVIEW]`).
</objective>

<context>
@.planning/ROADMAP.md
@.planning/phases/19b-ha-dr-matrix-promql/19b-RESEARCH.md

@deploy/helm/zenvora/values.yaml
@deploy/helm/zenvora/templates/_helpers.tpl
@deploy/helm/zenvora/templates/clickhouse.yaml
@storage/cmd/migrate/main.go
@storage/clickhouse/migrations/00001_init_telemetry.sql
</context>

<tasks>

<task type="auto">
  <name>Task 1: Add clickhouse.ha values, _helpers.tpl HA blocks, and clickhouse-keeper.yaml</name>
  <files>deploy/helm/zenvora/values.yaml, deploy/helm/zenvora/values-ha.yaml, deploy/helm/zenvora/templates/_helpers.tpl, deploy/helm/zenvora/templates/clickhouse-keeper.yaml</files>
  <action>
    1. First confirm whether `clickhouse-keeper` binary exists inside `clickhouse/clickhouse-server:26.8.55-alpine` and runs under an arbitrary non-root UID (record finding in plan summary if container runtime is available).
    2. Add compact reusable template blocks in `deploy/helm/zenvora/templates/_helpers.tpl`: `zenvora.pdb`, `zenvora.hpa`, and `zenvora.topologySpread`.
    3. In `deploy/helm/zenvora/values.yaml`, add a `clickhouse.ha` block defaulting to `enabled: false`, `keeperReplicas: 3`, `clusterName: "zenvora_ha"`, `insertQuorum: 0`, `keeperStorageSize: "10Gi"`, `keeperResources: {requests: {cpu: "100m", memory: "256Mi"}, limits: {cpu: "500m", memory: "512Mi"}}`, `pdb.minAvailable: 1`, and `keeperPdb.minAvailable: 2`.
    4. Create `deploy/helm/zenvora/values-ha.yaml` enabling `clickhouse.ha.enabled: true` and `clickhouse.replicas: 2` (subsequent plans in Waves 2–3 extend this file).
    5. Create `deploy/helm/zenvora/templates/clickhouse-keeper.yaml` gated on `{{- if and .Values.clickhouse.enabled .Values.clickhouse.ha.enabled }}`:
       - ConfigMap with Raft Keeper XML (`raft_configuration` rendered for `keeperReplicas` ordinal peers).
       - Headless Service (`clusterIP: None`, ports `9181` client and `9234` raft).
       - StatefulSet reusing `clickhouse/clickhouse-server:26.8.55-alpine`, deriving Raft `server_id` from StatefulSet ordinal (`${HOSTNAME##*-}` + 1) via startup shell wrapper into a writable `emptyDir` config path before launching `clickhouse-keeper --config-file=...`. Mount writable `emptyDir` volumes at `/var/lib/clickhouse-keeper`, `/var/log/clickhouse-keeper`, and `/tmp` for `readOnlyRootFilesystem: true`. Add `tcpSocket` liveness/readiness probes on port `9181`, `podAntiAffinity`, and `volumeClaimTemplates`.
       - PDB rendered via `include "zenvora.pdb"` with `minAvailable: {{ .Values.clickhouse.ha.keeperPdb.minAvailable }}`.
  </action>
  <verify>
    <automated>if command -v helm >/dev/null; then helm lint deploy/helm/zenvora -f deploy/helm/zenvora/values-ha.yaml; else echo "SKIP: helm not installed locally — run in CI helm-and-airgap job"; fi</automated>
  </verify>
  <done>
    `values.yaml` keeps `clickhouse.ha.enabled: false`; `values-ha.yaml` enables 3-node Keeper; `clickhouse-keeper.yaml` reuses the existing ClickHouse image with concrete mounts, `server_id` derivation, `9181` probes, and `zenvora.pdb`.
  </done>
</task>

<task type="auto">
  <name>Task 2: Extend clickhouse.yaml for HA cluster XML, Downward API macros, anti-affinity, PDB, and drain</name>
  <files>deploy/helm/zenvora/templates/clickhouse.yaml</files>
  <action>
    Update `deploy/helm/zenvora/templates/clickhouse.yaml` so that when `.Values.clickhouse.ha.enabled` is true:
    1. Render a headless Service (`<fullname>-clickhouse-headless`, `clusterIP: None`) for inter-replica DNS.
    2. Inject Downward API env var `POD_NAME` (`valueFrom.fieldRef.fieldPath: metadata.name`).
    3. Render a ConfigMap mounted at `/etc/clickhouse-server/config.d/ha.xml` defining:
       - `<remote_servers>` with `clusterName`, 1 shard x `replicas` replicas, and `<internal_replication>true</internal_replication>`.
       - `<zookeeper>` listing each `<node><host><fullname>-clickhouse-keeper-<i>.<fullname>-clickhouse-keeper.<ns>.svc.cluster.local</host><port>9181</port></node>`.
       - `<macros>` with `<cluster>{{ .Values.clickhouse.ha.clusterName }}</cluster>`, `<shard>01</shard>`, and `<replica from_env="POD_NAME"/>`.
       - Optional `insert_quorum` profile setting when `.Values.clickhouse.ha.insertQuorum` > 0.
    4. Add `podAntiAffinity` (preferred across `kubernetes.io/hostname`), `lifecycle.preStop` sleep (`10s`) with `terminationGracePeriodSeconds: 30`, and PDB via `include "zenvora.pdb"`.
    5. Leave standalone rendering identical when `clickhouse.ha.enabled` is `false`.
  </action>
  <verify>
    <automated>if command -v helm >/dev/null; then helm template zenvora deploy/helm/zenvora -f deploy/helm/zenvora/values-ha.yaml >/dev/null; else echo "SKIP: helm not installed locally — verify in CI"; fi</automated>
  </verify>
  <done>
    Standalone `clickhouse.yaml` output is unchanged when HA is disabled; HA mode renders headless DNS, `ha.xml` with `from_env="POD_NAME"`, `internal_replication`, anti-affinity, `zenvora.pdb`, and `preStop` hook.
  </done>
</task>

<task type="auto">
  <name>Task 3: Implement opt-in Replicated*MergeTree + ON CLUSTER DDL rewriter for 00001..00004 [HUMAN REVIEW]</name>
  <files>storage/clickhouse/replicated.go, storage/clickhouse/replicated_test.go, storage/cmd/migrate/main.go</files>
  <action>
    `[HUMAN REVIEW]`: `storage/cmd/migrate/main.go:3-7` carries a security review header; changes to migration execution paths require human review prior to production rollout.
    1. Create `storage/clickhouse/replicated.go` exporting `RewriteReplicatedDDL(sql string, clusterName string) (string, error)` and `WrapReplicatedFS(fsys fs.FS, dir string, clusterName string) (fs.FS, error)`:
       - Scope strictly to migration files `00001_init_telemetry.sql`, `00002_logs_events.sql`, `00003_flows.sql`, and `00004_otel_traces.sql`. Fail closed (return error) if an unrecognized `MergeTree` engine variant is encountered.
       - Extract `<table>` from `CREATE TABLE IF NOT EXISTS [db.]<table>` (case-insensitive) and rewrite:
         - `ENGINE = MergeTree()` -> `ENGINE = ReplicatedMergeTree('/clickhouse/tables/{cluster}/{shard}/{database}/<table>', '{replica}')`
         - `ENGINE = ReplacingMergeTree(<col>)` -> `ENGINE = ReplicatedReplacingMergeTree('/clickhouse/tables/{cluster}/{shard}/{database}/<table>', '{replica}', <col>)`
         - `ENGINE = AggregatingMergeTree()` -> `ENGINE = ReplicatedAggregatingMergeTree('/clickhouse/tables/{cluster}/{shard}/{database}/<table>', '{replica}')`
         - `ENGINE = SummingMergeTree()` -> `ENGINE = ReplicatedSummingMergeTree('/clickhouse/tables/{cluster}/{shard}/{database}/<table>', '{replica}')`
       - Inject `ON CLUSTER <clusterName>` into `CREATE TABLE IF NOT EXISTS [db.]<table>` and `CREATE MATERIALIZED VIEW IF NOT EXISTS [db.]<mv>` statements (so all 5 materialized views replicate DDL across replicas).
       - Leave already-replicated engines untouched and preserve all codecs, `PARTITION BY`, `ORDER BY`, and `TTL` clauses.
       - Build `WrapReplicatedFS` using `fstest.MapFS` rewriting SQL files for `up`; pass through `down` statements untouched (with `ON CLUSTER` note) and ensure `status` reads version filenames identically. Document that `goose_db_version` remains local to the migration target replica (run migrations against a single consistent replica ordinal or document HA tracking).
       - Do **not** modify any file in `storage/clickhouse/migrations/`.
    2. Create `storage/clickhouse/replicated_test.go` (`TestRewriteReplicatedDDL`) verifying all 4 migration files (`00001_init_telemetry.sql`, `00002_logs_events.sql`, `00003_flows.sql`, `00004_otel_traces.sql`) rewrite to expected `Replicated*MergeTree` + `ON CLUSTER` DDL (including `ReplacingMergeTree(updated_at)` and all 5 materialized views), stay idempotent when run twice, and return an error on an unknown `MergeTree` variant.
    3. Wire `--ch-replicated` flag (default from `ZENVORA_CH_REPLICATED=true`) and `--ch-cluster` (default `zenvora_ha`) in `storage/cmd/migrate/main.go` so `runGoose` uses `WrapReplicatedFS` only when opted in.
  </action>
  <verify>
    <automated>cd storage && go test -v ./clickhouse/... ./cmd/migrate/...</automated>
  </verify>
  <done>
    All ClickHouse migration files `00001..00004` remain untouched; `go test ./clickhouse/... ./cmd/migrate/...` passes with replicated DDL, `ON CLUSTER` on tables & MVs, `ReplacingMergeTree(updated_at)`, and fail-closed unknown engine tests verified.
  </done>
</task>

</tasks>

<success_criteria>
- `clickhouse.ha.enabled: false` preserves single-node standalone output unchanged.
- `values-ha.yaml` + `clickhouse-keeper.yaml` + `clickhouse.yaml` define a 3-node Keeper + 2-node replicated ClickHouse topology with zero new container images.
- `storage/clickhouse/replicated.go` passes unit tests against `00001..00004` (including `ON CLUSTER` on tables/MVs and fail-closed unknown engines) without mutating applied migration files.
</success_criteria>

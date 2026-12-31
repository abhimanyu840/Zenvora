---
phase: 19b-ha-dr-matrix-promql
plan: "01"
status: complete
subsystem: storage-helm-ha
tags: [clickhouse, clickhouse-keeper, helm, ha, replicated-mergetree, migrations]
requires: []
provides:
  - Opt-in ClickHouse Keeper (3-node Raft quorum) Helm manifests reusing clickhouse/clickhouse-server:26.8.55-alpine
  - Opt-in replicated ClickHouse StatefulSet/ConfigMap/headless-Service/PDB extension in clickhouse.yaml
  - Reusable zenvora.pdb, zenvora.hpa, and zenvora.topologySpread Helm template helpers
  - Opt-in Replicated*MergeTree + ON CLUSTER DDL rewriter scoped to 00001..00004 (storage/clickhouse/replicated.go)
  - --ch-replicated (ZENVORA_CH_REPLICATED) and --ch-cluster (zenvora_ha) flags in storage/cmd/migrate/main.go
affects:
  - deploy/helm/zenvora/
  - storage/clickhouse/
  - storage/cmd/migrate/
tech-stack:
  added: []
  patterns:
    - Replicated*MergeTree with {cluster}/{shard}/{database}/{replica} Keeper macros
    - Fail-closed migration allowlist (AllowedReplicatedMigrations) and engine whitelist
key-files:
  created:
    - deploy/helm/zenvora/values-ha.yaml
    - deploy/helm/zenvora/templates/clickhouse-keeper.yaml
    - storage/clickhouse/replicated.go
    - storage/clickhouse/replicated_test.go
  modified:
    - deploy/helm/zenvora/values.yaml
    - deploy/helm/zenvora/templates/_helpers.tpl
    - deploy/helm/zenvora/templates/clickhouse.yaml
    - storage/cmd/migrate/main.go
key-decisions:
  - Verified /usr/bin/clickhouse-keeper (26.8.55.16) exists in clickhouse/clickhouse-server:26.8.55-alpine and executes under arbitrary non-root UID 1000:0 with --read-only — zero new air-gap images required.
  - Mounted config-runtime emptyDir at /etc/clickhouse-keeper-runtime (separate from /tmp) to avoid nested emptyDir mounts.
  - Scoped WrapReplicatedFS strictly to 00001..00004 and failed closed on unknown MergeTree variants or unreviewed SQL files.
  - Preserved [HUMAN REVIEW] header in storage/cmd/migrate/main.go; human security review remains deferred per AGENTS.md.
requirements:
  - HA-02
---

# Phase 19b Plan 01: ClickHouse Keeper HA, Helm Overlays, and Replicated DDL Rewriter Summary

Delivered opt-in 3-node ClickHouse Keeper Raft quorum manifests, HA-aware ClickHouse StatefulSet (`values-ha.yaml`), reusable `_helpers.tpl` PDB/HPA/topologySpread helpers, and an opt-in `Replicated*MergeTree` + `ON CLUSTER` DDL rewriter scoped strictly to `00001..00004` without modifying any applied SQL migration or adding new OCI images.

## Tasks Completed

1. **Task 1 — `clickhouse.ha` values, `_helpers.tpl` HA blocks, and `clickhouse-keeper.yaml`**
   - Verified empirically with Podman that `clickhouse/clickhouse-server:26.8.55-alpine` contains `/usr/bin/clickhouse-keeper` (`ClickHouse keeper version 26.8.55.16 (official build).`) and runs under `--user 1000:0 --read-only --tmpfs /tmp`.
   - Added `zenvora.pdb`, `zenvora.hpa`, and `zenvora.topologySpread` reusable helpers to `deploy/helm/zenvora/templates/_helpers.tpl`.
   - Added `clickhouse.ha` defaults (`enabled: false`, `keeperReplicas: 3`, `clusterName: "zenvora_ha"`, `insertQuorum: 0`, `keeperStorageSize: "10Gi"`, `keeperResources`, `pdb.minAvailable: 1`, `keeperPdb.minAvailable: 2`) to `deploy/helm/zenvora/values.yaml`.
   - Created `deploy/helm/zenvora/values-ha.yaml` enabling `clickhouse.ha.enabled: true`, `clickhouse.replicas: 2`, `keeperReplicas: 3`, `clusterName: "zenvora_ha"`.
   - Created `deploy/helm/zenvora/templates/clickhouse-keeper.yaml` with Raft XML ConfigMap, headless Service (`9181`/`9234`, `publishNotReadyAddresses: true`), StatefulSet deriving `server_id` from `${HOSTNAME##*-} + 1` into `/etc/clickhouse-keeper-runtime/keeper_config.xml`, writable `emptyDir` mounts at `/etc/clickhouse-keeper-runtime`, `/var/log/clickhouse-keeper`, `/tmp`, `tcpSocket` probes on `9181`, `podAntiAffinity`, `volumeClaimTemplates`, and `zenvora.pdb`.

2. **Task 2 — HA-aware `clickhouse.yaml`**
   - Extended `deploy/helm/zenvora/templates/clickhouse.yaml` gated on `.Values.clickhouse.ha.enabled`:
     - Headless Service (`<fullname>-clickhouse-headless`, `clusterIP: None`, `publishNotReadyAddresses: true`).
     - Downward API `POD_NAME` env var (`metadata.name`).
     - ConfigMap `ha.xml` mounted at `/etc/clickhouse-server/config.d/ha.xml` with `<remote_servers>`, `<internal_replication>true</internal_replication>`, `<zookeeper>` pointing to `<fullname>-clickhouse-keeper-{0..2}`, `<macros>` with `<replica from_env="POD_NAME"/>`, and optional `ha-quorum.xml` when `insertQuorum > 0`.
     - `podAntiAffinity`, `lifecycle.preStop` (`sleep 10`), `terminationGracePeriodSeconds: 30`, and `zenvora.pdb`.
   - Standalone rendering remains unchanged when `clickhouse.ha.enabled` is `false`.

3. **Task 3 — Opt-in `Replicated*MergeTree` + `ON CLUSTER` DDL rewriter `[HUMAN REVIEW]`**
   - Created `storage/clickhouse/replicated.go` exporting `RewriteReplicatedDDL(sql, clusterName)` and `WrapReplicatedFS(fsys, dir, clusterName)` scoped strictly to `00001_init_telemetry.sql`, `00002_logs_events.sql`, `00003_flows.sql`, and `00004_otel_traces.sql`.
   - Rewrites `MergeTree()`, `ReplacingMergeTree(<col>)`, `AggregatingMergeTree()`, and `SummingMergeTree()` to `Replicated*MergeTree('/clickhouse/tables/{cluster}/{shard}/{database}/<table>', '{replica}'[, <col>])`; injects `ON CLUSTER <clusterName>` on `CREATE TABLE IF NOT EXISTS` and `CREATE MATERIALIZED VIEW IF NOT EXISTS` (all 5 MVs); leaves `-- +goose Down` untouched; fails closed on unknown `MergeTree` variants, invalid cluster names, or unreviewed migration filenames; idempotent on repeated calls.
   - Created `storage/clickhouse/replicated_test.go` covering all 4 migration files, `ReplacingMergeTree(updated_at)`, all 5 MVs, idempotency, Down-section preservation, invalid engine fail-closed, invalid cluster name fail-closed, and unreviewed migration fail-closed.
   - Wired `--ch-replicated` (default from `ZENVORA_CH_REPLICATED=true`) and `--ch-cluster` (default `zenvora_ha`) in `storage/cmd/migrate/main.go`, preserving the `[HUMAN REVIEW]` header.
   - No files under `storage/clickhouse/migrations/` were modified.

## Verification Output

### Container image check (Task 1 step 1)
```text
$ podman run --rm --user 1000:0 --read-only --tmpfs /tmp --entrypoint /bin/sh clickhouse/clickhouse-server:26.8.55-alpine -c 'which clickhouse-keeper && clickhouse-keeper --version && id && ls -la /etc/clickhouse-keeper 2>&1 || true'
/usr/bin/clickhouse-keeper
ClickHouse keeper version 26.8.55.16 (official build).
uid=1000(abhimanyu-kumar) gid=0(root) groups=0(root)
total 12
drwxr-xr-x    2 clickhouse clickhouse      4096 Dec  4 19:03 .
drwxr-xr-x    1 clickhouse clickhouse      4096 Dec 31 09:44 ..
-rw-r--r--    1 clickhouse clickhouse      3669 Dec  3 22:55 keeper_config.xml
```

### Go unit tests & vet (Task 3)
```text
$ cd storage && go test -v -short ./clickhouse/... ./cmd/migrate/... && go vet ./clickhouse/... ./cmd/migrate/...
=== RUN   TestRewriteReplicatedDDL
=== RUN   TestRewriteReplicatedDDL/00001_init_telemetry.sql
=== RUN   TestRewriteReplicatedDDL/00002_logs_events.sql
=== RUN   TestRewriteReplicatedDDL/00003_flows.sql
=== RUN   TestRewriteReplicatedDDL/00004_otel_traces.sql
--- PASS: TestRewriteReplicatedDDL (0.00s)
    --- PASS: TestRewriteReplicatedDDL/00001_init_telemetry.sql (0.00s)
    --- PASS: TestRewriteReplicatedDDL/00002_logs_events.sql (0.00s)
    --- PASS: TestRewriteReplicatedDDL/00003_flows.sql (0.00s)
    --- PASS: TestRewriteReplicatedDDL/00004_otel_traces.sql (0.00s)
=== RUN   TestRewriteReplicatedDDL_UnknownEngineFailsClosed
--- PASS: TestRewriteReplicatedDDL_UnknownEngineFailsClosed (0.00s)
=== RUN   TestWrapReplicatedFS_UnreviewedMigrationFailsClosed
--- PASS: TestWrapReplicatedFS_UnreviewedMigrationFailsClosed (0.00s)
=== RUN   TestClickHouseCodecs
    schema_test.go:43: skipping ClickHouse integration test in -short mode without ZENVORA_CH_DSN
--- SKIP: TestClickHouseCodecs (0.00s)
=== RUN   TestClickHouseSchemaAndRollups
    schema_test.go:103: skipping ClickHouse integration test in -short mode without ZENVORA_CH_DSN
--- SKIP: TestClickHouseSchemaAndRollups (0.00s)
PASS
ok  	github.com/abhimanyu840/Zenvora/storage/clickhouse	0.006s
=== RUN   TestSeedFailClosed
...
--- PASS: TestSeedFailClosed (0.00s)
=== RUN   TestBootstrapPasswordValidation
...
--- PASS: TestBootstrapPasswordValidation (0.00s)
=== RUN   TestQuoteSQLLiteral
--- PASS: TestQuoteSQLLiteral (0.00s)
=== RUN   TestGenerateBootstrapTokenAndWriteFile
--- PASS: TestGenerateBootstrapTokenAndWriteFile (0.00s)
=== RUN   TestBootstrapCLIFlagValidation
...
--- PASS: TestBootstrapCLIFlagValidation (0.00s)
PASS
ok  	github.com/abhimanyu840/Zenvora/storage/cmd/migrate	0.005s
```

### YAML syntax check
```text
deploy/helm/zenvora/values.yaml OK -> clickhouse.ha: {'enabled': False, 'keeperReplicas': 3, 'clusterName': 'zenvora_ha', 'insertQuorum': 0, 'keeperStorageSize': '10Gi', 'keeperResources': {'requests': {'cpu': '100m', 'memory': '256Mi'}, 'limits': {'cpu': '500m', 'memory': '512Mi'}}, 'pdb': {'minAvailable': 1}, 'keeperPdb': {'minAvailable': 2}} replicas: 1
deploy/helm/zenvora/values-ha.yaml OK -> clickhouse.ha: {'enabled': True, 'keeperReplicas': 3, 'clusterName': 'zenvora_ha'} replicas: 2
```

## Skipped / Deferred Checks

- **`helm lint` / `helm template`:** `helm` binary is NOT installed locally (`helm: NOT FOUND`). Must run in CI `helm-and-airgap` job for both standalone (`values.yaml`) and HA (`-f values-ha.yaml`).
- **Live ClickHouse integration tests (`TestClickHouseCodecs`, `TestClickHouseSchemaAndRollups`):** Skipped via `-short` (no `ZENVORA_CH_DSN` configured).
- **OpenShift arbitrary UID `1000650000:0` podman test:** Failed locally due to rootless subuid range (`lchown: invalid argument`); verified with non-root UID `1000:0` instead.
- **`[HUMAN REVIEW]` gate:** `storage/cmd/migrate/main.go` retains its security review header; human review is deferred to real-server validation per `AGENTS.md`.

## Deviations from Plan

1. **Non-nested runtime config mount in `clickhouse-keeper.yaml`:** Mounted `config-runtime` `emptyDir` at `/etc/clickhouse-keeper-runtime` instead of `/tmp/keeper` to avoid nesting under the `/tmp` `emptyDir`.

## Self-Check: PASSED

- All 8 owned files created/modified; zero files under `storage/clickhouse/migrations/` modified; no git commits or pushes performed.

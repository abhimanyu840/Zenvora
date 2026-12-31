---
phase: 19b-ha-dr-matrix-promql
plan: "02"
type: execute
wave: 2
depends_on:
  - "19b-01"
files_modified:
  - deploy/helm/zenvora/templates/kafka-kraft.yaml
  - deploy/helm/zenvora/templates/postgres.yaml
  - deploy/helm/zenvora/templates/postgres-cnpg.yaml
  - deploy/helm/zenvora/templates/valkey.yaml
  - deploy/helm/zenvora/values.yaml
  - deploy/helm/zenvora/values-ha.yaml
autonomous: true
requirements:
  - HA-03
  - HA-04

must_haves:
  truths:
    - "kafka-kraft.yaml generates Strimzi KafkaTopic CRs directly from splitList ',' .Values.kafka.topics (including zenvora.flows.v1 once added to kafka.topics), sets unclean.leader.election.enable: false, supports requiredDuringSchedulingIgnoredDuringExecution anti-affinity in values-ha.yaml, and uses zenvora.pdb"
    - "postgres.ha.mode accepts 'standalone' (default in values.yaml) or 'cnpg' (set in values-ha.yaml); zero-CRD lite/standard installs are unaffected"
    - "postgres-cnpg.yaml renders a postgresql.cnpg.io/v1 Cluster (instances: 3, pgvector/pgvector:0.8.7-pg19-trixie, enablePDB: true, bootstrap.initdb + managed.roles for zenvora_migrator/zenvora_app, optional Barman S3 backup with s3Credentials keys) with [HUMAN REVIEW] markers and documents that secrets.postgresSecretName (key: dsn) must target <fullname>-postgres-rw"
    - "valkey.yaml and standalone postgres.yaml support opt-in PDB and topologySpreadConstraints reusing _helpers.tpl helpers"
  artifacts:
    - path: "deploy/helm/zenvora/templates/kafka-kraft.yaml"
      provides: "3-broker KRaft KafkaNodePool with dynamic KafkaTopic CRs, anti-affinity, unclean leader election disabled, and PDB"
      contains: "kind: KafkaTopic"
    - path: "deploy/helm/zenvora/templates/postgres-cnpg.yaml"
      provides: "CloudNativePG 3-instance HA Cluster CR with native enablePDB: true, dual-role RLS config, and optional Barman S3 backup"
      contains: "postgresql.cnpg.io/v1"
  key_links:
    - from: "deploy/helm/zenvora/values.yaml"
      to: "deploy/helm/zenvora/templates/kafka-kraft.yaml"
      via: "kafka.topics single source of truth shared between KafkaTopic CR loop and storage-writer ZENVORA_KAFKA_TOPICS"
    - from: "deploy/helm/zenvora/templates/postgres-cnpg.yaml"
      to: "deploy/helm/zenvora/templates/_helpers.tpl"
      via: "existing zenvora.postgresSecretName contract (key: dsn pointing at <fullname>-postgres-rw)"
---

<objective>
Complete 3-broker Kafka KRaft HA with dynamic `KafkaTopic` CRs driven from `values.yaml`, strict anti-affinity, `unclean.leader.election.enable: false`, and PDB (`HA-03`); add opt-in CloudNativePG (`cnpg`) 3-instance Postgres HA with native `enablePDB: true` and documented `dsn` Secret contract (`HA-04`, `[HUMAN REVIEW]`); and add opt-in PDB/topology spread to Valkey and standalone Postgres.

Purpose: Eliminate single points of failure in Kafka, Postgres, and Valkey for multi-node HA clusters without requiring CNPG CRDs in `lite` or default `standard` installs.
Output: Extended `kafka-kraft.yaml`, new `postgres-cnpg.yaml`, updated `postgres.yaml`, `valkey.yaml`, `values.yaml`, and `values-ha.yaml`.
</objective>

<context>
@.planning/ROADMAP.md
@.planning/phases/19b-ha-dr-matrix-promql/19b-RESEARCH.md

@deploy/helm/zenvora/values.yaml
@deploy/helm/zenvora/values-ha.yaml
@deploy/helm/zenvora/templates/_helpers.tpl
@deploy/helm/zenvora/templates/kafka-kraft.yaml
@deploy/helm/zenvora/templates/postgres.yaml
@deploy/helm/zenvora/templates/valkey.yaml
</context>

<tasks>

<task type="auto">
  <name>Task 1: Extend kafka-kraft.yaml with dynamic KafkaTopic CRs, strict anti-affinity, and PDB</name>
  <files>deploy/helm/zenvora/templates/kafka-kraft.yaml, deploy/helm/zenvora/values.yaml, deploy/helm/zenvora/values-ha.yaml</files>
  <action>
    1. In `deploy/helm/zenvora/values.yaml`, add `zenvora.flows.v1` to `kafka.topics` (or override in `values-ha.yaml` if keeping default `standard` at 4 topics — document choice explicitly so `storage-writer` consumes the exact same list), plus `kafka.topicDefaults` (`partitions: 6`, `retentionMs: 604800000`), `kafka.ha.strictAntiAffinity: false` (default; `true` in `values-ha.yaml`), and `kafka.pdb.enabled: false` (default; `true`, `minAvailable: 2` in `values-ha.yaml`).
    2. In `kafka-kraft.yaml`, set `unclean.leader.election.enable: false` in `Kafka.spec.kafka.config`.
    3. Add `template.pod.affinity.podAntiAffinity` on `KafkaNodePool`: `requiredDuringSchedulingIgnoredDuringExecution` when `kafka.ha.strictAntiAffinity` is true, else `preferredDuringSchedulingIgnoredDuringExecution` across `kubernetes.io/hostname`.
    4. Render PDB via `include "zenvora.pdb"` (`minAvailable: 2` when `replicas >= 3`, else `1`) gated on `kafka.pdb.enabled`.
    5. Generate Strimzi `KafkaTopic` CRs by looping over `splitList "," .Values.kafka.topics` (single source of truth shared with `storage-writer.yaml:43-44`), with `replicas: {{ min (int .Values.kafka.replicas) 3 }}` and `min.insync.replicas: {{ if gt (int .Values.kafka.replicas) 1 }}2{{ else }}1{{ end }}`.
  </action>
  <verify>
    <automated>if command -v helm >/dev/null; then test "$(helm template zenvora deploy/helm/zenvora -f deploy/helm/zenvora/values-ha.yaml | grep -c 'kind: KafkaTopic')" -ge 5; else echo "SKIP: helm not installed locally — verify in CI"; fi</automated>
  </verify>
  <done>
    `KafkaTopic` CRs match `.Values.kafka.topics` (including `zenvora.flows.v1`), `unclean.leader.election.enable: false` and strict anti-affinity are set in HA mode, and `values-lite.yaml` omits all Strimzi resources.
  </done>
</task>

<task type="auto">
  <name>Task 2: Add opt-in CloudNativePG Cluster template and document dsn Secret contract [HUMAN REVIEW]</name>
  <files>deploy/helm/zenvora/values.yaml, deploy/helm/zenvora/values-ha.yaml, deploy/helm/zenvora/templates/postgres-cnpg.yaml, deploy/helm/zenvora/templates/postgres.yaml</files>
  <action>
    1. Add `postgres.ha.mode: "standalone"` (`values.yaml` default; `"cnpg"` in `values-ha.yaml`), `postgres.ha.instances: 3`, `postgres.ha.migratorSecretName: ""`, `postgres.ha.appRoleSecretName: ""`, `postgres.ha.backup.enabled: false`, `postgres.ha.backup.destinationPath: ""`, `postgres.ha.backup.endpointURL: ""`, and `postgres.ha.backup.s3CredentialsSecretName: ""`.
    2. Gate `postgres.yaml` on `eq (.Values.postgres.ha.mode | default "standalone") "standalone"`.
    3. Create `postgres-cnpg.yaml` gated on `eq .Values.postgres.ha.mode "cnpg"`:
       - `[HUMAN REVIEW]` header documenting:
         - Dual-role RLS bootstrap (`zenvora_migrator` DDL owner vs. `zenvora_app` `LOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE` per `storage/cmd/migrate/main.go:421-432`).
         - CNPG mode reuses the existing `zenvora.postgresSecretName` contract (`api.yaml` and `gateway.yaml` consume opaque `ZENVORA_PG_APP_DSN` via `secretKeyRef: key: dsn`). Operators **must** set the `dsn` key in `secrets.postgresSecretName` to target `<fullname>-postgres-rw` (and `ZENVORA_PG_MIGRATE_DSN` for migrations).
       - `postgresql.cnpg.io/v1` `Cluster` with `instances`, `imageName` from `postgres.image`, `storage.size`, `affinity.enablePodAntiAffinity: true`, `enableSuperuserAccess: false`, and **`enablePDB: true`** (native CNPG PDB — do **not** emit a duplicate hand-rolled `PodDisruptionBudget`).
       - `bootstrap.initdb` (`database`, `owner: zenvora_migrator`, `secret.name` referencing a `kubernetes.io/basic-auth` Secret with keys `username`/`password`).
       - `managed.roles` declaring `zenvora_app` (`login: true`, `bypassrls: false`, `superuser: false`, `createdb: false`, `createrole: false`, `passwordSecret.name` referencing a `kubernetes.io/basic-auth` Secret).
       - Optional `backup.barmanObjectStore` (S3/SeaweedFS) specifying `destinationPath`, `endpointURL`, and `s3Credentials` (`accessKeyId.key: accessKeyId`, `secretAccessKey.key: secretAccessKey` from `s3CredentialsSecretName`).
  </action>
  <verify>
    <automated>if command -v helm >/dev/null; then test "$(helm template zenvora deploy/helm/zenvora -f deploy/helm/zenvora/values-ha.yaml | grep -c 'postgresql.cnpg.io/v1')" -ge 1; else echo "SKIP: helm not installed locally — verify in CI"; fi</automated>
  </verify>
  <done>
    Default `values.yaml` / `values-lite.yaml` render zero CNPG resources; `values-ha.yaml` renders a 3-instance CNPG `Cluster` with `enablePDB: true`, dual-role RLS config, `[HUMAN REVIEW]` markers, and documented `<fullname>-postgres-rw` `dsn` Secret contract.
  </done>
</task>

<task type="auto">
  <name>Task 3: Add opt-in PDB and topologySpreadConstraints to Valkey and standalone Postgres</name>
  <files>deploy/helm/zenvora/templates/valkey.yaml, deploy/helm/zenvora/templates/postgres.yaml, deploy/helm/zenvora/values.yaml, deploy/helm/zenvora/values-ha.yaml</files>
  <action>
    Add optional `pdb` (`enabled: false`, `minAvailable: 1`) and `topologySpreadConstraints` fields to `valkey` and `postgres` in `values.yaml`, and reuse `include "zenvora.pdb"` and `include "zenvora.topologySpread"` in `valkey.yaml` and standalone `postgres.yaml`. Enable `pdb` in `values-ha.yaml`.
  </action>
  <verify>
    <automated>if command -v helm >/dev/null; then helm lint deploy/helm/zenvora && helm lint deploy/helm/zenvora -f deploy/helm/zenvora/values-lite.yaml; else echo "SKIP: helm not installed locally — verify in CI"; fi</automated>
  </verify>
  <done>
    Standalone Postgres and Valkey templates reuse `_helpers.tpl` PDB and topology spread helpers while leaving single-node default manifests unchanged.
  </done>
</task>

</tasks>

<success_criteria>
- Dynamic Strimzi `KafkaTopic` CRs (driven from `.Values.kafka.topics`), strict anti-affinity, `unclean.leader.election.enable: false`, and PDB render in HA mode (`HA-03`).
- `postgres.ha.mode: "cnpg"` renders a 3-instance CNPG `Cluster` with native `enablePDB: true`, dual-role RLS config, documented `<fullname>-postgres-rw` `dsn` Secret contract, and `[HUMAN REVIEW]` marker (`HA-04`).
- `values-lite.yaml` renders zero Strimzi/CNPG CRDs.
</success_criteria>

---
phase: 19b-ha-dr-matrix-promql
plan: "02"
subsystem: infra
tags: [helm, kafka, strimzi, kraft, postgres, cnpg, valkey, pdb, rls, ha]

requires:
  - phase: 19b-ha-dr-matrix-promql
    provides: "Reusable zenvora.pdb and zenvora.topologySpread helpers in deploy/helm/zenvora/templates/_helpers.tpl (19b-01)"
provides:
  - "3-broker Kafka KRaft HA with dynamic Strimzi KafkaTopic CRs from kafka.topics, unclean.leader.election.enable: false, strict anti-affinity toggle, and PDB (HA-03)"
  - "Opt-in CloudNativePG 3-instance Postgres Cluster CR with native enablePDB: true, dual-role RLS bootstrap, optional Barman S3 backup, and documented dsn Secret contract (HA-04, [HUMAN REVIEW])"
  - "Opt-in PDB and topologySpreadConstraints for Valkey and standalone Postgres reusing _helpers.tpl"
affects: [deploy, helm, kafka, postgres, valkey, ha-dr]

tech-stack:
  added: []
  patterns:
    - "Single-source-of-truth Kafka topic list shared between storage-writer ZENVORA_KAFKA_TOPICS and Strimzi KafkaTopic CR loop"
    - "Profile/mode-gated CRD templates (ne global.profile 'lite' for Strimzi; eq postgres.ha.mode 'cnpg' for CloudNativePG)"
    - "Native CNPG enablePDB: true instead of duplicate hand-rolled PodDisruptionBudget"

key-files:
  created:
    - deploy/helm/zenvora/templates/postgres-cnpg.yaml
  modified:
    - deploy/helm/zenvora/templates/kafka-kraft.yaml
    - deploy/helm/zenvora/templates/postgres.yaml
    - deploy/helm/zenvora/templates/valkey.yaml
    - deploy/helm/zenvora/values.yaml
    - deploy/helm/zenvora/values-ha.yaml

key-decisions:
  - "Added zenvora.flows.v1 directly to kafka.topics in values.yaml (5 topics total) so storage-writer.yaml:43-44 and KafkaTopic CRs in kafka-kraft.yaml share a single source of truth."
  - "Added zenvora.componentLabels (component: kafka) to KafkaNodePool template.pod.metadata.labels so zenvora.pdb selector matches Strimzi broker pods."
  - "Structured topologySpreadConstraints as an opt-in object (enabled, maxSkew, topologyKey, whenUnsatisfiable) matching zenvora.topologySpread helper parameters."
  - "Did NOT add zenvora.postgresHost helper; preserved existing zenvora.postgresSecretName (key: dsn) contract targeting <fullname>-postgres-rw."
  - "Used CNPG native enablePDB: true without emitting a duplicate PodDisruptionBudget."

requirements-completed: [HA-03, HA-04]
status: complete
---

# Phase 19b Plan 02: Kafka KRaft HA, CNPG Postgres HA, and Valkey/Postgres PDB Summary

**Dynamic Strimzi KafkaTopic CRs driven from `kafka.topics` (including `zenvora.flows.v1`) with strict anti-affinity and `unclean.leader.election.enable: false`, opt-in CloudNativePG 3-instance Postgres Cluster with native `enablePDB: true` and `[HUMAN REVIEW]` dual-role RLS contract, and opt-in PDB/topologySpreadConstraints for Valkey and standalone Postgres.**

## Tasks Completed

1. **Task 1: Extend `kafka-kraft.yaml` with dynamic `KafkaTopic` CRs, strict anti-affinity, and PDB (`HA-03`)**
   - Added `zenvora.flows.v1` to `kafka.topics` in `deploy/helm/zenvora/values.yaml` (5 topics: `zenvora.metrics.v1`, `zenvora.logs.v1`, `zenvora.events.v1`, `zenvora.traces.v1`, `zenvora.flows.v1`), shared directly with `storage-writer.yaml:43-44`.
   - Added `kafka.topicDefaults` (`partitions: 6`, `retentionMs: 604800000`), `kafka.ha.strictAntiAffinity` (`false` default, `true` in `values-ha.yaml`), and `kafka.pdb` (`enabled: false`, `minAvailable: 2` default; `enabled: true` in `values-ha.yaml`).
   - Updated `deploy/helm/zenvora/templates/kafka-kraft.yaml`: set `unclean.leader.election.enable: false`, added `requiredDuringSchedulingIgnoredDuringExecution` vs `preferredDuringSchedulingIgnoredDuringExecution` pod anti-affinity on `KafkaNodePool`, added `zenvora.componentLabels` to `KafkaNodePool.spec.template.pod.metadata.labels` so `zenvora.pdb` selects broker pods, rendered PDB via `include "zenvora.pdb"` (`minAvailable: 2` when `replicas >= 3`, else `1`), and looped over `splitList "," .Values.kafka.topics` to emit Strimzi `KafkaTopic` CRs.

2. **Task 2: Add opt-in CloudNativePG `Cluster` template and document `dsn` Secret contract (`HA-04`, `[HUMAN REVIEW]`)**
   - Added `postgres.ha.mode` (`"standalone"` default in `values.yaml`, `"cnpg"` in `values-ha.yaml`), `instances: 3`, `migratorSecretName`, `appRoleSecretName`, and `backup.{enabled,destinationPath,endpointURL,s3CredentialsSecretName}`.
   - Gated `deploy/helm/zenvora/templates/postgres.yaml` on `eq ((.Values.postgres.ha).mode | default "standalone") "standalone"`.
   - Created `deploy/helm/zenvora/templates/postgres-cnpg.yaml` gated on `eq ((.Values.postgres.ha).mode | default "standalone") "cnpg"` with:
     - `[HUMAN REVIEW]` header documenting dual-role RLS (`zenvora_migrator` vs `zenvora_app` `LOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE` matching `storage/cmd/migrate/main.go:455`) and the existing `zenvora.postgresSecretName` (`key: dsn` targeting `<fullname>-postgres-rw` + `ZENVORA_PG_MIGRATE_DSN`) contract.
     - No `zenvora.postgresHost` helper added.
     - Native CNPG `enablePDB: true` (no duplicate hand-rolled `PodDisruptionBudget`).
     - `bootstrap.initdb` (`owner: zenvora_migrator`), `managed.roles` (`zenvora_app`), and optional `backup.barmanObjectStore` with `s3Credentials` (`accessKeyId`, `secretAccessKey`).

3. **Task 3: Add opt-in PDB and `topologySpreadConstraints` to Valkey and standalone Postgres**
   - Added `pdb` (`enabled: false`, `minAvailable: 1`) and `topologySpreadConstraints` (`enabled: false`, `maxSkew: 1`, `topologyKey: "kubernetes.io/hostname"`, `whenUnsatisfiable: "ScheduleAnyway"`) to both `postgres` and `valkey` in `values.yaml`; enabled `pdb` in `values-ha.yaml`.
   - Wired `include "zenvora.topologySpread"` and `include "zenvora.pdb"` in both `deploy/helm/zenvora/templates/postgres.yaml` and `deploy/helm/zenvora/templates/valkey.yaml`.

## Verification

- `python3` `yaml.safe_load` validation on `values.yaml`, `values-ha.yaml`, and `values-lite.yaml`: **PASSED** (verified 5 Kafka topics including `zenvora.flows.v1`, HA overlay flags, and `values-lite.yaml` disables Kafka).
- `helm lint` / `helm template`: **SKIPPED** (`helm not found` in local environment — must be verified in CI).
- Git commits: **not run** per orchestrator instruction.

## Security / Human Review Gate

- `deploy/helm/zenvora/templates/postgres-cnpg.yaml` carries a `[HUMAN REVIEW]` header and remains **deferred to human/real-server validation** per `AGENTS.md` (dual-role RLS, `zenvora.postgresSecretName` DSN contract, and `kubernetes.io/basic-auth` / S3 credential Secret wiring).

## Self-Check: PASSED

- All 6 owned files updated/created (`kafka-kraft.yaml`, `postgres.yaml`, `postgres-cnpg.yaml`, `valkey.yaml`, `values.yaml`, `values-ha.yaml`).
- `values.yaml`, `values-ha.yaml`, `values-lite.yaml` parse cleanly with `python3` `yaml.safe_load`.
- No `git commit` or `git push` executed.

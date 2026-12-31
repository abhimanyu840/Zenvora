---
phase: "19b"
slug: "ha-dr-matrix-promql"
status: draft
nyquist_compliant: false
wave_0_complete: false
created: "2026-12-31"
updated: "2026-12-31"
---

# Phase 19b — Validation Strategy

> Per-phase validation contract for feedback sampling during execution.

---

## Test Infrastructure

| Property | Value |
|----------|-------|
| **Framework** | `go test` (`storage/`), `pytest` (`api/.venv/bin/python`), `helm lint` / `helm template` (CI `helm-and-airgap`), `bash -n` |
| **Quick run command** | `cd storage && go test -v ./clickhouse/... ./cmd/migrate/...` |
| **PromQL conformance** | `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_promql_conformance.py -q` |
| **Helm & script checks** | `bash -n scripts/chaos-drill.sh scripts/dr-backup-restore-drill.sh scripts/upgrade-drill.sh scripts/verify-promql-compliance.sh` |

---

## Sampling Rate

- **After every task:** Run the task's package-scoped `go test`, `pytest`, `bash -n`, or `helm` check.
- **After every plan wave:** Verify all affected tests and doc cross-links pass.
- **Before `/gsd-verify-work`:** All offline/CI automated checks green; `HA-10` tracked as `PENDING_CI_RUN`; live multi-node cluster drills listed in `docs/validation/real-server-validation-register.md` as `DEFERRED_TO_REAL_SERVER_VALIDATION`.

---

## Per-Task Verification Map

| Task ID | Plan | Wave | Requirement | Secure Behavior / Check | Test Type | Automated Command | File Exists | Status |
|---|---|---|---|---|---|---|---|---|
| 19b-01-01 | 01 | 1 | HA-02 | `clickhouse.ha.enabled: false` default; 3-node Keeper StatefulSet/PDB (`zenvora.pdb`) reuses `clickhouse-server` image with `server_id` derivation & `9181` probes | helm lint | `if command -v helm >/dev/null; then helm lint deploy/helm/zenvora -f deploy/helm/zenvora/values-ha.yaml; else echo "SKIP: helm not installed"; fi` | ❌ W0 `values-ha.yaml`, `clickhouse-keeper.yaml` | ⬜ pending |
| 19b-01-02 | 01 | 1 | HA-02 | `clickhouse.yaml` HA headless Service, `ha.xml` (`from_env="POD_NAME"`), `internal_replication`, anti-affinity, PDB, `preStop` | helm template | `if command -v helm >/dev/null; then helm template zenvora deploy/helm/zenvora -f deploy/helm/zenvora/values-ha.yaml >/dev/null; else echo "SKIP: helm not installed"; fi` | ✅ extend `clickhouse.yaml` | ⬜ pending |
| 19b-01-03 | 01 | 1 | HA-02 | `[HUMAN REVIEW]` Opt-in `--ch-replicated` rewriter scoped to `00001..00004`, emits `ON CLUSTER` on tables & MVs, fails closed on unknown engines | unit | `cd storage && go test -v ./clickhouse/... ./cmd/migrate/...` | ❌ W0 `replicated.go`, `replicated_test.go` | ⬜ pending |
| 19b-03-01 | 03 | 1 | PLAT-11 | Prometheus-aligned compliance categories (reusing `test_promql.py` fakes) + negative `tenant_id`/ReDoS/`400 bad_data` tests | unit | `PYTHONPATH=.:api api/.venv/bin/python -m pytest api/tests/test_promql_conformance.py -q` | ❌ W0 `test_promql_conformance.py` | ⬜ pending |
| 19b-03-02 | 03 | 1 | PLAT-11 | Offline/live differential compliance runner, `scripts/promql-live-queries.json`, CI step label | syntax / unit | `bash -n scripts/verify-promql-compliance.sh && python3 -m json.tool scripts/promql-live-queries.json >/dev/null` | ❌ W0 `verify-promql-compliance.sh`, `promql-live-queries.json` | ⬜ pending |
| 19b-03-03 | 03 | 1 | PLAT-11 | Expanded `docs/promql-support.md` with Supported/Partial/Unsupported & `Semantic Deltas` (`rate()`, `nan`/`inf`, `compile_query()`) | doc check | `grep -q "Semantic Deltas" docs/promql-support.md && grep -q "verify-promql-compliance.sh" docs/promql-support.md && grep -q "counter-reset" docs/promql-support.md` | ✅ extend `docs/promql-support.md` | ⬜ pending |
| 19b-02-01 | 02 | 2 | HA-03 | Dynamic `KafkaTopic` CRs from `.Values.kafka.topics`, `unclean.leader.election.enable: false`, strict anti-affinity, and `zenvora.pdb` | helm template | `if command -v helm >/dev/null; then test "$(helm template zenvora deploy/helm/zenvora -f deploy/helm/zenvora/values-ha.yaml \| grep -c 'kind: KafkaTopic')" -ge 5; else echo "SKIP: helm not installed"; fi` | ✅ extend `kafka-kraft.yaml` | ⬜ pending |
| 19b-02-02 | 02 | 2 | HA-04 | `[HUMAN REVIEW]` CNPG 3-instance `Cluster` gated on `postgres.ha.mode=cnpg`, `enablePDB: true`, dual-role RLS config, `<fullname>-postgres-rw` `dsn` Secret contract | helm template | `if command -v helm >/dev/null; then test "$(helm template zenvora deploy/helm/zenvora -f deploy/helm/zenvora/values-ha.yaml \| grep -c 'postgresql.cnpg.io/v1')" -ge 1; else echo "SKIP: helm not installed"; fi` | ❌ W0 `postgres-cnpg.yaml` | ⬜ pending |
| 19b-02-03 | 02 | 2 | HA-04 | Opt-in `zenvora.pdb` & `zenvora.topologySpread` on `valkey.yaml` and standalone `postgres.yaml` | helm lint | `if command -v helm >/dev/null; then helm lint deploy/helm/zenvora && helm lint deploy/helm/zenvora -f deploy/helm/zenvora/values-lite.yaml; else echo "SKIP: helm not installed"; fi` | ✅ extend `valkey.yaml`, `postgres.yaml` | ⬜ pending |
| 19b-04-01 | 04 | 3 | HA-05 | `api.yaml` Valkey env vars + `/readyz` (`200` degraded on Valkey down), `RollingUpdate`/PDB/HPA/spread on `api`/`ui`/`storage-writer`, `collectors` `replicas: 1` | static / helm | `grep -q "path: /readyz" deploy/helm/zenvora/templates/api.yaml && grep -q "ZENVORA_VALKEY_HOST" deploy/helm/zenvora/templates/api.yaml && test "$(grep -rn 'zenvora.pdb' deploy/helm/zenvora/templates/ \| wc -l)" -ge 4` | ✅ extend `api/app/main.py` & stateless templates | ⬜ pending |
| 19b-04-02 | 04 | 3 | HA-06, HA-07, HA-08 | Drill scripts support `--mode dry-run \| k8s \| compose`, concrete flags, `BACKUP DATABASE`, `--max-5xx` default `0`, and `DRY_RUN` labels | syntax / dry-run | `bash -n scripts/chaos-drill.sh scripts/dr-backup-restore-drill.sh scripts/upgrade-drill.sh && bash scripts/chaos-drill.sh --mode dry-run && bash scripts/dr-backup-restore-drill.sh --mode dry-run && bash scripts/upgrade-drill.sh --mode dry-run` | ❌ W0 3 drill scripts | ⬜ pending |
| 19b-04-03 | 04 | 3 | HA-05..08 | Runbook updated with `Local/CI Automated` vs `Real Cluster Required` evidence boundaries | doc check | `grep -q "chaos-drill.sh" docs/deployment/ha-and-airgap-validation.md && grep -q "dr-backup-restore-drill.sh" docs/deployment/ha-and-airgap-validation.md && grep -q "upgrade-drill.sh" docs/deployment/ha-and-airgap-validation.md` | ✅ extend `ha-and-airgap-validation.md` | ⬜ pending |
| 19b-05-01 | 05 | 4 | HA-10 | Parameterized 3-entry `storage-integration` matrix (`pg19`/`pg18`/`pg17` + CH `26.8`/`25.8`/`24.8` pinned tags) & HA Helm CI check | yaml parse | `(python3 -c "import yaml; yaml.safe_load(open('.github/workflows/ci.yml'))" \|\| api/.venv/bin/python -c "import yaml; yaml.safe_load(open('.github/workflows/ci.yml'))") && grep -q "fail-fast: false" .github/workflows/ci.yml && grep -q "values-ha.yaml" .github/workflows/ci.yml` | ✅ extend `ci.yml` | ⬜ pending |
| 19b-05-02 | 05 | 4 | HA-10 | `docs/deployment/db-version-matrix.md` matches CI matrix tags and states coverage limits | doc check | `grep -q "pg17" docs/deployment/db-version-matrix.md && grep -q "24.8" docs/deployment/db-version-matrix.md && grep -q "PENDING_CI_RUN" docs/deployment/db-version-matrix.md` | ❌ W0 `db-version-matrix.md` | ⬜ pending |
| 19b-05-03 | 05 | 4 | HA-02..08, HA-10 | `real-server-validation-register.md` tracks `11a` (CNPG + `--ch-replicated` `[HUMAN REVIEW]`) and `11b` (live HA drills) | doc check | `grep -q "11a" docs/validation/real-server-validation-register.md && grep -q "11b" docs/validation/real-server-validation-register.md` | ✅ extend register | ⬜ pending |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

---

## Deferred / Pending External Verifications

| Behavior | Requirement | Status | Command to Execute |
|---|---|---|---|
| N-1 / N-2 Postgres & ClickHouse matrix execution | HA-10 | `PENDING_CI_RUN` | Push branch / open PR to trigger `.github/workflows/ci.yml` `storage-integration` matrix |
| 3-node ClickHouse Keeper quorum & replicated inserts | HA-02 | `DEFERRED_TO_REAL_SERVER_VALIDATION` | `helm upgrade --install zenvora deploy/helm/zenvora -f deploy/helm/zenvora/values-ha.yaml` |
| 3-broker Kafka KRaft failover & `KafkaTopic` sync | HA-03 | `DEFERRED_TO_REAL_SERVER_VALIDATION` | `bash scripts/chaos-drill.sh --mode k8s` |
| CNPG 3-instance failover & `[HUMAN REVIEW]` role/secret audit | HA-04 | `DEFERRED_TO_REAL_SERVER_VALIDATION` | `bash scripts/chaos-drill.sh --mode k8s` |
| Rolling upgrades, chaos, DR RTO/RPO, N→N+1 upgrade | HA-05..08 | `DEFERRED_TO_REAL_SERVER_VALIDATION` | `bash scripts/dr-backup-restore-drill.sh --mode k8s` & `bash scripts/upgrade-drill.sh --mode k8s` |
| Live Prometheus vs Zenvora differential check | PLAT-11 | `DEFERRED_TO_REAL_SERVER_VALIDATION` | `bash scripts/verify-promql-compliance.sh --mode live --zenvora-url <url> --prom-url <url> --zenvora-token <tok>` |

---

## Validation Sign-Off

- [ ] All tasks have `<automated>` verification commands (no masking `|| echo` on installed tools)
- [ ] All 9 requirement IDs (`HA-02..08`, `HA-10`, `PLAT-11`) mapped
- [ ] All live-cluster verifications labeled `DEFERRED_TO_REAL_SERVER_VALIDATION` and `HA-10` labeled `PENDING_CI_RUN`
- [ ] `nyquist_compliant: true` set after execution completes

**Approval:** pending

# Database Version Compatibility Matrix (N / N-1 / N-2)

**Requirement:** `HA-10`  
**CI Workflow:** [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) (`storage-integration` 3-entry `strategy.matrix`, `fail-fast: false`)  
**Upgrade & Rollback Guide:** [`docs/implementation/phase-49/upgrade-and-rollback-guide.md`](../implementation/phase-49/upgrade-and-rollback-guide.md)  
**CI Verification Status:** `PENDING_CI_RUN` *(matrix added on disk; not yet executed in GitHub Actions)*

---

## 1. Supported Paired Matrix

Each row matches an entry in `.github/workflows/ci.yml` under `jobs.storage-integration.strategy.matrix.include`:

| Tier | PostgreSQL + `pgvector` Image | PG Digest (OCI Index) | ClickHouse Image | CH Digest (OCI Index) | Migration Scope | CI Status |
|---|---|---|---|---|---|---|
| **N** | `pgvector/pgvector:0.8.7-pg19-trixie` | *(tag-pinned in CI; matches `deploy/airgap/manifest.yaml`)* | `clickhouse/clickhouse-server:26.8.55-alpine` | *(tag-pinned in CI; matches `deploy/airgap/manifest.yaml`)* | PG `00001..00029`, CH `00001..00004` | `PENDING_CI_RUN` |
| **N-1** | `pgvector/pgvector:0.8.7-pg18-trixie` | `sha256:ab49524d18df7200b74ac9a475e1db6297fc1eb57da4c214c63d10ecc4b754fa` | `clickhouse/clickhouse-server:25.8.33-alpine` | `sha256:87e0a5b72f5465b18eacca7c76850e7ff551c9795c50e451f5646299e5e24146` | PG `00001..00029`, CH `00001..00004` | `PENDING_CI_RUN` |
| **N-2** | `pgvector/pgvector:0.8.7-pg17-trixie` | `sha256:89947206f52eac3a9df9b663df7e76987cbdc623be6576b3a524953d568700d7` | `clickhouse/clickhouse-server:24.8.14-alpine` | `sha256:b002e56ed5c16e224c312527f6fcba7e77216fec5d7a88a7828f59efc614feb5` | PG `00001..00029`, CH `00001..00004` | `PENDING_CI_RUN` |

N-1 and N-2 patch tags and OCI index digests were resolved from Docker Hub API on `2026-12-31`. The N tier remains pinned to the exact tags already referenced in `ci.yml` and `deploy/airgap/manifest.yaml` without duplicating the N leg in a sibling job.

### Checks Executed per Matrix Leg

For each pair (`N`, `N-1`, `N-2`), `storage-integration` executes inside `storage/`:
1. `go run ./cmd/migrate up`
2. `ZENVORA_ENV=dev go run ./cmd/migrate seed` (twice, verifying idempotency)
3. `go test -race -v ./...` (RLS, schema, and rollup integration tests)

---

## 2. Compatibility Notes

### 2.1 ClickHouse Codecs (`Gorilla` / `Delta` / `ZSTD`)
- Telemetry tables in `storage/clickhouse/migrations/00001_init_telemetry.sql` through `00004_otel_traces.sql` use `CODEC(Gorilla, ZSTD)` for floating-point gauges and `CODEC(Delta, ZSTD)` for monotonic counters and timestamps.
- `Gorilla`, `Delta`, and `ZSTD` are supported across ClickHouse `24.8` LTS, `25.8`, and `26.8` LTS.
- 1m / 5m / 1h rollup materialized views and `tenant_id UUID`-leading `ORDER BY` sorting keys apply uniformly across all three matrix versions.

### 2.2 PostgreSQL RLS, `pgvector`, and `goose_db_version`
- All three matrix tiers run `pgvector` `0.8.7` (`trixie` base) across PostgreSQL `19` (`pg19`), `18` (`pg18`), and `17` (`pg17`).
- Tenant isolation relies on `FORCE ROW LEVEL SECURITY` scoped to `app.tenant_id` (`zenvora_app` non-superuser role) across PostgreSQL migrations `00001..00029` (including `00028_grant_goose_db_version_select.sql` and `00029_dashboards_v2_schema.sql`).
- `api/app/schema_compat.py` and `gateway/cmd/gateway/main.go` enforce fail-closed startup checks against `goose_db_version` (`ZENVORA_SKIP_SCHEMA_CHECK=true` break-glass override only).

---

## 3. CI Coverage Limits

The paired standalone matrix in `.github/workflows/ci.yml` explicitly **does not** cover:
1. **Skewed-version pairs** (for example, PostgreSQL `19` paired with ClickHouse `24.8`, or PostgreSQL `17` paired with ClickHouse `26.8`). Only matched tiers (`N+N`, `N-1+N-1`, `N-2+N-2`) are tested in CI.
2. **Replicated ClickHouse + ClickHouse Keeper** (`ReplicatedMergeTree`, `--ch-replicated` migration wiring, shard/replica failover). The CI matrix runs single-node standalone ClickHouse containers; replicated topology and multi-node HA drills (`HA-02..08`) are tracked as `DEFERRED_TO_REAL_SERVER_VALIDATION` in [`docs/validation/real-server-validation-register.md`](../validation/real-server-validation-register.md) (rows `11a` and `11b`).
3. **CloudNativePG (CNPG) operator failover and role/secret bootstrap** (`deploy/helm/zenvora/templates/postgres-cnpg.yaml`).

---

## 4. Upgrade Paths

Follow the expand-and-contract rules, backup prerequisites, and staged rollout order in [`docs/implementation/phase-49/upgrade-and-rollback-guide.md`](../implementation/phase-49/upgrade-and-rollback-guide.md):

1. Capture verified pre-upgrade backups (`pg_dump`, ClickHouse `FREEZE`, and SeaweedFS bucket sync when enabled).
2. Upgrade databases sequentially (**never** skip major versions without verifying upstream major-upgrade prerequisites):
   - **PostgreSQL:** `17` → `18` → `19` (verify `pgvector` extension version and re-check `goose_db_version` and RLS policies after each hop).
   - **ClickHouse:** `24.8` LTS → `25.8` → `26.8` LTS (verify `system.parts`, codecs, and materialized views after each hop).
3. Apply forward migrations (`migrate up --target clickhouse`, then `migrate up --target postgres`).
4. Roll out `storage/cmd/writer`, `gateway/`, `collectors/`, `api/`, and finally `ui/`, verifying `/readyz` returns HTTP `200` at each stage.
5. Re-run `scripts/upgrade-drill.sh` in a staging cluster prior to production cutover.

# ADR-005: Target Local-First, TCO-Driven Architecture & `lite` Parity (`48-06`)

- **Status:** Accepted (architecture contract locked; runtime rollout queued in Phases 49–53)
- **Date:** 2026-12-16
- **Requirements:** `48-06`, `D-05`
- **Baseline:** `ad2a0f7` + Wave 1 audit (`docs/architecture/phase-48/current-architecture.md`, `gap-matrix.md`)

## Context

Enterprise observability platforms commonly fail on-prem/air-gapped deployments in two ways:
1. **Heavyweight mandatory dependencies:** Requiring Kafka KRaft clusters even for small/branch/pilot deployments inflates hardware TCO and operational complexity.
2. **Vendor read-path coupling:** Querying incumbent vendor APIs synchronously on dashboard loads introduces latency, rate-limit failures, and data loss on license retirement.

Zenvora already ships:
- Split gateway listener profiles (`gateway/cmd/gateway/listeners.go:19-47`: `all`, `agent`, `ingest`, `live`) and LRU per-tenant rate/concurrency budgets (`gateway/internal/budget/limiter.go:14-31`: `200` RPS, burst `400`, `MaxInFlight = 32`, `MaxTenants = 10_000`).
- Direct ClickHouse writer (`storage/writer/writer.go:1-45`) and Kafka sink (`gateway/internal/sink/sink.go`).
- ClickHouse compressed hot storage + rollups (`storage/clickhouse/migrations/00001_init_telemetry.sql:17-112`: `Delta(8)+ZSTD(1)`, `Gorilla+ZSTD(1)`, `metrics_1m` 90d, `metrics_5m` 180d, `metrics_1h` 365d).
- Single Helm v2 chart (`deploy/helm/zenvora/`) with `values.yaml`, `values-lite.yaml`, and `values-openshift.yaml`.

## Decision

1. **Mandate 100% contract parity between `standard` and `lite` deployment profiles (`D-05`):**
   - **`standard` mode (high-scale / HA):** `gateway/` (`agent`, `ingest`, `live` profiles) publishes to **Kafka KRaft** → `storage/writer/` consumes and batches into ClickHouse + PostgreSQL.
   - **`lite` mode (single-node / no Kafka):** `gateway/` writes directly through the **same** canonical `Envelope` validation, tenant budget limiter, and durable batching writer (`storage/writer/`) into ClickHouse + PostgreSQL (with bounded local disk spooling on backpressure).
   - No Phase 48–53 data contract (`contracts/v1/`, `proto/zenvora/ingest/v1/`) may assume Kafka-only headers, partition keys, or topic semantics for correctness.
2. **Enforce TCO-first tiered storage:**
   - **Edge:** Optional 1-minute pre-aggregation at the Site Collector for flows and repetitive traps (`ADR-004`).
   - **Hot / Warm (ClickHouse):** `Gorilla`/`Delta` + `ZSTD(1)` raw tables (30d TTL) + `AggregatingMergeTree` rollups (`1m` 90d, `5m` 180d, `1h` 365d) per `storage/clickhouse/migrations/00001_init_telemetry.sql:17-112`.
   - **Cold (SeaweedFS S3):** Parquet + ZSTD archival tiering for expired partitions / compliance retention (schema/contract locked in Phase 48; runtime tiering queued for Phase 51).
3. **Enforce authenticated tenant derivation at every trust boundary:**
   - `tenant_id` MUST be derived from verified mTLS SPIFFE SAN (`:9443`), OIDC/JWT claim, or tenant-scoped API token — **never** trusted solely from unauthenticated request body fields.
   - PostgreSQL queries execute as `zenvora_app` (`NOBYPASSRLS`, `00001_init_core.sql:9`) under `FORCE ROW LEVEL SECURITY`; migrations run exclusively under `zenvora_migrator` (`BYPASSRLS`, `00001_init_core.sql:6`).
4. **Enforce zero synchronous vendor API calls on normal UI reads:**
   - Every dashboard, host, topology, alert, storage, and incident read in `api/app/routers/` queries strictly local PostgreSQL, ClickHouse, and Valkey. External vendor APIs are touched only by asynchronous background connectors (`connectors/`) or explicit operator-triggered actions (e.g., manual connection test via Site Collector).

## Rejected Alternatives

| Alternative | Why Rejected |
|---|---|
| **Kafka-mandatory architecture (drop `lite` mode)** | Kills single-node pilot/branch TCO story and violates `D-05` (`48-CONTEXT.md:29`). |
| **Separate API/schema contracts for `lite` vs. `standard`** | Doubles test matrix, breaks seamless upgrade from `lite` to `standard`, and risks tenant/dedup regressions. |
| **Keep raw un-tiered telemetry in ClickHouse NVMe forever** | Violates the 5×–10× TCO wedge; cold SeaweedFS Parquet/ZSTD tiering handles long-term retention cheaply. |
| **Trust `tenant_id` from incoming JSON/Protobuf payload without auth binding** | Critical multi-tenant spoofing vulnerability; violates `AGENTS.md` multi-tenancy hard rule. |
| **Synchronous fan-out to ServiceNow/Dynatrace/SL1 on UI page load** | Breaks availability, leaks latency, fails when vendor rate-limits, and blocks Day 2 vendor decommissioning (`ADR-003`). |

## Consequences

- **Positive:** Teams can pilot and ship Zenvora on a single `lite` node (`deploy/helm/zenvora/values-lite.yaml`) and scale out to `standard` Kafka KRaft (`values.yaml`) with zero contract, UI, or migration divergence.
- **Positive:** Combining edge 1m pre-aggregation, ClickHouse `Gorilla`/`Delta`+`ZSTD` rollups, and SeaweedFS cold tiering establishes the structural TCO advantage over SL1, LogicMonitor, SevOne, BigPanda, and Moogsoft.
- **Trade-off:** `lite` mode's direct writer must provide bounded retry/spooling parity when ClickHouse restarts briefly (without Kafka's multi-day replay buffer).
- **Trade-off:** Cold SeaweedFS parquet export/rehydration requires lifecycle tooling in Phase 51 and is not yet implemented on disk.

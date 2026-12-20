# Target End-to-End Local-First Architecture & `lite` Parity (`48-06`)

**Date:** 2026-12-16  
**ADR Reference:** [ADR-005](../../adr/ADR-005-target-local-first-tco-architecture.md)  
**Requirements:** `48-06`, `D-05`  
**Helm Chart:** `deploy/helm/zenvora/` (`values.yaml`, `values-lite.yaml`, `values-openshift.yaml`)

---

## 1. Deployment Modes: `standard` (Kafka KRaft) vs. `lite` (No Kafka)

Both modes share **100% identical** wire contracts (`proto/zenvora/ingest/v1/`), JSON Schemas (`contracts/v1/`), PostgreSQL RLS schema, ClickHouse DDL, FastAPI routes, and React 19 UI.

```mermaid
flowchart LR
    subgraph Edge["Edge / Collection Plane"]
        Agent["Rust Host Agent<br/>agent/crates/ (mTLS :9443)"]
        Site["Go Site Collector<br/>collectors/internal/<br/>sitebuf 64 MiB + edge 1m pre-agg"]
        Ext["External Sources<br/>OTLP :4317/:4318 / Prom RW / JSON"]
    end

    subgraph GW["Gateway (gateway/)"]
        L["Listener Profiles<br/>all | agent | ingest | live<br/>listeners.go:19-47"]
        Auth["Auth & Tenant Derivation<br/>SPIFFE SAN / OIDC / Token"]
        Bud["Per-Tenant Budget Limiter<br/>budget/limiter.go:14-31"]
    end

    subgraph Standard["standard profile (values.yaml)"]
        Kafka["Kafka KRaft<br/>(kafka-kraft.yaml)"]
        WriterS["storage/writer/ Consumer<br/>(storage-writer.yaml)"]
    end

    subgraph Lite["lite profile (values-lite.yaml)"]
        WriterL["Direct Durable Writer<br/>storage/writer/ (No Kafka)<br/>bounded local spool"]
    end

    subgraph Data["Tiered Local-First Store"]
        CH[("ClickHouse (Hot/Warm)<br/>Gorilla/Delta + ZSTD(1)<br/>raw 30d / 1m 90d / 5m 180d / 1h 365d")]
        S3[("SeaweedFS S3 (Cold)<br/>Parquet + ZSTD (planned Phase 51)")]
        PG[("PostgreSQL + pgvector<br/>zenvora_app (NOBYPASSRLS)<br/>FORCE ROW LEVEL SECURITY")]
        VK[("Valkey<br/>cache / ephemeral state")]
    end

    Agent --> L
    Site --> L
    Ext --> L
    L --> Auth --> Bud
    Bud -->|"standard"| Kafka --> WriterS --> CH
    Bud -->|"lite (same contract)"| WriterL --> CH
    WriterS --> PG
    WriterL --> PG
    CH -.->|"lifecycle archive (Phase 51)"| S3
```

---

## 2. End-to-End Data Flow & Zero-Vendor-Read UI Path

```mermaid
flowchart TB
    subgraph Ingest["1. Ingest & Normalize"]
        I1["gateway/ (mTLS, OTLP, Prom RW, JSON)"]
        I2["mapper/ (GJSON + cel-go cost <= 10,000)"]
        I3["connectors/ (async ServiceNow / DT / ME / SL1 / LM / SevOne)"]
    end

    subgraph Persist["2. Persist (Local-First)"]
        P1["PostgreSQL: entities, relationships,<br/>entity_source_records, alert_rules, incidents"]
        P2["ClickHouse: metrics_samples, 1m/5m/1h,<br/>logs, events, flows (planned Phase 51)"]
    end

    subgraph Correlate["3. Deterministic Intelligence"]
        C1["connectors/resolution/precedence.py<br/>Attribute authority + freshness decay (Phase 53)"]
        C2["ai/correlation/engine.py<br/>Open-box tag + K-hop + W-min + storm suppression (Phase 52)"]
    end

    subgraph Serve["4. Serve (Zero Sync Vendor Calls)"]
        S1["FastAPI Control Plane<br/>api/app/routers/ (19 routers)"]
        S2["Live SSE Hub<br/>gateway/cmd/gateway/listeners.go:29"]
        S3["React 19 MFEs<br/>ui/packages/ (14 pkgs)"]
    end

    I1 --> I2 --> P2
    I2 --> P1
    I3 --> C1 --> P1
    P1 --> C2 --> P1
    P1 --> S1
    P2 --> S1
    I1 --> S2
    S1 --> S3
    S2 --> S3
```

---

## 3. Trust & Failure Boundaries

```mermaid
flowchart LR
    subgraph Zone0["Zone 0: Untrusted / Managed Hosts"]
        H["Host Agent (SEC-11)<br/>No DB creds, signed checks (SEC-15)"]
    end

    subgraph Zone1["Zone 1: Private / Air-Gap Site"]
        SC["Site Collector<br/>SSRF DNS-pinning<br/>Vault secret_ref only<br/>sitebuf 64 MiB FIFO"]
    end

    subgraph Zone2["Zone 2: DMZ / Gateway Edge"]
        GW["Gateway<br/>mTLS SPIFFE SAN :9443<br/>Per-tenant 429 budget<br/>Profile-isolated listeners"]
    end

    subgraph Zone3["Zone 3: Internal Data Plane"]
        BUS["Kafka KRaft (standard) /<br/>Direct Writer (lite)"]
        DB["PostgreSQL (zenvora_app NOBYPASSRLS)<br/>ClickHouse (tenant_id partition/order)<br/>SeaweedFS (tenant prefix)"]
    end

    subgraph Zone4["Zone 4: Control Plane & UI"]
        API["FastAPI (OIDC / API token)<br/>No direct vendor read calls<br/>SAML 503 gate (ADR-001)"]
        UI["Browser MFEs"]
    end

    H -->|"mTLS only"| GW
    SC -->|"mTLS + signed packs"| GW
    GW -->|"authenticated tenant_id"| BUS --> DB
    UI -->|"HTTPS + OIDC/JWT"| API -->|"zenvora_app RLS"| DB
```

### Failure Isolation Guarantees
- **WAN outage between Site & Gateway:** `sitebuf` buffers up to `64 MiB` (`4 MiB`/item) locally as atomic `.rec` files (`collectors/internal/sitebuf/buffer.go:15-23`), then replays with `idempotency_key` upon reconnect.
- **Noisy-neighbor tenant flood:** `gateway/internal/budget/limiter.go:14-31` caps each tenant at `200` RPS (burst `400`, `32` in-flight, `10,000` LRU tenant cap) and returns HTTP `429` (`rate_limit_exceeded`).
- **Gateway surface blast-radius containment:** `ZENVORA_GATEWAY_PROFILE` (`gateway/cmd/gateway/listeners.go:19-47`) isolates `agent`, `ingest`, and `live` listeners into independent deployments.
- **Incumbent vendor outage / rate limit / retirement:** UI reads never call vendor APIs synchronously; connectors degrade independently without interrupting local telemetry or alerting.

---

## 4. Component Ownership Table (Logical Stage → Existing Service)

| Logical Stage | Existing Repo Service / Path | Helm Template (`deploy/helm/zenvora/templates/`) | Key Invariant / Contract |
|---|---|---|---|
| **Host Telemetry** | `agent/crates/` (5 Rust crates) | DaemonSet / host binary | mTLS `:9443` only (`SEC-11`), Ed25519 checks (`SEC-15`), zero `unsafe` |
| **Site & Agentless Collection** | `collectors/internal/` (14 Go pkgs) | `collectors.yaml` | `sitebuf` FIFO, SSRF DNS-pinning, Vault `secret_ref`, consistent-hash HA (Phase 50) |
| **Declarative Mapping** | `mapper/{profile,engine,flatten}.go` | Bundled in `gateway/` & `collectors/` | `16` labels, `128` bytes, `128` rules, `10,000` items, CEL cost `<= 10,000` |
| **Ingestion & Live SSE** | `gateway/` (`cmd/gateway/listeners.go`) | `gateway.yaml` | Profile split (`all`/`agent`/`ingest`/`live`), tenant auth derivation, `429` limiter |
| **Event Streaming (`standard` only)** | Kafka KRaft | `kafka-kraft.yaml` | Optional; disabled in `values-lite.yaml` with 100% contract parity |
| **Batch Persistence** | `storage/writer/writer.go` | `storage-writer.yaml` | Deterministic UUIDv5 `series_id`, idempotent writes (`standard` & `lite`) |
| **Hot/Warm Time-Series** | ClickHouse (`00001_init_telemetry.sql`, `00002_logs_events.sql`) | `clickhouse.yaml` | `Gorilla`/`Delta`+`ZSTD(1)`, 30d raw + `1m`/`5m`/`1h` rollups |
| **Cold Archive** | SeaweedFS S3 | `seaweedfs.yaml` | Parquet + ZSTD cold tiering (planned Phase 51) |
| **Relational / Inventory / RLS** | PostgreSQL + `pgvector` (`00001..00020`) | `postgres.yaml` | `zenvora_migrator` (`BYPASSRLS`) / `zenvora_app` (`NOBYPASSRLS`) + `FORCE RLS` |
| **Cache & Ephemeral State** | Valkey | `valkey.yaml` | Tenant-prefixed keys only |
| **External Connectors & Resolution** | `connectors/{canonical,resolution,servicenow,dynatrace,manageengine}/` | `api.yaml` / worker | Async-only ingestion; no UI read-path vendor calls |
| **Correlation & Control Plane** | `ai/correlation/engine.py`, `api/app/routers/` (19 routers) | `api.yaml` | Deterministic-first correlation; OIDC/JWT auth; SAML gated `503` (`ADR-001`) |
| **Presentation** | `ui/packages/` (14 React 19 + StyleX MFEs) | `ui.yaml` | Local-first API + SSE live stream |

---

## 5. `standard` vs. `lite` Contract Parity Checklist

- **Same Protobuf contract:** `proto/zenvora/ingest/v1/{ingest,metrics,logs,events}.proto` (extended additively in Phase 48–49).
- **Same tenant isolation:** Authenticated `tenant_id` derivation + `zenvora_app` `FORCE ROW LEVEL SECURITY` in both modes.
- **Same storage schema:** Identical PostgreSQL migrations (`00001..00020`) and ClickHouse DDL (`00001..00002`).
- **Same correlation & alerting:** Identical `ai/correlation/engine.py` and open-box rule schema.
- **Only difference:** `standard` decouples `gateway/` → `storage/writer/` through Kafka KRaft (`kafka-kraft.yaml`); `lite` binds `gateway/` directly to the bounded durable `storage/writer/` path (`values-lite.yaml`).

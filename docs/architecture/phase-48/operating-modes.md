# Operating Modes & Coexist-to-Decommission Migration Architecture (`48-04`)

**Date:** 2026-12-16  
**ADR Reference:** [ADR-003](../../adr/ADR-003-operating-modes-and-migration-wedge.md)  
**Target Competitors:** ScienceLogic SL1, LogicMonitor, IBM SevOne, BigPanda, Moogsoft  
**Status:** Design contract locked (runtime rollout in Phases 49–53)

---

## 1. Context & Container Diagrams

### 1.1 Three Modes on One Canonical Platform

```mermaid
flowchart TB
    subgraph Sources["Signal Sources"]
        Native["Native Zenvora Collection<br/>Rust Host Agent (agent/)<br/>Go Site Collectors (collectors/internal/)"]
        Direct["Direct Open Telemetry<br/>OTLP / Prom RW / Universal JSON<br/>gateway/cmd/gateway/listeners.go"]
        Legacy["Incumbent Platforms<br/>SL1 / LogicMonitor / SevOne<br/>BigPanda / Moogsoft / ServiceNow"]
    end

    subgraph GW["Zenvora Ingestion & Connectors"]
        Ingest["Gateway (:9443 / :4317 / :4318)<br/>budget/limiter.go + mapper/"]
        Conn["Connector Runtime<br/>connectors/ + Webhook Ingest"]
    end

    subgraph Store["Local-First Canonical Store"]
        PG[("PostgreSQL + pgvector<br/>entities / provenance / incidents<br/>FORCE RLS (zenvora_app)")]
        CH[("ClickHouse<br/>metrics_samples / 1m / 5m / 1h<br/>logs / events / flows (planned)")]
    end

    subgraph CP["Control Plane & UI (Zero Vendor Read Calls)"]
        Corr["Deterministic Correlation<br/>ai/correlation/engine.py"]
        API["FastAPI Control Plane<br/>api/app/routers/ (19 routers)"]
        UI["React 19 MFEs<br/>ui/packages/ (14 pkgs)"]
    end

    Native -->|"Standalone / Day 2"| Ingest
    Direct -->|"Standalone / Coexist"| Ingest
    Legacy -->|"Aggregation / Day 1"| Conn
    Ingest --> PG
    Ingest --> CH
    Conn --> PG
    Conn --> CH
    PG --> Corr
    CH --> API
    PG --> API
    API --> UI
```

### 1.2 Coexist Day 1 → Decommission Day 2 Cutover Sequence

```mermaid
stateDiagram-v2
    [*] --> Aggregation_Day1: Connect legacy API / webhook
    Aggregation_Day1 --> Coexist_Shadow: Deploy Zenvora Agent & Site Collector<br/>(shadow authority, dedup enabled)
    Coexist_Shadow --> Parity_Gate: Measure entity, metric & alert parity
    Parity_Gate --> Coexist_Shadow: Parity gap found<br/>(tune Universal Profile Pack / rule)
    Parity_Gate --> Authority_Cutover: Parity approved per domain
    Authority_Cutover --> Decommissioned_Day2: Disable legacy poller/webhook<br/>Retain local CH + PG history
    Decommissioned_Day2 --> [*]
```

---

## 2. Mode Capability Comparison Matrix

| Capability | Standalone | Aggregation | Coexist Day 1 → Decommission Day 2 |
|---|---|---|---|
| **Primary Telemetry Source** | Rust Agent (`agent/`), Site Collectors (`collectors/internal/`), OTLP/PromRW/JSON | Incumbent tool APIs & event webhooks | Both simultaneously during soak; native-only after cutover |
| **Incumbent License Required** | No | Yes (until retired) | Day 1: Yes → Day 2: **No** |
| **UI Read Path Dependency** | Local PG + CH only | Local PG + CH only | Local PG + CH only (zero live vendor calls) |
| **Entity Authority Policy** | Native agent/collector authoritative | Incumbent/CMDB authoritative | Per-attribute policy flips incumbent → native per domain |
| **Alert/Event Deduplication** | Fingerprint dedup on native rules | Fingerprint dedup on webhook events | Cross-source dedup merges legacy + native firing alerts |
| **Historical Data After Vendor Exit** | N/A (owned locally) | Lost only if vendor never ingested | **100% preserved** in ClickHouse + PostgreSQL |
| **Deterministic Correlation** | Enabled (`ai/correlation/engine.py`) | Enabled on enriched vendor events | Enabled across dual-fed + native signals without double-counting |
| **Deployment Profile Parity** | `standard` & `lite` identical | `standard` & `lite` identical | `standard` & `lite` identical |

---

## 3. Competitor-Specific Replacement Wedge Matrix

| Incumbent Platform | Day 1 (Coexist / Ingest) | Native Replacement Asset | Day 2 (Decommission) Cutover Gate |
|---|---|---|---|
| **ScienceLogic SL1** | Ingest devices, topology & events via connector/webhook | Universal Rust Agent + Site Collector (`universal-profile-pack.v1`, SNMP `GetBulk`, Traps, Auto-Discovery) | Entity coverage parity, PowerPack → Profile Pack parity, alert parity; disable SL1 poller |
| **LogicMonitor** | Ingest resource inventory, SDTs & alert webhooks | Universal Profile Packs + Site Collector (`sitebuf` 64 MiB FIFO) + consistent-hash HA ring | LogicModule → Profile Pack coverage, maintenance suppression parity; retire LM Collector |
| **IBM SevOne** | Ingest device/interface inventory & threshold alerts | Sub-minute SNMP `GetBulk` (`ifXTable`) + first-class `FlowRecord` (NetFlow/IPFIX/sFlow) + ClickHouse flow rollups | Interface counter-wrap accuracy, top-talker 5m/1h rollup parity; retire SevOne NMS/PAS |
| **BigPanda** | Ingest raw alert/event stream & maintenance feeds | Open-box `AlertEvent` lifecycle, fingerprint dedup, CMDB/topology enrichment, tag + `K`-hop + `W`-min rules | Noise-reduction ratio parity, incident grouping explainability; retire BigPanda webhook routing |
| **Moogsoft** | Ingest normalized alerts & correlation tags | Deterministic storm suppression (flapping, parent-down, maintenance) + `ai/correlation/engine.py` BFS | Incident volume/MTTR parity, operator-editable rule sign-off; disable Moogsoft ingestion |

---

## 4. Dual-Source Deduplication & Provenance Semantics

During **Coexist Day 1**, the same physical host, switch, storage array, or firing condition may arrive from both the legacy vendor and Zenvora native collection.

### 4.1 Entity Reconciliation Rules
- Current gap verified on disk: `storage/postgres/migrations/00005_rca_resolution_enterprise.sql:18-28` keys `entity_source_records` by `UNIQUE (tenant_id, source_system, external_id)` (no `source_instance_id`), and `connectors/resolution/precedence.py:8-13` hardcodes `DEFAULT_SOURCE_PRECEDENCE = ("servicenow", "dynatrace", "manageengine", "agent")`.
- Phase 48 contract lock (implemented in Phases 49 & 53):
  1. Extend provenance identity to `(tenant_id, source_system, source_instance_id, external_id)`.
  2. Match incumbent and native records deterministically using canonical `FQDN`, short hostname, management IP, serial number, or cloud/array UUID (`connectors/canonical/models.py:1-60`).
  3. Apply **attribute-level authority policies** with freshness decay so an active native collector supersedes a stale incumbent field without overwriting CMDB-owned fields (e.g., `owner_team`, `cost_center`, `change_window`).
  4. Never reassign the canonical `entities.id` UUID during cutover — dashboards, alert rules, and historical `rca_results` (`00005_rca_resolution_enterprise.sql:2-13`) stay intact.

### 4.2 Alert & Event Deduplication Rules
- Every alert/event carries a deterministic `fingerprint` (tenant + canonical `entity_id` + normalized condition key).
- When both incumbent and native sensors emit the same condition within the correlation window, Zenvora merges them into **one** active `AlertEvent` / incident timeline while appending both provenance records (`source_system`, `source_instance_id`, `observed_at`, `idempotency_key`).

### 4.3 Local History Preservation After Day 2 Retirement
- ClickHouse tables (`storage/clickhouse/migrations/00001_init_telemetry.sql:17-112`) store metrics keyed by `(tenant_id, series_id, timestamp)` — independent of vendor connector uptime.
- Decommissioning a connector sets its state to `retired` / `disabled`:
  - Polling and webhook acceptance stop cleanly.
  - Existing `entity_source_records` are marked historical/inactive (read-only audit trail).
  - Historical `metrics_samples`, `metrics_1m` (90d), `metrics_5m` (180d), `metrics_1h` (365d), `logs`, and `events` remain fully queryable under their original retention/tiering policy.
  - Zero cascading deletes are permitted on `entities`, `incidents`, `rca_results`, or ClickHouse telemetry tables.

---

## 5. Verification Boundaries (As-Built vs. Planned)

| Aspect | Status on Disk | Reference |
|---|---|---|
| Core `entities`, `entity_relationships`, `FORCE RLS` | `EXISTS_BUT_UNVERIFIED` | `storage/postgres/migrations/00001_init_core.sql:5-93` |
| `entity_source_records` with `source_instance_id` | `MISSING` (Phase 49) | `storage/postgres/migrations/00005_rca_resolution_enterprise.sql:18-28` |
| Attribute-level authority + freshness decay | `EXISTS_BUT_PARTIAL` (Phase 53) | `connectors/resolution/precedence.py:8-29` |
| Deterministic 5m + 2-hop BFS correlation | `EXISTS_BUT_PARTIAL` (Phase 52) | `ai/correlation/engine.py:1-60` |
| Real vendor sandbox validation (SN/DT/ME) | `MISSING` (Phase 18) | `docs/architecture/phase-48/current-architecture.md:127` |

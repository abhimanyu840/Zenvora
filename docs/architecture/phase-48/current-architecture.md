# Phase 48 As-Built Architecture Inventory & Ingestion Matrix (`48-02`)

**Date:** 2026-12-16  
**Plan:** `48-01-PLAN.md` (Wave 1, Requirement `48-02`)  
**Baseline:** `ad2a0f7` + 464 dirty/untracked entries (see [repository-baseline.md](./repository-baseline.md))  
**Status:** Verified against live files on disk (mock-tested vs. real-system-verified clearly separated)

---

## 1. Subsystem Inventory (Measured on Disk)

| Subsystem | Language / Stack | Measured Inventory | Primary Entry Points / Key Paths |
|---|---|---|---|
| **Host Agent** (`agent/crates/`) | Rust (`tokio`, `rusqlite`, `ring`) | **5 crates** | `agent-buffer`, `agent-core`, `agent-logs`, `agent-metrics`, `agent-transport` |
| **Ingestion Gateway** (`gateway/`) | Go (`grpc`, `http`, `franz-go`) | **9 internal pkgs** + 2 `cmd/` binaries | `cmd/gateway/{main.go,listeners.go}`, `cmd/pki/main.go`, `internal/{auth,budget,config,ingest,jsoningest,live,otlp,promwrite,sink}` |
| **Agentless & Site Collectors** (`collectors/internal/`) | Go | **14 internal pkgs** | `cloud`, `k8s`, `ratelimit`, `restapi`, `shard`, `sitebuf`, `snmp`, `ssh`, `storageengine`, `storagepacks`, `storageprofile`, `storagerules`, `vault`, `winrm` |
| **Shared Declarative Mapper** (`mapper/`) | Go (`gjson`, `cel-go`) | **4 `.go` files** | `mapper/{engine.go,engine_test.go,flatten.go,profile.go}` |
| **Protobuf Contracts** (`proto/zenvora/ingest/v1/`) | Proto3 | **4 `.proto` files** | `ingest.proto` (`:10-21`), `metrics.proto` (`:7-25`), `events.proto` (`:7-26`), `logs.proto` (`:7-27`) |
| **PostgreSQL Schema** (`storage/postgres/migrations/`) | PostgreSQL + `pgvector` | **20 SQL migrations** | `00001_init_core.sql` .. `00020_jit_and_team_rbac.sql` (`00019` draft `[HUMAN REVIEW]`) |
| **ClickHouse Schema** (`storage/clickhouse/migrations/`) | ClickHouse (`Gorilla`/`Delta`+`ZSTD`) | **2 SQL migrations** | `00001_init_telemetry.sql` (`:3-112`), `00002_logs_events.sql` (`:3-33`) |
| **Connectors & Resolution** (`connectors/`) | Python + Pydantic v2 | **5 runtime pkgs** + `tests/` | `canonical`, `dynatrace`, `manageengine`, `resolution`, `servicenow` |
| **Correlation, RCA & AI** (`ai/`) | Python | **3 runtime pkgs** + `tests/` | `correlation`, `llm`, `rca` |
| **Control Plane API** (`api/app/routers/`) | Python + FastAPI | **19 router modules** | `admin`, `alerts`, `connections`, `dashboards`, `enterprise`, `hosts`, `incidents`, `logs`, `metrics`, `overview`, `promql`, `rca`, `resolution`, `saas_completeness`, `service_health`, `storage_inventory`, `storage_sources`, `telemetry_profiles`, `topology` |
| **Frontend UI** (`ui/packages/`) | React 19 + TS + Vite 8 + StyleX | **14 workspace pkgs** | `design-system`, `shell`, `mfe-{admin,alerts,connections,dashboards,hosts,incidents,logs,metrics,overview,service-health,storage,topology}` |

---

## 2. As-Built Component & Data-Flow Diagram

```mermaid
flowchart LR
    subgraph Edge["Collection Edge"]
        Agent["Rust Host Agent<br/>agent/crates/ (5 crates)"]
        Collectors["Go Site Collectors<br/>collectors/internal/ (14 pkgs)<br/>sitebuf 64 MiB FIFO"]
        Ext["External Sources<br/>OTLP / Prom RW / JSON Push"]
    end

    subgraph GW["Go Ingestion Gateway (gateway/)"]
        AgentL["Agent mTLS gRPC :9443<br/>ProfileAgent / ProfileAll"]
        IngestL["OTLP gRPC :4317 & HTTP :4318<br/>ProfileIngest / ProfileAll"]
        LiveL["Live SSE Hub<br/>ProfileLive / ProfileAll"]
        Budget["Per-Tenant Budget Limiter<br/>gateway/internal/budget/limiter.go"]
        Mapper["Shared Mapper<br/>mapper/{profile,engine}.go"]
    end

    subgraph Bus["Message Bus & Storage"]
        Kafka["Kafka KRaft / Lite Direct"]
        CH["ClickHouse<br/>metrics_samples / 1m / 5m / 1h<br/>logs / events"]
        PG["PostgreSQL + pgvector<br/>00001..00020 (FORCE RLS)"]
    end

    subgraph CP["Python Control Plane & UI"]
        Conn["connectors/<br/>ServiceNow / Dynatrace / ManageEngine"]
        Corr["ai/correlation/engine.py<br/>5m + 2-hop BFS"]
        API["FastAPI api/app/routers/<br/>19 routers"]
        UI["React 19 MFEs<br/>ui/packages/ (14 pkgs)"]
    end

    Agent -->|"IngestService.IngestBatch<br/>proto/zenvora/ingest/v1/ingest.proto:34"| AgentL
    Collectors -->|"Envelope (Metrics only in restapi)<br/>collectors/internal/restapi/collector.go:177"| AgentL
    Ext -->|"OTLP / Prom RW / JSON"| IngestL
    IngestL --> Mapper
    AgentL --> Budget
    IngestL --> Budget
    Budget --> Kafka
    Kafka --> CH
    AgentL --> LiveL
    Conn -->|"canonical/models.py"| PG
    PG --> Corr
    API --> PG
    API --> CH
    UI --> API
```

---

## 3. Verified Implementation Details by Subsystem

### 3.1 Protobuf Wire Contract (`proto/zenvora/ingest/v1/`)
- `Envelope` (`proto/zenvora/ingest/v1/ingest.proto:10-21`) contains **only**:
  - `tenant_id` (`1`), `host_id` (`2`), `schema_version` (`3`), `sent_at` (`4`)
  - `oneof payload`: `MetricBatch metrics = 10`, `LogBatch logs = 11`, `EventBatch events = 12`, `Heartbeat heartbeat = 13`
- **No** `source_id`, `source_instance_id`, `collection_method`, `observed_at`, `idempotency_key`, `correlation_id`, `FlowBatch`, or `EntityBatch` fields exist in `ingest.proto`.
- `MetricSample` (`proto/zenvora/ingest/v1/metrics.proto:13-21`) supports `METRIC_KIND_GAUGE` and `METRIC_KIND_COUNTER` with `value` (`double`) and `counter_value` (`uint64`).
- `EventRecord` (`proto/zenvora/ingest/v1/events.proto:7-15`) and `LogRecord` (`proto/zenvora/ingest/v1/logs.proto:17-23`) carry `timestamp`, `severity`, `source`, `summary`/`body`, and string `attributes`.

### 3.2 Gateway Listener Profiles & Tenant Budgets (`gateway/`)
- **Listener split (Phase 42, uncommitted):** `gateway/cmd/gateway/listeners.go:19-47` parses `ZENVORA_GATEWAY_PROFILE` into `all`, `agent` (`:9443`), `ingest` (`:4317`/`:4318`), or `live` (SSE).
- **Per-tenant rate/concurrency limiter (Phase 42, uncommitted):** `gateway/internal/budget/limiter.go:14-31` enforces default `200` RPS, burst `400`, `MaxInFlight = 32`, `MaxTenants = 10_000` LRU cap, returning HTTP `429` with `Retry-After: 1` (`rate_limit_exceeded`).

### 3.3 Shared Mapper & Collectors (`mapper/`, `collectors/internal/`)
- **Bounded mapping:** `mapper/profile.go:9-15` enforces `DefaultMaxLabels = 16`, `DefaultMaxValueBytes = 128`, `MinValueBytes = 16`, `MaxRulesPerProfile = 128`, `MaxItemsPerPayload = 10_000`.
- **Site-collector disk buffer (Phase 44, uncommitted):** `collectors/internal/sitebuf/buffer.go:15-23` implements a zero-dependency mutex-protected FIFO disk buffer (`DefaultMaxBytes = 64 MiB`, `DefaultMaxItemBytes = 4 MiB`, atomic `.tmp-` → `.rec` segments).
- **Sharding gap (verified):** `collectors/internal/shard/ring.go:7-18` uses modulo FNV-1a (`h.Sum64() % uint64(shardCount)` at line `17`), **not** consistent hashing with virtual nodes. Any collector count change reshuffles most target assignments.
- **Storage profile schema (Phase 43, uncommitted):** `storage/profiles/schema/storage-profile.v1.schema.json:22` defines `apiVersion: "zenvora/storage-profile/v1"` (`additionalProperties: false`, Draft 2020-12). Sample packs exist for `hitachi-configuration-manager.yaml` (plus `.json` pack) and `dell-powerstore.yaml` under `storage/profiles/`.
- **Storage engine/rules/packs (Phases 44–45, uncommitted):** `collectors/internal/storageengine/{async_job,engine}.go`, `collectors/internal/storagerules/evaluator.go`, `collectors/internal/storageprofile/{loader,spec}.go`, and `collectors/internal/storagepacks/hitachicm/{simulator.go,pack_test.go,parity_test.go}`.

### 3.4 Storage Layer (`storage/`)
- **ClickHouse (`00001_init_telemetry.sql`):**
  - `metrics_series` (`ReplacingMergeTree(updated_at)`, lines `3-15`).
  - `metrics_samples` (`MergeTree`, `Delta(8)+ZSTD(1)` timestamp/counter, `Gorilla+ZSTD(1)` float value, **30-day TTL**, lines `17-28`).
  - `metrics_1m` (90-day TTL, lines `30-43`), `metrics_5m` (180-day TTL, lines `58-71`), `metrics_1h` (365-day TTL, lines `86-99`) via `AggregatingMergeTree` materialized views.
- **ClickHouse (`00002_logs_events.sql`):** `logs` (lines `3-16`, 30-day TTL) and `events` (lines `18-33`, 30-day TTL). **No** `network_flows` or cold SeaweedFS tiering DDL exists yet.
- **PostgreSQL (`00001_init_core.sql`):** Creates roles `zenvora_migrator` (`BYPASSRLS`, line `6`) and `zenvora_app` (`NOBYPASSRLS`, line `9`), `vector` extension (line `18`), and core tables including `entities` (`UNIQUE (tenant_id, entity_type, external_id)`, lines `71-81`) and `entity_relationships` (`UNIQUE (tenant_id, source_entity_id, target_entity_id, relationship_type)`, lines `83-93`).
- **PostgreSQL (`00005_rca_resolution_enterprise.sql`):** `entity_source_records` (lines `18-28`) is keyed by `UNIQUE (tenant_id, source_system, external_id)` (**lacks `source_instance_id`**). `audit_logs` is immutable via `prevent_audit_log_mutation()` trigger (lines `88-100`).
- **PostgreSQL (`00019_storage_module_s0.sql`, draft `[HUMAN REVIEW]`):** Defines 14 storage tables starting with `storage_sites` (line `16`), `storage_profile_packs` (line `33`, with `signature_ed25519`), and `storage_sources` (line `55`, `secret_ref`-only, `tls_mode` enum, `poll_state` enum).

### 3.5 Connectors & Correlation (`connectors/`, `ai/`)
- **Canonical models:** `connectors/canonical/models.py:1-60` uses Pydantic v2 with OTel attribute normalization, `normalize_fqdn`, `normalize_short_hostname`, and `normalize_ip`.
- **Hardcoded precedence:** `connectors/resolution/precedence.py:8-13` defines `DEFAULT_SOURCE_PRECEDENCE = ("servicenow", "dynatrace", "manageengine", "agent")` — supports optional `field_precedence` parameter (line `28`), but has no DB-backed attribute-level authority policy or freshness decay yet.
- **Correlation engine:** `ai/correlation/engine.py:1-60` implements a **5-minute sliding window + 2-hop undirected recursive CTE BFS** over `entity_relationships`.

---

## 4. Ingestion-Path & Verification Matrix

| Ingestion Path | Protocol / Port | Code Path | Mock / Unit Tested | Real-System Verified |
|---|---|---|---|---|
| Rust Host Agent | mTLS gRPC `:9443` | `agent/crates/` → `gateway/cmd/gateway/listeners.go:25` | `unverified` in Phase 48 | Per `STATE.md:94`: verified at 91.7k m/s (1k hosts) in Phase 3 (historical; not re-run in Phase 48) |
| OTLP gRPC / HTTP | `:4317` / `:4318` | `gateway/internal/otlp/` | `unverified` in Phase 48 | Historical Phase 4 |
| Prometheus Remote Write | HTTP `:4318` | `gateway/internal/promwrite/` | `unverified` in Phase 48 | Historical Phase 4 |
| Universal JSON Push | HTTP `:4318` | `gateway/internal/jsoningest/` + `mapper/` | `unverified` in Phase 48 | Phase 13 (historical) |
| Storage Site Collector | REST/HTTPS (outbound) | `collectors/internal/{restapi,storageengine,storagepacks/hitachicm}/` | **Simulator / parity tests on disk** (`pack_test.go`, `parity_test.go`) | **No** — `hitachi-configuration-manager` kept `experimental` pending live array (`ROADMAP.md:117`) |
| SNMP Polling | UDP `:161` | `collectors/internal/snmp/` | `unverified` in Phase 48 | No live MIB `GetBulk` table verification; `0` matches for `GetBulk` |
| SNMP Traps / Syslog | UDP `:162` / `:514` / TLS `:6514` | **MISSING** (`0` matches for `snmptrap`/`TrapListener`/`ListenSyslog`) | None | None |
| Network Flows (NetFlow/IPFIX/sFlow) | UDP/TCP | **MISSING** (`0` matches for `FlowRecord`/`NetFlow`/`IPFIX`/`sFlow`) | None | None |
| ServiceNow / Dynatrace / ManageEngine | REST/HTTPS | `connectors/{servicenow,dynatrace,manageengine}/` | Mock server tests (historical Phase 4–5) | **No** — real vendor sandboxes queued in Phase 18 (`ROADMAP.md:31`) |

---

## 5. Verification Notes

- Verified negative greps across `collectors/`, `gateway/`, `proto/`, `agent/`, `storage/`:
  - `FlowRecord|NetFlow|IPFIX|sFlow`: **`0` hits**
  - `GetBulk|snmptrap|TrapListener|ListenSyslog` (`collectors/`, `gateway/`, `proto/`): **`0` hits**
- No unit/integration tests were executed during this read-only architecture audit. Historical test results cited from `STATE.md`/`ROADMAP.md` are explicitly marked as historical.

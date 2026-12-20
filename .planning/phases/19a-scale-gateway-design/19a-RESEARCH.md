# Phase 19a: Scale & Gateway Design - Research

**Researched:** 2026-12-20
**Domain:** Go ingestion gateway scaling/isolation, per-tenant resource budgeting, SSE backpressure & auth re-validation, minimal OTLP traces end-to-end (ClickHouse + FastAPI + React), and Linux load/soak harness
**Confidence:** HIGH (all codebase contracts, deps, and local toolchain directly verified on disk at commit `ad2a0f7`)

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions
- **D-01:** Expand `ZENVORA_GATEWAY_PROFILE` in `gateway/cmd/gateway/listeners.go` to 6 profiles: `all`, `agent`, `otlp`, `promwrite`, `json`, and `live` — isolating tenant CEL transforms (`json`) and high-volume Prometheus remote-write (`promwrite`) from OTLP (`otlp`), native agent mTLS (`agent`), and SSE (`live`).
- **D-02:** Keep `ZENVORA_GATEWAY_PROFILE=ingest` as a deprecated legacy alias enabling `otlp` + `promwrite` + `json` with a startup deprecation warning log so existing Phase 42 configs keep working.
- **D-03:** In `deploy/helm/zenvora/`, add `gateway.splitProfiles=true` for `standard` and `openshift` (generating separate `Deployment`, `Service`, and optional `HPA`/`PDB` values per profile: `agent`, `otlp`, `promwrite`, `json`, `live`). Keep `values-lite.yaml` and `deploy/compose/compose.yml` in single combined `all` mode for low footprint.
- **D-04:** Point Helm `readinessProbe` to `/readyz` on the Phase 18 health port (`:8081`) and `livenessProbe` to `/healthz` (`:8081`) instead of `/healthz` on `otlp-http`.
- **D-05:** Bridge live samples from split ingest pods to the `live` pod using Valkey Pub/Sub (already in Compose/Helm, zero new infrastructure), with automatic fallback to the in-process `live.TapSink` when `ZENVORA_GATEWAY_PROFILE=all` or Valkey is unset.
- **D-06:** Reuse `ZENVORA_OTLP_HTTP_LISTEN` (`:4318`) as the default HTTP listen address inside dedicated pods, with optional per-profile overrides (`ZENVORA_PROMWRITE_HTTP_LISTEN`, `ZENVORA_JSON_HTTP_LISTEN`, `ZENVORA_LIVE_HTTP_LISTEN`) for collision-free multi-process local dev.
- **D-07:** Use strict minimal dependency initialization per profile (and scope `/readyz` accordingly): `live` skips Kafka/ClickHouse sink init; `otlp` and `promwrite` skip TLS cert loading unless `ZENVORA_OTLP_TLS_ENABLED=true` and skip `profileResolver`; `json` skips TLS cert loading unless enabled.
- **D-08:** Wire `gateway/internal/budget/limiter.go` onto native agent mTLS gRPC (`gateway/internal/ingest/server.go`) returning `codes.ResourceExhausted`, using separate higher default env overrides than HTTP ingest so noisy HTTP pushes cannot starve agent heartbeats/metrics.
- **D-09:** Add a per-tenant CPU-time/wall-time token bucket to `budget.Limiter` (e.g., `ZENVORA_TENANT_CPU_MS_PER_SEC=200`) charged with CEL transform duration in `gateway/internal/jsoningest/handler.go`; return HTTP `429` + `Retry-After` when exhausted.
- **D-10:** Standardize HTTP body-size limits to env-configurable `16 MiB` defaults across all HTTP ingest handlers (`ZENVORA_OTLP_MAX_BODY_BYTES`, `ZENVORA_JSON_MAX_BODY_BYTES`, `ZENVORA_PROMWRITE_MAX_BODY_BYTES`), lowering OTLP's current `64 MiB` hardcoded cap (`gateway/internal/otlp/server.go:32`) and returning `413 Payload Too Large`.
- **D-11:** Export bounded aggregate rejection counters on `:8081 /metrics` keyed only by `(profile, reason)` where `reason` ∈ `{rps, inflight, cpu_budget, body_size}` — **never** include `tenant_id` in Prometheus labels (consistent with Phase 18 `PLAT-10` cardinality discipline); log rate-limited `tenant_id` at throttled debug/warn level.
- **D-12:** Keep subscriber buffers bounded (default `64`, env-configurable) in `gateway/internal/live/hub.go`. On overflow: drop newest, track dropped count, emit an SSE `event: gap` notice on next flush, disconnect the client after sustained overflow (`100` consecutive drops), and increment `/metrics` drop/disconnect counters.
- **D-13:** Enforce both per-tenant (default `100`, `ZENVORA_LIVE_MAX_CONNS_PER_TENANT`) and global (default `2,000`, `ZENVORA_LIVE_MAX_CONNS_TOTAL`) SSE connection caps returning HTTP `429` + `Retry-After`, and index subscribers by `tenantID` for O(tenant) fan-out instead of scanning all subscribers under `RLock` (`hub.go:100-109`).
- **D-14:** `[HUMAN REVIEW]` Re-validate Bearer/mTLS auth on long-lived `/v1/live/stream` connections every `5 min` (`ZENVORA_LIVE_AUTH_RECHECK_INTERVAL`, bypassing positive auth cache) and enforce a hard max stream lifetime (`30 min`, `ZENVORA_LIVE_MAX_STREAM_DURATION`) closing cleanly with `event: reconnect` so clients re-authenticate. Fail closed on revoked/unauthorized/auth-backend failure.
- **D-15:** Add an automated Go integration test in `gateway/internal/live/hub_test.go` spawning `550` concurrent SSE clients (mix of healthy and slow/stalled readers), asserting bounded heap growth, zero goroutine leak after close, `event: gap` / sustained-overflow disconnect behavior, and auth-revocation cutoff.
- **D-16:** Accept and store OTLP traces end-to-end instead of rejecting them — **Reversibility:** `costly` — introduces a new ClickHouse table (`otel_traces`), ingestion/writer path, API router, and UI trace viewer.
- **D-17:** Bound Phase 19a trace support to a minimal v1 slice:
  - OTLP gRPC `TraceService` + HTTP `POST /v1/traces` (subject to `GW-02` body-size & per-tenant budget caps).
  - Multi-tenant ClickHouse `otel_traces` table (`tenant_id`-scoped, `7-day` TTL, bounded `1 MiB` attributes/events cap per span batch or span payload as defined during planning).
  - FastAPI `/api/v1/traces` endpoints (paginated list + waterfall lookup by `trace_id`, enforcing `tenant_id` binding).
  - Basic read-only Trace viewer in the UI (list + waterfall).
  - Deferred: head/tail sampling, span-derived service graphs, exemplars, trace-to-log correlation.
- **D-18:** Build a complete runnable Linux load harness in `tests/load/` covering stage-by-stage bottleneck profiling, `1M+` active series churn generation, concurrent PromQL/dashboard `p95 < 1s` query benchmarking, and `1h` `500k metrics/sec` + `24h` soak scripts. Run a scaled-down smoke proof locally; record `500k/s 1h` and `24h soak` honestly as `PENDING_RUN` target-hardware gates until executed on dedicated Linux benchmark hardware.
- **D-19:** Structure `docs/sizing.md` into three tiers — `Small/Lite` (`<= 250` hosts), `Medium` (`2,500` hosts, `~125k metrics/sec`), and `Target Enterprise` (`10,000` hosts, `500k metrics/sec`) — with explicit SLO pass/fail criteria (`sent == stored`, `p99` ingest-to-query `<= 5s`, PromQL/dashboard `p95 < 1s`, zero RSS/lag drift over `24h`), labeling every unmeasured cell `ESTIMATED` or `PENDING_RUN`.

### the agent's Discretion
- Exact Valkey Pub/Sub channel naming, serialization, and max-message-size caps for the cross-pod `live` relay (must enforce `tenant_id` scoping and stay bounded).
- Exact ClickHouse `otel_traces` sort key/codec, Kafka topic name (if using Kafka in `standard` vs direct `LiteSink` in `lite`), and UI package placement for the minimal read-only Trace viewer (follow existing `mfe-*` and `storage/clickhouse` conventions).
- Exact env var names for separate agent mTLS gRPC `budget.Limiter` defaults and `live.Hub` buffer/drop thresholds.

### Deferred Ideas (OUT OF SCOPE)
- Head/tail trace sampling, span-derived service graphs, exemplars, and trace-to-log correlation — future phase after Phase 19a's minimal v1 trace slice.
- Running the full `500k metrics/sec` 1h + `24h` soak on dedicated multi-node Linux benchmark hardware — tracked as `PENDING_RUN` gate until hardware is available.
- HA/DR/chaos, ClickHouse Keeper, Kafka 3-broker HA, Postgres HA, N-1/N-2 DB matrix, and PromQL conformance — Phase 19b.
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| GW-01 | Split gateway listener/deployment surface (`all`, `agent`, `otlp`, `promwrite`, `json`, `live`, deprecated `ingest` alias), Valkey Pub/Sub live relay with `TapSink` fallback, minimal per-profile init, Helm `splitProfiles=true` (`standard`/`openshift`) vs single `all` (`values-lite.yaml`), probes on `:8081` `/readyz` & `/healthz`. | `gateway/cmd/gateway/{listeners,main,metrics}.go`, zero-dep RESP2 Valkey relay (no Redis client in `gateway/go.mod`), `deploy/helm/zenvora/templates/gateway.yaml` (currently missing port `8081`!). |
| GW-02 | Per-tenant rate, in-flight, CPU-time (`jsoningest` CEL), and uniform env-configurable `16 MiB` HTTP body-size budgets across HTTP ingest, OTLP gRPC, and native agent mTLS gRPC (`429`/`ResourceExhausted`/`413`) with bounded `(profile, reason)` rejection counters and zero `tenant_id` labels. | `gateway/internal/budget/limiter.go`, `gateway/internal/ingest/server.go`, `gateway/internal/otlp/server.go` (`64 MiB` -> `16 MiB`), `gateway/internal/promwrite/handler.go` (`32 MiB` compressed -> `16 MiB`), `gateway/internal/jsoningest/handler.go` (`16 MiB` + CEL timer). |
| GW-03 | `[HUMAN REVIEW]` `live.Hub` bounded buffers (`64`), `event: gap`, sustained-overflow disconnect (`100` consecutive drops), per-tenant (`100`) and global (`2,000`) caps, `tenantID`-indexed fan-out, `5 min` cache-bypassing auth re-check, `30 min` max stream lifetime (`event: reconnect`), and `550`-client Go test. | `gateway/internal/live/hub.go`, `gateway/internal/auth/bearer.go` (`AuthenticateHTTPNoCache` / `verifyBearer(ctx, token, bypassCache)`), `api/app/routers/metrics.py:91` (currently drops `gap`/`reconnect` events!), `gateway/internal/live/hub_test.go`. |
| GW-04 | Minimal end-to-end OTLP traces: gRPC `TraceService` + HTTP `POST /v1/traces`, ClickHouse `otel_traces` (`7-day` TTL, `1 MiB` payload/attr cap), FastAPI `/api/v1/traces` (list + waterfall), basic read-only UI trace viewer. | `go.opentelemetry.io/proto/otlp/collector/trace/v1` already cached in `gateway/go.mod`; `buf` absent locally -> mirror `flows_writer.go` (`zenvora.traces.v1` JSON topic + `TracesWriter`, zero `ingest.proto` change); `storage/clickhouse/migrations/00004_otel_traces.sql`; `api/app/routers/traces.py` via `get_telemetry_storage`; UI tab/route in `mfe-logs` or new `mfe-traces`. |
| SCALE-10..17 | Runnable Linux load harness (`tests/load/`): stage-by-stage bottleneck profiler, `1M+` active series churn, concurrent PromQL `p95 < 1s` queries, `1h` `500k metrics/sec` + `24h` soak scripts; local scaled-down smoke proof; 3-tier `docs/sizing.md` with honest `ESTIMATED`/`PENDING_RUN` markers. | `tests/load/main.go` (already has `ComputeMetricsRate`, `CheckScaleSLO`, `ComputeLatencyPercentiles`, `runSoak`), `api/app/routers/promql.py` (`/api/v1/query`, `/api/v1/query_range`), `scripts/verify-phase3-scale.ps1` pattern. |
</phase_requirements>

## Summary

Phase 19a hardens Zenvora's ingestion surface, live SSE fan-out, trace observability, and scale validation readiness using **zero new external dependencies** across Go, Python, and TypeScript. Every required library is already in-repo: `go.opentelemetry.io/proto/otlp v1.11.1` already ships `collector/trace/v1` and `trace/v1` (verified via `go list` in `gateway/`), Valkey speaks standard RESP2 over `net.Conn` (avoiding adding a Redis/Valkey package to `gateway/go.mod` in an offline/air-gap repo), and `gateway/internal/budget/limiter.go` already implements bounded LRU per-tenant rate and in-flight capping.

Four high-value repository findings shape the plan directly:
1. **`buf` and `helm` are NOT installed locally**, and `storage/clickhouse/migrations/00003_flows.sql` + `storage/writer/flows_writer.go` already establish the non-`ingest.proto` pattern for adding a new ClickHouse signal via a dedicated Kafka topic (`zenvora.traces.v1`) and dedicated writer (`TracesWriter` + `ClickHouseTraceInserter`). Mirroring `flows` eliminates any `buf generate` dependency while keeping `LiteSink` and `KafkaSink` clean.
2. **Helm `gateway.yaml` does not expose port `8081` or set `ZENVORA_HEALTH_LISTEN`** even though `values.yaml:147` and `values-openshift.yaml:25` already declare `healthPort: 8081`. Both probes currently hit `/healthz` on `otlp-http` (`gateway.yaml:75-86`).
3. **API SSE proxy (`api/app/routers/metrics.py:91`) silently drops non-`sample` events**, so if `live.Hub` emits `event: gap` and `event: reconnect` (`D-12`, `D-14`), browser clients routed through `/api/v1/metrics/stream?source=gateway` will never see them unless `metrics.py` is updated to forward `gap` and `reconnect`.
4. **Do NOT copy `api/app/routers/flows.py:46`'s `request.app.state.clickhouse` pattern** — `api/app/main.py` never populates `app.state.clickhouse`. Follow `api/app/routers/logs.py:24,87` (`Depends(get_telemetry_storage)`) and `api/app/routers/promql.py:41` (`clickhouse_connect.get_client`).

**Primary recommendation:** Implement Phase 19a in zero-new-dependency vertical slices: (1) `GW-01` gateway split + stdlib RESP2 Valkey Pub/Sub relay + Helm `splitProfiles`, (2) `GW-02` unified budgets/CPU-ms/16 MiB caps + `(profile, reason)` metrics, (3) `GW-03` `[HUMAN REVIEW]` `live.Hub` tenant-indexed fan-out + backpressure + cache-bypass auth re-check + `550`-client test + `metrics.py` SSE event forwarding, (4) `GW-04` minimal OTLP traces mirroring `flows_writer.go` (`00004_otel_traces.sql` + `TracesWriter` + `/v1/traces` + `/api/v1/traces` + lightweight read-only UI), and (5) `SCALE-10..17` `tests/load/` extensions + Linux soak scripts + 3-tier `docs/sizing.md`.

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| Profile-scoped listeners (`all\|agent\|otlp\|promwrite\|json\|live\|ingest`), minimal init, `:8081` health/metrics | Gateway (`gateway/cmd/gateway/`) | Helm (`deploy/helm/zenvora/`) | Gateway owns listener binding and `/readyz` scope; Helm deploys isolated `Deployment`/`Service` units per profile (`D-01..07`). |
| Cross-pod live sample relay | Gateway (`gateway/internal/live/`) | Valkey (`deploy/compose`, `deploy/helm`) | Ingest pods publish bounded JSON sample frames to Valkey Pub/Sub; `live` pod subscribes and fans out; `all` mode falls back to in-process `TapSink` (`D-05`). |
| Per-tenant RPS/in-flight/CPU-ms/body-size budgets | Gateway (`gateway/internal/budget/`, `ingest/`, `otlp/`, `promwrite/`, `jsoningest/`) | Gateway metrics (`:8081 /metrics`) | Enforced strictly post-auth using `Identity.TenantID` / mTLS SAN `tenant_id`; never expose `tenant_id` on Prometheus labels (`D-08..11`). |
| SSE backpressure, caps, `5 min` auth re-check & `30 min` max lifetime | Gateway (`gateway/internal/live/`, `auth/`) | API proxy (`api/app/routers/metrics.py`) | Gateway terminates `/v1/live/stream` and enforces auth/revocation; API proxy must forward `gap`/`reconnect` SSE events without swallowing them (`D-12..15`). |
| OTLP Trace ingestion & persistence | Gateway (`gateway/internal/otlp/`, `sink/`) | Storage (`storage/clickhouse/`, `storage/writer/`, `storage/cmd/writer/`) | Gateway authenticates, caps (`16 MiB` body, `1 MiB` span attrs/events), converts spans to `SpanRecord`, and writes to `zenvora.traces.v1` (Kafka) or directly via `LiteSink` (`D-16..17`). |
| Trace query API & RBAC | API (`api/app/routers/traces.py`, `storage.py`, `rbac.py`) | ClickHouse (`otel_traces`) | Enforces `traces:read` (or `metrics:read` / `logs:read` — see decision below) and parameterized `tenant_id` filtering on list and waterfall lookups (`D-17`). |
| Minimal read-only Trace viewer | Frontend UI (`ui/packages/mfe-logs/` or `ui/packages/mfe-traces/`, `shell/`) | API (`/api/v1/traces`) | Renders paginated trace list and simple span waterfall bar chart; zero write/sampling controls in v1 (`D-17`). |
| Scale/soak harness & sizing docs | Tests (`tests/load/`, `scripts/`) | Docs (`docs/sizing.md`) | Generates mTLS load, series churn, and concurrent PromQL queries; records local smoke vs `PENDING_RUN` target-hardware gates honestly (`D-18..19`). |

## Standard Stack

Zero new external packages are required or recommended for Phase 19a. All dependencies below are already present on disk.

### Core (Verified Existing)
| Component | Version / Source | Purpose | Why Standard (Here) |
|-----------|------------------|---------|---------------------|
| Go toolchain | `go1.26.1 windows/amd64` (module `go 1.26.0`) `[VERIFIED: go version; gateway/go.mod:3]` | Gateway, storage writer, load harness | Existing repo runtime. |
| `go.opentelemetry.io/proto/otlp` | `v1.11.1` `[VERIFIED: gateway/go.mod:19]` | OTLP gRPC/HTTP metrics, logs, and **traces** (`collector/trace/v1`, `trace/v1` verified via `go list`) | Already required and cached; avoids adding deps. |
| `github.com/twmb/franz-go` | `v1.22.4` `[VERIFIED: gateway/go.mod:18; storage/go.mod:11]` | Kafka producer/consumer (`zenvora.metrics.v1`, `logs`, `events`, `flows`, new `traces`) | Already used in `sink.go` and `storage/cmd/writer/main.go`. |
| `github.com/ClickHouse/clickhouse-go/v2` | `v2.52.0` `[VERIFIED: gateway/go.mod:28; storage/go.mod:6]` | ClickHouse native `PrepareBatch` writer | Already used in `storage/writer/writer.go` & `flows_writer.go`. |
| `github.com/pressly/goose/v3` | `v3.30.2` `[VERIFIED: storage/go.mod:10]` | Embedded SQL migrations (`//go:embed all:clickhouse/migrations`) `[VERIFIED: storage/embed.go:7-8]` | Already drives `storage/cmd/migrate`. |
| `github.com/jackc/pgx/v5` | `v5.13.0` `[VERIFIED: gateway/go.mod:17]` | Postgres Bearer token verification (`resolve_api_token($1)`) & mapping profile lookup | Already used in `auth/bearer.go` & `jsoningest/store.go`. |
| `cel.dev/cel-go` | `v0.33.4` (indirect via `mapper/`) `[VERIFIED: gateway/go.mod:25]` | Sandboxed JSON mapping transforms (`defaultCELCostLimit uint64 = 10_000`) `[VERIFIED: mapper/engine.go:24]` | Existing transform engine; Phase 19a wraps calls with wall-time CPU-ms budget. |
| `stdlib net.Conn` (RESP2) | Go stdlib | Valkey Pub/Sub relay (`PUBLISH`, `SUBSCRIBE`, `PING`) | **No Redis/Valkey client exists in `gateway/go.mod`**. `api/app/main.py:158-160` already uses raw RESP2 over TCP socket (`*1\r\n$4\r\nPING\r\n`). Zero-dep RESP2 keeps air-gap builds clean and requires zero package installs. |
| Python / FastAPI | `Python 3.11.9` (`api\.venv\Scripts\python.exe`) `[VERIFIED]` | `/api/v1/traces` router, RBAC, PromQL API | Existing control plane. |
| React / TypeScript / StyleX / Vitest | `react ^19.3.1`, `vite ^8.4.1`, `vitest ^5.1.2`, `@stylexjs/stylex ^0.19.2` `[VERIFIED: ui/package.json:21,27,44-45]` | Minimal read-only Trace viewer | Existing UI monorepo. |

### Alternatives Considered
| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| Zero-dep RESP2 over `net.Conn` for Valkey Pub/Sub | `github.com/redis/go-redis/v9` or `github.com/valkey-io/valkey-go` | Adds external Go module + transitive deps in offline/air-gap repo; requires approval to install. Raw RESP2 for just `PING`, `PUBLISH`, `SUBSCRIBE` is ~180 LOC with strict frame-size caps and zero deps. |
| Dedicated Kafka topic `zenvora.traces.v1` + `TracesWriter` (mirrors `flows_writer.go`) | Add `TraceBatch` to `proto/zenvora/ingest/v1/ingest.proto` + `buf generate` | `buf` is NOT installed locally (verified via `Get-Command buf`). Mirroring `flows` (`00003_flows.sql` + `flows_writer.go`) requires zero proto regeneration and ships immediately. |
| Adding `Traces` view inside `ui/packages/mfe-logs/` or a new `mfe-traces` workspace | Dedicated `mfe-traces` workspace | See `GW-04` below — creating a new workspace touches `ui/package.json` (already uses `"packages/*"`), `shell/package.json`, `AppRouter.tsx`, `AppShell.tsx`, `en.json`, `es.json`; adding a `Traces` sub-view/route inside `mfe-logs` (or standalone minimal `mfe-traces`) is analyzed below. **Recommendation:** Minimal standalone `ui/packages/mfe-traces/` (`package.json` + `src/{index.ts,tracesApi.ts,TraceExplorerView.tsx,TraceWaterfall.tsx,traces.stylex.ts,TraceExplorerView.test.tsx}`) matches every other top-level signal (`mfe-metrics`, `mfe-logs`, `mfe-hosts`, `mfe-topology`) and keeps `mfe-logs` clean and independently testable — OR if minimizing file count matters most, a `TracesView` route under `mfe-logs` avoids adding a `package.json`. |

## Package Legitimacy Audit

No new external packages are introduced or installed in Phase 19a. All libraries used are already declared in `gateway/go.mod`, `storage/go.mod`, `api/`, and `ui/package.json`.

**Packages removed due to `[SLOP]` verdict:** none
**Packages flagged as suspicious `[SUS]`:** none

## Architecture Patterns

### System Architecture Diagram

```mermaid
flowchart LR
    subgraph Clients
        Agent["Rust Agent (mTLS :9443)"]
        OTLP["OTLP Clients (gRPC :4317 / HTTP :4318)"]
        Prom["Prometheus Remote-Write (HTTP :4318)"]
        JSON["Custom JSON Push (HTTP :4318)"]
        Browser["UI / API SSE Client"]
    end

    subgraph GW["Gateway Split Profiles (D-01..07)"]
        GAgent["profile=agent (:9443, :8081)"]
        GOTLP["profile=otlp (:4317, :4318, :8081)"]
        GProm["profile=promwrite (:4318, :8081)"]
        GJSON["profile=json (:4318, :8081)"]
        GLive["profile=live (:4318, :8081)"]
    end

    Valkey["Valkey Pub/Sub\nzenvora:live:samples:<tenant_id>"]
    Kafka["Kafka KRaft\nmetrics / logs / events / traces"]
    Writer["storage/cmd/writer\nBatchWriter + TracesWriter"]
    CH["ClickHouse\nmetrics_* / logs / events / otel_traces"]
    API["FastAPI Control Plane\n/api/v1/traces, /api/v1/metrics/stream, /api/v1/query*"]

    Agent -->|"budget.Limiter (agent defaults)"| GAgent
    OTLP -->|"budget.Limiter + 16 MiB cap"| GOTLP
    Prom -->|"budget.Limiter + 16 MiB cap"| GProm
    JSON -->|"budget.Limiter + CPU-ms + 16 MiB"| GJSON

    GAgent --> Kafka
    GOTLP --> Kafka
    GProm --> Kafka
    GJSON --> Kafka

    GAgent -.->|"PUBLISH <= 64 KiB"| Valkey
    GOTLP -.->|"PUBLISH <= 64 KiB"| Valkey
    GProm -.->|"PUBLISH <= 64 KiB"| Valkey
    GJSON -.->|"PUBLISH <= 64 KiB"| Valkey
    Valkey -.->|"PSUBSCRIBE zenvora:live:samples:*"| GLive

    Browser -->|"SSE + 5m auth re-check + 30m max"| GLive
    Browser -->|"SSE proxy (forward gap/reconnect)"| API
    API --> GLive

    Kafka --> Writer
    Writer --> CH
    API --> CH
    GOTLP -.->|"Lite mode: LiteSink direct write"| CH
```

### 1. Gateway Split & Valkey Pub/Sub Relay (`GW-01`)

**Current state (verified):**
- `gateway/cmd/gateway/listeners.go:21-30` defines 4 profiles: `ProfileAll = "all"`, `ProfileAgent = "agent"`, `ProfileIngest = "ingest"`, `ProfileLive = "live"`.
- `gateway/cmd/gateway/listeners.go:49-56` holds `listenerConfig` (`listenAddr`, `otlpGRPCAddr`, `otlpHTTPAddr`, `liveHTTPAddr`, `profile`, `otlpTLSEnabled`).
- `gateway/cmd/gateway/main.go:66-136` eagerly initializes **everything** regardless of profile: Postgres `pgPool` (`main.go:101-109`), `profileResolver` (`main.go:112-115`), `sink.NewSink` (`main.go:117-125`), and `live.TapSink` (`main.go:136`). Even `profile=live` currently opens a Kafka producer or ClickHouse connection!
- `gateway/cmd/gateway/main.go:139-152` builds `readyFn` requiring `s != nil` and `pgPool.Ping` for all profiles.
- `gateway/cmd/gateway/listeners.go:81-152` exposes `buildIngestHTTPMux*`, `buildLiveHTTPMux*`, and `buildCombinedHTTPMux*`.
- `deploy/helm/zenvora/templates/gateway.yaml:1-126` renders a single combined `Deployment` and `Service`. **Bug/Gap:** `gateway.yaml:34-43` omits `health` port `8081` (despite `values.yaml:147` and `values-openshift.yaml:25` defining `healthPort: 8081`), never sets `ZENVORA_HEALTH_LISTEN`, and points both `livenessProbe` and `readinessProbe` at `/healthz` on `otlp-http` (`gateway.yaml:75-86`).

**Target design:**
1. **Profile enum & alias (`listeners.go`):**
   - Add `ProfileOTLP = "otlp"`, `ProfilePromWrite = "promwrite"`, `ProfileJSON = "json"`. Keep `ProfileIngest = "ingest"` as a deprecated alias; log a startup warning when `raw` resolves to `ProfileIngest` (`D-02`).
   - Replace `enableIngest()` with granular predicates:
     - `enableAgent()` → `all | agent`
     - `enableOTLP()` → `all | ingest | otlp`
     - `enablePromWrite()` → `all | ingest | promwrite`
     - `enableJSON()` → `all | ingest | json`
     - `enableLive()` → `all | live`
     - `enableAnyHTTP()` / `useCombinedHTTP()` → combined only when `profile == ProfileAll && promwriteHTTPAddr == "" && jsonHTTPAddr == "" && liveHTTPAddr == ""`.
   - Per-profile listen overrides (`D-06`): default HTTP listen inside dedicated pods is `ZENVORA_OTLP_HTTP_LISTEN` (`:4318`), overridden optionally by `ZENVORA_PROMWRITE_HTTP_LISTEN`, `ZENVORA_JSON_HTTP_LISTEN`, `ZENVORA_LIVE_HTTP_LISTEN`.
   - Add dedicated mux builders (`buildOTLPHTTPMuxWithObs`, `buildPromWriteHTTPMuxWithObs`, `buildJSONHTTPMuxWithObs`) keeping `buildIngestHTTPMux*` for `ProfileIngest` compatibility (`listeners_test.go:93-105`).
2. **Minimal per-profile dependency init (`main.go`, `D-07`):**
   - **TLS cert loading:** Only when `lcfg.enableAgent() || lcfg.otlpTLSEnabled` (already true at `main.go:66`, verify `otlp`, `promwrite`, `json`, `live` skip cert load when `ZENVORA_OTLP_TLS_ENABLED=false`).
   - **Postgres `pgPool` & `dualAuth`:** Skip for `ProfileAgent` (mTLS SPIFFE SAN only, no Bearer token needed unless agent uses it — verified `ingest/server.go:69` uses `auth.AuthorizeEnvelope`, not `DualAuthenticator`). Required for `otlp`, `promwrite`, `json`, `live`, `ingest`, `all`.
   - **`profileResolver`:** Initialize ONLY when `lcfg.enableJSON() && pgPool != nil` (`D-07`).
   - **Telemetry `sink` (`KafkaSink`/`LiteSink`):** Skip when `!lcfg.enableAgent() && !lcfg.enableOTLP() && !lcfg.enablePromWrite() && !lcfg.enableJSON()` (i.e., `ProfileLive` skips Kafka/ClickHouse init completely!).
   - **`readyFn` scoped per profile:** Check `s != nil` only on ingest/agent profiles; check `pgPool.Ping` only when `pgPool != nil`; check Valkey relay connectivity when `ProfileLive` and Valkey relay is configured.
3. **Zero-dep Valkey Pub/Sub relay (`gateway/internal/live/valkey.go`, `D-05`):**
   - Env var: `ZENVORA_VALKEY_ADDR` (or `ZENVORA_VALKEY_URL` parsed to `host:port`, matching `api/app/config.py:21-30`). When unset or `profile == ProfileAll`, fall back cleanly to in-process `live.TapSink` (`D-05`).
   - Channel convention: `zenvora:live:samples:<tenant_id>` (reject empty `tenant_id`; never trust a channel payload whose JSON `tenant_id` disagrees with the channel suffix when received on `PSUBSCRIBE zenvora:live:samples:*`).
   - Max message size cap: `64 KiB` per published JSON `SampleEvent` frame (and `bufio.Reader` capped via `io.LimitReader`/max line length `64 KiB` on subscribe so a corrupt/oversized frame cannot OOM the `live` pod).
   - Non-blocking publish queue: bounded buffered channel (e.g., `4,096` events) with drop-oldest/drop-newest and counter increment so a Valkey stall **never** blocks ingest! Reconnect loop with exponential backoff (`250ms` -> `5s` cap).
   - RESP2 protocol surface needed: `PING`, `PUBLISH <ch> <json>`, `PSUBSCRIBE zenvora:live:samples:*`, optional `AUTH` (if `ZENVORA_VALKEY_PASSWORD` set). Note: `SampleEvent` (`hub.go:26-33`) currently tags `TenantID` as `json:"-"`, so define a dedicated wire struct `relaySampleMessage` with explicit `tenant_id` JSON field (keeping the SSE JSON output unchanged for the UI parser!).
4. **Helm chart (`deploy/helm/zenvora/`, `D-03`, `D-04`):**
   - `values.yaml`: add `gateway.splitProfiles: true`, plus `gateway.profiles.{agent,otlp,promwrite,json,live}` blocks (`replicas`, `resources`, `hpa: { enabled: false, minReplicas, maxReplicas, targetCPUUtilizationPercentage }`, `pdb: { enabled: false, minAvailable }`).
   - `values-lite.yaml`: set `gateway.splitProfiles: false` (keeps single combined `all` pod, `replicas: 1`).
   - `values-openshift.yaml`: inherits `gateway.splitProfiles: true` (non-privileged ports `>= 4317`, `runAsUser: null`, `fsGroup: null`, `readOnlyRootFilesystem: true`).
   - `templates/gateway.yaml`:
     - When `not .Values.gateway.splitProfiles`: render combined `all` Deployment + Service, **adding `health` containerPort `8081`, env `ZENVORA_HEALTH_LISTEN: ":8081"`, `livenessProbe` on `/healthz:health`, and `readinessProbe` on `/readyz:health`**.
     - When `.Values.gateway.splitProfiles`: loop over `agent`, `otlp`, `promwrite`, `json`, `live` rendering separate `Deployment` (`<fullname>-gateway-<profile>`), `Service` (`<fullname>-gateway-<profile>`), optional `autoscaling/v2` `HorizontalPodAutoscaler`, and optional `policy/v1` `PodDisruptionBudget`. Wire `ZENVORA_VALKEY_ADDR: "<fullname>-valkey:<port>"` and `ZENVORA_LIVE_INTERNAL_KEY` from secretKeyRef if configured.
     - Mount TLS secret **only** for `agent` (or when `gateway.otlpTlsEnabled` is true) so `otlp`/`promwrite`/`json`/`live` don't unnecessarily mount mTLS server keys!
     - Keep `api.yaml` / `ZENVORA_GATEWAY_LIVE_URL` pointing to `<fullname>-gateway-live:4318` when `splitProfiles` is true (else `<fullname>-gateway:4318`).

### 2. Per-Tenant Budgets & Caps (`GW-02`)

**Current state (verified):**
- `gateway/internal/budget/limiter.go:16-24`: `DefaultRequestsPerSecond = 200`, `DefaultBurst = 400`, `DefaultMaxInFlight = 32`, `DefaultMaxTenants = 10_000`, `DefaultRetryAfterSeconds = 1`.
- `limiter.go:127`: `Acquire(tenantID string) (release func(), ok bool, retryAfter int)` — no rejection reason enum, no CPU-ms bucket.
- `gateway/internal/ingest/server.go:19-92`: `IngestBatch` and `IngestStream` both call `processRequest` (`server.go:67`), which enforces `auth.AuthorizeEnvelope` (`server.go:69`) and `MaxSamplesPerBatch = 10_000` (`server.go:16,80`), **but has NO `budget.Limiter` wired**.
- `gateway/internal/otlp/server.go:32`: `const DefaultMaxBodyBytes int64 = 64 << 20` (**4x higher than `D-10`'s `16 MiB`**). Already calls `s.budget.Acquire(id.TenantID)` (`otlp/server.go:86,109,177`).
- `gateway/internal/promwrite/handler.go:23,25`: `DefaultMaxCompressedBytes int64 = 32 << 20` (**2x higher than `D-10`'s `16 MiB`**) and `DefaultMaxDecompressedBytes int64 = 64 << 20`. Already calls `h.budget.Acquire(id.TenantID)` (`promwrite/handler.go:73`).
- `gateway/internal/jsoningest/handler.go:22`: `DefaultMaxJSONBytes int64 = 16 << 20` (already `16 MiB`, but not env-configurable). Calls `compiled.Evaluate(rawBody, defaultHost, now)` at `jsoningest/handler.go:131`. Already calls `h.budget.Acquire(id.TenantID)` (`jsoningest/handler.go:68`).
- `gateway/cmd/gateway/metrics.go:14-22,83-85`: only has a single scalar `zenvora_pipeline_gateway_rate_limited_total` with no `(profile, reason)` breakdown.

**Target design:**
1. **Separate agent `budget.Limiter` (`D-08`):**
   - Add `SetBudgetLimiter(l *budget.Limiter)` on `ingest.Server` (`gateway/internal/ingest/server.go`).
   - Call `s.budget.Acquire(sanTenantID)` strictly **after** `auth.AuthorizeEnvelope` succeeds (`server.go:69-72`). Return `codes.ResourceExhausted` on rejection and invoke optional rejection callback `(profile="agent", reason)`.
   - Add `AgentFromEnv()` in `budget/limiter.go` with higher defaults so HTTP bursts cannot starve agents, e.g.:
     - `ZENVORA_AGENT_TENANT_RPS` (default `1000`)
     - `ZENVORA_AGENT_TENANT_BURST` (default `2000`)
     - `ZENVORA_AGENT_TENANT_MAX_INFLIGHT` (default `128`)
2. **Typed rejection reason & CPU-ms token bucket (`D-09`, `D-11`):**
   - Add `RejectReason` type in `budget/limiter.go`: `ReasonNone = ""`, `ReasonRPS = "rps"`, `ReasonInFlight = "inflight"`, `ReasonCPUBudget = "cpu_budget"`, `ReasonBodySize = "body_size"`.
   - Keep existing `Acquire(tenantID)` signature for backward compat, and add `AcquireWithReason(tenantID string) (release func(), ok bool, retryAfter int, reason RejectReason)`.
   - Add CPU-ms token bucket fields to `Config` / `tenantEntry`:
     - `CPUMsPerSecond float64` (`ZENVORA_TENANT_CPU_MS_PER_SEC`, default `200`)
     - `CPUMsBurst float64` (`ZENVORA_TENANT_CPU_MS_BURST`, default `400`, or `2 * CPUMsPerSecond`)
     - Methods: `AllowCPU(tenantID string) (ok bool, retryAfter int)` (pre-check before running `compiled.Evaluate`) and `ConsumeCPU(tenantID string, elapsed time.Duration)` (post-eval charge in milliseconds; `elapsed` measured around `jsoningest/handler.go:131`).
     - Wait: `compiled.Evaluate` in `mapper/engine.go:138-232` runs both GJSON-only and CEL rules (`evalRuleValue` at `mapper/engine.go:254`). Measuring wall duration of `compiled.Evaluate(...)` in `jsoningest/handler.go:131` charges the full JSON+CEL transform duration cleanly without needing to modify `mapper/` per-item hot loops! (If zero-CEL fast path matters, we can also check `compiled.UsesCEL()` or just charge wall-time of `Evaluate` — simple and strictly bounds CPU DoS even from huge GJSON payloads.)
     - When `AllowCPU(id.TenantID)` returns `!ok`, return HTTP `429` + `Retry-After` (`budget.WriteHTTPTooManyRequests`) and record `(profile="json", reason="cpu_budget")`.
3. **Uniform env-configurable `16 MiB` HTTP body-size limits (`D-10`):**
   - `otlp/server.go:32`: change `DefaultMaxBodyBytes` from `64 << 20` to `16 << 20`; add `SetMaxBodyBytes(int64)` wired from `ZENVORA_OTLP_MAX_BODY_BYTES`.
   - `promwrite/handler.go:23`: change `DefaultMaxCompressedBytes` from `32 << 20` to `16 << 20`; add `SetMaxCompressedBytes(int64)` wired from `ZENVORA_PROMWRITE_MAX_BODY_BYTES` (keep `DefaultMaxDecompressedBytes = 64 << 20` as a Snappy decompression-bomb guard).
   - `jsoningest/handler.go:22`: keep `DefaultMaxJSONBytes = 16 << 20`; add `SetMaxBodyBytes(int64)` wired from `ZENVORA_JSON_MAX_BODY_BYTES`.
   - Note: on `http.MaxBytesError`, return `413` (`http.StatusRequestEntityTooLarge`) and record `(profile, reason="body_size")`.
4. **Bounded aggregate rejection metrics (`D-11`):**
   - In `gateway/cmd/gateway/metrics.go`, add a fixed `[6][4]atomic.Uint64` (or named fields) counter matrix for `zenvora_pipeline_gateway_budget_rejections_total{profile="...",reason="..."}` where `profile` ∈ `{agent, otlp, promwrite, json, live, all}` and `reason` ∈ `{rps, inflight, cpu_budget, body_size}`.
   - Keep `zenvora_pipeline_gateway_rate_limited_total` unchanged for backwards compatibility with Phase 18 dashboards/tests (`gateway/cmd/gateway/listeners_test.go:218`).
   - Add a small throttled logger helper (e.g., per-process token bucket logging at most 1 warn/debug line per 5s containing `tenant_id`, `profile`, `reason`) so operators can diagnose noisy tenants in logs without polluting Prometheus labels.
   - **Check:** Update `listeners_test.go` to assert `tenant_id` NEVER appears in `/metrics` or `/readyz`.

### 3. Live SSE Backpressure & Auth Re-check (`GW-03` `[HUMAN REVIEW]`)

**Current state (verified):**
- `gateway/internal/live/hub.go:21-22`: `defaultSubscriberBuffer = 64`, `keepaliveInterval = 15 * time.Second`.
- `hub.go:45`: `subscribers map[*subscriber]struct{}` — linear scan across ALL tenants under `RLock` (`hub.go:100-109`).
- `hub.go:138-142`: silent drop on full channel (`default:` empty).
- `hub.go:148-231`: one-time auth at connect (`dualAuth.AuthenticateHTTP(r)` at `hub.go:179`), zero connection caps, zero max lifetime, zero periodic re-auth.
- `gateway/internal/auth/bearer.go:166-185`: `AuthenticateHTTP(r)` calls `verifyBearer(ctx, token)` which hits positive LRU cache (`defaultTokenCacheTTL = 60s`, clamped `[1s, 300s]`, `bearer.go:28-32,231-236`). There is currently **no cache-bypass option**.
- **CRITICAL CROSS-SUBSYSTEM FINDING:** `api/app/routers/metrics.py:91` checks `if data_lines and event_name == "sample":` and silently discards all other SSE event names (`gap`, `reconnect`).

**Target design:**
1. **`auth.DualAuthenticator` cache-bypass method (`gateway/internal/auth/bearer.go`, `[HUMAN REVIEW]`):**
   - Add `AuthenticateHTTPNoCache(r *http.Request) (Identity, error)` that shares mTLS SPIFFE SAN check (`bearer.go:170-178`) and calls `verifyBearer(ctx, token, true)`.
   - When `bypassCache == true`, skip `lookupCache` (`bearer.go:231`). If Postgres returns `!ok`, expired, or error, **evict any stale cache entry** (`deleteCache(tokenHash)`) and return `ErrUnauthenticated` / `ErrAuthBackend` immediately so revocation fails closed across subsequent requests too!
   - Also capture the initial `Identity.Method` (`"mtls"` vs `"bearer"`): on re-check, verify the returned `Identity.TenantID` still matches the stream's bound `tenantID` (prevent token-swap or unexpected tenant change).
2. **`live.Hub` indexing, caps, backpressure & auth re-check (`gateway/internal/live/hub.go`, `[HUMAN REVIEW]`):**
   - Replace `subscribers map[*subscriber]struct{}` with `byTenant map[string]map[*subscriber]struct{}` + `totalConns int`.
   - `PublishEnvelope` (and Valkey relay receive handler) takes `RLock` and looks up ONLY `h.byTenant[tenantID]` → `O(tenant)` fan-out (`D-13`). Note: also remove the `s.tenantID != ""` wildcard escape (`hub.go:102`) — every subscriber MUST have a non-empty `tenantID` (`hub.go:166-169,188`).
   - Connection caps (`D-13`):
     - `ZENVORA_LIVE_MAX_CONNS_PER_TENANT` (default `100`)
     - `ZENVORA_LIVE_MAX_CONNS_TOTAL` (default `2000`)
     - Check atomically under `h.mu.Lock()` in `trySubscribe`; on cap hit return HTTP `429` with `Retry-After: 5` (reusing `budget.WriteHTTPTooManyRequests(w, 5)` or custom message) and increment bounded `/metrics` counter.
   - Backpressure (`D-12`):
     - `ZENVORA_LIVE_SUB_BUFFER` (default `64`)
     - `ZENVORA_LIVE_MAX_CONSEC_DROPS` (default `100`)
     - Track per-subscriber `pendingDrops atomic.Uint64`, `consecDrops atomic.Uint64`, and `overflowed atomic.Bool` (or a `done chan struct{}` closed once via `sync.Once` on sustained overflow).
     - On `select { case sub.ch <- evt: sub.consecDrops.Store(0) default: ... }`: increment `pendingDrops`, increment `consecDrops`, increment global `hub.dropsTotal` metric. If `consecDrops >= maxConsecDrops`, mark `overflowed` and close `sub.overflowCh` (via `sync.Once`) + increment `hub.overflowDisconnectsTotal`.
     - In the SSE write loop, before writing the next sample (or on keepalive tick), atomically `dropped := sub.pendingDrops.Swap(0)`; if `dropped > 0`, emit `event: gap\ndata: {"dropped":<n>}\n\n` and flush.
     - Note: in Go, never close `sub.ch` from publisher while publisher might still send — use a separate `sub.overflowCh chan struct{}` closed via `sync.Once` to avoid send-on-closed-channel panics!
   - Auth re-check & max lifetime (`D-14`):
     - `ZENVORA_LIVE_AUTH_RECHECK_INTERVAL` (default `5m`)
     - `ZENVORA_LIVE_MAX_STREAM_DURATION` (default `30m`)
     - Create `recheckTicker := time.NewTicker(cfg.AuthRecheckInterval)` and `maxTimer := time.NewTimer(cfg.MaxStreamDuration)` in `RegisterHTTP` (both deferred `Stop()`).
     - On `<-recheckTicker.C`:
       - If authenticated via direct Bearer/mTLS (i.e., `usedInternalKey == false`): call `dualAuth.AuthenticateHTTPNoCache(r)`. On ANY error (`ErrUnauthenticated`, `ErrAuthBackend`, or `id.TenantID != tenantID`), fail closed: write `event: reconnect\ndata: {"reason":"auth_invalid"}\n\n`, flush, increment `authRevokedTotal`, and return! (Wait: verify `r.Context()` vs a bounded `5s` timeout context so a hung Postgres query doesn't stall the SSE goroutine forever — use `recheckCtx, cancel := context.WithTimeout(r.Context(), 5*time.Second)` and `r.Clone(recheckCtx)`!)
       - If authenticated via `X-Internal-Live-Key` (`usedInternalKey == true`): re-verify `subtle.ConstantTimeCompare` against current `h.internalKey` (in case rotated); the upstream API proxy (`metrics.py`) owns user session auth.
     - On `<-maxTimer.C`: emit `event: reconnect\ndata: {"reason":"max_duration"}\n\n`, flush, and return cleanly.
   - Hub metrics exposed on `:8081 /metrics` (zero `tenant_id` labels):
     - `zenvora_pipeline_live_connections` (gauge)
     - `zenvora_pipeline_live_cap_rejects_total{scope="tenant|global"}` (counter)
     - `zenvora_pipeline_live_dropped_samples_total` (counter)
     - `zenvora_pipeline_live_overflow_disconnects_total` (counter)
     - `zenvora_pipeline_live_auth_disconnects_total` (counter)
3. **API SSE proxy update (`api/app/routers/metrics.py:91`):**
   - Update `_relay_gateway_live_stream` to also forward `event_name in ("sample", "gap", "reconnect")` (and break/return cleanly after yielding `event: reconnect` so the browser's `@microsoft/fetch-event-source` reconnects and re-authenticates with FastAPI).
4. **550-client Go test design (`gateway/internal/live/hub_test.go`, `D-15`):**
   - Use `NewHubWithConfig` (short test intervals: `AuthRecheckInterval: 80ms`, `MaxStreamDuration: 2s`, `SubscriberBuffer: 16`, `MaxConsecDrops: 20`, `MaxConnsTotal: 2000`, `MaxConnsPerTenant: 600` — or spread across 10 tenants × 55 clients = 550 clients!). Spreading across 10 tenants × 55 clients exercises the default `100`-per-tenant cap cleanly too!
   - Spawn `500` healthy readers draining continuously + `50` stalled readers that read `: connected` then sleep without draining.
   - Capture `baseGoroutines := runtime.NumGoroutine()` and `runtime.GC(); runtime.ReadMemStats(&mBefore)`.
   - Publish burst of samples (e.g., `200` events per tenant); assert:
     - Slow clients receive `event: gap` or disconnect on sustained overflow (`overflowDisconnects >= 50` or expected count).
     - Revoking a token in the `stubVerifier` causes affected clients to disconnect on the next `AuthRecheckInterval` tick (`authDisconnects > 0`).
     - Healthy clients keep receiving samples without stalls.
   - Cancel all client contexts, wait for handlers to finish (via `WaitGroup` or polling `hub.ConnectionCount() == 0` with `5s` deadline).
   - Call `runtime.GC(); runtime.ReadMemStats(&mAfter)` and assert:
     - `runtime.NumGoroutine() <= baseGoroutines + 10` (zero leak after close; allow minor `httptest` keep-alive tolerance or call `srv.CloseClientConnections()` first!).
     - Heap delta bounded (e.g., `HeapAlloc` delta `< 32 MiB`, accounting for GC variance).
     - All assertions race-safe (`atomic` counters, zero shared mutable test slices without mutex) so Linux CI `go test -race ./...` passes cleanly.

### 4. Minimal End-to-End OTLP Traces (`GW-04`)

**Current state (verified):**
- `gateway/internal/otlp/server.go:60-73` registers `MetricsService`, `LogsService`, `/v1/metrics`, `/v1/logs` — NO `TraceService` or `/v1/traces`.
- `go.opentelemetry.io/proto/otlp/collector/trace/v1` and `go.opentelemetry.io/proto/otlp/trace/v1` are **already available** in `gateway/go.mod` (`v1.11.1`, verified with `go list`).
- `buf` is NOT installed locally, whereas `storage/clickhouse/migrations/00003_flows.sql` + `storage/writer/flows_writer.go` prove the exact repo pattern for adding a new ClickHouse signal **without touching `ingest.proto`**: dedicated JSON Kafka topic (`zenvora.flows.v1`) + dedicated writer (`FlowsWriter` / `ClickHouseFlowInserter`).
- `storage/embed.go:7-8` embeds `all:clickhouse/migrations` so adding `00004_otel_traces.sql` automatically integrates with `go run ./cmd/migrate up`.
- `api/app/routers/logs.py:24,87` uses `Depends(get_telemetry_storage)` backed by `ClickHouseTelemetryStorage` (`api/app/storage.py:270,842`). Note: `api/app/routers/flows.py:46` references `request.app.state.clickhouse`, which `api/app/main.py` never initializes — **do not copy `flows.py` for DB access**.
- `ui/package.json:6-8` already uses `"workspaces": ["packages/*"]`. `ui/packages/design-system/src/primitives/Icon.tsx:3-29` lists valid `IconName` values (`metrics`, `hosts`, `logs`, `alerts`, `incidents`, `topology`, `admin`, `search`, etc. — no `traces` icon yet, so reuse `'topology'` or `'metrics'` or add a minimal `'traces'` SVG path).

**Target design:**
1. **ClickHouse migration (`storage/clickhouse/migrations/00004_otel_traces.sql`):**
   ```sql
   -- +goose NO TRANSACTION
   -- +goose Up
   CREATE TABLE IF NOT EXISTS otel_traces
   (
       tenant_id        UUID,
       trace_id         String,
       span_id          String,
       parent_span_id   String,
       service_name     LowCardinality(String),
       span_name        String,
       span_kind        LowCardinality(String),
       start_time       DateTime64(9, 'UTC') CODEC(Delta(8), ZSTD(1)),
       end_time         DateTime64(9, 'UTC') CODEC(Delta(8), ZSTD(1)),
       duration_ns      UInt64 CODEC(T64, ZSTD(1)),
       status_code      LowCardinality(String),
       status_message   String CODEC(ZSTD(1)),
       resource_attrs   Map(String, String) CODEC(ZSTD(1)),
       span_attrs       Map(String, String) CODEC(ZSTD(1)),
       events_json      String CODEC(ZSTD(1))
   )
   ENGINE = MergeTree()
   PARTITION BY toYYYYMMDD(start_time)
   ORDER BY (tenant_id, service_name, toStartOfHour(start_time), trace_id, start_time)
   TTL toDateTime(start_time) + INTERVAL 7 DAY DELETE;

   -- +goose Down
   DROP TABLE IF EXISTS otel_traces;
   ```
   - Matches `00001..00003` conventions (`-- +goose NO TRANSACTION`, `UUID tenant_id`, `7 DAY` TTL matching `00003_flows.sql:29`, `ZSTD(1)` compression).
   - Add an optional `INDEX idx_trace_id trace_id TYPE bloom_filter(0.01) GRANULARITY 1` so waterfall lookups by `trace_id` avoid scanning unrelated hours within a tenant partition.
2. **Writer & `SpanRecord` (`storage/writer/traces_writer.go`):**
   - Mirror `storage/writer/flows_writer.go` verbatim: `SpanRecord`, `TraceBatchInserter`, `ClickHouseTraceInserter`, `TracesWriter`, plus `traces_writer_test.go`.
   - Enforce `const MaxSpanPayloadBytes = 1 << 20` (`1 MiB` cap per span's combined `resource_attrs` + `span_attrs` + `events_json`, truncating/dropping oversized attributes/events cleanly with a counter/warning rather than rejecting the whole batch, or rejecting oversized spans — recommend truncating `events_json` / capping attr values + hard `1 MiB` per-span check per `D-17`).
   - Kafka topic constant: `TopicTraces = "zenvora.traces.v1"` (`gateway/internal/sink/sink.go`).
   - **Important:** Do NOT use `uuid.Nil` silently on bad `tenant_id` (unlike `flows_writer.go:69`!). Reject invalid `tenant_id` UUIDs explicitly (`return fmt.Errorf("invalid tenant_id ...")`), matching `writer.go:259-262`.
   - Wire `TracesSink` (`PublishSpans(ctx, []writer.SpanRecord) error`) onto `KafkaSink` (produces JSON records keyed by `tenant_id:trace_id` to `zenvora.traces.v1`) and `LiteSink` (calls `TracesWriter.WriteSpans` directly). In `storage/cmd/writer/main.go`, add `zenvora.traces.v1` to default topics (and `deploy/helm/zenvora/values.yaml:44`), decode JSON `writer.SpanRecord`, flush via `TracesWriter`, and only commit offsets after ClickHouse insert succeeds!
   - Also keep `TapSink` passing `PublishSpans` through to `inner` without spamming metric SSE subscribers.
3. **Gateway OTLP TraceService (`gateway/internal/otlp/server.go` or `traces.go`):**
   - Add `TracesService() tracev1.TraceServiceServer` and register in `gateway/cmd/gateway/main.go` alongside `MetricsService` and `LogsService`.
   - Mount `mux.HandleFunc("/v1/traces", s.HandleTracesHTTP)` in `RegisterHTTP` (`otlp/server.go:70`).
   - Re-use existing `authenticateAndReadHTTP` (`otlp/server.go:163`) so `GW-02` `16 MiB` body-size limit (`413`) and per-tenant `budget.Limiter` (`429` / `ResourceExhausted`) apply automatically to traces too!
   - Derive `tenant_id` strictly from `id.TenantID` — strip/ignore any `tenant.id` resource/span attribute (`otlp/server.go:451,465`).
   - Hex-encode `TraceId` (`16` bytes → `32` hex chars) and `SpanId` / `ParentSpanId` (`8` bytes → `16` hex chars); skip spans with empty `trace_id` or `span_id`.
   - Cap serialized `resource_attrs` + `span_attrs` + `events_json` at `1 MiB` per span (`D-17`).
4. **FastAPI `/api/v1/traces` (`api/app/routers/traces.py`):**
   - Register in `api/app/main.py` (`app.include_router(traces_router.router)`).
   - Add `"traces:read"` to `_VIEWER_PERMISSIONS` in `api/app/rbac.py:14-39` (inherited by `operator`, `auditor`, `admin`).
   - Endpoints:
     - `GET /api/v1/traces` — paginated list of root/summary traces filtered by `tenant_id = auth.tenant_id`, optional `service_name`, `status_code`, `min_duration_ms`, `window` (`15m|1h|6h|24h`), `limit` (`1..200`, default `50`), `offset` (`>= 0`).
     - `GET /api/v1/traces/{trace_id}` — full ordered span list (waterfall) for a single `trace_id`, validating `^[0-9a-fA-F]{16,32}$` and strictly scoping `WHERE tenant_id = %(tenant_id)s AND trace_id = %(trace_id)s`. Returns `404` when empty (never leaks cross-tenant existence).
   - Storage integration: extend `ClickHouseTelemetryStorage` (`api/app/storage.py:270`) with `list_traces` and `get_trace_spans` (using parameterized `%(tenant_id)s` queries), injected via `Depends(get_telemetry_storage)` — matching `logs.py:87`. Also follow `logs.py` discipline if `events_json`/`span_attrs` might carry PII? (At minimum, note in security review whether PII masking applies or is deferred for v1 trace attrs.)
5. **UI Minimal Read-Only Trace Viewer (`D-17`):**
   - **Recommended placement:** `ui/packages/mfe-traces/` (new workspace auto-discovered by `"workspaces": ["packages/*"]` in `ui/package.json:6-8`), mirroring `ui/packages/mfe-logs/` structure:
     - `package.json` (`@zenvora/mfe-traces`)
     - `src/index.ts` (export `TraceExplorerView`, `fetchTraces`, `fetchTraceById`)
     - `src/tracesApi.ts` (typed calls to `GET /api/v1/traces` and `GET /api/v1/traces/:traceId`)
     - `src/TraceWaterfall.tsx` (CSS percentage-bar waterfall using `start_time`/`duration_ns` relative to trace min/max, indented by `parent_span_id` depth — zero new chart libs needed!)
     - `src/TraceExplorerView.tsx` (service/status/window filters + paginated trace table + click row to open waterfall drawer/panel)
     - `src/traces.stylex.ts`
     - `src/TraceExplorerView.test.tsx` (Vitest + RTL)
   - Register lazy route `/traces` in `ui/packages/shell/src/router/AppRouter.tsx`, nav item in `ui/packages/shell/src/layout/AppShell.tsx:105` (using existing `IconName` `'topology'` or adding `'traces'`), and i18n keys in **both** `ui/packages/shell/src/i18n/en.json` and `es.json` (run `npm --prefix ui run lint` to verify `lint-i18n-content.mjs`!).

### 5. Scale Harness & Sizing (`SCALE-10..17`)

**Current state (verified):**
- `tests/load/main.go` (630 lines) already implements:
  - `BuildHostIdentities(numHosts, tenants)` (`main.go:41`)
  - `BuildMetricBatchEnvelope(tenantID, hostID, sampleCount, ts)` (`main.go:56`) — currently emits only 1 metric (`system.cpu.utilization`) with 8 `core` values (`main.go:61-66`).
  - `ComputeMetricsRate`, `CheckScaleSLO`, `ComputeLatencyPercentiles`, `ComputeDropRate`, `CheckSoakSLO` (`main.go:82-140`).
  - `latencyReservoir` (`main.go:142-176`, reservoir size `10_000`).
  - `caSigner` (`main.go:178-257`) generating per-host ECDSA P-256 SPIFFE mTLS certs.
  - `runPhase` (burst mode) and `runSoak` (duration mode, `--duration`, `--target-rps`, `--max-drop-rate`).
  - `queryClickHouseCount` (`main.go:259-275`).
- `tests/load/load_test.go` (115 lines) covers unit tests for host identities, batch builder, rate/SLO, percentiles, drop rate, soak SLO.
- Note: `tests/load/main.go:536-539` generates 2 random tenant UUIDs per run, which works cleanly with mTLS SPIFFE SANs but for concurrent PromQL benchmarking against `/api/v1/query` & `/api/v1/query_range` (`api/app/routers/promql.py:167-243`), the query runner needs an API Bearer token (`--api-url`, `--api-token`, or `--tenant-id` aligned with seeded tenant `00000000-0000-0000-0000-000000000001`).

**Extensions needed (`D-18`, `D-19`):**
1. **Series churn mode (`--series-target`, `--churn-interval`):**
   - Generate deterministic rotating series keys across `numHosts` × metric names × ephemeral label values (e.g., `pod_id` / `rev`) to reach `1,000,000+` active series in `metrics_series` and trigger `ReplacingMergeTree` / `BatchWriter.seenSeries` cache turnover (`maxSeenSeriesEntries = 100_000` at `storage/writer/writer.go:17`!).
   - Track active distinct series count emitted.
2. **Stage-by-stage bottleneck profiler (`--profile-stages`, `--gateway-metrics-url`, `--writer-metrics-url`, `--ch-dsn`):**
   - Sample periodically (every `10s`) and emit a JSON summary line/report:
     - Stage 1 (loadgen → gateway): accepted RPS, drop rate, RPC `p50/p95/p99`
     - Stage 2 (gateway `:8081/metrics`): `zenvora_pipeline_gateway_ingest_requests_total`, `rate_limited_total`, `budget_rejections_total`, `sink_errors_total`, `inflight_requests`
     - Stage 3 (writer `:8083/metrics`): `zenvora_pipeline_writer_batch_rows_total`, `insert_errors_total`, `kafka_fetch_errors_total`, `last_batch_timestamp_seconds`
     - Stage 4 (ClickHouse `system.parts` / `metrics_samples`): delta row count, active parts count, ingest-to-query lag (`now() - max(timestamp)`).
   - Helper: `CheckIngestToQueryLag(lag, maxLag)` (`<= 5s` p99 gate per `D-19`).
3. **Concurrent PromQL / dashboard query runner (`--query-concurrency`, `--api-url`, `--api-token`, `--promql-p95-max`):**
   - Concurrently hit `GET /api/v1/query` (`promql.py:167`) and `GET /api/v1/query_range` (`promql.py:200`) with a realistic mix of instant & 1h-range dashboard queries while ingest load runs.
   - Track latencies in a separate `latencyReservoir` and assert `p95 < 1s` (`CheckQuerySLO`).
4. **Linux & Windows runnable scripts:**
   - `scripts/run-scale-benchmark.sh` (profiles: `smoke`, `1h-500k`, `24h-soak`, `churn-1m`) — checks prerequisites, optionally snapshots RSS (`ps`/cgroup) and Kafka lag, runs `tests/load`, outputs timestamped JSON + markdown report into `ai-workspace/scale-reports/`.
   - `scripts/run-scale-benchmark.ps1` — scaled-down Windows smoke runner (`smoke` profile only; clearly prints that `500k/s 1h` and `24h` soak require dedicated Linux benchmark hardware).
   - Validate `.sh` with `bash -n`.
5. **`docs/sizing.md` (`D-19`):**
   - Three tiers: `Small/Lite` (`<= 250` hosts), `Medium` (`2,500` hosts, `~125k metrics/sec`), `Target Enterprise` (`10,000` hosts, `500k metrics/sec`).
   - Explicit SLO table: `sent == stored`, `p99` ingest-to-query `<= 5s`, PromQL/dashboard `p95 < 1s`, zero RSS/lag drift over `24h`, CPU/RAM/disk/Kafka partitions/gateway profile pod counts/ClickHouse shards.
   - Every unmeasured target-hardware cell explicitly labeled `ESTIMATED` or `PENDING_RUN` (zero invented benchmark numbers!). Include the exact command to turn `PENDING_RUN` into `VERIFIED`.

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| OTLP Trace protobuf types & gRPC service stubs | Custom trace `.proto` / manual wire decoding | `go.opentelemetry.io/proto/otlp/collector/trace/v1` & `otlp/trace/v1` (already in `gateway/go.mod`) | Standard OTLP wire format, zero deps, already cached locally. |
| Per-tenant rate & in-flight limiter | New mutex map in `ingest/server.go` or `live/hub.go` | Extend `gateway/internal/budget/limiter.go` (bounded LRU, idempotent release, fail-closed empty tenant) | Reuses tested primitive (`limiter_test.go`). |
| Kafka-free `lite` trace persistence | Separate HTTP endpoint or temp DB | `LiteSink` + `storage/writer.TracesWriter` mirroring `flows_writer.go` | Single `SpanRecord` contract across `standard` and `lite`. |
| ClickHouse SQL migration runner | Ad-hoc `CREATE TABLE` at startup | `storage/clickhouse/migrations/00004_otel_traces.sql` (embedded via `storage/embed.go:7-8`) | Versioned, reversible Goose migration matching `00001..00003`. |
| Frontend trace waterfall visualization | Importing D3 / new Gantt dependency | Simple flexbox/CSS percentage bars in `TraceWaterfall.tsx` | Zero new npm deps; fast and accessible for read-only v1. |
| Valkey Pub/Sub client library | Adding `go-redis` / `valkey-go` to `gateway/go.mod` | Minimal ~180 LOC stdlib RESP2 helper (`PING`, `PUBLISH`, `PSUBSCRIBE`, optional `AUTH`) with `64 KiB` frame cap | Repo has no Redis client in `gateway/go.mod`; avoids offline package install & new transitive deps. |

## Common Pitfalls

### Pitfall 1: `api/app/routers/metrics.py` silently drops `event: gap` and `event: reconnect`
- **What goes wrong:** `live.Hub` emits `event: gap` (`D-12`) and `event: reconnect` (`D-14`), and direct callers see them, but UI clients connecting via `/api/v1/metrics/stream?source=gateway` never receive them because `api/app/routers/metrics.py:91` filters `if data_lines and event_name == "sample":`.
- **How to avoid:** Update `_relay_gateway_live_stream` to forward `gap` and `reconnect`, closing the relay cleanly on `reconnect`. Add a unit test in `api/tests/`.

### Pitfall 2: Copying `api/app/routers/flows.py`'s `request.app.state.clickhouse`
- **What goes wrong:** `flows.py:46` reads `getattr(request.app.state, "clickhouse", None)`, which `api/app/main.py` never sets — meaning `GET /api/v1/traces` would always return empty lists in production!
- **How to avoid:** Follow `api/app/routers/logs.py:24,87` (`storage: TelemetryStorage = Depends(get_telemetry_storage)`) and add `list_traces` / `get_trace_spans` methods on `ClickHouseTelemetryStorage`.

### Pitfall 3: Helm `gateway.yaml` missing health port `8081` & `ZENVORA_HEALTH_LISTEN`
- **What goes wrong:** `values.yaml:147` defines `healthPort: 8081`, but `gateway.yaml:34-43` never exposes port `8081`, so switching probes to `:8081` `/readyz` without adding the containerPort and env var causes `CrashLoopBackOff` / probe connection refused!
- **How to avoid:** Expose `containerPort: {{ .Values.gateway.service.healthPort }}` (`name: health`) and `ZENVORA_HEALTH_LISTEN: ":8081"` on both combined and split gateway Deployments. Also keep `health` port on Services so Prometheus scraping works.

### Pitfall 4: `send on closed channel` panic in `live.Hub` overflow disconnect
- **What goes wrong:** If `PublishEnvelope` closes `sub.ch` when `consecDrops >= 100`, another concurrent publisher goroutine passing the `RLock` snapshot can send on the closed `sub.ch` and panic the gateway!
- **How to avoid:** Never close `sub.ch` from publishers. Keep a separate `overflowCh chan struct{}` closed once via `sync.Once` (`sub.triggerOverflow()`); the SSE handler selects on `<-sub.overflowCh`.

### Pitfall 5: Stale positive auth cache after token revocation
- **What goes wrong:** Calling `dualAuth.AuthenticateHTTP(r)` on the `5 min` SSE re-check ticker hits the 60s–300s LRU cache (`bearer.go:231`) and keeps revoked tokens connected!
- **How to avoid:** Add `AuthenticateHTTPNoCache(r)` bypassing `lookupCache`, and evict the token hash from `a.cache` whenever Postgres returns invalid/expired/error. Also guard the DB call with a `5s` timeout context so a stalled Postgres never leaks SSE goroutines.

### Pitfall 6: `BatchWriter.seenSeries` thrash under `1M+` series churn
- **What goes wrong:** `storage/writer/writer.go:17,404-406` caps `seenSeries` at `100_000` entries and calls `clear(w.seenSeries)` on overflow — under `1M+` active series churn, this causes repeated `metrics_series` re-inserts and `ReplacingMergeTree` merge amplification!
- **How to avoid:** Surface this explicitly in the `SCALE-10..17` bottleneck profiler (watch `metrics_series` insert rate & `system.parts` count) and document the tuning note in `docs/sizing.md` (don't hide it!).

### Pitfall 7: `i18n` lint checks `en.json` for banned strings (`TODO`, `FIXME`, `undefined`, etc.)
- **What goes wrong:** `npm --prefix ui run lint` executes `ui/scripts/lint-i18n-content.mjs`, failing on empty strings or banned substrings in `en.json`.
- **How to avoid:** Populate clean user-facing labels in both `en.json` and `es.json` and run `npm --prefix ui run lint`.

### Pitfall 8: `go test -race` unavailable on Windows without 64-bit CGO gcc
- **What goes wrong:** Per `scripts/test-all.ps1:5`, `go test -race` requires 64-bit CGO gcc and runs in Linux CI.
- **How to avoid:** Write `hub_test.go` (especially the `550`-client test) strictly race-safe using atomics/channels/mutexes, run `go test ./...` locally on Windows, and document `go test -race ./...` as a Linux CI check.

### Pitfall 9: Silent `uuid.Nil` fallback on invalid `tenant_id` in writer
- **What goes wrong:** `storage/writer/flows_writer.go:67-70` coerces invalid UUIDs to `uuid.Nil` instead of failing closed.
- **How to avoid:** In `storage/writer/traces_writer.go`, reject invalid `tenant_id` UUIDs explicitly (`return fmt.Errorf("invalid tenant_id %q: %w", ...)`) matching `storage/writer/writer.go:259-262`.

### Pitfall 10: Local `helm` absent — don't skip template validation silently
- **What goes wrong:** `helm` is not installed locally on Windows; skipping lint risks Jinja/Go-template syntax errors in `splitProfiles` loops.
- **How to avoid:** `scripts/verify-helm-smoke.sh:51-58` already falls back to `podman run --rm ... docker.io/alpine/helm:latest` (or `docker`). Test Helm rendering via container if available, or explicitly report skipped with exact blocker output!

## Code Examples

### Zero-Dep `budget.RejectReason` + Agent Limiter Separation
```go
// gateway/internal/budget/limiter.go
type RejectReason string

const (
    ReasonNone      RejectReason = ""
    ReasonRPS       RejectReason = "rps"
    ReasonInFlight  RejectReason = "inflight"
    ReasonCPUBudget RejectReason = "cpu_budget"
    ReasonBodySize  RejectReason = "body_size"
)
```

### Bounded `(profile, reason)` Metrics Matrix (No `tenant_id` Label)
```go
// gateway/cmd/gateway/metrics.go
// Export only finite enum pairs (6 profiles x 4 reasons = 24 series).
// Never emit tenant_id in Prometheus labels.
// Example line:
// zenvora_pipeline_gateway_budget_rejections_total{profile="json",reason="cpu_budget"} 0
```

### Safe `live.Hub` Overflow Signal (Avoids Send-on-Closed-Channel Panic)
```go
// gateway/internal/live/hub.go
type subscriber struct {
    tenantID     string
    hostID       string
    metricName   string
    ch           chan SampleEvent // bounded (default 64); never closed by publisher
    overflowCh   chan struct{}    // closed once via overflowOnce on sustained overflow
    overflowOnce sync.Once
    pendingDrops atomic.Uint64
    consecDrops  atomic.Uint64
}
```

### `DualAuthenticator` Cache-Bypass Re-Check
```go
// gateway/internal/auth/bearer.go
func (a *DualAuthenticator) AuthenticateHTTPNoCache(r *http.Request) (Identity, error) {
    // 1. mTLS SPIFFE SAN check (unchanged from AuthenticateHTTP)
    // 2. Bearer token check calling verifyBearer(r.Context(), token, true)
    //    - Skips lookupCache
    //    - On !ok / expired / error: deletes tokenHash from cache and fails closed
}
```

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|------------|------------|-----------|---------|----------|
| `go` | `gateway/`, `storage/`, `tests/load/` | ✓ | `go1.26.1 windows/amd64` | — |
| `node` / `npm` | `ui/` (`vitest`, `tsc`, `lint`) | ✓ | `node v24.22.1`, `npm 11.19.1` | — |
| `python` (API venv) | `api/` (`pytest`, `ruff`) | ✓ | `Python 3.11.9` (`api\.venv\Scripts\python.exe`) | — |
| `ruff` | Python lint | ✓ | `api\.venv\Scripts\ruff.exe` | — |
| `pytest` | Python tests | ✓ | `api\.venv\Scripts\pytest.exe` | — |
| `vitest` | UI tests | ✓ | `ui\node_modules\.bin\vitest.cmd` | — |
| `podman` / `docker` | Local Compose stack / Helm container lint | ✓ | Both installed | — |
| `bash` | `.sh` syntax check (`bash -n`) | ✓ | `C:\windows\system32\bash.exe` & `C:\Program Files\Git\bin\bash.exe` | Prefer Git Bash for `bash -n` on Windows |
| `helm` | Chart lint & template | ✗ | — | Container fallback in `scripts/verify-helm-smoke.sh:56` (`docker.io/alpine/helm:latest` via `podman`/`docker`) |
| `buf` | Proto codegen | ✗ | — | **Not needed** — mirror `flows_writer.go` (`zenvora.traces.v1` JSON topic) |
| Dedicated multi-node Linux benchmark host | `500k/s 1h` & `24h` soak execution | ✗ | — | Local scaled-down smoke proof; mark target-hardware runs `PENDING_RUN` (`D-18`, `D-19`) |

## Validation Architecture

### Test Framework
| Property | Value |
|----------|-------|
| Go unit/integration | `go test` (`go1.26.1 windows/amd64`; `-race` in Linux CI per `scripts/test-all.ps1:5`) |
| Python unit/API | `api\.venv\Scripts\python.exe -m pytest` (`Python 3.11.9`) + `api\.venv\Scripts\ruff.exe check` |
| UI unit/lint | `npm --prefix ui test` (`vitest ^5.1.2`) + `npm --prefix ui run lint` (`tsc --noEmit && lint-i18n-content.mjs`) |
| Config file | `scripts/test-all.ps1` (unified runner) |
| Quick run command | `Push-Location gateway; go test ./...; Pop-Location` |
| Full suite command | `powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1` |

### Phase Requirements → Test Map
| Req ID | Behavior | Test Type | Automated Command | File Exists? |
|--------|----------|-----------|-------------------|-------------|
| GW-01 | 6 profiles + deprecated `ingest` alias, per-profile listen overrides, minimal init, mux isolation, Valkey RESP2 relay encode/decode/fallback/cap | unit | `Push-Location gateway; go test -v ./cmd/gateway/... ./internal/live/...; Pop-Location` | ✅ extend `listeners_test.go`, new `valkey_test.go` |
| GW-01 | Helm `splitProfiles=true` (`standard`/`openshift`) & `false` (`lite`) render valid manifests with `:8081` `/readyz` & `/healthz` | smoke / CI | `C:\Program Files\Git\bin\bash.exe scripts/verify-helm-smoke.sh --mode lint` (uses container `helm`) | ✅ existing script (requires container image pull / CI if offline) |
| GW-02 | Agent mTLS gRPC `budget.Limiter` (`ResourceExhausted`), `jsoningest` CPU-ms bucket (`429`), uniform `16 MiB` body-size caps (`413`), `(profile, reason)` `/metrics` with zero `tenant_id` | unit | `Push-Location gateway; go test -v ./internal/budget/... ./internal/ingest/... ./internal/otlp/... ./internal/promwrite/... ./internal/jsoningest/... ./cmd/gateway/...; Pop-Location` | ✅ extend existing `*_test.go` files |
| GW-03 | `tenantID`-indexed fan-out, `64` buffer, `event: gap`, `100` consec drops disconnect, `100`/`2000` caps, `5m` cache-bypass auth re-check, `30m` max lifetime, `550`-client heap/goroutine leak test | integration | `Push-Location gateway; go test -v ./internal/auth/... ./internal/live/...; Pop-Location` (and `-race` in Linux CI) | ✅ extend `bearer_test.go`, `hub_test.go` |
| GW-03 | API SSE proxy forwards `gap` and `reconnect` events | unit | `$env:PYTHONPATH=".;api"; api\.venv\Scripts\python.exe -m pytest api/tests/test_api.py -k stream -q` | ❌ Wave 0: add SSE relay test for `gap`/`reconnect` |
| GW-04 | OTLP gRPC/HTTP traces, `1 MiB` attr/event cap, `tenant_id` spoofing rejection, `TracesWriter` invalid-tenant rejection & Kafka routing | unit | `Push-Location storage; go test -short -v ./writer/... ./cmd/writer/...; Pop-Location; Push-Location gateway; go test -v ./internal/otlp/... ./internal/sink/...; Pop-Location` | ❌ Wave 0: new `traces_writer_test.go`, extend `otlp/server_test.go`, `sink_test.go` |
| GW-04 | FastAPI `/api/v1/traces` list + waterfall, tenant isolation (`404` cross-tenant), RBAC `traces:read` | unit | `$env:PYTHONPATH=".;api"; api\.venv\Scripts\python.exe -m pytest api/tests/test_traces_api.py -q` | ❌ Wave 0: new `api/tests/test_traces_api.py` |
| GW-04 | Minimal read-only Trace viewer list + waterfall rendering | unit | `npm --prefix ui test -- TraceExplorerView; npm --prefix ui run lint` | ❌ Wave 0: new `TraceExplorerView.test.tsx` |
| SCALE-10..17 | Series churn generator, stage profiler math, PromQL SLO check, syntax check of `.sh` scripts | unit + syntax | `Push-Location tests; go test -short -v ./load/...; Pop-Location; & "C:\Program Files\Git\bin\bash.exe" -n scripts/run-scale-benchmark.sh` | ✅ extend `tests/load/load_test.go` |
| SCALE-10..17 | Full `500k metrics/sec` `1h` + `24h` soak + `1M+` series churn + live PromQL `p95 < 1s` | manual-only (target hardware) | `bash scripts/run-scale-benchmark.sh --profile 1h-500k` / `24h-soak` | Tracked honestly as `PENDING_RUN` in `docs/sizing.md` (`D-18`, `D-19`) |

### Sampling Rate
- **Per task commit:** Package-scoped `go test` / `pytest` / `vitest` command from the table above.
- **Per wave merge:** Full Go (`gateway`, `storage`, `tests -short`), Python (`pytest` + `ruff`), UI (`vitest` + `lint`).
- **Phase gate:** All unit/integration tests green locally + `scripts/run-scale-benchmark.ps1 -Profile smoke` documented (or explicitly skipped if compose stack is stopped) + `PENDING_RUN` gates listed honestly in `docs/sizing.md`.

### Wave 0 Gaps
- [ ] `storage/writer/traces_writer_test.go` — covers `SpanRecord` insertion, `1 MiB` cap, invalid `tenant_id` rejection.
- [ ] `api/tests/test_traces_api.py` — covers `/api/v1/traces` list, waterfall lookup, cross-tenant `404`, invalid `trace_id` `400/422`, RBAC `traces:read`.
- [ ] `ui/packages/mfe-traces/src/TraceExplorerView.test.tsx` — covers trace list + waterfall rendering & empty/error states.
- [ ] SSE proxy `gap`/`reconnect` forwarding test in `api/tests/`.
- [ ] `gateway/internal/live/valkey_test.go` — mock TCP RESP2 server testing `PUBLISH`, `PSUBSCRIBE`, `64 KiB` frame cap, tenant channel verification, and reconnect.

## Security Domain

### Applicable ASVS Categories
| ASVS Category | Applies | Standard Control |
|---------------|---------|-----------------|
| V2 Authentication | Yes | `[HUMAN REVIEW]` `DualAuthenticator.AuthenticateHTTPNoCache` on SSE `5 min` re-check; evict revoked tokens from cache; fail closed on `ErrUnauthenticated` and `ErrAuthBackend`. |
| V3 Session Management | Yes | `[HUMAN REVIEW]` Hard `30 min` max SSE lifetime emitting `event: reconnect` forcing fresh auth handshake. |
| V4 Access Control | Yes | `tenant_id` strictly bound on Valkey channels (`zenvora:live:samples:<tenant_id>` + payload check), `otel_traces` table, `/api/v1/traces` (`require_permission("traces:read")`), and `live.Hub` `byTenant` index (zero wildcard tenant subscriber). |
| V5 Input Validation | Yes | Uniform `16 MiB` HTTP body-size limits (`413`), `1 MiB` span attr/event cap, `64 KiB` Valkey frame cap, strict `trace_id` hex regex, invalid `tenant_id` UUID rejection in `TracesWriter`. |
| V6 Cryptography | No (existing) | Reuses existing `crypto/subtle.ConstantTimeCompare` (`hub.go:162`), mTLS SPIFFE SAN (`mtls.go:22`), SHA-256 token hashing (`bearer.go:227`). |

### Known Threat Patterns for This Stack
| Pattern | STRIDE | Standard Mitigation |
|---------|--------|---------------------|
| Cross-tenant SSE leak via Valkey relay or wildcard subscriber | Information Disclosure | Channel prefix `zenvora:live:samples:<tenant_id>` + verify JSON `tenant_id` matches channel suffix + require non-empty `sub.tenantID`. |
| Revoked Bearer token retaining SSE stream indefinitely | Elevation of Privilege | `[HUMAN REVIEW]` `5 min` cache-bypassing re-check (`AuthenticateHTTPNoCache`) + `30 min` hard stream cap + `5s` DB timeout failing closed. |
| Noisy tenant starving other tenants' agents or SSE pods | Denial of Service | Separate higher-default agent `budget.Limiter`, `jsoningest` CPU-ms bucket, `16 MiB` HTTP body caps, `100`/tenant & `2,000`/global SSE caps, `100` consecutive-drop disconnect. |
| Prometheus metric cardinality explosion from budget rejections | Denial of Service | Finite `(profile, reason)` matrix (`24` series max); **never** emit `tenant_id` in `/metrics` labels. |
| OTLP trace `tenant.id` attribute spoofing | Spoofing / Tampering | Ignore `tenant.id` attribute in `attributesToMap` / `mergeLabels`; bind `SpanRecord.TenantID` strictly from `id.TenantID`. |
| Unbounded OTLP span attributes/events OOMing writer/ClickHouse | Denial of Service | `16 MiB` HTTP body cap + `1 MiB` per-span attr/event cap before Kafka publish and before ClickHouse insert. |
| Oversized/malformed Valkey frame OOMing `live` pod | Denial of Service | Bound RESP2 reader line/bulk size to `64 KiB`; drop oversized frames and reconnect cleanly. |

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | `docker.io/alpine/helm:latest` can be pulled/used on Linux CI (or local container runtime) for `verify-helm-smoke.sh --mode lint` | Environment Availability | Medium — if offline/air-gapped without cached image, Helm templates must be reviewed manually until CI runs. |
| A2 | Target `Standard` / `Medium` / `Target Enterprise` sizing numbers in `docs/sizing.md` are architectural estimates until benchmarked on dedicated Linux hardware | Scale Harness & Sizing | Low — mitigated by `D-19` labeling every unmeasured cell `ESTIMATED` or `PENDING_RUN`. |
| A3 | Default `budget.AgentFromEnv()` values (`1000` RPS, `2000` burst, `128` max inflight) are sufficient not to throttle healthy multi-agent NAT/proxy tenants | GW-02 | Low — env-configurable via `ZENVORA_AGENT_TENANT_*`. |

## Open Questions (RESOLVED)

1. **Trace PII masking (`GW-04`) — RESOLVED (`19a-06-PLAN.md` Task 1):** `api/app/routers/traces.py` applies `ai.llm.pii.mask_pii` to `status_message`, `span_attrs` string values, and `events_json` string values (parsing JSON safely with a raw-string `mask_pii` fallback on malformed JSON), tested across all three fields in `api/tests/test_traces_api.py`.
2. **Valkey relay in `docker-compose` — RESOLVED (`19a-01-PLAN.md` Task 2 & Task 3):** `deploy/compose/compose.yml` stays untouched in combined `all` mode (in-process `live.TapSink` fallback per `D-03`/`D-05`); the zero-dep RESP2 Valkey Pub/Sub relay is verified via mock TCP server tests in `gateway/internal/live/valkey_test.go` (plus `RelayTapSink.PublishSpans` passthrough in `19a-04-PLAN.md` Task 1).
3. **Kafka topic creation in Strimzi/production — RESOLVED (`19a-04-PLAN.md` Task 1):** `zenvora.traces.v1` is added together in `deploy/helm/zenvora/values.yaml:44`, `storage/cmd/writer/main.go:39` (with flush/metric updates at lines `157`, `177-179`, `220`), and `gateway/internal/sink/sink.go` (`TopicTraces`).

## Sources

### Primary (HIGH confidence — verified directly on disk / via CLI this session)
- `AGENTS.md`, `.planning/phases/19a-scale-gateway-design/19a-CONTEXT.md`, `.planning/ROADMAP.md:192-203`, `.planning/config.json`
- `gateway/go.mod:1-57`, `storage/go.mod:1-20`, `ui/package.json:1-47`
- `gateway/cmd/gateway/listeners.go:1-168`, `main.go:1-298`, `metrics.go:1-208`, `listeners_test.go:1-240`
- `gateway/internal/budget/limiter.go:1-216`, `limiter_test.go:1-266`
- `gateway/internal/ingest/server.go:1-92`, `server_test.go:1-197`
- `gateway/internal/otlp/server.go:1-531`, `server_test.go:1-100`
- `gateway/internal/promwrite/handler.go:1-375`, `handler_test.go:1-45`
- `gateway/internal/jsoningest/handler.go:1-179`, `store.go:1-146`, `handler_test.go:1-45`
- `gateway/internal/live/hub.go:1-251`, `hub_test.go:1-166`
- `gateway/internal/auth/bearer.go:1-327`, `mtls.go:1-86`
- `gateway/internal/sink/sink.go:1-167`
- `mapper/engine.go:1-411`
- `storage/embed.go:1-12`, `storage/clickhouse/migrations/00001_init_telemetry.sql`, `00002_logs_events.sql`, `00003_flows.sql`, `storage/clickhouse/schema_test.go`
- `storage/writer/writer.go:1-448`, `flows_writer.go:1-133`, `storage/cmd/writer/main.go:1-230`, `metrics.go:1-100`
- `deploy/helm/zenvora/Chart.yaml`, `values.yaml`, `values-lite.yaml`, `values-openshift.yaml`, `templates/gateway.yaml`, `templates/storage-writer.yaml`, `templates/valkey.yaml`, `templates/_helpers.tpl`
- `deploy/compose/compose.yml`
- `api/app/main.py:1-186`, `config.py:1-122`, `rbac.py:1-145`, `storage.py:1-120,230,270,842`, `routers/logs.py:1-300`, `routers/flows.py:1-120`, `routers/metrics.py:55-120`, `routers/promql.py:1-260`
- `ui/packages/shell/src/router/AppRouter.tsx:1-463`, `layout/AppShell.tsx:1-160`, `store/store.ts:1-35`, `i18n/en.json:1-90`, `i18n/es.json:1-45`, `scripts/lint-i18n-content.mjs:1-57`, `packages/mfe-logs/package.json`, `packages/mfe-logs/src/index.ts`, `packages/design-system/src/primitives/Icon.tsx:1-45`
- `tests/load/main.go:1-630`, `tests/load/load_test.go:1-115`
- `scripts/test-all.ps1`, `scripts/verify-helm-smoke.sh`, `scripts/verify-phase3-scale.ps1`
- Local tool probes: `go1.26.1 windows/amd64`, `node v24.22.1`, `npm 11.19.1`, `Python 3.11.9`, `go list go.opentelemetry.io/proto/otlp/collector/trace/v1` & `trace/v1`, `git rev-parse --short HEAD` (`ad2a0f7`).

## Metadata

**Confidence breakdown:**
- Standard stack: HIGH — zero new dependencies; every package/module verified on disk and via `go list`.
- Architecture: HIGH — all integration points, cross-subsystem gaps (`metrics.py:91`, `flows.py:46`, `gateway.yaml` port `8081`), and repo conventions verified verbatim.
- Pitfalls: HIGH — grounded directly in inspected code and local toolchain absence (`helm`, `buf`, `-race`).

**Research date:** 2026-12-20
**Valid until:** 2027-01-19 (30 days for stable internal codebase contracts)

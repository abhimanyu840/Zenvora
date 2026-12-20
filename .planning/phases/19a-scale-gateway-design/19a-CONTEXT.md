# Phase 19a: Scale & Gateway Design - Context

**Gathered:** 2026-12-20
**Status:** Ready for planning

<domain>
## Phase Boundary

Deliver Phase 19a (Step 5a) of `v2.3 Validation, Hardening & Gap Closure`: split the gateway deployment/listener surface (`GW-01`), complete per-tenant rate/concurrency/CPU/body budgets (`GW-02`), harden live SSE fan-out with bounded backpressure, connection caps, periodic auth re-check (`[HUMAN REVIEW]`), and a 550-client test (`GW-03`), implement the minimal end-to-end OTLP trace slice (`GW-04`), and build the repeatable Linux scale/soak harness (`tests/load/` — stage profiler, 1M+ series churn, PromQL `p95 < 1s`, 1h `500k metrics/sec` + `24h` soak scripts) plus tiered `docs/sizing.md` (`SCALE-10..17`).

**Out of scope / follow-on phases:**
- Multi-node HA/DR/chaos, ClickHouse Keeper, Kafka 3-broker HA, Postgres HA, N-1/N-2 DB matrix, and PromQL conformance tests belong in Phase 19b (`HA-02..08`, `HA-10`, `PLAT-11`).
- Head/tail trace sampling, span-derived service graphs, exemplars, and trace-to-log correlation are deferred beyond Phase 19a's minimal v1 trace slice.
- Actual `500k metrics/sec` 1h + `24h` soak execution requires dedicated Linux benchmark hardware and must remain labeled `PENDING_RUN` until executed there.

</domain>

<decisions>
## Implementation Decisions

### Gateway Split & Helm Topology (`GW-01`)
- **D-01:** Expand `ZENVORA_GATEWAY_PROFILE` in `gateway/cmd/gateway/listeners.go` to 6 profiles: `all`, `agent`, `otlp`, `promwrite`, `json`, and `live` — isolating tenant CEL transforms (`json`) and high-volume Prometheus remote-write (`promwrite`) from OTLP (`otlp`), native agent mTLS (`agent`), and SSE (`live`).
- **D-02:** Keep `ZENVORA_GATEWAY_PROFILE=ingest` as a deprecated legacy alias enabling `otlp` + `promwrite` + `json` with a startup deprecation warning log so existing Phase 42 configs keep working.
- **D-03:** In `deploy/helm/zenvora/`, add `gateway.splitProfiles=true` for `standard` and `openshift` (generating separate `Deployment`, `Service`, and optional `HPA`/`PDB` values per profile: `agent`, `otlp`, `promwrite`, `json`, `live`). Keep `values-lite.yaml` and `deploy/compose/compose.yml` in single combined `all` mode for low footprint.
- **D-04:** Point Helm `readinessProbe` to `/readyz` on the Phase 18 health port (`:8081`) and `livenessProbe` to `/healthz` (`:8081`) instead of `/healthz` on `otlp-http`.
- **D-05:** Bridge live samples from split ingest pods to the `live` pod using Valkey Pub/Sub (already in Compose/Helm, zero new infrastructure), with automatic fallback to the in-process `live.TapSink` when `ZENVORA_GATEWAY_PROFILE=all` or Valkey is unset.
- **D-06:** Reuse `ZENVORA_OTLP_HTTP_LISTEN` (`:4318`) as the default HTTP listen address inside dedicated pods, with optional per-profile overrides (`ZENVORA_PROMWRITE_HTTP_LISTEN`, `ZENVORA_JSON_HTTP_LISTEN`, `ZENVORA_LIVE_HTTP_LISTEN`) for collision-free multi-process local dev.
- **D-07:** Use strict minimal dependency initialization per profile (and scope `/readyz` accordingly): `live` skips Kafka/ClickHouse sink init; `otlp` and `promwrite` skip TLS cert loading unless `ZENVORA_OTLP_TLS_ENABLED=true` and skip `profileResolver`; `json` skips TLS cert loading unless enabled.

### Per-Tenant Budgets & Caps (`GW-02`)
- **D-08:** Wire `gateway/internal/budget/limiter.go` onto native agent mTLS gRPC (`gateway/internal/ingest/server.go`) returning `codes.ResourceExhausted`, using separate higher default env overrides than HTTP ingest so noisy HTTP pushes cannot starve agent heartbeats/metrics.
- **D-09:** Add a per-tenant CPU-time/wall-time token bucket to `budget.Limiter` (e.g., `ZENVORA_TENANT_CPU_MS_PER_SEC=200`) charged with CEL transform duration in `gateway/internal/jsoningest/handler.go`; return HTTP `429` + `Retry-After` when exhausted.
- **D-10:** Standardize HTTP body-size limits to env-configurable `16 MiB` defaults across all HTTP ingest handlers (`ZENVORA_OTLP_MAX_BODY_BYTES`, `ZENVORA_JSON_MAX_BODY_BYTES`, `ZENVORA_PROMWRITE_MAX_BODY_BYTES`), lowering OTLP's current `64 MiB` hardcoded cap (`gateway/internal/otlp/server.go:32`) and returning `413 Payload Too Large`.
- **D-11:** Export bounded aggregate rejection counters on `:8081 /metrics` keyed only by `(profile, reason)` where `reason` ∈ `{rps, inflight, cpu_budget, body_size}` — **never** include `tenant_id` in Prometheus labels (consistent with Phase 18 `PLAT-10` cardinality discipline); log rate-limited `tenant_id` at throttled debug/warn level.

### Live SSE Backpressure & Auth Re-check (`GW-03` `[HUMAN REVIEW]`)
- **D-12:** Keep subscriber buffers bounded (default `64`, env-configurable) in `gateway/internal/live/hub.go`. On overflow: drop newest, track dropped count, emit an SSE `event: gap` notice on next flush, disconnect the client after sustained overflow (`100` consecutive drops), and increment `/metrics` drop/disconnect counters.
- **D-13:** Enforce both per-tenant (default `100`, `ZENVORA_LIVE_MAX_CONNS_PER_TENANT`) and global (default `2,000`, `ZENVORA_LIVE_MAX_CONNS_TOTAL`) SSE connection caps returning HTTP `429` + `Retry-After`, and index subscribers by `tenantID` for O(tenant) fan-out instead of scanning all subscribers under `RLock` (`hub.go:100-109`).
- **D-14:** `[HUMAN REVIEW]` Re-validate Bearer/mTLS auth on long-lived `/v1/live/stream` connections every `5 min` (`ZENVORA_LIVE_AUTH_RECHECK_INTERVAL`, bypassing positive auth cache) and enforce a hard max stream lifetime (`30 min`, `ZENVORA_LIVE_MAX_STREAM_DURATION`) closing cleanly with `event: reconnect` so clients re-authenticate. Fail closed on revoked/unauthorized/auth-backend failure.
- **D-15:** Add an automated Go integration test in `gateway/internal/live/hub_test.go` spawning `550` concurrent SSE clients (mix of healthy and slow/stalled readers), asserting bounded heap growth, zero goroutine leak after close, `event: gap` / sustained-overflow disconnect behavior, and auth-revocation cutoff.

### OTLP Traces (`GW-04`)
- **D-16:** Accept and store OTLP traces end-to-end instead of rejecting them — **Reversibility:** `costly` — introduces a new ClickHouse table (`otel_traces`), ingestion/writer path, API router, and UI trace viewer.
- **D-17:** Bound Phase 19a trace support to a minimal v1 slice:
  - OTLP gRPC `TraceService` + HTTP `POST /v1/traces` (subject to `GW-02` body-size & per-tenant budget caps).
  - Multi-tenant ClickHouse `otel_traces` table (`tenant_id`-scoped, `7-day` TTL, bounded `1 MiB` attributes/events cap per span batch or span payload as defined during planning).
  - FastAPI `/api/v1/traces` endpoints (paginated list + waterfall lookup by `trace_id`, enforcing `tenant_id` binding).
  - Basic read-only Trace viewer in the UI (list + waterfall).
  - Deferred: head/tail sampling, span-derived service graphs, exemplars, trace-to-log correlation.

### Scale Harness & Sizing (`SCALE-10..17`)
- **D-18:** Build a complete runnable Linux load harness in `tests/load/` covering stage-by-stage bottleneck profiling, `1M+` active series churn generation, concurrent PromQL/dashboard `p95 < 1s` query benchmarking, and `1h` `500k metrics/sec` + `24h` soak scripts. Run a scaled-down smoke proof locally; record `500k/s 1h` and `24h soak` honestly as `PENDING_RUN` target-hardware gates until executed on dedicated Linux benchmark hardware.
- **D-19:** Structure `docs/sizing.md` into three tiers — `Small/Lite` (`<= 250` hosts), `Medium` (`2,500` hosts, `~125k metrics/sec`), and `Target Enterprise` (`10,000` hosts, `500k metrics/sec`) — with explicit SLO pass/fail criteria (`sent == stored`, `p99` ingest-to-query `<= 5s`, PromQL/dashboard `p95 < 1s`, zero RSS/lag drift over `24h`), labeling every unmeasured cell `ESTIMATED` or `PENDING_RUN`.

### the agent's Discretion
- Exact Valkey Pub/Sub channel naming, serialization, and max-message-size caps for the cross-pod `live` relay (must enforce `tenant_id` scoping and stay bounded).
- Exact ClickHouse `otel_traces` sort key/codec, Kafka topic name (if using Kafka in `standard` vs direct `LiteSink` in `lite`), and UI package placement for the minimal read-only Trace viewer (follow existing `mfe-*` and `storage/clickhouse` conventions).
- Exact env var names for separate agent mTLS gRPC `budget.Limiter` defaults and `live.Hub` buffer/drop thresholds.

</decisions>

<canonical_refs>
## Canonical References

**Downstream agents MUST read these before planning or implementing.**

### Phase 19a Spec & Roadmap
- `ai-workspace/plans/hummingbird-v2.3-improvement-plan-v2.md` §0, §1 Step 5 (`Phase 19a: Scale & Gateway Surface`, `GW-01..04`, `SCALE-10..17`)
- `.planning/ROADMAP.md` (line 32 summary entry; note: add `### Phase 19a:` detail block before/during planning)
- `AGENTS.md` (hard rules: `tenant_id` everywhere, bounded resources, `[HUMAN REVIEW]` security gates, honest reporting)

### Gateway & Live Hub
- `gateway/cmd/gateway/listeners.go` — existing `GatewayProfile` (`all|agent|ingest|live`), mux builders, health/metrics wiring
- `gateway/cmd/gateway/main.go` — profile startup, dependency initialization, `live.TapSink` wiring
- `gateway/cmd/gateway/metrics.go` — Phase 18 `:8081` Prometheus `/metrics` & `/readyz` conventions
- `gateway/internal/budget/limiter.go` — existing per-tenant LRU token-bucket + in-flight limiter
- `gateway/internal/ingest/server.go` — native agent mTLS gRPC server (needs `budget.Limiter` wiring)
- `gateway/internal/otlp/server.go` — OTLP gRPC/HTTP metrics & logs (no `TraceService` yet; `64 MiB` `DefaultMaxBodyBytes` at line 32)
- `gateway/internal/promwrite/handler.go` — Prometheus remote-write handler (already has `SetBudgetLimiter`)
- `gateway/internal/jsoningest/handler.go` — Universal JSON push (`16 MiB` `DefaultMaxJSONBytes` at line 22; CEL transform site)
- `gateway/internal/live/hub.go` — SSE hub (`defaultSubscriberBuffer = 64`, `keepaliveInterval = 15s`, silent drop, linear scan, one-time auth)

### Deployment & Load Harness
- `deploy/helm/zenvora/templates/gateway.yaml` — current single combined gateway Deployment (probes still on `/healthz`)
- `deploy/helm/zenvora/values.yaml` & `deploy/helm/zenvora/values-lite.yaml` — Helm profile toggles
- `deploy/compose/compose.yml` — local Compose dev stack (stays single `all` mode)
- `tests/load/main.go` — existing load generator (`--duration`, `--target-rps`, `ComputeLatencyPercentiles`, `CheckScaleSLO`)

</canonical_refs>

<code_context>
## Existing Code Insights

### Reusable Assets
- `gateway/cmd/gateway/listeners.go:18-47` — `GatewayProfile` enum, `parseGatewayProfile`, and mux builders (`buildIngestHTTPMuxWithObs`, `buildLiveHTTPMuxWithObs`, `buildCombinedHTTPMuxWithObs`).
- `gateway/internal/budget/limiter.go` — bounded LRU (`DefaultMaxTenants = 10_000`), token bucket (`DefaultRequestsPerSecond = 200`, `DefaultBurst = 400`), in-flight cap (`DefaultMaxInFlight = 32`), `WriteHTTPTooManyRequests` (`429` + `Retry-After`).
- `gateway/cmd/gateway/metrics.go` — zero-dep stdlib Prometheus `0.0.4` `/metrics`, `/healthz`, `/readyz` on `:8081` (no high-cardinality labels).
- `tests/load/main.go:81-120` — `ComputeMetricsRate`, `CheckScaleSLO`, `ComputeLatencyPercentiles`.

### Established Patterns
- Phase 18 `PLAT-10` forbids high-cardinality labels (`host_id`, `entity_id`, `external_id`, `target_ip`, `endpoint_url`, `request_id`, `series_id`, `error_message`, `secret_ref`) on `/metrics`; extend this discipline to exclude `tenant_id` on budget rejection counters.
- Post-auth tenant enforcement: `budget.Limiter.Acquire(id.TenantID)` runs strictly after `DualAuthenticator` returns authenticated `Identity.TenantID` (empty tenant fails closed).
- Multi-tenancy everywhere: `otel_traces` ClickHouse table and `/api/v1/traces` FastAPI router must enforce `tenant_id` binding.

### Integration Points
- `gateway/cmd/gateway/main.go` — Valkey client/PubSub relay wiring for cross-pod `live` fan-out, minimal per-profile init, separate agent `budget.Limiter` instance.
- `storage/clickhouse/` & `storage/cmd/writer/` — ClickHouse migration/schema for `otel_traces` and writer consumer path.
- `api/app/routers/` & `ui/packages/` — `/api/v1/traces` router and minimal read-only Trace viewer.
- `deploy/helm/zenvora/` — split Deployment/Service templates gated by `gateway.splitProfiles`.

</code_context>

<specifics>
## Specific Ideas

- Keep `ingest` as a deprecated alias so Phase 42 configs and tests don't break abruptly.
- Valkey Pub/Sub relay avoids adding any new infrastructure dependency for cross-pod `live` fan-out.
- OTLP traces were explicitly promoted from "reject" to a minimal end-to-end v1 slice (`ClickHouse + API + basic read-only UI`).

</specifics>

<deferred>
## Deferred Ideas

- Head/tail trace sampling, span-derived service graphs, exemplars, and trace-to-log correlation — future phase after Phase 19a's minimal v1 trace slice.
- Running the full `500k metrics/sec` 1h + `24h` soak on dedicated multi-node Linux benchmark hardware — tracked as `PENDING_RUN` gate until hardware is available.
- HA/DR/chaos, ClickHouse Keeper, Kafka 3-broker HA, Postgres HA, N-1/N-2 DB matrix, and PromQL conformance — Phase 19b.

</deferred>

---

*Phase: 19a-Scale & Gateway Design*
*Context gathered: 2026-12-20*

# Phase 19a: Scale & Gateway Design - Discussion Log

> **Audit trail only.** Do not use as input to planning, research, or execution agents.
> Decisions are captured in CONTEXT.md — this log preserves the alternatives considered.

**Date:** 2026-12-20
**Phase:** 19a-scale-gateway-design
**Areas discussed:** Gateway split & Helm topology (GW-01), Per-tenant budgets & caps (GW-02), Live SSE backpressure & auth re-check (GW-03), OTLP traces & scale/soak targets (GW-04, SCALE-10..17)

---

## Gateway split & Helm topology (GW-01)

| Option | Description | Selected |
|--------|-------------|----------|
| 6 profiles: `all`, `agent`, `otlp`, `promwrite`, `json`, `live` | Isolates tenant CEL (`json`) and high-volume Prom remote-write from OTLP; keeps `all` for dev/lite | ✓ |
| 5 profiles: `all`, `agent`, `ingest`, `json`, `live` | Matches blast-radius risk with fewer Deployments | |
| Keep existing 4 profiles (`all`, `agent`, `ingest`, `live`) | Defer further splitting inside `ingest` | |

**User's choice:** 6 profiles (`all`, `agent`, `otlp`, `promwrite`, `json`, `live`).

| Option | Description | Selected |
|--------|-------------|----------|
| Keep `ingest` as legacy combined alias with deprecation warning | Zero breaking change for existing Phase 42 configs | ✓ |
| Remove `ingest` immediately and fail fast | Migration hint to `otlp`/`promwrite`/`json` | |
| You decide | Let planner choose | |

**User's choice:** Keep `ingest` as a deprecated alias.

| Option | Description | Selected |
|--------|-------------|----------|
| Split Deployments in `standard`/`openshift` via `gateway.splitProfiles=true`; single `all` in `values-lite.yaml` | Independent scaling in prod, minimal footprint in lite | ✓ |
| Default single `all` everywhere, split opt-in | | |
| Always deploy 5 separate Deployments even in `lite` | | |

**User's choice:** `gateway.splitProfiles=true` in `standard`/`openshift`; single `all` in `values-lite.yaml`.

| Option | Description | Selected |
|--------|-------------|----------|
| Helm `/readyz` + `/healthz` on `:8081`; `compose.yml` stays single `all` | Aligns with Phase 18 self-monitoring port | ✓ |
| Split both Helm and `compose.yml` | | |
| Keep `/healthz` on HTTP ingest port | | |

**User's choice:** Helm probes on `:8081`; `compose.yml` stays single `all`.

| Option | Description | Selected |
|--------|-------------|----------|
| Valkey Pub/Sub relay with in-process `TapSink` fallback | Reuses existing Valkey, zero new infra | ✓ |
| Dedicated Kafka consumer group in `live` pod | Durable, higher latency/load | |
| Keep `TapSink` in-process only | No cross-pod live samples | |

**User's choice:** Valkey Pub/Sub relay with in-process fallback.

| Option | Description | Selected |
|--------|-------------|----------|
| Separate `Service` + `Deployment` + optional `HPA`/`PDB` values per profile | Independent scaling & failure domains | ✓ |
| Single shared `Service` routing by port | | |
| Deployments & Services only; defer HPA/PDB to 19b | | |

**User's choice:** Separate `Service` + `Deployment` + optional `HPA`/`PDB` values per profile.

| Option | Description | Selected |
|--------|-------------|----------|
| Reuse `ZENVORA_OTLP_HTTP_LISTEN` (`:4318`) with per-profile overrides | No port churn in pods; local dev overrides available | ✓ |
| Distinct default ports (`:4318..:4321`) | | |
| You decide | | |

**User's choice:** Reuse `:4318` with per-profile override env vars.

| Option | Description | Selected |
|--------|-------------|----------|
| Strict minimal init per profile & profile-scoped `/readyz` | `live` skips Kafka/CH sink; `otlp`/`promwrite` skip TLS unless enabled & `profileResolver` | ✓ |
| Uniform startup init for all profiles | | |
| You decide | | |

**User's choice:** Strict minimal init per profile.

---

## Per-tenant budgets & caps (GW-02)

| Option | Description | Selected |
|--------|-------------|----------|
| Wire `budget.Limiter` onto native agent mTLS gRPC with separate higher defaults (`codes.ResourceExhausted`) | Prevents noisy HTTP push from starving agents | ✓ |
| Share one global `budget.Limiter` across agent gRPC and HTTP | | |
| Exempt native agent mTLS gRPC | | |

**User's choice:** Wire `budget.Limiter` onto agent mTLS gRPC with separate higher defaults.

| Option | Description | Selected |
|--------|-------------|----------|
| Per-tenant CPU/wall-time token bucket (`ZENVORA_TENANT_CPU_MS_PER_SEC=200`) for `jsoningest` CEL transforms (`429` + `Retry-After`) | Protects against sustained expensive CEL | ✓ |
| Keep per-call `cel-go` cost cap (10,000) only | | |
| CPU budget on all HTTP ingest routes | | |

**User's choice:** Per-tenant CPU/wall-time token bucket on `jsoningest`.

| Option | Description | Selected |
|--------|-------------|----------|
| Env-configurable uniform `16 MiB` defaults across `otlp`, `jsoningest`, `promwrite` (`413`) | Lowers OTLP from `64 MiB` hardcoded cap | ✓ |
| Keep OTLP `64 MiB` / JSON `16 MiB`, env-configurable | | |
| Leave hardcoded | | |

**User's choice:** Uniform env-configurable `16 MiB` defaults.

| Option | Description | Selected |
|--------|-------------|----------|
| Bounded aggregate counters `(profile, reason)` on `:8081 /metrics`, no `tenant_id` label | Aligns with Phase 18 cardinality limits | ✓ |
| Include `tenant_id` label | | |
| No new metrics | | |

**User's choice:** Bounded aggregate counters without `tenant_id` label.

---

## Live SSE backpressure & auth re-check (GW-03) `[HUMAN REVIEW]`

| Option | Description | Selected |
|--------|-------------|----------|
| Bounded buffer (default `64`, env-configurable), drop newest + `event: gap` on next flush + disconnect after `100` consecutive drops + `/metrics` counters | Explicit backpressure & client visibility | ✓ |
| Silent drop + counter only | | |
| Disconnect on first overflow | | |

**User's choice:** Bounded buffer + `event: gap` + disconnect after `100` consecutive drops + counters.

| Option | Description | Selected |
|--------|-------------|----------|
| Per-tenant (`100`) + global (`2,000`) caps (`429` + `Retry-After`) + `tenantID`-indexed fan-out | Prevents tenant starvation & O(N) global scan | ✓ |
| Per-tenant cap only | | |
| Global cap only | | |

**User's choice:** Both per-tenant and global caps + `tenantID`-indexed fan-out.

| Option | Description | Selected |
|--------|-------------|----------|
| Re-validate auth every `5 min` (bypassing positive cache) + `30 min` max stream duration (`event: reconnect`, fail closed) | Timely revocation with low DB load | ✓ |
| Hard max stream duration only (`15 min`) | | |
| Re-validate on every `15s` keepalive | | |

**User's choice:** `5 min` auth re-check (cache-bypassing) + `30 min` max stream lifetime (`event: reconnect`).

| Option | Description | Selected |
|--------|-------------|----------|
| Automated Go test in `gateway/internal/live/hub_test.go` with `550` concurrent clients | Verifies bounded heap, zero goroutine leak, gap/disconnect, revocation | ✓ |
| Standalone manual benchmark script | | |
| 50-client unit test + manual 500+ runbook | | |

**User's choice:** Automated `550`-client Go test in `hub_test.go`.

---

## OTLP traces & scale/soak targets (GW-04, SCALE-10..17)

| Option | Description | Selected |
|--------|-------------|----------|
| Explicitly reject OTLP traces (`Unimplemented` / `501`) + ADR | Matches spec default | |
| Accept & store OTLP traces end-to-end in ClickHouse + basic API/UI trace viewer | Full end-to-end trace support | ✓ |
| Accept and drop with warning counter | Violates no-silent-drop rule | |

**User's choice:** Accept & store OTLP traces end-to-end in ClickHouse + basic API/UI trace viewer (overrides spec default of reject).

| Option | Description | Selected |
|--------|-------------|----------|
| Minimal v1 trace slice (OTLP gRPC/HTTP -> ClickHouse `otel_traces` 7-day TTL / 1 MiB cap -> `/api/v1/traces` list+waterfall -> basic read-only UI viewer) | Bounds scope cleanly | ✓ |
| Backend/API only, defer UI viewer | | |
| Full distributed tracing suite | | |

**User's choice:** Minimal v1 trace slice (no sampling/service-graph/flamegraphs/exemplars).

| Option | Description | Selected |
|--------|-------------|----------|
| Build complete runnable Linux harness in `tests/load/` + draft `docs/sizing.md`, run scaled-down smoke locally, mark `500k/s 1h` & `24h soak` as `PENDING_RUN` | Honest reporting on dev hardware | ✓ |
| Wait until dedicated Linux hardware exists | | |
| You decide | | |

**User's choice:** Build full harness + local smoke proof + `PENDING_RUN` target-hardware gate.

| Option | Description | Selected |
|--------|-------------|----------|
| Tiered `docs/sizing.md` (`Small/Lite <= 250`, `Medium 2,500`, `Target Enterprise 10,000 / 500k/s`) with strict SLOs (`sent == stored`, `p99 <= 5s`, `PromQL p95 < 1s`, zero 24h drift) | Clear enterprise sizing & honesty labels | ✓ |
| Single 10,000-host tier only | | |
| You decide | | |

**User's choice:** Three-tier `docs/sizing.md` with strict SLOs and `ESTIMATED`/`PENDING_RUN` labels.

---

## the agent's Discretion
- Valkey Pub/Sub channel naming, serialization, and max-message-size caps.
- ClickHouse `otel_traces` sort key/codec, Kafka topic vs `LiteSink` path, and UI `mfe-*` placement for minimal Trace viewer.
- Exact env var names for agent gRPC `budget.Limiter` defaults and `live.Hub` buffer/drop thresholds.

## Deferred Ideas
- Head/tail trace sampling, span-derived service graphs, exemplars, trace-to-log correlation.
- Executing `500k metrics/sec` 1h + `24h` soak on dedicated multi-node Linux benchmark hardware.
- HA/DR/chaos, ClickHouse Keeper, Kafka 3-broker HA, Postgres HA, N-1/N-2 DB matrix, and PromQL conformance (Phase 19b).

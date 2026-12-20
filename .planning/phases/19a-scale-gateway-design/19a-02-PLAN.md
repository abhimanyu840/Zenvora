---
phase: 19a-scale-gateway-design
plan: "02"
type: execute
wave: 2
depends_on:
  - "19a-01"
files_modified:
  - gateway/internal/budget/limiter.go
  - gateway/internal/budget/limiter_test.go
  - gateway/internal/ingest/server.go
  - gateway/internal/ingest/server_test.go
  - gateway/internal/otlp/server.go
  - gateway/internal/otlp/server_test.go
  - gateway/internal/promwrite/handler.go
  - gateway/internal/promwrite/handler_test.go
  - gateway/internal/jsoningest/handler.go
  - gateway/internal/jsoningest/handler_test.go
  - gateway/cmd/gateway/metrics.go
  - gateway/cmd/gateway/main.go
  - gateway/cmd/gateway/listeners_test.go
autonomous: true
requirements:
  - GW-02

estimate:
  tokens: 65000
  raw_tokens: 46000
  tasks: 3
  confidence: med

must_haves:
  truths:
    - "Native agent mTLS gRPC (gateway/internal/ingest/server.go) enforces a separate higher-default budget.Limiter (ZENVORA_AGENT_TENANT_RPS=1000, BURST=2000, MAX_INFLIGHT=128) post-auth and returns codes.ResourceExhausted"
    - "budget.Limiter enforces a per-tenant CPU/wall-time token bucket (ZENVORA_TENANT_CPU_MS_PER_SEC=200, burst 400) charged with compiled.Evaluate duration in jsoningest/handler.go and returning HTTP 429 + Retry-After when exhausted"
    - "All HTTP ingest handlers enforce uniform env-configurable 16 MiB body-size defaults (ZENVORA_OTLP_MAX_BODY_BYTES, ZENVORA_PROMWRITE_MAX_BODY_BYTES, ZENVORA_JSON_MAX_BODY_BYTES), lowering OTLP from 64 MiB and promwrite compressed from 32 MiB, returning 413 Payload Too Large"
    - "Gateway :8081 /metrics exports bounded aggregate zenvora_pipeline_gateway_budget_rejections_total{profile,reason} (6 profiles x 4 reasons = 24 series) with ZERO tenant_id labels, while logging rate-limited tenant_id warnings"
  artifacts:
    - path: "gateway/internal/budget/limiter.go"
      provides: "RejectReason enum, AcquireWithReason, AgentFromEnv, and per-tenant CPU-ms token bucket (AllowCPU/ConsumeCPU)"
      contains: "ReasonCPUBudget"
    - path: "gateway/internal/ingest/server.go"
      provides: "Post-auth budget.Limiter enforcement returning codes.ResourceExhausted on native agent mTLS gRPC"
      contains: "SetBudgetLimiter"
    - path: "gateway/cmd/gateway/metrics.go"
      provides: "Finite (profile, reason) rejection counter matrix with zero tenant_id labels"
      contains: "zenvora_pipeline_gateway_budget_rejections_total"
  key_links:
    - from: "gateway/internal/jsoningest/handler.go"
      to: "gateway/internal/budget/limiter.go"
      via: "AllowCPU pre-check and ConsumeCPU(id.TenantID, time.Since(evalStart)) around compiled.Evaluate"
    - from: "gateway/cmd/gateway/main.go"
      to: "gateway/cmd/gateway/metrics.go"
      via: "rejection callback recording (profile, reason) into budgetRejections matrix plus throttled warning logger"
---

<objective>
Complete per-tenant resource budgeting across every gateway ingest surface (`GW-02`): separate higher-default `budget.Limiter` for native agent mTLS gRPC, per-tenant CPU/wall-time token bucket charging `jsoningest` CEL transforms, uniform env-configurable `16 MiB` HTTP body-size caps (`otlp`, `promwrite`, `jsoningest`), and bounded `(profile, reason)` rejection metrics on `:8081 /metrics` with zero `tenant_id` labels.

Purpose: Prevent noisy or abusive tenants from starving native agent heartbeats/metrics, CPU-exhausting CEL workers, OOMing HTTP pods, or blowing up Prometheus metric cardinality.
Output: Extended `budget.Limiter`, wired `ingest`/`otlp`/`promwrite`/`jsoningest` handlers, `(profile, reason)` `/metrics` matrix, throttled warn logger, and unit tests.
</objective>

<execution_context>
@~/.gemini/antigravity/gsd-core/workflows/execute-plan.md
@~/.gemini/antigravity/gsd-core/templates/summary.md
</execution_context>

<context>
@.planning/phases/19a-scale-gateway-design/19a-CONTEXT.md
@.planning/phases/19a-scale-gateway-design/19a-RESEARCH.md
@.planning/phases/19a-scale-gateway-design/19a-PATTERNS.md

@gateway/internal/budget/limiter.go
@gateway/internal/budget/limiter_test.go
@gateway/internal/ingest/server.go
@gateway/internal/otlp/server.go
@gateway/internal/promwrite/handler.go
@gateway/internal/jsoningest/handler.go
@gateway/cmd/gateway/metrics.go
@gateway/cmd/gateway/main.go
@gateway/cmd/gateway/listeners_test.go
</context>

<tasks>

<task type="auto" tdd="true">
  <name>Task 1: Add RejectReason, AgentFromEnv, and per-tenant CPU-ms token bucket to budget.Limiter</name>
  <files>gateway/internal/budget/limiter.go, gateway/internal/budget/limiter_test.go</files>
  <read_first>
    - gateway/internal/budget/limiter.go
    - gateway/internal/budget/limiter_test.go
    - .planning/phases/19a-scale-gateway-design/19a-CONTEXT.md (decisions D-08, D-09, D-11)
  </read_first>
  <behavior>
    - TestAcquireWithReason: distinguishes `ReasonRPS`, `ReasonInFlight`, and empty `tenantID` fail-closed while keeping existing `Acquire(tenantID)` signature intact.
    - TestAgentFromEnvDefaults: returns `RPS=1000`, `Burst=2000`, `MaxInFlight=128` when `ZENVORA_AGENT_TENANT_*` env vars are unset and honors valid overrides.
    - TestCPUBudgetBucket: `AllowCPU` allows work when `cpuTokens >= 0` (or `> 0`), `ConsumeCPU` deducts elapsed wall-time in milliseconds, clamps floor cleanly (e.g., allows single request debt to trigger `429` on subsequent requests until refilled), refills at `ZENVORA_TENANT_CPU_MS_PER_SEC` (default `200`, burst `400`), and fails closed on empty `tenantID`.
    - TestParseMaxBodyBytesFromEnv: parses positive int64 overrides and falls back to `16 << 20` on empty/invalid/non-positive values.
  </behavior>
  <action>
Extend `gateway/internal/budget/limiter.go` (zero new external packages, per D-08, D-09, D-10, D-11):
1. Add `RejectReason` type and constants: `ReasonNone = ""`, `ReasonRPS = "rps"`, `ReasonInFlight = "inflight"`, `ReasonCPUBudget = "cpu_budget"`, `ReasonBodySize = "body_size"`. Also add `type RejectFunc func(profile string, reason RejectReason, tenantID string)` for decoupled callback wiring.
2. Add defaults & env vars:
   - Agent defaults: `DefaultAgentRequestsPerSecond = 1000`, `DefaultAgentBurst = 2000`, `DefaultAgentMaxInFlight = 128` read by new `AgentFromEnv() Config` from `ZENVORA_AGENT_TENANT_RPS`, `ZENVORA_AGENT_TENANT_BURST`, `ZENVORA_AGENT_TENANT_MAX_INFLIGHT`.
   - CPU budget defaults: `DefaultCPUMsPerSecond = 200`, `DefaultCPUMsBurst = 400` read by `FromEnv()` from `ZENVORA_TENANT_CPU_MS_PER_SEC` and `ZENVORA_TENANT_CPU_MS_BURST`.
   - Helper `MaxBodyBytesFromEnv(envVar string, fallback int64) int64` for uniform `16 MiB` body-size configuration.
3. Add `AcquireWithReason(tenantID string) (release func(), ok bool, retryAfter int, reason RejectReason)` returning `ReasonInFlight` when `entry.inFlight >= l.cfg.MaxInFlight` and `ReasonRPS` when `entry.tokens < 1.0` (or empty `tenantID`). Delegate existing `Acquire(tenantID)` to `AcquireWithReason` for backward compatibility.
4. Add `cpuTokens float64` and `lastCPURefill time.Time` to `tenantEntry` (initialized to `CPUMsBurst`). Implement `AllowCPU(tenantID string) (ok bool, retryAfter int)` and `ConsumeCPU(tenantID string, elapsed time.Duration)`. Use `l.cfg.CPUMsPerSecond` to compute refill and cap at `CPUMsBurst` (defaulting to `2 * CPUMsPerSecond` when unset). Do NOT leak `tenant_id` in metrics — only pass it to optional `RejectFunc` for throttled logging.
5. Add unit tests in `gateway/internal/budget/limiter_test.go` covering all `<behavior>` cases.
  </action>
  <acceptance_criteria>
    - Existing `budget.Limiter.Acquire` callers compile and pass unchanged.
    - `AgentFromEnv()` yields higher defaults (`1000` / `2000` / `128`) than HTTP `FromEnv()` (`200` / `400` / `32`).
    - `AllowCPU` / `ConsumeCPU` throttle abusive CPU usage and recover over time via token refill.
  </acceptance_criteria>
  <verify>
    <automated>Push-Location gateway; go test -v ./internal/budget/...; $rc = $LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }</automated>
    <fails_when>Non-zero exit code or any test failure in `gateway/internal/budget`.</fails_when>
  </verify>
  <done>`budget.Limiter` exposes `RejectReason`, `AcquireWithReason`, `AgentFromEnv`, CPU-ms token bucket, and `MaxBodyBytesFromEnv`, all passing unit tests.</done>
</task>

<task type="auto" tdd="true">
  <name>Task 2: Wire agent gRPC limiter, jsoningest CPU-ms bucket, and uniform 16 MiB HTTP body caps</name>
  <files>gateway/internal/ingest/server.go, gateway/internal/ingest/server_test.go, gateway/internal/otlp/server.go, gateway/internal/otlp/server_test.go, gateway/internal/promwrite/handler.go, gateway/internal/promwrite/handler_test.go, gateway/internal/jsoningest/handler.go, gateway/internal/jsoningest/handler_test.go</files>
  <read_first>
    - gateway/internal/ingest/server.go
    - gateway/internal/ingest/server_test.go
    - gateway/internal/otlp/server.go
    - gateway/internal/otlp/server_test.go
    - gateway/internal/promwrite/handler.go
    - gateway/internal/promwrite/handler_test.go
    - gateway/internal/jsoningest/handler.go
    - gateway/internal/jsoningest/handler_test.go
    - .planning/phases/19a-scale-gateway-design/19a-CONTEXT.md (decisions D-08, D-09, D-10, D-11)
  </read_first>
  <behavior>
    - Native agent mTLS gRPC `IngestBatch`/`IngestStream` returns `codes.ResourceExhausted` when agent `budget.Limiter` rejects post-auth `sanTenantID`, and invokes rejection callback with `profile="agent"` and `ReasonRPS`/`ReasonInFlight`.
    - `otlp/server.go` defaults `DefaultMaxBodyBytes` to `16 << 20` (down from `64 << 20`), honors `SetMaxBodyBytes`, returns `413` on overflow, and invokes rejection callback with `profile="otlp"` and `ReasonBodySize`/`ReasonRPS`/`ReasonInFlight`.
    - `promwrite/handler.go` defaults `DefaultMaxCompressedBytes` to `16 << 20` (down from `32 << 20`, keeping `DefaultMaxDecompressedBytes = 64 << 20` bomb guard), honors `SetMaxCompressedBytes`, returns `413` on overflow, and invokes rejection callback with `profile="promwrite"`.
    - `jsoningest/handler.go` keeps `DefaultMaxJSONBytes = 16 << 20`, honors `SetMaxBodyBytes`, calls `AllowCPU(id.TenantID)` before `compiled.Evaluate` (returning `429` + `Retry-After` and `ReasonCPUBudget` when exhausted), and calls `ConsumeCPU(id.TenantID, time.Since(evalStart))` immediately after `compiled.Evaluate`.
  </behavior>
  <action>
Wire budget enforcement, CPU-ms charging, and uniform `16 MiB` body-size limits across all 4 ingest packages (per D-08, D-09, D-10, D-11):
1. `gateway/internal/ingest/server.go`:
   - Add `budget *budget.Limiter` and `onReject budget.RejectFunc` fields plus `SetBudgetLimiter(l *budget.Limiter)` and `SetRejectCallback(fn budget.RejectFunc)`.
   - In `processRequest`, strictly **after** `auth.AuthorizeEnvelope(ctx, env)` succeeds, call `s.budget.AcquireWithReason(sanTenantID)`. On `!ok`, invoke `onReject("agent", reason, sanTenantID)` and return `status.Error(codes.ResourceExhausted, "tenant request budget exceeded")`. Always `defer release()`.
2. `gateway/internal/otlp/server.go`:
   - Change `DefaultMaxBodyBytes` from `64 << 20` to `16 << 20`.
   - Add `SetMaxBodyBytes(n int64)` (ignores `<= 0`) and `SetRejectCallback(fn budget.RejectFunc)`.
   - Switch `s.budget.Acquire` calls (gRPC metrics, gRPC logs, HTTP `authenticateAndReadHTTP`) to `AcquireWithReason`, invoking `onReject("otlp", reason, id.TenantID)`. On `*http.MaxBytesError`, invoke `onReject("otlp", budget.ReasonBodySize, id.TenantID)` and return `413`.
3. `gateway/internal/promwrite/handler.go`:
   - Change `DefaultMaxCompressedBytes` from `32 << 20` to `16 << 20` (keep `DefaultMaxDecompressedBytes = 64 << 20` Snappy bomb guard).
   - Add `SetMaxCompressedBytes(n int64)` and `SetRejectCallback(fn budget.RejectFunc)`.
   - Switch `h.budget.Acquire` to `AcquireWithReason`, invoking `onReject("promwrite", reason, id.TenantID)`. On `*http.MaxBytesError`, invoke `onReject("promwrite", budget.ReasonBodySize, id.TenantID)` and return `413`.
4. `gateway/internal/jsoningest/handler.go`:
   - Keep `DefaultMaxJSONBytes = 16 << 20`; add `SetMaxBodyBytes(n int64)` and `SetRejectCallback(fn budget.RejectFunc)`.
   - Switch `h.budget.Acquire` to `AcquireWithReason`, invoking `onReject("json", reason, id.TenantID)`. On `*http.MaxBytesError`, invoke `onReject("json", budget.ReasonBodySize, id.TenantID)` and return `413`.
   - Before `compiled.Evaluate(rawBody, defaultHost, now)` (line 131), call `h.budget.AllowCPU(id.TenantID)` (when `h.budget != nil`); on `!ok`, invoke `onReject("json", budget.ReasonCPUBudget, id.TenantID)`, call `budget.WriteHTTPTooManyRequests(w, retryAfter)`, and return. Measure `evalStart := time.Now()` and call `h.budget.ConsumeCPU(id.TenantID, time.Since(evalStart))` immediately after `compiled.Evaluate` returns.
5. Add focused unit tests in `ingest/server_test.go`, `otlp/server_test.go`, `promwrite/handler_test.go`, and `jsoningest/handler_test.go` verifying `ResourceExhausted`, `429` + `Retry-After` on CPU exhaustion, `413` at custom & default `16 MiB` caps, and rejection callback `(profile, reason)` arguments.
  </action>
  <acceptance_criteria>
    - `otlp.DefaultMaxBodyBytes == 16 << 20`, `promwrite.DefaultMaxCompressedBytes == 16 << 20`, `jsoningest.DefaultMaxJSONBytes == 16 << 20`.
    - `ingest.Server` enforces `budget.Limiter` strictly post-auth and returns `codes.ResourceExhausted`.
    - `jsoningest.Handler` charges `compiled.Evaluate` duration via `ConsumeCPU` and returns `429` + `Retry-After` on exhausted CPU budget.
    - All 4 packages' `go test` suites pass.
  </acceptance_criteria>
  <verify>
    <automated>Push-Location gateway; go test -v ./internal/ingest/... ./internal/otlp/... ./internal/promwrite/... ./internal/jsoningest/...; $rc = $LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }</automated>
    <fails_when>Non-zero exit code, any FAIL in budget/413/429/ResourceExhausted tests, or compilation failure.</fails_when>
  </verify>
  <done>All 4 ingest surfaces enforce unified `16 MiB` caps, agent gRPC limiter separation, and `jsoningest` CPU-ms budgeting.</done>
</task>

<task type="auto">
  <name>Task 3: Export bounded (profile, reason) rejection counters on :8081 /metrics + throttled warn logger</name>
  <files>gateway/cmd/gateway/metrics.go, gateway/cmd/gateway/main.go, gateway/cmd/gateway/listeners_test.go</files>
  <read_first>
    - gateway/cmd/gateway/metrics.go
    - gateway/cmd/gateway/main.go
    - gateway/cmd/gateway/listeners_test.go
    - .planning/phases/19a-scale-gateway-design/19a-CONTEXT.md (decision D-11)
  </read_first>
  <action>
Add bounded aggregate budget rejection counters and throttled warning logs (per D-11, Phase 18 `PLAT-10` cardinality discipline):
1. In `gateway/cmd/gateway/metrics.go`:
   - Add `tenant_id` to the forbidden-labels doc comment.
   - Add a fixed `[6][4]atomic.Uint64` matrix (`profile` ∈ `{agent, otlp, promwrite, json, live, all}` × `reason` ∈ `{rps, inflight, cpu_budget, body_size}` — exactly `24` series max) plus `IncBudgetRejection(profile string, reason budget.RejectReason)`. Unknown profile maps to `"all"` and unknown reason is ignored (zero unbounded map allocation).
   - Emit `zenvora_pipeline_gateway_budget_rejections_total{profile="...",reason="..."} <count>` lines in `ServeMetrics`. Keep existing `zenvora_pipeline_gateway_rate_limited_total` unchanged for backwards compatibility.
   - Add a small lock-free/mutex `throttledRejectLogger` (at most 1 warn line per `5s` per process) logging `profile`, `reason`, `tenant_id`, and suppressed count since the last log line.
2. In `gateway/cmd/gateway/main.go`:
   - Construct separate `agentBudgetLimiter := budget.NewLimiter(budget.AgentFromEnv())` for `ingest.Server` (`D-08`) and `httpBudgetLimiter := budget.NewLimiter(budget.FromEnv())` for `otlp`/`promwrite`/`jsoningest`.
   - Pass `rejectCb` (via a thin `makeRejectCB(isGRPC bool)` wrapper or per-surface callback) calling `metrics.IncBudgetRejection(profile, reason)` plus `rejectLogger.Log(profile, reason, tenantID)`. **For gRPC budget rejections across both `agent` and `otlp`** (which bypass `instrumentHTTPHandler`), also call `metrics.IncRateLimited()` so legacy `zenvora_pipeline_gateway_rate_limited_total` (`gateway/cmd/gateway/metrics.go:83-85`) tracks gRPC rejections alongside HTTP `429`s. Do NOT call `metrics.IncRateLimited()` on HTTP rejection paths (already incremented inside `instrumentHTTPHandler` on HTTP `429`, avoiding double-counting).
   - Wire env-configurable body-size caps: `ZENVORA_OTLP_MAX_BODY_BYTES`, `ZENVORA_PROMWRITE_MAX_BODY_BYTES`, and `ZENVORA_JSON_MAX_BODY_BYTES` via `budget.MaxBodyBytesFromEnv(..., 16<<20)`.
3. In `gateway/cmd/gateway/listeners_test.go`:
   - Add `tenant_id` to the `forbidden` label slice asserted absent from `/metrics` output.
   - Add a test exercising `IncBudgetRejection` across profiles/reasons and verifying exact `zenvora_pipeline_gateway_budget_rejections_total{profile="...",reason="..."}` lines, absence of `tenant_id`, and confirming gRPC rejections (`agent` and `otlp` gRPC) increment legacy `rate_limited_total` exactly once while HTTP `429` rejections do not double-count `rate_limited_total`.
  </action>
  <acceptance_criteria>
    - `/metrics` emits exactly the 24 finite `(profile, reason)` series under `zenvora_pipeline_gateway_budget_rejections_total` with zero `tenant_id` labels.
    - Legacy `zenvora_pipeline_gateway_rate_limited_total` is incremented exactly once for HTTP `429`s (via `instrumentHTTPHandler`) and once for gRPC budget rejections across both `agent` and `otlp` (via the gRPC rejection callback, since gRPC bypasses `instrumentHTTPHandler`), while `zenvora_pipeline_gateway_budget_rejections_total` captures all HTTP and gRPC rejections.
    - `main.go` wires separate `agentBudgetLimiter` (`AgentFromEnv`) vs `httpBudgetLimiter` (`FromEnv`) and all 3 `ZENVORA_*_MAX_BODY_BYTES` env overrides.
    - `throttledRejectLogger` emits at most 1 line per `5s` window under burst rejections.
  </acceptance_criteria>
  <verify>
    <automated>Push-Location gateway; go test -v ./cmd/gateway/...; $rc = $LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }</automated>
    <fails_when>Non-zero exit code, `tenant_id` appearing in `/metrics` output, or any `listeners_test.go` failure.</fails_when>
  </verify>
  <done>`:8081 /metrics` exports finite `(profile, reason)` rejection counters with zero `tenant_id` labels and `main.go` wires all separate limiters and body-size env overrides.</done>
</task>

</tasks>

<threat_model>
## Trust Boundaries

| Boundary | Description |
|----------|-------------|
| Native mTLS agent → `:9443` gRPC `ingest.Server` | Post-auth agent batches compete for gateway resources |
| Authenticated tenant HTTP client → `otlp`/`promwrite`/`jsoningest` | Large payloads or expensive CEL expressions can exhaust CPU/memory |
| Prometheus scraper → `:8081 /metrics` | Metrics cardinality must stay strictly bounded |

## STRIDE Threat Register

| Threat ID | Category | Component | Severity | Disposition | Mitigation Plan |
|-----------|----------|-----------|----------|-------------|-----------------|
| T-19a-05 | Denial of Service | `gateway/internal/ingest/server.go` | high | mitigate | Wire separate higher-default `budget.AgentFromEnv()` limiter strictly after `auth.AuthorizeEnvelope` returns verified `sanTenantID`; return `codes.ResourceExhausted` so noisy HTTP pushes cannot starve agents. |
| T-19a-06 | Denial of Service | `gateway/internal/jsoningest/handler.go` | high | mitigate | Enforce per-tenant CPU-ms token bucket (`ZENVORA_TENANT_CPU_MS_PER_SEC=200`) around `compiled.Evaluate` returning HTTP `429` + `Retry-After` on exhaustion. |
| T-19a-07 | Denial of Service | `gateway/internal/{otlp,promwrite,jsoningest}` | high | mitigate | Standardize env-configurable `16 MiB` default HTTP body-size caps (lowering OTLP `64 MiB` and promwrite `32 MiB`) via `http.MaxBytesReader` returning `413`; retain `64 MiB` Snappy decompressed bomb guard. |
| T-19a-08 | Denial of Service | `gateway/cmd/gateway/metrics.go` | medium | mitigate | Use fixed `[6][4]atomic.Uint64` matrix (`24` series) keyed only by `(profile, reason)`; never emit `tenant_id` on Prometheus labels; throttle warn logs containing `tenant_id` to `1/5s`. |
</threat_model>

<artifacts_produced>
## Artifacts this plan produces
- Modified files: `gateway/internal/budget/limiter.go`, `gateway/internal/budget/limiter_test.go`, `gateway/internal/ingest/server.go`, `gateway/internal/ingest/server_test.go`, `gateway/internal/otlp/server.go`, `gateway/internal/otlp/server_test.go`, `gateway/internal/promwrite/handler.go`, `gateway/internal/promwrite/handler_test.go`, `gateway/internal/jsoningest/handler.go`, `gateway/internal/jsoningest/handler_test.go`, `gateway/cmd/gateway/metrics.go`, `gateway/cmd/gateway/main.go`, `gateway/cmd/gateway/listeners_test.go`.
- New types/functions: `budget.RejectReason`, `budget.RejectFunc`, `budget.AgentFromEnv`, `budget.MaxBodyBytesFromEnv`, `Limiter.AcquireWithReason`, `Limiter.AllowCPU`, `Limiter.ConsumeCPU`, `ingest.Server.SetBudgetLimiter`, `gatewayMetrics.IncBudgetRejection`, `throttledRejectLogger`.
- New env vars: `ZENVORA_AGENT_TENANT_RPS`, `ZENVORA_AGENT_TENANT_BURST`, `ZENVORA_AGENT_TENANT_MAX_INFLIGHT`, `ZENVORA_TENANT_CPU_MS_PER_SEC`, `ZENVORA_TENANT_CPU_MS_BURST`, `ZENVORA_OTLP_MAX_BODY_BYTES`, `ZENVORA_PROMWRITE_MAX_BODY_BYTES`, `ZENVORA_JSON_MAX_BODY_BYTES`.
- New metric: `zenvora_pipeline_gateway_budget_rejections_total{profile,reason}`.
</artifacts_produced>

<verification>
- `Push-Location gateway; go test ./...; Pop-Location` passes with zero failures.
- Verify no `tenant_id` label appears anywhere in `gateway/cmd/gateway/metrics.go` exposition output.
</verification>

<success_criteria>
- Separate agent gRPC limiter, `jsoningest` CPU-ms bucket, uniform `16 MiB` HTTP caps, and finite `(profile, reason)` rejection metrics are implemented and green.
</success_criteria>

<output>
Create `.planning/phases/19a-scale-gateway-design/19a-02-SUMMARY.md` when done.
</output>

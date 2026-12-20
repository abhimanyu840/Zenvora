---
phase: 19a-scale-gateway-design
plan: "02"
status: complete
subsystem: gateway-budgets-and-metrics
tags: [gateway, budget, rate-limit, cpu-budget, body-cap, prometheus, cardinality]
requires:
  - "19a-01"
provides:
  - RejectReason enum, RejectFunc callback, AcquireWithReason, AgentFromEnv, MaxBodyBytesFromEnv, and per-tenant CPU-ms token bucket (AllowCPU/ConsumeCPU)
  - Post-auth native agent mTLS gRPC budget.Limiter returning codes.ResourceExhausted
  - jsoningest per-tenant CPU-ms charging around compiled.Evaluate returning 429 + Retry-After
  - Uniform env-configurable 16 MiB default HTTP body-size caps across otlp, promwrite (compressed; keeping 64 MiB decompressed bomb guard), and jsoningest
  - Bounded [6][4]atomic.Uint64 (24-series) zenvora_pipeline_gateway_budget_rejections_total{profile,reason} counter matrix on :8081 /metrics with zero tenant_id labels and 1/5s throttledRejectLogger
affects:
  - gateway/internal/budget
  - gateway/internal/ingest
  - gateway/internal/otlp
  - gateway/internal/promwrite
  - gateway/internal/jsoningest
  - gateway/cmd/gateway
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
commits: []
plan_head_before: ad2a0f71b74470ecef59950d228b67ee1bd5d10f
plan_head_after: ad2a0f71b74470ecef59950d228b67ee1bd5d10f
verification:
  go_test_targeted: "PASS (go test -count=1 -v ./internal/budget/... ./internal/ingest/... ./internal/otlp/... ./internal/promwrite/... ./internal/jsoningest/... ./cmd/gateway/...; TEST_EXIT=0)"
  go_test_all: "PASS (go test -count=1 ./... across all 10 tested gateway packages; cmd/pki has no test files; ALL_EXIT=0)"
  go_vet_all: "PASS (go vet ./...; VET_EXIT=0)"
  go_build_gateway: "PASS (go build ./cmd/gateway/...; BUILD_EXIT=0; removed emitted gateway/gateway.exe)"
  go_race: "SKIPPED/BLOCKED (RACE_EXIT=1: cc1.exe: sorry, unimplemented: 64-bit mode not compiled in; local Windows gcc is 32-bit; runs in Linux CI)"
  go_mod_diff: "UNCHANGED_FROM_BASELINE (gateway/go.mod | 14 +++++++-------; 0 new dependencies added)"
deviations:
  - "Commits held (commits: []): executed on main (baseline ad2a0f7) with pre-existing v2.2/rebrand edits and Wave 1 (19a-01) uncommitted edits left cleanly in the working tree."
  - "Added SetGRPCRejectCallback on otlp.Server (with fallback to onReject when unset) so main.go tracks OTLP gRPC ResourceExhausted rejections in legacy zenvora_pipeline_gateway_rate_limited_total without double-counting OTLP HTTP 429s already incremented inside instrumentHTTPHandler or counting HTTP 413 body_size rejections as rate limits."
  - "Task 1 TDD first run caught 3 redundant || checks in limiter_test.go via go test's embedded go vet; split into separate assertions before confirming GREEN."
  - "go test -race could not run locally because the installed Windows gcc lacks 64-bit support (cc1.exe: sorry, unimplemented: 64-bit mode not compiled in)."
human_review_items: []
metrics:
  tasks_completed: 3
  tasks_total: 3
  completed_date: "2026-12-20"
---

# Phase 19a Plan 02: Per-Tenant Budgets, Body Caps & Rejection Metrics Summary

**Completed per-tenant rate, concurrency, CPU-ms, and uniform `16 MiB` HTTP body-size budgeting across all gateway ingest surfaces (`agent`, `otlp`, `promwrite`, `json`), backed by a bounded 24-series `(profile, reason)` Prometheus counter matrix on `:8081 /metrics` with zero `tenant_id` labels and a `1/5s` throttled warning logger.**

## Tasks Completed

1. **Task 1 (TDD) — `RejectReason`, `AgentFromEnv`, CPU-ms token bucket, and `MaxBodyBytesFromEnv` in `gateway/internal/budget`**
   - Verified RED (`RED_EXIT=1`: undefined `AcquireWithReason`, `ReasonRPS`, `ReasonNone`, `ReasonInFlight`, etc.).
   - Updated `gateway/internal/budget/limiter.go`:
     - Added `RejectReason` (`ReasonNone=""`, `ReasonRPS="rps"`, `ReasonInFlight="inflight"`, `ReasonCPUBudget="cpu_budget"`, `ReasonBodySize="body_size"`) and `RejectFunc`.
     - Added `DefaultAgentRequestsPerSecond=1000`, `DefaultAgentBurst=2000`, `DefaultAgentMaxInFlight=128` + `AgentFromEnv()` (`ZENVORA_AGENT_TENANT_RPS`, `ZENVORA_AGENT_TENANT_BURST`, `ZENVORA_AGENT_TENANT_MAX_INFLIGHT`).
     - Added `DefaultCPUMsPerSecond=200`, `DefaultCPUMsBurst=400`, `CPUMsPerSecond`/`CPUMsBurst` fields on `Config` (defaulting unset burst to `2 * CPUMsPerSecond` in both `FromEnv()` and `normalizeConfig`), and `MaxBodyBytesFromEnv(envVar, fallback)`.
     - Added `AcquireWithReason(tenantID)` distinguishing `ReasonInFlight`, `ReasonRPS`, and empty `tenantID` fail-closed; delegated `Acquire(tenantID)` to `AcquireWithReason`.
     - Added `cpuTokens`/`lastCPURefill` on `tenantEntry`, shared `getOrCreateEntryLocked`, `refillCPULocked`, `AllowCPU(tenantID)` (rejecting when `cpuTokens <= 0` with deficit-aware `Retry-After` floor `RetryAfterSeconds`), and `ConsumeCPU(tenantID, elapsed)` (sub-ms precision, negative debt clamped at `-CPUMsBurst`).
   - Added unit tests in `gateway/internal/budget/limiter_test.go`: `TestAcquireWithReason`, `TestAgentFromEnvDefaults`, `TestCPUBudgetBucket`, `TestParseMaxBodyBytesFromEnv`.

2. **Task 2 (TDD) — Wired agent gRPC limiter, `jsoningest` CPU-ms bucket, and uniform `16 MiB` HTTP body caps**
   - Verified RED across all 4 packages (`RED_EXIT=1`: undefined `SetBudgetLimiter`, `SetMaxBodyBytes`, `SetMaxCompressedBytes`, `SetRejectCallback`).
   - `gateway/internal/ingest/server.go` + `server_test.go`: added `SetBudgetLimiter` and `SetRejectCallback`; enforced `AcquireWithReason(sanTenantID)` strictly post-auth (`auth.AuthorizeEnvelope`), returning `codes.ResourceExhausted` and notifying `onReject("agent", reason, sanTenantID)`.
   - `gateway/internal/otlp/server.go` + `server_test.go`: lowered `DefaultMaxBodyBytes` from `64 << 20` to `16 << 20`; added `SetMaxBodyBytes`, `SetRejectCallback`, and `SetGRPCRejectCallback` (falling back to `onReject` when unset); switched gRPC metrics/logs and HTTP `authenticateAndReadHTTP` to `AcquireWithReason` and emitted `ReasonBodySize` on `*http.MaxBytesError` (`413`).
   - `gateway/internal/promwrite/handler.go` + `handler_test.go`: lowered `DefaultMaxCompressedBytes` from `32 << 20` to `16 << 20` (kept `DefaultMaxDecompressedBytes = 64 << 20` bomb guard); added `SetMaxCompressedBytes` and `SetRejectCallback`; wired `AcquireWithReason` and `ReasonBodySize` on `413`.
   - `gateway/internal/jsoningest/handler.go` + `handler_test.go`: kept `DefaultMaxJSONBytes = 16 << 20`; added `SetMaxBodyBytes` and `SetRejectCallback`; wired `AcquireWithReason`, `ReasonBodySize` on `413`, `AllowCPU` pre-check returning `429` + `Retry-After` (`ReasonCPUBudget`), and `ConsumeCPU(id.TenantID, time.Since(evalStart))` immediately after `compiled.Evaluate` (even on error).

3. **Task 3 — Bounded `(profile, reason)` rejection counters on `:8081 /metrics`, throttled warn logger, and `main.go` wiring**
   - `gateway/cmd/gateway/metrics.go`:
     - Added `tenant_id` to forbidden-labels doc comment.
     - Added fixed `[6][4]atomic.Uint64` matrix (`profile` in `{agent, otlp, promwrite, json, live, all}` x `reason` in `{rps, inflight, cpu_budget, body_size}` = exact `24` series) + `IncBudgetRejection` (unknown profile -> `"all"`, unknown reason ignored).
     - Emitted `zenvora_pipeline_gateway_budget_rejections_total{profile="...",reason="..."}` in `ServeMetrics` while preserving legacy `zenvora_pipeline_gateway_rate_limited_total`.
     - Added `throttledRejectLogger` (default `5s` window, logs `profile`, `reason`, `tenant_id`, `suppressed`) and `makeBudgetRejectCallback(metrics, logger, isGRPC)`.
   - `gateway/cmd/gateway/main.go`:
     - Preserved all Wave 1 (`19a-01`) profile and Valkey relay edits untouched.
     - Constructed separate `agentBudgetLimiter := budget.NewLimiter(budget.AgentFromEnv())` for `ingest.Server` and `httpBudgetLimiter := budget.NewLimiter(budget.FromEnv())` for `otlp`/`promwrite`/`jsoningest`.
     - Wired `grpcRejectCB` (`isGRPC=true`) onto `ingest.Server` and `otlpSrv.SetGRPCRejectCallback`, and `httpRejectCB` (`isGRPC=false`) onto `otlpSrv.SetRejectCallback`, `promHandler.SetRejectCallback`, and `jsonHandler.SetRejectCallback`.
     - Wired `ZENVORA_OTLP_MAX_BODY_BYTES`, `ZENVORA_PROMWRITE_MAX_BODY_BYTES`, and `ZENVORA_JSON_MAX_BODY_BYTES` via `budget.MaxBodyBytesFromEnv(..., budget.DefaultMaxBodyBytes)`.
   - `gateway/cmd/gateway/listeners_test.go`:
     - Added `"tenant_id"` to `forbidden` label checks on `/metrics` and `/readyz`.
     - Added `TestBudgetRejectionsMatrixAndRateLimitedAccounting` (verifying exact 24 series, zero `tenant_id`/tenant value leakage, unknown-profile folding, unknown-reason ignore, single-count legacy `rate_limited_total` across gRPC + HTTP 429, and exclusion of HTTP 413 from `rate_limited_total`).
     - Added `TestThrottledRejectLogger` (verifying `1/5s` suppression and `suppressed=2` rollover).

## Verification Output Summary

- `Push-Location gateway; go test -count=1 -v ./internal/budget/... ./internal/ingest/... ./internal/otlp/... ./internal/promwrite/... ./internal/jsoningest/... ./cmd/gateway/...` → **PASS** (`TEST_EXIT=0`):
  - `ok github.com/abhimanyu840/Zenvora/gateway/internal/budget 1.395s`
  - `ok github.com/abhimanyu840/Zenvora/gateway/internal/ingest 0.243s`
  - `ok github.com/abhimanyu840/Zenvora/gateway/internal/otlp 0.229s`
  - `ok github.com/abhimanyu840/Zenvora/gateway/internal/promwrite 0.164s`
  - `ok github.com/abhimanyu840/Zenvora/gateway/internal/jsoningest 0.250s`
  - `ok github.com/abhimanyu840/Zenvora/gateway/cmd/gateway 0.200s`
- `go vet ./...` → **PASS** (`VET_EXIT=0`).
- `go build ./cmd/gateway/...` → **PASS** (`BUILD_EXIT=0`; removed emitted `gateway/gateway.exe`).
- `go test -count=1 ./...` → **PASS** (`ALL_EXIT=0`; all 10 tested gateway packages ok; `cmd/pki` has no test files).
- `go test -race -count=1 ./internal/budget/... ./internal/ingest/... ./internal/otlp/... ./internal/promwrite/... ./internal/jsoningest/... ./cmd/gateway/...` → **SKIPPED/BLOCKED** (`RACE_EXIT=1`: `cc1.exe: sorry, unimplemented: 64-bit mode not compiled in`; runs in Linux CI).
- `git diff --stat gateway/go.mod` → `gateway/go.mod | 14 +++++++-------` (identical to baseline pre-existing diff noted in `19a-01-SUMMARY.md`; zero new Go dependencies added).

## Deviations from Plan

1. **Commits held (`commits: []`):** Stayed on `main` (`ad2a0f7`) with pre-existing dirty edits and Wave 1 (`19a-01`) uncommitted edits left intact in the working tree.
2. **Split `otlp.Server.SetGRPCRejectCallback`:** `otlp.Server` handles both gRPC and HTTP traffic. Adding an optional `SetGRPCRejectCallback` (falling back to `onReject` when nil) prevents double-counting legacy `rate_limited_total` on OTLP HTTP `429`s (already incremented by `instrumentHTTPHandler`) while still counting OTLP gRPC `ResourceExhausted` rejections exactly once.
3. **Windows `-race` unavailable:** Installed Windows `gcc` is 32-bit (`cc1.exe: sorry, unimplemented: 64-bit mode not compiled in`); `-race` remains a Linux CI gate.
4. **No `STATE.md` / `ROADMAP.md` edits:** Left untouched per execution contract.

## Known Stubs

None.

## Human Review Items

None added by Plan `19a-02`. (Prior Wave 1 item `T-19a-02` on `gateway/internal/live/valkey.go` remains open from `19a-01-SUMMARY.md`.)

## Self-Check: PASSED

- All 13 planned files exist and were updated cleanly without reverting Wave 1 (`19a-01`) edits.
- Zero new Go dependencies added (`gateway/go.mod` untouched relative to Wave 1 baseline).
- Zero `tenant_id` labels emitted in `/metrics` (verified by `TestGatewayHealthReadyzAndMetrics` and `TestBudgetRejectionsMatrixAndRateLimitedAccounting`).
- Emitted `gateway/gateway.exe` removed after build check.

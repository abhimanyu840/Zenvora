# gateway/internal/budget

## Overview

Per-tenant resource budget limiter (`package budget`) enforcing request-rate token buckets (RPS + burst), in-flight concurrency caps, and CPU/wall-time token buckets for CEL mapping transforms, backed by a bounded LRU tenant table.

Source file: [limiter.go](./limiter.go).

## Interface

- **Types & Constants**
  - `[limiter.go:RejectReason]` — `ReasonNone` (`""`), `ReasonRPS` (`"rps"`), `ReasonInFlight` (`"inflight"`), `ReasonCPUBudget` (`"cpu_budget"`), `ReasonBodySize` (`"body_size"`).
  - `[limiter.go:RejectFunc]` — `func(profile string, reason RejectReason, tenantID string)`.
  - `[limiter.go:Config]` & `[limiter.go:DefaultConfig]`.
  - Default HTTP constants: `DefaultRequestsPerSecond` (`200`), `DefaultBurst` (`400`), `DefaultMaxInFlight` (`32`), `DefaultCPUMsPerSecond` (`200`), `DefaultCPUMsBurst` (`400`), `DefaultMaxTenants` (`10_000`), `DefaultRetryAfterSeconds` (`1`), `DefaultMaxBodyBytes` (`16 << 20`, 16 MiB).
  - Default agent mTLS gRPC constants: `DefaultAgentRequestsPerSecond` (`1000`), `DefaultAgentBurst` (`2000`), `DefaultAgentMaxInFlight` (`128`).
- **Config Loaders**
  - `[limiter.go:FromEnv]` — reads `ZENVORA_TENANT_RPS`, `ZENVORA_TENANT_BURST`, `ZENVORA_TENANT_MAX_INFLIGHT`, `ZENVORA_TENANT_CPU_MS_PER_SEC`, `ZENVORA_TENANT_CPU_MS_BURST`.
  - `[limiter.go:AgentFromEnv]` — reads `ZENVORA_AGENT_TENANT_RPS`, `ZENVORA_AGENT_TENANT_BURST`, `ZENVORA_AGENT_TENANT_MAX_INFLIGHT`.
  - `[limiter.go:MaxBodyBytesFromEnv]` — parses positive `int64` body cap from an arbitrary env var with fallback.
- **Limiter & HTTP Helper**
  - `[limiter.go:NewLimiter]`, `[limiter.go:Limiter.Acquire]`, `[limiter.go:Limiter.AcquireWithReason]`.
  - `[limiter.go:Limiter.AllowCPU]`, `[limiter.go:Limiter.ConsumeCPU]`.
  - `[limiter.go:Limiter.TenantCount]`.
  - `[limiter.go:WriteHTTPTooManyRequests]` — writes HTTP `429` with `Retry-After` header and JSON error body.

## Invariants

- `[limiter.go:Limiter.AcquireWithReason]` & `[limiter.go:Limiter.AllowCPU]`: blank/empty `tenantID` fails closed (rejected).
- `[limiter.go:Limiter.AcquireWithReason]`: returned `release` closure uses `sync.Once` so repeated calls decrement `inFlight` at most once and never below `0`.
- `[limiter.go:Limiter.ConsumeCPU]`: negative CPU token debt is clamped at `-cfg.CPUMsBurst` so a single stalled evaluation cannot permanently lock out a tenant.
- `[limiter.go:Limiter.getOrCreateEntryLocked]`: LRU tenant table size is strictly capped at `cfg.MaxTenants` (default `10,000`); evicts least-recently-used entry when full.
- `[limiter.go:normalizeConfig]`: non-positive, `NaN`, or `Inf` numeric settings fall back to `DefaultConfig()`; invalid `CPUMsBurst` defaults to `2 * CPUMsPerSecond`.
- `[limiter.go:RejectFunc]`: contract warns implementers must never attach `tenantID` as a Prometheus label.

## Side Effects

- `[limiter.go:FromEnv]`, `[limiter.go:AgentFromEnv]`, `[limiter.go:MaxBodyBytesFromEnv]`: read process environment variables.
- `[limiter.go:Limiter]`: mutates mutex-protected in-memory LRU list and tenant bucket map using `time.Now()`.
- `[limiter.go:WriteHTTPTooManyRequests]`: writes `Retry-After`, `Content-Type: application/json`, HTTP status `429`, and JSON body to `http.ResponseWriter`.

## Verification

- Windows (PowerShell): `cd gateway; go test ./...`
- Linux / CI: `cd gateway && go test ./...`

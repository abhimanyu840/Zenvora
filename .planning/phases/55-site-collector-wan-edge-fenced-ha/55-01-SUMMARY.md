---
phase: 55-site-collector-wan-edge-fenced-ha
plan: 01
subsystem: collectors-runtime
tags:
  - go
  - collectors
  - circuit-breaker
  - rate-limiting
  - vault
  - redaction
dependency-graph:
  requires: []
  provides:
    - collectors/internal/runtime.Runner
    - collectors/internal/runtime.CircuitBreaker
    - collectors/internal/runtime.TargetHealth
    - collectors/internal/runtime.ClassifyError
    - collectors/internal/ratelimit.TargetLimiter.BackoffWithJitter
    - collectors/internal/vault.SecretRefSafeError
    - collectors/internal/vault.RedactSecretError
  affects:
    - collectors/cmd/collectors/main.go
tech-stack:
  added: []
  patterns:
    - bounded-worker-pool
    - circuit-breaker-closed-open-half-open
    - equal-jitter-exponential-backoff
    - bounded-map-idle-ttl-eviction
    - non-unwrappable-sentinel-preserving-error
key-files:
  created:
    - collectors/internal/runtime/runner.go
    - collectors/internal/runtime/runner_test.go
  modified:
    - collectors/internal/ratelimit/limiter.go
    - collectors/internal/ratelimit/limiter_test.go
    - collectors/internal/vault/provider.go
    - collectors/internal/vault/provider_test.go
decisions:
  - "Zero new external dependencies in collectors/go.mod (D-55-01); used Go stdlib math/rand/v2, regexp, sort, sync, time only."
  - "Kept NewTargetLimiter signature unchanged and added NewTargetLimiterWithBounds + EvictIdle + Len for backwards compatibility."
  - "Classified raw errors in Runner before calling vault.RedactSecretError so sentinel matching (context.DeadlineExceeded, vault.ErrSecretNotFound) remains accurate while TargetHealth.LastError stores only redacted strings."
  - "SecretRefSafeError.Unwrap() intentionally returns nil while Is(target) preserves ErrSecretNotFound and ErrInvalidPath sentinel matching."
metrics:
  completed: "2026-12-22"
status: complete
human_review: deferred
---

# Phase 55 Plan 01: Shared Bounded Collector Runtime, Jittered Backoff & Vault Secret Error Redaction Summary

Implemented the shared bounded agentless collector runtime (`collectors/internal/runtime/runner.go`), jittered backoff plus bounded map / idle-TTL eviction (`collectors/internal/ratelimit/limiter.go`), and non-unwrappable secret-ref redaction (`collectors/internal/vault/provider.go`) with zero new entries in `collectors/go.mod`.

## Changes Made

### Task 1: Bounded Runner, CircuitBreaker, TargetHealth & Error Classification
- **Created** `collectors/internal/runtime/runner.go` (stdlib + internal `ratelimit` and `vault` only, zero third-party deps):
  - `RunnerConfig` with defaults (`MaxConcurrentJobs=32`, `TargetTimeout=15s`, `FailureThreshold=5`, `Cooldown=60s`).
  - `ErrorClass` taxonomy (`auth`, `timeout`, `network`, `ssrf`, `parse`, `rate_limit`, `unknown`) and `ClassifyError(err)`.
  - `CircuitBreaker` state machine (`closed` -> `open` -> `half_open`, single probe per cooldown window).
  - `TargetKey`, `TargetHealth`, `HealthSummary`, `TargetJob`, `JobFunc`.
  - `Runner.ExecuteTarget`, `ExecuteTargetWithRedaction`, `ExecuteBatch` (bounded semaphore pool), `HealthSnapshot` (sorted copy-safe slice), and `Summary`.
  - Classifies raw errors before redacting via `vault.RedactSecretError` so sentinel checks stay accurate while `TargetHealth.LastError` and returned errors never leak `secret_ref`, Vault paths, or secret values.
- **Created** `collectors/internal/runtime/runner_test.go` (5 tests + 9 `TestClassifyError` subtests):
  - `TestRunner_ExecuteBatch_ConcurrencyCap`
  - `TestRunner_TargetTimeout`
  - `TestRunner_CircuitBreakerLifecycle`
  - `TestClassifyError` (9 subtests)
  - `TestRunner_RedactsSecretsInHealthSnapshot`

### Task 2: `[HUMAN REVIEW]` Jittered Backoff, Bounded Limiter Map & Vault `SecretRefSafeError`
- **Modified** `collectors/internal/ratelimit/limiter.go`:
  - Added `DefaultMaxKeys = 4096` and `DefaultIdleTTL = 15 * time.Minute`.
  - Stored `limiterEntry{lim, lastUsed}` with idle-TTL eviction and oldest-entry eviction when `len(limiters) >= maxKeys`.
  - Added `NewTargetLimiterWithBounds`, `EvictIdle`, and `Len` while preserving `NewTargetLimiter`.
  - Added `BackoffWithJitter(attempt int) time.Duration` reusing `l.Backoff(attempt)` with Go stdlib `math/rand/v2` equal jitter (`d/2 + rand[0, d/2]`) capped at `l.maxBackoff`.
- **Modified** `collectors/internal/ratelimit/limiter_test.go`:
  - Added `TestTargetLimiter_BackoffWithJitter` and `TestTargetLimiter_BoundedMapAndIdleEviction`.
- **Modified** `collectors/internal/vault/provider.go`:
  - Added `SecretRefSafeError` (`Unwrap()` returns `nil`; `Is(target)` preserves sentinel matching for `ErrSecretNotFound` and `ErrInvalidPath`).
  - Added `RedactSecretError(err, secretRef, secretValues...)` stripping `secretRef`, `tenants/...` paths, and non-empty secret values with `"[REDACTED]"`.
  - Wrapped path-interpolated errors in `VaultKV2Provider.GetSecret` and `StaticDevProvider.GetSecret` using `safeNotFoundError()` and `RedactSecretError(...)`.
- **Modified** `collectors/internal/vault/provider_test.go`:
  - Added `TestSecretRefSafeError_AndRedactSecretError` verifying `errors.Is`, `errors.Unwrap() == nil`, `StaticDevProvider.GetSecret`, `VaultKV2Provider.GetSecret` (500 error body), and direct `RedactSecretError`.

## Verification

Command run in Windows PowerShell 5.1:

```powershell
Push-Location collectors; go test -v -count=1 ./internal/runtime/... ./internal/ratelimit/... ./internal/vault/...; $testExit = $LASTEXITCODE; go vet ./internal/runtime/... ./internal/ratelimit/... ./internal/vault/...; $vetExit = $LASTEXITCODE; Pop-Location; Write-Output "TEST_EXIT=$testExit VET_EXIT=$vetExit"
```

Results:
- `TEST_EXIT=0`
- `VET_EXIT=0`
- `github.com/abhimanyu840/Zenvora/collectors/internal/runtime`: PASS (`1.414s`) — 5 top-level tests (9 subtests) passed.
- `github.com/abhimanyu840/Zenvora/collectors/internal/ratelimit`: PASS (`0.388s`) — 3 top-level tests passed.
- `github.com/abhimanyu840/Zenvora/collectors/internal/vault`: PASS (`5.258s`) — 4 top-level tests (7 subtests) passed.
- Total: 12 top-level tests (16 subtests), 0 failures.
- `collectors/go.mod`: unchanged (verified via `git status --short`).

## NOT RUN / Deferred Items

- `go test -race ./...`: **NOT RUN** on Windows (deferred to Linux/CI / real-server validation).
- `[HUMAN REVIEW]` security sign-off for `collectors/internal/vault/provider.go` (`SecretRefSafeError`, `RedactSecretError`, `GetSecret` error wrapping) and `collectors/internal/ratelimit/limiter.go` / `collectors/internal/runtime/runner.go` (`T-55-01`, `T-55-04`): **DEFERRED** to real-server validation (`docs/validation/real-server-validation-register.md`). Not self-approved.
- Git commit / push: **NOT RUN** (per orchestrator instructions).

## Deviations from Plan

None. All owned files updated as specified; `collectors/go.mod` and `agent/` untouched.

## Self-Check: PASSED
- All 6 owned source/test files exist and match `git status --short`.
- `go test -v -count=1` and `go vet` exited 0.

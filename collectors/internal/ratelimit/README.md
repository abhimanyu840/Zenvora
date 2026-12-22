# Rate Limiter (`internal/ratelimit`)

## Overview

Provides a thread-safe per-key token-bucket rate limiter backed by `golang.org/x/time/rate` and a bounded exponential backoff calculator for poll retries.

## Interface

- [`TargetLimiter`](limiter.go) (`limiter.go:TargetLimiter`) — Mutex-protected map of per-key `*rate.Limiter` instances sharing uniform RPS, burst, and backoff parameters.
- [`NewTargetLimiter`](limiter.go) (`limiter.go:NewTargetLimiter`) — Constructs a `TargetLimiter` with defaults applied for non-positive/inverted inputs.
- [`TargetLimiter.Wait`](limiter.go) (`limiter.go:Wait`) — Blocks until a token is available for `key` or `ctx` is canceled.
- [`TargetLimiter.Allow`](limiter.go) (`limiter.go:Allow`) — Non-blocking check returning whether a token is immediately available for `key`.
- [`TargetLimiter.Backoff`](limiter.go) (`limiter.go:Backoff`) — Returns a bounded exponential backoff duration for zero-based `attempt`.

## Invariants

- Non-positive `rps` defaults to `1`, non-positive `burst` defaults to `1`, non-positive `baseBackoff` defaults to `500ms`, and `maxBackoff < baseBackoff` is clamped to `baseBackoff` (`limiter.go:NewTargetLimiter`).
- `Backoff(attempt)` returns `baseBackoff` for `attempt <= 0`, doubles per attempt without overflowing past `maxBackoff/2`, and never exceeds `maxBackoff` (`limiter.go:Backoff`).
- `limiters` map has no eviction/bound; unique keys remain allocated for the lifetime of the `TargetLimiter` (`limiter.go:limiterFor`).

## Side Effects

None.

## Verification

- Windows (PowerShell): `cd collectors; go test ./...`
- Linux/CI: `cd collectors && go test ./...`

---
phase: 19a-scale-gateway-design
plan: "03"
status: complete
subsystem: gateway-live-sse-and-auth-recheck
tags: [gateway, sse, live-hub, backpressure, auth-recheck, revocation, prometheus, fastapi-proxy, human-review]
requires:
  - "19a-01"
  - "19a-02"
provides:
  - "[HUMAN REVIEW] DualAuthenticator.AuthenticateHTTPNoCache with positive LRU cache bypass and deleteCache eviction on failure/expiry/backend error/nil verifier"
  - "[HUMAN REVIEW] Tenant-indexed live.Hub (byTenant O(tenant) fan-out, zero empty-tenant wildcard) with 100/tenant and 2000 global SSE caps (429 + Retry-After), bounded 64-sample buffer, event: gap, overflowCh + sync.Once disconnect after 100 consecutive drops, 5m auth re-check (5s timeout, fail closed), and 30m max stream duration (event: reconnect)"
  - "Live SSE Prometheus metrics on :8081 /metrics (connections, cap_rejects_total{scope}, dropped_samples_total, overflow_disconnects_total, auth_disconnects_total) with zero tenant_id labels"
  - "Race-safe 550-client Go integration test (TestHub550Clients) verifying bounded heap, zero goroutine leak, backpressure gap/overflow disconnect, and auth-revocation cutoff"
  - "FastAPI SSE proxy (api/app/routers/metrics.py) forwarding sample, gap, and reconnect events and terminating cleanly on reconnect (both _relay_gateway_live_stream and stream_metrics)"
affects:
  - gateway/internal/auth
  - gateway/internal/live
  - gateway/cmd/gateway
  - api/app/routers/metrics.py
  - api/tests/test_api.py
files_modified:
  - gateway/internal/auth/bearer.go
  - gateway/internal/auth/bearer_test.go
  - gateway/internal/live/hub.go
  - gateway/internal/live/hub_test.go
  - gateway/cmd/gateway/metrics.go
  - gateway/cmd/gateway/main.go
  - gateway/cmd/gateway/listeners_test.go
  - api/app/routers/metrics.py
  - api/tests/test_api.py
commits: []
plan_head_before: ad2a0f71b74470ecef59950d228b67ee1bd5d10f
plan_head_after: ad2a0f71b74470ecef59950d228b67ee1bd5d10f
verification:
  go_test_targeted: "PASS (go test -count=1 -v ./internal/auth/... ./internal/live/... ./cmd/gateway/...; TARGETED_EXIT=0; ok auth 0.332s/0.496s, ok live 2.209s, ok cmd/gateway 0.201s)"
  go_test_all: "PASS (go test -count=1 ./... across all 10 tested gateway packages; cmd/pki has no test files; ALL_EXIT=0)"
  go_vet_all: "PASS (go vet ./...; VET_EXIT=0)"
  go_build_gateway: "PASS (go build ./cmd/gateway/...; BUILD_EXIT=0; removed emitted gateway/gateway.exe)"
  go_race: "SKIPPED/BLOCKED (RACE_EXIT=1: cc1.exe: sorry, unimplemented: 64-bit mode not compiled in; local Windows gcc is 32-bit; runs in Linux CI)"
  hub_550_clients: "PASS (healthy=500 stalled=50 healthySamples=15966 dropped=133567 overflowDisc=459 authDisc=20 revokedSeen=20 goroutines=3->3 heapDelta=2090328B in 0.75s)"
  pytest_api_all: "PASS (api\\.venv\\Scripts\\python.exe -m pytest api/tests/test_api.py -q: 7 passed, 2 warnings in 2.75s; run prior to E501 line-wrap)"
  pytest_api_stream: "PASS (api\\.venv\\Scripts\\python.exe -m pytest api/tests/test_api.py -k stream -q: 2 passed, 5 deselected, 2 warnings in 1.49s; after E501 line-wrap)"
  ruff_check: "PASS (api\\.venv\\Scripts\\ruff.exe check api/app/routers/metrics.py api/tests/test_api.py: All checks passed!; RUFF_EXIT=0)"
  dep_files_diff: "UNCHANGED_FROM_BASELINE (gateway/go.mod | 14 +++++++-------; api/pyproject.toml | 4 ++--; 0 new Go or Python dependencies added)"
deviations:
  - "Commits held (commits: []): baseline HEAD is ad2a0f7 on protected branch main; all pre-existing, Wave 1 (19a-01), and Wave 2 (19a-02) uncommitted edits were preserved intact in the working tree."
  - "Added `if evt.event == \"reconnect\": return` guard in `stream_metrics` (`api/app/routers/metrics.py`) in addition to `_relay_gateway_live_stream` so the FastAPI `/api/v1/metrics/stream?source=gateway` endpoint closes cleanly after forwarding `event: reconnect` instead of falling through into the ClickHouse polling loop while the browser is still connected."
  - "Updated `TestHub550Clients` to use default `SubBuffer: 64` and `MaxConsecDrops: 100` in three phases (paced healthy burst -> token revocation cutoff -> unpaced stalled overflow burst) after the initial `SubBuffer: 8 / MaxConsecDrops: 20` unpaced burst overflowed 549/550 clients before the 200ms auth re-check tick fired."
  - "Windows `-race` unavailable: local Windows `gcc` lacks 64-bit mode (`cc1.exe: sorry, unimplemented: 64-bit mode not compiled in`); `-race` remains a Linux CI gate."
  - "Did not modify `STATE.md`, `ROADMAP.md`, or parallel sibling `19a-05` files (`tests/load/*`, `scripts/run-scale-benchmark.*`, `docs/sizing.md`)."
human_review_items:
  - "Task 1 / T-19a-09 [HUMAN REVIEW] `gateway/internal/auth/bearer.go`: Verify `AuthenticateHTTPNoCache` always bypasses positive LRU cache for Bearer tokens, calls `deleteCache(tokenHash)` on `verifier == nil`, verifier error, `!ok`, empty `tenantID`, and expired tokens, fails closed (`ErrUnauthenticated` / `ErrAuthBackend`), and shares identical mTLS SPIFFE SAN precedence with `AuthenticateHTTP`."
  - "Task 2 / T-19a-09, T-19a-10, T-19a-11 [HUMAN REVIEW] `gateway/internal/live/hub.go`: Verify `byTenant` tenant isolation (zero empty-tenant wildcard on subscribe and publish), atomic per-tenant (`100`) and global (`2,000`) connection caps, `overflowCh` + `sync.Once` disconnect (publisher never closes `sub.ch`), 5m auth re-check with 5s timeout failing closed on any error or `recheckID.TenantID != tenantID`, `X-Internal-Live-Key` `subtle.ConstantTimeCompare` re-check, and 30m max stream lifetime emitting `event: reconnect`."
metrics:
  tasks_completed: 3
  tasks_total: 3
  completed_date: "2026-12-20"
---

# Phase 19a Plan 03: Hardened Live SSE Hub, Auth Re-check & Proxy Forwarding Summary

**Hardened live SSE fan-out (`GW-03` `[HUMAN REVIEW]`): added cache-bypassing `DualAuthenticator.AuthenticateHTTPNoCache` with revoked-token eviction, refactored `live.Hub` to `byTenant` O(tenant) fan-out with per-tenant (`100`) and global (`2,000`) caps, bounded buffer (`64`), `event: gap`, safe sustained-overflow disconnect (`100` consecutive drops via `overflowCh` + `sync.Once`), `5m` auth re-check (`5s` timeout, fail closed) + `30m` max lifetime (`event: reconnect`), exported zero-`tenant_id` live `/metrics`, proved stability with `TestHub550Clients` (`goroutines 3->3`, `heapDelta ~2.0 MiB`), and updated `api/app/routers/metrics.py` to forward `gap`/`reconnect` and close cleanly on `reconnect`.**

## Tasks Completed

1. **Task 1 (TDD) — `[HUMAN REVIEW]` `AuthenticateHTTPNoCache` with revoked-token cache eviction**
   - Added TDD tests in `gateway/internal/auth/bearer_test.go` (verified RED: `RED_EXIT=1`, undefined `AuthenticateHTTPNoCache`):
     - `TestAuthenticateHTTPNoCache_BypassesPositiveCacheAndEvicts`
     - `TestAuthenticateHTTPNoCache_BackendErrorFailsClosedAndEvicts`
     - `TestAuthenticateHTTPNoCache_PreservesMTLSSpiffe`
   - Updated `gateway/internal/auth/bearer.go`:
     - Extracted `authenticateHTTP(r, bypassCache)` and `extractHTTPSpiffeIdentity(r)` shared by `AuthenticateHTTP` and `AuthenticateHTTPNoCache`.
     - Factored `verifyBearer(ctx, rawToken, bypassCache)` (`AuthenticateGRPC` calls `bypassCache=false`).
     - When `bypassCache == true`, skips `lookupCache`, always invokes `a.verifier.VerifyToken`, and calls `deleteCache(tokenHash)` on `a.verifier == nil`, `err != nil`, `!ok || tenantID == ""`, or expired `expiresAt`, failing closed.
     - Added nil-safe `deleteCache(tokenHash)` removing the entry from both `a.cache` and `a.order` under `a.mu.Lock()`.
   - Verified GREEN: `go test -v ./internal/auth/...` (`GREEN_EXIT=0`).

2. **Task 2 (TDD) — `[HUMAN REVIEW]` Hardened `live.Hub`, live `/metrics`, and `TestHub550Clients`**
   - Added TDD tests in `gateway/internal/live/hub_test.go` (verified RED: `RED_EXIT=1`, undefined `ConfigFromEnv`, `NewHubWithConfig`, `rejectEmptyTenant`, `rejectNone`):
     - `TestConfigFromEnvDefaults`
     - `TestHubTenantIsolationAndNoWildcard`
     - `TestHubConnectionCaps`
     - `TestHubBackpressureGapAndOverflowDisconnect`
     - `TestHubAuthRecheckAndMaxLifetime` (revoked bearer, backend error, tenant mismatch, max stream duration)
     - `TestHub550Clients` (10 tenants × 55 clients = 500 healthy + 50 stalled, 20 revoked, strictly race-safe atomics/mutexes)
   - Refactored `gateway/internal/live/hub.go`:
     - Added `Config`, `ConfigFromEnv()`, `NewHubWithConfig(cfg)` (defaults: `ZENVORA_LIVE_SUB_BUFFER=64`, `ZENVORA_LIVE_MAX_CONSEC_DROPS=100`, `ZENVORA_LIVE_MAX_CONNS_PER_TENANT=100`, `ZENVORA_LIVE_MAX_CONNS_TOTAL=2000`, `ZENVORA_LIVE_AUTH_RECHECK_INTERVAL=5m`, `ZENVORA_LIVE_MAX_STREAM_DURATION=30m`, `ZENVORA_LIVE_INTERNAL_KEY`).
     - Replaced flat `subscribers` map with `byTenant map[string]map[*subscriber]struct{}` + `totalConns int` for O(tenant) fan-out; rejected empty `tenantID` on both subscribe and publish; pruned empty tenant maps on `unsubscribe`.
     - Enforced per-tenant and global caps atomically inside `trySubscribe`, returning HTTP `429` + `Retry-After: 5` via `budget.WriteHTTPTooManyRequests(w, 5)` and incrementing `tenantCapRejects` / `globalCapRejects`.
     - Added `overflowCh chan struct{}`, `overflowOnce sync.Once`, `pendingDrops atomic.Uint64`, and `consecDrops atomic.Uint64`; publisher never closes `sub.ch`, drops newest on full, resets `consecDrops` on send, closes `overflowCh` and increments `overflowDisconnectsTotal` exactly once at `MaxConsecDrops`.
     - Prioritized `<-sub.overflowCh` and `<-r.Context().Done()` before draining `sub.ch`; flushed `event: gap\ndata: {"dropped":N}\n\n` before next sample or keepalive; re-checked auth on `recheckTicker.C` with `5s` timeout (`AuthenticateHTTPNoCache(r.Clone(recheckCtx))` verifying `TenantID == tenantID`, or `subtle.ConstantTimeCompare` for `usedInternalKey`), emitting `event: reconnect\ndata: {"reason":"auth_invalid"}\n\n` and failing closed (skipping false `authDisconnectsTotal` increments when `r.Context().Err() != nil`); closed cleanly with `event: reconnect\ndata: {"reason":"max_duration"}\n\n` on `maxTimer.C`.
     - Exposed `Hub.ConnectionCount()` and `Hub.Stats() Stats`.
   - Wired `live.NewHubWithConfig(live.ConfigFromEnv())` and `metrics.SetLiveStatsProvider(liveHub.Stats)` in `gateway/cmd/gateway/main.go`.
   - Emitted `zenvora_pipeline_live_connections`, `zenvora_pipeline_live_cap_rejects_total{scope="tenant|global"}`, `zenvora_pipeline_live_dropped_samples_total`, `zenvora_pipeline_live_overflow_disconnects_total`, and `zenvora_pipeline_live_auth_disconnects_total` in `gateway/cmd/gateway/metrics.go` with zero `tenant_id` labels.
   - Added `TestLiveMetricsExportedWithoutTenantID` in `gateway/cmd/gateway/listeners_test.go`.

3. **Task 3 (TDD) — FastAPI SSE proxy `event: gap` and `event: reconnect` forwarding**
   - Added `test_stream_gateway_proxy_forwards_gap_and_reconnect` in `api/tests/test_api.py` (verified RED: `RED_EXIT=1`, `['sample', 'sample'] == ['sample', 'gap', 'reconnect']`).
   - Updated `_relay_gateway_live_stream` in `api/app/routers/metrics.py` to accept `event_name in ("sample", "gap", "reconnect")`, preserve `id=str(payload.get("timestamp", ""))` only for `"sample"`, and return immediately after yielding `"reconnect"`.
   - Added `if evt.event == "reconnect": return` in `stream_metrics` so `/api/v1/metrics/stream?source=gateway` terminates cleanly instead of falling through into ClickHouse polling.
   - Wrapped E501 lines in both files so `ruff check` passes cleanly.

## Verification Output Summary

- `Push-Location gateway; go test -count=1 -v ./internal/auth/... ./internal/live/... ./cmd/gateway/...` → **PASS** (`TARGETED_EXIT=0`):
  - `ok github.com/abhimanyu840/Zenvora/gateway/internal/auth` (all tests pass, incl. 3 new `AuthenticateHTTPNoCache` tests)
  - `ok github.com/abhimanyu840/Zenvora/gateway/internal/live 2.209s` (`TestHub550Clients`: `healthy=500 stalled=50 healthySamples=15966 dropped=133567 overflowDisc=459 authDisc=20 revokedSeen=20 goroutines=3->3 heapDelta=2090328B` in `0.75s`)
  - `ok github.com/abhimanyu840/Zenvora/gateway/cmd/gateway 0.201s` (incl. `TestLiveMetricsExportedWithoutTenantID`)
- `go test -count=1 ./...` → **PASS** (`ALL_EXIT=0`; 10 tested gateway packages ok; `cmd/pki` has no test files).
- `go vet ./...` → **PASS** (`VET_EXIT=0`).
- `go build ./cmd/gateway/...` → **PASS** (`BUILD_EXIT=0`; removed emitted `gateway/gateway.exe`).
- `go test -race -count=1 ./internal/auth/...` → **SKIPPED/BLOCKED** (`RACE_EXIT=1`: `cc1.exe: sorry, unimplemented: 64-bit mode not compiled in`; local Windows `gcc` is 32-bit; runs in Linux CI).
- `api\.venv\Scripts\python.exe -m pytest api/tests/test_api.py -q` → **PASS** (`7 passed, 2 warnings in 2.75s`; before E501 wrap).
- `api\.venv\Scripts\python.exe -m pytest api/tests/test_api.py -k stream -q` → **PASS** (`2 passed, 5 deselected, 2 warnings in 1.49s`; after E501 wrap).
- `api\.venv\Scripts\ruff.exe check api/app/routers/metrics.py api/tests/test_api.py` → **PASS** (`All checks passed!`, `RUFF_EXIT=0`).
- `git diff --stat gateway/go.mod api/pyproject.toml` → `api/pyproject.toml | 4 ++--`, `gateway/go.mod | 14 +++++++-------` (identical to baseline; zero new dependencies added).

## Deviations from Plan

1. **Commits held (`commits: []`):** Stayed on `main` (`ad2a0f7`); pre-existing, Wave 1 (`19a-01`), and Wave 2 (`19a-02`) uncommitted edits left intact in the working tree.
2. **Closed outer `stream_metrics` generator on `reconnect`:** Added `if evt.event == "reconnect": return` in `api/app/routers/metrics.py` so the HTTP SSE response closes cleanly rather than falling through to ClickHouse polling when `_relay_gateway_live_stream` stops after forwarding `event: reconnect`.
3. **3-phase `TestHub550Clients` pacing:** Used default `SubBuffer=64` and `MaxConsecDrops=100` across paced healthy delivery → revocation cutoff → unpaced overflow burst so healthy/revoked clients are not prematurely disconnected by an extreme initial burst before the `200ms` auth re-check tick fires.
4. **Windows `-race` unavailable:** Installed Windows `gcc` is 32-bit (`cc1.exe: sorry, unimplemented: 64-bit mode not compiled in`); `-race` remains a Linux CI gate.

## Human Review Items

- **`gateway/internal/auth/bearer.go` (`T-19a-09` `[HUMAN REVIEW]`):** Review `AuthenticateHTTPNoCache`, `verifyBearer(ctx, rawToken, bypassCache)`, and `deleteCache(tokenHash)` for strict cache bypass, revocation/expiry/error/nil-verifier eviction, fail-closed error mapping, and identical mTLS SPIFFE SAN handling.
- **`gateway/internal/live/hub.go` (`T-19a-09`, `T-19a-10`, `T-19a-11` `[HUMAN REVIEW]`):** Review `byTenant` tenant isolation (zero empty-tenant wildcard), atomic connection cap checks, `overflowCh` + `sync.Once` disconnect safety (never closing `sub.ch` from publishers), `5m` auth re-check with `5s` timeout failing closed on error or tenant mismatch, `X-Internal-Live-Key` constant-time re-check, and `30m` max stream lifetime.
- *(Prior Wave 1 item `T-19a-02` on `gateway/internal/live/valkey.go` remains open from `19a-01-SUMMARY.md`.)*

## Known Stubs

None.

## Self-Check: PASSED

- All 9 planned files exist and were updated cleanly without reverting pre-existing, Wave 1, or Wave 2 edits.
- Zero new Go or Python dependencies added.
- Zero `tenant_id` labels emitted in `/metrics` (verified by `TestLiveMetricsExportedWithoutTenantID`).
- `STATE.md`, `ROADMAP.md`, and sibling `19a-05` files (`tests/load/*`, `scripts/run-scale-benchmark.*`, `docs/sizing.md`) were not modified.
- Emitted `gateway/gateway.exe` removed after build check.

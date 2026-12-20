---
phase: 19a-scale-gateway-design
plan: "03"
type: execute
wave: 3
depends_on:
  - "19a-01"
  - "19a-02"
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
autonomous: false
requirements:
  - GW-03

estimate:
  tokens: 70000
  raw_tokens: 50000
  tasks: 3
  confidence: med

must_haves:
  truths:
    - "[HUMAN REVIEW] DualAuthenticator.AuthenticateHTTPNoCache skips positive LRU cache, evicts revoked tokens from cache on failure/expiry/error, enforces a 5s timeout in live.Hub re-checks, verifies tenant unchanged, and fails closed"
    - "live.Hub indexes subscribers by tenantID (O(tenant) fan-out with zero empty-tenant wildcard), enforces 100 per-tenant and 2,000 global SSE connection caps returning HTTP 429 + Retry-After, keeps bounded subscriber buffer (default 64), emits event: gap on overflow, disconnects after 100 consecutive drops via overflowCh + sync.Once (never closing sub.ch from publisher), re-checks auth every 5 min, and closes cleanly with event: reconnect after 30 min max stream lifetime"
    - "Gateway :8081 /metrics exports zenvora_pipeline_live_connections, live_cap_rejects_total{scope='tenant|global'}, live_dropped_samples_total, live_overflow_disconnects_total, and live_auth_disconnects_total with zero tenant_id labels"
    - "550-client race-safe Go integration test in gateway/internal/live/hub_test.go passes locally with bounded heap growth, zero goroutine leak after close, gap/overflow disconnect, and auth-revocation cutoff"
    - "API SSE proxy api/app/routers/metrics.py forwards event: gap and event: reconnect (closing cleanly after reconnect) instead of silently dropping non-sample events"
  artifacts:
    - path: "gateway/internal/auth/bearer.go"
      provides: "AuthenticateHTTPNoCache + deleteCache eviction for fail-closed revocation re-checks"
      contains: "AuthenticateHTTPNoCache"
    - path: "gateway/internal/live/hub.go"
      provides: "Tenant-indexed live.Hub with connection caps, overflowCh + sync.Once disconnect, event: gap, 5m auth re-check, and 30m max lifetime"
      contains: "byTenant"
    - path: "gateway/internal/live/hub_test.go"
      provides: "Race-safe 550-client SSE load, leak, backpressure, cap, and auth-revocation integration test"
      contains: "TestHub550Clients"
    - path: "api/app/routers/metrics.py"
      provides: "SSE proxy forwarding sample, gap, and reconnect events"
      contains: "reconnect"
  key_links:
    - from: "gateway/internal/live/hub.go"
      to: "gateway/internal/auth/bearer.go"
      via: "dualAuth.AuthenticateHTTPNoCache(r.Clone(recheckCtx)) on 5m recheckTicker with 5s timeout"
    - from: "gateway/cmd/gateway/main.go"
      to: "gateway/cmd/gateway/metrics.go"
      via: "live.Hub stats provider wired into ServeMetrics emitting zenvora_pipeline_live_* with zero tenant_id labels"
    - from: "api/app/routers/metrics.py"
      to: "gateway/internal/live/hub.go"
      via: "_relay_gateway_live_stream forwarding sample, gap, and reconnect SSE events from /v1/live/stream"
---

<objective>
Harden live SSE fan-out (`GW-03` `[HUMAN REVIEW]`): add cache-bypassing `DualAuthenticator.AuthenticateHTTPNoCache` with revoked-token eviction, refactor `live.Hub` to `byTenant` O(tenant) fan-out with per-tenant (`100`) and global (`2,000`) caps, bounded buffer (`64`), `event: gap`, safe sustained-overflow disconnect (`100` consecutive drops via `overflowCh` + `sync.Once`), `5 min` auth re-check + `30 min` max stream lifetime (`event: reconnect`), export live `/metrics` counters/gauges, prove stability with a `550`-client race-safe Go test, and fix `api/app/routers/metrics.py:91` so SSE proxy forwards `gap` and `reconnect`.

Purpose: Eliminate cross-tenant wildcard risk, O(all-tenants) lock contention, memory/goroutine exhaustion from stalled clients, indefinitely-lived revoked SSE tokens, and silent dropping of `gap`/`reconnect` events in the FastAPI SSE proxy.
Output: Hardened `bearer.go`, `hub.go`, `metrics.go`, `api/app/routers/metrics.py`, and passing Go + Python tests including `TestHub550Clients`.
</objective>

<execution_context>
@~/.gemini/antigravity/gsd-core/workflows/execute-plan.md
@~/.gemini/antigravity/gsd-core/templates/summary.md
</execution_context>

<context>
@.planning/phases/19a-scale-gateway-design/19a-CONTEXT.md
@.planning/phases/19a-scale-gateway-design/19a-RESEARCH.md
@.planning/phases/19a-scale-gateway-design/19a-PATTERNS.md

@gateway/internal/auth/bearer.go
@gateway/internal/auth/bearer_test.go
@gateway/internal/live/hub.go
@gateway/internal/live/hub_test.go
@gateway/cmd/gateway/metrics.go
@gateway/cmd/gateway/main.go
@api/app/routers/metrics.py
@api/tests/test_api.py
</context>

<tasks>

<task type="auto" tdd="true">
  <name>Task 1: [HUMAN REVIEW] Add AuthenticateHTTPNoCache with revoked-token cache eviction</name>
  <files>gateway/internal/auth/bearer.go, gateway/internal/auth/bearer_test.go</files>
  <read_first>
    - gateway/internal/auth/bearer.go
    - gateway/internal/auth/bearer_test.go
    - .planning/phases/19a-scale-gateway-design/19a-CONTEXT.md (decision D-14)
  </read_first>
  <behavior>
    - TestAuthenticateHTTPNoCache_BypassesPositiveCacheAndEvicts: after a valid Bearer token is cached by `AuthenticateHTTP`, revoking it in `mockTokenVerifier` causes `AuthenticateHTTPNoCache` to hit the verifier, return `ErrUnauthenticated`, AND evict the hash so a subsequent `AuthenticateHTTP` also returns `ErrUnauthenticated`.
    - TestAuthenticateHTTPNoCache_BackendErrorFailsClosedAndEvicts: when `mockTokenVerifier` returns an error on re-check, `AuthenticateHTTPNoCache` returns `ErrAuthBackend` and evicts any stale cache entry.
    - TestAuthenticateHTTPNoCache_PreservesMTLSSpiffe: mTLS SPIFFE SAN peer cert validation still succeeds identically to `AuthenticateHTTP`.
  </behavior>
  <action>
Implement cache-bypassing auth re-validation in `gateway/internal/auth/bearer.go` (`[HUMAN REVIEW]` per D-14 and `AGENTS.md` security gate):
1. Factor `verifyBearer(ctx context.Context, rawToken string, bypassCache bool) (Identity, error)` from existing `verifyBearer(ctx, rawToken)`:
   - When `bypassCache == false`: keep existing cache lookup behavior unchanged.
   - When `bypassCache == true`: skip `lookupCache(tokenHash, now)`, always invoke `a.verifier.VerifyToken(ctx, tokenHash)`, and on ANY failure (`err != nil`, `!ok`, `tenantID == ""`, or expired `expiresAt`), call new helper `a.deleteCache(tokenHash)` (safe under `a.mu.Lock()`) before returning `ErrAuthBackend` / `ErrUnauthenticated`.
   - When `a.verifier == nil` and `bypassCache == true`: evict and fail closed with `ErrUnauthenticated`.
   - On success, refresh the cache entry with `a.putCache(...)`.
2. Add `AuthenticateHTTPNoCache(r *http.Request) (Identity, error)` sharing the mTLS SPIFFE SAN extraction helper with `AuthenticateHTTP(r)` and calling `a.verifyBearer(r.Context(), token, true)`.
3. Implement `deleteCache(tokenHash string)` removing the entry from both the map and LRU list (guard nil safely).
4. Add unit tests in `gateway/internal/auth/bearer_test.go` covering all `<behavior>` cases using the existing `mockTokenVerifier`.
  </action>
  <acceptance_criteria>
    - `AuthenticateHTTPNoCache` never reads from the positive LRU cache for Bearer tokens.
    - Revoked, expired, or backend-errored tokens are evicted from the cache and fail closed.
    - `mTLS` SPIFFE SAN requests continue validating cleanly.
    - `gateway/internal/auth` tests pass.
  </acceptance_criteria>
  <verify>
    <automated>Push-Location gateway; go test -v ./internal/auth/...; $rc = $LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }</automated>
    <fails_when>Non-zero exit code or any test failure in `gateway/internal/auth` (especially cache bypass or eviction assertions).</fails_when>
  </verify>
  <done>`DualAuthenticator.AuthenticateHTTPNoCache` bypasses cache, evicts revoked/errored entries, fails closed, and passes unit tests.</done>
</task>

<task type="auto" tdd="true">
  <name>Task 2: [HUMAN REVIEW] Harden live.Hub (byTenant index, caps, overflowCh, 5m re-check, 30m max, /metrics, 550-client test)</name>
  <files>gateway/internal/live/hub.go, gateway/internal/live/hub_test.go, gateway/cmd/gateway/metrics.go, gateway/cmd/gateway/main.go, gateway/cmd/gateway/listeners_test.go</files>
  <read_first>
    - gateway/internal/live/hub.go
    - gateway/internal/live/hub_test.go
    - gateway/cmd/gateway/metrics.go
    - gateway/cmd/gateway/main.go
    - gateway/cmd/gateway/listeners_test.go
    - .planning/phases/19a-scale-gateway-design/19a-CONTEXT.md (decisions D-12, D-13, D-14, D-15)
  </read_first>
  <behavior>
    - TestHubTenantIsolationAndNoWildcard: subscriber with empty `tenantID` is impossible/rejected; `PublishEnvelope` scans only `h.byTenant[tenantID]`.
    - TestHubConnectionCaps: enforces `MaxConnsPerTenant` (default `100`) and `MaxConnsTotal` (default `2000`), returning HTTP `429` + `Retry-After` and incrementing `cap_rejects_total{scope="tenant|global"}`.
    - TestHubBackpressureGapAndOverflowDisconnect: bounded buffer (`64`), drops newest on full, emits `event: gap\ndata: {"dropped":N}\n\n` on next flush, disconnects via `overflowCh` + `sync.Once` after `100` consecutive drops without panicking on concurrent publish.
    - TestHubAuthRecheckAndMaxLifetime: revoking a Bearer token disconnects the stream on the next `AuthRecheckInterval` tick with `event: reconnect` (`"auth_invalid"`); backend failure or tenant mismatch also fails closed; hitting `MaxStreamDuration` emits `event: reconnect` (`"max_duration"`) and closes cleanly; `X-Internal-Live-Key` connections re-check `subtle.ConstantTimeCompare`.
    - TestHub550Clients: spawns `550` concurrent SSE clients across `10` tenants (`55` each, `500` healthy + `50` stalled readers), bursts samples, revokes a subset of tokens, verifies healthy clients receive samples, stalled clients receive `event: gap` or disconnect, revoked clients disconnect, cancels all clients, calls `srv.CloseClientConnections()`, waits for `hub.ConnectionCount() == 0`, runs `runtime.GC()`, and asserts `NumGoroutine <= base + 10` and `HeapAlloc` delta `< 32 MiB` (all strictly race-safe with atomics/mutexes).
  </behavior>
  <action>
Refactor `gateway/internal/live/hub.go` and wire live metrics (`[HUMAN REVIEW]` per D-12, D-13, D-14, D-15):
1. Add `Config` struct and `ConfigFromEnv()` reading:
   - `ZENVORA_LIVE_SUB_BUFFER` (default `64`)
   - `ZENVORA_LIVE_MAX_CONSEC_DROPS` (default `100`)
   - `ZENVORA_LIVE_MAX_CONNS_PER_TENANT` (default `100`)
   - `ZENVORA_LIVE_MAX_CONNS_TOTAL` (default `2000`)
   - `ZENVORA_LIVE_AUTH_RECHECK_INTERVAL` (default `5m`)
   - `ZENVORA_LIVE_MAX_STREAM_DURATION` (default `30m`)
   Add `NewHubWithConfig(cfg Config) *Hub` while keeping `NewHub()` delegating to defaults.
2. Replace `subscribers map[*subscriber]struct{}` with `byTenant map[string]map[*subscriber]struct{}` and `totalConns int` for O(tenant) fan-out. Remove the empty-`tenantID` wildcard escape (`hub.go:102`) — reject empty `tenantID` on subscribe and publish.
3. Enforce per-tenant and global caps atomically inside `trySubscribe` under `h.mu.Lock()`. Return HTTP `429` with `Retry-After: 5` via `budget.WriteHTTPTooManyRequests(w, 5)` and increment `tenantCapRejects` or `globalCapRejects` atomically.
4. Add per-subscriber `overflowCh chan struct{}`, `overflowOnce sync.Once`, `pendingDrops atomic.Uint64`, and `consecDrops atomic.Uint64`. **NEVER close `sub.ch` from a publisher goroutine** (avoids send-on-closed-channel panic). On full `sub.ch`: drop newest, increment `pendingDrops`, `consecDrops`, and `h.dropsTotal`; when `consecDrops >= cfg.MaxConsecDrops`, call `sub.overflowOnce.Do(func() { close(sub.overflowCh) })` and increment `h.overflowDisconnectsTotal`. On successful send, reset `consecDrops.Store(0)`.
5. In the SSE write loop (`RegisterHTTP`):
   - Track `usedInternalKey bool` and bound `tenantID` (plus initial `Identity.Method`).
   - Flush pending gap notice (`if n := sub.pendingDrops.Swap(0); n > 0`) as `event: gap\ndata: {"dropped":<n>}\n\n` before emitting the next sample or keepalive.
   - Select on `<-sub.overflowCh` (return cleanly), `<-recheckTicker.C` (re-check auth with `recheckCtx, cancel := context.WithTimeout(r.Context(), 5*time.Second)`: for direct auth call `dualAuth.AuthenticateHTTPNoCache(r.Clone(recheckCtx))` and fail closed on ANY error or `id.TenantID != tenantID`, emitting `event: reconnect\ndata: {"reason":"auth_invalid"}\n\n` and incrementing `authDisconnectsTotal`; for `usedInternalKey` re-verify `subtle.ConstantTimeCompare` against current `h.internalKey`), and `<-maxTimer.C` (emit `event: reconnect\ndata: {"reason":"max_duration"}\n\n` and return cleanly). Defer `ticker.Stop()` and `maxTimer.Stop()`.
6. Expose `Hub.Stats() Stats` (`Connections`, `TenantCapRejects`, `GlobalCapRejects`, `DroppedSamples`, `OverflowDisconnects`, `AuthDisconnects`) and `ConnectionCount() int`.
7. In `gateway/cmd/gateway/metrics.go` and `main.go`:
   - Attach optional `liveStatsFn func() live.Stats` on `gatewayMetrics` (wired in `main.go` via `live.ConfigFromEnv()`).
   - Emit on `:8081 /metrics` (ZERO `tenant_id` labels): `zenvora_pipeline_live_connections`, `zenvora_pipeline_live_cap_rejects_total{scope="tenant"}`, `zenvora_pipeline_live_cap_rejects_total{scope="global"}`, `zenvora_pipeline_live_dropped_samples_total`, `zenvora_pipeline_live_overflow_disconnects_total`, and `zenvora_pipeline_live_auth_disconnects_total`.
   - Extend `listeners_test.go` to verify all live metrics lines and absence of `tenant_id`.
8. Write all tests in `gateway/internal/live/hub_test.go` including `TestHub550Clients` (`go test -race` safe). Note explicitly in SUMMARY that `go test -race` runs in Linux CI (local Windows lacks 64-bit CGO gcc).
  </action>
  <acceptance_criteria>
    - `hub.go` uses `byTenant` map with zero empty-tenant wildcard escape and never closes `sub.ch` from publisher goroutines.
    - All 6 `ZENVORA_LIVE_*` env vars are wired with the exact defaults (`64`, `100`, `100`, `2000`, `5m`, `30m`).
    - `:8081 /metrics` exports all 5 live metric families with zero `tenant_id` labels.
    - `TestHub550Clients` passes locally with zero goroutine leak (`<= base + 10`) and bounded heap delta (`< 32 MiB`).
  </acceptance_criteria>
  <verify>
    <automated>Push-Location gateway; go test -v ./internal/live/... ./cmd/gateway/...; $rc = $LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }</automated>
    <fails_when>Non-zero exit code, any panic, goroutine leak or heap assertion failure in `TestHub550Clients`, `tenant_id` in `/metrics`, or failure in cap/gap/auth-recheck tests.</fails_when>
  </verify>
  <done>Hardened `live.Hub`, live `/metrics`, and `TestHub550Clients` pass locally (with `-race` queued for Linux CI).</done>
</task>

<task type="auto" tdd="true">
  <name>Task 3: Update FastAPI SSE proxy to forward event: gap and event: reconnect</name>
  <files>api/app/routers/metrics.py, api/tests/test_api.py</files>
  <read_first>
    - api/app/routers/metrics.py (lines 55-120)
    - api/tests/test_api.py
    - .planning/phases/19a-scale-gateway-design/19a-RESEARCH.md (Pitfall 1)
  </read_first>
  <behavior>
    - When gateway SSE stream emits `event: sample`, proxy yields `ServerSentEvent(event="sample", data=payload, id=...)` unchanged.
    - When gateway SSE stream emits `event: gap`, proxy yields `ServerSentEvent(event="gap", data=payload)` instead of silently dropping it.
    - When gateway SSE stream emits `event: reconnect`, proxy yields `ServerSentEvent(event="reconnect", data=payload)` and immediately returns so the client reconnects and re-authenticates with FastAPI.
  </behavior>
  <action>
Fix the silent SSE event drop in `api/app/routers/metrics.py` (line 91, Pitfall 1):
1. Update `_relay_gateway_live_stream` so `if data_lines and event_name in ("sample", "gap", "reconnect"):`:
   - Parse JSON payload (ignoring malformed JSON defensively as before).
   - Yield `ServerSentEvent(data=payload, event=event_name, id=str(payload.get("timestamp", "")) if event_name == "sample" else None)`.
   - If `event_name == "reconnect"`: `return` immediately after yielding so the upstream proxy stream closes cleanly and the browser re-authenticates.
2. Add a focused unit test in `api/tests/test_api.py` (named with `stream` in the function name so `-k stream` selects it) mocking the upstream gateway `httpx` SSE line stream emitting `sample`, `gap`, and `reconnect` and asserting all three arrive in order and iteration stops on `reconnect`.
  </action>
  <acceptance_criteria>
    - `api/app/routers/metrics.py` forwards `sample`, `gap`, and `reconnect` SSE events and terminates cleanly on `reconnect`.
    - `api/tests/test_api.py` SSE proxy test passes and `ruff check` passes on both modified Python files.
  </acceptance_criteria>
  <verify>
    <automated>$env:PYTHONPATH=".;api"; api\.venv\Scripts\python.exe -m pytest api/tests/test_api.py -k stream -q; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; api\.venv\Scripts\ruff.exe check api/app/routers/metrics.py api/tests/test_api.py</automated>
    <fails_when>Non-zero exit code from `pytest` (e.g., `gap` or `reconnect` dropped, or generator does not stop after `reconnect`) or `ruff check` violation.</fails_when>
  </verify>
  <done>FastAPI SSE proxy forwards `sample`, `gap`, and `reconnect`, closes cleanly on `reconnect`, and passes pytest + ruff.</done>
</task>

</tasks>

<threat_model>
## Trust Boundaries

| Boundary | Description |
|----------|-------------|
| Browser / SSE client → `/v1/live/stream` (direct or via FastAPI proxy) | Long-lived HTTP streaming connection carrying tenant telemetry |
| `live.Hub` → `DualAuthenticator` / Postgres | Periodic auth re-check must bypass positive cache and survive DB stalls |
| `live.Hub` publisher → subscriber channels | Slow/stalled readers must not panic, block, or OOM the `live` pod |

## STRIDE Threat Register

| Threat ID | Category | Component | Severity | Disposition | Mitigation Plan |
|-----------|----------|-----------|----------|-------------|-----------------|
| T-19a-09 | Elevation of Privilege | `gateway/internal/auth/bearer.go` & `live/hub.go` | critical | mitigate | `[HUMAN REVIEW]` Add `AuthenticateHTTPNoCache` bypassing positive LRU cache and evicting revoked/errored tokens; re-check every `5 min` with `5s` timeout context failing closed + verify `Identity.TenantID` unchanged; hard `30 min` max lifetime emitting `event: reconnect`. |
| T-19a-10 | Information Disclosure | `gateway/internal/live/hub.go` | high | mitigate | Replace linear subscriber map with `byTenant` index; remove empty-`tenantID` wildcard escape; require non-empty `tenantID` on subscribe and publish. |
| T-19a-11 | Denial of Service | `gateway/internal/live/hub.go` | high | mitigate | Enforce `100` per-tenant and `2,000` global SSE caps (`429` + `Retry-After`), bounded `64` buffer, `100` consecutive-drop disconnect via `overflowCh` + `sync.Once` (no send-on-closed-channel panic), and `550`-client heap/goroutine leak test. |
| T-19a-12 | Repudiation | `api/app/routers/metrics.py` | medium | mitigate | Forward `event: gap` (data-loss visibility) and `event: reconnect` (forcing browser re-auth) instead of silently discarding non-`sample` events. |
</threat_model>

<artifacts_produced>
## Artifacts this plan produces
- Modified files: `gateway/internal/auth/bearer.go`, `gateway/internal/auth/bearer_test.go`, `gateway/internal/live/hub.go`, `gateway/internal/live/hub_test.go`, `gateway/cmd/gateway/metrics.go`, `gateway/cmd/gateway/main.go`, `gateway/cmd/gateway/listeners_test.go`, `api/app/routers/metrics.py`, `api/tests/test_api.py`.
- New types/functions: `DualAuthenticator.AuthenticateHTTPNoCache`, `DualAuthenticator.deleteCache`, `live.Config`, `live.ConfigFromEnv`, `live.NewHubWithConfig`, `live.Stats`, `Hub.Stats`, `Hub.ConnectionCount`.
- New env vars: `ZENVORA_LIVE_SUB_BUFFER`, `ZENVORA_LIVE_MAX_CONSEC_DROPS`, `ZENVORA_LIVE_MAX_CONNS_PER_TENANT`, `ZENVORA_LIVE_MAX_CONNS_TOTAL`, `ZENVORA_LIVE_AUTH_RECHECK_INTERVAL`, `ZENVORA_LIVE_MAX_STREAM_DURATION`.
- New metrics: `zenvora_pipeline_live_connections`, `zenvora_pipeline_live_cap_rejects_total{scope}`, `zenvora_pipeline_live_dropped_samples_total`, `zenvora_pipeline_live_overflow_disconnects_total`, `zenvora_pipeline_live_auth_disconnects_total`.
</artifacts_produced>

<verification>
- `Push-Location gateway; go test ./...; Pop-Location` passes.
- `$env:PYTHONPATH=".;api"; api\.venv\Scripts\python.exe -m pytest api/tests/test_api.py -k stream -q` passes.
- Human security review checkpoint required before merging `[HUMAN REVIEW]` changes in `bearer.go` and `hub.go`.
</verification>

<success_criteria>
- `AuthenticateHTTPNoCache`, hardened `live.Hub`, live `/metrics`, `TestHub550Clients`, and SSE proxy `gap`/`reconnect` forwarding all pass locally.
- `[HUMAN REVIEW]` gate is explicitly flagged for `bearer.go` and `hub.go` revocation/re-check/isolation code.
</success_criteria>

<output>
Create `.planning/phases/19a-scale-gateway-design/19a-03-SUMMARY.md` when done.
</output>

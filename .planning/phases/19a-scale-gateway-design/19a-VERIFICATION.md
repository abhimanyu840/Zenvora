---
phase: 19a-scale-gateway-design
verified: 2026-12-20T14:06:19Z
status: human_needed
score: 23/23 must-haves verified
covered_files:
  - ".planning/phases/19a-scale-gateway-design/19a-01-PLAN.md"
  - ".planning/phases/19a-scale-gateway-design/19a-01-SUMMARY.md"
  - ".planning/phases/19a-scale-gateway-design/19a-02-PLAN.md"
  - ".planning/phases/19a-scale-gateway-design/19a-02-SUMMARY.md"
  - ".planning/phases/19a-scale-gateway-design/19a-03-PLAN.md"
  - ".planning/phases/19a-scale-gateway-design/19a-03-SUMMARY.md"
  - ".planning/phases/19a-scale-gateway-design/19a-04-PLAN.md"
  - ".planning/phases/19a-scale-gateway-design/19a-04-SUMMARY.md"
  - ".planning/phases/19a-scale-gateway-design/19a-05-PLAN.md"
  - ".planning/phases/19a-scale-gateway-design/19a-05-SUMMARY.md"
  - ".planning/phases/19a-scale-gateway-design/19a-06-PLAN.md"
  - ".planning/phases/19a-scale-gateway-design/19a-06-SUMMARY.md"
  - ".planning/phases/19a-scale-gateway-design/19a-07-PLAN.md"
  - ".planning/phases/19a-scale-gateway-design/19a-07-SUMMARY.md"
  - "api/app/main.py"
  - "api/app/rbac.py"
  - "api/app/routers/metrics.py"
  - "api/app/routers/traces.py"
  - "api/app/storage.py"
  - "api/tests/test_api.py"
  - "api/tests/test_traces_api.py"
  - "deploy/helm/zenvora/templates/api.yaml"
  - "deploy/helm/zenvora/templates/gateway.yaml"
  - "deploy/helm/zenvora/values-lite.yaml"
  - "deploy/helm/zenvora/values-openshift.yaml"
  - "deploy/helm/zenvora/values.yaml"
  - "docs/sizing.md"
  - "gateway/cmd/gateway/listeners.go"
  - "gateway/cmd/gateway/listeners_test.go"
  - "gateway/cmd/gateway/main.go"
  - "gateway/cmd/gateway/metrics.go"
  - "gateway/internal/auth/bearer.go"
  - "gateway/internal/auth/bearer_test.go"
  - "gateway/internal/budget/limiter.go"
  - "gateway/internal/budget/limiter_test.go"
  - "gateway/internal/ingest/server.go"
  - "gateway/internal/ingest/server_test.go"
  - "gateway/internal/jsoningest/handler.go"
  - "gateway/internal/jsoningest/handler_test.go"
  - "gateway/internal/live/hub.go"
  - "gateway/internal/live/hub_test.go"
  - "gateway/internal/live/valkey.go"
  - "gateway/internal/live/valkey_test.go"
  - "gateway/internal/otlp/server.go"
  - "gateway/internal/otlp/server_test.go"
  - "gateway/internal/otlp/traces.go"
  - "gateway/internal/promwrite/handler.go"
  - "gateway/internal/promwrite/handler_test.go"
  - "gateway/internal/sink/sink.go"
  - "gateway/internal/sink/sink_test.go"
  - "scripts/run-scale-benchmark.ps1"
  - "scripts/run-scale-benchmark.sh"
  - "scripts/verify-helm-smoke.sh"
  - "storage/clickhouse/migrations/00004_otel_traces.sql"
  - "storage/cmd/writer/main.go"
  - "storage/writer/traces_writer.go"
  - "storage/writer/traces_writer_test.go"
  - "tests/load/load_test.go"
  - "tests/load/main.go"
  - "ui/packages/mfe-traces/package.json"
  - "ui/packages/mfe-traces/src/TraceExplorerView.test.tsx"
  - "ui/packages/mfe-traces/src/TraceExplorerView.tsx"
  - "ui/packages/mfe-traces/src/TraceWaterfall.tsx"
  - "ui/packages/mfe-traces/src/index.ts"
  - "ui/packages/mfe-traces/src/traces.stylex.ts"
  - "ui/packages/mfe-traces/src/tracesApi.ts"
  - "ui/packages/shell/src/__tests__/NavigationAndI18n.test.tsx"
  - "ui/packages/shell/src/__tests__/SavedViewsAndKiosk.test.tsx"
  - "ui/packages/shell/src/i18n/en.json"
  - "ui/packages/shell/src/i18n/es.json"
  - "ui/packages/shell/src/layout/AppShell.tsx"
  - "ui/packages/shell/src/router/AppRouter.tsx"
  - "ui/tsconfig.base.json"
  - "ui/vite.config.ts"
covered_digest: "v4:sha256:e782822ba7098b626e5ee0e3ae348a82076cb32072c0460b26ec1afc21a28ccc"
behavior_unverified: 0
overrides_applied: 0
re_verification:
  previous_status: gaps_found
  previous_score: 22/23
  gaps_closed:
    - "Minimal read-only @zenvora/mfe-traces integrates into AppShell navigation without regressing existing UI shell contract tests (19a-07 raised viewer Primary sections budget from <= 10 to <= 11 per explicit product decision and explicitly locked the Traces link)"
  gaps_remaining: []
  regressions: []
gaps: []
human_verification:
  - test: "Human Security Review — 19a-01 Valkey Pub/Sub live relay (gateway/internal/live/valkey.go, T-19a-02)"
    expected: "Confirm zenvora:live:samples:<tenant_id> scoping, isValidTenantChannelID wildcard/delimiter rejection, decodeAndVerifyRelayMessage channel-suffix == JSON tenant_id equality, 64 KiB RESP2 line/bulk frame cap, and secret-free handling of ZENVORA_VALKEY_PASSWORD."
    why_human: "Cross-tenant isolation and secret-handling security gate required by AGENTS.md before merge."
  - test: "Human Security Review — 19a-03 Auth re-check & live SSE hub (gateway/internal/auth/bearer.go, gateway/internal/live/hub.go, T-19a-09..11)"
    expected: "Confirm AuthenticateHTTPNoCache positive cache bypass and deleteCache eviction on nil verifier/error/!ok/expiry, fail-closed errors, byTenant zero-wildcard isolation, atomic 100/2000 caps, overflowCh + sync.Once disconnect safety, 5m re-check (5s timeout, tenant equality), X-Internal-Live-Key constant-time compare, and 30m max lifetime."
    why_human: "Auth/token revocation and multi-tenant isolation security gate required by AGENTS.md before merge."
  - test: "Human Security Review — 19a-04 OTLP traces data plane (storage/writer/traces_writer.go, gateway/internal/otlp/traces.go, T-19a-13..15)"
    expected: "Confirm strict fail-closed uuid.Parse(r.TenantID) (never uuid.Nil) in TracesWriter.WriteSpans and ClickHouseTraceInserter.InsertSpans, 1 MiB CapSpanPayload JSON preservation, tenant.id stripping in attributesToMap, strict SpanRecord.TenantID binding from Identity.TenantID, authenticateAndReadHTTP reuse (16 MiB cap + budget), and gRPC ResourceExhausted accounting."
    why_human: "Tenant anti-spoofing and storage write isolation security gate required by AGENTS.md before merge."
  - test: "Human Security Review — 19a-06 Traces query API, RBAC & storage (api/app/routers/traces.py, api/app/rbac.py, api/app/storage.py, T-19a-16)"
    expected: "Confirm Depends(get_telemetry_storage) (zero app.state.clickhouse), require_permission('traces:read') in _VIEWER_PERMISSIONS, strict ^[0-9a-fA-F]{16,32}$ trace_id validation (422), identical 404 on missing/cross-tenant trace_id, mask_pii across status_message/span_attrs/resource_attrs/root_span_name/events_json (with malformed JSON fallback), parameterized %(tenant_id)s SQL, _run_bounded, max_execution_time=20, and LIMIT 2000."
    why_human: "RBAC, PII masking, and cross-tenant query isolation security gate required by AGENTS.md before merge."
  - test: "Linux CI / Target-Hardware Gates (PENDING_RUN)"
    expected: "go test -race ./... green on Linux; scripts/verify-helm-smoke.sh --mode lint green with Helm CLI; full pytest api/tests/ completes without hanging; live ClickHouse migration 00004_otel_traces.sql applies cleanly; bash scripts/run-scale-benchmark.sh --profile 1h-500k, 24h-soak, and churn-1m execute on dedicated Linux benchmark hardware."
    why_human: "Blocked on current Windows workstation (32-bit gcc, helm absent, ClickHouse port 9000 closed, Compose stack stopped, dedicated Linux benchmark hardware unavailable)."
---

# Phase 19a: Scale & Gateway Design Verification Report

**Phase Goal:** Split the gateway listener/deployment surface across `all`, `agent`, `otlp`, `promwrite`, `json`, and `live` (with deprecated `ingest` alias, Valkey Pub/Sub live relay, and Helm `splitProfiles`), complete per-tenant rate/concurrency/CPU/body-size budgets (`GW-02`), harden live SSE with bounded backpressure, connection caps, periodic auth re-check (`[HUMAN REVIEW]`), and a `550`-client Go test (`GW-03`), deliver the minimal end-to-end OTLP trace slice (ClickHouse `otel_traces`, `/api/v1/traces`, basic read-only UI viewer, `GW-04`), and build the runnable Linux scale/soak harness (`tests/load/`) plus tiered `docs/sizing.md` (`SCALE-10..17`).  
**Verified:** `2026-12-20T14:06:19Z`  
**Status:** `human_needed` *(all `23/23` must-haves verified with `gaps: []`; `human_needed` retained per `gsd-verifier` Step 9 Rule 2 because 4 `AGENTS.md` `[HUMAN REVIEW]` security gates and Linux CI / target-hardware `PENDING_RUN` gates remain open in `human_verification`)*  
**Baseline HEAD:** `ad2a0f71b74470ecef59950d228b67ee1bd5d10f` on `main` (all Phase 19a edits held cleanly uncommitted in the working tree due to protected branch `main` and pre-existing v2.2/rebrand edits; `commits: []` across `19a-01..07`).  
**Re-verification:** Yes — gap-closure `19a-07` verified (`22/23` `gaps_found` → `23/23` `human_needed`, `0` Phase 19a gaps remaining).

---

## Goal Achievement

### Observable Truths

| # | Plan | Truth | Status | Evidence (direct disk read / live execution) |
|---|------|-------|--------|----------------------------------------------|
| 1 | 19a-01 | `ZENVORA_GATEWAY_PROFILE` accepts `all`, `agent`, `otlp`, `promwrite`, `json`, `live`, and deprecated alias `ingest` (logs deprecation warning, enables `otlp`+`promwrite`+`json`) | ✓ VERIFIED | `gateway/cmd/gateway/listeners.go:23-60,39-40,81-94`; `gateway/cmd/gateway/main.go:46`; `go test -count=1 ./cmd/gateway/...` PASS (`0.222s`, prior verification run) |
| 2 | 19a-01 | Per-profile listen overrides fall back to `ZENVORA_OTLP_HTTP_LISTEN` (`:4318`) and group non-colliding HTTP server specs | ✓ VERIFIED | `gateway/cmd/gateway/listeners.go:109-129,240-330` (`resolvedPromWriteHTTPAddr`, `resolvedJSONHTTPAddr`, `resolvedLiveHTTPAddr`, `buildHTTPListenerSpecs`) |
| 3 | 19a-01 | Each profile initializes only its required dependencies (`agent` skips `pgPool`; `live` skips sink; `otlp`/`promwrite` skip TLS unless enabled and skip `profileResolver`) | ✓ VERIFIED | `gateway/cmd/gateway/listeners.go:97-102`; `gateway/cmd/gateway/main.go:88-103,108,124,133` |
| 4 | 19a-01 | Zero-dep stdlib RESP2 Valkey Pub/Sub relay enforces `zenvora:live:samples:<tenant_id>`, `64 KiB` cap, tenant match check, non-blocking publish queue, and `TapSink` fallback | ✓ VERIFIED | `gateway/internal/live/valkey.go:27,31,90,134,303,310,315,574-582,621-626`; `gateway/cmd/gateway/main.go:157,169,173`; `go test -count=1 ./internal/live/...` PASS (`2.058s`, prior verification run) (`[HUMAN REVIEW]` pending) |
| 5 | 19a-01 | Helm `splitProfiles=true` (`standard`/`openshift`) vs `false` (`lite`) with `app.kubernetes.io/profile` selectors, `:8081` `/healthz`+`/readyz`, `api.yaml` `ZENVORA_GATEWAY_LIVE_URL` & `ZENVORA_LIVE_INTERNAL_KEY`; `compose.yml` untouched by 19a | ✓ VERIFIED | `deploy/helm/zenvora/values.yaml:137`, `values-lite.yaml:11`, `values-openshift.yaml:21`, `templates/gateway.yaml:8,61,90,98,104,169,175,181,218,271,279,285,315,320,355,380,386`, `templates/api.yaml:61-68`; `deploy/compose/compose.yml` diff is pre-existing `8` lines (`4+/-`) only. *(Runtime `helm lint/template` skipped — `helm` absent locally.)* |
| 6 | 19a-02 | Native agent mTLS gRPC enforces separate higher-default `budget.Limiter` (`AgentFromEnv`) post-auth returning `codes.ResourceExhausted` | ✓ VERIFIED | `gateway/internal/budget/limiter.go:160`; `gateway/internal/ingest/server.go:34,93`; `gateway/cmd/gateway/main.go:118`; `go test -count=1 ./internal/ingest/...` PASS (`0.208s`, prior verification run) |
| 7 | 19a-02 | `budget.Limiter` enforces per-tenant CPU-ms token bucket (`AllowCPU`/`ConsumeCPU`) charged around `compiled.Evaluate` in `jsoningest/handler.go` | ✓ VERIFIED | `gateway/internal/budget/limiter.go:25,284,313`; `gateway/internal/jsoningest/handler.go:154-163`; `go test -count=1 ./internal/jsoningest/...` PASS (`0.262s`, prior verification run) |
| 8 | 19a-02 | Uniform env-configurable `16 MiB` HTTP body-size defaults across `otlp`, `promwrite` (compressed), and `jsoningest`, returning `413` | ✓ VERIFIED | `limiter.go:57,118`; `otlp/server.go:32,246,256`; `promwrite/handler.go:23,108,120`; `jsoningest/handler.go:22,103,110`; `main.go:120-122` |
| 9 | 19a-02 | Gateway `:8081 /metrics` exports bounded 24-series `zenvora_pipeline_gateway_budget_rejections_total{profile,reason}` with zero `tenant_id` labels and throttled warn logger | ✓ VERIFIED | `gateway/cmd/gateway/metrics.go:21-22,31,122,160,219-225` (zero `tenant_id` Prometheus labels) |
| 10 | 19a-03 | `DualAuthenticator.AuthenticateHTTPNoCache` skips positive LRU cache, evicts revoked tokens (`deleteCache`), enforces `5s` timeout in `live.Hub`, checks tenant unchanged, fails closed | ✓ VERIFIED | `gateway/internal/auth/bearer.go:173,260-280,292`; `gateway/internal/live/hub.go:477`; `go test -count=1 ./internal/auth/...` PASS (`0.434s`, prior verification run) (`[HUMAN REVIEW]` pending) |
| 11 | 19a-03 | `live.Hub` uses `byTenant` fan-out (zero wildcard), `100`/tenant & `2,000` global caps (`429`), `64` buffer, `event: gap`, `100` consecutive drops (`overflowCh`+`sync.Once`), `5m` re-check, `30m` max lifetime (`event: reconnect`) | ✓ VERIFIED | `gateway/internal/live/hub.go:26-30,141-142,154,219-255,303,330-331,361,426-491` (`[HUMAN REVIEW]` pending) |
| 12 | 19a-03 | Gateway `:8081 /metrics` exports all 5 `zenvora_pipeline_live_*` metrics with zero `tenant_id` labels | ✓ VERIFIED | `gateway/cmd/gateway/metrics.go:44,235-250`; `gateway/cmd/gateway/main.go:203` |
| 13 | 19a-03 | Automated `550`-client Go integration test passes locally (bounded heap, zero goroutine leak, backpressure & auth-revocation cutoff) | ✓ VERIFIED | `go test -count=1 ./internal/live/...` PASS (`2.058s`, includes `TestHub550Clients`, prior verification run). *(`-race` blocked on Windows 32-bit `gcc`.)* |
| 14 | 19a-03 | FastAPI SSE proxy `api/app/routers/metrics.py` forwards `sample`, `gap`, and `reconnect` and terminates cleanly on `reconnect` | ✓ VERIFIED | `api/app/routers/metrics.py:91,105,140`; `pytest api/tests/test_api.py` (`test_stream_gateway_proxy_forwards_gap_and_reconnect` PASSED, prior verification run) |
| 15 | 19a-04 | ClickHouse migration `00004_otel_traces.sql` creates tenant-scoped `otel_traces` (`7-day` TTL, `ZSTD`, `bloom_filter` on `trace_id`) | ✓ VERIFIED | `storage/clickhouse/migrations/00004_otel_traces.sql:3,20,25,28`. *(Live ClickHouse apply skipped — port `9000` closed.)* |
| 16 | 19a-04 | `TracesWriter` & `ClickHouseTraceInserter` enforce `1 MiB` `CapSpanPayload` and fail closed on invalid `tenant_id` UUID (never `uuid.Nil`) | ✓ VERIFIED | `storage/writer/traces_writer.go:15,68-73,132-136,191`; zero `uuid.Nil` hits; `go test -short -count=1 ./writer/...` PASS (`0.182s`, prior verification run) (`[HUMAN REVIEW]` pending) |
| 17 | 19a-04 | `TapSink` and `RelayTapSink` delegate `PublishSpans` to `inner` `sink.TracesSink` without spamming SSE/Valkey; `storage/cmd/writer/main.go` and `values.yaml` wire `zenvora.traces.v1` | ✓ VERIFIED | `hub.go:517-522`; `valkey.go:621-626`; `sink.go:21,31,76,84,149,157,171,200`; `storage/cmd/writer/main.go:39,151`; `deploy/helm/zenvora/values.yaml:44` |
| 18 | 19a-04 | Gateway accepts OTLP gRPC `TraceService` and HTTP `POST /v1/traces`, reuses `authenticateAndReadHTTP` (`16 MiB` + budget), strips `tenant.id`, binds `TenantID` from `Identity.TenantID` | ✓ VERIFIED | `gateway/internal/otlp/traces.go:22,37,53-54,83-90,136,149,152,161,188`; `gateway/internal/otlp/server.go:108,112,490-500` (strips `tenant.id` at line 496); `gateway/cmd/gateway/main.go:300` (`[HUMAN REVIEW]` pending) |
| 19 | 19a-05 | `tests/load/main.go` supports `1M+` series churn, stage-by-stage profiler (`<= 5s` lag), post-soak `sent == stored`, and concurrent PromQL `p95 < 1s` runner | ✓ VERIFIED | `tests/load/main.go:90,108,176,187,197,300,626,1216,1373`; `go test -count=1 .` / `go vet .` / `go build .` PASS (`0.390s`, prior verification run) |
| 20 | 19a-05 | `scripts/run-scale-benchmark.{sh,ps1}` provide `smoke|1h-500k|24h-soak|churn-1m` (Linux) and `smoke`-only (Windows refusing heavy profiles as `PENDING_RUN`) | ✓ VERIFIED | `scripts/run-scale-benchmark.sh:13,39,72,128,140,152`; `scripts/run-scale-benchmark.ps1:3,36,42,95` |
| 21 | 19a-05 | `docs/sizing.md` covers 3 tiers (`Small/Lite`, `Medium`, `Target Enterprise`), SLO table, `maxSeenSeriesEntries = 100_000` boundary, and honest `ESTIMATED`/`PENDING_RUN` markers | ✓ VERIFIED | `docs/sizing.md:5,13-15,21-38,48-52,56,85-96` |
| 22 | 19a-06 | FastAPI `/api/v1/traces` uses `Depends(get_telemetry_storage)` (zero `app.state.clickhouse`), `traces:read` RBAC, `mask_pii` across `status_message`/`span_attrs`/`resource_attrs`/`root_span_name`/`events_json`, strict hex `trace_id` `422`, identical `404` cross-tenant/missing | ✓ VERIFIED | `api/app/rbac.py:18`; `api/app/storage.py:305,316,348,931,1049,1061,1070`; `api/app/routers/traces.py:10,20,36,49,59,86,98,141-149,171,188-205`; `api/app/main.py:47,74`; `pytest api/tests/test_traces_api.py` (`10/10` PASS, prior verification run) (`[HUMAN REVIEW]` pending) |
| 23 | 19a-06, 19a-07 | Minimal read-only `@zenvora/mfe-traces` wired via `vite.config.ts`/`tsconfig.base.json`/`AppRouter.tsx`/`AppShell.tsx`/`en.json`+`es.json` with zero new npm deps and no shell regressions | ✓ VERIFIED | Wiring & i18n parity verified (`vite.config.ts:22`, `tsconfig.base.json:28`, `AppRouter.tsx:48-49,182`, `mfe-traces/package.json:1-15`, `en.json:18` `"traces": "Traces"`, `en.json`/`es.json`: `37`/`37` keys, `0` missing). `AppShell.tsx:103-204` retains `11` `ALL_ROLES` entries with `traces` at lines `151-159`, matching `api/app/rbac.py:18` (`"traces:read"`). Gap-closure `19a-07` updated `NavigationAndI18n.test.tsx:130,135,141` (`<=11 items`, `toBeLessThanOrEqual(11)`, explicit `Traces` link between `Logs` at `:140` and `Storage` at `:142`, Connect/Admin negative assertions intact at `:148-150`, `Home` heading at `:152`) and `SavedViewsAndKiosk.test.tsx:98,110,115,134` (`<= 11 links`, `toBeLessThanOrEqual(11)`). Re-run here: `NavigationAndI18n`, `SavedViewsAndKiosk`, `TraceExplorerView` **`3/3` files, `24/24` tests PASS (`5.02s`, exit `0`)**; `npm --prefix ui run lint` **PASS (exit `0`)**. |

**Score:** `23/23` must-haves verified (`0` present/behavior-unverified; `0` Phase 19a failures/regressions)

---

## Closed Gaps (Re-Verification After `19a-07`)

1. **CLOSED — `GW-04` viewer primary-navigation shell contract regression** (`19a-VERIFICATION.md` prior `gaps:`).
   - **Previous failure:** Adding `id: 'traces'` with `roles: ALL_ROLES` (`ui/packages/shell/src/layout/AppShell.tsx:151-159`) increased viewer primary navigation links from `10` to `11`, failing `NavigationAndI18n.test.tsx:135`, `SavedViewsAndKiosk.test.tsx:110`, and `SavedViewsAndKiosk.test.tsx:134`.
   - **Resolution (`19a-07`):** Per explicit product decision to keep `Traces` visible to `viewer` (matching server-side `traces:read` in `api/app/rbac.py:18`):
     - `ui/packages/shell/src/layout/AppShell.tsx:151-159` preserved with `roles: ALL_ROLES` (`11` total `ALL_ROLES` entries in `NAV_ITEMS` at lines `105-204`).
     - `ui/packages/shell/src/__tests__/NavigationAndI18n.test.tsx:130` updated to `<=11 items`, line `135` updated to `toBeLessThanOrEqual(11)`, line `141` inserted explicit `expect(within(nav).getByRole('link', { name: 'Traces' })).toBeInTheDocument();` between `Logs` (line `140`) and `Storage` (line `142`), and Connect/Admin negative assertions remain intact (lines `148-150`).
     - `ui/packages/shell/src/__tests__/SavedViewsAndKiosk.test.tsx:98,115` updated to `<= 11 links`; lines `110,134` updated to `toBeLessThanOrEqual(11)`.
   - **Note on `git diff` scope:** Both modified test files carry pre-existing uncommitted baseline diffs vs `ad2a0f7` (`@hummingbird -> @zenvora`, `Hummingbird -> Zenvora`, `<=9` -> `<=10` with `Storage`, and redirect/command-palette tests); the `19a-07` deltas themselves are strictly the `<=11` updates and explicit `Traces` assertion.
   - **Fresh verification:** `npm --prefix ui test -- --run NavigationAndI18n SavedViewsAndKiosk TraceExplorerView` PASS (`3/3` files, `24/24` tests, `5.02s`, `VITEST_EXIT=0`); `npm --prefix ui run lint` PASS (`tsc --noEmit && node scripts/lint-i18n-content.mjs`, `LINT_EXIT=0`).

---

## Independent Test & Build Verification

| Subsystem | Command | Result | Status |
|-----------|---------|--------|--------|
| UI targeted re-verification *(run this session)* | `npm --prefix ui test -- --run NavigationAndI18n SavedViewsAndKiosk TraceExplorerView` | `Test Files 3 passed (3)`, `Tests 24 passed (24)` in `5.02s` (`VITEST_EXIT=0`): `TraceExplorerView.test.tsx` (3), `SavedViewsAndKiosk.test.tsx` (5), `NavigationAndI18n.test.tsx` (16) | ✓ PASS |
| UI lint *(run this session)* | `npm --prefix ui run lint` | `tsc --noEmit && node scripts/lint-i18n-content.mjs` → `i18n content lint passed` (`LINT_EXIT=0`) | ✓ PASS |
| UI full Vitest run *(orchestrator run, not re-run in this subagent)* | `npm --prefix ui test -- --run` | Orchestrator observed `Test Files 3 failed \| 37 passed (40)`, `Tests 3 failed \| 278 passed (281)` — only the 3 unrelated pre-existing failures below remain; all 3 Phase 19a-06 regressions are gone | ✓ PASS (0 Phase 19a failures; 3 unrelated pre-existing) |
| Gateway (`10` tested pkgs, prior run) | `go test -count=1 ./...; go vet ./...; go build ./cmd/gateway/...` | All 10 tested packages ok (`cmd/pki` no test files); `GW_EXIT test=0 vet=0 build=0` | ✓ PASS |
| Gateway `-race` | `go test -race -count=1 ./internal/budget/...` | `cc1.exe: sorry, unimplemented: 64-bit mode not compiled in` (`RACE_EXIT=1`; `C:\MinGW\bin\gcc.exe` is 32-bit) | ⊘ SKIPPED (env) |
| Storage (`-short`, prior run) | `go test -short -count=1 ./...; go vet ./...; go build ./cmd/writer/...` | `clickhouse` `0.188s` (live skipped), `cmd/writer` `0.185s`, `postgres` `0.121s`, `writer` `0.182s`; `ST_EXIT test=0 vet=0 build=0` | ✓ PASS |
| Load harness (`tests/load`, prior run) | `go test -count=1 .; go vet .; go build .` | `ok github.com/abhimanyu840/Zenvora/tests/load 0.390s`; `LD_EXIT test=0 vet=0 build=0` | ✓ PASS |
| API targeted pytest (prior run) | `pytest api/tests/test_api.py api/tests/test_traces_api.py api/tests/test_logs_u7.py api/tests/test_enterprise_security.py api/tests/test_admin_u12.py -v` | `36 passed, 4 warnings in 9.35s` (exit `0`) | ✓ PASS |
| API full suite | `pytest api/tests/` | Not re-run here; prior orchestrator run hung at `.......` after `>60s` and was cancelled | ? UNVERIFIED (hang) |
| UI i18n parity (`traces.*`, `nav.traces`, `pages.traces.*`, prior run) | Node JSON flattening diff on `en.json` vs `es.json` | `EN_TRACES_KEYS=37 ES_TRACES_KEYS=37 MISS_ES=[] MISS_EN=[]` | ✓ PASS |
| Environment probes (prior run) | `helm`, ClickHouse `127.0.0.1:9000`, `gcc` | `HELM_ABSENT`, `CH_9000_OPEN=False`, `GCC=C:\MinGW\bin\gcc.exe` | ⊘ SKIPPED (env) |

### Unrelated / Pre-Existing UI Failures (Not Modified by Phase 19a)

All 3 Phase 19a regressions (`NavigationAndI18n.test.tsx:135`, `SavedViewsAndKiosk.test.tsx:110`, `SavedViewsAndKiosk.test.tsx:134`) are **resolved**. In the orchestrator's full `npm --prefix ui test -- --run` (`Test Files 3 failed | 37 passed (40)`, `Tests 3 failed | 278 passed (281)`), only the 3 unrelated pre-existing failures remain (same set recorded in the prior verification run):
1. `ui/packages/mfe-incidents/src/ProblemDetailView.test.tsx` — `TypeError: Cannot read properties of undefined (reading 'then')` at `packages/design-system/src/components/ActivityFeedPanel.tsx:147:6`.
2. `ui/packages/shell/src/AppShell.test.tsx` — `TestingLibraryElementError: Unable to find role="heading" and name "Add Data / Integrations"`.
3. `ui/packages/shell/src/layout/SaasCompletenessShell.test.tsx:104` — `AssertionError: expected '/home' to be '/problems'`.

---

## Advisory (New Scope, Unevidenced)

None.

---

## Dependency Manifest Audit (Zero New Dependencies Confirmed)

`git diff` against baseline `ad2a0f7` shows only pre-existing `HummingBird -> Zenvora` module/package renames — **zero new external dependencies added by Phase 19a** (`19a-07` modified test files only):
- `gateway/go.mod`: `14` lines (`7+/-`, rename only)
- `storage/go.mod`: `6` lines (`3+/-`, rename only)
- `tests/go.mod`: `6` lines (`3+/-`, rename only)
- `api/pyproject.toml`: `4` lines (`2+/-`, rename only)
- `ui/package.json`: `2` lines (`1+/-`, rename only)
- `ui/packages/mfe-traces/package.json`: internal workspace refs + `@stylexjs/stylex`, `react`, `react-redux` only (already in monorepo)

---

## Anti-Pattern & Debt Marker Scan

Prior scan of `listeners.go`, `valkey.go`, `hub.go`, `bearer.go`, `traces.go`, `traces_writer.go`, `api/app/routers/traces.py`, and `ui/packages/mfe-traces/src/*.{ts,tsx}` for `TBD|FIXME|XXX|TODO|dangerouslySetInnerHTML|uuid.Nil`:
- **0 matches** (0 blocker debt markers, 0 `dangerouslySetInnerHTML`, 0 `uuid.Nil` fallbacks).
- `gateway/cmd/gateway/metrics.go`: **0 `tenant_id` Prometheus labels** (lines `31, 44, 122` are comments; line `160` is the throttled warn log line, never a metric label).
- `api/app/routers/traces.py`: **0 `app.state.clickhouse` references**.

---

## Requirements Coverage

| Requirement | Where Tracked | Source Plan(s) | Status | Notes |
|-------------|---------------|----------------|--------|-------|
| `GW-01` | `ROADMAP.md:32,197` *(not listed in `REQUIREMENTS.md`)* | `19a-01` | ✓ SATISFIED (static Helm; CLI lint pending CI) | 6 profiles + deprecated `ingest`, Valkey relay, Helm `splitProfiles`, `:8081` probes |
| `GW-02` | `ROADMAP.md:32,198` *(not listed in `REQUIREMENTS.md`)* | `19a-02` | ✓ SATISFIED | Agent gRPC limiter, `jsoningest` CPU-ms bucket, `16 MiB` caps, 24-series `(profile, reason)` `/metrics` |
| `GW-03` | `ROADMAP.md:32,199` *(not listed in `REQUIREMENTS.md`)* | `19a-03` | ✓ SATISFIED (pending `[HUMAN REVIEW]` & Linux `-race`) | `AuthenticateHTTPNoCache`, `byTenant`, caps, `gap`/`reconnect`, `TestHub550Clients`, FastAPI SSE relay |
| `GW-04` | `ROADMAP.md:32,200` *(not listed in `REQUIREMENTS.md`)* | `19a-04`, `19a-06`, `19a-07` | ✓ SATISFIED (pending `[HUMAN REVIEW]` & live CH apply) | Data plane, API, `@zenvora/mfe-traces` viewer, and `19a-07` shell nav contract tests (`<= 11` with explicit `Traces` link) all verified; `NavigationAndI18n`, `SavedViewsAndKiosk`, `TraceExplorerView` `24/24` PASS, `ui` lint PASS |
| `SCALE-10..17` | `REQUIREMENTS.md:11`, `ROADMAP.md:32,201` | `19a-05` | ✓ SATISFIED (harness ready; target runs `PENDING_RUN`) | `tests/load/` + `scripts/run-scale-benchmark.{sh,ps1}` + 3-tier `docs/sizing.md` with honest `ESTIMATED`/`PENDING_RUN` |

*(Doc gap noted: `GW-01..04` exist in `ROADMAP.md` and Phase 19a plans but are not yet enumerated in `.planning/REQUIREMENTS.md`.)*

---

## Consolidated `[HUMAN REVIEW]` Security Checklist

All items required by `AGENTS.md` before merge (compiled from `19a-01`, `19a-03`, `19a-04`, and `19a-06`; `19a-02`, `19a-05`, and `19a-07` added none):

- [ ] **`19a-01` / `T-19a-02` — `gateway/internal/live/valkey.go`:** Verify cross-tenant Pub/Sub channel scoping (`zenvora:live:samples:<tenant_id>`), `isValidTenantChannelID` wildcard/delimiter rejection, `decodeAndVerifyRelayMessage` channel-suffix == JSON `tenant_id` equality check, `64 KiB` RESP2 line/bulk string caps, and secret-free logging around `ZENVORA_VALKEY_PASSWORD`.
- [ ] **`19a-03` / `T-19a-09` — `gateway/internal/auth/bearer.go`:** Verify `AuthenticateHTTPNoCache` always bypasses positive LRU cache for Bearer tokens, calls `deleteCache(tokenHash)` on `verifier == nil`, verifier error, `!ok`, empty `tenantID`, and expiry, fails closed, and preserves identical mTLS SPIFFE SAN precedence with `AuthenticateHTTP`.
- [ ] **`19a-03` / `T-19a-09, T-19a-10, T-19a-11` — `gateway/internal/live/hub.go`:** Verify `byTenant` tenant isolation (zero empty-tenant wildcard on subscribe/publish), atomic per-tenant (`100`) and global (`2,000`) caps, `overflowCh` + `sync.Once` disconnect safety (publisher never closes `sub.ch`), `5m` auth re-check with `5s` timeout failing closed on error or `recheckID.TenantID != tenantID`, `X-Internal-Live-Key` `subtle.ConstantTimeCompare` re-check, and `30m` max stream duration (`event: reconnect`).
- [ ] **`19a-04` / `T-19a-14` — `storage/writer/traces_writer.go`:** Verify strict fail-closed `uuid.Parse(r.TenantID)` enforcement in both `TracesWriter.WriteSpans` and `ClickHouseTraceInserter.InsertSpans` (never falling back to `uuid.Nil`), and deterministic `1 MiB` `CapSpanPayload` trimming preserving valid JSON.
- [ ] **`19a-04` / `T-19a-13, T-19a-15` — `gateway/internal/otlp/traces.go`:** Verify `tenant.id` attribute stripping via `attributesToMap` (`gateway/internal/otlp/server.go:496`) across resource, span, and event attributes, strict `SpanRecord.TenantID` binding from authenticated `Identity.TenantID` (failing closed when empty), reuse of `authenticateAndReadHTTP` (`16 MiB` `413` + `429`), gRPC `budget.Limiter` + `recordGRPCReject`, and `1 MiB` `CapSpanPayload` before `PublishSpans`.
- [ ] **`19a-06` / `T-19a-16` — `api/app/routers/traces.py`:** Verify `Depends(get_telemetry_storage)` (zero `app.state.clickhouse`), `require_permission("traces:read")` on both routes, strict `^[0-9a-fA-F]{16,32}$` `trace_id` validation (`422`), identical `404` on cross-tenant/missing `trace_id`, and `mask_pii` across `status_message`, `span_attrs`, `resource_attrs`, `root_span_name`, and `events_json` (plus malformed JSON raw-string fallback).
- [ ] **`19a-06` — `api/app/rbac.py`:** Verify granting `"traces:read"` inside `_VIEWER_PERMISSIONS` (inherited by `operator`, `auditor`, `admin`).
- [ ] **`19a-06` — `api/app/storage.py`:** Verify parameterized `tenant_id = %(tenant_id)s` scoping, `_run_bounded` semaphore, `max_execution_time=20` via pooled `_get_client()`, and `LIMIT 2000` span cap in `ClickHouseTelemetryStorage.list_traces` and `get_trace_spans`.

---

## Human Verification Required

### 1. Human Security Review — `19a-01` Valkey Pub/Sub live relay (`gateway/internal/live/valkey.go`, `T-19a-02`)
**Test:** Inspect `gateway/internal/live/valkey.go` per checklist above.  
**Expected:** Channel scoping, wildcard/delimiter rejection, suffix/payload `tenant_id` equality, `64 KiB` RESP2 caps, and secret-free password handling verified.  
**Why human:** Cross-tenant isolation and secret-handling security gate required by `AGENTS.md` before merge.

### 2. Human Security Review — `19a-03` Auth re-check & live SSE hub (`gateway/internal/auth/bearer.go`, `gateway/internal/live/hub.go`, `T-19a-09..11`)
**Test:** Inspect `gateway/internal/auth/bearer.go` and `gateway/internal/live/hub.go` per checklist above.  
**Expected:** Cache bypass/eviction, fail-closed errors, `byTenant` isolation, atomic caps, `overflowCh`+`sync.Once` safety, `5m` re-check, constant-time compare, and `30m` max lifetime verified.  
**Why human:** Auth/token revocation and multi-tenant isolation security gate required by `AGENTS.md` before merge.

### 3. Human Security Review — `19a-04` OTLP traces data plane (`storage/writer/traces_writer.go`, `gateway/internal/otlp/traces.go`, `T-19a-13..15`)
**Test:** Inspect `storage/writer/traces_writer.go`, `gateway/internal/otlp/traces.go`, and `gateway/internal/otlp/server.go:496` per checklist above.  
**Expected:** Fail-closed `uuid.Parse(r.TenantID)`, `1 MiB` JSON-preserving cap, `tenant.id` stripping, strict `Identity.TenantID` binding, and budget accounting verified.  
**Why human:** Tenant anti-spoofing and storage write isolation security gate required by `AGENTS.md` before merge.

### 4. Human Security Review — `19a-06` Traces query API, RBAC & storage (`api/app/routers/traces.py`, `api/app/rbac.py`, `api/app/storage.py`, `T-19a-16`)
**Test:** Inspect `api/app/routers/traces.py`, `api/app/rbac.py`, and `api/app/storage.py` per checklist above.  
**Expected:** `Depends(get_telemetry_storage)`, `traces:read` RBAC, hex `trace_id` validation, identical `404` on cross-tenant/missing, `mask_pii` coverage, parameterized SQL, `_run_bounded`, `max_execution_time=20`, and `LIMIT 2000` verified.  
**Why human:** RBAC, PII masking, and cross-tenant query isolation security gate required by `AGENTS.md` before merge.

### 5. Linux CI / Target-Hardware Gates (`PENDING_RUN`)
**Test:** Run `go test -race ./...` on Linux, `bash scripts/verify-helm-smoke.sh --mode lint` with Helm CLI, full `pytest api/tests/` (confirm no hang), apply `storage/clickhouse/migrations/00004_otel_traces.sql` to live ClickHouse, and run `bash scripts/run-scale-benchmark.sh --profile 1h-500k`, `24h-soak`, and `churn-1m` on dedicated Linux benchmark hardware.  
**Expected:** All CI gates green and live benchmark outputs recorded honestly in `docs/sizing.md`.  
**Why human:** Blocked on current Windows workstation (32-bit `gcc`, `helm` absent, ClickHouse port `9000` closed, Compose stack stopped, dedicated Linux benchmark hardware unavailable).

---

## Environment Skips & Pending Runs

- **`go test -race`:** Blocked on Windows (`C:\MinGW\bin\gcc.exe` is 32-bit: `cc1.exe: sorry, unimplemented: 64-bit mode not compiled in`). Run in Linux CI.
- **Helm `lint` / `template`:** Blocked locally (`HELM_ABSENT`; `podman-machine-default` stopped per `19a-01-SUMMARY.md`). Run `bash scripts/verify-helm-smoke.sh --mode lint` in Linux CI or with Helm installed.
- **Full `pytest api/tests/`:** Prior full run hung at `.......` after `>60s` and was cancelled (`UNVERIFIED` full suite; targeted 5-file regression suite passed `36/36` in `9.35s`).
- **Live ClickHouse migration (`00004_otel_traces.sql`) & scale benchmarks (`1h-500k`, `24h-soak`, `churn-1m`):** `PENDING_RUN` (`CH_9000_OPEN=False`, local Compose stack stopped, dedicated Linux benchmark hardware required).

---

## Gaps Summary

**Zero Phase 19a automated gaps remain (`23/23` must-haves verified, `gaps: []`).** Plan `19a-07` cleanly closed the sole regression from initial verification by keeping `Traces` visible to `viewer` (`AppShell.tsx:151-159` untouched, aligned with `api/app/rbac.py:18`) while raising the shell nav-budget contract from `<= 10` to `<= 11` and explicitly locking `Traces` in `NavigationAndI18n.test.tsx:141`. Status is set to **`human_needed`** (rather than `passed`) per `gsd-verifier` Step 9 Rule 2 and `AGENTS.md`: the 4 `[HUMAN REVIEW]` security gates (`19a-01`, `19a-03`, `19a-04`, `19a-06`) and the Linux CI / target-hardware `PENDING_RUN` gates remain open before merge.

---

_Verified: 2026-12-20T14:06:19Z_  
_Verifier: the agent (gsd-verifier)_

---

## Stabilization Closeout Refresh Note (`2026-12-22`, Plan `54-07`)

- **Status retained:** `human_needed` (all `4` `[HUMAN REVIEW]` security gates and Linux CI / target-hardware `PENDING_RUN` gates remain `DEFERRED_TO_REAL_SERVER_VALIDATION` per `docs/validation/real-server-validation-register.md` #2, #7, #9).
- **Dirty/closeout intersection (`4` files):** `gateway/cmd/gateway/listeners_test.go`, `gateway/cmd/gateway/main.go`, `gateway/internal/jsoningest/handler.go`, `gateway/internal/jsoningest/handler_test.go`.
- **Fresh automated evidence from Plan `54-06` (`54-06-SUMMARY.md`):**
  - `go vet ./...` (`gateway`): exit `0`
  - `go test -v -count=1 ./cmd/gateway/...`: exit `0`, `PASS` (`14` top-level tests incl. `TestMountFlowsHandlerProfiles` `16/16` subtests proving zero `specs[0]` leak onto `ProfilePromWrite`/`ProfileJSON`)
  - `go test -count=1 ./...` (`gateway`): exit `0` (`10` test packages `ok`, incl. `jsoningest`)
  - `api/tests/` full suite (`32` `.py` files): exit `0` (`301 passed, 18 warnings` in `104.93s` — resolves the prior hung `api/tests/` note above)
  - `go test -race` / `helm` / live `00004_otel_traces.sql` / Linux scale benchmarks remain `NOT RUN` / `DEFERRED_TO_REAL_SERVER_VALIDATION`.
- **`covered_digest` recomputed (`gsd-tools.cjs query verification.fingerprint`, exit `0`, `74` files):**
  - Previous: `v4:sha256:090cb60fc895c87662433f1dd4a83c7b0526cf81c7e51eb75686401a66359c4b`
  - Current: `v4:sha256:e782822ba7098b626e5ee0e3ae348a82076cb32072c0460b26ec1afc21a28ccc`

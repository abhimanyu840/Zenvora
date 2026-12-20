---
phase: "19a"
slug: "scale-gateway-design"
status: draft
nyquist_compliant: false
wave_0_complete: false
created: "2026-12-20"
updated: "2026-12-20"
---

# Phase 19a — Validation Strategy

> Per-phase validation contract for feedback sampling during execution.

---

## Test Infrastructure

| Property | Value |
|----------|-------|
| **Framework** | `go test` (`go1.26.1`), `pytest` (`Python 3.11.9`, `api\.venv\Scripts\python.exe`), `ruff`, `vitest ^5.1.2` (`npm --prefix ui`) |
| **Config file** | `scripts/test-all.ps1` (unified runner) |
| **Quick run command** | `Push-Location gateway; go test ./...; Pop-Location` |
| **Full suite command** | `powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1` |
| **Estimated runtime** | ~45–90 seconds (unit/integration); `-race` runs in Linux CI |

---

## Sampling Rate

- **After every task commit:** Run the task's package-scoped `go test` / `pytest` / `ruff` / `vitest` command.
- **After every plan wave:** Run full affected module tests (`gateway`, `storage -short`, `tests -short`, `api` pytest + `ruff`, `ui` vitest + `lint`).
- **Before `/gsd-verify-work`:** All local automated checks green + `PENDING_RUN` target-hardware gates explicitly listed in `docs/sizing.md`.
- **Max feedback latency:** 90 seconds

---

## Per-Task Verification Map

| Task ID | Plan | Wave | Requirement | Threat Ref | Secure Behavior | Test Type | Automated Command | File Exists | Status |
|---------|------|------|-------------|------------|-----------------|-----------|-------------------|-------------|--------|
| 19a-01-01 | 01 | 1 | GW-01 | T-19a-01 | 6 profiles + deprecated `ingest` alias, per-profile listen overrides, minimal init, mux isolation | unit | `Push-Location gateway; go test -v ./cmd/gateway/...; $rc = $LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }` | ✅ extend `listeners_test.go` | ⬜ pending |
| 19a-01-02 | 01 | 1 | GW-01 | T-19a-02, T-19a-03 | `[HUMAN REVIEW]` Valkey RESP2 relay enforces `zenvora:live:samples:<tenant_id>` match + `64 KiB` frame cap + `PublishEnvelope` + `TapSink` fallback | unit | `Push-Location gateway; go test -v ./internal/live/... -run TestValkey; $rc = $LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }` | ❌ W0 `valkey_test.go` | ⬜ pending |
| 19a-01-03 | 01 | 1 | GW-01 | T-19a-04 | Helm `splitProfiles=true` (`standard`/`openshift`) & `false` (`lite`) render with `app.kubernetes.io/profile` selectors, `:8081` `/readyz` & `/healthz`, `api.yaml` `ZENVORA_LIVE_INTERNAL_KEY`, and split-aware `verify-helm-smoke.sh` | smoke / CI | `& "C:\Program Files\Git\bin\bash.exe" -n scripts/verify-helm-smoke.sh; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; & "C:\Program Files\Git\bin\bash.exe" scripts/verify-helm-smoke.sh --mode lint; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }` | ✅ updated `scripts/verify-helm-smoke.sh` (probes split Services when present, falls back to `${RELEASE_NAME}-gateway`) | ⬜ pending |
| 19a-02-01 | 02 | 2 | GW-02 | T-19a-05, T-19a-06 | `RejectReason`, `AgentFromEnv`, CPU-ms token bucket (`AllowCPU`/`ConsumeCPU`), `MaxBodyBytesFromEnv` | unit | `Push-Location gateway; go test -v ./internal/budget/...; $rc = $LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }` | ✅ extend `limiter_test.go` | ⬜ pending |
| 19a-02-02 | 02 | 2 | GW-02 | T-19a-05, T-19a-06, T-19a-07 | Agent mTLS gRPC `budget.Limiter` (`ResourceExhausted`), `jsoningest` CPU-ms bucket (`429`), uniform `16 MiB` caps (`413`) | unit | `Push-Location gateway; go test -v ./internal/ingest/... ./internal/otlp/... ./internal/promwrite/... ./internal/jsoningest/...; $rc = $LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }` | ✅ extend `*_test.go` | ⬜ pending |
| 19a-02-03 | 02 | 2 | GW-02 | T-19a-08 | Bounded `(profile, reason)` rejection counters on `:8081 /metrics` with zero `tenant_id` labels; legacy `rate_limited_total` incremented for gRPC (`agent` & `otlp`) rejections and HTTP `429`s without double-counting | unit | `Push-Location gateway; go test -v ./cmd/gateway/...; $rc = $LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }` | ✅ extend `listeners_test.go` | ⬜ pending |
| 19a-03-01 | 03 | 3 | GW-03 | T-19a-09 | `[HUMAN REVIEW]` `AuthenticateHTTPNoCache` bypasses positive cache & evicts revoked tokens, fails closed | unit | `Push-Location gateway; go test -v ./internal/auth/...; $rc = $LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }` | ✅ extend `bearer_test.go` | ⬜ pending |
| 19a-03-02 | 03 | 3 | GW-03 | T-19a-09, T-19a-10, T-19a-11 | `[HUMAN REVIEW]` `byTenant` fan-out, `64` buffer, `event: gap`, `100`-drop `overflowCh`, `100`/`2000` caps, `5m` re-check, `30m` max, `550`-client leak test | integration | `Push-Location gateway; go test -v ./internal/live/... ./cmd/gateway/...; $rc = $LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }` | ✅ extend `hub_test.go`, `listeners_test.go` | ⬜ pending |
| 19a-03-03 | 03 | 3 | GW-03 | T-19a-12 | API SSE proxy forwards `gap` and `reconnect` events and closes cleanly on `reconnect` | unit | `$env:PYTHONPATH=".;api"; api\.venv\Scripts\python.exe -m pytest api/tests/test_api.py -k stream -q; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; api\.venv\Scripts\ruff.exe check api/app/routers/metrics.py api/tests/test_api.py` | ✅ extend `api/tests/test_api.py` (existing `test_stream_yields_sse_sample_events` at line 149) | ⬜ pending |
| 19a-05-01 | 05 | 3 | SCALE-10..17 | T-19a-18 | Series churn (`1M+`), stage profiler, post-soak `sent == stored` (`*verifyCH`), PromQL `p95 < 1s` runner | unit | `Push-Location tests; go test -short -v ./load/...; $rc = $LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }` | ✅ extend `load_test.go` | ⬜ pending |
| 19a-05-02 | 05 | 3 | SCALE-10..17 | T-19a-19 | `run-scale-benchmark.{sh,ps1}` syntax checks | syntax | `& "C:\Program Files\Git\bin\bash.exe" -n scripts/run-scale-benchmark.sh; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; $errs = $null; [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path "scripts\run-scale-benchmark.ps1").Path, [ref]$null, [ref]$errs) | Out-Null; if ($errs -and $errs.Count -gt 0) { $errs | ForEach-Object { Write-Error $_ }; exit 1 }` | ❌ W0 new scripts | ⬜ pending |
| 19a-05-03 | 05 | 3 | SCALE-10..17 | T-19a-20 | 3-tier `docs/sizing.md` with honest `ESTIMATED`/`PENDING_RUN`, `p95 < 1s`, & `maxSeenSeriesEntries` note (per-token verify) | doc check | `$required = @("Small/Lite","Medium","Target Enterprise","PENDING_RUN","ESTIMATED","maxSeenSeriesEntries","p95 < 1s","run-scale-benchmark.sh"); $missing = @(); foreach ($tok in $required) { if (-not (Select-String -Path docs\sizing.md -SimpleMatch -Pattern $tok -Quiet)) { $missing += $tok } }; if ($missing.Count -gt 0) { exit 1 }` | ❌ W0 new doc | ⬜ pending |
| 19a-04-01 | 04 | 4 | GW-04 | T-19a-14, T-19a-15 | ClickHouse `00004_otel_traces.sql`, `TracesWriter` `1 MiB` cap & strict UUID rejection, `zenvora.traces.v1` Kafka/`LiteSink`/`TapSink`/`RelayTapSink`, `storage/cmd/writer/main.go:157,177-179,220` | unit | `Push-Location storage; go test -short -v ./clickhouse/... ./writer/... ./cmd/writer/...; $rc = $LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }; Push-Location gateway; go test -v ./internal/sink/... ./internal/live/...; $rc = $LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }` | ❌ W0 `traces_writer_test.go`, extend `sink_test.go`, `valkey_test.go` | ⬜ pending |
| 19a-04-02 | 04 | 4 | GW-04 | T-19a-13, T-19a-15 | `[HUMAN REVIEW]` OTLP gRPC `TraceService` + HTTP `/v1/traces`, `16 MiB` body cap, `tenant.id` spoof ignored, `1 MiB` span cap | unit | `Push-Location gateway; go test -v ./internal/otlp/... ./cmd/gateway/...; $rc = $LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }` | ✅ extend `otlp/server_test.go` | ⬜ pending |
| 19a-06-01 | 06 | 5 | GW-04 | T-19a-16 | `[HUMAN REVIEW]` FastAPI `/api/v1/traces` list + waterfall via `Depends(get_telemetry_storage)`, `traces:read` RBAC, cross-tenant `404`, `mask_pii` on `status_message`/`span_attrs`/`events_json` | unit | `$env:PYTHONPATH=".;api"; api\.venv\Scripts\python.exe -m pytest api/tests/test_traces_api.py -q; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; api\.venv\Scripts\ruff.exe check api/app/rbac.py api/app/storage.py api/app/routers/traces.py api/app/main.py api/tests/test_traces_api.py` | ❌ W0 `test_traces_api.py` | ⬜ pending |
| 19a-06-02 | 06 | 5 | GW-04 | T-19a-17 | Minimal read-only `@zenvora/mfe-traces` + `ui/vite.config.ts`/`ui/tsconfig.base.json` aliases + i18n parity (`en.json`/`es.json`) + `tsc` lint | unit | `npm --prefix ui test -- TraceExplorerView; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npm --prefix ui run lint` | ❌ W0 `TraceExplorerView.test.tsx` | ⬜ pending |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

---

## Wave 0 Requirements

- [ ] `gateway/internal/live/valkey_test.go` — mock TCP RESP2 server testing `PUBLISH`, `PSUBSCRIBE`, `64 KiB` frame cap, tenant channel verification, reconnect, and `RelayTapSink.PublishSpans` passthrough.
- [ ] `storage/writer/traces_writer_test.go` — `SpanRecord` insertion, `1 MiB` cap, strict invalid `tenant_id` rejection (never `uuid.Nil`).
- [ ] `api/tests/test_traces_api.py` — `/api/v1/traces` list, waterfall lookup, cross-tenant `404`, invalid `trace_id` `422`, RBAC `traces:read`, `mask_pii` on `status_message`, `span_attrs`, and `events_json`.
- [ ] `ui/packages/mfe-traces/src/TraceExplorerView.test.tsx` — trace list + waterfall rendering & empty/error states.
- [ ] SSE proxy `gap`/`reconnect` forwarding test added alongside existing `test_stream_yields_sse_sample_events` at `api/tests/test_api.py:149`.

---

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|----------|-------------|------------|-------------------|
| Sustained `500k metrics/sec` `1h` ingest + `sent == stored` + `p99 <= 5s` | SCALE-13, SCALE-15 | Requires dedicated multi-node Linux benchmark hardware | `bash scripts/run-scale-benchmark.sh --profile 1h-500k` |
| `24h` soak with zero RSS/lag drift | SCALE-14 | Requires dedicated multi-node Linux benchmark hardware | `bash scripts/run-scale-benchmark.sh --profile 24h-soak` |
| `1M+` active series churn + concurrent PromQL `p95 < 1s` at scale | SCALE-16, SCALE-17 | Requires live full-scale ClickHouse/Kafka/API stack | `bash scripts/run-scale-benchmark.sh --profile churn-1m` |
| Live ClickHouse migration `00004_otel_traces.sql` | GW-04 | `storage/clickhouse/schema_test.go:22-24` skips under `-short` without `ZENVORA_CH_DSN` | Start Compose ClickHouse and run `Push-Location storage; go test -v ./clickhouse/...; Pop-Location` |
| `go test -race ./...` | GW-01..03 | Windows host lacks 64-bit CGO gcc | Run in Linux CI (`.github/workflows/ci.yml`) |
| Multi-profile Helm lint/template | GW-01 | `helm` CLI absent on local Windows host | Run `scripts/verify-helm-smoke.sh --mode lint` via container `helm` or Linux CI (updated in `19a-01` Task 3 to probe split gateway Services when present and check `app.kubernetes.io/profile` selectors) |

---

## Validation Sign-Off

- [ ] All tasks have `<automated>` verify or Wave 0 dependencies
- [ ] Sampling continuity: no 3 consecutive tasks without automated verify
- [ ] Wave 0 covers all MISSING references
- [ ] No watch-mode flags
- [ ] Feedback latency < 90s
- [ ] `nyquist_compliant: true` set in frontmatter

**Approval:** pending

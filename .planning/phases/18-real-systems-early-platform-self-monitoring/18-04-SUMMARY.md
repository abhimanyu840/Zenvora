---
phase: 18-real-systems-early-platform-self-monitoring
plan: 04
subsystem: observability
tags: [prometheus, healthz, readyz, metrics, alerts, dashboard, runbook, plat-10]
requires: []
provides:
  - "Zero-dep /healthz, /readyz, and Prometheus /metrics on gateway (:8081 + ingest/live HTTP muxes)"
  - "Zero-dep /healthz, /readyz, and Prometheus /metrics on collectors (:8082) and storage-writer (:8083)"
  - "7-subsystem Prometheus alert rules, Grafana/Zenvora dashboard JSON, and operator runbook"
affects:
  - gateway/cmd/gateway/
  - collectors/cmd/collectors/
  - storage/cmd/writer/
  - deploy/monitoring/
  - docs/runbooks/
tech-stack:
  added: []
  patterns:
    - "Zero-dep Go stdlib net/http + sync/atomic Prometheus text exposition (version 0.0.4)"
    - "Bounded-cardinality pipeline self-monitoring labels per pipeline-health-observability.md"
key-files:
  created:
    - gateway/cmd/gateway/metrics.go
    - collectors/cmd/collectors/metrics.go
    - collectors/cmd/collectors/metrics_test.go
    - storage/cmd/writer/metrics.go
    - storage/cmd/writer/metrics_test.go
    - deploy/monitoring/self-monitoring-alerts.yaml
    - deploy/monitoring/self-monitoring-dashboard.json
    - api/tests/test_self_monitoring.py
    - docs/runbooks/platform-self-monitoring.md
  modified:
    - gateway/cmd/gateway/listeners.go
    - gateway/cmd/gateway/listeners_test.go
    - gateway/cmd/gateway/main.go
    - collectors/cmd/collectors/main.go
    - storage/cmd/writer/main.go
decisions:
  - "Emitted Prometheus text format 0.0.4 directly via Go stdlib sync/atomic + fmt to keep zero new Go dependencies (T-18-16)."
  - "Implemented Flush() on HTTP statusRecorder in gateway/cmd/gateway/metrics.go so SSE liveHub streaming remains compatible with request instrumentation."
  - "Left git staging/commits to the user per workspace rules (uncommitted prior-phase changes present)."
metrics:
  tasks: 3
  commits: 0
  completed: "2026-12-20"
status: complete
---

# Phase 18 Plan 04: Platform Self-Monitoring (`PLAT-10`) Summary

Zero-dependency `/healthz`, `/readyz`, and Prometheus `/metrics` endpoints across `gateway` (`:8081`), `collectors` (`:8082`), and `storage/writer` (`:8083`), paired with 7-subsystem alert rules, dashboard JSON, and operator runbooks.

## Human Review Gate

- **`[HUMAN REVIEW]` (`T-18-10` — Forbidden Labels on `/metrics` & `/readyz`):**
  - `gateway/cmd/gateway/metrics.go`, `collectors/cmd/collectors/metrics.go`, and `storage/cmd/writer/metrics.go` strictly omit all forbidden labels (`host_id`, `entity_id`, `external_id`, `target_ip`, `endpoint_url`, `request_id`, `series_id`, `error_message`, `secret_ref`) per `docs/architecture/phase-48/pipeline-health-observability.md:14-16`.
  - `/readyz` returns only `status` and `queue_backend` / `owned_targets` (no error strings or DSNs).
  - Enforced by Go unit tests (`listeners_test.go`, `collectors/cmd/collectors/metrics_test.go`, `storage/cmd/writer/metrics_test.go`) and `api/tests/test_self_monitoring.py`.

## Tasks Completed

1. **Task 1 (Tracer): Gateway `/healthz`, `/readyz`, and `/metrics` (`:8081` + HTTP muxes)**
   - Created `gateway/cmd/gateway/metrics.go` (`gatewayMetrics`, `ServeMetrics`, `registerReadyz`, `registerObservability`, `buildHealthMux`, `instrumentHTTPHandler`).
   - Updated `gateway/cmd/gateway/listeners.go` and `gateway/cmd/gateway/main.go` to mount `/healthz`, `/readyz`, `/metrics` on ingest, live, and combined HTTP muxes plus dedicated `ZENVORA_HEALTH_LISTEN` (default `:8081`, skipped when `"off"`).
   - Extended `gateway/cmd/gateway/listeners_test.go` with `TestGatewayHealthReadyzAndMetrics` (200/503 `/readyz`, 405 on `POST`, Prometheus `0.0.4` content-type, bounded labels, forbidden-label absence).

2. **Task 2: Collectors (`:8082`) and Storage-Writer (`:8083`) `/healthz`, `/readyz`, and `/metrics`**
   - Created `collectors/cmd/collectors/metrics.go` + `metrics_test.go` and wired `ZENVORA_COLLECTORS_HEALTH_LISTEN` (default `:8082`) in `collectors/cmd/collectors/main.go` with `diskBuf.Stats()` and target poll counters.
   - Created `storage/cmd/writer/metrics.go` + `metrics_test.go` and wired `ZENVORA_WRITER_HEALTH_LISTEN` (default `:8083`) in `storage/cmd/writer/main.go` with Kafka fetch error, batch rows, insert error, and last-batch timestamp counters.

3. **Task 3: Alerts, Dashboard, Validation Tests, and 7-Subsystem Runbook**
   - Created `deploy/monitoring/self-monitoring-alerts.yaml`, `deploy/monitoring/self-monitoring-dashboard.json`, `docs/runbooks/platform-self-monitoring.md` (covering Gateway, Kafka KRaft, Storage Writer, ClickHouse, PostgreSQL, Valkey, and Agentless Collectors), and `api/tests/test_self_monitoring.py`.

## Verification Results (Exact Observed Outputs)

- `cd gateway; go test -v ./cmd/gateway/...; go vet ./...`:
  - `PASS` (`TestParseGatewayProfile`, `TestListenerConfigModes`, `TestBuildIngestHTTPMuxIsolation`, `TestBuildLiveHTTPMuxIsolation`, `TestBuildCombinedHTTPMuxMountsBoth`, `TestGatewayHealthReadyzAndMetrics`), `ok github.com/abhimanyu840/Zenvora/gateway/cmd/gateway 0.163s`; `go vet ./...` exited `0`.
- `cd collectors; go test -v ./cmd/collectors/...`:
  - `PASS` (`TestCollectorHealthReadyzAndMetrics`), `ok github.com/abhimanyu840/Zenvora/collectors/cmd/collectors 0.214s`.
- `cd storage; go test -short -v ./cmd/writer/...`:
  - `PASS` (`TestWriterHealthReadyzAndMetrics`), `ok github.com/abhimanyu840/Zenvora/storage/cmd/writer 0.147s`.
- `api\.venv\Scripts\python.exe -m pytest api\tests\test_self_monitoring.py -q`:
  - `4 passed in 0.08s`.
- `api\.venv\Scripts\python.exe -m ruff check api\tests\test_self_monitoring.py`:
  - `All checks passed!`.
- Full module test sweeps (`cd gateway; go test ./...; cd ..\collectors; go test ./...; cd ..\storage; go test -short ./...`):
  - All packages passed (`gateway/cmd/gateway 0.206s`, `collectors/cmd/collectors 0.218s`, `storage/cmd/writer 0.185s`, exit code `0`).

## Deviations from Plan

None — plan executed as written (git commits skipped per workspace rules).

## Self-Check: PASSED

---
phase: 19a-scale-gateway-design
plan: "04"
status: complete
subsystem: otlp-traces-data-plane
tags: [otlp, traces, clickhouse, kafka, litesink, valkey-relay, tenant-isolation, bounded-payload, human-review]
requires:
  - "19a-01"
  - "19a-02"
  - "19a-03"
provides:
  - ClickHouse migration 00004_otel_traces.sql (tenant_id UUID, 7-day TTL, ZSTD(1), bloom_filter(0.01) on trace_id)
  - "[HUMAN REVIEW] Fail-closed TracesWriter and ClickHouseTraceInserter rejecting invalid/empty tenant_id UUIDs (never uuid.Nil) and capping resource_attrs + span_attrs + events_json to 1 MiB per span via CapSpanPayload"
  - Optional sink.TracesSink interface, TopicTraces = "zenvora.traces.v1", KafkaSink/LiteSink/TapSink/RelayTapSink PublishSpans routing without SSE/Valkey metric spam
  - storage/cmd/writer/main.go consumer wiring for zenvora.traces.v1 committing offsets strictly after ClickHouse insert succeeds
  - "[HUMAN REVIEW] OTLP gRPC TraceService and HTTP POST /v1/traces in gateway reusing authenticateAndReadHTTP (16 MiB cap + per-tenant budget.Limiter), stripping tenant.id attributes from resource/span/event attrs, and binding SpanRecord.TenantID strictly from authenticated Identity.TenantID"
  - deploy/helm/zenvora/values.yaml kafka.topics updated to include zenvora.traces.v1
affects:
  - storage/clickhouse/migrations
  - storage/writer
  - storage/cmd/writer
  - gateway/internal/sink
  - gateway/internal/live
  - gateway/internal/otlp
  - gateway/cmd/gateway
  - deploy/helm/zenvora
files_modified:
  - storage/clickhouse/migrations/00004_otel_traces.sql
  - storage/writer/traces_writer.go
  - storage/writer/traces_writer_test.go
  - storage/cmd/writer/main.go
  - gateway/internal/sink/sink.go
  - gateway/internal/sink/sink_test.go
  - gateway/internal/live/hub.go
  - gateway/internal/live/valkey.go
  - gateway/internal/live/valkey_test.go
  - gateway/internal/otlp/traces.go
  - gateway/internal/otlp/server.go
  - gateway/internal/otlp/server_test.go
  - gateway/cmd/gateway/main.go
  - deploy/helm/zenvora/values.yaml
commits: []
plan_head_before: ad2a0f71b74470ecef59950d228b67ee1bd5d10f
plan_head_after: ad2a0f71b74470ecef59950d228b67ee1bd5d10f
verification:
  storage_go_test_short: "PASS (go test -short -count=1 ./...: clickhouse 0.165s [live tests skipped], cmd/writer 0.181s, postgres 0.120s, writer 0.156s; STORAGE_EXIT test=0)"
  storage_go_vet: "PASS (go vet ./...; STORAGE_EXIT vet=0)"
  storage_go_build: "PASS (go build ./cmd/writer/...; STORAGE_EXIT build=0; storage/writer.exe absent)"
  gateway_go_test: "PASS (go test -count=1 ./...: all 10 tested packages ok, cmd/pki [no test files]; GATEWAY_EXIT test=0)"
  gateway_go_test_otlp_traces_v: "PASS (go test -count=1 -v -run TestOTLPTraces ./internal/otlp/...: all 4 tests/subtests PASS in 0.188s)"
  gateway_go_vet: "PASS (go vet ./...; GATEWAY_EXIT vet=0)"
  gateway_go_build: "PASS (go build ./cmd/gateway/...; GATEWAY_EXIT build=0; gateway/gateway.exe absent)"
  go_race: "SKIPPED/BLOCKED (RACE_EXIT=1: cc1.exe: sorry, unimplemented: 64-bit mode not compiled in; local Windows gcc is 32-bit; runs in Linux CI)"
  clickhouse_live_schema_test: "SKIPPED (CH_PORT_9000_OPEN=False: no live ClickHouse listening on 127.0.0.1:9000; schema_test.go skips under -short without ZENVORA_CH_DSN)"
  values_yaml_syntax: "PASS (PyYAML yaml.safe_load on deploy/helm/zenvora/values.yaml -> YAML_OK)"
  topic_consistency_grep: "PASS (zenvora.traces.v1 present in gateway/internal/sink/sink.go:21, storage/cmd/writer/main.go:39,151, deploy/helm/zenvora/values.yaml:44)"
  go_mod_diff: "UNCHANGED_FROM_BASELINE (gateway/go.mod | 14 +++++++-------; storage/go.mod | 6 +++---; 0 new Go dependencies added)"
deviations:
  - "Commits held (commits: []): baseline HEAD is ad2a0f7 on main; pre-existing and Wave 1-3 uncommitted edits were left cleanly intact in the working tree."
  - "Live ClickHouse migration apply test (go test ./clickhouse/... without -short) was skipped because TCP 127.0.0.1:9000 is closed locally (CH_PORT_9000_OPEN=False)."
  - "go test -race could not run locally because the installed Windows gcc is 32-bit (cc1.exe: sorry, unimplemented: 64-bit mode not compiled in); remains a Linux CI gate."
  - "Added NewLiteSinkWithTraces(bw, tw, closer) and Config.TracesWriter on gateway/internal/sink while preserving NewLiteSink(bw, closer) for backwards compatibility; added KafkaSink.buildSpanRecords helper so unit tests verify topic/key/JSON encoding without a live Kafka broker."
  - "Cloned resAttrs per span in gateway/internal/otlp/traces.go before CapSpanPayload so capping one oversized span never mutates resource attributes shared with sibling spans in the same ResourceSpans batch."
  - "Did not edit STATE.md or ROADMAP.md per execution contract."
human_review_items:
  - "Task 1 / T-19a-14 [HUMAN REVIEW] `storage/writer/traces_writer.go`: Verify strict fail-closed uuid.Parse(r.TenantID) enforcement in both TracesWriter.WriteSpans and ClickHouseTraceInserter.InsertSpans (never falling back to uuid.Nil like flows_writer.go:69), and verify deterministic 1 MiB CapSpanPayload trimming preserves valid JSON."
  - "Task 2 / T-19a-13, T-19a-15 [HUMAN REVIEW] `gateway/internal/otlp/traces.go`: Verify tenant.id attribute stripping via attributesToMap across resource_attrs, span_attrs, and span events JSON, strict SpanRecord.TenantID binding from authenticated Identity.TenantID (failing closed when empty), reuse of authenticateAndReadHTTP (16 MiB body cap + per-tenant budget.Limiter), gRPC budget.Limiter + onGRPCReject accounting, and 1 MiB CapSpanPayload enforcement before PublishSpans."
metrics:
  tasks_completed: 2
  tasks_total: 2
  completed_date: "2026-12-20"
---

# Phase 19a Plan 04: OTLP Traces Data Plane Summary

**Implemented the zero-new-dependency data plane for minimal end-to-end OTLP traces (`GW-04`, decision `D-16`/`D-17`): ClickHouse `00004_otel_traces.sql` (`7-day` TTL, `ZSTD(1)`, `bloom_filter` on `trace_id`), fail-closed `TracesWriter` (`uuid.Parse` + `1 MiB` `CapSpanPayload`), `sink.TracesSink` across `KafkaSink`/`LiteSink`/`TapSink`/`RelayTapSink` (`zenvora.traces.v1`), `storage/cmd/writer` consumer flush/offset-commit wiring, `values.yaml` topic metadata, and gateway OTLP gRPC `TraceService` + HTTP `POST /v1/traces` with anti-spoof `tenant.id` stripping.**

## Tasks Completed

1. **Task 1 (tracer, TDD) — ClickHouse `00004_otel_traces.sql`, `TracesWriter`, and `Kafka`/`LiteSink`/`TapSink`/`RelayTapSink` routing**
   - Verified TDD RED (`RED_STORAGE=1 RED_GATEWAY=1`: undefined `SpanRecord`, `NewTracesWriter`, `MaxSpanPayloadBytes`, `TopicTraces`, `RelayTapSink.PublishSpans`, `TapSink.PublishSpans`).
   - Created `storage/clickhouse/migrations/00004_otel_traces.sql` (`-- +goose NO TRANSACTION`, `-- +goose Up`/`Down`, `otel_traces` table with `tenant_id UUID`, `DateTime64(9, 'UTC')` `Delta(8), ZSTD(1)`, `duration_ns` `T64, ZSTD(1)`, `resource_attrs`/`span_attrs`/`events_json` `ZSTD(1)`, `INDEX idx_trace_id trace_id TYPE bloom_filter(0.01) GRANULARITY 1`, `PARTITION BY toYYYYMMDD(start_time)`, `ORDER BY (tenant_id, service_name, toStartOfHour(start_time), trace_id, start_time)`, `TTL toDateTime(start_time) + INTERVAL 7 DAY DELETE`).
   - Created `storage/writer/traces_writer.go` with `MaxSpanPayloadBytes = 1 << 20`, `SpanRecord`, `TraceBatchInserter`, `ClickHouseTraceInserter`, `TracesWriter` (`WriteSpans`), and `CapSpanPayload`. Fails closed on empty/malformed `tenant_id` UUID via `uuid.Parse` (never coercing to `uuid.Nil`) in both `WriteSpans` and `InsertSpans`, and deterministically trims `events_json` (to `"[]"`), then largest `span_attrs`, then largest `resource_attrs` to stay within `1 MiB` per span.
   - Updated `gateway/internal/sink/sink.go` with `TopicTraces = "zenvora.traces.v1"`, optional `TracesSink` interface, `Config.TracesWriter`, `KafkaSink.PublishSpans` (plus `buildSpanRecords` helper keying `tenant_id:trace_id`), `NewLiteSinkWithTraces`, and `LiteSink.PublishSpans` (preserving `NewLiteSink` signature).
   - Updated `TapSink.PublishSpans` (`gateway/internal/live/hub.go`) and `RelayTapSink.PublishSpans` (`gateway/internal/live/valkey.go`) to delegate to `inner` when it implements `sink.TracesSink` (returning an explicit error if `!ok`) without forwarding spans to SSE metric subscribers or Valkey Pub/Sub.
   - Updated `storage/cmd/writer/main.go` to add `zenvora.traces.v1` to default `topicsEnv`, construct `tw`, decode `zenvora.traces.v1` records into `spans`, update the empty-batch guard (`len(envs) == 0 && len(flows) == 0 && len(spans) == 0`), flush `tw.WriteSpans(writeCtx, spans)` after flows before committing Kafka offsets, and record `wMetrics.RecordBatchWritten(inserted + len(flows) + len(spans))`.
   - Updated `deploy/helm/zenvora/values.yaml` line 44 (`kafka.topics`) to include `zenvora.traces.v1`.
   - Added unit tests in `storage/writer/traces_writer_test.go`, `gateway/internal/sink/sink_test.go`, and `gateway/internal/live/valkey_test.go`.

2. **Task 2 (TDD) — `[HUMAN REVIEW]` OTLP gRPC `TraceService` and HTTP `POST /v1/traces` in gateway**
   - Verified TDD RED (`RED_OTLP=1`: undefined `srv.TracesService`).
   - Created `gateway/internal/otlp/traces.go` using already-cached `go.opentelemetry.io/proto/otlp/collector/trace/v1` and `go.opentelemetry.io/proto/otlp/trace/v1`:
     - `TracesService()` gRPC server with `AuthenticateGRPC`, `budget.Limiter.AcquireWithReason`, `recordGRPCReject`, and `codes.ResourceExhausted`.
     - `HandleTracesHTTP` reusing `authenticateAndReadHTTP` (`16 MiB` `413` body cap and `429` budget enforcement).
     - `ingestTraces` failing closed on empty `id.TenantID`, skipping empty `trace_id`/`span_id`, hex-encoding IDs, stripping `tenant.id` via `attributesToMap` across resource/span/event attributes, extracting `service.name` (default `"unknown"`), cloning `resAttrs` per span, applying `writer.CapSpanPayload(&rec, writer.MaxSpanPayloadBytes)`, and dispatching via `sink.TracesSink` (explicit error if unsupported).
   - Updated `gateway/internal/otlp/server.go` (`RegisterHTTP`) to mount `/v1/traces`.
   - Updated `gateway/cmd/gateway/main.go` to import `tracev1` and register `tracev1.RegisterTraceServiceServer(otlpGRPCServer, otlpSrv.TracesService())`.
   - Added `TestOTLPTraces_HTTPAndGRPCRoundTrip`, `TestOTLPTraces_StripsSpoofedTenantID`, `TestOTLPTraces_Enforces16MiBBodyCapAndBudget`, and `TestOTLPTraces_SkipsEmptyIDsAndCaps1MiB` in `gateway/internal/otlp/server_test.go`.

## Verification Output Summary

- `Push-Location storage; go test -short -count=1 ./...; go vet ./...; go build ./cmd/writer/...; Pop-Location` → **PASS** (`STORAGE_EXIT test=0 vet=0 build=0`; `clickhouse` 0.165s [live tests skipped under `-short`], `cmd/writer` 0.181s, `postgres` 0.120s, `writer` 0.156s; `storage/writer.exe` removed).
- `Push-Location gateway; go test -count=1 ./...; go vet ./...; go build ./cmd/gateway/...; Pop-Location` → **PASS** (`GATEWAY_EXIT test=0 vet=0 build=0`; all 10 tested packages ok, `cmd/pki` [no test files]; `gateway/gateway.exe` removed).
- `Push-Location gateway; go test -count=1 -v -run TestOTLPTraces ./internal/otlp/...; Pop-Location` → **PASS** (`ok github.com/abhimanyu840/Zenvora/gateway/internal/otlp 0.188s`; all 4 tests and 3 subtests passed).
- `Push-Location gateway; go test -race -count=1 ./internal/otlp/...; Pop-Location` → **SKIPPED/BLOCKED** (`RACE_EXIT=1`: `cc1.exe: sorry, unimplemented: 64-bit mode not compiled in`; local Windows `gcc` is 32-bit; Linux CI gate).
- `Test-NetConnection -ComputerName 127.0.0.1 -Port 9000` → `CH_PORT_9000_OPEN=False` (live ClickHouse schema test skipped).
- `PyYAML yaml.safe_load` on `deploy/helm/zenvora/values.yaml` → **PASS** (`YAML_OK`).
- `Select-String -Pattern "zenvora\.traces\.v1"` → **PASS** (`gateway/internal/sink/sink.go:21`, `storage/cmd/writer/main.go:39,151`, `deploy/helm/zenvora/values.yaml:44`).
- `git diff --stat gateway/go.mod storage/go.mod` → `gateway/go.mod | 14 +++++++-------`, `storage/go.mod | 6 +++---` (identical to baseline; zero new Go dependencies added).

## Deviations from Plan

1. **Commits held (`commits: []`):** Baseline HEAD is `ad2a0f7` on `main`; all pre-existing and Wave 1–3 uncommitted edits were left intact in the working tree.
2. **Live ClickHouse schema test skipped:** TCP `127.0.0.1:9000` is closed locally (`CH_PORT_9000_OPEN=False`), so `storage/clickhouse/schema_test.go` ran only under `-short`.
3. **Windows `-race` unavailable:** Installed Windows `gcc` lacks 64-bit mode (`RACE_EXIT=1`); `-race` remains a Linux CI gate.
4. **Helper & backwards-compat additions:** Added `NewLiteSinkWithTraces` / `Config.TracesWriter` (keeping `NewLiteSink`), `KafkaSink.buildSpanRecords` (unit-testable record builder), and per-span `cloneStringMap(resAttrs)` before `CapSpanPayload` to prevent mutating shared resource attributes across sibling spans.
5. **No `STATE.md` / `ROADMAP.md` edits:** Left untouched per execution contract.

## Human Review Items

- **`storage/writer/traces_writer.go` (`T-19a-14` `[HUMAN REVIEW]`):** Confirm fail-closed `uuid.Parse(r.TenantID)` enforcement in `TracesWriter.WriteSpans` and `ClickHouseTraceInserter.InsertSpans` (never falling back to `uuid.Nil`) and deterministic `1 MiB` `CapSpanPayload` trimming.
- **`gateway/internal/otlp/traces.go` (`T-19a-13`, `T-19a-15` `[HUMAN REVIEW]`):** Confirm `tenant.id` stripping via `attributesToMap` across resource/span/event attributes, strict `SpanRecord.TenantID` binding from `Identity.TenantID`, `authenticateAndReadHTTP` reuse (`16 MiB` `413` + `429`), gRPC `ResourceExhausted` + `onGRPCReject`, and `1 MiB` `CapSpanPayload` capping before `PublishSpans`.
- *(Prior open human review items remain: Wave 1 `T-19a-02` in `gateway/internal/live/valkey.go`, Wave 3 `T-19a-09..11` in `gateway/internal/auth/bearer.go` and `gateway/internal/live/hub.go`.)*

## Known Stubs

None.

## Self-Check: PASSED (with documented local ClickHouse and `-race` skips)

- All 14 planned files exist on disk (`00004_otel_traces.sql`, `traces_writer.go`, `traces_writer_test.go`, `storage/cmd/writer/main.go`, `sink.go`, `sink_test.go`, `hub.go`, `valkey.go`, `valkey_test.go`, `traces.go`, `server.go`, `server_test.go`, `gateway/cmd/gateway/main.go`, `values.yaml`).
- Zero new Go dependencies added (`gateway/go.mod` and `storage/go.mod` unchanged relative to baseline).
- `gateway/gateway.exe` and `storage/writer.exe` confirmed absent.
- `STATE.md` and `ROADMAP.md` were not modified.

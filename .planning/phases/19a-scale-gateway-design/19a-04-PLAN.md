---
phase: 19a-scale-gateway-design
plan: "04"
type: execute
wave: 4
depends_on:
  - "19a-01"
  - "19a-02"
  - "19a-03"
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
autonomous: false
requirements:
  - GW-04

estimate:
  tokens: 58000
  raw_tokens: 41000
  tasks: 2
  confidence: med

must_haves:
  truths:
    - "ClickHouse migration 00004_otel_traces.sql creates tenant-scoped otel_traces with 7-day TTL, ZSTD compression, and bloom_filter index on trace_id"
    - "TracesWriter enforces 1 MiB span attr/event payload cap and FAILS CLOSED on invalid tenant_id UUID (never falling back to uuid.Nil)"
    - "Both TapSink (gateway/internal/live/hub.go) and RelayTapSink (gateway/internal/live/valkey.go) delegate PublishSpans to inner when inner implements sink.TracesSink (returning an explicit error if !ok) without spamming SSE metric subscribers, and unit tests verify trace passthrough in split-profile Valkey mode"
    - "[HUMAN REVIEW] Gateway accepts OTLP gRPC TraceService and HTTP POST /v1/traces reusing authenticateAndReadHTTP (16 MiB body cap + per-tenant budget.Limiter), stripping tenant.id attributes, binding SpanRecord.TenantID strictly from Identity.TenantID, and routing via zenvora.traces.v1 (Kafka) or LiteSink (direct)"
  artifacts:
    - path: "storage/clickhouse/migrations/00004_otel_traces.sql"
      provides: "Tenant-scoped ClickHouse otel_traces table (7-day TTL, ZSTD, bloom_filter trace_id)"
      contains: "otel_traces"
    - path: "storage/writer/traces_writer.go"
      provides: "SpanRecord, TraceBatchInserter, ClickHouseTraceInserter, TracesWriter with strict UUID check and 1 MiB cap"
      contains: "MaxSpanPayloadBytes"
    - path: "gateway/internal/live/valkey.go"
      provides: "RelayTapSink.PublishSpans delegation to inner sink.TracesSink with explicit error when unsupported"
      contains: "PublishSpans"
    - path: "gateway/internal/otlp/traces.go"
      provides: "OTLP gRPC TraceService + HTTP POST /v1/traces reusing authenticateAndReadHTTP and stripping tenant.id"
      contains: "HandleTracesHTTP"
  key_links:
    - from: "gateway/internal/otlp/traces.go"
      to: "gateway/internal/sink/sink.go"
      via: "PublishSpans routing through TapSink/RelayTapSink to Kafka topic zenvora.traces.v1 or LiteSink TracesWriter"
    - from: "storage/cmd/writer/main.go"
      to: "storage/writer/traces_writer.go"
      via: "zenvora.traces.v1 consumer decoding writer.SpanRecord and committing offsets only after InsertSpans succeeds"
    - from: "gateway/internal/live/valkey.go"
      to: "gateway/internal/sink/sink.go"
      via: "RelayTapSink implementing sink.TracesSink by delegating to inner when inner implements sink.TracesSink"
---

<objective>
Deliver the data-plane half of the minimal end-to-end OTLP traces slice (`GW-04`, decision `D-16` **Reversibility: `costly`**) with zero new external dependencies: ClickHouse `00004_otel_traces.sql` + `TracesWriter` (`zenvora.traces.v1` Kafka / `LiteSink` direct / `TapSink` + `RelayTapSink` passthrough) and gateway OTLP gRPC `TraceService` + HTTP `POST /v1/traces`. (API + UI live in `19a-06-PLAN.md`, Wave 5.)

Purpose: Accept, validate, cap, and persist tenant-scoped spans end-to-end without regenerating `ingest.proto` (`buf` absent locally) or adding any new Go package.
Output: Migration `00004_otel_traces.sql`, `TracesWriter`, `sink.TracesSink` across `KafkaSink`/`LiteSink`/`TapSink`/`RelayTapSink`, gateway `otlp/traces.go`, `values.yaml` topic metadata, and unit tests.
</objective>

<execution_context>
@~/.gemini/antigravity/gsd-core/workflows/execute-plan.md
@~/.gemini/antigravity/gsd-core/templates/summary.md
</execution_context>

<context>
@.planning/phases/19a-scale-gateway-design/19a-CONTEXT.md
@.planning/phases/19a-scale-gateway-design/19a-RESEARCH.md
@.planning/phases/19a-scale-gateway-design/19a-PATTERNS.md

@storage/clickhouse/migrations/00002_logs_events.sql
@storage/clickhouse/migrations/00003_flows.sql
@storage/clickhouse/schema_test.go
@storage/writer/writer.go
@storage/writer/flows_writer.go
@storage/cmd/writer/main.go
@gateway/internal/sink/sink.go
@gateway/internal/sink/sink_test.go
@gateway/internal/live/hub.go
@gateway/internal/live/valkey.go
@gateway/internal/otlp/server.go
@gateway/cmd/gateway/main.go
</context>

<tasks>

<task type="tracer" tdd="true">
  <name>Task 1: ClickHouse 00004_otel_traces.sql, TracesWriter (strict UUID + 1 MiB cap), Kafka/LiteSink/TapSink/RelayTapSink routing</name>
  <files>storage/clickhouse/migrations/00004_otel_traces.sql, storage/writer/traces_writer.go, storage/writer/traces_writer_test.go, storage/cmd/writer/main.go, gateway/internal/sink/sink.go, gateway/internal/sink/sink_test.go, gateway/internal/live/hub.go, gateway/internal/live/valkey.go, gateway/internal/live/valkey_test.go, deploy/helm/zenvora/values.yaml</files>
  <reversibility>costly — introduces new ClickHouse table `otel_traces`, Kafka topic `zenvora.traces.v1`, writer path, API router, and UI trace viewer (per D-16).</reversibility>
  <read_first>
    - storage/clickhouse/migrations/00002_logs_events.sql
    - storage/clickhouse/migrations/00003_flows.sql
    - storage/clickhouse/schema_test.go (lines 17-35, skips under `-short` without `ZENVORA_CH_DSN`)
    - storage/writer/writer.go (lines 255-270, strict UUID validation)
    - storage/writer/flows_writer.go
    - storage/cmd/writer/main.go
    - gateway/internal/sink/sink.go (line 56 `kgo.AllowAutoTopicCreation()`)
    - gateway/internal/sink/sink_test.go
    - gateway/internal/live/hub.go (TapSink at lines 234-251)
    - gateway/internal/live/valkey.go (RelayTapSink from Plan 19a-01)
    - gateway/internal/live/valkey_test.go
    - deploy/helm/zenvora/values.yaml (line 44)
    - .planning/phases/19a-scale-gateway-design/19a-CONTEXT.md (decisions D-16, D-17)
  </read_first>
  <behavior>
    - TestTracesWriter_InsertsValidSpans: inserts valid `SpanRecord` slice via mock `TraceBatchInserter`.
    - TestTracesWriter_RejectsInvalidTenantUUID: returns an explicit error on empty or malformed `tenant_id` (NEVER falls back to `uuid.Nil`).
    - TestTracesWriter_Enforces1MiBSpanCap: caps combined `resource_attrs` + `span_attrs` + `events_json` to `1 MiB` (`1 << 20`) per span cleanly without panicking or dropping the entire batch unexpectedly.
    - TestKafkaSinkAndLiteSink_PublishSpans: `KafkaSink` routes `SpanRecord` JSON to `zenvora.traces.v1` keyed by `tenant_id:trace_id`; `LiteSink` delegates directly to `TracesWriter`.
    - TestRelayTapSink_PublishSpansPassthrough: `RelayTapSink` delegates `PublishSpans` to `inner` when `inner` implements `sink.TracesSink` (without publishing spans to Valkey metric channel), and returns an explicit error when `inner` does not implement `sink.TracesSink` (matching `TapSink`).
  </behavior>
  <action>
Implement the persistence layer mirroring `flows_writer.go` shape WITHOUT `flows_writer.go:69`'s `uuid.Nil` bug (per D-16, D-17, zero new deps, no `ingest.proto` change):
1. Create `storage/clickhouse/migrations/00004_otel_traces.sql` (embedded automatically by `storage/embed.go:7-8`):
   - `-- +goose NO TRANSACTION` / `-- +goose Up` / `-- +goose Down` (`DROP TABLE IF EXISTS otel_traces;`).
   - Columns: `tenant_id UUID`, `trace_id String`, `span_id String`, `parent_span_id String`, `service_name LowCardinality(String)`, `span_name String`, `span_kind LowCardinality(String)`, `start_time DateTime64(9, 'UTC') CODEC(Delta(8), ZSTD(1))`, `end_time DateTime64(9, 'UTC') CODEC(Delta(8), ZSTD(1))`, `duration_ns UInt64 CODEC(T64, ZSTD(1))`, `status_code LowCardinality(String)`, `status_message String CODEC(ZSTD(1))`, `resource_attrs Map(String, String) CODEC(ZSTD(1))`, `span_attrs Map(String, String) CODEC(ZSTD(1))`, `events_json String CODEC(ZSTD(1))`.
   - `INDEX idx_trace_id trace_id TYPE bloom_filter(0.01) GRANULARITY 1`.
   - `ENGINE = MergeTree() PARTITION BY toYYYYMMDD(start_time) ORDER BY (tenant_id, service_name, toStartOfHour(start_time), trace_id, start_time) TTL toDateTime(start_time) + INTERVAL 7 DAY DELETE;`.
   - Note: `storage/clickhouse/schema_test.go:22-24` skips under `-short` when `ZENVORA_CH_DSN` is unset; run without `-short` against live Compose ClickHouse when available to verify `00004_otel_traces.sql` applies cleanly.
2. Create `storage/writer/traces_writer.go`:
   - Define `const MaxSpanPayloadBytes = 1 << 20` (`1 MiB`), `SpanRecord` struct, `TraceBatchInserter` interface, `ClickHouseTraceInserter`, and `TracesWriter` (`WriteSpans`).
   - **FAIL CLOSED on invalid `tenant_id`:** copy `writer.go:259-262` (`uuid.Parse(r.TenantID)` returning an explicit error — NEVER coerce to `uuid.Nil` like `flows_writer.go:69`).
   - Implement `CapSpanPayload(r *SpanRecord, maxBytes int)` trimming oversized `events_json` / attr entries deterministically so serialized `resource_attrs` + `span_attrs` + `events_json` never exceeds `1 MiB` per span.
3. Update `gateway/internal/sink/sink.go`, `TapSink` in `gateway/internal/live/hub.go:234-251`, and `RelayTapSink` in `gateway/internal/live/valkey.go` (using optional interface `TracesSink` so `sink.Sink` stays backwards-compatible for existing stubs):
   - Add `TopicTraces = "zenvora.traces.v1"`.
   - Add optional `TracesSink` interface: `PublishSpans(ctx context.Context, spans []writer.SpanRecord) error`.
   - Implement `PublishSpans` on `KafkaSink` (JSON marshal per span, key `tenant_id:trace_id`, topic `TopicTraces`) and `LiteSink` (initializes `TracesWriter` when `conn != nil` or accepts optional `TracesWriter` in `Config`, delegates directly).
   - Implement `PublishSpans` on both `live.TapSink` (`hub.go`) and `live.RelayTapSink` (`valkey.go`): delegate to `inner` when `inner` implements `sink.TracesSink`, return an explicit error if `!ok`, and never forward spans to metric SSE subscribers or Valkey Pub/Sub.
4. Update `storage/cmd/writer/main.go`:
   - Append `zenvora.traces.v1` to default `topicsEnv` (line 39).
   - Instantiate `tw := writer.NewTracesWriter(writer.NewClickHouseTraceInserter(conn))`.
   - Decode `rec.Topic == "zenvora.traces.v1"` records into `var spans []writer.SpanRecord` (declared alongside `envs`/`flows` at `main.go:137-138`), update the empty-batch guard at `storage/cmd/writer/main.go:157` (`len(envs) == 0 && len(flows) == 0 && len(spans) == 0`), flush via `tw.WriteSpans(writeCtx, spans)` right after flows at `storage/cmd/writer/main.go:177-179` (`if writeErr == nil && len(spans) > 0 { writeErr = tw.WriteSpans(writeCtx, spans) }`), update `wMetrics.RecordBatchWritten(inserted + len(flows) + len(spans))` at `storage/cmd/writer/main.go:220`, and commit Kafka offsets ONLY after ClickHouse insert succeeds.
5. Update `deploy/helm/zenvora/values.yaml:44`: add `zenvora.traces.v1` to `kafka.topics`. (Note: `kafka-kraft.yaml` relies on `kgo.AllowAutoTopicCreation()` at `gateway/internal/sink/sink.go:56` for dynamic topic creation; updating `values.yaml:44` keeps chart topic metadata consistent.)
6. Write unit tests in `storage/writer/traces_writer_test.go`, extend `gateway/internal/sink/sink_test.go`, and add `TestRelayTapSink_PublishSpansPassthrough` in `gateway/internal/live/valkey_test.go` verifying trace passthrough in split-profile mode with Valkey relay enabled.
  </action>
  <acceptance_criteria>
    - `00004_otel_traces.sql` defines `otel_traces` with `tenant_id UUID`, `INTERVAL 7 DAY DELETE`, `ZSTD(1)`, and `bloom_filter` on `trace_id`.
    - `TracesWriter` rejects invalid `tenant_id` UUIDs explicitly and caps span attr/event payloads at `1 MiB`.
    - Both `TapSink` and `RelayTapSink` implement `sink.TracesSink` delegation and return an explicit error when `inner` lacks `TracesSink`, proven by `TestRelayTapSink_PublishSpansPassthrough`.
    - `storage/cmd/writer/main.go` updates line 157 (`&& len(spans) == 0`), lines 177-179 (`tw.WriteSpans`), and line 220 (`RecordBatchWritten(inserted + len(flows) + len(spans))`) so traces-only Kafka batches flush and increment batch metrics.
    - `zenvora.traces.v1` is declared consistently in `sink.go`, `storage/cmd/writer/main.go`, and `deploy/helm/zenvora/values.yaml`.
    - `storage` (`-short`), `gateway/internal/sink`, and `gateway/internal/live` tests pass.
  </acceptance_criteria>
  <verify>
    <automated>Push-Location storage; go test -short -v ./clickhouse/... ./writer/... ./cmd/writer/...; $rc = $LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }; Push-Location gateway; go test -v ./internal/sink/... ./internal/live/...; $rc = $LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }</automated>
    <fails_when>Non-zero exit code, any failure in `TracesWriter` UUID rejection / `1 MiB` cap / `RelayTapSink` passthrough tests, or ClickHouse migration embed/parse error.</fails_when>
  </verify>
  <done>ClickHouse migration `00004_otel_traces.sql`, fail-closed `TracesWriter`, and `zenvora.traces.v1` Kafka/`LiteSink`/`TapSink`/`RelayTapSink` wiring pass unit tests.</done>
</task>

<task type="auto" tdd="true">
  <name>Task 2: [HUMAN REVIEW] OTLP gRPC TraceService and HTTP POST /v1/traces in gateway</name>
  <files>gateway/internal/otlp/traces.go, gateway/internal/otlp/server.go, gateway/internal/otlp/server_test.go, gateway/cmd/gateway/main.go</files>
  <read_first>
    - gateway/internal/otlp/server.go
    - gateway/internal/otlp/server_test.go
    - gateway/cmd/gateway/main.go (lines 200-240)
    - .planning/phases/19a-scale-gateway-design/19a-CONTEXT.md (decisions D-16, D-17)
  </read_first>
  <behavior>
    - TestOTLPTraces_HTTPAndGRPCRoundTrip: valid OTLP protobuf & JSON trace batches produce `SpanRecord` entries with hex-encoded `trace_id` (32 chars), `span_id`/`parent_span_id` (16 chars), `service_name`, `span_kind`, `duration_ns`, `status_code`, and `events_json`.
    - TestOTLPTraces_StripsSpoofedTenantID: ignores `tenant.id` in both resource attributes and span attributes; binds `SpanRecord.TenantID` strictly to authenticated `id.TenantID`.
    - TestOTLPTraces_Enforces16MiBBodyCapAndBudget: `POST /v1/traces` reuses `authenticateAndReadHTTP`, returning `413` over `16 MiB` and `429` / `codes.ResourceExhausted` when `budget.Limiter` rejects.
    - TestOTLPTraces_SkipsEmptyIDsAndCaps1MiB: skips spans missing `trace_id` or `span_id` and invokes `writer.CapSpanPayload` (`1 MiB`) before calling `PublishSpans`.
  </behavior>
  <action>
Add OTLP trace ingestion in `gateway/internal/otlp/traces.go` using already-cached `go.opentelemetry.io/proto/otlp/collector/trace/v1` and `go.opentelemetry.io/proto/otlp/trace/v1` (zero new deps, `[HUMAN REVIEW]` tenant-spoof check, per D-16, D-17):
1. Create `gateway/internal/otlp/traces.go`:
   - `func (s *Server) TracesService() tracev1.TraceServiceServer` returning `&tracesGRPCServer{srv: s}`.
   - `Export` on `tracesGRPCServer`: authenticate via `s.auth.AuthenticateGRPC(ctx)` (matching `metricsGRPCServer`), check `s.budget.AcquireWithReason(id.TenantID)` returning `codes.ResourceExhausted` + invoking `onReject("otlp", reason, id.TenantID)`, then call `s.ingestTraces(ctx, id, req)`.
   - `func (s *Server) HandleTracesHTTP(w http.ResponseWriter, r *http.Request)`: mirror `HandleLogsHTTP` reusing `s.authenticateAndReadHTTP(w, r)` so `16 MiB` (`413`) and `budget.Limiter` (`429`) apply automatically. Unmarshal `ExportTraceServiceRequest`, call `s.ingestTraces`, and write `ExportTraceServiceResponse`.
   - `ingestTraces`: iterate `ResourceSpans` -> `ScopeSpans` -> `Spans`; skip empty `TraceId` or `SpanId`; hex-encode IDs; reuse `attributesToMap` (which strips `tenant.id`!) for both `resource_attrs` and `span_attrs`; set `TenantID` strictly from `id.TenantID`; extract `service.name` (default `"unknown"`); serialize span events cleanly to `events_json`; cap payload via `writer.CapSpanPayload(&rec, writer.MaxSpanPayloadBytes)`; dispatch via `ts, ok := s.sink.(sink.TracesSink)` (return explicit error if sink does not support traces).
2. In `gateway/internal/otlp/server.go`: mount `mux.HandleFunc("/v1/traces", s.HandleTracesHTTP)` inside `RegisterHTTP`.
3. In `gateway/cmd/gateway/main.go`: import `tracev1 "go.opentelemetry.io/proto/otlp/collector/trace/v1"` and register `tracev1.RegisterTraceServiceServer(otlpGRPCServer, otlpSrv.TracesService())` right next to `MetricsService` and `LogsService`.
4. Add focused tests in `gateway/internal/otlp/server_test.go` covering all `<behavior>` cases.
  </action>
  <acceptance_criteria>
    - Both gRPC `TraceService` and HTTP `POST /v1/traces` are registered and enforce auth, `16 MiB` body cap, `budget.Limiter`, and `1 MiB` span cap.
    - Spoofed `tenant.id` resource/span attributes are stripped and never copied into `SpanRecord.TenantID`.
    - `gateway/internal/otlp` and `gateway/cmd/gateway` tests pass.
  </acceptance_criteria>
  <verify>
    <automated>Push-Location gateway; go test -v ./internal/otlp/... ./cmd/gateway/...; $rc = $LASTEXITCODE; Pop-Location; if ($rc -ne 0) { exit $rc }</automated>
    <fails_when>Non-zero exit code, any failure in `TestOTLPTraces*`, or compilation error.</fails_when>
  </verify>
  <done>OTLP gRPC `TraceService` and HTTP `POST /v1/traces` are wired end-to-end with anti-spoof and bounded resource checks passing.</done>
</task>

</tasks>

<threat_model>
## Trust Boundaries

| Boundary | Description |
|----------|-------------|
| OTLP client → gateway `TraceService` / `POST /v1/traces` | Untrusted span payloads, attributes, and potential spoofed `tenant.id` |
| Gateway → `TapSink`/`RelayTapSink` → Kafka `zenvora.traces.v1` → `TracesWriter` → ClickHouse | Span JSON decoding and UUID tenant binding before DB write |

## STRIDE Threat Register

| Threat ID | Category | Component | Severity | Disposition | Mitigation Plan |
|-----------|----------|-----------|----------|-------------|-----------------|
| T-19a-13 | Spoofing | `gateway/internal/otlp/traces.go` | critical | mitigate | `[HUMAN REVIEW]` Strip `tenant.id` from resource and span attributes via `attributesToMap`; bind `SpanRecord.TenantID` strictly from authenticated `Identity.TenantID`. |
| T-19a-14 | Tampering | `storage/writer/traces_writer.go` | critical | mitigate | `[HUMAN REVIEW]` Fail closed on invalid or empty `tenant_id` UUID (`uuid.Parse` error), never falling back to `uuid.Nil` (unlike `flows_writer.go:69`). |
| T-19a-15 | Denial of Service | `gateway/internal/otlp/traces.go` & `storage/writer/traces_writer.go` | high | mitigate | Enforce `16 MiB` HTTP body cap (`413`), `budget.Limiter` (`429`/`ResourceExhausted`), `1 MiB` per-span attr/event cap (`CapSpanPayload`), and `7-day` ClickHouse TTL. |
</threat_model>

<artifacts_produced>
## Artifacts this plan produces
- New files: `storage/clickhouse/migrations/00004_otel_traces.sql`, `storage/writer/traces_writer.go`, `storage/writer/traces_writer_test.go`, `gateway/internal/otlp/traces.go`.
- Modified files: `storage/cmd/writer/main.go`, `gateway/internal/sink/sink.go`, `gateway/internal/sink/sink_test.go`, `gateway/internal/live/hub.go`, `gateway/internal/live/valkey.go`, `gateway/internal/live/valkey_test.go`, `gateway/internal/otlp/server.go`, `gateway/internal/otlp/server_test.go`, `gateway/cmd/gateway/main.go`, `deploy/helm/zenvora/values.yaml`.
- New interfaces/routes/topics: `sink.TracesSink`, `TopicTraces = "zenvora.traces.v1"`, gRPC `TraceService`, HTTP `POST /v1/traces`, `writer.TracesWriter`, `writer.CapSpanPayload`.
</artifacts_produced>

<verification>
- `storage` (`-short`), `gateway/internal/{sink,live,otlp}`, and `gateway/cmd/gateway` Go tests pass.
- Note in SUMMARY whether live ClickHouse schema test (`go test ./clickhouse/...` without `-short`) ran or was skipped.
- Human security review gate flagged for `[HUMAN REVIEW]` tasks (anti-spoof `tenant.id`, UUID fail-closed).
</verification>

<success_criteria>
- OTLP traces flow from gRPC `TraceService` and HTTP `POST /v1/traces` through `TapSink`/`RelayTapSink` into Kafka `zenvora.traces.v1` / `LiteSink` and `TracesWriter` into ClickHouse `otel_traces` with zero new external dependencies.
</success_criteria>

<output>
Create `.planning/phases/19a-scale-gateway-design/19a-04-SUMMARY.md` when done.
</output>

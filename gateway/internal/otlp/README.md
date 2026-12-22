# gateway/internal/otlp

## Overview

OTLP ingestion server (`package otlp`) supporting both gRPC and HTTP (protobuf and JSON) for metrics (`/v1/metrics`), logs (`/v1/logs`), and traces (`/v1/traces`). Enforces dual mTLS/Bearer authentication, per-tenant budget limits, and bounded HTTP request bodies.

Source files: [server.go](./server.go), [traces.go](./traces.go).

## Interface

- **Constants**
  - `[server.go:DefaultMaxBodyBytes]` (`16 << 20`, 16 MiB).
  - `[server.go:defaultHostID]` (`"otlp-unknown"`).
- **Server Setup & Configuration**
  - `[server.go:Server]`, `[server.go:NewServer]`.
  - `[server.go:Server.SetBudgetLimiter]` — attaches optional `*budget.Limiter`.
  - `[server.go:Server.SetMaxBodyBytes]` — overrides HTTP body limit (ignores `<= 0`).
  - `[server.go:Server.SetRejectCallback]` — callback for HTTP (and gRPC fallback) rejections (profile `"otlp"`).
  - `[server.go:Server.SetGRPCRejectCallback]` — separate callback for gRPC rejections only.
- **gRPC Services**
  - `[server.go:Server.MetricsService]` — returns `metricsv1.MetricsServiceServer`.
  - `[server.go:Server.LogsService]` — returns `logsv1.LogsServiceServer`.
  - `[traces.go:Server.TracesService]` — returns `tracev1.TraceServiceServer`.
- **HTTP Routes & Handlers**
  - `[server.go:Server.RegisterHTTP]` — mounts `/v1/metrics`, `/v1/logs`, and `/v1/traces`.
  - `[server.go:Server.HandleMetricsHTTP]`, `[server.go:Server.HandleLogsHTTP]`, `[traces.go:Server.HandleTracesHTTP]`.

## Invariants

- `[server.go:Server.authenticateAndReadHTTP]` & gRPC `Export` handlers: authenticate via `auth.DualAuthenticator` before acquiring per-tenant budget; return HTTP `429` or gRPC `codes.ResourceExhausted` when over budget.
- `[server.go:Server.authenticateAndReadHTTP]`: restricts HTTP routes to `POST` (`405`), accepts only empty, `application/x-protobuf`, `application/protobuf`, or `application/json` content types (`415`), and caps body size via `http.MaxBytesReader` (`413`, firing `budget.ReasonBodySize`).
- `[server.go:unmarshalOTLP]`: JSON decoding sets `protojson.UnmarshalOptions{DiscardUnknown: true}`.
- `[server.go:attributesToMap]` & `[server.go:mergeLabels]`: strip empty keys and `"tenant.id"` attributes so payloads cannot spoof tenant identity.
- `[server.go:deriveHostID]`: resolves `hostID` from resource attributes `host.name`, `host.id`, `service.name`, then `id.HostID`, then `"otlp-unknown"`.
- `[server.go:Server.ingestMetrics]`: maps Gauge to `METRIC_KIND_GAUGE`, monotonic Sum to `METRIC_KIND_COUNTER` (non-monotonic to gauge), and Histogram/Summary to `_count` (counter) and `_sum` (gauge).
- `[server.go:Server.ingestLogs]`: uses `TimeUnixNano` or falls back to `ObservedTimeUnixNano`; defaults scope source to `"otlp"`.
- `[traces.go:Server.ingestTraces]`: requires non-empty `id.TenantID`; skips spans with empty `trace_id` or `span_id`; clamps negative durations so `endTime >= startTime` and `durationNS >= 0`; invokes `writer.CapSpanPayload(&rec, writer.MaxSpanPayloadBytes)`; requires `s.sink` to implement `sink.TracesSink`.

## Side Effects

- `[server.go:Server.ingestMetrics]` / `[server.go:Server.ingestLogs]`: publish `ingestv1.Envelope` messages to `s.sink.Publish`.
- `[traces.go:Server.ingestTraces]`: publishes `[]writer.SpanRecord` slices via `sink.TracesSink.PublishSpans`.
- `[server.go:Server.recordReject]` / `[server.go:Server.recordGRPCReject]`: invoke rejection callbacks.
- HTTP handlers read request bodies and write protobuf or JSON responses.

## Verification

- Windows (PowerShell): `cd gateway; go test ./...`
- Linux / CI: `cd gateway && go test ./...`

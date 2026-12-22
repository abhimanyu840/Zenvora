# Storage Writer Package

## Overview

Go library (`package writer`) implementing batched ClickHouse writers for metric series/samples, logs, events, heartbeats (`writer.go`), network flows (`flows_writer.go`), OpenTelemetry trace spans (`traces_writer.go`), and bounded zstd-compressed JSONL cold archiving of flows to SeaweedFS S3 (`flows_cold_archiver.go`).

## Interface

- **Connection helper (`writer.go:156`):**
  - `OpenClickHouse(ctx, dsn) (driver.Conn, error)` — parses DSN, opens connection, verifies via `Ping`.
- **Telemetry writer (`writer.go`):**
  - Row types: `SeriesRow`, `SampleRow`, `LogRow`, `EventRow`.
  - `BatchInserter` interface (`InsertSeries`, `InsertSamples`, `InsertLogs`, `InsertEvents`) + `ClickHouseInserter` (`NewClickHouseInserter`).
  - `ComputeSeriesID(tenantID, hostID, metricName string, labels map[string]string) uuid.UUID` — deterministic UUIDv5 (`seriesNamespaceUUID`) over `tenant|host|metric|sorted k=v`.
  - `BatchWriter` (`NewBatchWriter`) — `WriteEnvelopes(ctx, []*ingestv1.Envelope) (int, error)` converts metrics, logs, events, and heartbeats into batched ClickHouse inserts.
- **Flows writer (`flows_writer.go`):**
  - `FlowRecord` struct (JSON-tagged, 20 columns matching `flows_raw`).
  - `FlowBatchInserter` interface + `ClickHouseFlowInserter` (`NewClickHouseFlowInserter`).
  - `FlowsWriter` (`NewFlowsWriter`) — `WriteFlows(ctx, []FlowRecord) error`.
- **Flows cold archiver (`flows_cold_archiver.go`):**
  - `DefaultMaxFlowArchiveBufferBytes` (`16 MiB`).
  - `ObjectUploader` interface + `HTTPObjectUploader{Endpoint, Client}`.
  - `FlowsColdArchiver` (`NewFlowsColdArchiver(uploader, bucket, maxBufferBytes)`) — `ArchiveFlows(ctx, []FlowRecord) error`, `Flush(ctx) error`.
- **Traces writer (`traces_writer.go`):**
  - `MaxSpanPayloadBytes` (`1 MiB`).
  - `SpanRecord` struct (JSON-tagged, 15 columns matching `otel_traces`).
  - `TraceBatchInserter` interface + `ClickHouseTraceInserter` (`NewClickHouseTraceInserter`).
  - `TracesWriter` (`NewTracesWriter`) — `WriteSpans(ctx, []SpanRecord) error`.
  - `CapSpanPayload(r *SpanRecord, maxBytes int)` — deterministic payload shedding to `maxBytes`.

## Invariants

- **Bounded memory & labels (`writer.go:19-22`):** `maxSeenSeriesEntries = 100_000`, `maxSeenIdempEntries = 100_000`, `maxEnvelopeAttributes = 16`, `maxEnvelopeAttrValueByte = 128`. `seenSeries` clears wholesale when capacity would be exceeded (`writer.go:607-609`); `seenIdemp` uses a FIFO ring buffer (`boundedKeySet`).
- **Idempotency coordination (`writer.go:317-435`):** `WriteEnvelopes` pre-validates all `tenant_id` UUIDs, sorts and atomically claims `(tenantID, sourceScope, idempotencyKey, payloadType)` keys in-flight (`inFlightIdemp`), blocks concurrent callers on duplicate keys, and commits keys to `seenIdemp` only after all four ClickHouse inserts succeed (`committed = true` at `writer.go:593`). `seenSeries` is updated immediately after `InsertSeries` succeeds (`writer.go:572`).
- **Provenance enrichment (`writer.go:667-695`):** `enrichEnvelopeAttributes` attaches non-empty `source_id`, `source_instance_id`, `collection_method`, `idempotency_key`, and `mapping_profile_version` without overwriting existing keys, respecting the 16-label and 128-byte UTF-8-safe value caps.
- **Tenant UUID validation asymmetry:** `BatchWriter.WriteEnvelopes` (`writer.go:401-404`) and `TracesWriter.WriteSpans` / `ClickHouseTraceInserter.InsertSpans` (`traces_writer.go:68-71,132-134`) fail closed on invalid `tenant_id` UUIDs. By contrast, `ClickHouseFlowInserter.InsertFlows` (`flows_writer.go:67-70`) silently coerces invalid `TenantID` strings to `uuid.Nil`, and `FlowsColdArchiver.ArchiveFlows` (`flows_cold_archiver.go:119-122`) falls back to `"unknown"` when `TenantID` is empty.
- **Trace payload cap (`traces_writer.go:191-233`):** `CapSpanPayload` operates on cloned records in `WriteSpans` and sheds in deterministic order: (1) `events_json` → `"[]"`, (2) largest `span_attrs` entries (tie-break key descending), (3) largest `resource_attrs` entries, (4) `events_json` → `""` only for extreme tiny budgets.
- **Cold archive format (`flows_cold_archiver.go:112-176`):** Buffers uncompressed JSONL partitioned by `(tenant_id, date=YYYY-MM-DD)`, auto-flushes before exceeding `maxBufferBytes`, compresses with `zstd`, and uploads to `{bucket}/{tenant_id}/dt={YYYY-MM-DD}/part-{unixNano}-{seq}.jsonl.zst`. `HTTPObjectUploader` uses a `30s` default timeout and caps error body reads at `1024` bytes.
- **IP normalization (`flows_writer.go:109-115`):** `parseIPOrZero` stores all IPs as 16-byte IPv6 slices (`netip.Addr.As16()`), defaulting unparseable values to `::`.

## Side Effects

- Performs batched ClickHouse `PrepareBatch`/`Send` writes to `metrics_series`, `metrics_samples`, `logs`, `events`, `flows_raw`, and `otel_traces`.
- `FlowsColdArchiver` performs HTTP `PUT` requests with `Content-Type: application/zstd` to `{Endpoint}/{bucket}/{key}`.
- Holds in-process mutex-guarded deduplication state (`seenSeries`, `seenIdemp`, `inFlightIdemp`) and archive buffers.

## Verification

```powershell
cd storage; go test -short ./...
```

(Unit tests: `writer_test.go`, `writer_idemp_test.go`, `flows_writer_test.go`, `traces_writer_test.go`. Command not executed by this documentation worker.)

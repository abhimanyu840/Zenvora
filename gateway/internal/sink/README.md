# gateway/internal/sink

## Overview

Telemetry sink abstraction (`package sink`) supporting Kafka production (`KafkaSink`) for standard mode and direct ClickHouse writes (`LiteSink`) backed by a durable, bounded on-disk FIFO WAL spool (`EnvelopeSpool`) with jittered exponential-backoff replay for `lite`/`none` mode.

Source files: [sink.go](./sink.go), [spool.go](./spool.go).

## Interface

- **Sink Interfaces, Constants & Factory (`sink.go`)**
  - Topics: `TopicMetrics` (`"zenvora.metrics.v1"`), `TopicLogs` (`"zenvora.logs.v1"`), `TopicEvents` (`"zenvora.events.v1"`), `TopicTraces` (`"zenvora.traces.v1"`), `TopicFlows` (`"zenvora.flows.v1"`).
  - `[sink.go:Sink]` — `Publish(ctx, *ingestv1.Envelope) error`, `Close() error`.
  - `[sink.go:TracesSink]` — `PublishSpans(ctx, []writer.SpanRecord) error`.
  - `[sink.go:Config]`, `[sink.go:NewSink]` — builds `KafkaSink` for `""`/`"kafka"`, or `LiteSink` for `"none"`/`"lite"`.
- **KafkaSink (`sink.go`)**
  - `[sink.go:KafkaSink]`, `[sink.go:KafkaSink.TopicForEnvelope]`, `[sink.go:KafkaSink.Publish]`, `[sink.go:KafkaSink.PublishSpans]`, `[sink.go:KafkaSink.PublishFlowBatch]`, `[sink.go:KafkaSink.Close]`.
- **LiteSink (`sink.go`)**
  - `[sink.go:LiteSink]`, `[sink.go:NewLiteSink]`, `[sink.go:NewLiteSinkWithTraces]`, `[sink.go:NewLiteSinkWithConfig]`.
  - `[sink.go:LiteSink.Publish]`, `[sink.go:LiteSink.Flush]`, `[sink.go:LiteSink.SpoolStats]`, `[sink.go:LiteSink.PublishSpans]`, `[sink.go:LiteSink.Close]`.
- **EnvelopeSpool (`spool.go`)**
  - Defaults & env var: `DefaultSpoolMaxBytes` (`64 << 20`, 64 MiB), `DefaultSpoolMaxItemBytes` (`4 << 20`, 4 MiB), `DefaultReplayBatchSize` (`256`), `DefaultReplayInterval` (`250ms`), `DefaultReplayBackoffMin` (`100ms`), `DefaultReplayBackoffMax` (`30s`), `SpoolDirEnvVar` (`"ZENVORA_LITE_SPOOL_DIR"`).
  - Sentinel errors: `ErrInvalidSpoolDir`, `ErrSpoolItemTooLarge`, `ErrInvalidSpoolSegmentID`, `ErrSpoolClosed`, `ErrNilEnvelope`.
  - `[spool.go:SpoolConfig]`, `[spool.go:SpoolStats]`, `[spool.go:SpoolItem]`, `[spool.go:EnvelopeSpool]`.
  - `[spool.go:OpenEnvelopeSpool]`, `[spool.go:EnvelopeSpool.Enqueue]`, `[spool.go:EnvelopeSpool.PeekBatch]`, `[spool.go:EnvelopeSpool.AckBatch]`, `[spool.go:EnvelopeSpool.Stats]`, `[spool.go:EnvelopeSpool.Dir]`, `[spool.go:EnvelopeSpool.Close]`.

## Invariants

- `[sink.go:NewSink]`: rejects any `QueueBackend` other than `""`, `"kafka"`, `"none"`, or `"lite"`; Kafka client enables `kgo.AllowAutoTopicCreation()` and defaults broker to `127.0.0.1:9092`.
- `[sink.go:KafkaSink.TopicForEnvelope]`: routes metrics to configured `topic` (default `zenvora.metrics.v1`), logs to `zenvora.logs.v1`, events and heartbeats to `zenvora.events.v1`; rejects nil envelopes or unsupported payload types.
- `[sink.go:KafkaSink]`: keys envelope records by `tenant_id:host_id`, span records by `tenant_id:trace_id`, and flow batches by `tenant_id`; uses synchronous `ProduceSync`.
- `[sink.go:LiteSink.Publish]`: rejects nil envelopes, closed sinks (`ErrSpoolClosed`), and unsupported payload types; if spool already has depth `> 0`, appends directly to the spool to preserve FIFO ordering during active outages; otherwise writes to ClickHouse and falls back to spool on write error.
- `[sink.go:LiteSink.Flush]`: acknowledges spool segments (`AckBatch`) strictly after `writer.WriteEnvelopes` succeeds; serialized by `flushMu`.
- `[sink.go:LiteSink.Close]`: stops background replay loop, attempts a bounded `500ms` final flush if depth `> 0`, closes the spool, removes ephemeral temp spool dir only if `ownsSpoolDir == true`, and closes `closer`.
- `[spool.go:EnvelopeSpool.Enqueue]`: clamps `maxItemBytes <= maxBytes`; rejects items exceeding `maxItemBytes` (`ErrSpoolItemTooLarge`); evicts oldest `.rec` segments FIFO when adding a record would exceed `MaxBytes`.
- `[spool.go:EnvelopeSpool.PeekBatch]`: discards missing or unmarshal-corrupt segments so head-of-line corruption cannot stall replay permanently.
- `[spool.go:EnvelopeSpool.AckBatch]`: validates every segment ID via `isValidSpoolSegmentID` (no path traversal, must match `<seq>.rec`) before deleting files.

## Side Effects

- `[sink.go:KafkaSink]`: opens network connections to Kafka brokers and produces protobuf/JSON records; `Close()` flushes with a `5s` timeout.
- `[sink.go:NewSink]` (`lite`/`none` without pre-built `BatchWriter`): opens a ClickHouse connection via `writer.OpenClickHouse`.
- `[sink.go:LiteSink]`: spawns a background `replayLoop` goroutine on outage/recovery, writes to ClickHouse via `BatchWriter`/`TracesWriter`, reads `ZENVORA_LITE_SPOOL_DIR`, and creates/removes temporary `zenvora-lite-spool-*` directories if no persistent `SpoolDir` is configured.
- `[spool.go:OpenEnvelopeSpool]`, `[spool.go:EnvelopeSpool.Enqueue]`, `[spool.go:EnvelopeSpool.AckBatch]`: create spool dir (`0o750`), delete stale `.tmp-*` files on open, write `.rec` segments atomically (temp file `0o600`, `fsync`, `close`, `rename`), and unlink evicted/acknowledged/corrupt files.

## Verification

- Windows (PowerShell): `cd gateway; go test ./...`
- Linux / CI: `cd gateway && go test ./...`

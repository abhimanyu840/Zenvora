# Storage Writer Service

## Overview

Kafka consumer daemon (`storage/cmd/writer/main.go`, `metrics.go`) that polls protobuf telemetry envelopes and JSON flow/trace records via `franz-go` (`kgo`), writes batches to ClickHouse via `storage/writer`, optionally cold-archives network flows to SeaweedFS S3, commits Kafka offsets only after durable ClickHouse writes, and serves Prometheus/health HTTP endpoints.

## Interface

Binary entry point: `storage/cmd/writer/main.go` (`package main`).

- **Environment variables:**
  - `QUEUE_BACKEND` (default `kafka`) — when `lite` or `none`, exits cleanly immediately (`main.go:27-31`).
  - `ZENVORA_KAFKA_BROKERS` (default `127.0.0.1:9092`, comma-separated).
  - `ZENVORA_KAFKA_TOPICS` (falls back to `ZENVORA_KAFKA_TOPIC`, then `zenvora.metrics.v1,zenvora.logs.v1,zenvora.events.v1,zenvora.traces.v1`; appends `zenvora.flows.v1` when `ZENVORA_FLOWS_ENABLED=true`, `main.go:37-43`).
  - `ZENVORA_KAFKA_GROUP` (default `zenvora-writer-v1`).
  - `ZENVORA_CH_DSN` (default `clickhouse://default:dev_ch_pw@127.0.0.1:9000/zenvora`).
  - `ZENVORA_SEAWEEDFS_ENDPOINT` (optional; enables `writer.FlowsColdArchiver` with `HTTPObjectUploader`, `main.go:63-66`).
  - `ZENVORA_FLOWS_COLD_BUCKET` (default `zenvora-flows-cold`).
  - `ZENVORA_WRITER_HEALTH_LISTEN` (default `:8083`; set `off` to disable HTTP server, `main.go:83-85`).
- **Topic routing (`main.go:141-166`):**
  - `zenvora.flows.v1` → JSON `writer.FlowRecord` → `FlowsWriter.WriteFlows`
  - `zenvora.traces.v1` → JSON `writer.SpanRecord` → `TracesWriter.WriteSpans`
  - All other topics → protobuf `ingestv1.Envelope` → `BatchWriter.WriteEnvelopes`
- **HTTP endpoints (`metrics.go:93-134`, `buildWriterHealthMux`):**
  - `GET /healthz` → `200 {"status":"ok"}`
  - `GET /readyz` → pings ClickHouse (`2s` timeout); `200 {"status":"ready","queue_backend":...}` or `503 {"status":"not_ready","queue_backend":...}`
  - `GET /metrics` → Prometheus text 0.0.4 exposing 5 label-free atomic metrics: `zenvora_pipeline_writer_up`, `zenvora_pipeline_writer_batch_rows_total`, `zenvora_pipeline_writer_insert_errors_total`, `zenvora_pipeline_writer_kafka_fetch_errors_total`, `zenvora_pipeline_writer_last_batch_timestamp_seconds`.

## Invariants

- Auto-commit is disabled (`kgo.DisableAutoCommit()`, `main.go:73`); Kafka offsets are committed only after all ClickHouse writes for the batch succeed (`main.go:224`).
- Poll batch size is capped at `maxBatchRecords = 50` with `pollWindow = 1s` (`main.go:22-23`).
- ClickHouse write retries up to 5 attempts with exponential backoff (`250ms` initial, capped at `2s`, `main.go:181-210`). If all attempts fail, the process exits without committing offsets (`main.go:211-217`).
- On shutdown signal (`os.Interrupt`, `syscall.SIGTERM`), in-flight batches get a bounded `10s` drain context (`main.go:175-177`) and the HTTP health server gets a `5s` graceful shutdown (`main.go:109-111`).
- Malformed JSON or protobuf records are logged and skipped rather than halting the consumer (`main.go:144-164`).
- Cold-archive failures (`flowArchiver.ArchiveFlows`, `main.go:220-222`) are logged as non-fatal and do not block Kafka offset commits.
- Prometheus metrics emit zero labels (forbidden labels documented at `metrics.go:13-14`: `host_id`, `entity_id`, `external_id`, `target_ip`, `endpoint_url`, `request_id`, `series_id`, `error_message`, `secret_ref`).
- HTTP server sets `ReadHeaderTimeout: 10 * time.Second` (`main.go:100`) and rejects non-`GET` methods on health/ready/metrics with `405`.

## Side Effects

- Consumes messages and commits consumer-group offsets on Kafka.
- Inserts telemetry, flow, and trace span batches into ClickHouse.
- Optionally uploads zstd-compressed JSONL flow archives to SeaweedFS S3 via HTTP PUT.
- Listens on `ZENVORA_WRITER_HEALTH_LISTEN` (default `:8083`).
- Exits fatally via `log.Fatalf` if initial ClickHouse connect or Kafka client creation fails (`main.go:55,76`).

## Verification

```powershell
cd storage; go test -short ./...
```

(Unit tests for health/metrics live in `storage/cmd/writer/metrics_test.go`. Command not executed by this documentation worker.)

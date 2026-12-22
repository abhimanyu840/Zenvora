# zenvora.ingest.v1 (Protobuf Schemas)

## Overview

Source `proto3` wire contracts for package `zenvora.ingest.v1` defining the canonical telemetry ingestion envelope, batch payloads (metrics, logs, events, heartbeats, flows), and gRPC ingestion/configuration services. Five schema files reside here: `ingest.proto` (63 lines), `metrics.proto` (25 lines), `logs.proto` (27 lines), `events.proto` (26 lines), and `flows.proto` (33 lines).

None of the `.proto` files declare an explicit `option go_package`; Go import paths are injected via Buf managed mode in `proto/buf.gen.yaml:2-6` (`go_package_prefix: github.com/abhimanyu840/Zenvora/proto/gen/go`).

## Interface

### Services (`ingest.proto`)

| Service | RPC | Request | Response | Streaming | Source |
|---|---|---|---|---|---|
| `IngestService` | `IngestBatch` | `IngestBatchRequest` | `IngestBatchResponse` | Unary | `proto/zenvora/ingest/v1/ingest.proto:43-44` |
| `IngestService` | `IngestStream` | `stream IngestBatchRequest` | `IngestBatchResponse` | Client-streaming | `proto/zenvora/ingest/v1/ingest.proto:43,45` |
| `ConfigService` | `PullConfig` | `PullConfigRequest` | `PullConfigResponse` | Unary | `proto/zenvora/ingest/v1/ingest.proto:61-63` |

### Messages

#### `ingest.proto` (`proto/zenvora/ingest/v1/ingest.proto`)
- `Envelope` (`lines 10-30`): `tenant_id` (1), `host_id` (2), `schema_version` (3), `sent_at` (`google.protobuf.Timestamp`, 4), `source_id` (5), `source_instance_id` (6), `collection_method` (7), `observed_at` (`google.protobuf.Timestamp`, 8), `collected_at` (`google.protobuf.Timestamp`, 9), `oneof payload` (`metrics = 10` `MetricBatch`, `logs = 11` `LogBatch`, `events = 12` `EventBatch`, `heartbeat = 13` `Heartbeat`), `idempotency_key` (16), `mapping_profile_version` (17).
- `IngestBatchRequest` (`lines 32-35`): `envelope` (1, `Envelope`), `batch_id` (2, `string`).
- `IngestBatchResponse` (`lines 37-41`): `batch_id` (1, `string`), `accepted_count` (2, `uint64`), `rejected_count` (3, `uint64`).
- `PullConfigRequest` (`lines 48-53`): `tenant_id` (1), `host_id` (2), `schema_version` (3, `uint32`), `current_etag` (4).
- `PullConfigResponse` (`lines 55-59`): `unchanged` (1, `bool`), `etag` (2, `string`), `config_json` (3, `bytes`).

#### `metrics.proto` (`proto/zenvora/ingest/v1/metrics.proto`)
- `MetricSample` (`lines 13-21`): `metric_name` (1), `unit` (2), `kind` (3, `MetricKind`), `labels` (4, `map<string, string>`), `timestamp` (5, `google.protobuf.Timestamp`), `value` (6, `double`), `counter_value` (7, `uint64`).
- `MetricBatch` (`lines 23-25`): `samples` (1, `repeated MetricSample`).

#### `logs.proto` (`proto/zenvora/ingest/v1/logs.proto`)
- `LogRecord` (`lines 17-23`): `timestamp` (1, `google.protobuf.Timestamp`), `severity` (2, `LogSeverity`), `source` (3), `body` (4), `attributes` (5, `map<string, string>`).
- `LogBatch` (`lines 25-27`): `records` (1, `repeated LogRecord`).

#### `events.proto` (`proto/zenvora/ingest/v1/events.proto`)
- `EventRecord` (`lines 7-15`): `event_id` (1), `timestamp` (2, `google.protobuf.Timestamp`), `source` (3), `event_type` (4), `severity` (5, `string`), `summary` (6), `attributes` (7, `map<string, string>`).
- `EventBatch` (`lines 17-19`): `events` (1, `repeated EventRecord`).
- `Heartbeat` (`lines 21-26`): `agent_version` (1), `uptime_seconds` (2, `uint64`), `sqlite_buffer_bytes` (3, `uint64`), `host_labels` (4, `map<string, string>`).

#### `flows.proto` (`proto/zenvora/ingest/v1/flows.proto`)
- `FlowRecord` (`lines 6-25`): `tenant_id` (1), `site_id` (2), `exporter_ip` (3), `src_ip` (4), `dst_ip` (5), `src_port` (6, `uint32`), `dst_port` (7, `uint32`), `protocol` (8, `uint32`), `tos` (9, `uint32`), `input_if` (10, `uint32`), `output_if` (11, `uint32`), `src_as` (12, `uint32`), `dst_as` (13, `uint32`), `bytes` (14, `uint64`), `packets` (15, `uint64`), `flows_count` (16, `uint64`), `window_start_unix_ms` (17, `int64`), `window_end_unix_ms` (18, `int64`).
- `FlowBatch` (`lines 28-33`): `tenant_id` (1), `site_id` (2), `exporter_ip` (3), `records` (4, `repeated FlowRecord`).

### Enums

- `MetricKind` (`proto/zenvora/ingest/v1/metrics.proto:7-11`): `METRIC_KIND_UNSPECIFIED = 0`, `METRIC_KIND_GAUGE = 1`, `METRIC_KIND_COUNTER = 2`.
- `LogSeverity` (`proto/zenvora/ingest/v1/logs.proto:7-15`): `LOG_SEVERITY_UNSPECIFIED = 0`, `LOG_SEVERITY_TRACE = 1`, `LOG_SEVERITY_DEBUG = 2`, `LOG_SEVERITY_INFO = 3`, `LOG_SEVERITY_WARN = 4`, `LOG_SEVERITY_ERROR = 5`, `LOG_SEVERITY_FATAL = 6`.

## Invariants

- **Tenant scoping:** `Envelope` (`ingest.proto:11`), `PullConfigRequest` (`ingest.proto:49`), `FlowRecord` (`flows.proto:7`), and `FlowBatch` (`flows.proto:29`) carry `tenant_id` as field tag `1`.
- **Reserved payload tags:** `Envelope.payload` leaves field tags `14` and `15` unassigned and reserved for future additive `FlowBatch` / `EntityBatch` arms per `proto/zenvora/ingest/v1/ingest.proto:21`. Currently `flows.proto` is not imported by `ingest.proto` (`ingest.proto:5-8`), so `FlowBatch` is a standalone message and not yet an `Envelope.payload` arm.
- **Additive field numbering:** Fields `5..9` and `16..17` on `Envelope` are additive canonical envelope fields (`ingest.proto:15-20,28-29`); existing field numbers must not be reused or renumbered.
- **File-level breaking-change gate:** `proto/buf.yaml:11-13` enforces `breaking.use: [FILE]`.
- **Lint profile:** `proto/buf.yaml:4-10` enforces `STANDARD` lint rules except `RPC_REQUEST_RESPONSE_UNIQUE`, `RPC_REQUEST_STANDARD_NAME`, and `RPC_RESPONSE_STANDARD_NAME` (allowing `IngestStream` to reuse `IngestBatchRequest`/`IngestBatchResponse`).
- **Syntax & imports:** All 5 files use `syntax = "proto3"` and package `zenvora.ingest.v1`; `events.proto`, `ingest.proto`, `logs.proto`, and `metrics.proto` depend only on `google/protobuf/timestamp.proto` (plus sibling imports in `ingest.proto:6-8`), while `flows.proto` has no imports.
- **Severity representation split:** `LogRecord.severity` uses the typed `LogSeverity` enum (`logs.proto:19`), whereas `EventRecord.severity` is an untyped `string` (`events.proto:12`).

## Side Effects

None. This directory contains pure declarative `.proto` schema definitions with no runtime code, I/O, or state mutations. Running `buf generate` from `proto/` writes generated Go stubs into `proto/gen/go/zenvora/ingest/v1/` (per `proto/buf.gen.yaml:7-13`).

## Verification

Commands verified in `.github/workflows/ci.yml:27-41`:

```powershell
cd proto; buf lint
cd proto; buf breaking --against '../.git#branch=main,subdir=proto'
cd proto; buf generate
git diff --exit-code proto/gen/go/
```

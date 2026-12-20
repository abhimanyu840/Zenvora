# Canonical Ingestion Envelope & Delivery Semantics (`48-10`)

- **ADR:** [ADR-008](../../adr/ADR-008-ingestion-envelope-and-delivery-semantics.md)
- **Schema:** [ingestion-envelope.v1.schema.json](../../../contracts/v1/ingestion-envelope.v1.schema.json)
- **Live Proto Baseline:** `proto/zenvora/ingest/v1/ingest.proto:10-54`
- **Live Sink Baseline:** `gateway/internal/sink/sink.go:16-167`

## 1. Envelope Structure & Identity Binding

Every ingested batch — whether from a Rust host agent (`:9443` mTLS), Site Collector, agentless poller, third-party integration connector, or external HTTP/OTLP push (`:4318`) — conforms to `ingestion-envelope.v1.schema.json`.

| Field | Required | Owner / Trust Boundary | Purpose |
|---|---|---|---|
| `schema_version` | Yes | Producer (`"1.0.0"`) | Contract version matching proto `uint32 schema_version` |
| `tenant_id` | Yes | **Gateway Auth Context** | Derived from mTLS SPIFFE SAN, OIDC/JWT, or API token; payload mismatch rejected with `TENANT_MISMATCH` |
| `host_id` | No | Producer | Legacy compatibility with `proto/zenvora/ingest/v1/ingest.proto:12` |
| `source_id` | Yes | Producer | Logical emitter ID (host, collector node, connector slug) |
| `source_instance_id` | Yes | Registry / Auth Context | Immutable `SourceInstance` UUID (`ADR-009`) |
| `source_type` | No | Producer / Registry | Connector family (e.g., `agent`, `snmp_collector`, `servicenow`) |
| `site_id` | No | Collector / Registry | Site/PoP scope for branch traffic |
| `collection_method` | Yes | Gateway / Producer | One of `agent`, `agentless`, `site_collector`, `integration`, `external_push` |
| `idempotency_key` | Yes | Producer | Deterministic dedup key scoped to `(tenant_id, source_instance_id)` |
| `batch_id` | No | Producer | Maps to `IngestBatchRequest.batch_id` |
| `sequence_number` | No | Producer | Monotonic per-stream gap detection counter |
| `sent_at` | Yes | Producer | RFC 3339 UTC send time |
| `ingested_at` | No | **Gateway** | Server-stamped acceptance time (never trusted from caller) |
| `retry_attempt` | No | Transport / Replay | Incremented on `sitebuf`, Kafka, or DLQ replay |
| `payload_type` | Yes | Producer | `metrics`, `logs`, `events`, `heartbeat`, `flows`, `entities` |
| `payload` | Yes | Producer | Typed batch object (`samples[]`, `records[]`, `events[]`, `flows[]`, etc.) |
| `dlq_metadata` | No | Gateway / Writer | Populated exclusively on dead-letter/poison-message routing |

## 2. Authenticated `tenant_id` Binding Rule

1. The gateway extracts `auth_tenant_id` from the verified credential:
   - **mTLS (`:9443`):** SPIFFE SAN URI (`spiffe://zenvora/tenant/<uuid>/agent/<id>`).
   - **HTTP/gRPC Push (`:4318`, `:4317`):** Verified OIDC/JWT `tenant_id` claim or tenant-scoped API key lookup.
2. If the incoming envelope/payload contains a non-empty `tenant_id`:
   - If `payload.tenant_id != auth_tenant_id`: **REJECT** with `TENANT_MISMATCH` (HTTP `403` / gRPC `PERMISSION_DENIED`) and emit an audit/DLQ security counter.
3. If the incoming payload omits `tenant_id`: gateway binds `envelope.tenant_id = auth_tenant_id`.

## 3. At-Least-Once Delivery & `standard` vs `lite` Parity (`D-05`)

| Concern | `standard` Mode (Kafka KRaft) | `lite` Mode (Direct Writer, no Kafka) |
|---|---|---|
| **Sink implementation** | `KafkaSink` (`sink.go:83-141`) | `LiteSink` (`sink.go:144-167`) |
| **Queue backend config** | `QUEUE_BACKEND=kafka` | `QUEUE_BACKEND=none` (Phase 49 adds `"lite"` alias per `ADR-013:34`) |
| **Topics / targets** | `zenvora.metrics.v1`, `zenvora.logs.v1`, `zenvora.events.v1`, + Phase 51 `zenvora.flows.v1`, `zenvora.entities.v1` | `storage/writer.BatchWriter` direct ClickHouse + Postgres writes |
| **Partition / ordering key** | `tenant_id + ":" + source_id` (legacy: `tenant_id + ":" + host_id` at `sink.go:123`) | Same logical tenant/source batching order |
| **Body & label limits** | `<= 16 MiB` gateway (`<= 1 MiB` `local-json`), `<= 16` labels, `<= 128` bytes/value | Identical |
| **Idempotency** | Deterministic `series_id` UUIDv5, `ReplacingMergeTree`, `event_id`/`idempotency_key` dedup | Identical |
| **Edge buffering** | `sitebuf` `64 MiB` disk FIFO (`collectors/internal/sitebuf/buffer.go`) | Identical |
| **DLQ destination** | `zenvora.dlq.v1` Kafka topic (bounded retention) | Bounded local DLQ spool/table (same `dlq_metadata` schema) |

## 4. Retry, Backoff & DLQ Poison-Message Policy

- **Transient errors** (HTTP `429`/`503`, ClickHouse restart, network timeout): retry with bounded exponential backoff + jitter (e.g., `1s → 2s → 4s → 8s → 30s`, bounded max attempts).
- **Non-retryable errors** (routed directly to DLQ without retry loops):
  - `SCHEMA_VALIDATION_FAILED`
  - `TENANT_MISMATCH`
  - `PAYLOAD_TOO_LARGE`
  - `LABEL_BUDGET_EXCEEDED`
  - `UNSUPPORTED_SCHEMA_VERSION`
  - `DESERIALIZATION_ERROR`
- **Exhausted retries / poison messages:** routed to DLQ with `STORAGE_WRITE_EXHAUSTED` or `POISON_MESSAGE`, preserving `attempt_count`, `failed_stage`, `failed_at`, `original_topic_or_sink`, and bounded `error_message` (`<= 1024` chars, scrubbed of any credentials/tokens).
- **Replay:** Operators may replay DLQ records after fixing a profile pack or schema bug; because `idempotency_key` is preserved, replay is safe under at-least-once semantics.

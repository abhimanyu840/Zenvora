# ADR-008: Canonical Ingestion Envelope & Delivery Semantics (`48-10`)

- **Status:** Accepted (Phase 48 architecture contract; runtime enforcement queued in Phase 49)
- **Date:** 2026-12-16
- **Requirements:** `48-10`, `D-05`
- **Baseline:** `ad2a0f7`
- **Contracts:** [ingestion-envelope.v1.schema.json](../../contracts/v1/ingestion-envelope.v1.schema.json)
- **Design Doc:** [ingestion-envelope.md](../architecture/phase-48/ingestion-envelope.md)
- **Related:** [ADR-005](ADR-005-target-local-first-tco-architecture.md), [ADR-009](ADR-009-provenance-and-attribute-authority.md), [ADR-013](ADR-013-local-first-storage-tiering-and-lite-parity.md)

## Context

The live ingestion envelope in `proto/zenvora/ingest/v1/ingest.proto:10-21` carries `tenant_id`, `host_id`, `schema_version`, `sent_at`, and a `oneof payload` (`metrics`, `logs`, `events`, `heartbeat`). Meanwhile, `gateway/internal/sink/sink.go:22-167` routes serialized `Envelope` bytes to either:
- **`KafkaSink` (`standard` mode):** `TopicMetrics = "zenvora.metrics.v1"`, `TopicLogs = "zenvora.logs.v1"`, `TopicEvents = "zenvora.events.v1"` (`sink.go:16-20`), keyed by `env.GetTenantId() + ":" + env.GetHostId()` (`sink.go:123`).
- **`LiteSink` (`lite` mode):** direct write to `storage/writer.BatchWriter` (`sink.go:144-160`).

Three gaps must be closed before expanding to Site Collectors, flows, and third-party webhooks:
1. **No `source_instance_id`, `collection_method`, or `idempotency_key`:** Retries across `sitebuf`, Kafka consumer rebalances, or webhook replays cannot be deterministically deduplicated or attributed to an immutable `SourceInstance` (`ADR-009`).
2. **Unbound `tenant_id` risk:** The envelope must explicitly lock the invariant that `tenant_id` comes from verified transport/auth context, never solely from request payloads (`ADR-005:30-32`).
3. **No canonical DLQ / poison-message contract:** Neither `KafkaSink` nor `LiteSink` defines structured failure codes or bounded dead-letter routing. Also note the verified Phase 49 config mismatch documented in `ADR-013:17`: Helm `values-lite.yaml` emits `QUEUE_BACKEND=lite`, whereas `gateway/internal/sink/sink.go:66-78` currently accepts only `"kafka"` or `"none"`.

## Decision

1. **Standardize `ingestion-envelope.v1.schema.json` across all ingestion paths:**
   - Mandatory envelope fields: `schema_version` (`"1.0.0"`), `tenant_id` (UUID), `source_id`, `source_instance_id` (UUID), `collection_method` (`agent | agentless | site_collector | integration | external_push`), `idempotency_key`, `sent_at`, `payload_type` (`metrics | logs | events | heartbeat | flows | entities`), and `payload`.
   - `host_id` remains optional for 100% backwards compatibility with existing `proto/zenvora/ingest/v1/ingest.proto:12` producers.
2. **Enforce authenticated `tenant_id` binding at the gateway boundary:**
   - `tenant_id` **MUST** be derived from verified mTLS SPIFFE SAN (`:9443`), OIDC/JWT claim, or tenant-scoped API token.
   - If a payload includes a `tenant_id` that differs from the authenticated principal's `tenant_id`, the gateway **MUST** reject the request with `TENANT_MISMATCH` (HTTP `403` / gRPC `PERMISSION_DENIED`) and never silently accept or rewrite cross-tenant data.
   - `ingested_at` is stamped exclusively by the gateway upon acceptance.
3. **Guarantee at-least-once delivery with idempotency & bounded retry:**
   - Producers generate deterministic `idempotency_key` values scoped to `(tenant_id, source_instance_id)`.
   - `standard` (Kafka KRaft) and `lite` (`LiteSink` → `storage/writer.BatchWriter`) enforce **identical** validation, body caps (`<= 16 MiB` gateway, `<= 1 MiB` `local-json`), label budgets (`<= 16` labels, `<= 128` bytes/value), and idempotency semantics (`D-05`).
   - Transient downstream errors retry with bounded exponential backoff + jitter; edge Site Collectors buffer in the bounded `64 MiB` `sitebuf` FIFO spool (`collectors/internal/sitebuf/buffer.go`).
4. **Standardize dead-letter queue (DLQ) & poison-message contract:**
   - Non-retryable validation errors (`SCHEMA_VALIDATION_FAILED`, `TENANT_MISMATCH`, `PAYLOAD_TOO_LARGE`, `LABEL_BUDGET_EXCEEDED`, `UNSUPPORTED_SCHEMA_VERSION`, `DESERIALIZATION_ERROR`) or retry-exhausted records (`STORAGE_WRITE_EXHAUSTED`, `POISON_MESSAGE`) carry structured `dlq_metadata` (`error_code`, `error_message`, `failed_stage`, `failed_at`, `original_topic_or_sink`, `attempt_count`).
   - `standard` routes DLQ envelopes to `zenvora.dlq.v1` (bounded retention); `lite` writes them to a bounded local DLQ spool/table with identical `dlq_metadata` shape.
5. **Reconcile `QUEUE_BACKEND` naming in Phase 49:**
   - `gateway/internal/sink/sink.go:66` will accept `"lite"` alongside `"none"` so Helm `values-lite.yaml` and the gateway agree cleanly.

## Rejected Alternatives

| Alternative | Why Rejected |
|---|---|
| **Exactly-once end-to-end distributed transactions (2PC)** | Prohibitive latency and operational complexity; breaks `lite` parity and air-gapped edge buffering. At-least-once + deterministic `idempotency_key` is simpler and safer. |
| **Trust `tenant_id` from JSON/Protobuf envelope body** | Critical cross-tenant spoofing vulnerability; violates `AGENTS.md` multi-tenancy hard rule. |
| **Drop malformed or poison messages silently** | Hides schema regressions, misconfigured profile packs, and silent telemetry loss during customer migrations. |
| **Require Kafka dead-letter topics for `lite` mode** | Breaks `D-05` single-node `lite` parity (no Kafka required). |

## Consequences

- **Positive:** Identical security, tenancy, idempotency, and DLQ semantics across agents, Site Collectors, integrations, webhooks, `lite`, and `standard`.
- **Positive:** Safe replay from `sitebuf`, Kafka, or DLQ without creating duplicate entities or skewing idempotent writes.
- **Trade-off:** Consumers and writers must handle duplicate delivery safely (`ReplacingMergeTree`, deterministic `series_id` UUIDv5, `idempotency_key` / `event_id` dedup).
- **Trade-off:** Operators must monitor DLQ depth (`zenvora.dlq.v1` or `lite` spool) and alert on spikes in `SCHEMA_VALIDATION_FAILED` or `LABEL_BUDGET_EXCEEDED`.

# gateway/internal

## Overview

Internal packages implementing authentication, per-tenant resource budgeting, ingestion protocols (native agent gRPC, OTLP, Prometheus remote-write, Universal JSON, NetFlow/IPFIX/sFlow), agent configuration delivery, live SSE fan-out with Valkey relay, and Kafka/ClickHouse-WAL sinks.

## Subdirectories & Boundaries

- [auth](./auth/README.md) — mTLS SPIFFE SAN parsing/authorization (`spiffe://zenvora/tenant/<uuid>/host/<host_id>`) and SHA-256 Bearer token verification with bounded LRU TTL caching.
- [budget](./budget/README.md) — Per-tenant RPS/burst token buckets, in-flight concurrency caps, and CPU/wall-time buckets for CEL transforms backed by a bounded LRU tenant table.
- [config](./config/README.md) — mTLS-authorized `zenvora.ingest.v1.ConfigServiceServer` with SHA-256 ETag conditional config responses.
- [ingest](./ingest/README.md) — Native agent `IngestServiceServer` (unary + client stream), N-2 canonical envelope normalization, `/v1/flows` + `HandleFlowBatch` flow ingestion, and bounded secret-redacting on-disk DLQ/quarantine store.
- [jsoningest](./jsoningest/README.md) — Universal JSON push HTTP handler (`/api/v1/ingest/json`) and RLS-scoped PostgreSQL mapping profile resolver backed by `mapper`.
- [live](./live/README.md) — Tenant-isolated SSE broadcast `Hub` (`GET /v1/live/stream`), `TapSink`, and RESP2 Valkey Pub/Sub relay (`ValkeyPublisher`, `ValkeySubscriber`, `RelayTapSink`).
- [otlp](./otlp/README.md) — OTLP gRPC and HTTP (protobuf/JSON) ingestion server for `/v1/metrics`, `/v1/logs`, and `/v1/traces`.
- [promwrite](./promwrite/README.md) — Prometheus remote-write HTTP handler (`POST /api/v1/write`) with Snappy decompression caps and manual protobuf wire decoding.
- [sink](./sink/README.md) — `Sink` and `TracesSink` abstractions with `KafkaSink` (standard mode) and `LiteSink` + bounded FIFO disk WAL `EnvelopeSpool` (`lite`/`none` mode).

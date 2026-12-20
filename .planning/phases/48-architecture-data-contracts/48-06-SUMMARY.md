---
phase: 48-architecture-data-contracts
plan: "06"
subsystem: architecture-data-contracts
tags: [adr, json-schema, telemetry, flow-record, snmp, syslog, ingestion-envelope, versioning]
requires:
  - "48-02"
  - "48-03"
  - "48-04"
provides:
  - ADR-007 (canonical telemetry & network flow contracts)
  - ADR-008 (canonical ingestion envelope & delivery semantics)
  - ADR-014 (contract versioning & N-2 compatibility policy)
  - contracts/v1/{metric,log,event,flow-record,ingestion-envelope}.v1.schema.json
affects:
  - Phase 49 (Envelope/Proto additive extension, QUEUE_BACKEND=lite reconciliation, DLQ spool)
  - Phase 50 (SNMP GetBulk wrap/delta, Trap OID mapping, Syslog RFC 5424/3164)
  - Phase 51 (FlowRecord collector, edge 1m pre-aggregation, ClickHouse network_flows DDL)
tech-stack:
  added: []
  patterns:
    - JSON Schema Draft 2020-12 strict contracts (additionalProperties: false)
    - Authenticated tenant_id binding + deterministic idempotency_key
    - N-2 additive expand-and-contract versioning
key-files:
  created:
    - docs/adr/ADR-007-telemetry-and-network-flow-contracts.md
    - docs/adr/ADR-008-ingestion-envelope-and-delivery-semantics.md
    - docs/adr/ADR-014-contract-versioning-and-compatibility.md
    - docs/architecture/phase-48/telemetry-contracts.md
    - docs/architecture/phase-48/ingestion-envelope.md
    - docs/architecture/phase-48/versioning-and-compatibility.md
    - contracts/v1/ingestion-envelope.v1.schema.json
    - contracts/v1/metric.v1.schema.json
    - contracts/v1/log.v1.schema.json
    - contracts/v1/event.v1.schema.json
    - contracts/v1/flow-record.v1.schema.json
  modified: []
decisions:
  - "Canonical telemetry contracts live under contracts/v1/ aligned to live proto/zenvora/ingest/v1/ (not hummingbird)"
  - "FlowRecord includes edge 1-minute pre-aggregation window fields (window_start, window_end, aggregation_mode, flow_count) and draft ClickHouse network_flows DDL (Phase 51)"
  - "SNMP GetBulk Counter32/Counter64 wrap correction requires sysUpTime & ifCounterDiscontinuityTime reset checks; negative spikes are forbidden"
  - "OTLP distributed tracing ingestion is explicitly deferred; trace_id/span_id on log.v1 are correlation-only placeholders"
  - "tenant_id MUST be derived from authenticated context (mTLS SPIFFE SAN / OIDC JWT / scoped token) and rejected on payload mismatch (TENANT_MISMATCH)"
  - "At-least-once delivery + idempotency_key + structured dlq_metadata enforce 100% parity between Kafka standard and direct lite modes"
  - "N-2 producer/gateway compatibility and additive expand-and-contract evolution protect deployed schema_version=1 producers"
metrics:
  duration: "~5m"
  completed: 2026-12-16
status: complete
---

# Phase 48 Plan 06: Canonical Telemetry, Network Flow, Ingestion Envelope & N-2 Versioning Summary

**Authored ADR-007, ADR-008, ADR-014, three Phase 48 design docs, and five strict JSON Schema Draft 2020-12 contracts covering canonical metrics (with SNMP GetBulk wrap/delta), logs (with Syslog RFC 5424/3164), events (with SNMP Trap OID mapping), first-class `FlowRecord` (NetFlow v9 / IPFIX / sFlow + edge 1m pre-aggregation), the authenticated ingestion envelope, and N-2 versioning.**

## Accomplishments

### Task 1: Canonical Metric, Log, Event & FlowRecord Contracts (`48-09`)
- Created `docs/adr/ADR-007-telemetry-and-network-flow-contracts.md` and `docs/architecture/phase-48/telemetry-contracts.md`.
- Created `contracts/v1/metric.v1.schema.json` with sub-minute SNMP `GetBulk` `Counter32`/`Counter64` wrap/delta/discontinuity fields and `<= 16` label / `<= 128` byte value caps.
- Created `contracts/v1/log.v1.schema.json` with Syslog RFC 5424/3164 metadata (`udp_514`/`tcp_514`/`tls_6514`) and explicit correlation-only `trace_id`/`span_id` placeholders.
- Created `contracts/v1/event.v1.schema.json` with deterministic `fingerprint`, `edge_1m_dedup` window metadata, and SNMP Trap v1/v2c/v3 OID varbind mappings.
- Created `contracts/v1/flow-record.v1.schema.json` for NetFlow v9, IPFIX, and sFlow v5 including `exporter_entity_id`, `if_index_in/out`, 5-tuple, `bytes`, `packets`, `tcp_flags`, `tos_dscp`, `src_asn/dst_asn`, `vrf_id`, `sample_rate`, `window_start`, `window_end`, and `aggregation_mode`.
- Documented draft ClickHouse `network_flows` / `network_flows_5m` / `network_flows_1h` DDL (Phase 51) and explicit OTLP trace deferral.

### Task 2: Ingestion Envelope, Delivery Semantics & N-2 Versioning Policy (`48-10`, `48-20`)
- Created `docs/adr/ADR-008-ingestion-envelope-and-delivery-semantics.md` and `docs/architecture/phase-48/ingestion-envelope.md`.
- Created `contracts/v1/ingestion-envelope.v1.schema.json` enforcing authenticated `tenant_id`, `source_id`, `source_instance_id`, `collection_method`, `idempotency_key`, conditional payload validation via `$ref`, and structured `dlq_metadata` across `standard` (Kafka) and `lite` (direct writer) modes.
- Created `docs/adr/ADR-014-contract-versioning-and-compatibility.md` and `docs/architecture/phase-48/versioning-and-compatibility.md` defining the N-2 compatibility matrix, additive Protobuf/JSON Schema rules, expand-and-contract SQL DDL evolution, and Phase 49 CI verification plan.

## Deviations from Plan

- **[Baseline naming alignment]** Plan context referenced `proto/hummingbird/ingest/v1/*.proto`; per Wave 1 findings, live paths are `proto/zenvora/ingest/v1/*.proto` and live naming is `zenvora`. All created docs and schemas use the live `zenvora` naming.
- **[No git commit / no runtime edits]** Executed per caller instructions; zero runtime files modified and no `git commit` run.

## Verification

- All 5 new JSON Schemas (`metric.v1`, `log.v1`, `event.v1`, `flow-record.v1`, `ingestion-envelope.v1`) validated with `python` (see run output in handoff message).

## Self-Check: PASSED

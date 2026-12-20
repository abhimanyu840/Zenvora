---
phase: 51-high-frequency-network-telemetry-netflow-ipfix-sflow-collect
plan: 03
subsystem: storage
tags: [clickhouse, seaweedfs, zstd, kafka, flows]
dependency_graph:
  requires: [51-02]
  provides: [flows_raw, flows_1m, flows_5m, flows_writer, flows_cold_archiver]
  affects: [storage/clickhouse, storage/writer, storage/cmd/writer]
tech_stack:
  added: [klauspost/compress/zstd]
  patterns: [SummingMergeTree rollups, bounded-buffer S3 cold archiving]
key_files:
  created:
    - storage/clickhouse/migrations/00003_flows.sql
    - storage/writer/flows_writer.go
    - storage/writer/flows_cold_archiver.go
    - storage/writer/flows_writer_test.go
  modified:
    - storage/cmd/writer/main.go
decisions:
  - "Used standard library net/http PUT in HTTPObjectUploader for SeaweedFS S3/Filer uploads to avoid adding external AWS SDK dependencies."
  - "Enforced tenant_id as the leading key in flows_raw, flows_1m, flows_5m ORDER BY and in SeaweedFS cold-tier S3 prefixes ({tenant_id}/dt=YYYY-MM-DD/part-*.jsonl.zst)."
status: complete
---

# Phase 51 Plan 03: ClickHouse Flow Tables, Writer & SeaweedFS Cold Archiver Summary

Tiered hot/warm ClickHouse flow storage (`00003_flows.sql`), `zenvora.flows.v1` Kafka consumer wiring in `storage/cmd/writer`, and bounded-buffer SeaweedFS `.jsonl.zst` cold-tier archiver.

## Completed Tasks

1. **Task 1: Create ClickHouse migration `00003_flows.sql`**
   - Created `storage/clickhouse/migrations/00003_flows.sql` with `flows_raw` (`MergeTree`, `ORDER BY (tenant_id, site_id, exporter_ip, timestamp, src_ip, dst_ip)`, `PARTITION BY toYYYYMMDD(timestamp)`, `TTL toDateTime(timestamp) + INTERVAL 7 DAY DELETE`, `Delta(8), ZSTD(1)` on `timestamp`, `Gorilla, ZSTD(1)` on `bytes` and `packets`, `ZSTD(1)` on `flows_count`).
   - Added `flows_1m` and `flows_5m` (`SummingMergeTree`, `TTL window_start + INTERVAL 90 DAY DELETE`) with `mv_flows_raw_to_1m` and `mv_flows_raw_to_5m` materialized views.
   - Verified with `Test-Path "storage\clickhouse\migrations\00003_flows.sql"` -> `True`.

2. **Task 2: Implement ClickHouse flows writer and SeaweedFS cold archiver**
   - Created `storage/writer/flows_writer.go` (`FlowRecord`, `FlowBatchInserter`, `ClickHouseFlowInserter`, `FlowsWriter`) to batch-insert flow records into `flows_raw`.
   - Created `storage/writer/flows_cold_archiver.go` (`ObjectUploader`, `HTTPObjectUploader`, `FlowsColdArchiver`) to buffer and zstd-compress JSONL parts to `s3://zenvora-flows-cold/{tenant_id}/dt=YYYY-MM-DD/part-*.jsonl.zst` with bounded buffer size (`DefaultMaxFlowArchiveBufferBytes = 16 MiB`).
   - Updated `storage/cmd/writer/main.go` to subscribe to `zenvora.flows.v1` when `ZENVORA_FLOWS_ENABLED=true` (or configured in `ZENVORA_KAFKA_TOPICS`), write batches to ClickHouse `flows_raw`, and archive to SeaweedFS when `ZENVORA_SEAWEEDFS_ENDPOINT` is set.
   - Added unit tests in `storage/writer/flows_writer_test.go`.
   - Verified with `cd storage; go test ./...` -> all packages passed (`ok github.com/abhimanyu840/Zenvora/storage/writer 0.188s`).

## Deviations from Plan

None - plan executed as written (with added unit tests in `storage/writer/flows_writer_test.go`).

## Self-Check: PASSED

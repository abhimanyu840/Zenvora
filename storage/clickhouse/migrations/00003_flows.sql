-- +goose NO TRANSACTION
-- +goose Up
CREATE TABLE IF NOT EXISTS flows_raw
(
    tenant_id     UUID,
    site_id       LowCardinality(String),
    exporter_ip   IPv6,
    timestamp     DateTime64(3, 'UTC') CODEC(Delta(8), ZSTD(1)),
    src_ip        IPv6,
    dst_ip        IPv6,
    src_port      UInt16,
    dst_port      UInt16,
    protocol      UInt8,
    bytes         UInt64 CODEC(Gorilla, ZSTD(1)),
    packets       UInt64 CODEC(Gorilla, ZSTD(1)),
    flows_count   UInt64 CODEC(ZSTD(1)),
    tcp_flags     UInt16,
    input_snmp    UInt32,
    output_snmp   UInt32,
    src_asn       UInt32,
    dst_asn       UInt32,
    app_protocol  LowCardinality(String),
    flow_source   LowCardinality(String),
    sampling_rate UInt32
)
ENGINE = MergeTree()
PARTITION BY toYYYYMMDD(timestamp)
ORDER BY (tenant_id, site_id, exporter_ip, timestamp, src_ip, dst_ip)
TTL toDateTime(timestamp) + INTERVAL 7 DAY DELETE;

CREATE TABLE IF NOT EXISTS flows_1m
(
    tenant_id    UUID,
    site_id      LowCardinality(String),
    exporter_ip  IPv6,
    window_start DateTime('UTC') CODEC(Delta(4), ZSTD(1)),
    src_ip       IPv6,
    dst_ip       IPv6,
    protocol     UInt8,
    dst_port     UInt16,
    bytes        UInt64 CODEC(Gorilla, ZSTD(1)),
    packets      UInt64 CODEC(Gorilla, ZSTD(1)),
    flows_count  UInt64 CODEC(ZSTD(1))
)
ENGINE = SummingMergeTree()
PARTITION BY toYYYYMM(window_start)
ORDER BY (tenant_id, site_id, exporter_ip, window_start, src_ip, dst_ip, protocol, dst_port)
TTL window_start + INTERVAL 90 DAY DELETE;

CREATE MATERIALIZED VIEW IF NOT EXISTS mv_flows_raw_to_1m
TO flows_1m AS
SELECT
    tenant_id,
    site_id,
    exporter_ip,
    toStartOfInterval(timestamp, INTERVAL 1 MINUTE) AS window_start,
    src_ip,
    dst_ip,
    protocol,
    dst_port,
    sum(bytes) AS bytes,
    sum(packets) AS packets,
    sum(flows_count) AS flows_count
FROM flows_raw
GROUP BY tenant_id, site_id, exporter_ip, window_start, src_ip, dst_ip, protocol, dst_port;

CREATE TABLE IF NOT EXISTS flows_5m
(
    tenant_id    UUID,
    site_id      LowCardinality(String),
    exporter_ip  IPv6,
    window_start DateTime('UTC') CODEC(Delta(4), ZSTD(1)),
    src_ip       IPv6,
    dst_ip       IPv6,
    protocol     UInt8,
    dst_port     UInt16,
    bytes        UInt64 CODEC(Gorilla, ZSTD(1)),
    packets      UInt64 CODEC(Gorilla, ZSTD(1)),
    flows_count  UInt64 CODEC(ZSTD(1))
)
ENGINE = SummingMergeTree()
PARTITION BY toYYYYMM(window_start)
ORDER BY (tenant_id, site_id, exporter_ip, window_start, src_ip, dst_ip, protocol, dst_port)
TTL window_start + INTERVAL 90 DAY DELETE;

CREATE MATERIALIZED VIEW IF NOT EXISTS mv_flows_raw_to_5m
TO flows_5m AS
SELECT
    tenant_id,
    site_id,
    exporter_ip,
    toStartOfInterval(timestamp, INTERVAL 5 MINUTE) AS window_start,
    src_ip,
    dst_ip,
    protocol,
    dst_port,
    sum(bytes) AS bytes,
    sum(packets) AS packets,
    sum(flows_count) AS flows_count
FROM flows_raw
GROUP BY tenant_id, site_id, exporter_ip, window_start, src_ip, dst_ip, protocol, dst_port;

-- +goose Down
DROP VIEW IF EXISTS mv_flows_raw_to_5m;
DROP TABLE IF EXISTS flows_5m;
DROP VIEW IF EXISTS mv_flows_raw_to_1m;
DROP TABLE IF EXISTS flows_1m;
DROP TABLE IF EXISTS flows_raw;

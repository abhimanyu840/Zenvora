-- +goose NO TRANSACTION
-- +goose Up
CREATE TABLE IF NOT EXISTS otel_traces
(
    tenant_id      UUID,
    trace_id       String,
    span_id        String,
    parent_span_id String,
    service_name   LowCardinality(String),
    span_name      String,
    span_kind      LowCardinality(String),
    start_time     DateTime64(9, 'UTC') CODEC(Delta(8), ZSTD(1)),
    end_time       DateTime64(9, 'UTC') CODEC(Delta(8), ZSTD(1)),
    duration_ns    UInt64 CODEC(T64, ZSTD(1)),
    status_code    LowCardinality(String),
    status_message String CODEC(ZSTD(1)),
    resource_attrs Map(String, String) CODEC(ZSTD(1)),
    span_attrs     Map(String, String) CODEC(ZSTD(1)),
    events_json    String CODEC(ZSTD(1)),
    INDEX idx_trace_id trace_id TYPE bloom_filter(0.01) GRANULARITY 1
)
ENGINE = MergeTree()
PARTITION BY toYYYYMMDD(start_time)
ORDER BY (tenant_id, service_name, toStartOfHour(start_time), trace_id, start_time)
TTL toDateTime(start_time) + INTERVAL 7 DAY DELETE;

-- +goose Down
DROP TABLE IF EXISTS otel_traces;

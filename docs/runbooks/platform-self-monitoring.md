# Zenvora Platform Self-Monitoring Runbook (`PLAT-10`)

Operator diagnostics and remediation procedures for Zenvora's 7 self-monitored platform subsystems.
All internal `/metrics` and `/readyz` endpoints enforce bounded-cardinality labels (`pipeline-health-observability.md`) and never emit `host_id`, `entity_id`, `external_id`, `target_ip`, `endpoint_url`, `request_id`, `series_id`, `error_message`, or `secret_ref`.

---

## 1. Ingestion Gateway

### Symptoms / Alert
- `GatewayRateLimitSpike`: `rate(zenvora_pipeline_gateway_rate_limited_total[5m]) > 5`
- `GatewaySinkErrors`: `increase(zenvora_pipeline_gateway_sink_errors_total[5m]) > 0`
- `/readyz` on `:8081` returns HTTP `503 {"status":"not_ready"}`

### Diagnostics
```bash
NAMESPACE=zenvora
curl -fsS http://127.0.0.1:8081/readyz
curl -fsS http://127.0.0.1:8081/metrics | grep '^zenvora_pipeline_gateway_'
kubectl -n "${NAMESPACE}" logs deploy/zenvora-gateway --tail=200
```

### Remediation
1. If `GatewayRateLimitSpike` fires, verify whether a tenant or collector burst is hitting per-tenant budget limits; scale `zenvora-gateway` replicas or tune `ZENVORA_BUDGET_*` env vars if legitimate.
2. If `GatewaySinkErrors` fires, check Kafka KRaft (or ClickHouse in `lite` mode) reachability and inspect gateway logs for sink write timeouts.
3. If `/readyz` returns `503`, verify `ZENVORA_PG_APP_DSN` connectivity to PostgreSQL and downstream sink initialization.

---

## 2. Kafka KRaft

*(Standard profile only; `lite` profile bypasses Kafka via `QUEUE_BACKEND=lite`.)*

### Symptoms / Alert
- `KafkaFetchErrors`: `increase(zenvora_pipeline_writer_kafka_fetch_errors_total[5m]) > 0`
- `KafkaConsumerLagHigh`: `sum(kafka_consumergroup_lag{group="zenvora-writer-v1"}) > 50000`

### Diagnostics
```bash
NAMESPACE=zenvora
curl -fsS http://127.0.0.1:8083/metrics | grep 'zenvora_pipeline_writer_kafka_fetch_errors_total'
kubectl -n "${NAMESPACE}" exec statefulset/zenvora-kafka -- \
  /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 --describe --group zenvora-writer-v1
kubectl -n "${NAMESPACE}" logs statefulset/zenvora-kafka --tail=200
```

### Remediation
1. If `KafkaFetchErrors` fires, verify Kafka broker pod readiness, DNS resolution (`zenvora-kafka:9092`), and KRaft quorum status.
2. If `KafkaConsumerLagHigh` fires, scale `zenvora-storage-writer` replicas up to match topic partition count and inspect ClickHouse insert latency.

---

## 3. Storage Writer

### Symptoms / Alert
- `WriterInsertErrors`: `increase(zenvora_pipeline_writer_insert_errors_total[5m]) > 0`
- `WriterBatchStalled`: `(time() - zenvora_pipeline_writer_last_batch_timestamp_seconds) > 120`
- `/readyz` on `:8083` returns HTTP `503`

### Diagnostics
```bash
NAMESPACE=zenvora
curl -fsS http://127.0.0.1:8083/readyz
curl -fsS http://127.0.0.1:8083/metrics | grep '^zenvora_pipeline_writer_'
kubectl -n "${NAMESPACE}" logs deploy/zenvora-storage-writer --tail=200
```

### Remediation
1. Check ClickHouse connectivity (`ZENVORA_CH_DSN`) and disk space on `statefulset/zenvora-clickhouse`.
2. If `WriterBatchStalled` fires with zero Kafka lag, verify upstream gateway ingest; if Kafka lag is growing, restart or scale `zenvora-storage-writer` after resolving ClickHouse backpressure.

---

## 4. ClickHouse

### Symptoms / Alert
- `ClickHouseTooManyParts`: `max(ClickHouseMetrics_PartsActive) > 250`
- `ClickHouseMergesStalled`: `ClickHouseMetrics_Merge == 0 and max(ClickHouseMetrics_PartsActive) > 100`

### Diagnostics
```bash
NAMESPACE=zenvora
kubectl -n "${NAMESPACE}" exec statefulset/zenvora-clickhouse -- \
  clickhouse-client --query "SELECT table, count() AS parts, sum(rows) AS rows FROM system.parts WHERE active = 1 GROUP BY table ORDER BY parts DESC LIMIT 20"
kubectl -n "${NAMESPACE}" exec statefulset/zenvora-clickhouse -- \
  clickhouse-client --query "SELECT table, elapsed, progress, num_parts FROM system.merges"
```

### Remediation
1. If `ClickHouseTooManyParts` fires, verify `storage-writer` batching (`maxBatchRecords`) is not producing tiny single-row inserts.
2. If `ClickHouseMergesStalled` fires, check ClickHouse CPU/memory/disk IOPS and run `OPTIMIZE TABLE zenvora.metrics_samples` only during a maintenance window if merges remain stuck.

---

## 5. PostgreSQL

### Symptoms / Alert
- `PostgresReadyzDown`: `up{job="zenvora-postgres"} == 0`
- `PostgresConnectionsHigh`: `sum(pg_stat_activity_count) > 180`
- API `/readyz` (`:8080`) or gateway `/readyz` (`:8081`) returns `503`

### Diagnostics
```bash
NAMESPACE=zenvora
curl -fsS http://127.0.0.1:8080/readyz
kubectl -n "${NAMESPACE}" exec statefulset/zenvora-postgres -- \
  psql -U zenvora_app -d zenvora -c "SELECT state, count(*) FROM pg_stat_activity GROUP BY state;"
kubectl -n "${NAMESPACE}" logs statefulset/zenvora-postgres --tail=200
```

### Remediation
1. If `PostgresReadyzDown` fires, check `statefulset/zenvora-postgres` pod status, PVC free space, and `pg_isready`.
2. If `PostgresConnectionsHigh` fires, inspect idle-in-transaction sessions and verify connection pool limits across `api` and `gateway`.

---

## 6. Valkey

### Symptoms / Alert
- `ValkeyReadyzDown`: `up{job="zenvora-valkey"} == 0`
- `ValkeyMemoryHigh`: `(redis_memory_used_bytes / redis_memory_max_bytes) > 0.85`

### Diagnostics
```bash
NAMESPACE=zenvora
curl -fsS http://127.0.0.1:8080/readyz
kubectl -n "${NAMESPACE}" exec statefulset/zenvora-valkey -- valkey-cli ping
kubectl -n "${NAMESPACE}" exec statefulset/zenvora-valkey -- valkey-cli info memory
```

### Remediation
1. If `ValkeyReadyzDown` fires, verify `statefulset/zenvora-valkey` pod health and `ZENVORA_VALKEY_HOST` / `ZENVORA_VALKEY_PORT` configuration.
2. If `ValkeyMemoryHigh` fires, inspect key TTLs and `maxmemory-policy` (`allkeys-lru` recommended for cache keys).

---

## 7. Agentless Collectors

### Symptoms / Alert
- `CollectorSitebufHigh`: `zenvora_pipeline_collector_sitebuf_bytes_used > 50331648` (> 75% of 64 MiB cap)
- `CollectorSitebufDropped`: `increase(zenvora_pipeline_collector_sitebuf_dropped_total[5m]) > 0`
- `CollectorPollFailures`: `zenvora_pipeline_collector_target_consecutive_failures >= 3`

### Diagnostics
```bash
NAMESPACE=zenvora
curl -fsS http://127.0.0.1:8082/readyz
curl -fsS http://127.0.0.1:8082/metrics | grep '^zenvora_pipeline_collector_'
kubectl -n "${NAMESPACE}" logs deploy/zenvora-collectors --tail=200
```

### Remediation
1. If `CollectorSitebufHigh` or `CollectorSitebufDropped` fires, verify mTLS connectivity from `zenvora-collectors` to `zenvora-gateway:9443` and check gateway health.
2. If `CollectorPollFailures` fires, inspect collector logs for target reachability, SSRF policy blocks, or expired `secret_ref` credentials in Vault.

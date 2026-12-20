# Pipeline Self-Observability & Health Contract (`48-19`)

**Date:** 2026-12-16  
**Plan:** `48-04-PLAN.md` (Wave 2, Requirement `48-19`)  
**Related:** [ADR-013](../../adr/ADR-013-local-first-storage-tiering-and-lite-parity.md), [current-architecture.md](./current-architecture.md)  
**Baseline:** `ad2a0f7`

---

## 1. Bounded-Cardinality Label Rules (Hard Cap)

Internal pipeline telemetry follows the same bounded-resource discipline as customer telemetry (`mapper/profile.go:9-15`):

- **Allowed labels:** `tenant_id` (only on tenant-scoped counters; omitted on shared process metrics), `stage`, `site_id`, `source_kind`, `profile`, `signal` (`metrics|logs|events|flows|entities`), `result` (`ok|error|dropped|rate_limited|rejected`), `reason_code` (closed enum).
- **Forbidden labels (never emit):** `host_id`, `entity_id`, `external_id`, `target_ip`, `endpoint_url`, `request_id`, `series_id`, `error_message`, `secret_ref`, or free-form strings.
- **Per-metric budget:** `<= 8` labels per internal metric, `<= 64` bytes per label value, total self-observability series capped to prevent monitoring-the-monitor cardinality explosions.

---

## 2. Ten-Stage Pipeline Health Contract

Every stage exposes health signals via Prometheus/OTLP metrics (`zenvora_pipeline_*`) and structured JSON diagnostics for the Admin UI (`ui/packages/mfe-admin/`).

| # | Pipeline Stage | Code Anchor (Verified) | Core Metrics (Bounded Labels) | Health State / Diagnostic Fields | Key Alert Thresholds (Defaults) |
|---|---|---|---|---|---|
| 1 | **Host Agent** | `agent/crates/` (`5` crates) | `agent_buffer_bytes`, `agent_buffer_dropped_total`, `agent_send_duration_seconds`, `agent_rss_bytes`, `agent_last_ack_age_seconds` | `connected`, `buffering`, `degraded`, `offline`; buffer % used, agent version, Ed25519 verify failures | RSS `> 10 MiB` (`AGENTS.md`); buffer `> 80%`; `last_ack_age > 3m` |
| 2 | **Agentless Target** | `collectors/internal/{snmp,ssh,winrm,restapi}/` | `target_poll_duration_seconds`, `target_poll_total{result,reason_code}`, `target_consecutive_failures`, `target_last_success_age_seconds` | `pending`, `healthy`, `degraded`, `credential_error`, `unreachable`, `disabled` (`00019_storage_module_s0.sql:81-90`) | `consecutive_auth_failures >= 3` (`credential_error` lockout); `last_success_age > 3 × interval` |
| 3 | **Site Collector** | `collectors/internal/sitebuf/buffer.go:15-23`, `shard/ring.go:7-18` | `sitebuf_bytes_used`, `sitebuf_items_queued`, `sitebuf_dropped_total`, `collector_shard_targets`, `collector_uptime_seconds` | `healthy`, `buffering`, `backpressured`, `degraded`; disk FIFO % of `64 MiB` cap, shard epoch | `sitebuf_bytes_used > 75%`; `sitebuf_dropped_total > 0`; collector heartbeat missed `> 90s` |
| 4 | **External Connector** | `connectors/{servicenow,dynatrace,manageengine}/` | `connector_fetch_total{source_kind,result}`, `connector_fetch_duration_seconds`, `connector_records_emitted_total`, `connector_rate_limit_hits_total` | `healthy`, `rate_limited`, `auth_failed`, `stale`, `disabled`; API quota remaining, circuit state | `rate_limit_hits > 10/5m`; `auth_failed`; circuit open `> 5m` |
| 5 | **Sync Job** | `collectors/internal/restapi/sync.go` & connector schedulers | `sync_job_runs_total{signal,result}`, `sync_job_duration_seconds`, `sync_job_lag_seconds`, `sync_job_records_delta` | `running`, `succeeded`, `partial`, `failed`; checkpoint cursor age, `last_success_at`, partial error count | `sync_job_lag_seconds > 2 × schedule`; `> 2` consecutive failed runs |
| 6 | **Ingestion Gateway** | `gateway/cmd/gateway/listeners.go:19-47`, `gateway/internal/budget/limiter.go:14-31` | `gateway_ingest_requests_total{profile,signal,result}`, `gateway_rate_limited_total`, `gateway_inflight_requests`, `gateway_payload_bytes`, `gateway_auth_reject_total` | `ready`, `degraded`, `overloaded`; per-profile readiness (`all`/`agent`/`ingest`/`live`), active TLS cert expiry | HTTP `429` rate `> 5%`; TLS cert expiry `< 14d`; `5xx > 1%` |
| 7 | **Queue / `lite` Writer** | `gateway/internal/sink/sink.go:22-167` | **Standard:** `kafka_produce_total{topic,result}`, `kafka_consumer_lag{topic}`, `kafka_produce_latency_seconds`. **Lite:** `lite_write_total{signal,result}`, `lite_write_latency_seconds`, `lite_write_retries_total` | `healthy`, `lagging`, `backpressured`, `unreachable`; active `queue_backend` (`kafka` or `lite`/`none`) | Kafka lag `> 60s` drain time; `lite_write_latency p99 > 2s`; write errors `> 0` for `2m` |
| 8 | **Declarative Mapper** | `mapper/{profile,engine}.go` (`mapper/profile.go:9-15`) | `mapper_records_in_total`, `mapper_records_out_total`, `mapper_records_dropped_total{reason_code}`, `mapper_cel_cost_exceeded_total`, `mapper_labels_truncated_total` | `healthy`, `truncating`, `cel_error`; closed `reason_code`: `cel_cost_limit`, `label_cap`, `value_truncated`, `schema_invalid`, `item_cap` | `cel_cost_exceeded_total > 0`; `dropped_total / in_total > 1%` |
| 9 | **Persistence Writer** | `storage/writer/writer.go:1-60` (ClickHouse + Postgres writer) | `writer_batch_rows`, `writer_batch_duration_seconds`, `writer_insert_errors_total{store,reason_code}`, `writer_seen_series_entries` (`max 100_000` at `:17`), `cold_archive_bytes_total` | `healthy`, `retrying`, `degraded`; last commit timestamp, ClickHouse/Postgres pool saturation | `insert_errors_total > 0` for `2m`; `seen_series_entries > 90%`; batch p99 `> 5s` |
| 10 | **Query API** | `api/app/routers/` (`19` routers) | `api_requests_total{route_group,status_class}`, `api_request_duration_seconds{route_group}`, `api_cache_hit_ratio{store}`, `api_cold_jobs_queued`, `api_external_call_violations_total` | `healthy`, `degraded`, `slow`; Valkey hit rate, ClickHouse/Postgres query timeouts | p99 `> 2s` (hot read); `5xx > 1%`; **`api_external_call_violations_total > 0`** (hard invariant violation) |

---

## 3. End-to-End Diagnostic Trace & Secret Hygiene

1. **Correlation without PII/secrets:** Logs and structured diagnostics carry `tenant_id`, `stage`, `site_id`, `source_instance_id`, `correlation_id`, and `reason_code`. Error strings pass through secret redaction (`redactSecretErr`, `collectors/internal/restapi/auth.go`, `ADR-002:35`) before logging or returning to API callers.
2. **Closed `reason_code` vocabulary:** All drop/reject counters use a stable enum (`auth_invalid`, `tls_failed`, `ssrf_blocked`, `rate_limited`, `payload_too_large`, `schema_invalid`, `cel_cost_limit`, `label_cap`, `value_truncated`, `item_cap`, `buffer_full`, `store_timeout`, `store_error`, `duplicate_idempotency_key`).
3. **Standard vs. `lite` health endpoint parity:** Both profiles expose `/healthz` (liveness) and `/readyz` (dependency readiness). In `lite` mode, `/readyz` checks ClickHouse, Postgres, and Valkey and reports `"kafka": "disabled_lite"` rather than failing readiness.
4. **No external-call regressions:** Stage 10 enforces `api_external_call_violations_total == 0` in CI and production health dashboards to catch accidental synchronous upstream calls on normal read routes.

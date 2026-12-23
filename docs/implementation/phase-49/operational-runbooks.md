# Operational Failure Runbooks (Phase 49 / Phase 56-04)

This document defines the 9 production failure runbooks for Zenvora ingestion, storage, collector HA, and control-plane operations. Every runbook uses non-recursive health probes (`/healthz`, `/readyz`), sanitized workspace diagnostics (`GET /api/v1/workspace-status`), bounded redacted diagnostics bundles (`POST /api/v1/admin/diagnostics/bundle`), and Prometheus `/metrics` counters.

## Health & Diagnostics Quick Reference

| Surface | Endpoint | Semantics |
|---|---|---|
| Liveness (Gateway / API) | `GET /healthz` | `200 {"status":"ok"}` — process alive only; **zero** downstream dependency calls. |
| Readiness (Gateway) | `GET /readyz` | `200 {"status":"ready"}`, `200 {"status":"degraded","failing":[...]}`, or `503 {"status":"not_ready","failing":[...]}`. |
| Workspace Status (API) | `GET /api/v1/workspace-status` | Sanitized component states (`postgres`, `clickhouse`, `valkey`, `ingestion`, `queue_spool`) plus `queue_spool` lag/spool/drop counters. |
| Support Bundle (API Admin) | `POST /api/v1/admin/diagnostics/bundle` | Redacted, depth-capped, 256 KiB bounded JSON bundle with `truncated`, `size_bytes`, `max_bytes`. |

---

## 1. `source_unreachable` — External Telemetry or Storage Source Unreachable

- **Severity:** High
- **Scope:** Agentless collectors (`collectors/`), storage sources (`/api/v1/storage/sources`), external connectors (ServiceNow, Dynatrace, ManageEngine).
- **Detection Signals:**
  - `GET /api/v1/workspace-status`: `components[id="ingestion"].status` transitions to `degraded` when enabled sources drop to `0` or fail health probes.
  - `GET /api/v1/sources/freshness`: affected source reports `stale` or `offline`.
  - Collector / API logs: TCP connect timeout, DNS resolution failure, or TLS handshake error against target endpoint.
  - Prometheus `/metrics`: elevated scrape/poll error counters on collector; `zenvora_pipeline_gateway_ingest_requests_total{result="error"}` if push-based.
- **Immediate Triage & Mitigation:**
  1. Confirm the collector or gateway process itself is alive (`GET /healthz` returns `200`).
  2. Test source connectivity via control-plane probe (`POST /api/v1/storage/sources/{source_id}/test` or `POST /api/v1/connections/sources/{source_id}/test`).
  3. Verify network egress, firewall rules, DNS, and TLS CA bundle for the target host/port. Do not bypass SSRF allowlists.
  4. If the target is under scheduled maintenance, place affected hosts/sources into a maintenance window (`POST /api/v1/hosts/maintenance`) to suppress alert noise.
- **Recovery & Verification:**
  - Re-run source probe and confirm HTTP `200` with `healthy` status.
  - Trigger manual poll/retry (`POST /api/v1/storage/sources/{source_id}/retry`) and verify `GET /api/v1/sources/freshness` returns `fresh`.

---

## 2. `auth_expired` — Expired Credentials, Certificates, or API Tokens

- **Severity:** High
- **Scope:** Agent mTLS certificates (`:9443`), OTLP/PromWrite/JSON bearer tokens (`:4318`), collector Vault `secret_ref` credentials, SSO OIDC/SAML keys.
- **Detection Signals:**
  - Gateway Prometheus `/metrics`: rising `zenvora_pipeline_gateway_auth_reject_total` and `zenvora_pipeline_live_auth_disconnects_total`.
  - Gateway logs: HTTP `401`/`403` rejections or gRPC `Unauthenticated` / TLS `certificate has expired`.
  - `GET /api/v1/workspace-status`: `ingestion` component degrades as active sources stop reporting.
  - Control-plane audit log (`GET /api/v1/audit-logs`): failed token/SSO exchanges.
- **Immediate Triage & Mitigation:**
  1. Inspect certificate expiry on gateway and affected agents/collectors:
     - `openssl x509 -in deploy/certs/gateway.crt -noout -dates`
  2. For API/collector tokens, inspect token metadata (`GET /api/v1/auth/tokens` — never logs raw secrets) to identify expired or revoked tokens.
  3. Rotate storage/connector credentials via `POST /api/v1/storage/sources/{source_id}/credentials/rotate` or `POST /api/v1/connections/secrets/rotate`.
  4. Re-issue expired agent certificates via enrollment flow (`POST /api/v1/connections/agents/enrollment-tokens`).
- **Recovery & Verification:**
  - Verify `zenvora_pipeline_gateway_auth_reject_total` stops incrementing over a 2-minute window.
  - Confirm `GET /api/v1/workspace-status` returns `overall_status: "healthy"` and `ingestion.status: "healthy"`.

---

## 3. `queue_full` — Ingestion Queue or Edge Spool Backpressure / Dropping Records

- **Severity:** Critical
- **Scope:** Gateway Kafka producer / Lite WAL spool (`gateway/`), site collector WAN edge buffer (`collectors/`), Rust host agent SQLite buffer (`agent/`).
- **Detection Signals:**
  - `GET /api/v1/workspace-status`: `components[id="queue_spool"].status` is `degraded` (`dropped_records > 0`, `queue_lag_seconds >= 30`, or `spool_bytes >= 64 MiB`) or `unavailable` (`queue_lag_seconds >= 300` or `spool_bytes >= 512 MiB`); `overall_status` degrades to `degraded`.
  - Gateway `/metrics`: rising `zenvora_pipeline_gateway_rate_limited_total`, `zenvora_pipeline_gateway_budget_rejections_total`, `zenvora_pipeline_gateway_sink_errors_total`, and `zenvora_pipeline_live_dropped_samples_total`.
  - Gateway `/readyz`: `503 {"status":"not_ready"}` if downstream queue backend is unavailable.
- **Immediate Triage & Mitigation:**
  1. Check downstream consumer/ClickHouse health (`GET /api/v1/workspace-status` and `GET /readyz`).
  2. Identify whether a single tenant is saturating budgets via throttled gateway reject logs (`budget reject profile=... reason=... tenant_id=...`).
  3. Scale downstream writer/consumer replicas or temporarily tighten noisy tenant/collector scrape intervals.
  4. Capture a bounded diagnostics bundle (`POST /api/v1/admin/diagnostics/bundle`) before restarting any process.
- **Recovery & Verification:**
  - Confirm `queue_spool.dropped_records` stops increasing, `queue_lag_seconds < 30`, and `spool_bytes < 64 MiB`.
  - Confirm `GET /api/v1/workspace-status` reports `queue_spool.status == "healthy"` and `overall_status == "healthy"`.

---

## 4. `clickhouse_unavailable` — ClickHouse Storage Unreachable or Rejecting Queries/Inserts

- **Severity:** Critical
- **Scope:** ClickHouse (`storage/clickhouse`), gateway direct/writer sinks, control-plane PromQL/overview/logs/traces queries.
- **Detection Signals:**
  - `GET /api/v1/workspace-status`: `components[id="clickhouse"].status == "unavailable"` and `overall_status == "degraded"` (or `"unavailable"` if Postgres and Valkey are also down).
  - Gateway `/readyz`: `503 {"status":"not_ready","failing":["clickhouse"]}` in `lite`/`none` backend mode.
  - Gateway `/metrics`: rising `zenvora_pipeline_gateway_sink_errors_total`; WAL/edge spool bytes climbing.
  - API `/api/v1/overview`: ClickHouse data source marked `degraded`; metric queries return `503`.
- **Immediate Triage & Mitigation:**
  1. Verify ClickHouse process/container status and logs:
     - `podman ps --filter name=clickhouse` / `podman logs --tail 100 zenvora-clickhouse`
  2. Run a direct ping against ClickHouse:
     - `curl -sS http://127.0.0.1:8123/ping`
  3. Verify ingestion buffers (Kafka topics or Lite WAL spool) are absorbing traffic without disk exhaustion (see `disk_full`).
  4. Restart or fail over ClickHouse; do **not** drop WAL spool files while ClickHouse is offline.
- **Recovery & Verification:**
  - Confirm `GET /api/v1/workspace-status` reports `clickhouse.status == "healthy"`.
  - Confirm WAL/Kafka consumer lag drains back to `< 30s` and `zenvora_pipeline_gateway_sink_errors_total` stabilizes.

---

## 5. `disk_full` — Local Disk or Volume Exhaustion (Spool, ClickHouse, Postgres, Kafka)

- **Severity:** Critical
- **Scope:** Any node hosting ClickHouse data volumes, Postgres PGDATA, Kafka logs, or gateway/collector/agent local WAL/SQLite spools.
- **Detection Signals:**
  - `GET /api/v1/workspace-status`: `queue_spool.status == "unavailable"` (`spool_bytes >= 512 MiB`) and/or `clickhouse` / `postgres` `unavailable`.
  - OS / container logs: `ENOSPC` (`no space left on device`), ClickHouse read-only parts, Postgres WAL write failure.
  - Collector/agent logs: local spool cap reached; oldest buffered records dropped.
- **Immediate Triage & Mitigation:**
  1. Check filesystem usage on affected host:
     - Linux: `df -h` and `du -sh /var/lib/clickhouse /var/lib/postgresql /var/lib/zenvora/spool`
     - Windows PowerShell: `Get-PSDrive -PSProvider FileSystem`
  2. Verify ClickHouse TTL retention policies are active and not blocked by stuck merges (`SELECT table, count() FROM system.parts WHERE active GROUP BY table`).
  3. Expand the underlying volume or free space from expired archives/logs. Never delete active Postgres WAL (`pg_wal`) or active ClickHouse `data/` directories manually.
  4. If a runaway spool directory filled a shared root filesystem, move `ZENVORA_SPOOL_DIR` to a dedicated bounded volume and restart the gateway/collector.
- **Recovery & Verification:**
  - Verify free disk space `> 20%` on all data and spool volumes.
  - Confirm `GET /readyz` returns `200 {"status":"ready"}` and `GET /api/v1/workspace-status` returns `overall_status == "healthy"`.

---

## 6. `replay_stuck` — WAL / Edge Buffer Replay Stalled After Outage

- **Severity:** High
- **Scope:** Gateway Lite WAL spool (`gateway/internal/sink`), site collector WAN edge buffer (`collectors/`), Rust agent SQLite buffer (`agent/`).
- **Detection Signals:**
  - `GET /api/v1/workspace-status`: `queue_spool.spool_bytes` remains flat or grows while `queue_lag_seconds` increases (`>= 30s` degraded, `>= 300s` unavailable), even though `clickhouse.status == "healthy"`.
  - Gateway/collector logs: repeated poison-batch deserialization errors, CRC mismatch on a spool segment, or replay worker stalled on backoff.
- **Immediate Triage & Mitigation:**
  1. Verify upstream gateway and ClickHouse are healthy (`GET /readyz` returns `200`).
  2. Inspect replay worker logs for repeated errors on the same segment/offset or batch ID.
  3. Quarantine any corrupted spool segment to a separate inspection directory (preserving evidence for post-mortem) so subsequent valid segments can drain.
  4. Restart the affected collector/gateway process to reset exponential backoff if the target recovered.
- **Recovery & Verification:**
  - Observe `queue_spool.spool_bytes` monotonically decreasing toward `0` and `queue_spool.queue_lag_seconds < 30`.
  - Verify `GET /api/v1/workspace-status` returns `queue_spool.status == "healthy"`.

---

## 7. `schema_mismatch` — Migration Drift or Incompatible Payload / Mapping Schema

- **Severity:** High
- **Scope:** PostgreSQL Goose migrations (`storage/migrations/postgres/00001..00027`), ClickHouse migrations (`storage/migrations/clickhouse/00001..00004`), Universal JSON mapper profiles (`mapper/`).
- **Detection Signals:**
  - Gateway/API logs: Postgres `UndefinedColumn` / `UndefinedTable`, ClickHouse `UNKNOWN_IDENTIFIER` / `TYPE_MISMATCH`, or Universal JSON `cel-go` mapping validation errors.
  - `GET /readyz`: `503 {"status":"not_ready"}` on startup or after an incomplete upgrade.
  - Gateway `/metrics`: spike in `zenvora_pipeline_gateway_ingest_requests_total{result="error"}` or `zenvora_pipeline_gateway_sink_errors_total`.
- **Immediate Triage & Mitigation:**
  1. Check applied migration versions in Postgres (`goose_db_version`) and ClickHouse (`schema_migrations`) against the deployed binary version.
  2. If a recent upgrade missed migrations, run the idempotent migration job before resuming writes.
  3. If a custom JSON profile pack caused mapping failures, validate the profile via `POST /api/v1/telemetry/profiles/test` and roll back the offending profile version.
  4. Do **not** manually alter column types in production without matching migration scripts.
- **Recovery & Verification:**
  - Re-verify schema versions match release manifest.
  - Confirm `GET /readyz` returns `200 {"status":"ready"}`, `zenvora_pipeline_gateway_sink_errors_total` stops rising, and `GET /api/v1/workspace-status` reports all components `healthy`.

---

## 8. `collector_split_brain` — Duplicate Active Site Collectors / Fenced HA Lease Conflict

- **Severity:** High
- **Scope:** Site collectors running in fenced HA active/standby mode (`collectors/`, Phase 55).
- **Detection Signals:**
  - Collector logs: fencing token mismatch, lease renewal conflict (`fencing_token` rejected), or two collector instances reporting `active` leadership for the same site shard.
  - Control-plane / storage metrics: duplicate scrape samples or oscillating `last_poll_at` timestamps from two different collector host IDs.
  - `GET /readyz` on standby collector reporting `degraded` or `not_ready` due to lease store (Postgres/Valkey) partition.
- **Immediate Triage & Mitigation:**
  1. Identify all collector instances for the affected `site_id` and inspect their current lease holder and monotonic fencing token.
  2. Verify network connectivity between both collectors and the coordination store (Postgres/Valkey).
  3. Stop/fence the stale collector instance (the one holding the lower fencing token) so only the current lease owner polls downstream targets.
  4. Confirm downstream ingestion rejects writes carrying stale fencing tokens.
- **Recovery & Verification:**
  - Verify exactly one collector holds the active lease for the site and standby remains passive.
  - Confirm duplicate poll errors cease and `GET /api/v1/workspace-status` reports `overall_status == "healthy"`.

---

## 9. `stale_sync` — CMDB / External Connector Sync Stalled or Behind Schedule

- **Severity:** Medium
- **Scope:** ServiceNow CMDB, Dynatrace, ManageEngine connectors (`connectors/`, `api/app/routers/topology.py`, `api/app/routers/sources_freshness.py`).
- **Detection Signals:**
  - `GET /api/v1/sources/freshness`: connector/source reports `stale` (`age > 2x expected_interval`) or `offline`.
  - `GET /api/v1/overview`: `connectors[*].status == "degraded"` or `last_sync_at` older than expected SLA.
  - `GET /api/v1/workspace-status`: `ingestion.status == "degraded"` when no enabled sources are healthy.
  - Connector logs (`GET /api/v1/connections/connectors/{connector_id}/logs`): rate-limit `429`, pagination timeout, or reconciliation circuit-breaker trip (`max_tombstone_ratio` exceeded).
- **Immediate Triage & Mitigation:**
  1. Inspect connector sync logs via `GET /api/v1/connections/connectors/{connector_id}/logs`.
  2. If credentials expired, follow `auth_expired`; if upstream API is unreachable, follow `source_unreachable`.
  3. If reconciliation paused due to `max_tombstone_ratio` circuit breaker, inspect the dry-run plan (`GET /api/v1/reconciliation/plans`) before approving — never bypass dry-run blindly.
  4. Trigger a controlled manual sync (`POST /api/v1/connections/connectors/{connector_id}/sync`).
- **Recovery & Verification:**
  - Confirm `last_sync_at` updates to current UTC timestamp and `connectors[*].status == "healthy"`.
  - Confirm `GET /api/v1/sources/freshness` transitions back to `fresh`.

# Dynatrace Environment v2 Connector

## Overview

Read-only connector for Dynatrace Environment v2 and Smartscape APIs (`/api/v2/entities`, `/api/v2/metrics/query`, `/api/v2/problems`). Provides an async paginated HTTP client with SSRF validation and retry/backoff, pure canonical mappers, an in-process mock HTTP server, and an incremental Postgres RLS sync runner.

## Interface

Re-exported from `__init__.py` (`__all__`):

- [`client.py:DynatraceSSRFError`] — `ValueError` subclass raised when `base_url` fails SSRF validation.
- [`client.py:DynatraceClientError`] — `ClassifiedConnectorError` subclass (`source_type="dynatrace"`) raised on HTTP/transport/payload failures.
- [`client.py:DynatraceConfig`] — Pydantic config (`base_url`, `api_token` with `repr=False`, `allow_private=False`, `timeout_seconds=15.0`, `max_retries=3`, `max_retry_sleep_seconds=10.0`, `page_size=200`, `max_pages=100`).
- [`client.py:DynatraceClient`] — Async context manager wrapping `httpx.AsyncClient` with `Authorization: Api-Token <token>` and methods:
  - `fetch_entities(entity_selector=..., fields=..., from_time=...)` (`GET api/v2/entities`)
  - `fetch_metrics(metric_selector, from_time=..., resolution=...)` (`GET api/v2/metrics/query`)
  - `fetch_problems(from_time=...)` (`GET api/v2/problems`)
- [`mapper.py:map_dynatrace_entity`] — Maps a Dynatrace entity dict into `CanonicalEntity` (`external_id="dynatrace:{entityId}"`).
- [`mapper.py:map_dynatrace_relationships`] — Maps Smartscape `fromRelationships` / `toRelationships` into deduplicated `CanonicalRelationship` objects (skips self-edges).
- [`mapper.py:map_dynatrace_problem`] — Maps a Dynatrace problem dict into `CanonicalAlert` (`external_id="dynatrace:{problemId}"`).
- [`mock_server.py:MockDynatraceServer`] — In-process `ThreadingHTTPServer` (default `127.0.0.1:0`) serving `/api/v2/entities` (with `nextPageKey`), `/api/v2/problems`, and `/api/v2/metrics/query`; overrides `address_string()` to bypass Windows reverse-DNS latency.
- [`sync.py:DynatraceSyncResult`] — Frozen dataclass summarizing `entities_fetched`, `entities_created`, `entities_merged`, `entities_queued`, `relationships_upserted`, `alerts_mapped`, and `new_watermark`.
- [`sync.py:sync_dynatrace`] — Async incremental sync reading/updating `connector_watermarks`, resolving entities via `EntityResolutionService`, and upserting `entity_relationships`.

## Invariants

- [`client.py:_validate_base_url`] — Validates `base_url` via `app.ssrf.validate_webhook_url` (or `api.app.ssrf.validate_webhook_url`), falling back to `_fallback_validate_url` (allows only `http`/`https`, resolves DNS, rejects loopback, link-local, private, unspecified, multicast, and reserved IPs including IPv4-mapped IPv6) unless `allow_private=True`.
- [`client.py:DynatraceClient._get_with_retry`] — Classifies HTTP errors with `connectors.manifests.errors.classify_http_status` and retries strictly on `RETRYABLE_ERROR_CLASSES` (`rate_limited`, `transient`); `401`/`403`/`404`/etc. fail immediately. Honors `Retry-After` and `X-RateLimit-Reset` (epoch microseconds when `> 1e12`, else seconds) capped by `max_retry_sleep_seconds`.
- [`client.py:DynatraceClient._paginate`] — Caps pagination at `config.max_pages` (`1..1000`); stops when `nextPageKey` is absent or blank.
- [`client.py:DynatraceConfig`] — `api_token` uses `repr=False` to prevent secret leakage in logs/tracebacks.
- [`mapper.py:map_dynatrace_entity`] — Raises `ValueError` if `entityId` is missing; `map_dynatrace_problem` raises `ValueError` if both `problemId` and `displayId` are missing.
- [`sync.py:sync_dynatrace`] — Sets transaction-local tenant GUC `SELECT set_config('app.tenant_id', %s, true)` before reading watermarks and before every write batch; skips self-referencing relationships and relationships whose source or target entity UUID was not resolved in the current run.

## Side Effects

- [`client.py:DynatraceClient`] — Performs outbound read-only HTTP `GET` requests against the configured Dynatrace instance.
- [`client.py:_validate_base_url`] — Performs DNS resolution via `socket.getaddrinfo` when validating non-private URLs in the fallback path.
- [`sync.py:sync_dynatrace`] — Reads and upserts Postgres tables under RLS: `connector_watermarks` (`connector_kind='dynatrace'`), `entity_relationships` (`source='dynatrace'`), and entity/resolution tables via `EntityResolutionService`; calls `conn.commit()`. Note: mapped `alerts` are counted in `DynatraceSyncResult.alerts_mapped` and are **not** persisted to Postgres by `sync_dynatrace`.
- [`mock_server.py:MockDynatraceServer`] — Binds a local TCP port and spawns a daemon server thread while active.

## Verification

Run from repo root (with `PYTHONPATH=.;api`):

```powershell
$env:PYTHONPATH = ".;api"
python -m pytest connectors/tests/test_dynatrace.py -q
```

Full connectors test suite:

```powershell
$env:PYTHONPATH = ".;api"
python -m pytest connectors/tests -q
```

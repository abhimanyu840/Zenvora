# Control-Plane Services (`api/app/services`)

## Overview

Shared backend service helpers for the Zenvora control-plane API, currently containing bounded async infrastructure health probing and sanitized workspace status formatting.

## Interface

- [__init__.py:1](./__init__.py#L1): Package docstring marker (no re-exports).
- **Health probes** ([health_probe.py](./health_probe.py)):
  - `WorkspaceComponentHealth = Literal["healthy", "degraded", "unavailable"]`
  - `async probe_system_health(tenant_id: UUID, settings: Settings, store: Any) -> dict[str, Any]`: Runs concurrent bounded probes against PostgreSQL (`SELECT 1`), ClickHouse (`SELECT 1`), Valkey (TCP `PING`/`PONG`), and `store.get_ingest_stats(tenant_id)`.
  - `sanitize_workspace_status(raw_health: dict[str, Any], *, version: str = "0.1.0", profile: str | None = None) -> dict[str, Any]`: Maps raw probe output to workspace-safe component statuses plus static `profile_capabilities(...)` metadata.

## Invariants

- **Bounded timeouts**: PostgreSQL and ClickHouse probes use `connect_timeout=2` ([health_probe.py:26](./health_probe.py#L26), [health_probe.py:38](./health_probe.py#L38)); Valkey socket uses `timeout=1.5` ([health_probe.py:48](./health_probe.py#L48)); each threaded probe and `store.get_ingest_stats` is capped by `asyncio.wait_for(..., timeout=3.0)` ([health_probe.py:55](./health_probe.py#L55), [health_probe.py:67-69](./health_probe.py#L67-L69)).
- **Sanitized workspace output**: `sanitize_workspace_status` strips raw exception names/messages, internal hostnames, ports, DSNs, and paths, returning only `healthy|degraded|unavailable`, static detail strings, profile capabilities, and numeric topology limits ([health_probe.py:110-186](./health_probe.py#L110-L186)).
- **Overall health aggregation**: `probe_system_health` reports `"healthy"` only when Postgres, ClickHouse, and Valkey all report `"healthy"`, otherwise `"degraded"`. `sanitize_workspace_status` reports `"unavailable"` when all three core stores are `"unavailable"`.

## Side Effects

- **Network I/O**: Opens short-lived TCP connections to PostgreSQL (`settings.pg_app_dsn`), ClickHouse (`settings.ch_host:ch_port`), and Valkey (`settings.valkey_host:valkey_port`).
- **Store read**: Calls `store.get_ingest_stats(tenant_id)` if `store is not None` (silently degrades to zero counts on exception).

## Verification

- `python -m pytest api/tests -q` (with `PYTHONPATH=.;api`)

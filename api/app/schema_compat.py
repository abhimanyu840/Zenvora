"""Startup database schema and contract compatibility checks (P56-06).

Prevents silent runtime corruption when binaries are deployed against an
incompatible PostgreSQL or ClickHouse Goose migration version.

Repo baseline at HEAD (576ba11):
- PostgreSQL migrations: 00001..00027 (CURRENT_PG_SCHEMA_HEAD = 27); N-2
  backwards-compatible floor is MIN_PG_SCHEMA_VERSION = 25, ceiling
  MAX_PG_SCHEMA_VERSION = 35.
- ClickHouse migrations: 00001..00004 (CURRENT_CH_SCHEMA_HEAD = 4); N-1
  backwards-compatible floor is MIN_CH_SCHEMA_VERSION = 3, ceiling
  MAX_CH_SCHEMA_VERSION = 15.
"""

from __future__ import annotations

import logging
import os
from collections.abc import Callable
from dataclasses import dataclass

import clickhouse_connect
import psycopg

logger = logging.getLogger("zenvora.schema_compat")

CURRENT_PG_SCHEMA_HEAD = 27
MIN_PG_SCHEMA_VERSION = 25
MAX_PG_SCHEMA_VERSION = 35

CURRENT_CH_SCHEMA_HEAD = 4
MIN_CH_SCHEMA_VERSION = 3
MAX_CH_SCHEMA_VERSION = 15

CONTRACT_VERSION = "v1"

_TRUTHY = {"1", "true", "yes"}


@dataclass(frozen=True)
class SchemaCompatResult:
    """Outcome of a single datastore schema compatibility evaluation."""

    store: str
    compatible: bool
    current_version: int | None
    min_version: int
    max_version: int
    reason: str


def should_skip_schema_check() -> bool:
    """Return True when startup schema checks should be skipped.

    Precedence:
    1. ZENVORA_FORCE_SCHEMA_CHECK=true -> never skip (overrides pytest/skip).
    2. ZENVORA_SKIP_SCHEMA_CHECK=true  -> skip (operator break-glass).
    3. PYTEST_CURRENT_TEST is set      -> skip for DB-less unit test suites.
    4. Default (production)            -> run check and fail closed.
    """
    if os.environ.get("ZENVORA_FORCE_SCHEMA_CHECK", "").strip().lower() in _TRUTHY:
        return False
    if os.environ.get("ZENVORA_SKIP_SCHEMA_CHECK", "").strip().lower() in _TRUTHY:
        return True
    if os.environ.get("PYTEST_CURRENT_TEST"):
        return True
    return False


def evaluate_version_range(
    current: int | None,
    min_ver: int,
    max_ver: int,
    store: str,
) -> SchemaCompatResult:
    """Evaluate whether a datastore schema version falls within [min_ver, max_ver]."""
    if current is None or current <= 0:
        return SchemaCompatResult(
            store=store,
            compatible=False,
            current_version=current,
            min_version=min_ver,
            max_version=max_ver,
            reason=(
                f"{store} schema version is missing or uninitialized "
                f"(goose_db_version returned {current!r}; expected {min_ver}..{max_ver}). "
                f"Run `migrate up --target {store}` before starting Zenvora."
            ),
        )

    if current < min_ver:
        return SchemaCompatResult(
            store=store,
            compatible=False,
            current_version=current,
            min_version=min_ver,
            max_version=max_ver,
            reason=(
                f"{store} schema version {current} is behind minimum supported "
                f"version {min_ver} (supported range {min_ver}..{max_ver}). "
                f"Run `migrate up --target {store}` before starting this binary."
            ),
        )

    if current > max_ver:
        return SchemaCompatResult(
            store=store,
            compatible=False,
            current_version=current,
            min_version=min_ver,
            max_version=max_ver,
            reason=(
                f"{store} schema version {current} is ahead of maximum supported "
                f"version {max_ver} (supported range {min_ver}..{max_ver}). "
                f"Upgrade the Zenvora binary or follow "
                f"docs/implementation/phase-49/upgrade-and-rollback-guide.md."
            ),
        )

    return SchemaCompatResult(
        store=store,
        compatible=True,
        current_version=current,
        min_version=min_ver,
        max_version=max_ver,
        reason=(
            f"{store} schema version {current} is compatible "
            f"(supported range {min_ver}..{max_ver})."
        ),
    )


def _query_postgres_schema_version(pg_dsn: str, timeout_seconds: float = 3.0) -> int | None:
    """Query MAX(version_id) from PostgreSQL goose_db_version."""
    try:
        with psycopg.connect(pg_dsn, connect_timeout=max(1, int(timeout_seconds))) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT COALESCE(MAX(version_id), 0) "
                    "FROM goose_db_version WHERE is_applied = true"
                )
                row = cur.fetchone()
                if row is None or row[0] is None:
                    return 0
                return int(row[0])
    except psycopg.errors.UndefinedTable:
        return None


def _query_clickhouse_schema_version(
    ch_host: str,
    ch_port: int,
    ch_user: str,
    ch_password: str,
    ch_db: str,
    timeout_seconds: float = 3.0,
) -> int | None:
    """Query MAX(version_id) from ClickHouse goose_db_version."""
    client = clickhouse_connect.get_client(
        host=ch_host,
        port=ch_port,
        username=ch_user,
        password=ch_password,
        database=ch_db,
        connect_timeout=max(1, int(timeout_seconds)),
    )
    try:
        try:
            result = client.command(
                "SELECT COALESCE(MAX(version_id), 0) "
                "FROM goose_db_version WHERE is_applied = 1"
            )
        except Exception as exc:
            if "UNKNOWN_TABLE" in str(exc) or "doesn't exist" in str(exc).lower():
                return None
            raise
        if result is None or str(result).strip() == "":
            return 0
        return int(result)
    finally:
        client.close()


def check_schema_compatibility(
    pg_dsn: str,
    ch_host: str,
    *,
    ch_port: int = 8123,
    ch_user: str = "default",
    ch_password: str = "",
    ch_db: str = "zenvora",
    min_pg_version: int = MIN_PG_SCHEMA_VERSION,
    max_pg_version: int = MAX_PG_SCHEMA_VERSION,
    min_ch_version: int = MIN_CH_SCHEMA_VERSION,
    max_ch_version: int = MAX_CH_SCHEMA_VERSION,
    pg_version_reader: Callable[[str], int | None] | None = None,
    ch_version_reader: Callable[..., int | None] | None = None,
) -> dict[str, SchemaCompatResult]:
    """Verify PostgreSQL and ClickHouse schema versions at startup.

    Fails closed by raising ``RuntimeError`` when any datastore is unreachable
    or outside its supported schema version range.
    """
    if should_skip_schema_check():
        logger.debug("Skipping startup schema compatibility check (env/pytest override)")
        return {}

    read_pg = pg_version_reader or _query_postgres_schema_version
    read_ch = ch_version_reader or _query_clickhouse_schema_version

    failures: list[str] = []
    results: dict[str, SchemaCompatResult] = {}

    try:
        pg_ver = read_pg(pg_dsn)
    except Exception as exc:
        failures.append(
            f"postgres schema check failed ({type(exc).__name__}: {exc}); "
            "verify ZENVORA_PG_APP_DSN and database availability"
        )
    else:
        pg_res = evaluate_version_range(pg_ver, min_pg_version, max_pg_version, "postgres")
        results["postgres"] = pg_res
        if not pg_res.compatible:
            failures.append(pg_res.reason)

    try:
        ch_ver = read_ch(ch_host, ch_port, ch_user, ch_password, ch_db)
    except Exception as exc:
        failures.append(
            f"clickhouse schema check failed ({type(exc).__name__}: {exc}); "
            "verify ZENVORA_CH_HOST/ZENVORA_CH_PORT and database availability"
        )
    else:
        ch_res = evaluate_version_range(ch_ver, min_ch_version, max_ch_version, "clickhouse")
        results["clickhouse"] = ch_res
        if not ch_res.compatible:
            failures.append(ch_res.reason)

    if failures:
        msg = "Schema compatibility check failed: " + " | ".join(failures)
        logger.error(msg)
        raise RuntimeError(msg)

    logger.info(
        "Startup schema compatibility verified (contract=%s, postgres=%s, clickhouse=%s)",
        CONTRACT_VERSION,
        results["postgres"].current_version,
        results["clickhouse"].current_version,
    )
    return results

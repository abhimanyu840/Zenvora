"""Unit tests for startup schema/version compatibility checks (P56-06)."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app import main as main_module
from app import schema_compat
from app.schema_compat import (
    CONTRACT_VERSION,
    CURRENT_CH_SCHEMA_HEAD,
    CURRENT_PG_SCHEMA_HEAD,
    MAX_PG_SCHEMA_VERSION,
    MIN_CH_SCHEMA_VERSION,
    MIN_PG_SCHEMA_VERSION,
    check_schema_compatibility,
    evaluate_version_range,
    should_skip_schema_check,
)


def test_baseline_constants_match_repo_migrations() -> None:
    assert MIN_PG_SCHEMA_VERSION == 25
    assert CURRENT_PG_SCHEMA_HEAD == 27
    assert MAX_PG_SCHEMA_VERSION == 35
    assert MIN_CH_SCHEMA_VERSION == 3
    assert CURRENT_CH_SCHEMA_HEAD == 4
    assert CONTRACT_VERSION == "v1"


@pytest.mark.parametrize(
    ("version", "expected_ok", "expected_snippet"),
    [
        (25, True, "compatible"),
        (27, True, "compatible"),
        (35, True, "compatible"),
        (24, False, "behind minimum"),
        (36, False, "ahead of maximum"),
        (0, False, "missing or uninitialized"),
        (None, False, "goose_db_version"),
    ],
)
def test_evaluate_version_range(
    version: int | None, expected_ok: bool, expected_snippet: str
) -> None:
    res = evaluate_version_range(version, 25, 35, "postgres")
    assert res.compatible is expected_ok
    assert res.current_version == version
    assert expected_snippet in res.reason


def test_should_skip_schema_check_precedence(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ZENVORA_FORCE_SCHEMA_CHECK", raising=False)
    monkeypatch.delenv("ZENVORA_SKIP_SCHEMA_CHECK", raising=False)
    # PYTEST_CURRENT_TEST is set by pytest -> skipped by default
    assert should_skip_schema_check() is True

    # Production (no PYTEST_CURRENT_TEST) -> runs
    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
    assert should_skip_schema_check() is False

    # Operator break-glass skip -> skips
    monkeypatch.setenv("ZENVORA_SKIP_SCHEMA_CHECK", "true")
    assert should_skip_schema_check() is True

    # Force overrides both skip and PYTEST_CURRENT_TEST
    monkeypatch.setenv("PYTEST_CURRENT_TEST", "test_case")
    monkeypatch.setenv("ZENVORA_FORCE_SCHEMA_CHECK", "true")
    assert should_skip_schema_check() is False


def test_check_schema_compatibility_passes_within_range(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ZENVORA_FORCE_SCHEMA_CHECK", "true")
    results = check_schema_compatibility(
        "postgresql://test",
        "127.0.0.1",
        pg_version_reader=lambda _dsn: 27,
        ch_version_reader=lambda *_args: 4,
    )
    assert results["postgres"].compatible is True
    assert results["postgres"].current_version == 27
    assert results["clickhouse"].compatible is True
    assert results["clickhouse"].current_version == 4


def test_check_schema_compatibility_fails_behind_minimum(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ZENVORA_FORCE_SCHEMA_CHECK", "true")
    with pytest.raises(RuntimeError, match="behind minimum supported version 25"):
        check_schema_compatibility(
            "postgresql://test",
            "127.0.0.1",
            pg_version_reader=lambda _dsn: 24,
            ch_version_reader=lambda *_args: 4,
        )


def test_check_schema_compatibility_fails_ahead_incompatible(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ZENVORA_FORCE_SCHEMA_CHECK", "true")
    with pytest.raises(RuntimeError, match="ahead of maximum supported version 35"):
        check_schema_compatibility(
            "postgresql://test",
            "127.0.0.1",
            pg_version_reader=lambda _dsn: 36,
            ch_version_reader=lambda *_args: 4,
        )


def test_check_schema_compatibility_fails_on_missing_goose_table(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ZENVORA_FORCE_SCHEMA_CHECK", "true")
    with pytest.raises(RuntimeError, match="goose_db_version"):
        check_schema_compatibility(
            "postgresql://test",
            "127.0.0.1",
            pg_version_reader=lambda _dsn: None,
            ch_version_reader=lambda *_args: 4,
        )


def test_check_schema_compatibility_fails_on_clickhouse_behind_minimum(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ZENVORA_FORCE_SCHEMA_CHECK", "true")
    with pytest.raises(RuntimeError, match="clickhouse schema version 2 is behind minimum"):
        check_schema_compatibility(
            "postgresql://test",
            "127.0.0.1",
            pg_version_reader=lambda _dsn: 27,
            ch_version_reader=lambda *_args: 2,
        )


def test_check_schema_compatibility_fails_closed_on_connection_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ZENVORA_FORCE_SCHEMA_CHECK", "true")

    def _boom(_dsn: str) -> int | None:
        raise ConnectionError("db unreachable")

    with pytest.raises(RuntimeError, match="postgres schema check failed"):
        check_schema_compatibility(
            "postgresql://test",
            "127.0.0.1",
            pg_version_reader=_boom,
            ch_version_reader=lambda *_args: 4,
        )


def test_app_lifespan_skips_in_pytest_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ZENVORA_FORCE_SCHEMA_CHECK", raising=False)
    app = main_module.create_app()
    with TestClient(app) as client:
        resp = client.get("/healthz")
        assert resp.status_code == 200
        assert resp.json() == {"status": "ok"}


def test_app_lifespan_invokes_check_when_forced(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ZENVORA_FORCE_SCHEMA_CHECK", "true")
    called: list[tuple[str, str]] = []

    def _fake_check(pg_dsn: str, ch_host: str, **_kwargs):
        called.append((pg_dsn, ch_host))
        raise RuntimeError("forced incompatible schema")

    monkeypatch.setattr(main_module, "check_schema_compatibility", _fake_check)
    app = main_module.create_app()
    with pytest.raises(RuntimeError, match="forced incompatible schema"):
        with TestClient(app):
            pass
    assert len(called) == 1
    assert schema_compat.should_skip_schema_check() is False

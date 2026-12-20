"""Unit tests for Phase 53 connector-manifest.v1 registry and 5-class error taxonomy."""

from __future__ import annotations

import asyncio
import copy
import json

import httpx
import pytest
from connectors.dynatrace.client import DynatraceClient, DynatraceClientError, DynatraceConfig
from connectors.manageengine.client import (
    OpManagerClient,
    OpManagerClientError,
    OpManagerConfig,
)
from connectors.manifests.errors import (
    ALL_ERROR_CLASSES,
    NON_RETRYABLE_ERROR_CLASSES,
    RETRYABLE_ERROR_CLASSES,
    ClassifiedConnectorError,
    classify_http_status,
    health_status_for_error,
    is_retryable_error_class,
)
from connectors.manifests.registry import (
    assert_capability_supported,
    get_manifest,
    list_manifests,
    validate_manifest_dict,
)
from connectors.servicenow.client import (
    ServiceNowClient,
    ServiceNowClientError,
    ServiceNowConfig,
)


def test_five_class_error_taxonomy_and_retry_classification() -> None:
    assert set(ALL_ERROR_CLASSES) == {
        "auth_failed",
        "permission_denied",
        "rate_limited",
        "unsupported_op",
        "transient",
    }
    assert RETRYABLE_ERROR_CLASSES == frozenset({"rate_limited", "transient"})
    assert NON_RETRYABLE_ERROR_CLASSES == frozenset(
        {"auth_failed", "permission_denied", "unsupported_op"}
    )

    for err_cls in RETRYABLE_ERROR_CLASSES:
        assert is_retryable_error_class(err_cls) is True
        err = ClassifiedConnectorError("retry me", error_class=err_cls, status_code=503)
        assert err.retryable is True

    for err_cls in NON_RETRYABLE_ERROR_CLASSES:
        assert is_retryable_error_class(err_cls) is False
        err = ClassifiedConnectorError("fail fast", error_class=err_cls, status_code=403)
        assert err.retryable is False

    assert classify_http_status(401) == "auth_failed"
    assert classify_http_status(403) == "permission_denied"
    assert classify_http_status(404) == "unsupported_op"
    assert classify_http_status(405) == "unsupported_op"
    assert classify_http_status(501) == "unsupported_op"
    assert classify_http_status(429) == "rate_limited"
    assert classify_http_status(500) == "transient"
    assert classify_http_status(503) == "transient"
    assert classify_http_status(500, operation_unsupported=True) == "unsupported_op"

    assert health_status_for_error("auth_failed") == "credential_error"
    assert health_status_for_error("permission_denied") == "credential_error"
    assert health_status_for_error("rate_limited") == "degraded"
    assert health_status_for_error("transient") == "degraded"
    assert health_status_for_error("unsupported_op") == "healthy"


@pytest.mark.parametrize(
    "status_code,expected_class",
    [(401, "auth_failed"), (403, "permission_denied")],
)
def test_clients_fail_immediately_on_401_403_without_retry_sleep(
    status_code: int,
    expected_class: str,
) -> None:
    async def _run() -> None:
        sleep_calls: list[float] = []

        async def _sleep(delay: float) -> None:
            sleep_calls.append(delay)

        def _handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(status_code, json={"error": "denied"})

        transport = httpx.MockTransport(_handler)

        async with ServiceNowClient(
            ServiceNowConfig(
                instance_url="http://127.0.0.1:8080",
                bearer_token="tok",
                allow_private=True,
                max_retries=3,
            ),
            transport=transport,
            sleep_fn=_sleep,
        ) as snow:
            with pytest.raises(ServiceNowClientError) as exc_info:
                await snow.fetch_table_incremental("cmdb_ci_server")
            assert exc_info.value.error_class == expected_class
            assert exc_info.value.status_code == status_code
            assert exc_info.value.retryable is False

        async with DynatraceClient(
            DynatraceConfig(
                base_url="http://127.0.0.1:8081",
                api_token="tok",
                allow_private=True,
                max_retries=3,
            ),
            transport=transport,
            sleep_fn=_sleep,
        ) as dt:
            with pytest.raises(DynatraceClientError) as exc_info:
                await dt.fetch_entities()
            assert exc_info.value.error_class == expected_class
            assert exc_info.value.status_code == status_code
            assert exc_info.value.retryable is False

        async with OpManagerClient(
            OpManagerConfig(
                base_url="http://127.0.0.1:8082",
                api_key="tok",
                allow_private=True,
                max_retries=3,
            ),
            transport=transport,
            sleep_fn=_sleep,
        ) as opm:
            with pytest.raises(OpManagerClientError) as exc_info:
                await opm.fetch_devices()
            assert exc_info.value.error_class == expected_class
            assert exc_info.value.status_code == status_code
            assert exc_info.value.retryable is False

        assert sleep_calls == []

    asyncio.run(_run())


@pytest.mark.parametrize("status_code,expected_class", [(429, "rate_limited"), (503, "transient")])
def test_clients_retry_on_429_and_503_with_backoff(
    status_code: int,
    expected_class: str,
) -> None:
    async def _run() -> None:
        sleep_calls: list[float] = []
        attempts = {"snow": 0, "dt": 0, "opm": 0}

        async def _sleep(delay: float) -> None:
            sleep_calls.append(delay)

        def _snow_handler(request: httpx.Request) -> httpx.Response:
            attempts["snow"] += 1
            if attempts["snow"] == 1:
                return httpx.Response(status_code, headers={"Retry-After": "0.1"})
            return httpx.Response(200, json={"result": [{"sys_id": "ci-1", "name": "srv-1"}]})

        def _dt_handler(request: httpx.Request) -> httpx.Response:
            attempts["dt"] += 1
            if attempts["dt"] == 1:
                return httpx.Response(status_code, headers={"Retry-After": "0.1"})
            return httpx.Response(200, json={"entities": [{"entityId": "HOST-1"}]})

        def _opm_handler(request: httpx.Request) -> httpx.Response:
            attempts["opm"] += 1
            if attempts["opm"] == 1:
                return httpx.Response(status_code, headers={"Retry-After": "0.1"})
            return httpx.Response(200, json={"rows": [{"name": "dev-1"}], "total": 1})

        async with ServiceNowClient(
            ServiceNowConfig(
                instance_url="http://127.0.0.1:8080",
                bearer_token="tok",
                allow_private=True,
                max_retries=2,
            ),
            transport=httpx.MockTransport(_snow_handler),
            sleep_fn=_sleep,
        ) as snow:
            rows = await snow.fetch_table_incremental("cmdb_ci_server")
            assert len(rows) == 1

        async with DynatraceClient(
            DynatraceConfig(
                base_url="http://127.0.0.1:8081",
                api_token="tok",
                allow_private=True,
                max_retries=2,
            ),
            transport=httpx.MockTransport(_dt_handler),
            sleep_fn=_sleep,
        ) as dt:
            entities = await dt.fetch_entities()
            assert len(entities) == 1

        async with OpManagerClient(
            OpManagerConfig(
                base_url="http://127.0.0.1:8082",
                api_key="tok",
                allow_private=True,
                max_retries=2,
            ),
            transport=httpx.MockTransport(_opm_handler),
            sleep_fn=_sleep,
        ) as opm:
            devices = await opm.fetch_devices()
            assert len(devices) == 1

        assert attempts == {"snow": 2, "dt": 2, "opm": 2}
        assert len(sleep_calls) == 3

        # Exhausting retries on 429/503 raises the expected retryable error class
        def _always_fail(request: httpx.Request) -> httpx.Response:
            return httpx.Response(status_code)

        async with ServiceNowClient(
            ServiceNowConfig(
                instance_url="http://127.0.0.1:8080",
                bearer_token="tok",
                allow_private=True,
                max_retries=1,
            ),
            transport=httpx.MockTransport(_always_fail),
            sleep_fn=_sleep,
        ) as snow_fail:
            with pytest.raises(ServiceNowClientError) as exc_info:
                await snow_fail.fetch_table_incremental("cmdb_ci_server")
            assert exc_info.value.error_class == expected_class
            assert exc_info.value.status_code == status_code

    asyncio.run(_run())


def test_builtin_manifests_schema_validation_and_capability_guards() -> None:
    expected_ids = {
        "servicenow",
        "dynatrace",
        "manageengine",
        "readonly_db_allowlisted",
        "csv_file_drop",
        "cmdb_generic_api",
    }
    manifests = list_manifests()
    assert {m["connector_id"] for m in manifests} == expected_ids

    for cid in expected_ids:
        manifest = get_manifest(cid)
        assert manifest["schema_version"] == "1.0.0"
        assert validate_manifest_dict(manifest) == []

    # Invalid manifest fails Draft 2020-12 / structural validation
    bad_manifest = copy.deepcopy(get_manifest("servicenow"))
    bad_manifest["error_classification"]["retry_policy"]["retry_on"] = ["auth_failed"]
    errors = validate_manifest_dict(bad_manifest)
    assert errors, f"Expected validation error, got {json.dumps(errors)}"

    # Supported capability passes
    cap = assert_capability_supported("servicenow", "inventory_sync")
    assert cap["support_level"] == "supported"

    # Explicitly unsupported capability raises unsupported_op
    with pytest.raises(ClassifiedConnectorError) as exc_info:
        assert_capability_supported("servicenow", "metric_poll")
    assert exc_info.value.error_class == "unsupported_op"
    assert exc_info.value.status_code == 501

    # Undeclared capability raises unsupported_op
    with pytest.raises(ClassifiedConnectorError) as undeclared_exc:
        assert_capability_supported("csv_file_drop", "backfill_range")
    assert undeclared_exc.value.error_class == "unsupported_op"

    # cmdb_writeback is guarded unless explicitly opted in
    with pytest.raises(ClassifiedConnectorError) as writeback_exc:
        assert_capability_supported("servicenow", "cmdb_writeback", cmdb_writeback_opted_in=False)
    assert writeback_exc.value.error_class == "unsupported_op"
    assert (
        assert_capability_supported("servicenow", "cmdb_writeback", cmdb_writeback_opted_in=True)[
            "support_level"
        ]
        == "conditional"
    )

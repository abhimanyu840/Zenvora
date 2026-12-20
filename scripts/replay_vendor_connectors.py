"""Dual-mode vendor connector replay and live-sandbox capture runner (CONN-10..12)."""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from pathlib import Path
from typing import Any
from uuid import uuid4

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from connectors.dynatrace.client import DynatraceClient, DynatraceConfig
from connectors.dynatrace.mapper import (
    map_dynatrace_entity,
    map_dynatrace_problem,
    map_dynatrace_relationships,
)
from connectors.dynatrace.mock_server import MockDynatraceServer
from connectors.manageengine.client import OpManagerClient, OpManagerConfig
from connectors.manageengine.mapper import (
    map_opmanager_alarm,
    map_opmanager_device,
    map_opmanager_interface,
)
from connectors.manageengine.mock_server import MockOpManagerServer
from connectors.manageengine.sdp_client import (
    ServiceDeskPlusClient,
    ServiceDeskPlusConfig,
)
from connectors.manageengine.sdp_mapper import (
    map_sdp_asset_to_entity,
    map_sdp_ci_to_entity,
    map_sdp_request_to_alert,
)
from connectors.manageengine.sdp_mock import MockServiceDeskPlusServer
from connectors.manifests.errors import ClassifiedConnectorError
from connectors.servicenow.client import ServiceNowClient, ServiceNowConfig
from connectors.servicenow.mapper import map_cmdb_ci, map_cmdb_rel_ci
from connectors.servicenow.mock_server import MockServiceNowServer


def _maybe_write_capture(
    capture_dir: Path | None,
    vendor: str,
    payload: dict[str, Any],
) -> None:
    if capture_dir is None:
        return
    capture_dir.mkdir(parents=True, exist_ok=True)
    out_path = capture_dir / f"{vendor}-raw-capture.json"
    out_path.write_text(json.dumps(payload, indent=2, default=str), encoding="utf-8")


async def _run_servicenow(
    *,
    instance_url: str,
    bearer_token: str | None = None,
    username: str | None = None,
    password: str | None = None,
    allow_private: bool = False,
    capture_dir: Path | None = None,
) -> dict[str, Any]:
    tid = uuid4()
    cfg = ServiceNowConfig(
        instance_url=instance_url,
        bearer_token=bearer_token,
        username=username,
        password=password,
        allow_private=allow_private,
        page_limit=25,
        max_pages=2,
    )
    async with ServiceNowClient(cfg) as client:
        cis = await client.fetch_cis()
        rels = await client.fetch_relationships()

    entities = [map_cmdb_ci(tid, rec) for rec in cis if rec.get("sys_id")]
    mapped_rels = [
        rel
        for rec in rels
        if rec.get("parent") and rec.get("child")
        for rel in [map_cmdb_rel_ci(tid, rec)]
        if rel is not None
    ]
    _maybe_write_capture(capture_dir, "servicenow", {"cis": cis, "relationships": rels})
    return {
        "status": "OK",
        "cis_fetched": len(cis),
        "entities_mapped": len(entities),
        "relationships_mapped": len(mapped_rels),
    }


async def _run_dynatrace(
    *,
    base_url: str,
    api_token: str,
    allow_private: bool = False,
    capture_dir: Path | None = None,
) -> dict[str, Any]:
    tid = uuid4()
    cfg = DynatraceConfig(
        base_url=base_url,
        api_token=api_token,
        allow_private=allow_private,
        page_size=25,
        max_pages=2,
    )
    async with DynatraceClient(cfg) as client:
        entities_raw = await client.fetch_entities()
        problems_raw = await client.fetch_problems()

    entities = [
        map_dynatrace_entity(tid, rec) for rec in entities_raw if rec.get("entityId")
    ]
    rels = [
        rel
        for rec in entities_raw
        if rec.get("entityId")
        for rel in map_dynatrace_relationships(tid, rec)
    ]
    alerts = [
        map_dynatrace_problem(tid, rec) for rec in problems_raw if rec.get("problemId")
    ]
    _maybe_write_capture(
        capture_dir,
        "dynatrace",
        {"entities": entities_raw, "problems": problems_raw},
    )
    return {
        "status": "OK",
        "entities_fetched": len(entities),
        "relationships_mapped": len(rels),
        "alerts_mapped": len(alerts),
    }


async def _run_opmanager(
    *,
    base_url: str,
    api_key: str,
    allow_private: bool = False,
    capture_dir: Path | None = None,
) -> dict[str, Any]:
    tid = uuid4()
    cfg = OpManagerConfig(
        base_url=base_url,
        api_key=api_key,
        allow_private=allow_private,
        page_size=25,
        max_pages=2,
    )
    async with OpManagerClient(cfg) as client:
        devices_raw = await client.fetch_devices()
        ifaces_raw = await client.fetch_interfaces()
        alarms_raw = await client.fetch_alarms()

    devices = [
        map_opmanager_device(tid, rec)
        for rec in devices_raw
        if rec.get("name") or rec.get("deviceName")
    ]
    ifaces = [
        map_opmanager_interface(tid, rec)
        for rec in ifaces_raw
        if (rec.get("name") or rec.get("interfaceName")) and rec.get("deviceName")
    ]
    alarms = [
        map_opmanager_alarm(tid, rec)
        for rec in alarms_raw
        if rec.get("alarmId") or rec.get("id")
    ]
    _maybe_write_capture(
        capture_dir,
        "manageengine_opmanager",
        {"devices": devices_raw, "interfaces": ifaces_raw, "alarms": alarms_raw},
    )
    return {
        "status": "OK",
        "devices_mapped": len(devices),
        "interfaces_mapped": len(ifaces),
        "alarms_mapped": len(alarms),
    }


async def _run_sdp(
    *,
    base_url: str,
    auth_token: str,
    auth_mode: str = "onprem_authtoken",
    allow_private: bool = False,
    capture_dir: Path | None = None,
) -> dict[str, Any]:
    tid = uuid4()
    mode = "cloud_oauth" if auth_mode == "cloud_oauth" else "onprem_authtoken"
    cfg = ServiceDeskPlusConfig(
        base_url=base_url,
        auth_token=auth_token,
        auth_mode=mode,
        allow_private=allow_private,
        page_size=25,
        max_pages=2,
    )
    async with ServiceDeskPlusClient(cfg) as client:
        assets_raw = await client.fetch_assets()
        cis_raw = await client.fetch_cis()
        requests_raw = await client.fetch_requests()

    assets = [map_sdp_asset_to_entity(tid, rec) for rec in assets_raw if rec.get("id")]
    cis = [map_sdp_ci_to_entity(tid, rec) for rec in cis_raw if rec.get("id")]
    alerts = [map_sdp_request_to_alert(tid, rec) for rec in requests_raw if rec.get("id")]
    _maybe_write_capture(
        capture_dir,
        "manageengine_sdp",
        {"assets": assets_raw, "cis": cis_raw, "requests": requests_raw},
    )
    return {
        "status": "OK",
        "assets_mapped": len(assets),
        "cis_mapped": len(cis),
        "alerts_mapped": len(alerts),
    }


async def run_mock_mode(capture_dir: Path | None = None) -> dict[str, Any]:
    """Run all four vendor connectors against local in-process mock servers."""
    with (
        MockServiceNowServer() as sn_srv,
        MockDynatraceServer(page_size=2) as dt_srv,
        MockOpManagerServer() as op_srv,
        MockServiceDeskPlusServer() as sdp_srv,
    ):
        results = {
            "servicenow": await _run_servicenow(
                instance_url=sn_srv.base_url,
                bearer_token="mock-sn-token",
                allow_private=True,
                capture_dir=capture_dir,
            ),
            "dynatrace": await _run_dynatrace(
                base_url=dt_srv.base_url,
                api_token="dt0c01.mock-dt-token",
                allow_private=True,
                capture_dir=capture_dir,
            ),
            "manageengine_opmanager": await _run_opmanager(
                base_url=op_srv.base_url,
                api_key="mock-op-apikey",
                allow_private=True,
                capture_dir=capture_dir,
            ),
            "manageengine_sdp": await _run_sdp(
                base_url=sdp_srv.base_url,
                auth_token="mock-sdp-token",
                allow_private=True,
                capture_dir=capture_dir,
            ),
        }
    return {
        "mode": "mock",
        "evidence_status": "SIMULATED",
        "vendors": results,
    }


async def run_live_mode(capture_dir: Path | None = None) -> tuple[dict[str, Any], bool]:
    """Run configured live vendor sandboxes from env vars; skip unconfigured vendors."""
    vendors: dict[str, Any] = {}
    had_error = False

    sn_url = os.environ.get("SERVICENOW_URL", "").strip()
    sn_token = os.environ.get("SERVICENOW_TOKEN", "").strip() or None
    sn_user = os.environ.get("SERVICENOW_USER", "").strip() or None
    sn_pass = os.environ.get("SERVICENOW_PASSWORD", "").strip() or None
    if sn_url and (sn_token or (sn_user and sn_pass)):
        try:
            vendors["servicenow"] = await _run_servicenow(
                instance_url=sn_url,
                bearer_token=sn_token,
                username=sn_user,
                password=sn_pass,
                allow_private=False,
                capture_dir=capture_dir,
            )
        except (ClassifiedConnectorError, ValueError, OSError) as exc:
            had_error = True
            vendors["servicenow"] = {"status": "ERROR", "error_type": type(exc).__name__}
    else:
        vendors["servicenow"] = {"status": "SKIPPED_NO_CREDENTIALS"}

    dt_url = os.environ.get("DYNATRACE_URL", "").strip()
    dt_token = os.environ.get("DYNATRACE_API_TOKEN", "").strip()
    if dt_url and dt_token:
        try:
            vendors["dynatrace"] = await _run_dynatrace(
                base_url=dt_url,
                api_token=dt_token,
                allow_private=False,
                capture_dir=capture_dir,
            )
        except (ClassifiedConnectorError, ValueError, OSError) as exc:
            had_error = True
            vendors["dynatrace"] = {"status": "ERROR", "error_type": type(exc).__name__}
    else:
        vendors["dynatrace"] = {"status": "SKIPPED_NO_CREDENTIALS"}

    op_url = os.environ.get("OPMANAGER_URL", "").strip()
    op_key = os.environ.get("OPMANAGER_API_KEY", "").strip()
    if op_url and op_key:
        try:
            vendors["manageengine_opmanager"] = await _run_opmanager(
                base_url=op_url,
                api_key=op_key,
                allow_private=False,
                capture_dir=capture_dir,
            )
        except (ClassifiedConnectorError, ValueError, OSError) as exc:
            had_error = True
            vendors["manageengine_opmanager"] = {
                "status": "ERROR",
                "error_type": type(exc).__name__,
            }
    else:
        vendors["manageengine_opmanager"] = {"status": "SKIPPED_NO_CREDENTIALS"}

    sdp_url = os.environ.get("SDP_URL", "").strip()
    sdp_token = os.environ.get("SDP_AUTH_TOKEN", "").strip()
    sdp_mode = os.environ.get("SDP_AUTH_MODE", "onprem_authtoken").strip()
    if sdp_url and sdp_token:
        try:
            vendors["manageengine_sdp"] = await _run_sdp(
                base_url=sdp_url,
                auth_token=sdp_token,
                auth_mode=sdp_mode,
                allow_private=False,
                capture_dir=capture_dir,
            )
        except (ClassifiedConnectorError, ValueError, OSError) as exc:
            had_error = True
            vendors["manageengine_sdp"] = {
                "status": "ERROR",
                "error_type": type(exc).__name__,
            }
    else:
        vendors["manageengine_sdp"] = {"status": "SKIPPED_NO_CREDENTIALS"}

    all_skipped = all(v.get("status") == "SKIPPED_NO_CREDENTIALS" for v in vendors.values())
    evidence_status = "SKIPPED_NO_CREDENTIALS" if all_skipped else "REAL_SYSTEM_TESTED"
    return (
        {
            "mode": "live",
            "evidence_status": evidence_status,
            "vendors": vendors,
        },
        had_error,
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Replay or capture vendor connectors (ServiceNow, Dynatrace, OpManager, SDP)."
    )
    parser.add_argument(
        "--mode",
        choices=("mock", "live"),
        default="mock",
        help="Execution mode: 'mock' (offline local servers) or 'live' (env-var sandboxes).",
    )
    parser.add_argument(
        "--capture-dir",
        type=Path,
        default=None,
        help="Optional directory to write raw vendor JSON captures for sanitization.",
    )
    args = parser.parse_args(argv)

    if args.mode == "mock":
        summary = asyncio.run(run_mock_mode(capture_dir=args.capture_dir))
        print(json.dumps(summary, indent=2))
        return 0

    summary, had_error = asyncio.run(run_live_mode(capture_dir=args.capture_dir))
    print(json.dumps(summary, indent=2))
    return 1 if had_error else 0


if __name__ == "__main__":
    raise SystemExit(main())

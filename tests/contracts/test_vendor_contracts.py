"""Offline vendor contract drift and fixture secret-hygiene gate (CONN-14)."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from uuid import UUID

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from connectors.dynatrace.mapper import map_dynatrace_entity
from connectors.manageengine.mapper import map_opmanager_device
from connectors.servicenow.mapper import map_cmdb_ci
from scripts.sanitize_fixture import check_fixtures, sanitize_value

VENDORS_DIR = REPO_ROOT / "tests" / "contracts" / "fixtures" / "v1" / "vendors"
TENANT_ID = UUID("11111111-1111-4111-8111-111111111111")

EXPECTED_VENDOR_FIXTURES = (
    "arista_eapi/interfaces.json",
    "cisco_nxapi/interfaces.json",
    "dynatrace/entities.json",
    "manageengine_opmanager/devices.json",
    "ontap/volumes.json",
    "redfish/volumes.json",
    "servicenow/cmdb_ci.json",
)


def test_vendor_fixtures_present_and_sanitized() -> None:
    for rel in EXPECTED_VENDOR_FIXTURES:
        assert (VENDORS_DIR / rel).is_file(), f"Missing vendor fixture: {rel}"

    violations = check_fixtures(VENDORS_DIR)
    assert violations == [], f"Fixture hygiene violations found: {violations}"


def test_sanitizer_redacts_secrets_ips_and_hosts() -> None:
    dirty = {
        "authtoken": "super-secret-token",
        "serial_number": "SN12345678",
        "hostname": "prod-db-01.internal.corp",
        "ip_address": "10.24.8.15",
        "ipv6": "fd00::12",
    }
    cleaned = sanitize_value(dirty)
    assert cleaned["authtoken"] == "REDACTED"
    assert cleaned["serial_number"] == "REDACTED"
    assert cleaned["hostname"].endswith(".example.invalid")
    assert cleaned["ip_address"].startswith("198.51.100.")
    assert cleaned["ipv6"].startswith("2001:db8::")
    assert check_fixtures_dict_ok(cleaned) == []


def check_fixtures_dict_ok(payload: dict[str, object]) -> list[str]:
    from scripts.sanitize_fixture import find_hygiene_violations

    return find_hygiene_violations(payload)


def test_servicenow_cmdb_ci_contract_replay() -> None:
    data = json.loads((VENDORS_DIR / "servicenow" / "cmdb_ci.json").read_text(encoding="utf-8"))
    records = data["result"]
    entities = [map_cmdb_ci(TENANT_ID, rec) for rec in records]
    assert len(entities) == 2

    assert entities[0].source_system == "servicenow"
    assert entities[0].external_id == "servicenow:a1b2c3d4e5f600010002000300040001"
    assert entities[0].entity_type == "cmdb_ci"
    assert entities[0].attributes["host.name"] == "sanitized-host-1.example.invalid"
    assert entities[0].attributes["net.host.ip"] == "198.51.100.31"

    assert entities[1].external_id == "servicenow:a1b2c3d4e5f600010002000300040002"
    assert entities[1].attributes["net.host.ip"] == "2001:db8::32"


def test_dynatrace_entities_contract_replay() -> None:
    data = json.loads((VENDORS_DIR / "dynatrace" / "entities.json").read_text(encoding="utf-8"))
    records = data["entities"]
    entities = [map_dynatrace_entity(TENANT_ID, rec) for rec in records]
    assert len(entities) == 2

    assert entities[0].source_system == "dynatrace"
    assert entities[0].external_id == "dynatrace:HOST-0000000000000001"
    assert entities[0].entity_type == "host"
    assert entities[0].attributes["host.name"] == "sanitized-host-1.example.invalid"
    assert entities[0].attributes["net.host.ip"] == "198.51.100.41"

    assert entities[1].external_id == "dynatrace:SERVICE-0000000000000002"
    assert entities[1].entity_type == "service"
    assert entities[1].attributes["service.name"] == "orders-api"


def test_manageengine_opmanager_contract_replay() -> None:
    data = json.loads(
        (VENDORS_DIR / "manageengine_opmanager" / "devices.json").read_text(encoding="utf-8")
    )
    records = data["devices"]
    entities = [map_opmanager_device(TENANT_ID, rec) for rec in records]
    assert len(entities) == 2

    assert entities[0].source_system == "manageengine"
    assert entities[0].external_id == "manageengine:sanitized-host-1.example.invalid"
    assert entities[0].entity_type == "host"
    assert entities[0].attributes["host.name"] == "sanitized-host-1.example.invalid"
    assert entities[0].attributes["net.host.ip"] == "198.51.100.51"

    assert entities[1].external_id == "manageengine:sanitized-host-2.example.invalid"
    assert entities[1].entity_type == "network_device"
    assert entities[1].attributes["net.host.ip"] == "198.51.100.52"


def test_optional_manageengine_sdp_contract_if_present() -> None:
    sdp_fixture = VENDORS_DIR / "manageengine_sdp" / "assets.json"
    sdp_mapper_path = REPO_ROOT / "connectors" / "manageengine" / "sdp_mapper.py"
    if not (sdp_fixture.is_file() and sdp_mapper_path.is_file()):
        return
    assert check_fixtures(sdp_fixture) == []

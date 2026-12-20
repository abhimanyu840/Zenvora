"""Unit and CLI tests for scripts/import-oneview.py (ST-19)."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
IMPORT_CLI = REPO_ROOT / "scripts" / "import-oneview.py"
TENANT_ID = "11111111-2222-3333-4444-555555555555"


def _run_cli(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(IMPORT_CLI), *args],
        capture_output=True,
        text=True,
        check=False,
    )


def _write_json(tmp_path: Path, payload: object, name: str = "devices.json") -> Path:
    target = tmp_path / name
    target.write_text(json.dumps(payload), encoding="utf-8")
    return target


def test_valid_oneview_import_normalizes_sites_and_sources(tmp_path: Path) -> None:
    payload = {
        "sites": [
            {"name": "sify", "region": "ap-south-1", "description": "Chennai DC"},
            {"name": "CDVL", "region": "ap-south-2"},
        ],
        "devices": [
            {
                "id": "VSP-G1000-01",
                "name": "VSP-G1000-01",
                "site": "sify",
                "url": "https://cm-sify.corp.local:23451",
                "auth_type": "session_login",
            },
            {
                "id": "vsp-5500-02",
                "name": "VSP-5500-02",
                "site": "BCP",
                "url": "https://cm-bcp.corp.local:23451",
            },
        ],
    }
    in_file = _write_json(tmp_path, payload)

    res = _run_cli("--input", str(in_file), "--tenant-id", TENANT_ID)
    assert res.returncode == 0, f"stderr:\n{res.stderr}"

    data = json.loads(res.stdout)
    assert data["dry_run"] is True
    assert data["errors"] == []

    site_names = {s["name"] for s in data["sites"]}
    assert site_names == {"SIFY", "CDVL", "BCP"}

    assert len(data["sources"]) == 2
    sify_src = next(s for s in data["sources"] if s["site"] == "SIFY")
    assert sify_src["tenant_id"] == TENANT_ID
    assert sify_src["pack_id"] == "hitachi-configuration-manager"
    assert sify_src["tls_mode"] == "verify"
    assert sify_src["secret_ref"] == "storage/sify/vsp-g1000-01"
    assert not sify_src["secret_ref"].startswith("tenants/")

    bcp_src = next(s for s in data["sources"] if s["site"] == "BCP")
    assert bcp_src["secret_ref"] == "storage/bcp/vsp-5500-02"


def test_plaintext_secrets_never_appear_in_output(tmp_path: Path) -> None:
    secret_values = [
        "SuperSecretPassword_991!",
        "tok_live_never_leak_this",
        "apikey_abc_xyz_987",
        "client_sec_do_not_emit",
        "embedded_url_pass_42",
    ]
    payload = {
        "devices": [
            {
                "id": "vsp-01",
                "site": "SIFY",
                "url": f"https://svc_user:{secret_values[4]}@cm-sify.corp.local:23451",
                "password": secret_values[0],
                "token": secret_values[1],
                "api_key": secret_values[2],
                "credentials": {"client_secret": secret_values[3]},
                "tags": {"passwd": secret_values[0], "env": "prod"},
            }
        ]
    }
    in_file = _write_json(tmp_path, payload)
    out_file = tmp_path / "out.json"

    res = _run_cli(
        "--input",
        str(in_file),
        "--tenant-id",
        TENANT_ID,
        "--output",
        str(out_file),
        "--no-dry-run",
    )
    assert res.returncode == 0, f"stderr:\n{res.stderr}"

    written = out_file.read_text(encoding="utf-8")
    combined_output = res.stdout + res.stderr + written
    for secret in secret_values:
        assert secret not in combined_output

    data = json.loads(written)
    assert data["sources"][0]["endpoint_url"] == "https://cm-sify.corp.local:23451"
    assert data["sources"][0]["secret_ref"] == "storage/sify/vsp-01"
    assert data["sources"][0]["tags"] == {"env": "prod", "imported_from": "oneview"}
    assert any("stripped plaintext secret key" in w for w in data["warnings"])
    assert any("stripped embedded credentials" in w for w in data["warnings"])


def test_verify_false_upgrades_to_tls_verify_with_warning(tmp_path: Path) -> None:
    payload = [
        {
            "id": "arr-1",
            "site": "CDVL",
            "url": "https://cm-cdvl.corp.local:23451",
            "verify": False,
        },
        {
            "id": "arr-2",
            "site": "BCP",
            "url": "https://cm-bcp.corp.local:23451",
            "insecure": True,
        },
    ]
    in_file = _write_json(tmp_path, payload)

    res = _run_cli("--input", str(in_file), "--tenant-id", TENANT_ID)
    assert res.returncode == 0, f"stderr:\n{res.stderr}"

    data = json.loads(res.stdout)
    assert all(s["tls_mode"] == "verify" for s in data["sources"])
    upgrade_warnings = [w for w in data["warnings"] if "tls_mode='verify'" in w]
    assert len(upgrade_warnings) == 2
    assert "tls_mode='verify'" in res.stderr


def test_rejects_duplicate_site_external_id_invalid_scheme_and_missing_site(
    tmp_path: Path,
) -> None:
    payload = {
        "devices": [
            {
                "id": "dup-1",
                "site": "SIFY",
                "url": "https://cm-1.corp.local:23451",
            },
            {
                "id": "dup-1",
                "site": "sify",
                "url": "https://cm-1b.corp.local:23451",
            },
            {
                "id": "bad-url",
                "site": "CDVL",
                "url": "ftp://cm-2.corp.local/api",
            },
            {
                "id": "no-site",
                "url": "https://cm-3.corp.local:23451",
            },
        ]
    }
    in_file = _write_json(tmp_path, payload)
    out_file = tmp_path / "should-not-exist.json"

    res = _run_cli(
        "--input",
        str(in_file),
        "--tenant-id",
        TENANT_ID,
        "--output",
        str(out_file),
        "--no-dry-run",
    )
    assert res.returncode == 1
    assert "duplicate" in res.stderr
    assert "invalid URL scheme" in res.stderr
    assert "missing required 'site'" in res.stderr
    assert not out_file.exists()


def test_dry_run_default_does_not_write_output_file(tmp_path: Path) -> None:
    payload = {
        "SIFY": [
            {
                "id": "vsp-sify-01",
                "url": "https://cm-sify.corp.local:23451",
            }
        ]
    }
    in_file = _write_json(tmp_path, payload)
    out_file = tmp_path / "normalized.json"

    res = _run_cli(
        "--input",
        str(in_file),
        "--tenant-id",
        TENANT_ID,
        "--output",
        str(out_file),
    )
    assert res.returncode == 0, f"stderr:\n{res.stderr}"
    assert not out_file.exists()

    data = json.loads(res.stdout)
    assert data["dry_run"] is True
    assert data["sources"][0]["secret_ref"] == "storage/sify/vsp-sify-01"

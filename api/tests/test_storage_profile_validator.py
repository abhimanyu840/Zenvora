"""Unit and CLI tests for scripts/validate-storage-profile.py (ST-03)."""

from __future__ import annotations

import copy
import json
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
VALIDATOR = REPO_ROOT / "scripts" / "validate-storage-profile.py"
SAMPLES_DIR = REPO_ROOT / "storage" / "profiles" / "samples"
HITACHI_SAMPLE = SAMPLES_DIR / "hitachi-configuration-manager.yaml"
POWERSTORE_SAMPLE = SAMPLES_DIR / "dell-powerstore.yaml"


def _run_cli(*paths: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(VALIDATOR), *(str(p) for p in paths)],
        capture_output=True,
        text=True,
        check=False,
    )


def _load_hitachi() -> dict:
    return yaml.safe_load(HITACHI_SAMPLE.read_text(encoding="utf-8"))


def _write_temp_profile(tmp_path: Path, data: dict, name: str = "profile.json") -> Path:
    target = tmp_path / name
    target.write_text(json.dumps(data), encoding="utf-8")
    return target


def test_sample_profiles_pass_cli() -> None:
    res = _run_cli(HITACHI_SAMPLE, POWERSTORE_SAMPLE)
    assert res.returncode == 0, f"stderr:\n{res.stderr}\nstdout:\n{res.stdout}"
    assert "OK:" in res.stdout
    assert HITACHI_SAMPLE.name in res.stdout
    assert POWERSTORE_SAMPLE.name in res.stdout


def test_rejects_missing_allowlist(tmp_path: Path) -> None:
    profile = _load_hitachi()
    profile.pop("allowlist")
    path = _write_temp_profile(tmp_path, profile)

    res = _run_cli(path)
    assert res.returncode == 1
    assert "allowlist" in res.stderr


def test_rejects_unlisted_pipeline_operation(tmp_path: Path) -> None:
    profile = _load_hitachi()
    profile["pipeline"].append(
        {
            "id": "sneaky_call",
            "type": "request",
            "request": {
                "method": "GET",
                "path": "/ConfigurationManager/v1/objects/storages/{storage_device_id}/secrets",
            },
        }
    )
    path = _write_temp_profile(tmp_path, profile)

    res = _run_cli(path)
    assert res.returncode == 1
    assert "not permitted by allowlist" in res.stderr


def test_rejects_post_without_reads_true(tmp_path: Path) -> None:
    profile = yaml.safe_load(POWERSTORE_SAMPLE.read_text(encoding="utf-8"))
    for entry in profile["allowlist"]:
        if entry["method"] == "POST":
            entry.pop("reads")
    path = _write_temp_profile(tmp_path, profile)

    res = _run_cli(path)
    assert res.returncode == 1
    assert "reads" in res.stderr


@pytest.mark.parametrize(
    "field,value",
    [
        ("max_calls", 5001),
        ("max_seconds", 301),
        ("max_fanout", 129),
        ("max_pages", 101),
        ("max_bytes", 16_777_217),
    ],
)
def test_rejects_excessive_budgets(tmp_path: Path, field: str, value: int) -> None:
    profile = _load_hitachi()
    profile["budgets"][field] = value
    path = _write_temp_profile(tmp_path, profile)

    res = _run_cli(path)
    assert res.returncode == 1
    assert f"budgets.{field}" in res.stderr


def test_rejects_unknown_step_type(tmp_path: Path) -> None:
    profile = copy.deepcopy(_load_hitachi())
    profile["pipeline"].append({"id": "bad_step", "type": "shell_exec"})
    path = _write_temp_profile(tmp_path, profile)

    res = _run_cli(path)
    assert res.returncode == 1
    assert "unknown step type" in res.stderr


def test_rejects_invalid_session_login_method(tmp_path: Path) -> None:
    profile = _load_hitachi()
    profile["auth"]["login"]["method"] = "DELETE"
    path = _write_temp_profile(tmp_path, profile)

    res = _run_cli(path)
    assert res.returncode == 1
    assert "auth.login.method" in res.stderr

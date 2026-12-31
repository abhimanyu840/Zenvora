"""Conformance and security tests for .znv v1 schema, validator, signing, and CLI (HR-D2, HR-D3)."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import jsonschema
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from app.dashboard_query import (
    MAX_QUERIES_PER_WIDGET,
    MAX_SERIES_PER_CHART,
    MAX_WIDGETS_PER_DASHBOARD,
)
from app.services.znv_format import (
    PINNED_PUBLIC_KEYS,
    ZnvValidationError,
    compute_sha256,
    format_znv_json,
    sign_znv_document,
    validate_znv_document,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
SCHEMA_PATH = REPO_ROOT / "contracts" / "v1" / "znv-dashboard.v1.schema.json"
FIXTURES_DIR = REPO_ROOT / "tests" / "contracts" / "fixtures" / "v1" / "znv"
CLI_PATH = REPO_ROOT / "scripts" / "znv"


def _load_schema_validator() -> jsonschema.Draft202012Validator:
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    jsonschema.Draft202012Validator.check_schema(schema)
    return jsonschema.Draft202012Validator(schema)


def _generate_ed25519_keypair() -> tuple[bytes, bytes]:
    priv = Ed25519PrivateKey.generate()
    priv_pem = priv.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
    pub_raw = priv.public_key().public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )
    return priv_pem, pub_raw


def test_runtime_validator_imports_dashboard_query_limits() -> None:
    assert (MAX_WIDGETS_PER_DASHBOARD, MAX_QUERIES_PER_WIDGET, MAX_SERIES_PER_CHART) == (24, 4, 20)
    assert PINNED_PUBLIC_KEYS == {}


def test_schema_has_canonical_13_widget_types() -> None:
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    widget_enum = schema["$defs"]["widget"]["properties"]["type"]["enum"]
    assert widget_enum == [
        "chart",
        "table",
        "number",
        "health_list",
        "problem_list",
        "text",
        "gauge",
        "bar_gauge",
        "alerts_list",
        "logs_panel",
        "slo_panel",
        "heatmap",
        "status_grid",
    ]


@pytest.mark.parametrize("name", ["valid_minimal.znv", "valid_with_x_meta.znv"])
def test_valid_fixtures_pass_pydantic_and_jsonschema(name: str) -> None:
    raw = (FIXTURES_DIR / name).read_bytes()
    result = validate_znv_document(raw)
    assert result.origin == "imported"
    assert result.signature_status == "unsigned"
    assert result.dashboard.znv == "1"

    validator = _load_schema_validator()
    validator.validate(json.loads(raw.decode("utf-8")))


@pytest.mark.parametrize(
    ("name", "expected_code"),
    [
        ("invalid_oversized.znv", "payload_too_large"),
        ("invalid_deep_nesting.znv", "max_depth_exceeded"),
        ("invalid_duplicate_keys.znv", "duplicate_key"),
        ("invalid_unknown_field.znv", "schema_validation_failed"),
        ("invalid_version.znv", "schema_validation_failed"),
        ("invalid_tampered_hash.znv", "integrity_hash_mismatch"),
        ("invalid_xss_text.znv", "unsafe_html"),
        ("invalid_catastrophic_regex.znv", "schema_validation_failed"),
        ("invalid_secret_leak.znv", "secret_detected"),
        ("invalid_25_widgets.znv", "schema_validation_failed"),
    ],
)
def test_invalid_fixtures_rejected_by_runtime_validator(name: str, expected_code: str) -> None:
    raw = (FIXTURES_DIR / name).read_bytes()
    with pytest.raises(ZnvValidationError) as exc_info:
        validate_znv_document(raw)
    assert exc_info.value.code == expected_code


@pytest.mark.parametrize(
    "name",
    ["invalid_unknown_field.znv", "invalid_version.znv", "invalid_25_widgets.znv"],
)
def test_schema_rejects_structural_invalid_fixtures(name: str) -> None:
    validator = _load_schema_validator()
    doc = json.loads((FIXTURES_DIR / name).read_text(encoding="utf-8"))
    with pytest.raises(jsonschema.ValidationError):
        validator.validate(doc)


def test_bad_signature_fixture_unsigned_without_key_and_rejected_with_pinned_key() -> None:
    raw = (FIXTURES_DIR / "invalid_bad_signature.znv").read_bytes()
    # Unknown key_id with empty PINNED_PUBLIC_KEYS -> unsigned (never falsely "verified")
    result = validate_znv_document(raw, public_keys={})
    assert result.signature_status == "unsigned"

    # When key_id is pinned, invalid base64 / signature must be rejected
    _, pub_raw = _generate_ed25519_keypair()
    with pytest.raises(ZnvValidationError) as exc_info:
        validate_znv_document(raw, public_keys={"test-key-1": pub_raw})
    assert exc_info.value.code == "invalid_signature"


def test_ed25519_sign_and_verify_roundtrip() -> None:
    priv_pem, pub_raw = _generate_ed25519_keypair()
    doc = json.loads((FIXTURES_DIR / "valid_minimal.znv").read_text(encoding="utf-8"))
    signed = sign_znv_document(doc, priv_pem, key_id="release-key-2026")
    raw = format_znv_json(signed, update_hash=False).encode("utf-8")

    verified = validate_znv_document(raw, public_keys={"release-key-2026": pub_raw})
    assert verified.signature_status == "verified"

    unsigned = validate_znv_document(raw, public_keys={})
    assert unsigned.signature_status == "unsigned"

    # Tamper payload after signing -> hash mismatch caught first
    tampered = dict(signed)
    tampered["title"] = "Tampered Title"
    with pytest.raises(ZnvValidationError) as exc_info:
        validate_znv_document(
            format_znv_json(tampered, update_hash=False).encode("utf-8"),
            public_keys={"release-key-2026": pub_raw},
        )
    assert exc_info.value.code == "integrity_hash_mismatch"

    # Recompute hash only -> signature mismatch must be rejected
    with pytest.raises(ZnvValidationError) as exc_info:
        validate_znv_document(
            format_znv_json(tampered, update_hash=True).encode("utf-8"),
            public_keys={"release-key-2026": pub_raw},
        )
    assert exc_info.value.code == "invalid_signature"


def test_reserved_builtin_id_rejected_on_untrusted_import() -> None:
    doc = json.loads((FIXTURES_DIR / "valid_minimal.znv").read_text(encoding="utf-8"))
    doc["id"] = "zenvora.builtin.storage-capacity"
    doc["integrity"]["sha256"] = compute_sha256(doc)
    raw = format_znv_json(doc).encode("utf-8")

    with pytest.raises(ZnvValidationError) as exc_info:
        validate_znv_document(raw, allow_builtin_id=False)
    assert exc_info.value.code == "reserved_builtin_id"

    result = validate_znv_document(raw, allow_builtin_id=True, origin="builtin")
    assert result.origin == "builtin"


def test_non_nfc_unicode_and_control_chars_rejected() -> None:
    doc = json.loads((FIXTURES_DIR / "valid_minimal.znv").read_text(encoding="utf-8"))
    doc["title"] = "Cafe\u0301"  # NFD instead of NFC
    doc["integrity"]["sha256"] = compute_sha256(doc)
    with pytest.raises(ZnvValidationError) as exc_info:
        validate_znv_document(format_znv_json(doc).encode("utf-8"))
    assert exc_info.value.code == "unicode_not_nfc"

    doc["title"] = "Bad\x00Title"
    doc["integrity"]["sha256"] = compute_sha256(doc)
    with pytest.raises(ZnvValidationError) as exc_info:
        validate_znv_document(format_znv_json(doc).encode("utf-8"))
    assert exc_info.value.code == "control_character"


def test_znv_cli_validate_fmt_and_sign(tmp_path: Path) -> None:
    target = tmp_path / "dash.znv"
    target.write_bytes((FIXTURES_DIR / "valid_minimal.znv").read_bytes())

    # validate passes
    res = subprocess.run(
        [sys.executable, str(CLI_PATH), "validate", str(target)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert res.returncode == 0, res.stderr
    assert "OK " in res.stdout

    # tamper and run fmt --update-hash
    doc = json.loads(target.read_text(encoding="utf-8"))
    doc["title"] = "Updated Title"
    target.write_text(json.dumps(doc), encoding="utf-8")

    res_fmt = subprocess.run(
        [sys.executable, str(CLI_PATH), "fmt", "--update-hash", str(target)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert res_fmt.returncode == 0, res_fmt.stderr

    # sign with ephemeral key
    priv_pem, pub_raw = _generate_ed25519_keypair()
    key_file = tmp_path / "priv.pem"
    key_file.write_bytes(priv_pem)
    res_sign = subprocess.run(
        [
            sys.executable,
            str(CLI_PATH),
            "sign",
            "--key",
            str(key_file),
            "--key-id",
            "cli-key-1",
            str(target),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert res_sign.returncode == 0, res_sign.stderr
    verified = validate_znv_document(target.read_bytes(), public_keys={"cli-key-1": pub_raw})
    assert verified.signature_status == "verified"

    # Built-in ID rejected by fmt without --allow-builtin-id
    doc["id"] = "zenvora.builtin.test-cli"
    builtin_file = tmp_path / "builtin.znv"
    builtin_file.write_text(json.dumps(doc), encoding="utf-8")
    res_denied = subprocess.run(
        [sys.executable, str(CLI_PATH), "fmt", "--update-hash", str(builtin_file)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert res_denied.returncode != 0
    assert "reserved_builtin_id" in res_denied.stderr

    res_allowed = subprocess.run(
        [
            sys.executable,
            str(CLI_PATH),
            "fmt",
            "--allow-builtin-id",
            "--update-hash",
            str(builtin_file),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert res_allowed.returncode == 0, res_allowed.stderr


def test_expanded_secret_and_xss_patterns_rejected() -> None:
    base = json.loads((FIXTURES_DIR / "valid_minimal.znv").read_text(encoding="utf-8"))
    for leak in (
        "AKIAIOSFODNN7EXAMPLE",
        "ghp_123456789012345678901234567890",
        "xoxb-1234567890-abcdef",
        "https://user:pass123@example.com/hook",
    ):
        doc = json.loads(json.dumps(base))
        doc["description"] = f"leak {leak}"
        doc["integrity"]["sha256"] = compute_sha256(doc)
        with pytest.raises(ZnvValidationError) as exc_info:
            validate_znv_document(format_znv_json(doc).encode("utf-8"))
        assert exc_info.value.code == "secret_detected"

    for payload in (
        "<img onpointerover=alert(1)>",
        "javascript&#58;alert(1)",
        "javascript&#x3a;alert(1)",
    ):
        doc = json.loads(json.dumps(base))
        doc["description"] = payload
        doc["integrity"]["sha256"] = compute_sha256(doc)
        with pytest.raises(ZnvValidationError) as exc_info:
            validate_znv_document(format_znv_json(doc).encode("utf-8"))
        assert exc_info.value.code == "unsafe_html"


def test_deep_json_recursion_error_handled(monkeypatch: pytest.MonkeyPatch) -> None:
    deep = '{"a":' + ("[" * 2000) + "0" + ("]" * 2000) + "}"
    with pytest.raises(ZnvValidationError) as exc_info:
        validate_znv_document(deep.encode("utf-8"))
    assert exc_info.value.code == "max_depth_exceeded"

    def _boom(*_args: object, **_kwargs: object) -> object:
        raise RecursionError("maximum recursion depth exceeded")

    monkeypatch.setattr("app.services.znv_format.json.loads", _boom)
    with pytest.raises(ZnvValidationError) as exc_info2:
        validate_znv_document(b"{}")
    assert exc_info2.value.code == "max_depth_exceeded"


def test_widget_formula_rejects_four_base_queries() -> None:
    doc = json.loads((FIXTURES_DIR / "valid_minimal.znv").read_text(encoding="utf-8"))
    doc["widgets"][0]["queries"] = [
        {"id": "A", "metric": "m1"},
        {"id": "B", "metric": "m2"},
        {"id": "C", "metric": "m3"},
        {"id": "D", "metric": "m4"},
    ]
    doc["widgets"][0]["formula"] = "A + B"
    doc["integrity"]["sha256"] = compute_sha256(doc)
    with pytest.raises(ZnvValidationError) as exc_info:
        validate_znv_document(format_znv_json(doc).encode("utf-8"))
    assert exc_info.value.code == "schema_validation_failed"

"""Unit tests for ST-24 bulk CSV storage source parser and validator."""

from __future__ import annotations

from app.storage_csv_import import (
    MAX_CSV_BYTES,
    MAX_CSV_ROWS,
    parse_and_validate_storage_csv,
)


def test_valid_multi_row_csv() -> None:
    csv_text = (
        "name,site,pack_id,endpoint_url,auth_type,secret_ref,source_level,tls_mode,"
        "allow_private,inventory_interval_sec,capacity_interval_sec,perf_enabled\n"
        "vsp-5600-01,dc-east,hitachi-configuration-manager,https://vsp-01.dc.local/ConfigurationManager,"
        "session_login,vault://kv/storage/vsp-01,array,verify,true,900,300,false\n"
        "aff-a400-01,dc-west,netapp-ontap,https://ontap-01.dc.local,basic,"
        "env:ZENVORA_ONTAP_CREDS,manager,custom_ca,false,600,180,true\n"
    )
    result = parse_and_validate_storage_csv(csv_text)

    assert result.total_rows == 2
    assert result.errors == []
    assert len(result.valid_rows) == 2

    first = result.valid_rows[0]
    assert first.row == 1
    assert first.name == "vsp-5600-01"
    assert first.site == "dc-east"
    assert first.pack_id == "hitachi-configuration-manager"
    assert first.auth_type == "session_login"
    assert first.secret_ref == "vault://kv/storage/vsp-01"
    assert first.source_level == "array"
    assert first.tls_mode == "verify"
    assert first.allow_private is True
    assert first.inventory_interval_sec == 900
    assert first.capacity_interval_sec == 300
    assert first.perf_enabled is False

    second = result.valid_rows[1]
    assert second.row == 2
    assert second.pack_id == "netapp-ontap"
    assert second.source_level == "manager"
    assert second.tls_mode == "custom_ca"
    assert second.allow_private is False
    assert second.inventory_interval_sec == 600
    assert second.capacity_interval_sec == 180
    assert second.perf_enabled is True


def test_plaintext_secret_columns_rejected_without_echoing_values() -> None:
    secret_value = "SuperSecretPlaintext999!"
    csv_text = (
        "name,site,pack_id,endpoint_url,auth_type,secret_ref,Password\n"
        f"arr-01,dc-1,netapp-ontap,https://arr-01.local,basic,vault://kv/s1,{secret_value}\n"
    )
    result = parse_and_validate_storage_csv(csv_text)

    assert result.valid_rows == []
    assert len(result.errors) == 1
    err = result.errors[0]
    assert err.row == 0
    assert err.field == "password"
    assert secret_value not in err.error


def test_embedded_url_userinfo_rejected_per_row() -> None:
    csv_text = (
        "name,site,pack_id,endpoint_url,auth_type,secret_ref\n"
        "arr-ok,dc-1,netapp-ontap,https://arr-ok.local,basic,vault://kv/ok\n"
        "arr-bad,dc-1,netapp-ontap,https://admin:hunter2@array.local,basic,vault://kv/bad\n"
    )
    result = parse_and_validate_storage_csv(csv_text)

    assert result.total_rows == 2
    assert len(result.valid_rows) == 1
    assert result.valid_rows[0].name == "arr-ok"
    assert len(result.errors) == 1
    err = result.errors[0]
    assert err.row == 2
    assert err.field == "endpoint_url"
    assert "userinfo" in err.error.lower()
    assert "hunter2" not in err.error


def test_row_validation_errors_and_duplicates() -> None:
    csv_text = (
        "name,site,pack_id,endpoint_url,auth_type,secret_ref,tls_mode\n"
        "arr-1,dc-1,hitachi-configuration-manager,https://arr1.local,session_login,vault://kv/1,insecure_expiring\n"
        "arr-2,dc-1,netapp-ontap,https://arr2.local,session_login,,verify\n"
        "arr-3,dc-1,netapp-ontap,https://arr3.local,kerberos,vault://kv/3,verify\n"
        "arr-4,DC-1,netapp-ontap,https://arr4.local,basic,vault://kv/4,verify\n"
        "arr-4,dc-1,netapp-ontap,https://arr4b.local,basic,vault://kv/4b,verify\n"
        "arr-existing,dc-1,netapp-ontap,https://arr5.local,basic,vault://kv/5,verify\n"
    )
    result = parse_and_validate_storage_csv(
        csv_text,
        existing_keys={("DC-1", "ARR-EXISTING")},
    )

    assert result.total_rows == 6
    assert len(result.valid_rows) == 1
    assert result.valid_rows[0].row == 4
    assert result.valid_rows[0].name == "arr-4"

    errors_by_row = {(e.row, e.field): e.error for e in result.errors}
    assert (1, "tls_mode") in errors_by_row
    assert (2, "secret_ref") in errors_by_row
    assert (3, "auth_type") in errors_by_row
    assert (5, "name") in errors_by_row
    assert "in csv" in errors_by_row[(5, "name")].lower()
    assert (6, "name") in errors_by_row
    assert "already exists" in errors_by_row[(6, "name")].lower()


def test_auth_type_none_allows_empty_secret_ref() -> None:
    csv_text = (
        "name,site,pack_id,endpoint_url,auth_type,secret_ref\n"
        "lab-array,dc-lab,netapp-ontap,https://lab-array.local,none,\n"
    )
    result = parse_and_validate_storage_csv(csv_text)

    assert result.errors == []
    assert len(result.valid_rows) == 1
    assert result.valid_rows[0].auth_type == "none"
    assert result.valid_rows[0].secret_ref == ""


def test_missing_required_headers_rejected() -> None:
    csv_text = "name,site,pack_id\narr-1,dc-1,netapp-ontap\n"
    result = parse_and_validate_storage_csv(csv_text)

    assert result.valid_rows == []
    assert [e.field for e in result.errors] == ["endpoint_url", "auth_type", "secret_ref"]
    assert all(e.row == 0 for e in result.errors)


def test_row_count_limit_rejected_cleanly() -> None:
    header = "name,site,pack_id,endpoint_url,auth_type,secret_ref\n"
    rows = "".join(
        f"arr-{i},dc-1,netapp-ontap,https://arr-{i}.local,basic,vault://kv/s{i}\n"
        for i in range(MAX_CSV_ROWS + 1)
    )
    result = parse_and_validate_storage_csv(header + rows)

    assert result.valid_rows == []
    assert result.total_rows == MAX_CSV_ROWS + 1
    assert len(result.errors) == 1
    assert result.errors[0].row == 0
    assert result.errors[0].field == "csv"


def test_byte_size_limit_rejected_cleanly() -> None:
    oversized = "a" * (MAX_CSV_BYTES + 1)
    result = parse_and_validate_storage_csv(oversized)

    assert result.valid_rows == []
    assert len(result.errors) == 1
    assert result.errors[0].row == 0
    assert result.errors[0].field == "csv"

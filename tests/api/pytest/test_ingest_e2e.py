"""Phase 2: Functional End-to-End API & Ingestion Pipeline Tests."""

from __future__ import annotations

import base64
import json
import struct
import time
import uuid
from datetime import UTC, datetime

import httpx
import jwt
import psycopg
import pytest

from conftest import mint_oidc_jwt, unique_suffix


def _varint(val: int) -> bytes:
    out = bytearray()
    while True:
        b = val & 0x7F
        val >>= 7
        if val:
            out.append(b | 0x80)
        else:
            out.append(b)
            break
    return bytes(out)


def _snappy_uncompressed(data: bytes) -> bytes:
    """Valid Snappy block using uncompressed literal chunks (no external C dep)."""
    out = bytearray(_varint(len(data)))
    offset = 0
    while offset < len(data):
        chunk = data[offset : offset + 64]
        offset += len(chunk)
        n = len(chunk) - 1
        if n < 60:
            out.append(n << 2)
        else:
            out.append(60 << 2)
            out.append(n)
        out.extend(chunk)
    return bytes(out)


def _prom_write_request(metric_name: str, host_id: str, value: float, ts_ms: int) -> bytes:
    """Encode minimal Prometheus remote-write WriteRequest protobuf + Snappy."""
    def lp(name: str, val: str) -> bytes:
        b1 = name.encode("utf-8")
        b2 = val.encode("utf-8")
        return b"\x0a" + _varint(len(b1)) + b1 + b"\x12" + _varint(len(b2)) + b2

    def sample(v: float, t: int) -> bytes:
        return b"\x09" + struct.pack("<d", v) + b"\x10" + _varint(t)

    labels = [lp("__name__", metric_name), lp("host_id", host_id)]
    ts_msg = bytearray()
    for lb in labels:
        ts_msg.extend(b"\x0a" + _varint(len(lb)) + lb)
    sm = sample(value, ts_ms)
    ts_msg.extend(b"\x12" + _varint(len(sm)) + sm)
    wr = b"\x0a" + _varint(len(ts_msg)) + bytes(ts_msg)
    return _snappy_uncompressed(wr)


def test_oidc_jwt_lifecycle_and_negatives(
    http_client: httpx.Client,
    api_base_url: str,
    oidc_private_pem: bytes,
    tenant_a_id: str,
) -> None:
    # 1. Valid OIDC RS256 token succeeds
    valid_jwt = mint_oidc_jwt(oidc_private_pem, tenant_id=tenant_a_id, role="viewer")
    r = http_client.get(
        f"{api_base_url}/api/v1/hosts",
        headers={"Authorization": f"Bearer {valid_jwt}"},
    )
    assert r.status_code == 200, r.text
    assert r.json()["tenant_id"] == tenant_a_id

    # 2. Expired token -> 401
    expired_jwt = mint_oidc_jwt(
        oidc_private_pem, tenant_id=tenant_a_id, role="viewer", exp_delta_seconds=-120
    )
    assert (
        http_client.get(
            f"{api_base_url}/api/v1/hosts",
            headers={"Authorization": f"Bearer {expired_jwt}"},
        ).status_code
        == 401
    )

    # 3. Wrong audience -> 401
    wrong_aud = mint_oidc_jwt(
        oidc_private_pem, tenant_id=tenant_a_id, role="viewer", audience="wrong-aud"
    )
    assert (
        http_client.get(
            f"{api_base_url}/api/v1/hosts",
            headers={"Authorization": f"Bearer {wrong_aud}"},
        ).status_code
        == 401
    )

    # 4. Wrong issuer -> 401
    wrong_iss = mint_oidc_jwt(
        oidc_private_pem, tenant_id=tenant_a_id, role="viewer", issuer="https://evil.local"
    )
    assert (
        http_client.get(
            f"{api_base_url}/api/v1/hosts",
            headers={"Authorization": f"Bearer {wrong_iss}"},
        ).status_code
        == 401
    )

    # 5. Missing exp -> 401
    no_exp = mint_oidc_jwt(
        oidc_private_pem, tenant_id=tenant_a_id, role="viewer", include_exp=False
    )
    assert (
        http_client.get(
            f"{api_base_url}/api/v1/hosts",
            headers={"Authorization": f"Bearer {no_exp}"},
        ).status_code
        == 401
    )

    # 6. alg=none -> 401
    header_b64 = base64.urlsafe_b64encode(b'{"alg":"none","typ":"JWT"}').rstrip(b"=").decode()
    body_b64 = (
        base64.urlsafe_b64encode(
            json.dumps(
                {
                    "sub": "attacker",
                    "iss": "https://e2e-oidc.local",
                    "aud": "zenvora-api",
                    "tenant_id": tenant_a_id,
                    "roles": ["admin"],
                    "exp": int(time.time()) + 300,
                }
            ).encode()
        )
        .rstrip(b"=")
        .decode()
    )
    alg_none = f"{header_b64}.{body_b64}."
    assert (
        http_client.get(
            f"{api_base_url}/api/v1/hosts",
            headers={"Authorization": f"Bearer {alg_none}"},
        ).status_code
        == 401
    )

    # 7. HS256 key-confusion using public key / arbitrary secret -> 401
    hs_jwt = jwt.encode(
        {
            "sub": "attacker",
            "iss": "https://e2e-oidc.local",
            "aud": "zenvora-api",
            "tenant_id": tenant_a_id,
            "roles": ["admin"],
            "exp": int(time.time()) + 300,
        },
        "fake-hmac-secret",
        algorithm="HS256",
        headers={"kid": "hb-e2e-rsa-1"},
    )
    assert (
        http_client.get(
            f"{api_base_url}/api/v1/hosts",
            headers={"Authorization": f"Bearer {hs_jwt}"},
        ).status_code
        == 401
    )


def test_agent_onboarding_and_json_ingest_to_clickhouse_e2e(
    http_client: httpx.Client,
    api_base_url: str,
    gateway_http_url: str,
    tokens_a: dict[str, str],
    tenant_a_id: str,
    ch_client: object,
) -> None:
    suf = unique_suffix()
    host_id = f"e2e-onboard-{suf}"
    metric_name = f"e2e_onboard_cpu_{suf}"

    # 1. Create enrollment token
    tok_resp = http_client.post(
        f"{api_base_url}/api/v1/connections/agents/enrollment-tokens",
        headers={"Authorization": f"Bearer {tokens_a['admin']}"},
        json={"os_target": "linux_amd64", "ttl_seconds": 900},
    )
    assert tok_resp.status_code == 201, tok_resp.text
    tok_id = tok_resp.json()["id"]
    raw_tok = tok_resp.json()["token"]

    try:
        # 2. Enroll agent (single-use)
        enr = http_client.post(
            f"{api_base_url}/api/v1/connections/agents/enroll",
            json={
                "enrollment_token": raw_tok,
                "host_id": host_id,
                "hostname": f"{host_id}.local",
                "os_target": "linux_amd64",
                "agent_version": "0.1.0-e2e",
            },
        )
        assert enr.status_code == 200, enr.text
        assert enr.json()["enrolled"] is True

        # Replay fails with 409
        replay = http_client.post(
            f"{api_base_url}/api/v1/connections/agents/enroll",
            json={"enrollment_token": raw_tok, "host_id": f"{host_id}-2", "os_target": "linux_amd64"},
        )
        assert replay.status_code == 409

        # 3. Push metric via gateway JSON push
        push = http_client.post(
            f"{gateway_http_url}/api/v1/ingest/json",
            headers={"Authorization": f"Bearer {tokens_a['admin']}"},
            json={
                "host_id": host_id,
                "timestamp": datetime.now(UTC).isoformat(),
                "metrics": {metric_name: 73.25},
                "labels": {"env": "e2e"},
            },
        )
        assert push.status_code == 202, push.text
        assert push.json()["accepted"] >= 1

        # 4. Poll ClickHouse / API metrics query (writer consumes Kafka async)
        found = False
        for _ in range(90):
            q = http_client.get(
                f"{api_base_url}/api/v1/metrics/query",
                params={"metric_name": metric_name, "host_id": host_id, "window": "15m"},
                headers={"Authorization": f"Bearer {tokens_a['viewer']}"},
            )
            assert q.status_code == 200
            if q.json()["points"]:
                found = True
                assert abs(q.json()["points"][-1]["value"] - 73.25) < 0.01
                break
            time.sleep(0.5)
        assert found, f"Metric {metric_name} did not arrive in ClickHouse within 45s"

        # 5. Confirm host appears in /api/v1/hosts
        hosts_r = http_client.get(
            f"{api_base_url}/api/v1/hosts",
            params={"window": "15m"},
            headers={"Authorization": f"Bearer {tokens_a['viewer']}"},
        )
        assert hosts_r.status_code == 200
        assert any(h["host_id"] == host_id for h in hosts_r.json()["hosts"])
    finally:
        http_client.delete(
            f"{api_base_url}/api/v1/connections/agents/enrollment-tokens/{tok_id}",
            headers={"Authorization": f"Bearer {tokens_a['admin']}"},
        )


def test_gateway_prometheus_remote_write_and_limits(
    http_client: httpx.Client,
    gateway_http_url: str,
    tokens_a: dict[str, str],
) -> None:
    suf = unique_suffix()
    now_ms = int(time.time() * 1000)
    payload = _prom_write_request(f"prom_rw_test_{suf}", f"rw-host-{suf}", 88.5, now_ms)
    r = http_client.post(
        f"{gateway_http_url}/api/v1/write",
        headers={
            "Authorization": f"Bearer {tokens_a['admin']}",
            "Content-Encoding": "snappy",
            "Content-Type": "application/x-protobuf",
        },
        content=payload,
    )
    assert r.status_code in (200, 202, 204), r.text

    # Body limit boundary: >16 MiB JSON push -> 413
    oversized = b'{"host_id":"big","metrics":{"x":1},"pad":"' + (b"a" * (16 * 1024 * 1024 + 64)) + b'"}'
    r_big = http_client.post(
        f"{gateway_http_url}/api/v1/ingest/json",
        headers={
            "Authorization": f"Bearer {tokens_a['admin']}",
            "Content-Type": "application/json",
        },
        content=oversized,
    )
    assert r_big.status_code == 413

    # Edge cases: >16 labels, >128B label value, unicode, NUL bytes (must not 500)
    many_labels = {f"k{i}": f"v{i}" for i in range(25)}
    many_labels["long"] = "x" * 300
    many_labels["unicode"] = "日本語-🚀"
    r_edge = http_client.post(
        f"{gateway_http_url}/api/v1/ingest/json",
        headers={"Authorization": f"Bearer {tokens_a['admin']}"},
        json={
            "host_id": f"edge-{suf}",
            "metrics": {"edge_metric": 1.0},
            "labels": many_labels,
        },
    )
    assert r_edge.status_code in (202, 400, 422), r_edge.text


def test_live_sse_stream_authenticated_and_tenant_scoped(
    gateway_http_url: str,
    tokens_a: dict[str, str],
    tokens_b: dict[str, str],
) -> None:
    import threading
    import urllib.request

    suf = unique_suffix()
    metric_a = f"sse_live_a_{suf}"
    metric_b = f"sse_live_b_{suf}"

    req = urllib.request.Request(
        f"{gateway_http_url}/v1/live/stream",
        headers={"Authorization": f"Bearer {tokens_a['admin']}"},
    )
    with urllib.request.urlopen(req, timeout=15.0) as resp:
        assert resp.status == 200
        first = resp.readline().decode("utf-8").strip()
        assert first == ": connected"
        _blank = resp.readline()
        time.sleep(0.3)

        r_b = httpx.post(
            f"{gateway_http_url}/api/v1/ingest/json",
            headers={"Authorization": f"Bearer {tokens_b['admin']}"},
            json={"host_id": "b-host", "metrics": {metric_b: 9.0}},
            timeout=5.0,
        )
        assert r_b.status_code == 202
        r_a = httpx.post(
            f"{gateway_http_url}/api/v1/ingest/json",
            headers={"Authorization": f"Bearer {tokens_a['admin']}"},
            json={"host_id": "a-host", "metrics": {metric_a: 12.0}},
            timeout=5.0,
        )
        assert r_a.status_code == 202

        collected: list[str] = []
        deadline = time.time() + 10.0
        while time.time() < deadline:
            raw = resp.readline()
            if not raw:
                break
            line = raw.decode("utf-8", errors="replace").strip()
            if line:
                collected.append(line)
            if metric_a in line:
                break
        joined = "\n".join(collected)
        assert metric_a in joined
        assert metric_b not in joined


def test_audit_logs_immutable_in_postgres(
    http_client: httpx.Client,
    api_base_url: str,
    tokens_a: dict[str, str],
    tenant_a_id: str,
    pg_conn: psycopg.Connection[object],
) -> None:
    # Trigger a mutating audited call
    suf = unique_suffix()
    p = http_client.post(
        f"{api_base_url}/api/v1/telemetry/profiles",
        headers={"Authorization": f"Bearer {tokens_a['operator']}"},
        json={
            "name": f"audit-check-{suf}",
            "vendor_family": "custom_json",
            "mapping_rules": [{"metric_name": "m1", "value_expr": "val"}],
        },
    )
    assert p.status_code == 201
    pid = p.json()["id"]
    try:
        logs = http_client.get(
            f"{api_base_url}/api/v1/audit-logs?limit=10",
            headers={"Authorization": f"Bearer {tokens_a['auditor']}"},
        )
        assert logs.status_code == 200
        items = logs.json()["items"]
        assert any(it["resource_id"] == pid for it in items)

        # Verify DB-level immutability trigger forbids UPDATE and DELETE
        row_id = items[0]["id"]
        with pg_conn.cursor() as cur:
            cur.execute("SELECT set_config('app.tenant_id', %s, true)", (tenant_a_id,))
            with pytest.raises(psycopg.Error):
                cur.execute("UPDATE audit_logs SET action = 'tampered' WHERE id = %s", (row_id,))
            pg_conn.rollback()
            with pytest.raises(psycopg.Error):
                cur.execute("DELETE FROM audit_logs WHERE id = %s", (row_id,))
            pg_conn.rollback()
    finally:
        http_client.delete(
            f"{api_base_url}/api/v1/telemetry/profiles/{pid}",
            headers={"Authorization": f"Bearer {tokens_a['operator']}"},
        )

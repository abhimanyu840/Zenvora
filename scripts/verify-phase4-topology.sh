#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$ROOT_DIR/deploy/compose/compose.yml"
SCRATCH_DIR="$ROOT_DIR/ai-workspace/scratch"
BIN_DIR="$SCRATCH_DIR/phase4-bin"
LOG_DIR="$SCRATCH_DIR/phase4-logs"
E2E_SCRIPT="$SCRATCH_DIR/phase4-e2e-$$.py"
mkdir -p "$BIN_DIR" "$LOG_DIR"

TENANT_ID="00000000-0000-0000-0000-000000000001"
HOST_ID="dev-host-01"

PY_BIN="python3"
if [[ -x "$ROOT_DIR/api/.venv/bin/python" ]]; then
  PY_BIN="$ROOT_DIR/api/.venv/bin/python"
fi

echo "[phase4] 1. Starting Podman Compose (standard profile)..."
podman compose -f "$COMPOSE_FILE" --profile standard up -d --wait

echo "[phase4] 2. Running storage migrations, idempotent seed, and Postgres RLS tests..."
(cd "$ROOT_DIR/storage" && {
  go run ./cmd/migrate up || { sleep 5; go run ./cmd/migrate up; }
  ZENVORA_ENV=dev go run ./cmd/migrate seed
  go test -race -v ./postgres/...
})

echo "[phase4] 3. Generating dev mTLS PKI into deploy/certs/..."
(cd "$ROOT_DIR/gateway" && go run ./cmd/pki --out-dir ../deploy/certs --tenant-id "$TENANT_ID" --host-id "$HOST_ID")

echo "[phase4] 4. Building storage/writer, gateway, and UI (mfe-topology)..."
WRITER_BIN="$BIN_DIR/writer"
GATEWAY_BIN="$BIN_DIR/gateway"
(cd "$ROOT_DIR/storage" && go build -o "$WRITER_BIN" ./cmd/writer)
(cd "$ROOT_DIR/gateway" && go build -o "$GATEWAY_BIN" ./cmd/gateway)
bun --cwd "$ROOT_DIR/ui" run build:console

cat <<'EOF' > "$E2E_SCRIPT"
import json
import os
import struct
import time
import urllib.error
import urllib.request
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import clickhouse_connect
import psycopg

from ai.correlation.engine import AlertFiring, correlate_alert_firing
from connectors.servicenow.mock_server import MockServiceNowServer

TENANT_ID = "00000000-0000-0000-0000-000000000001"
DEV_TOKEN = "hb_dev_token_local_only_00000001"
PG_APP_DSN = os.environ.get(
    "ZENVORA_PG_APP_DSN",
    "postgresql://zenvora_app:dev_app_pw@127.0.0.1:5432/zenvora",
)
API_BASE = "http://127.0.0.1:8000"
OTLP_HTTP = "http://127.0.0.1:4318"


def http_json(method: str, url: str, payload: dict | None = None, headers: dict | None = None) -> tuple[int, dict | str]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    if payload is not None:
        req.add_header("Content-Type", "application/json")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            raw = resp.read().decode("utf-8")
            try:
                return resp.status, json.loads(raw) if raw else {}
            except ValueError:
                return resp.status, raw
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read().decode("utf-8", errors="replace")


def http_bytes(method: str, url: str, body: bytes, headers: dict | None = None) -> tuple[int, str]:
    req = urllib.request.Request(url, data=body, method=method)
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.status, resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read().decode("utf-8", errors="replace")


def encode_varint(n: int) -> bytes:
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            break
    return bytes(out)


def pb_field_bytes(field_no: int, data: bytes) -> bytes:
    return encode_varint((field_no << 3) | 2) + encode_varint(len(data)) + data


def pb_field_int64(field_no: int, value: int) -> bytes:
    return encode_varint((field_no << 3) | 0) + encode_varint(value)


def pb_field_double(field_no: int, value: float) -> bytes:
    return encode_varint((field_no << 3) | 1) + struct.pack("<d", value)


def build_prom_write_request(metric_name: str, host_name: str, ts_ms: int, value: float) -> bytes:
    lbl_name = pb_field_bytes(1, b"__name__") + pb_field_bytes(2, metric_name.encode("utf-8"))
    lbl_host = pb_field_bytes(1, b"host") + pb_field_bytes(2, host_name.encode("utf-8"))
    sample = pb_field_double(1, value) + pb_field_int64(2, ts_ms)
    ts = pb_field_bytes(1, lbl_name) + pb_field_bytes(1, lbl_host) + pb_field_bytes(2, sample)
    return pb_field_bytes(1, ts)


def snappy_uncompressed_block(raw: bytes) -> bytes:
    n = len(raw)
    header = encode_varint(n)
    if n <= 60:
        tag = bytes([((n - 1) << 2) | 0x00])
    elif n <= 256:
        tag = bytes([(60 << 2) | 0x00, n - 1])
    else:
        raise ValueError(f"payload too large for simple literal block: {n}")
    return header + tag + raw


def ch_query(sql: str) -> str:
    client = clickhouse_connect.get_client(
        host="127.0.0.1", port=8123, username="default", password="dev_ch_pw", database="zenvora"
    )
    try:
        res = client.query(sql)
        return str(res.result_rows[0][0]) if res.result_rows else "0"
    finally:
        client.close()


def main() -> None:
    run_id = uuid4().hex[:8]
    auth_headers = {"Authorization": f"Bearer {DEV_TOKEN}"}
    created_entity_ids: list[str] = []
    created_rule_ids: list[str] = []
    created_incident_ids: list[str] = []

    with MockServiceNowServer() as mock_sn:
        print(f"[e2e] MockServiceNowServer listening at {mock_sn.base_url}")
        with psycopg.connect(PG_APP_DSN) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT set_config('app.tenant_id', %s, true)", (TENANT_ID,))
                e_match = str(uuid4())
                e_unmanaged = str(uuid4())
                created_entity_ids.extend([e_match, e_unmanaged])
                cur.execute(
                    "INSERT INTO entities (id, tenant_id, entity_type, external_id, name, attributes) "
                    "VALUES (%s, %s, 'host', %s, 'web-01.prod.internal', %s::jsonb)",
                    (e_match, TENANT_ID, f"agent-e2e-web-01-{run_id}", json.dumps({"host.name": "web-01.prod.internal", "net.host.ip": ["10.20.1.10"]})),
                )
                cur.execute(
                    "INSERT INTO entities (id, tenant_id, entity_type, external_id, name, attributes) "
                    "VALUES (%s, %s, 'host', %s, %s, %s::jsonb)",
                    (e_unmanaged, TENANT_ID, f"agent-e2e-unmanaged-{run_id}", f"unmanaged-{run_id}.prod.internal", json.dumps({"host.name": f"unmanaged-{run_id}.prod.internal"})),
                )
            conn.commit()

        try:
            code, sync_resp = http_json(
                "POST",
                f"{API_BASE}/api/v1/connectors/servicenow/sync",
                payload={"instance_url": mock_sn.base_url, "allow_private": True, "connector_name": f"servicenow-e2e-{run_id}"},
                headers=auth_headers,
            )
            assert code == 200, f"servicenow sync failed ({code}): {sync_resp}"
            sync_res = sync_resp.get("result", sync_resp)
            assert sync_res["cis_fetched"] >= 3 and sync_res["hosts_matched"] >= 1 and sync_res["relationships_upserted"] >= 2

            code, diff_resp = http_json("GET", f"{API_BASE}/api/v1/topology/cmdb-diff", headers=auth_headers)
            assert code == 200 and diff_resp["matched_count"] >= 1 and len(diff_resp["monitored_missing_from_cmdb"]) >= 1 and len(diff_resp["cmdb_unmonitored"]) >= 2

            unauth_code, _ = http_json("POST", f"{OTLP_HTTP}/v1/metrics", payload={"resourceMetrics": []})
            assert unauth_code == 401
            spoof_code, _ = http_bytes("POST", f"{OTLP_HTTP}/api/v1/write", b"invalid", headers={"X-Tenant-ID": TENANT_ID})
            assert spoof_code == 401

            now_ns = str(int(time.time() * 1e9))
            otlp_metric = f"e2e.otlp.cpu.{run_id}"
            otlp_payload = {
                "resourceMetrics": [{
                    "resource": {"attributes": [
                        {"key": "host.name", "value": {"stringValue": "web-01.prod.internal"}},
                        {"key": "tenant.id", "value": {"stringValue": "99999999-9999-9999-9999-999999999999"}},
                    ]},
                    "scopeMetrics": [{"metrics": [{"name": otlp_metric, "gauge": {"dataPoints": [{"timeUnixNano": now_ns, "asDouble": 42.5}]}}]}],
                }]
            }
            otlp_code, otlp_body = http_json("POST", f"{OTLP_HTTP}/v1/metrics", payload=otlp_payload, headers=auth_headers)
            assert otlp_code == 200, f"OTLP failed ({otlp_code}): {otlp_body}"

            prom_metric = f"e2e_prom_mem_{run_id}"
            snappy_prom = snappy_uncompressed_block(build_prom_write_request(prom_metric, "api-01.prod.internal", int(time.time() * 1000), 77.25))
            prom_code, prom_body = http_bytes(
                "POST", f"{OTLP_HTTP}/api/v1/write", snappy_prom,
                headers={"Authorization": f"Bearer {DEV_TOKEN}", "Content-Encoding": "snappy", "Content-Type": "application/x-protobuf"},
            )
            assert prom_code in (200, 204), f"PromWrite failed ({prom_code}): {prom_body}"

            otlp_count = prom_count = 0
            deadline = time.time() + 30
            while time.time() < deadline:
                otlp_count = int(ch_query(f"SELECT count() FROM zenvora.metrics_samples WHERE tenant_id = '{TENANT_ID}' AND series_id IN (SELECT series_id FROM zenvora.metrics_series WHERE tenant_id = '{TENANT_ID}' AND metric_name = '{otlp_metric}')"))
                prom_count = int(ch_query(f"SELECT count() FROM zenvora.metrics_samples WHERE tenant_id = '{TENANT_ID}' AND series_id IN (SELECT series_id FROM zenvora.metrics_series WHERE tenant_id = '{TENANT_ID}' AND metric_name = '{prom_metric}')"))
                if otlp_count >= 1 and prom_count >= 1:
                    break
                time.sleep(1.0)
            assert otlp_count >= 1 and prom_count >= 1

            storm_base = datetime.now(UTC)
            with psycopg.connect(PG_APP_DSN) as conn:
                with conn.cursor() as cur:
                    cur.execute("SELECT set_config('app.tenant_id', %s, true)", (TENANT_ID,))
                    rule_id = uuid4()
                    created_rule_ids.append(str(rule_id))
                    cur.execute(
                        "INSERT INTO alert_rules (id, tenant_id, name, metric_name, condition_expr, operator, threshold, window_seconds, aggregation, severity, enabled) "
                        "VALUES (%s, %s, %s, 'cpu.usage', 'cpu.usage > 90', '>', 90, 300, 'avg', 'critical', true)",
                        (str(rule_id), TENANT_ID, f"e2e-storm-rule-{run_id}"),
                    )
                    cluster_hosts: list[list[str]] = [[], []]
                    for c_idx in range(2):
                        prev_id: str | None = None
                        for h_idx in range(5):
                            eid = str(uuid4())
                            ext = f"storm-{run_id}-c{c_idx}-h{h_idx}"
                            created_entity_ids.append(eid)
                            cluster_hosts[c_idx].append(ext)
                            cur.execute("INSERT INTO entities (id, tenant_id, entity_type, external_id, name) VALUES (%s, %s, 'host', %s, %s)", (eid, TENANT_ID, ext, ext))
                            if prev_id is not None:
                                cur.execute("INSERT INTO entity_relationships (tenant_id, source_entity_id, target_entity_id, relationship_type) VALUES (%s, %s, %s, 'connects_to')", (TENANT_ID, prev_id, eid))
                            prev_id = eid

                    for i in range(100):
                        c_idx = 0 if i < 50 else 1
                        host_ext = cluster_hosts[c_idx][i % 5]
                        firing = AlertFiring(
                            rule_id=str(rule_id), host_id=host_ext, metric_name="cpu.usage",
                            value=95.0 + (i % 5), threshold=90.0,
                            severity="critical" if i % 10 == 0 else "warning",
                            title=f"High CPU on {host_ext}", summary=f"cpu.usage={95.0 + (i % 5)} > 90",
                            fired_at=storm_base + timedelta(seconds=i),
                        )
                        res = correlate_alert_firing(cur, TENANT_ID, firing)
                        if res.created:
                            created_incident_ids.append(str(res.incident_id))

                    assert len(created_incident_ids) <= 5
                    cur.execute("SELECT count(*) FROM incident_alerts WHERE incident_id = ANY(%s::uuid[])", (created_incident_ids,))
                    ev_count = int(cur.fetchone()[0])
                    assert ev_count == 100
                conn.commit()

            code, topo_resp = http_json("GET", f"{API_BASE}/api/v1/topology", headers=auth_headers)
            assert code == 200 and len(topo_resp["nodes"]) >= 3 and len(topo_resp["edges"]) >= 2 and len(topo_resp["incidents"]) >= 1
            print(f"[e2e] Phase 4 topology/ingest/correlation OK (incidents={len(created_incident_ids)}, evidence={ev_count})")
        finally:
            with psycopg.connect(PG_APP_DSN) as conn:
                with conn.cursor() as cur:
                    cur.execute("SELECT set_config('app.tenant_id', %s, true)", (TENANT_ID,))
                    if created_incident_ids:
                        cur.execute("DELETE FROM incidents WHERE id = ANY(%s::uuid[])", (created_incident_ids,))
                    if created_rule_ids:
                        cur.execute("DELETE FROM alert_rules WHERE id = ANY(%s::uuid[])", (created_rule_ids,))
                    if created_entity_ids:
                        cur.execute("DELETE FROM entities WHERE id = ANY(%s::uuid[])", (created_entity_ids,))
                conn.commit()


if __name__ == "__main__":
    main()
EOF

WRITER_PID=""
GATEWAY_PID=""
API_PID=""

cleanup() {
  for p in "$API_PID" "$GATEWAY_PID" "$WRITER_PID"; do
    if [[ -n "$p" ]] && kill -0 "$p" 2>/dev/null; then
      kill "$p" 2>/dev/null || true
      wait "$p" 2>/dev/null || true
    fi
  done
  rm -f "$E2E_SCRIPT"
}
trap cleanup EXIT

echo "[phase4] 5. Starting storage/writer, gateway (:9443, :4317, :4318), and api (:8000)..."
(cd "$ROOT_DIR" && "$WRITER_BIN" >"$LOG_DIR/writer.out.log" 2>"$LOG_DIR/writer.err.log") &
WRITER_PID=$!

(cd "$ROOT_DIR" && QUEUE_BACKEND=kafka ZENVORA_GATEWAY_LISTEN=127.0.0.1:9443 ZENVORA_OTLP_GRPC_LISTEN=127.0.0.1:4317 ZENVORA_OTLP_HTTP_LISTEN=127.0.0.1:4318 "$GATEWAY_BIN" >"$LOG_DIR/gateway.out.log" 2>"$LOG_DIR/gateway.err.log") &
GATEWAY_PID=$!

(cd "$ROOT_DIR/api" && PYTHONPATH="$ROOT_DIR:$ROOT_DIR/api" "$PY_BIN" -m uvicorn app.main:app --host 127.0.0.1 --port 8000 >"$LOG_DIR/api.out.log" 2>"$LOG_DIR/api.err.log") &
API_PID=$!

for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:8000/healthz" >/dev/null 2>&1; then break; fi
  sleep 0.5
done
curl -fsS "http://127.0.0.1:8000/healthz" >/dev/null

for port in 9443 4318; do
  for _ in $(seq 1 30); do
    if "$PY_BIN" -c "import socket; s=socket.create_connection(('127.0.0.1',$port),1); s.close()" 2>/dev/null; then break; fi
    sleep 0.3
  done
done
sleep 3

echo "[phase4] 6. Running Phase 4 E2E verification suite..."
PYTHONPATH="$ROOT_DIR:$ROOT_DIR/api" "$PY_BIN" "$E2E_SCRIPT"
echo "[phase4] PHASE 4 TOPOLOGY, CMDB, INGEST & CORRELATION GATE PASSED"

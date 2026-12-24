$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ComposeFile = Join-Path $RepoRoot "deploy\compose\compose.yml"
$ScratchDir = Join-Path $RepoRoot "ai-workspace\scratch"
$BinDir = Join-Path $ScratchDir "phase4-bin"
$LogDir = Join-Path $ScratchDir "phase4-logs"
$E2EScript = Join-Path $ScratchDir "phase4-e2e.py"

New-Item -ItemType Directory -Path $BinDir -Force | Out-Null
New-Item -ItemType Directory -Path $LogDir -Force | Out-Null

$TenantId = "00000000-0000-0000-0000-000000000001"
$HostId = "dev-host-01"

function Stop-TrackedProcess {
    param([System.Diagnostics.Process]$Proc, [string]$Name)
    if ($null -ne $Proc -and -not $Proc.HasExited) {
        Write-Host "[phase4] Stopping $Name (PID $($Proc.Id))..."
        Stop-Process -Id $Proc.Id -Force -ErrorAction SilentlyContinue
        $Proc.WaitForExit(3000) | Out-Null
    }
}

function Wait-TcpPort {
    param([string]$HostName, [int]$Port, [int]$Retries = 30)
    for ($i = 0; $i -lt $Retries; $i++) {
        $tcp = New-Object System.Net.Sockets.TcpClient
        try {
            $tcp.Connect($HostName, $Port)
            return $true
        }
        catch {
            Start-Sleep -Milliseconds 300
        }
        finally {
            $tcp.Dispose()
        }
    }
    return $false
}

Write-Host "[phase4] 1. Ensuring Podman machine is running and starting Podman Compose (standard profile)..."
$ErrorActionPreference = "Continue"
& podman ps -q *> $null
$PodmanOk = ($LASTEXITCODE -eq 0) -and (Test-Path "\\.\pipe\podman-machine-default")
$ErrorActionPreference = "Stop"
if (-not $PodmanOk) {
    Write-Host "[phase4] Starting Podman machine..."
    & podman machine stop *> $null
    & podman machine start
    if ($LASTEXITCODE -ne 0) {
        throw "podman machine start failed with exit code $LASTEXITCODE"
    }
}

& podman compose -f $ComposeFile --profile standard up -d --wait
if ($LASTEXITCODE -ne 0) {
    throw "podman compose up failed with exit code $LASTEXITCODE"
}

Write-Host "[phase4] 2. Running storage migrations, idempotent seed, and Postgres RLS tests..."
Push-Location (Join-Path $RepoRoot "storage")
try {
    & go run ./cmd/migrate up
    if ($LASTEXITCODE -ne 0) {
        Write-Host "[phase4] migrate up hit transient error ($LASTEXITCODE), retrying after 5s..."
        Start-Sleep -Seconds 5
        & go run ./cmd/migrate up
        if ($LASTEXITCODE -ne 0) { throw "migrate up failed ($LASTEXITCODE)" }
    }
    & go run ./cmd/migrate seed --allow-dev-seed
    if ($LASTEXITCODE -ne 0) { throw "migrate seed failed ($LASTEXITCODE)" }
    & go test -v ./postgres/...
    if ($LASTEXITCODE -ne 0) { throw "postgres RLS tests failed ($LASTEXITCODE)" }
}
finally {
    Pop-Location
}

Write-Host "[phase4] 3. Generating dev mTLS PKI into deploy/certs/..."
Push-Location (Join-Path $RepoRoot "gateway")
try {
    & go run ./cmd/pki --out-dir ../deploy/certs --tenant-id $TenantId --host-id $HostId
    if ($LASTEXITCODE -ne 0) { throw "pki generation failed ($LASTEXITCODE)" }
}
finally {
    Pop-Location
}

Write-Host "[phase4] 4. Building storage/writer, gateway, and UI (mfe-topology)..."
$WriterExe = Join-Path $BinDir "writer.exe"
$GatewayExe = Join-Path $BinDir "gateway.exe"

Push-Location (Join-Path $RepoRoot "storage")
try {
    & go build -o $WriterExe ./cmd/writer
    if ($LASTEXITCODE -ne 0) { throw "build writer failed ($LASTEXITCODE)" }
}
finally {
    Pop-Location
}

Push-Location (Join-Path $RepoRoot "gateway")
try {
    & go build -o $GatewayExe ./cmd/gateway
    if ($LASTEXITCODE -ne 0) { throw "build gateway failed ($LASTEXITCODE)" }
}
finally {
    Pop-Location
}

Push-Location (Join-Path $RepoRoot "ui")
try {
    & npm run build
    if ($LASTEXITCODE -ne 0) { throw "ui build failed ($LASTEXITCODE)" }
}
finally {
    Pop-Location
}

$ApiPython = Join-Path $RepoRoot "api\.venv\Scripts\python.exe"
if (-not (Test-Path $ApiPython)) { throw "API venv python not found at $ApiPython" }

$WriterProc = $null
$GatewayProc = $null
$ApiProc = $null

$E2ECode = @'
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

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
CH_HTTP = "http://127.0.0.1:8123/"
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
    import struct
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
        host="127.0.0.1",
        port=8123,
        username="default",
        password="dev_ch_pw",
        database="zenvora",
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

        # Seed 1 matching host (web-01) and 1 unmanaged host in Postgres under RLS
        with psycopg.connect(PG_APP_DSN) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT set_config('app.tenant_id', %s, true)", (TENANT_ID,))
                e_match = str(uuid4())
                e_unmanaged = str(uuid4())
                created_entity_ids.extend([e_match, e_unmanaged])
                cur.execute(
                    """
                    INSERT INTO entities (id, tenant_id, entity_type, external_id, name, attributes)
                    VALUES (%s, %s, 'host', %s, 'web-01.prod.internal', %s::jsonb)
                    """,
                    (
                        e_match,
                        TENANT_ID,
                        f"agent-e2e-web-01-{run_id}",
                        json.dumps({"host.name": "web-01.prod.internal", "net.host.ip": ["10.20.1.10"]}),
                    ),
                )
                cur.execute(
                    """
                    INSERT INTO entities (id, tenant_id, entity_type, external_id, name, attributes)
                    VALUES (%s, %s, 'host', %s, %s, %s::jsonb)
                    """,
                    (
                        e_unmanaged,
                        TENANT_ID,
                        f"agent-e2e-unmanaged-{run_id}",
                        f"unmanaged-{run_id}.prod.internal",
                        json.dumps({"host.name": f"unmanaged-{run_id}.prod.internal"}),
                    ),
                )
            conn.commit()

        try:
            # 1. CONN-01 & TOPO-01: ServiceNow sync + CMDB diff
            code, sync_resp = http_json(
                "POST",
                f"{API_BASE}/api/v1/connectors/servicenow/sync",
                payload={
                    "instance_url": mock_sn.base_url,
                    "allow_private": True,
                    "connector_name": f"servicenow-e2e-{run_id}",
                },
                headers=auth_headers,
            )
            assert code == 200, f"servicenow sync failed ({code}): {sync_resp}"
            sync_res = sync_resp.get("result", sync_resp)
            assert sync_res["cis_fetched"] >= 3, f"expected >=3 CIs fetched, got {sync_resp}"
            assert sync_res["hosts_matched"] >= 1, f"expected >=1 host matched, got {sync_resp}"
            assert sync_res["relationships_upserted"] >= 2, f"expected >=2 rels upserted, got {sync_resp}"
            print(f"[e2e] ServiceNow sync OK: {sync_res}")

            code, diff_resp = http_json("GET", f"{API_BASE}/api/v1/topology/cmdb-diff", headers=auth_headers)
            assert code == 200, f"cmdb-diff failed ({code}): {diff_resp}"
            assert diff_resp["matched_count"] >= 1, f"expected matched_count >= 1, got {diff_resp}"
            assert len(diff_resp["monitored_missing_from_cmdb"]) >= 1, f"expected monitored_missing_from_cmdb >= 1, got {diff_resp}"
            assert len(diff_resp["cmdb_unmonitored"]) >= 2, f"expected cmdb_unmonitored >= 2, got {diff_resp}"
            print(
                f"[e2e] CMDB diff OK: matched={diff_resp['matched_count']} "
                f"monitored_missing={len(diff_resp['monitored_missing_from_cmdb'])} "
                f"cmdb_unmonitored={len(diff_resp['cmdb_unmonitored'])}"
            )

            # 2. INGEST-04: Auth rejection + OTLP HTTP + Prometheus remote-write -> ClickHouse
            unauth_code, _ = http_json("POST", f"{OTLP_HTTP}/v1/metrics", payload={"resourceMetrics": []})
            assert unauth_code == 401, f"expected 401 for unauthenticated OTLP, got {unauth_code}"

            spoof_code, _ = http_bytes(
                "POST",
                f"{OTLP_HTTP}/api/v1/write",
                b"invalid",
                headers={"X-Tenant-ID": TENANT_ID},
            )
            assert spoof_code == 401, f"expected 401 for X-Tenant-ID-only promwrite, got {spoof_code}"
            print("[e2e] Gateway auth rejection (401) OK")

            now_ns = str(int(time.time() * 1e9))
            otlp_metric = f"e2e.otlp.cpu.{run_id}"
            otlp_payload = {
                "resourceMetrics": [
                    {
                        "resource": {
                            "attributes": [
                                {"key": "host.name", "value": {"stringValue": "web-01.prod.internal"}},
                                {"key": "tenant.id", "value": {"stringValue": "99999999-9999-9999-9999-999999999999"}},
                            ]
                        },
                        "scopeMetrics": [
                            {
                                "metrics": [
                                    {
                                        "name": otlp_metric,
                                        "gauge": {
                                            "dataPoints": [
                                                {"timeUnixNano": now_ns, "asDouble": 42.5}
                                            ]
                                        },
                                    }
                                ]
                            }
                        ],
                    }
                ]
            }
            otlp_code, otlp_body = http_json("POST", f"{OTLP_HTTP}/v1/metrics", payload=otlp_payload, headers=auth_headers)
            assert otlp_code == 200, f"OTLP /v1/metrics failed ({otlp_code}): {otlp_body}"

            prom_metric = f"e2e_prom_mem_{run_id}"
            raw_prom = build_prom_write_request(prom_metric, "api-01.prod.internal", int(time.time() * 1000), 77.25)
            snappy_prom = snappy_uncompressed_block(raw_prom)
            prom_code, prom_body = http_bytes(
                "POST",
                f"{OTLP_HTTP}/api/v1/write",
                snappy_prom,
                headers={
                    "Authorization": f"Bearer {DEV_TOKEN}",
                    "Content-Encoding": "snappy",
                    "Content-Type": "application/x-protobuf",
                },
            )
            assert prom_code in (200, 204), f"Prometheus /api/v1/write failed ({prom_code}): {prom_body}"

            otlp_count = 0
            prom_count = 0
            deadline = time.time() + 30
            while time.time() < deadline:
                otlp_count = int(
                    ch_query(
                        f"SELECT count() FROM zenvora.metrics_samples "
                        f"WHERE tenant_id = '{TENANT_ID}' AND series_id IN ("
                        f"SELECT series_id FROM zenvora.metrics_series WHERE tenant_id = '{TENANT_ID}' AND metric_name = '{otlp_metric}')"
                    )
                )
                prom_count = int(
                    ch_query(
                        f"SELECT count() FROM zenvora.metrics_samples "
                        f"WHERE tenant_id = '{TENANT_ID}' AND series_id IN ("
                        f"SELECT series_id FROM zenvora.metrics_series WHERE tenant_id = '{TENANT_ID}' AND metric_name = '{prom_metric}')"
                    )
                )
                if otlp_count >= 1 and prom_count >= 1:
                    break
                time.sleep(1.0)
            assert otlp_count >= 1, f"OTLP metric {otlp_metric} did not land in ClickHouse"
            assert prom_count >= 1, f"Prometheus metric {prom_metric} did not land in ClickHouse"
            print(f"[e2e] ClickHouse ingest OK: otlp_rows={otlp_count}, prom_rows={prom_count}")

            # 3. AI-01: 100-alert storm correlation over connected topology -> <= 5 incidents, 100 evidence rows
            storm_base = datetime.now(UTC)
            with psycopg.connect(PG_APP_DSN) as conn:
                with conn.cursor() as cur:
                    cur.execute("SELECT set_config('app.tenant_id', %s, true)", (TENANT_ID,))
                    rule_id = uuid4()
                    created_rule_ids.append(str(rule_id))
                    cur.execute(
                        """
                        INSERT INTO alert_rules (id, tenant_id, name, metric_name, condition_expr, operator, threshold, window_seconds, aggregation, severity, enabled)
                        VALUES (%s, %s, %s, 'cpu.usage', 'cpu.usage > 90', '>', 90, 300, 'avg', 'critical', true)
                        """,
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
                            cur.execute(
                                """
                                INSERT INTO entities (id, tenant_id, entity_type, external_id, name)
                                VALUES (%s, %s, 'host', %s, %s)
                                """,
                                (eid, TENANT_ID, ext, ext),
                            )
                            if prev_id is not None:
                                cur.execute(
                                    """
                                    INSERT INTO entity_relationships (tenant_id, source_entity_id, target_entity_id, relationship_type)
                                    VALUES (%s, %s, %s, 'connects_to')
                                    """,
                                    (TENANT_ID, prev_id, eid),
                                )
                            prev_id = eid

                    for i in range(100):
                        c_idx = 0 if i < 50 else 1
                        host_ext = cluster_hosts[c_idx][i % 5]
                        firing = AlertFiring(
                            rule_id=str(rule_id),
                            host_id=host_ext,
                            metric_name="cpu.usage",
                            value=95.0 + (i % 5),
                            threshold=90.0,
                            severity="critical" if i % 10 == 0 else "warning",
                            title=f"High CPU on {host_ext}",
                            summary=f"cpu.usage={95.0 + (i % 5)} > 90",
                            fired_at=storm_base + timedelta(seconds=i),
                        )
                        res = correlate_alert_firing(cur, TENANT_ID, firing)
                        if res.created:
                            created_incident_ids.append(str(res.incident_id))

                    assert len(created_incident_ids) <= 5, f"expected <= 5 incidents, got {len(created_incident_ids)}"
                    cur.execute(
                        "SELECT count(*) FROM incident_alerts WHERE incident_id = ANY(%s::uuid[])",
                        (created_incident_ids,),
                    )
                    ev_count = int(cur.fetchone()[0])
                    assert ev_count == 100, f"expected 100 incident_alerts rows, got {ev_count}"
                conn.commit()
            print(f"[e2e] Alert storm correlation OK: incidents={len(created_incident_ids)} (<=5), evidence_rows={ev_count}")

            # 4. TOPO-01 & UI-03: GET /api/v1/topology
            code, topo_resp = http_json("GET", f"{API_BASE}/api/v1/topology", headers=auth_headers)
            assert code == 200, f"GET /api/v1/topology failed ({code}): {topo_resp}"
            assert len(topo_resp["nodes"]) >= 3, f"expected >= 3 nodes in topology, got {len(topo_resp['nodes'])}"
            assert len(topo_resp["edges"]) >= 2, f"expected >= 2 edges in topology, got {len(topo_resp['edges'])}"
            assert len(topo_resp["incidents"]) >= 1, f"expected >= 1 incident in topology, got {len(topo_resp['incidents'])}"
            print(
                f"[e2e] GET /api/v1/topology OK: nodes={len(topo_resp['nodes'])}, "
                f"edges={len(topo_resp['edges'])}, incidents={len(topo_resp['incidents'])}"
            )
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
'@

Set-Content -Path $E2EScript -Value $E2ECode -Encoding UTF8

try {
    Write-Host "[phase4] 5. Starting storage/writer, gateway (:9443, :4317, :4318), and api (:8000)..."
    $WriterProc = Start-Process -FilePath $WriterExe `
        -WorkingDirectory $RepoRoot `
        -RedirectStandardOutput (Join-Path $LogDir "writer.out.log") `
        -RedirectStandardError (Join-Path $LogDir "writer.err.log") `
        -PassThru -WindowStyle Hidden

    $env:QUEUE_BACKEND = "kafka"
    $env:ZENVORA_GATEWAY_LISTEN = "127.0.0.1:9443"
    $env:ZENVORA_OTLP_GRPC_LISTEN = "127.0.0.1:4317"
    $env:ZENVORA_OTLP_HTTP_LISTEN = "127.0.0.1:4318"
    $GatewayProc = Start-Process -FilePath $GatewayExe `
        -WorkingDirectory $RepoRoot `
        -RedirectStandardOutput (Join-Path $LogDir "gateway.out.log") `
        -RedirectStandardError (Join-Path $LogDir "gateway.err.log") `
        -PassThru -WindowStyle Hidden

    $env:PYTHONPATH = "$RepoRoot;$RepoRoot\api"
    $ApiProc = Start-Process -FilePath $ApiPython `
        -ArgumentList @("-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8000") `
        -WorkingDirectory (Join-Path $RepoRoot "api") `
        -RedirectStandardOutput (Join-Path $LogDir "api.out.log") `
        -RedirectStandardError (Join-Path $LogDir "api.err.log") `
        -PassThru -WindowStyle Hidden

    $ApiReady = $false
    for ($i = 0; $i -lt 30; $i++) {
        try {
            $resp = Invoke-WebRequest -Uri "http://127.0.0.1:8000/healthz" -UseBasicParsing -TimeoutSec 2
            if ($resp.StatusCode -eq 200) { $ApiReady = $true; break }
        }
        catch {
            Start-Sleep -Milliseconds 500
        }
    }
    if (-not $ApiReady) { throw "API failed to become ready on http://127.0.0.1:8000/healthz" }

    if (-not (Wait-TcpPort -HostName "127.0.0.1" -Port 9443 -Retries 30)) {
        throw "Gateway failed to listen on 127.0.0.1:9443"
    }
    if (-not (Wait-TcpPort -HostName "127.0.0.1" -Port 4318 -Retries 30)) {
        throw "Gateway OTLP/Prom HTTP failed to listen on 127.0.0.1:4318"
    }

    Start-Sleep -Seconds 3

    Write-Host "[phase4] 6. Running Phase 4 E2E verification suite..."
    $env:PYTHONPATH = "$RepoRoot;$RepoRoot\api"
    & $ApiPython $E2EScript
    if ($LASTEXITCODE -ne 0) {
        throw "Phase 4 E2E script failed with exit code $LASTEXITCODE"
    }

    Write-Host "[phase4] PHASE 4 TOPOLOGY, CMDB, INGEST & CORRELATION GATE PASSED"
}
finally {
    Stop-TrackedProcess -Proc $ApiProc -Name "api"
    Stop-TrackedProcess -Proc $GatewayProc -Name "gateway"
    Stop-TrackedProcess -Proc $WriterProc -Name "storage/writer"
    Remove-Item -Path $E2EScript -Force -ErrorAction SilentlyContinue
}

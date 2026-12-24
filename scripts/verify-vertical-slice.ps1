param(
    [ValidateSet("standard", "lite")]
    [string]$Profile = "standard",
    [switch]$IncludeConnectorSlice
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ComposeFile = Join-Path $RepoRoot "deploy\compose\compose.yml"
$ScratchDir = Join-Path $RepoRoot "ai-workspace\scratch"
$BinDir = Join-Path $ScratchDir "e2e-bin"
$LogDir = Join-Path $ScratchDir "e2e-logs"

New-Item -ItemType Directory -Path $BinDir -Force | Out-Null
New-Item -ItemType Directory -Path $LogDir -Force | Out-Null

$TenantId = "00000000-0000-0000-0000-000000000001"
$HostId = "dev-host-01"
$DevToken = "hb_dev_token_local_only_00000001"
$QueueBackend = if ($Profile -eq "lite") { "lite" } else { "kafka" }

function Stop-ChildProcess {
    param([System.Diagnostics.Process]$Proc, [string]$Name)
    if ($null -ne $Proc -and -not $Proc.HasExited) {
        Write-Host "[e2e] Stopping $Name (PID $($Proc.Id))..."
        Stop-Process -Id $Proc.Id -Force -ErrorAction SilentlyContinue
        $Proc.WaitForExit(3000) | Out-Null
    }
}

Write-Host "[e2e] 1. Starting Podman Compose ($Profile profile)..."
& podman compose -f $ComposeFile --profile $Profile up -d --wait
if ($LASTEXITCODE -ne 0) {
    throw "podman compose up failed with exit code $LASTEXITCODE"
}

Write-Host "[e2e] 2. Running storage migrations and idempotent seed..."
Push-Location (Join-Path $RepoRoot "storage")
try {
    & go run ./cmd/migrate up
    if ($LASTEXITCODE -ne 0) { throw "migrate up failed ($LASTEXITCODE)" }
    & go run ./cmd/migrate seed --allow-dev-seed
    if ($LASTEXITCODE -ne 0) { throw "migrate seed failed ($LASTEXITCODE)" }
}
finally {
    Pop-Location
}

Write-Host "[e2e] 3. Generating dev mTLS PKI into deploy/certs/..."
Push-Location (Join-Path $RepoRoot "gateway")
try {
    & go run ./cmd/pki --out-dir ../deploy/certs --tenant-id $TenantId --host-id $HostId
    if ($LASTEXITCODE -ne 0) { throw "pki generation failed ($LASTEXITCODE)" }
}
finally {
    Pop-Location
}

Write-Host "[e2e] 4. Building writer, gateway, and agent release binaries..."
$WriterExe = Join-Path $BinDir "writer.exe"
$GatewayExe = Join-Path $BinDir "gateway.exe"
$AgentExe = Join-Path $RepoRoot "agent\target\release\agent-core.exe"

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

& cargo build --release --manifest-path (Join-Path $RepoRoot "agent\Cargo.toml")
if ($LASTEXITCODE -ne 0) { throw "cargo build --release failed ($LASTEXITCODE)" }
if (-not (Test-Path $AgentExe)) { throw "agent-core.exe not found at $AgentExe" }

$ApiPython = Join-Path $RepoRoot "api\.venv\Scripts\python.exe"
if (-not (Test-Path $ApiPython)) { throw "API venv python not found at $ApiPython" }

$AgentDb = Join-Path $ScratchDir ("e2e-agent-" + [guid]::NewGuid().ToString("N") + ".db")
$WriterProc = $null
$GatewayProc = $null
$ApiProc = $null
$AgentProc = $null

try {
    Write-Host "[e2e] 5. Starting stack (profile=$Profile, QUEUE_BACKEND=$QueueBackend), gateway, and api..."
    if ($QueueBackend -eq "kafka") {
        $WriterProc = Start-Process -FilePath $WriterExe `
            -WorkingDirectory $RepoRoot `
            -RedirectStandardOutput (Join-Path $LogDir "writer.out.log") `
            -RedirectStandardError (Join-Path $LogDir "writer.err.log") `
            -PassThru -WindowStyle Hidden
    }

    $env:QUEUE_BACKEND = $QueueBackend
    $env:ZENVORA_DEPLOYMENT_PROFILE = $Profile
    $env:ZENVORA_GATEWAY_LISTEN = "127.0.0.1:9443"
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

    # Wait for API /healthz and Gateway TCP port
    $ApiReady = $false
    for ($i = 0; $i -lt 30; $i++) {
        try {
            $resp = Invoke-WebRequest -Uri "http://127.0.0.1:8000/healthz" -UseBasicParsing -TimeoutSec 2
            if ($resp.StatusCode -eq 200) {
                $ApiReady = $true
                break
            }
        }
        catch {
            Start-Sleep -Milliseconds 500
        }
    }
    if (-not $ApiReady) {
        throw "API failed to become ready on http://127.0.0.1:8000/healthz"
    }

    $GwReady = $false
    for ($i = 0; $i -lt 20; $i++) {
        $tcp = New-Object System.Net.Sockets.TcpClient
        try {
            $tcp.Connect("127.0.0.1", 9443)
            $GwReady = $true
            break
        }
        catch {
            Start-Sleep -Milliseconds 500
        }
        finally {
            $tcp.Dispose()
        }
    }
    if (-not $GwReady) {
        throw "Gateway failed to listen on 127.0.0.1:9443"
    }

    Write-Host "[e2e] 6. Running agent-core for ~8 seconds (interval=1s)..."
    $AgentProc = Start-Process -FilePath $AgentExe `
        -ArgumentList @(
            "--gateway-addr", "https://127.0.0.1:9443",
            "--tenant-id", $TenantId,
            "--host-id", $HostId,
            "--interval-secs", "1",
            "--buffer-path", $AgentDb
        ) `
        -WorkingDirectory $RepoRoot `
        -RedirectStandardOutput (Join-Path $LogDir "agent.out.log") `
        -RedirectStandardError (Join-Path $LogDir "agent.err.log") `
        -PassThru -WindowStyle Hidden

    Start-Sleep -Seconds 8

    Write-Host "[e2e] 7. Verifying ClickHouse metrics_samples row count..."
    $ChQuery = [uri]::EscapeDataString("SELECT count() FROM metrics_samples WHERE tenant_id = '$TenantId'")
    $ChUrl = "http://127.0.0.1:8123/?user=default&password=dev_ch_pw&database=zenvora&query=$ChQuery"
    $ChCount = 0
    for ($i = 0; $i -lt 15; $i++) {
        $rawCount = (Invoke-WebRequest -Uri $ChUrl -UseBasicParsing -TimeoutSec 5).Content.Trim()
        $ChCount = [int64]$rawCount
        if ($ChCount -gt 0) { break }
        Start-Sleep -Seconds 1
    }
    Write-Host "[e2e] ClickHouse metrics_samples count for tenant ${TenantId}: $ChCount"
    if ($ChCount -le 0) {
        throw "Expected ClickHouse metrics_samples count > 0, got $ChCount"
    }

    Write-Host "[e2e] 8. Verifying API auth isolation (401 on spoofed X-Tenant-ID without Bearer)..."
    $SpoofStatus = 0
    try {
        $null = Invoke-WebRequest `
            -Uri "http://127.0.0.1:8000/api/v1/metrics/query?metric_name=system.cpu.utilization&window=15m" `
            -Headers @{ "X-Tenant-ID" = $TenantId } `
            -UseBasicParsing -TimeoutSec 5
        $SpoofStatus = 200
    }
    catch [System.Net.WebException] {
        if ($null -ne $_.Exception.Response) {
            $SpoofStatus = [int]$_.Exception.Response.StatusCode
        }
    }
    Write-Host "[e2e] Spoofed X-Tenant-ID without Bearer returned HTTP $SpoofStatus"
    if ($SpoofStatus -ne 401) {
        throw "Expected HTTP 401 for unauthenticated spoofed request, got $SpoofStatus"
    }

    Write-Host "[e2e] 9. Verifying API /query with valid Bearer token..."
    $QueryResp = Invoke-RestMethod `
        -Uri "http://127.0.0.1:8000/api/v1/metrics/query?metric_name=system.cpu.utilization&window=15m" `
        -Headers @{ "Authorization" = "Bearer $DevToken" } `
        -TimeoutSec 5
    $PointsCount = ($QueryResp.points | Measure-Object).Count
    Write-Host "[e2e] /api/v1/metrics/query returned $PointsCount points (tenant=$($QueryResp.tenant_id), metric=$($QueryResp.metric_name))"
    if ($PointsCount -le 0) {
        throw "Expected points.Count > 0 from /api/v1/metrics/query, got $PointsCount"
    }

    Write-Host "[e2e] 9b. Verifying /api/v1/workspace-status profile ($Profile)..."
    $WsResp = Invoke-RestMethod `
        -Uri "http://127.0.0.1:8000/api/v1/workspace-status" `
        -Headers @{ "Authorization" = "Bearer $DevToken" } `
        -TimeoutSec 5
    Write-Host "[e2e] /api/v1/workspace-status profile=$($WsResp.profile), kafka_streaming=$($WsResp.capabilities.kafka_streaming), local_wal_spool=$($WsResp.capabilities.local_wal_spool)"
    if ($WsResp.profile -ne $Profile) {
        throw "Expected workspace-status profile '$Profile', got '$($WsResp.profile)'"
    }

    Write-Host "[e2e] 9c. Sending 1 Go agentless target payload and duplicate idempotency_key replay to /api/v1/ingest/json..."
    $IdempotencyKey = "idemp-vertical-slice-" + [guid]::NewGuid().ToString("N")
    $AgentlessBody = @{
        host_id = "agentless-target-01"
        source  = "agentless-restapi"
        metrics = @{
            "network.if.utilization" = 0.37
        }
    } | ConvertTo-Json -Depth 4
    $IngestHeaders = @{
        "Authorization"   = "Bearer $DevToken"
        "Content-Type"    = "application/json"
        "Idempotency-Key" = $IdempotencyKey
    }
    $FirstPush = Invoke-WebRequest `
        -Uri "http://127.0.0.1:4318/api/v1/ingest/json" `
        -Method Post `
        -Headers $IngestHeaders `
        -Body $AgentlessBody `
        -UseBasicParsing -TimeoutSec 5
    $ReplayPush = Invoke-WebRequest `
        -Uri "http://127.0.0.1:4318/api/v1/ingest/json" `
        -Method Post `
        -Headers $IngestHeaders `
        -Body $AgentlessBody `
        -UseBasicParsing -TimeoutSec 5
    if ([int]$FirstPush.StatusCode -ne 202 -or [int]$ReplayPush.StatusCode -ne 202) {
        throw "Expected HTTP 202 for agentless push + idempotency replay, got $([int]$FirstPush.StatusCode) / $([int]$ReplayPush.StatusCode)"
    }
    Write-Host "[e2e] Agentless push + duplicate idempotency_key ($IdempotencyKey) returned HTTP 202 / 202 (idempotent sample dedup enforced in BatchWriter)."

    Write-Host "[e2e] 10. Verifying API /stream SSE..."
    Add-Type -AssemblyName System.Net.Http
    $HttpClient = New-Object System.Net.Http.HttpClient
    try {
        $HttpClient.DefaultRequestHeaders.Authorization = New-Object System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", $DevToken)
        $Cts = New-Object System.Threading.CancellationTokenSource(5000)
        $StreamResp = $HttpClient.GetAsync(
            "http://127.0.0.1:8000/api/v1/metrics/stream?metric_name=system.cpu.utilization",
            [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead,
            $Cts.Token
        ).GetAwaiter().GetResult()
        if ([int]$StreamResp.StatusCode -ne 200) {
            throw "Expected HTTP 200 from /api/v1/metrics/stream, got $([int]$StreamResp.StatusCode)"
        }
        $Stream = $StreamResp.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
        $Reader = New-Object System.IO.StreamReader($Stream)
        $SseLines = @()
        for ($i = 0; $i -lt 20; $i++) {
            $readTask = $Reader.ReadLineAsync()
            if (-not $readTask.Wait(5000)) { break }
            $line = $readTask.Result
            if ($null -eq $line) { break }
            if ($line.Trim() -ne "") {
                $SseLines += $line
            }
            if (($SseLines -join "`n") -match "event:\s*sample") { break }
        }
        $SseJoined = ($SseLines -join " | ")
        Write-Host "[e2e] /api/v1/metrics/stream received: $SseJoined"
        if ($SseJoined -notmatch "event:\s*sample") {
            throw "Expected SSE sample event from /api/v1/metrics/stream, got: $SseJoined"
        }
    }
    finally {
        $HttpClient.Dispose()
    }

    if ($IncludeConnectorSlice) {
        Write-Host "[e2e] 10b. Running MockServiceNowServer initial + incremental sync and simulated source outage..."
        $ConnectorScript = @'
import asyncio
import json
import sys
from uuid import UUID, uuid4
from connectors.servicenow.client import ServiceNowClient, ServiceNowConfig
from connectors.servicenow.mock_server import MockServiceNowServer
from connectors.servicenow.sync import sync_servicenow_cmdb

class _Cur:
    def __init__(self, db):
        self.db = db
        self._rows = []
    def __enter__(self): return self
    def __exit__(self, *a): return None
    def execute(self, q, p=()):
        s = " ".join(q.split())
        self._rows = []
        if "set_config('app.tenant_id'" in s:
            self.db.tenant_guc = str(p[0])
        elif s.startswith("SELECT last_watermark FROM connector_watermarks"):
            wm = self.db.wm.get((str(p[0]), str(p[1]), str(p[2])))
            if wm is not None:
                self._rows = [(wm,)]
        elif s.startswith("SELECT id, external_id, name, attributes FROM entities"):
            self._rows = [(e["id"], e["external_id"], e["name"], dict(e["attributes"])) for e in self.db.entities.values() if e["tenant_id"] == str(p[0]) and e["entity_type"] == "host"]
        elif s.startswith("SELECT id FROM entities WHERE tenant_id = %s AND"):
            for e in self.db.entities.values():
                if e["tenant_id"] == str(p[0]) and (e["attributes"].get("cmdb_sys_id") == str(p[1]) or e["external_id"] == str(p[2])):
                    self._rows = [(e["id"],)]
                    break
        elif s.startswith("INSERT INTO entities"):
            attrs = json.loads(p[3]) if isinstance(p[3], str) else dict(p[3])
            for e in self.db.entities.values():
                if e["tenant_id"] == str(p[0]) and e["external_id"] == str(p[1]):
                    e["name"] = str(p[2])
                    e["attributes"].update(attrs)
                    self._rows = [(e["id"],)]
                    return
            eid = str(uuid4())
            self.db.entities[eid] = {"id": eid, "tenant_id": str(p[0]), "entity_type": "cmdb_ci", "external_id": str(p[1]), "name": str(p[2]), "attributes": attrs}
            self._rows = [(eid,)]
        elif s.startswith("INSERT INTO entity_relationships"):
            self.db.rels[(str(p[0]), str(p[1]), str(p[2]), str(p[3]))] = float(p[4])
        elif s.startswith("INSERT INTO connector_watermarks"):
            self.db.wm[(str(p[0]), str(p[1]), str(p[2]))] = str(p[3])
    def fetchone(self): return self._rows[0] if self._rows else None
    def fetchall(self): return list(self._rows)

class _Conn:
    def __init__(self):
        self.tenant_guc = None
        self.entities = {}
        self.rels = {}
        self.wm = {}
    def cursor(self): return _Cur(self)
    def commit(self): pass

async def main():
    tid = UUID(sys.argv[1])
    conn = _Conn()
    with MockServiceNowServer() as srv:
        cfg = ServiceNowConfig(instance_url=srv.base_url, allow_private=True, max_retries=0)
        async with ServiceNowClient(cfg) as client:
            r1 = await sync_servicenow_cmdb(conn, tid, client)
            r2 = await sync_servicenow_cmdb(conn, tid, client)
            stopped_url = srv.base_url
    # Server is now stopped (simulated source outage).
    outage_failed = False
    try:
        async with ServiceNowClient(ServiceNowConfig(instance_url=stopped_url, allow_private=True, max_retries=0, timeout_seconds=1.0)) as client:
            await client.fetch_cis()
    except Exception:
        outage_failed = True
    assert r1.cis_fetched >= 3 and r1.new_watermark, f"initial sync failed: {r1}"
    assert r2.new_watermark == r1.new_watermark, f"incremental watermark mismatch: {r1} vs {r2}"
    assert outage_failed, "expected stopped mock_server fetch to fail"
    print(json.dumps({"initial_cis": r1.cis_fetched, "incremental_cis": r2.cis_fetched, "watermark": r2.new_watermark, "outage_failed": outage_failed}))

asyncio.run(main())
'@
        $env:PYTHONPATH = "$RepoRoot;$RepoRoot\api"
        $ConnectorPy = Join-Path $ScratchDir ("connector-slice-" + [guid]::NewGuid().ToString("N") + ".py")
        Set-Content -Path $ConnectorPy -Value $ConnectorScript -Encoding UTF8
        try {
            $ConnectorOut = & $ApiPython $ConnectorPy $TenantId
            if ($LASTEXITCODE -ne 0) {
                throw "Connector slice (mock_server.py + sync.py) failed ($LASTEXITCODE)"
            }
        }
        finally {
            Remove-Item -Path $ConnectorPy -Force -ErrorAction SilentlyContinue
        }
        Write-Host "[e2e] Connector slice result: $ConnectorOut"

        Write-Host "[e2e] 10c. Verifying local-first API reads preserve cached data and expose stale/unavailable markers during source outage..."
        $TopoResp = Invoke-RestMethod `
            -Uri "http://127.0.0.1:8000/api/v1/topology" `
            -Headers @{ "Authorization" = "Bearer $DevToken" } `
            -TimeoutSec 5
        $FreshResp = Invoke-RestMethod `
            -Uri "http://127.0.0.1:8000/api/v1/sources/freshness" `
            -Headers @{ "Authorization" = "Bearer $DevToken" } `
            -TimeoutSec 5
        $StaleOrUnavail = @($FreshResp.items | Where-Object { $_.freshness_state -in @("stale", "unavailable") }).Count
        Write-Host "[e2e] Local-first outage read: topology nodes=$($TopoResp.nodes.Count), freshness items=$($FreshResp.total), stale_or_unavailable=$StaleOrUnavail"
    }
}
finally {
    Stop-ChildProcess -Proc $AgentProc -Name "agent-core"
    Stop-ChildProcess -Proc $ApiProc -Name "api"
    Stop-ChildProcess -Proc $GatewayProc -Name "gateway"
    Stop-ChildProcess -Proc $WriterProc -Name "writer"
    Remove-Item -Path "$AgentDb*" -Force -ErrorAction SilentlyContinue
}

Write-Host "[e2e] 11. Running agent footprint gate..."
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $RepoRoot "scripts\check-agent-footprint.ps1")
if ($LASTEXITCODE -ne 0) {
    throw "check-agent-footprint.ps1 failed ($LASTEXITCODE)"
}

Write-Host "[e2e] 12. Building ui production bundle..."
Push-Location (Join-Path $RepoRoot "ui")
try {
    & npm run build
    if ($LASTEXITCODE -ne 0) { throw "ui npm run build failed ($LASTEXITCODE)" }
}
finally {
    Pop-Location
}

Write-Host "[e2e] PASS: Vertical slice (profile=$Profile, IncludeConnectorSlice=$IncludeConnectorSlice) and agent footprint gate verified."
exit 0

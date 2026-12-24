$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ComposeFile = Join-Path $RepoRoot "deploy\compose\compose.yml"
$ScratchDir = Join-Path $RepoRoot "ai-workspace\scratch"
$BinDir = Join-Path $ScratchDir "phase3-bin"
$LogDir = Join-Path $ScratchDir "phase3-logs"
$MidpointMarker = Join-Path $ScratchDir ("phase3-midpoint-" + [guid]::NewGuid().ToString("N") + ".txt")

New-Item -ItemType Directory -Path $BinDir -Force | Out-Null
New-Item -ItemType Directory -Path $LogDir -Force | Out-Null

$TenantId = "00000000-0000-0000-0000-000000000001"
$HostId = "dev-host-01"

function Stop-TrackedProcess {
    param([System.Diagnostics.Process]$Proc, [string]$Name)
    if ($null -ne $Proc -and -not $Proc.HasExited) {
        Write-Host "[scale] Stopping $Name (PID $($Proc.Id))..."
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

Write-Host "[scale] 1. Starting Podman Compose (standard profile)..."
& podman compose -f $ComposeFile --profile standard up -d --wait
if ($LASTEXITCODE -ne 0) {
    throw "podman compose up failed with exit code $LASTEXITCODE"
}

Write-Host "[scale] 2. Running storage migrations and idempotent seed..."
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

Write-Host "[scale] 3. Generating dev mTLS PKI into deploy/certs/..."
Push-Location (Join-Path $RepoRoot "gateway")
try {
    & go run ./cmd/pki --out-dir ../deploy/certs --tenant-id $TenantId --host-id $HostId
    if ($LASTEXITCODE -ne 0) { throw "pki generation failed ($LASTEXITCODE)" }
}
finally {
    Pop-Location
}

Write-Host "[scale] 4. Building writer, gateway, and load test binaries..."
$WriterExe = Join-Path $BinDir "writer.exe"
$GatewayExe = Join-Path $BinDir "gateway.exe"
$LoadExe = Join-Path $BinDir "load.exe"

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

Push-Location (Join-Path $RepoRoot "tests")
try {
    & go build -o $LoadExe ./load
    if ($LASTEXITCODE -ne 0) { throw "build load test binary failed ($LASTEXITCODE)" }
}
finally {
    Pop-Location
}

$ApiPython = Join-Path $RepoRoot "api\.venv\Scripts\python.exe"
if (-not (Test-Path $ApiPython)) { throw "API venv python not found at $ApiPython" }

$WriterProc = $null
$GatewayProc = $null
$ApiProc = $null
$LoadProc = $null

function Start-Writer {
    return Start-Process -FilePath $WriterExe `
        -WorkingDirectory $RepoRoot `
        -RedirectStandardOutput (Join-Path $LogDir "writer.out.log") `
        -RedirectStandardError (Join-Path $LogDir "writer.err.log") `
        -PassThru -WindowStyle Hidden
}

function Start-Gateway {
    $env:QUEUE_BACKEND = "kafka"
    $env:ZENVORA_GATEWAY_LISTEN = "127.0.0.1:9443"
    return Start-Process -FilePath $GatewayExe `
        -WorkingDirectory $RepoRoot `
        -RedirectStandardOutput (Join-Path $LogDir "gateway.out.log") `
        -RedirectStandardError (Join-Path $LogDir "gateway.err.log") `
        -PassThru -WindowStyle Hidden
}

try {
    Write-Host "[scale] 5. Starting storage/writer, gateway, and api..."
    $WriterProc = Start-Writer
    $GatewayProc = Start-Gateway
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

    # Allow storage/writer to join consumer group and drain any prior-run backlog before baseline snapshot.
    Start-Sleep -Seconds 3

    Write-Host "[scale] 6. Running 1,000-host load test (>= 50k metrics/sec) with mid-stream gateway/writer restart..."
    $LoadOut = Join-Path $LogDir "load.out.log"
    $LoadErr = Join-Path $LogDir "load.err.log"
    $LoadProc = Start-Process -FilePath $LoadExe `
        -ArgumentList @(
            "-hosts", "1000",
            "-samples-per-batch", "100",
            "-batches-per-host", "1",
            "-tail-batches-per-host", "1",
            "-tail-pause", "1s",
            "-workers", "100",
            "-min-rate", "50000",
            "-verify-clickhouse",
            "-settle-timeout", "90s",
            "-midpoint-marker", $MidpointMarker
        ) `
        -WorkingDirectory $RepoRoot `
        -RedirectStandardOutput $LoadOut `
        -RedirectStandardError $LoadErr `
        -PassThru -WindowStyle Hidden
    $null = $LoadProc.Handle

    $MidpointSeen = $false
    for ($i = 0; $i -lt 120; $i++) {
        if (Test-Path $MidpointMarker) {
            $MidpointSeen = $true
            break
        }
        if ($LoadProc.HasExited) {
            break
        }
        Start-Sleep -Milliseconds 250
    }

    if ($MidpointSeen) {
        $BurstRate = (Get-Content $MidpointMarker -Raw).Trim()
        Write-Host "[scale] Midpoint reached (burst rate: $BurstRate metrics/sec). Restarting gateway and storage/writer..."
        Stop-TrackedProcess -Proc $GatewayProc -Name "gateway"
        Stop-TrackedProcess -Proc $WriterProc -Name "storage/writer"
        $WriterProc = Start-Writer
        $GatewayProc = Start-Gateway
        if (-not (Wait-TcpPort -HostName "127.0.0.1" -Port 9443 -Retries 30)) {
            throw "Gateway failed to restart on 127.0.0.1:9443"
        }
        Write-Host "[scale] Gateway and storage/writer restarted."
    }

    $LoadProc.WaitForExit()
    Write-Host "[scale] --- load.exe output ---"
    if (Test-Path $LoadOut) { Get-Content $LoadOut }
    if (Test-Path $LoadErr) { Get-Content $LoadErr }
    if ($LoadProc.ExitCode -ne 0) {
        throw "load.exe failed with exit code $($LoadProc.ExitCode)"
    }

    Write-Host "[scale] 7. Running live cross-tenant isolation suite (ZENVORA_INTEGRATION=1)..."
    $env:ZENVORA_INTEGRATION = "1"
    Push-Location (Join-Path $RepoRoot "tests")
    try {
        & go test -v ./isolation/...
        if ($LASTEXITCODE -ne 0) {
            throw "Cross-tenant isolation tests failed with exit code $LASTEXITCODE"
        }
    }
    finally {
        Remove-Item Env:ZENVORA_INTEGRATION -ErrorAction SilentlyContinue
        Pop-Location
    }

    Write-Host "[scale] PHASE 3 SCALE & ISOLATION GATE PASSED"
}
finally {
    Stop-TrackedProcess -Proc $LoadProc -Name "load"
    Stop-TrackedProcess -Proc $ApiProc -Name "api"
    Stop-TrackedProcess -Proc $GatewayProc -Name "gateway"
    Stop-TrackedProcess -Proc $WriterProc -Name "storage/writer"
    Remove-Item -Path $MidpointMarker -Force -ErrorAction SilentlyContinue
}

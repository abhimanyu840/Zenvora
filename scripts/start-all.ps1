<#
.SYNOPSIS
Starts the full Zenvora local dev stack in one go:
  1. Podman Compose (Kafka, ClickHouse, Postgres+pgvector, Valkey, SeaweedFS)
  2. Storage migrations & dev seed
  3. Dev PKI certs (if missing)
  4. Go ingestion gateway (gateway/)
  5. Python FastAPI control plane (api/)
  6. React/Vite frontend (ui/)
#>

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$LogDir = Join-Path $RepoRoot "ai-workspace\logs\start-all"
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

$ports = @(5173, 8000, 9443, 4317, 4318)

function Stop-AppTree {
    param([int]$ProcessId)
    if ($ProcessId -le 0) { return }
    $prev = $ErrorActionPreference
    $ErrorActionPreference = "SilentlyContinue"
    try {
        & taskkill /F /T /PID $ProcessId 2>&1 | Out-Null
    } finally {
        $ErrorActionPreference = $prev
    }
}

function Clear-AppPorts {
    $conns = Get-NetTCPConnection -LocalPort $ports -State Listen -ErrorAction SilentlyContinue
    foreach ($c in $conns) {
        Stop-AppTree -ProcessId $c.OwningProcess
    }
}

$procs = @()

try {
    Clear-AppPorts
    Write-Host "[1/6] Starting Podman Compose (standard profile)..." -ForegroundColor Cyan
    & podman compose -f (Join-Path $RepoRoot "deploy\compose\compose.yml") --profile standard up -d --wait
    if ($LASTEXITCODE -ne 0) { throw "podman compose up failed ($LASTEXITCODE)" }

    Write-Host "[2/6] Running storage migrations & seed..." -ForegroundColor Cyan
    Push-Location (Join-Path $RepoRoot "storage")
    try {
        & go run ./cmd/migrate up
        if ($LASTEXITCODE -ne 0) { throw "migrate up failed ($LASTEXITCODE)" }
        & go run ./cmd/migrate seed --allow-dev-seed
        if ($LASTEXITCODE -ne 0) { throw "migrate seed failed ($LASTEXITCODE)" }
    } finally {
        Pop-Location
    }

    $CertDir = Join-Path $RepoRoot "deploy\certs"
    if (-not (Test-Path (Join-Path $CertDir "ca.crt"))) {
        Write-Host "[3/6] Generating dev PKI certs..." -ForegroundColor Cyan
        Push-Location (Join-Path $RepoRoot "gateway")
        try {
            & go run ./cmd/pki --out-dir ../deploy/certs --tenant-id 11111111-1111-1111-1111-111111111111 --host-id tenantA-host-01
            if ($LASTEXITCODE -ne 0) { throw "pki generation failed ($LASTEXITCODE)" }
        } finally {
            Pop-Location
        }
    } else {
        Write-Host "[3/6] Dev PKI certs already exist, skipping." -ForegroundColor DarkGray
    }

    Write-Host "[4/6] Starting Go ingestion gateway..." -ForegroundColor Cyan
    $env:ZENVORA_TLS_CA = Join-Path $CertDir "ca.crt"
    $env:ZENVORA_TLS_CERT = Join-Path $CertDir "gateway.crt"
    $env:ZENVORA_TLS_KEY = Join-Path $CertDir "gateway.key"
    $gwProc = Start-Process -FilePath "go" -ArgumentList @("run", "./cmd/gateway") `
        -WorkingDirectory (Join-Path $RepoRoot "gateway") `
        -RedirectStandardOutput (Join-Path $LogDir "gateway.out.log") `
        -RedirectStandardError (Join-Path $LogDir "gateway.err.log") `
        -PassThru -WindowStyle Hidden
    $procs += $gwProc

    Write-Host "[5/6] Starting Python FastAPI control plane (127.0.0.1:8000)..." -ForegroundColor Cyan
    $env:PYTHONPATH = if ($env:PYTHONPATH) { "$RepoRoot;$env:PYTHONPATH" } else { $RepoRoot }
    $venvPy = Join-Path $RepoRoot "api\.venv\Scripts\python.exe"
    $apiPy = if (Test-Path $venvPy) { $venvPy } else { "python" }
    $apiProc = Start-Process -FilePath $apiPy -ArgumentList @("-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8000", "--reload") `
        -WorkingDirectory (Join-Path $RepoRoot "api") `
        -RedirectStandardOutput (Join-Path $LogDir "api.out.log") `
        -RedirectStandardError (Join-Path $LogDir "api.err.log") `
        -PassThru -WindowStyle Hidden
    $procs += $apiProc

    Write-Host "[6/6] Starting Vite frontend (ui/)..." -ForegroundColor Cyan
    $uiProc = Start-Process -FilePath "npm.cmd" -ArgumentList @("run", "dev", "--", "--bypass-lock") `
        -WorkingDirectory (Join-Path $RepoRoot "ui") `
        -RedirectStandardOutput (Join-Path $LogDir "ui.out.log") `
        -RedirectStandardError (Join-Path $LogDir "ui.err.log") `
        -PassThru -WindowStyle Hidden
    $procs += $uiProc

    Write-Host ""
    Write-Host "Zenvora stack is running!" -ForegroundColor Green
    Write-Host "  Frontend : http://localhost:5173"
    Write-Host "  API      : http://127.0.0.1:8000 (docs: http://127.0.0.1:8000/docs)"
    Write-Host "  Gateway  : mTLS :9443 | OTLP gRPC :4317 | OTLP HTTP :4318"
    Write-Host "  Logs     : $LogDir"
    Write-Host ""
    Write-Host "Press Ctrl+C to stop all app processes (Podman containers stay up)." -ForegroundColor Yellow

    while ($true) {
        Start-Sleep -Seconds 2
        foreach ($p in $procs) {
            if ($p.HasExited) {
                Write-Warning "Process PID $($p.Id) exited with code $($p.ExitCode). Check logs in $LogDir."
                return
            }
        }
    }
} finally {
    Write-Host "`nStopping Zenvora app processes and freeing ports..." -ForegroundColor Yellow
    foreach ($p in $procs) {
        if ($p -and -not $p.HasExited) {
            Stop-AppTree -ProcessId $p.Id
        }
    }
    Clear-AppPorts
}

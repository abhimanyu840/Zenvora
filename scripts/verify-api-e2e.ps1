param(
    [switch]$Quick,
    [int]$ApiPort = 18000,
    [int]$GatewayHttpPort = 14318,
    [int]$GatewayGrpcPort = 19443,
    [int]$GatewayOtlpPort = 14317,
    [int]$JwksPort = 18089
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$LogDir = Join-Path $RepoRoot "ai-workspace\scratch\e2e-logs"
$BinDir = Join-Path $RepoRoot "ai-workspace\scratch\e2e-bin"
New-Item -ItemType Directory -Path $LogDir, $BinDir -Force | Out-Null

Write-Host "[api-e2e] 1. Starting Podman Compose (standard profile)..."
& podman compose -f (Join-Path $RepoRoot "deploy\compose\compose.yml") --profile standard up -d --wait
if ($LASTEXITCODE -ne 0) { throw "podman compose up failed" }

Write-Host "[api-e2e] 2. Running storage migrations & seed..."
Push-Location (Join-Path $RepoRoot "storage")
try {
    & go run ./cmd/migrate up
    & go run ./cmd/migrate seed --allow-dev-seed
} finally { Pop-Location }

Push-Location (Join-Path $RepoRoot "gateway")
try {
    & go run ./cmd/pki --out-dir ../deploy/certs --tenant-id 11111111-1111-1111-1111-111111111111 --host-id tenantA-host-01
    & go build -o (Join-Path $BinDir "gateway.exe") ./cmd/gateway
} finally { Pop-Location }

Push-Location (Join-Path $RepoRoot "storage")
try {
    & go build -o (Join-Path $BinDir "writer.exe") ./cmd/writer
} finally { Pop-Location }

$ApiPy = Join-Path $RepoRoot "api\.venv\Scripts\python.exe"
Write-Host "[api-e2e] 3. Seeding E2E tenants, roles, OIDC JWKS, and telemetry..."
& $ApiPy (Join-Path $RepoRoot "tests\api\seed.py")
if ($LASTEXITCODE -ne 0) { throw "seed.py failed" }

$env:QUEUE_BACKEND = "kafka"
$env:ZENVORA_KAFKA_TOPIC = "zenvora.metrics.e2e"
$env:ZENVORA_KAFKA_GROUP = "zenvora-writer-e2e-" + ([guid]::NewGuid().ToString("N").Substring(0, 8))
$env:PYTHONPATH = "$RepoRoot;$RepoRoot\api"
$env:ZENVORA_GATEWAY_LISTEN = "127.0.0.1:$GatewayGrpcPort"
$env:ZENVORA_OTLP_GRPC_LISTEN = "127.0.0.1:$GatewayOtlpPort"
$env:ZENVORA_OTLP_HTTP_LISTEN = "127.0.0.1:$GatewayHttpPort"
$env:ZENVORA_OIDC_ISSUER = "https://e2e-oidc.local"
$env:ZENVORA_OIDC_AUDIENCE = "zenvora-api"
$env:ZENVORA_OIDC_JWKS_URL = "http://127.0.0.1:$JwksPort/oidc_jwks.json"
$env:ZENVORA_ALLOW_PRIVATE_SSO_URLS = "true"
$env:ZENVORA_SAML_ENABLED = "true"
$env:ZENVORA_API_URL = "http://127.0.0.1:$ApiPort"
$env:ZENVORA_GATEWAY_HTTP_URL = "http://127.0.0.1:$GatewayHttpPort"

$jwksProc = Start-Process -FilePath $ApiPy -ArgumentList @("-m","http.server","$JwksPort","--bind","127.0.0.1","--directory",(Join-Path $RepoRoot "ai-workspace\e2e-seed")) -PassThru -WindowStyle Hidden
$writerProc = Start-Process -FilePath (Join-Path $BinDir "writer.exe") -WorkingDirectory $RepoRoot -RedirectStandardOutput (Join-Path $LogDir "writer.out.log") -RedirectStandardError (Join-Path $LogDir "writer.err.log") -PassThru -WindowStyle Hidden
$gwProc = Start-Process -FilePath (Join-Path $BinDir "gateway.exe") -WorkingDirectory $RepoRoot -RedirectStandardOutput (Join-Path $LogDir "gateway.out.log") -RedirectStandardError (Join-Path $LogDir "gateway.err.log") -PassThru -WindowStyle Hidden
$apiProc = Start-Process -FilePath $ApiPy -ArgumentList @("-m","uvicorn","app.main:app","--host","127.0.0.1","--port","$ApiPort") -WorkingDirectory (Join-Path $RepoRoot "api") -RedirectStandardOutput (Join-Path $LogDir "api.out.log") -RedirectStandardError (Join-Path $LogDir "api.err.log") -PassThru -WindowStyle Hidden

try {
    for ($i = 0; $i -lt 40; $i++) {
        $ok1 = $false; $ok2 = $false
        try { if ((Invoke-WebRequest -Uri "http://127.0.0.1:$ApiPort/healthz" -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200) { $ok1 = $true } } catch {}
        try { if ((Invoke-WebRequest -Uri "http://127.0.0.1:$GatewayHttpPort/healthz" -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200) { $ok2 = $true } } catch {}
        if ($ok1 -and $ok2) { break }
        Start-Sleep -Milliseconds 500
    }
    if (-not ($ok1 -and $ok2)) { throw "Services failed health check" }

    if ($Quick) {
        & $ApiPy -m pytest tests\api\pytest\test_contract_openapi.py -v
        if ($LASTEXITCODE -ne 0) { throw "pytest quick failed" }
    } else {
        & $ApiPy -m pytest tests\api\pytest -v --junitxml=tests\api\newman\reports\pytest-api.xml
        if ($LASTEXITCODE -ne 0) { throw "pytest full failed" }
    }

    & powershell -ExecutionPolicy Bypass -File tests\api\newman\run.ps1 -BaseUrl "http://127.0.0.1:$ApiPort" -GatewayHttpUrl "http://127.0.0.1:$GatewayHttpPort"
    if ($LASTEXITCODE -ne 0) { throw "Newman failed" }
} finally {
    foreach ($p in @($apiProc, $gwProc, $writerProc, $jwksProc)) {
        if ($p -and -not $p.HasExited) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
    }
}

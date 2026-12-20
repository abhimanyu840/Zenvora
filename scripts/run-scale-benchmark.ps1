param(
    [Parameter(Mandatory = $false)]
    [ValidateSet("smoke", "1h-500k", "24h-soak", "churn-1m")]
    [string]$Profile = "smoke",

    [Parameter(Mandatory = $false)]
    [string]$GatewayAddr = "127.0.0.1:9443",

    [Parameter(Mandatory = $false)]
    [string]$GatewayMetricsUrl = "http://127.0.0.1:8081/metrics",

    [Parameter(Mandatory = $false)]
    [string]$WriterMetricsUrl = "http://127.0.0.1:8083/metrics",

    [Parameter(Mandatory = $false)]
    [string]$ApiUrl = "http://127.0.0.1:8000",

    [Parameter(Mandatory = $false)]
    [string]$ClickHouseDsn = "clickhouse://default:dev_ch_pw@127.0.0.1:9000/zenvora",

    [Parameter(Mandatory = $false)]
    [switch]$VerifyClickHouse
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ReportDir = Join-Path $RepoRoot "ai-workspace\scale-reports"
New-Item -ItemType Directory -Path $ReportDir -Force | Out-Null

$Timestamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddTHHmmssZ")
$JsonReport = Join-Path $ReportDir "$Timestamp-$Profile.json"
$MdReport = Join-Path $ReportDir "$Timestamp-$Profile.md"

if ($Profile -ne "smoke") {
    $Msg = "PENDING_RUN: Profile '$Profile' is refused on Windows. Full 500k metrics/sec 1h, 24h soak, and 1M+ series churn benchmarks require dedicated Linux benchmark hardware via: bash scripts/run-scale-benchmark.sh --profile $Profile"
    $Md = @"
# Zenvora Scale Benchmark Report ($Profile)

- **Timestamp (UTC):** $Timestamp
- **Profile:** ``$Profile``
- **Status:** ``PENDING_RUN``
- **Reason:** $Msg
"@
    Set-Content -Path $MdReport -Value $Md -Encoding UTF8
    Write-Error $Msg
    exit 2
}

function Test-TcpPort {
    param([string]$Endpoint)
    $parts = $Endpoint.Split(":")
    if ($parts.Length -lt 2) {
        return $false
    }
    $hostName = $parts[0]
    $port = 0
    if (-not [int]::TryParse($parts[$parts.Length - 1], [ref]$port)) {
        return $false
    }
    $tcp = New-Object System.Net.Sockets.TcpClient
    try {
        $ar = $tcp.BeginConnect($hostName, $port, $null, $null)
        if (-not $ar.AsyncWaitHandle.WaitOne(1000, $false)) {
            return $false
        }
        $tcp.EndConnect($ar)
        return $true
    }
    catch {
        return $false
    }
    finally {
        $tcp.Dispose()
    }
}

$TokenStatus = "unset"
if (-not [string]::IsNullOrWhiteSpace($env:ZENVORA_API_TOKEN)) {
    $TokenStatus = "set"
}

$CaCert = if ($env:ZENVORA_CA_CERT) { $env:ZENVORA_CA_CERT } else { Join-Path $RepoRoot "deploy\certs\ca.crt" }
$CaKey = if ($env:ZENVORA_CA_KEY) { $env:ZENVORA_CA_KEY } else { Join-Path $RepoRoot "deploy\certs\ca.key" }

$GatewayReachable = Test-TcpPort -Endpoint $GatewayAddr
$CertsPresent = (Test-Path $CaCert) -and (Test-Path $CaKey)

if (-not $GatewayReachable -or -not $CertsPresent) {
    $Reasons = @()
    if (-not $GatewayReachable) { $Reasons += "gateway unreachable at $GatewayAddr (local Compose stack not running)" }
    if (-not $CertsPresent) { $Reasons += "dev CA certs missing at $CaCert / $CaKey" }
    $ReasonText = $Reasons -join "; "
    Write-Host "SKIPPED: $ReasonText"
    Write-Host "Note: Full 500k metrics/sec 1h and 24h soak remain PENDING_RUN on dedicated Linux benchmark hardware (scripts/run-scale-benchmark.sh)."

    $SkipJson = [ordered]@{
        mode = "smoke"
        timestamp = $Timestamp
        status = "SKIPPED"
        reason = $ReasonText
        target_hardware_status = "PENDING_RUN"
        api_token_present = ($TokenStatus -eq "set")
    } | ConvertTo-Json -Depth 4
    Set-Content -Path $JsonReport -Value $SkipJson -Encoding UTF8

    $SkipMd = @"
# Zenvora Scale Benchmark Report (smoke)

- **Timestamp (UTC):** $Timestamp
- **Profile:** ``smoke``
- **Status:** ``SKIPPED``
- **Reason:** $ReasonText
- **API Token Present:** ``$TokenStatus`` (value never logged)
- **Target Hardware (1h-500k, 24h-soak, churn-1m):** ``PENDING_RUN`` (run ``bash scripts/run-scale-benchmark.sh --profile <profile>`` on dedicated Linux benchmark hardware)
- **JSON Report:** ``$JsonReport``
"@
    Set-Content -Path $MdReport -Value $SkipMd -Encoding UTF8
    exit 0
}

Write-Host "[bench] Running Windows scaled-down smoke benchmark against $GatewayAddr (api_token=$TokenStatus)..."
Write-Host "[bench] Note: Full 500k metrics/sec 1h and 24h soak require dedicated Linux benchmark hardware (PENDING_RUN)."

$LoadArgs = @(
    "run", "./load",
    "--hosts", "100",
    "--samples-per-batch", "100",
    "--workers", "16",
    "--duration", "30s",
    "--target-rps", "10000",
    "--max-drop-rate", "0.001",
    "--gateway-addr", $GatewayAddr,
    "--ca-cert", $CaCert,
    "--ca-key", $CaKey,
    "--ch-dsn", $ClickHouseDsn,
    "--gateway-metrics-url", $GatewayMetricsUrl,
    "--writer-metrics-url", $WriterMetricsUrl,
    "--api-url", $ApiUrl,
    "--report-path", $JsonReport,
    "--profile-stages"
)
if ($VerifyClickHouse) {
    $LoadArgs += "--verify-clickhouse"
}
if (-not [string]::IsNullOrWhiteSpace($env:ZENVORA_TENANT_ID)) {
    $LoadArgs += @("--tenant-id", $env:ZENVORA_TENANT_ID)
}

Push-Location (Join-Path $RepoRoot "tests")
$ExitCode = 0
try {
    & go @LoadArgs
    $ExitCode = $LASTEXITCODE
}
finally {
    Pop-Location
}

$Status = if ($ExitCode -eq 0) { "PASS" } else { "FAIL" }
$Md = @"
# Zenvora Scale Benchmark Report (smoke)

- **Timestamp (UTC):** $Timestamp
- **Profile:** ``smoke``
- **Status:** ``$Status`` (exit code $ExitCode)
- **Host:** Windows PowerShell ($($PSVersionTable.PSVersion.ToString()))
- **API Token Present:** ``$TokenStatus`` (value never logged)
- **JSON Report:** ``$JsonReport``
- **Target Hardware (1h-500k, 24h-soak, churn-1m):** ``PENDING_RUN`` (run ``bash scripts/run-scale-benchmark.sh --profile <profile>`` on dedicated Linux benchmark hardware)
"@
Set-Content -Path $MdReport -Value $Md -Encoding UTF8

Write-Host "[bench] completed status=$Status exit_code=$ExitCode summary=$MdReport"
exit $ExitCode

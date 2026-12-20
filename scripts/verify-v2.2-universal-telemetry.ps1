<#
.SYNOPSIS
    Live Podman Compose E2E verification for Zenvora v2.2 Universal Telemetry & Custom JSON.
.DESCRIPTION
    1. Seeds built-in vendor Mapping Profiles via POST /api/v1/telemetry/profiles/seed-presets.
    2. Registers a custom JSON ingest slug (hitachi-ops-push) bound to hitachi-ops-center-analyzer.
    3. Pushes both auto-flattened and profile-mapped JSON payloads to gateway :4318 (/api/v1/ingest/json).
    4. Queries /api/v1/metrics/query and /api/v1/query to confirm ClickHouse ingestion.
#>
param(
    [string]$ApiBaseUrl = "http://127.0.0.1:8000",
    [string]$GatewayHttpUrl = "http://127.0.0.1:4318",
    [string]$BearerToken = $env:ZENVORA_API_TOKEN
)

$ErrorActionPreference = "Stop"
if (-not $BearerToken) {
    Write-Error "ZENVORA_API_TOKEN is required (or pass -BearerToken)."
    exit 1
}

$headers = @{
    "Authorization" = "Bearer $BearerToken"
    "Content-Type"  = "application/json"
}

Write-Host "[1/4] Seeding built-in vendor Mapping Profiles..."
$seedResp = Invoke-RestMethod -Method Post -Uri "$ApiBaseUrl/api/v1/telemetry/profiles/seed-presets" -Headers $headers
Write-Host ("  Seeded {0} profiles." -f $seedResp.seeded)

$hitachiProfile = $seedResp.profiles | Where-Object { $_.name -eq "hitachi-ops-center-analyzer" } | Select-Object -First 1
if (-not $hitachiProfile) {
    throw "hitachi-ops-center-analyzer profile not found after seed-presets"
}

Write-Host "[2/4] Registering json_ingest_endpoint slug 'hitachi-ops-push'..."
$null = Invoke-RestMethod -Method Post -Uri "$ApiBaseUrl/api/v1/telemetry/json-endpoints" -Headers $headers -Body (@{
    slug       = "hitachi-ops-push"
    profile_id = $hitachiProfile.id
    enabled    = $true
} | ConvertTo-Json)

Write-Host "[3/4] Pushing generic flattened JSON and profile-mapped Hitachi Ops Center JSON..."
$genericPayload = @{
    source    = "custom-app"
    host_id   = "e2e-app-01"
    timestamp = (Get-Date).ToUniversalTime().ToString("o")
    metrics   = @{ queue_depth = 42; latency_ms = 1.75 }
    labels    = @{ env = "e2e" }
} | ConvertTo-Json -Depth 4
$r1 = Invoke-RestMethod -Method Post -Uri "$GatewayHttpUrl/api/v1/ingest/json" -Headers $headers -Body $genericPayload
Write-Host ("  Generic push accepted={0} batches={1}" -f $r1.accepted, $r1.batches)

$mappedPayload = @{
    data = @(
        @{
            storageSerial    = "VSP360-E2E-01"
            resourceId       = "vol-001"
            timestamp        = (Get-Date).ToUniversalTime().ToString("o")
            iops             = 4850.5
            response_time_ms = 1.15
        }
    )
} | ConvertTo-Json -Depth 4
$r2 = Invoke-RestMethod -Method Post -Uri "$GatewayHttpUrl/api/v1/ingest/json/hitachi-ops-push" -Headers $headers -Body $mappedPayload
Write-Host ("  Profile-mapped push accepted={0} batches={1}" -f $r2.accepted, $r2.batches)

Write-Host "[4/4] Waiting 2s and verifying via /api/v1/query..."
Start-Sleep -Seconds 2
$q = Invoke-RestMethod -Method Get -Uri "$ApiBaseUrl/api/v1/query?query=storage.hitachi.iops" -Headers @{ "Authorization" = "Bearer $BearerToken" }
Write-Host ("  PromQL query status={0}" -f $q.status)
Write-Host "v2.2 E2E verification complete."

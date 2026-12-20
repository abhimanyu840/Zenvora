param(
    [string]$EnvFile = "",
    [string]$SeedJson = "",
    [string]$BaseUrl = "http://127.0.0.1:8000",
    [string]$GatewayHttpUrl = "http://127.0.0.1:4318",
    [int]$MinRequests = 50
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..")).Path
$Collection = Join-Path $RepoRoot "tests\api\postman\zenvora.postman_collection.json"
if (-not $EnvFile) { $EnvFile = Join-Path $RepoRoot "tests\api\postman\env.local.postman_environment.json" }
if (-not $SeedJson) { $SeedJson = Join-Path $RepoRoot "ai-workspace\e2e-seed\seed_output.json" }
$ReportsDir = Join-Path $PSScriptRoot "reports"
New-Item -ItemType Directory -Path $ReportsDir -Force | Out-Null

$adminToken = $env:ADMIN_TOKEN
$operatorToken = $env:OPERATOR_TOKEN
$auditorToken = $env:AUDITOR_TOKEN
$viewerToken = $env:VIEWER_TOKEN
$tenantAToken = $env:TENANT_A_TOKEN
$tenantBToken = $env:TENANT_B_TOKEN
$tenantBOpToken = $env:TENANT_B_OP_TOKEN

if (Test-Path $SeedJson) {
    $seed = Get-Content $SeedJson -Raw | ConvertFrom-Json
    $adminToken = $seed.tokens.tenantA.admin
    $operatorToken = $seed.tokens.tenantA.operator
    $auditorToken = $seed.tokens.tenantA.auditor
    $viewerToken = $seed.tokens.tenantA.viewer
    $tenantAToken = $seed.tokens.tenantA.admin
    $tenantBToken = $seed.tokens.tenantB.admin
    $tenantBOpToken = $seed.tokens.tenantB.operator
}

$junitOut = Join-Path $ReportsDir "newman.xml"
$jsonOut = Join-Path $ReportsDir "newman.json"

Write-Host "[newman] Running Zenvora Postman collection..."
& npx --yes newman run $Collection `
    -e $EnvFile `
    --env-var "base_url=$BaseUrl" `
    --env-var "gateway_http_url=$GatewayHttpUrl" `
    --env-var "admin_token=$adminToken" `
    --env-var "operator_token=$operatorToken" `
    --env-var "auditor_token=$auditorToken" `
    --env-var "viewer_token=$viewerToken" `
    --env-var "tenantA_token=$tenantAToken" `
    --env-var "tenantB_token=$tenantBToken" `
    --env-var "tenantB_operator_token=$tenantBOpToken" `
    --reporters "cli,junit,json" `
    --reporter-junit-export $junitOut `
    --reporter-json-export $jsonOut
$newmanExit = $LASTEXITCODE

if (-not (Test-Path $jsonOut)) {
    throw "Newman JSON report not generated at $jsonOut"
}
$report = Get-Content $jsonOut -Raw | ConvertFrom-Json
$reqTotal = [int]$report.run.stats.requests.total
$reqFailed = [int]$report.run.stats.requests.failed
$assertTotal = [int]$report.run.stats.assertions.total
$assertFailed = [int]$report.run.stats.assertions.failed
Write-Host "[newman] Summary: requests=$reqTotal failed_requests=$reqFailed assertions=$assertTotal failed_assertions=$assertFailed"

if ($reqTotal -lt $MinRequests) {
    throw "Executed requests ($reqTotal) below minimum ($MinRequests)"
}
if ($newmanExit -ne 0 -or $assertFailed -gt 0) {
    exit 1
}

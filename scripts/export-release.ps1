<#
.SYNOPSIS
Exports Zenvora as a complete, industry-grade, self-contained release bundle:
  - Rust host agent binary (release, stripped, LTO)
  - Go service binaries (gateway, pki, collectors, storage-writer, migrate)
  - Production React/Vite frontend bundle (ui/dist)
  - Clean Python control plane, connectors, and AI packages (+ requirements.txt)
  - Helm v2 chart, Compose profile, air-gap installer, DB migrations, Protobuf contracts
  - Docs, CycloneDX 1.5 SBOM, RELEASE_MANIFEST.json, README.md, SHA-256 checksums
  - Compressed portable zip archive + archive checksum

Explicitly excludes secrets, private keys, deploy/certs/, .env, test caches, and node_modules.
#>
param(
    [string]$Version = "0.2.0",
    [string]$OutputRoot = "dist",
    [switch]$SkipRustBuild,
    [switch]$SkipUiBuild,
    [switch]$SkipZip
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$OutRootAbs = if ([System.IO.Path]::IsPathRooted($OutputRoot)) { $OutputRoot } else { Join-Path $RepoRoot $OutputRoot }
$ReleaseName = "zenvora-$Version-windows-amd64"
$StageDir = Join-Path $OutRootAbs $ReleaseName
$ZipPath = Join-Path $OutRootAbs "$ReleaseName.zip"

Write-Host "[export] Exporting Zenvora v$Version -> $StageDir" -ForegroundColor Cyan

if (Test-Path $StageDir) {
    Remove-Item -Path $StageDir -Recurse -Force
}
New-Item -ItemType Directory -Path $StageDir -Force | Out-Null

foreach ($sub in @("bin", "ui", "control-plane", "deploy", "storage", "proto", "docs")) {
    New-Item -ItemType Directory -Path (Join-Path $StageDir $sub) -Force | Out-Null
}

function Copy-CleanTree {
    param(
        [string]$Source,
        [string]$Destination,
        [string[]]$ExcludeDirs = @("__pycache__", ".pytest_cache", ".ruff_cache", ".venv", "tests", "node_modules", "target")
    )
    New-Item -ItemType Directory -Path $Destination -Force | Out-Null
    $srcResolved = (Resolve-Path $Source).Path
    $files = Get-ChildItem -Path $srcResolved -Recurse -File | Where-Object {
        $rel = $_.FullName.Substring($srcResolved.Length + 1)
        $parts = $rel.Split([System.IO.Path]::DirectorySeparatorChar)
        $skip = $false
        foreach ($d in $ExcludeDirs) {
            if ($parts -contains $d) { $skip = $true; break }
        }
        if ($_.Extension -in @(".pyc", ".pyo", ".key", ".pem", ".crt", ".db", ".db-wal", ".db-shm")) {
            $skip = $true
        }
        if ($_.Name -eq ".env") { $skip = $true }
        -not $skip
    }
    foreach ($f in $files) {
        $rel = $f.FullName.Substring($srcResolved.Length + 1)
        $dst = Join-Path $Destination $rel
        $dstParent = Split-Path -Parent $dst
        if (-not (Test-Path $dstParent)) {
            New-Item -ItemType Directory -Path $dstParent -Force | Out-Null
        }
        Copy-Item -Path $f.FullName -Destination $dst -Force
    }
}

# 1. Rust Host Agent (release binary)
$AgentBinSrc = Join-Path $RepoRoot "agent\target\release\agent-core.exe"
if (-not $SkipRustBuild -or -not (Test-Path $AgentBinSrc)) {
    Write-Host "[export] [1/8] Building Rust host agent (release)..." -ForegroundColor Yellow
    Push-Location (Join-Path $RepoRoot "agent")
    try {
        & cargo build --release --bin agent-core
        if ($LASTEXITCODE -ne 0) { throw "cargo build --release failed ($LASTEXITCODE)" }
    } finally {
        Pop-Location
    }
} else {
    Write-Host "[export] [1/8] Reusing existing Rust release binary: $AgentBinSrc" -ForegroundColor DarkGray
}
Copy-Item -Path $AgentBinSrc -Destination (Join-Path $StageDir "bin\zenvora-agent.exe") -Force

# 2. Go Binaries (gateway, pki, collectors, storage-writer, migrate)
Write-Host "[export] [2/8] Building Go release binaries..." -ForegroundColor Yellow
$GoTargets = @(
    @{ Dir = "gateway";    Pkg = "./cmd/gateway";    Out = "zenvora-gateway.exe" },
    @{ Dir = "gateway";    Pkg = "./cmd/pki";        Out = "zenvora-pki.exe" },
    @{ Dir = "collectors"; Pkg = "./cmd/collectors"; Out = "zenvora-collectors.exe" },
    @{ Dir = "storage";    Pkg = "./cmd/writer";     Out = "zenvora-storage-writer.exe" },
    @{ Dir = "storage";    Pkg = "./cmd/migrate";    Out = "zenvora-migrate.exe" }
)
foreach ($t in $GoTargets) {
    $outPath = Join-Path $StageDir ("bin\" + $t.Out)
    Write-Host "  -> go build $($t.Dir)/$($t.Pkg) -> $($t.Out)"
    Push-Location (Join-Path $RepoRoot $t.Dir)
    try {
        & go build -trimpath -ldflags "-s -w" -o $outPath $t.Pkg
        if ($LASTEXITCODE -ne 0) { throw "go build failed for $($t.Dir)/$($t.Pkg)" }
    } finally {
        Pop-Location
    }
}

# 3. Frontend UI (production build)
$UiDistSrc = Join-Path $RepoRoot "ui\dist"
if (-not $SkipUiBuild -or -not (Test-Path (Join-Path $UiDistSrc "index.html"))) {
    Write-Host "[export] [3/8] Building production UI (vite build)..." -ForegroundColor Yellow
    Push-Location (Join-Path $RepoRoot "ui")
    try {
        & npm run build
        if ($LASTEXITCODE -ne 0) { throw "ui build failed ($LASTEXITCODE)" }
    } finally {
        Pop-Location
    }
} else {
    Write-Host "[export] [3/8] Reusing existing ui/dist" -ForegroundColor DarkGray
}
Copy-Item -Path (Join-Path $UiDistSrc "*") -Destination (Join-Path $StageDir "ui") -Recurse -Force

# 4. Control Plane, Connectors & AI (clean Python bundle)
Write-Host "[export] [4/8] Exporting Python control-plane, connectors, and ai..." -ForegroundColor Yellow
Copy-CleanTree -Source (Join-Path $RepoRoot "api\app") -Destination (Join-Path $StageDir "control-plane\api\app")
Copy-Item -Path (Join-Path $RepoRoot "api\requirements.txt") -Destination (Join-Path $StageDir "control-plane\api\requirements.txt") -Force
if (Test-Path (Join-Path $RepoRoot "ai-workspace\openapi.json")) {
    Copy-Item -Path (Join-Path $RepoRoot "ai-workspace\openapi.json") -Destination (Join-Path $StageDir "control-plane\openapi.json") -Force
}
Copy-CleanTree -Source (Join-Path $RepoRoot "connectors") -Destination (Join-Path $StageDir "control-plane\connectors")
Copy-CleanTree -Source (Join-Path $RepoRoot "ai") -Destination (Join-Path $StageDir "control-plane\ai")

# 5. Deploy manifests (Helm chart, Compose, Air-gap) - NO certs/ or .env
Write-Host "[export] [5/8] Exporting deploy manifests (Helm, Compose, Air-gap)..." -ForegroundColor Yellow
Copy-CleanTree -Source (Join-Path $RepoRoot "deploy\helm\zenvora") -Destination (Join-Path $StageDir "deploy\helm\zenvora")
Copy-CleanTree -Source (Join-Path $RepoRoot "deploy\compose") -Destination (Join-Path $StageDir "deploy\compose")
Copy-CleanTree -Source (Join-Path $RepoRoot "deploy\airgap") -Destination (Join-Path $StageDir "deploy\airgap")
Copy-CleanTree -Source (Join-Path $RepoRoot "storage\clickhouse\migrations") -Destination (Join-Path $StageDir "storage\clickhouse\migrations")
Copy-CleanTree -Source (Join-Path $RepoRoot "storage\postgres\migrations") -Destination (Join-Path $StageDir "storage\postgres\migrations")
if (Test-Path (Join-Path $RepoRoot "proto")) {
    Copy-CleanTree -Source (Join-Path $RepoRoot "proto") -Destination (Join-Path $StageDir "proto") -ExcludeDirs @("node_modules")
}

# 6. Documentation
Write-Host "[export] [6/8] Exporting documentation..." -ForegroundColor Yellow
Get-ChildItem -Path (Join-Path $RepoRoot "docs") -File -Filter "*.md" | ForEach-Object {
    Copy-Item -Path $_.FullName -Destination (Join-Path $StageDir "docs\$($_.Name)") -Force
}
Copy-Item -Path (Join-Path $RepoRoot "AGENTS.md") -Destination (Join-Path $StageDir "docs\ARCHITECTURE_RULES.md") -Force

# 7. CycloneDX 1.5 SBOM + Release README + RELEASE_MANIFEST.json
Write-Host "[export] [7/8] Generating CycloneDX 1.5 SBOM and release metadata..." -ForegroundColor Yellow
$SbomOut = Join-Path $StageDir "sbom.cdx.json"
& python (Join-Path $RepoRoot "deploy\airgap\generate-sbom.py") --repo-root $RepoRoot --output $SbomOut
if ($LASTEXITCODE -ne 0) { throw "generate-sbom.py failed ($LASTEXITCODE)" }

$GitCommit = try { (& git -C $RepoRoot rev-parse --short HEAD 2>$null).Trim() } catch { "unknown" }
$BinStats = Get-ChildItem -Path (Join-Path $StageDir "bin") -File | Sort-Object Name | ForEach-Object {
    [ordered]@{
        name   = $_.Name
        bytes  = $_.Length
        sizeMB = [math]::Round($_.Length / 1MB, 2)
        sha256 = (Get-FileHash -Path $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    }
}

$Manifest = [ordered]@{
    product     = "Zenvora Observability & Correlation Platform"
    version     = $Version
    platform    = "windows-amd64"
    gitCommit   = $GitCommit
    exportedAt  = (Get-Date).ToUniversalTime().ToString("o")
    binaries    = @($BinStats)
    ports       = [ordered]@{
        agentMtlsGateway = 9443
        otlpGrpc         = 4317
        otlpHttpPromRw   = 4318
        controlPlaneApi  = 8000
        frontendUi       = 5173
        clickhouseHttp   = 8123
        postgres         = 5432
        valkey           = 6379
        kafka            = 9092
        seaweedfs        = 8333
    }
    deployProfiles = @("standard", "lite", "openshift", "airgap")
    securityNotes  = @(
        "Private keys and dev PKI certs (deploy/certs/) are intentionally excluded.",
        "Generate fresh tenant/host certs with bin/zenvora-pki.exe before starting gateway/agent.",
        "Copy deploy/compose/.env.example to .env and configure real secrets before production deployment."
    )
}
$ManifestJson = $Manifest | ConvertTo-Json -Depth 6
[System.IO.File]::WriteAllText((Join-Path $StageDir "RELEASE_MANIFEST.json"), $ManifestJson, (New-Object System.Text.UTF8Encoding($false)))

$Readme = @"
# Zenvora v$Version Release Bundle (`windows-amd64`)

Lightweight, hybrid, self-hosted enterprise observability and correlation platform.

- **Commit:** ``$GitCommit``
- **Platform:** ``windows-amd64``
- **Supply Chain:** ``sbom.cdx.json`` (CycloneDX 1.5 JSON) + ``checksums.sha256``

## Contents

| Path | Description |
|---|---|
| ``bin/zenvora-agent.exe`` | Rust host agent (release build, mTLS-only isolation) |
| ``bin/zenvora-gateway.exe`` | Go ingestion gateway (``:9443`` mTLS, ``:4317`` OTLP gRPC, ``:4318`` OTLP HTTP/PromRW/JSON) |
| ``bin/zenvora-pki.exe`` | PKI certificate generator for dev/pilot mTLS onboarding |
| ``bin/zenvora-collectors.exe`` | Go agentless & universal collectors (SNMP, WinRM, SSH, K8s, Cloud, REST/Redfish) |
| ``bin/zenvora-storage-writer.exe`` | Go Kafka-to-ClickHouse batch storage writer |
| ``bin/zenvora-migrate.exe`` | PostgreSQL + ClickHouse schema migration & seed CLI |
| ``ui/`` | Production-built React 19 + TypeScript + Vite static frontend |
| ``control-plane/`` | FastAPI control plane (``api/``), connectors (``connectors/``), deterministic RCA & RAG (``ai/``) |
| ``deploy/helm/zenvora/`` | Helm v2 chart (``standard``, ``lite``, ``openshift`` profiles) |
| ``deploy/compose/`` | Podman/Docker Compose backing stores stack + ``.env.example`` |
| ``deploy/airgap/`` | Air-gap bundle builder, installer script, GGUF model manifest, backup/restore runbook |
| ``storage/clickhouse/migrations/`` | ClickHouse SQL schema migrations (2 migrations: telemetry + logs/events) |
| ``storage/postgres/migrations/`` | PostgreSQL SQL schema migrations with RLS (17 migrations: ``00001``..``00017``) |
| ``proto/`` | Canonical Protobuf / gRPC contracts |
| ``docs/`` | Platform documentation, PromQL matrix, pitch script, onboarding guide |
| ``sbom.cdx.json`` | CycloneDX 1.5 Software Bill of Materials |
| ``RELEASE_MANIFEST.json`` | Machine-readable release inventory |
| ``checksums.sha256`` | SHA-256 verification checksums for every file in this bundle |

## Quick Start (Single-Host Pilot)

1. Start backing stores:
   ````powershell
   podman compose -f deploy\compose\compose.yml --profile standard up -d --wait
   ````
2. Run migrations and seed initial tenant:
   ````powershell
   .\bin\zenvora-migrate.exe up
   .\bin\zenvora-migrate.exe seed --allow-dev-seed
   ````
3. Generate mTLS certificates (never reuse dev keys in production):
   ````powershell
   .\bin\zenvora-pki.exe --out-dir .\certs --tenant-id 00000000-0000-0000-0000-000000000001 --host-id host-01
   ````
4. Start gateway, storage writer, control-plane API, and static UI server (see ``docs/onboarding.md``).
5. Install & start host agent:
   ````powershell
   .\bin\zenvora-agent.exe --gateway-addr https://127.0.0.1:9443 --tenant-id 00000000-0000-0000-0000-000000000001 --host-id host-01 --interval-secs 5
   ````

## Verify Checksums

````powershell
Get-Content .\checksums.sha256 | ForEach-Object {
  `$parts = `$_ -split '  ', 2
  `$actual = (Get-FileHash -Algorithm SHA256 -Path `$parts[1]).Hash.ToLowerInvariant()
  if (`$actual -ne `$parts[0]) { throw "CHECKSUM MISMATCH: `$(`$parts[1])" }
}
Write-Host "All checksums verified!" -ForegroundColor Green
````
"@
[System.IO.File]::WriteAllText((Join-Path $StageDir "README.md"), $Readme, (New-Object System.Text.UTF8Encoding($false)))

# 8. SHA-256 Checksums + Portable Zip Archive
Write-Host "[export] [8/8] Generating checksums.sha256..." -ForegroundColor Yellow
$ChecksumsPath = Join-Path $StageDir "checksums.sha256"
$Lines = New-Object System.Collections.Generic.List[string]
$Files = Get-ChildItem -Path $StageDir -Recurse -File | Where-Object { $_.FullName -ne $ChecksumsPath } | Sort-Object FullName
foreach ($file in $Files) {
    $Hash = (Get-FileHash -Path $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    $RelPath = $file.FullName.Substring($StageDir.Length + 1).Replace("\", "/")
    $Lines.Add("$Hash  $RelPath")
}
[System.IO.File]::WriteAllLines($ChecksumsPath, $Lines, (New-Object System.Text.UTF8Encoding($false)))

if (-not $SkipZip) {
    Write-Host "[export] Creating portable archive -> $ZipPath" -ForegroundColor Cyan
    if (Test-Path $ZipPath) { Remove-Item -Path $ZipPath -Force }
    Compress-Archive -Path $StageDir -DestinationPath $ZipPath -CompressionLevel Optimal
    $ZipHash = (Get-FileHash -Path $ZipPath -Algorithm SHA256).Hash.ToLowerInvariant()
    [System.IO.File]::WriteAllText("$ZipPath.sha256", "$ZipHash  $([System.IO.Path]::GetFileName($ZipPath))`n", (New-Object System.Text.UTF8Encoding($false)))
    $ZipSizeMB = [math]::Round((Get-Item $ZipPath).Length / 1MB, 2)
    Write-Host "[export] DONE: $ZipPath ($ZipSizeMB MB, SHA256=$ZipHash)" -ForegroundColor Green
} else {
    Write-Host "[export] DONE: $StageDir ($($Lines.Count) files checksummed)" -ForegroundColor Green
}

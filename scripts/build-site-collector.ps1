[CmdletBinding()]
param(
    [string]$OutputDir = "dist\site-collector"
)

$ErrorActionPreference = "Stop"

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$CollectorsDir = Join-Path $RepoRoot "collectors"
$OutPath = if ([System.IO.Path]::IsPathRooted($OutputDir)) {
    $OutputDir
} else {
    Join-Path $RepoRoot $OutputDir
}

New-Item -ItemType Directory -Force -Path $OutPath | Out-Null

$Targets = @(
    @{ GOOS = "linux";   GOARCH = "amd64"; Ext = "" },
    @{ GOOS = "linux";   GOARCH = "arm64"; Ext = "" },
    @{ GOOS = "windows"; GOARCH = "amd64"; Ext = ".exe" }
)

$PrevGOOS = $env:GOOS
$PrevGOARCH = $env:GOARCH
$PrevCGO = $env:CGO_ENABLED

$Checksums = New-Object System.Collections.Generic.List[string]

Push-Location $CollectorsDir
try {
    foreach ($t in $Targets) {
        $FileName = "zenvora-site-collector-$($t.GOOS)-$($t.GOARCH)$($t.Ext)"
        $DestFile = Join-Path $OutPath $FileName

        $env:GOOS = $t.GOOS
        $env:GOARCH = $t.GOARCH
        $env:CGO_ENABLED = "0"

        Write-Host "[build-site-collector] building $FileName..."
        go build -trimpath -ldflags "-s -w" -o $DestFile ./cmd/collectors
        if ($LASTEXITCODE -ne 0) {
            throw "go build failed for $FileName (exit $LASTEXITCODE)"
        }

        $Hash = (Get-FileHash -Algorithm SHA256 -Path $DestFile).Hash.ToLowerInvariant()
        $Size = (Get-Item -Path $DestFile).Length
        $Checksums.Add("$Hash  $FileName")
        Write-Host "[build-site-collector] built $FileName ($Size bytes, sha256=$Hash)"
    }
} finally {
    $env:GOOS = $PrevGOOS
    $env:GOARCH = $PrevGOARCH
    $env:CGO_ENABLED = $PrevCGO
    Pop-Location
}

$SumsFile = Join-Path $OutPath "SHA256SUMS"
Set-Content -Path $SumsFile -Value ($Checksums -join "`n") -Encoding ascii -NoNewline
Add-Content -Path $SumsFile -Value "`n" -Encoding ascii -NoNewline
Write-Host "[build-site-collector] wrote $SumsFile"

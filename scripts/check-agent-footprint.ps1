param(
    [switch]$SkipBuild,
    [string]$JsonOut = ""
)

$ErrorActionPreference = "Stop"

$MaxBinaryBytes = 7340032   # 7 MB (7 * 1024 * 1024)
$MaxRssBytes    = 10485760  # 10 MB (10 * 1024 * 1024)

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ManifestPath = Join-Path $RepoRoot "agent\Cargo.toml"

if (-not $SkipBuild) {
    Write-Host "[footprint] Building release binary..."
    & cargo build --release --manifest-path $ManifestPath
    if ($LASTEXITCODE -ne 0) {
        Write-Error "cargo build --release failed with exit code $LASTEXITCODE"
        exit 1
    }
} else {
    Write-Host "[footprint] Skipping build (-SkipBuild)"
}

$ExePath = Join-Path $RepoRoot "agent\target\release\agent-core.exe"
if (-not (Test-Path $ExePath)) {
    $LinuxExePath = Join-Path $RepoRoot "agent\target\release\agent-core"
    if (Test-Path $LinuxExePath) {
        $ExePath = $LinuxExePath
    } else {
        Write-Error "Release binary not found at $ExePath"
        exit 1
    }
}

$ExeItem = Get-Item $ExePath
$BinaryBytes = [int64]$ExeItem.Length
$BinaryMtimeUtc = $ExeItem.LastWriteTimeUtc.ToString("o")
$BinarySha256 = (Get-FileHash -Path $ExePath -Algorithm SHA256).Hash.ToLowerInvariant()
$BinaryMB = [math]::Round($BinaryBytes / 1048576.0, 2)
Write-Host "[footprint] Release binary: $BinaryBytes bytes ($BinaryMB MB) / limit $MaxBinaryBytes bytes (7.00 MB)"

$GitHead = ""
try {
    $gitOut = & git -C $RepoRoot rev-parse HEAD 2>$null
    if ($LASTEXITCODE -eq 0 -and $gitOut) {
        $GitHead = $gitOut.Trim()
    }
} catch {
    $GitHead = ""
}

$ScratchDir = Join-Path $RepoRoot "ai-workspace\scratch"
if (-not (Test-Path $ScratchDir)) {
    New-Item -ItemType Directory -Path $ScratchDir -Force | Out-Null
}
$TempDb = Join-Path $ScratchDir ("agent-footprint-" + [guid]::NewGuid().ToString("N") + ".db")

$Proc = $null
$WorkingSet = [int64]0
$PrivateBytes = [int64]0
$MeasuredProcess = $ExeItem.Name

try {
    $Args = @(
        "--interval-secs", "60",
        "--buffer-path", $TempDb,
        "--gateway-addr", "https://127.0.0.1:19443"
    )
    $Proc = Start-Process -FilePath $ExePath -ArgumentList $Args -PassThru -WindowStyle Hidden
    Start-Sleep -Seconds 5

    $Sampled = Get-Process -Id $Proc.Id -ErrorAction Stop
    $WorkingSet = [int64]$Sampled.WorkingSet64
    $PrivateBytes = [int64]$Sampled.PrivateMemorySize64
    if ($Sampled.ProcessName) {
        $MeasuredProcess = $Sampled.ProcessName
    }
}
finally {
    if ($null -ne $Proc -and -not $Proc.HasExited) {
        Stop-Process -Id $Proc.Id -Force -ErrorAction SilentlyContinue
        $Proc.WaitForExit(3000) | Out-Null
    }
    Remove-Item -Path "$TempDb*" -Force -ErrorAction SilentlyContinue
}

$RssMB = [math]::Round($WorkingSet / 1048576.0, 2)
$PrivateMB = [math]::Round($PrivateBytes / 1048576.0, 2)
Write-Host "[footprint] Idle WorkingSet64: $WorkingSet bytes ($RssMB MB) / limit $MaxRssBytes bytes (10.00 MB)"
Write-Host "[footprint] Idle PrivateMemorySize64: $PrivateBytes bytes ($PrivateMB MB)"

$Failed = $false
if ($BinaryBytes -gt $MaxBinaryBytes) {
    Write-Host "[footprint] FAIL: Release binary ($BinaryBytes bytes) exceeds 7 MB ($MaxBinaryBytes bytes)"
    $Failed = $true
}
if ($WorkingSet -gt $MaxRssBytes) {
    Write-Host "[footprint] FAIL: Idle WorkingSet64 ($WorkingSet bytes) exceeds 10 MB ($MaxRssBytes bytes)"
    $Failed = $true
}

if ($JsonOut -ne "") {
    $JsonParent = Split-Path -Path $JsonOut -Parent
    if ($JsonParent -and -not (Test-Path $JsonParent)) {
        New-Item -ItemType Directory -Path $JsonParent -Force | Out-Null
    }
    $RelativeBinaryPath = $ExePath
    if ($ExePath.StartsWith($RepoRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
        $RelativeBinaryPath = $ExePath.Substring($RepoRoot.Length).TrimStart('\', '/').Replace('\', '/')
    }
    $Payload = [ordered]@{
        timestamp         = [DateTime]::UtcNow.ToString("o")
        git_head          = $GitHead
        binary_path       = $RelativeBinaryPath
        binary_sha256     = $BinarySha256
        binary_mtime_utc  = $BinaryMtimeUtc
        measured_process  = $MeasuredProcess
        binary_bytes      = $BinaryBytes
        working_set_bytes = $WorkingSet
        private_bytes     = $PrivateBytes
        max_binary_bytes  = $MaxBinaryBytes
        max_rss_bytes     = $MaxRssBytes
        pass              = (-not $Failed)
    }
    $Payload | ConvertTo-Json -Depth 4 | Set-Content -Path $JsonOut -Encoding UTF8
    Write-Host "[footprint] Wrote JSON report to $JsonOut"
}

if ($Failed) {
    exit 1
}

Write-Host "[footprint] PASS: Binary ($BinaryMB MB <= 7.00 MB) and Idle RSS ($RssMB MB <= 10.00 MB)"
exit 0

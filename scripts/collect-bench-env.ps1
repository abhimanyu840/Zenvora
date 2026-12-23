param(
    [Parameter(Mandatory = $true)]
    [string]$JsonOut,
    [string[]]$ComposeFiles = @("deploy\compose\compose.yml"),
    [string]$Profile = "standard"
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$Warnings = New-Object System.Collections.Generic.List[string]
$Containers = New-Object System.Collections.Generic.List[object]

function Convert-SizeToMB {
    param([string]$Value)
    if ([string]::IsNullOrWhiteSpace($Value)) {
        return $null
    }
    $trimmed = $Value.Trim()
    if ($trimmed -match '^([0-9]+(?:\.[0-9]+)?)\s*([KMGTP]?i?B?)$') {
        $num = [double]$Matches[1]
        $unit = $Matches[2].ToUpperInvariant()
        switch ($unit) {
            ""    { return [math]::Round($num / 1048576.0, 2) }
            "B"   { return [math]::Round($num / 1048576.0, 2) }
            "K"   { return [math]::Round($num / 1024.0, 2) }
            "KB"  { return [math]::Round($num * 1000.0 / 1048576.0, 2) }
            "KIB" { return [math]::Round($num / 1024.0, 2) }
            "M"   { return [math]::Round($num, 2) }
            "MB"  { return [math]::Round($num * 1000000.0 / 1048576.0, 2) }
            "MIB" { return [math]::Round($num, 2) }
            "G"   { return [math]::Round($num * 1024.0, 2) }
            "GB"  { return [math]::Round($num * 1000000000.0 / 1048576.0, 2) }
            "GIB" { return [math]::Round($num * 1024.0, 2) }
            "T"   { return [math]::Round($num * 1048576.0, 2) }
            "TB"  { return [math]::Round($num * 1000000000000.0 / 1048576.0, 2) }
            "TIB" { return [math]::Round($num * 1048576.0, 2) }
            default { return $null }
        }
    }
    return $null
}

function Parse-PodmanStatsJson {
    param([string]$RawText)
    $items = New-Object System.Collections.Generic.List[object]
    if ([string]::IsNullOrWhiteSpace($RawText)) {
        return $items
    }
    $trimmed = $RawText.Trim()
    if ($trimmed.StartsWith("[")) {
        $parsed = $trimmed | ConvertFrom-Json
        foreach ($entry in @($parsed)) {
            if ($null -ne $entry) {
                $items.Add($entry)
            }
        }
        return $items
    }
    foreach ($line in ($trimmed -split "`r?`n")) {
        $l = $line.Trim()
        if ($l.StartsWith("{")) {
            $parsed = $l | ConvertFrom-Json
            if ($null -ne $parsed) {
                $items.Add($parsed)
            }
        }
    }
    return $items
}

# Handle comma-joined ComposeFiles passed via powershell -File
$NormalizedComposeFiles = New-Object System.Collections.Generic.List[string]
foreach ($cf in $ComposeFiles) {
    if ([string]::IsNullOrWhiteSpace($cf)) { continue }
    foreach ($part in ($cf -split ',')) {
        $p = $part.Trim()
        if ($p) {
            $NormalizedComposeFiles.Add($p.Replace('\', '/'))
        }
    }
}

# Git HEAD
$GitHead = ""
try {
    $gitOut = & git -C $RepoRoot rev-parse HEAD 2>$null
    if ($LASTEXITCODE -eq 0 -and $gitOut) {
        $GitHead = $gitOut.Trim()
    }
} catch {
    $GitHead = ""
}

# Host CPU and RAM
$CpuLogicalCores = [int][Environment]::ProcessorCount
$HostRamTotalMB = 0.0
$HostRamFreeMB = 0.0
try {
    $osInfo = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction Stop
    $HostRamTotalMB = [math]::Round(([double]$osInfo.TotalVisibleMemorySize) / 1024.0, 2)
    $HostRamFreeMB = [math]::Round(([double]$osInfo.FreePhysicalMemory) / 1024.0, 2)
} catch {
    $Warnings.Add("Unable to query Win32_OperatingSystem memory: $($_.Exception.Message)")
}

# .wslconfig parsing (defaults to 50% host RAM when absent)
$WslConfigPath = Join-Path $env:USERPROFILE ".wslconfig"
$WslConfigPresent = Test-Path $WslConfigPath
$Wsl2MemLimitMB = [math]::Round($HostRamTotalMB * 0.5, 2)
$Wsl2MemLimitSource = "default_50pct_host_ram"
if ($WslConfigPresent) {
    try {
        $inWsl2Section = $false
        foreach ($rawLine in (Get-Content -Path $WslConfigPath -ErrorAction Stop)) {
            $line = $rawLine.Trim()
            if ($line -eq "" -or $line.StartsWith("#") -or $line.StartsWith(";")) { continue }
            if ($line -match '^\[(.+)\]$') {
                $inWsl2Section = ($Matches[1].Trim().ToLowerInvariant() -eq "wsl2")
                continue
            }
            if ($inWsl2Section -and $line -match '^memory\s*=\s*(.+)$') {
                $parsedLimit = Convert-SizeToMB -Value $Matches[1]
                if ($null -ne $parsedLimit -and $parsedLimit -gt 0) {
                    $Wsl2MemLimitMB = $parsedLimit
                    $Wsl2MemLimitSource = "wslconfig"
                }
            }
        }
    } catch {
        $Warnings.Add("Failed to read .wslconfig; defaulting wsl2_mem_limit_mb to 50% of host RAM.")
    }
} else {
    $Warnings.Add(".wslconfig not present; wsl2_mem_limit_mb defaults to 50% of host RAM.")
}

# Query Podman stats and compose config if podman is available
$TotalConfiguredMemLimitMB = 0.0
$PodmanCmd = Get-Command podman -ErrorAction SilentlyContinue
if ($null -eq $PodmanCmd) {
    $Warnings.Add("podman command not found in PATH; containers list is empty.")
} else {
    # Compute total configured mem_limit from merged compose config
    try {
        $composeArgs = @("compose")
        foreach ($cf in $NormalizedComposeFiles) {
            $composeArgs += @("-f", ($cf.Replace('/', '\')))
        }
        if ($Profile) {
            $composeArgs += @("--profile", $Profile)
        }
        $composeArgs += @("config")
        $prevErr = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        $cfgLines = & podman @composeArgs 2>$null
        $cfgExit = $LASTEXITCODE
        $ErrorActionPreference = $prevErr
        if ($cfgExit -eq 0 -and $cfgLines) {
            $sumMB = 0.0
            foreach ($line in $cfgLines) {
                if ($line -match '^\s*mem_limit\s*:\s*["'']?([^"''\s#]+)["'']?') {
                    $val = $Matches[1]
                    if ($val -match '^[0-9]+$') {
                        # Compose config normalizes mem_limit to bytes in docker-compose/podman
                        $sumMB += [double]$val / 1048576.0
                    } else {
                        $mb = Convert-SizeToMB -Value $val
                        if ($null -ne $mb) {
                            $sumMB += $mb
                        }
                    }
                }
            }
            $TotalConfiguredMemLimitMB = [math]::Round($sumMB, 2)
        } else {
            $Warnings.Add("podman compose config returned exit code $cfgExit; total_mem_limit_mb falls back to running containers.")
        }
    } catch {
        $Warnings.Add("podman compose config failed: $($_.Exception.Message)")
    }

    # Query podman ps --format json to cross-join real container status and health
    $PsByName = @{}
    try {
        $prevErr = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        $psRaw = & podman ps --format json 2>$null | Out-String
        $psExit = $LASTEXITCODE
        $ErrorActionPreference = $prevErr
        if ($psExit -eq 0) {
            $parsedPs = Parse-PodmanStatsJson -RawText $psRaw
            foreach ($p in $parsedPs) {
                $pNames = @()
                if ($p.PSObject.Properties["Names"] -and $null -ne $p.Names) {
                    $pNames = @($p.Names)
                } elseif ($p.PSObject.Properties["names"] -and $null -ne $p.names) {
                    $pNames = @($p.names)
                } elseif ($p.PSObject.Properties["Name"] -and $p.Name) {
                    $pNames = @([string]$p.Name)
                } elseif ($p.PSObject.Properties["name"] -and $p.name) {
                    $pNames = @([string]$p.name)
                }

                $pStatus = ""
                if ($p.PSObject.Properties["State"] -and $p.State) { $pStatus = [string]$p.State }
                elseif ($p.PSObject.Properties["state"] -and $p.state) { $pStatus = [string]$p.state }
                elseif ($p.PSObject.Properties["Status"] -and $p.Status) { $pStatus = [string]$p.Status }
                elseif ($p.PSObject.Properties["status"] -and $p.status) { $pStatus = [string]$p.status }

                $pHealth = ""
                if ($p.PSObject.Properties["Health"] -and $p.Health) { $pHealth = [string]$p.Health }
                elseif ($p.PSObject.Properties["health"] -and $p.health) { $pHealth = [string]$p.health }
                elseif ($p.PSObject.Properties["Status"] -and ([string]$p.Status) -match '\((healthy|unhealthy|starting)\)') {
                    $pHealth = $Matches[1].ToLowerInvariant()
                } elseif ($p.PSObject.Properties["status"] -and ([string]$p.status) -match '\((healthy|unhealthy|starting)\)') {
                    $pHealth = $Matches[1].ToLowerInvariant()
                }

                if (-not $pStatus) { $pStatus = "running" }
                if (-not $pHealth) { $pHealth = "none" }

                foreach ($rawName in $pNames) {
                    $cleanName = ([string]$rawName).Trim().TrimStart('/')
                    if ($cleanName) {
                        $PsByName[$cleanName] = @{
                            status = $pStatus
                            health = $pHealth
                        }
                    }
                }
            }
        } else {
            $Warnings.Add("podman ps exited with code $psExit; container status/health fall back to unknown.")
        }
    } catch {
        $Warnings.Add("podman ps failed: $($_.Exception.Message)")
    }

    # Query running container stats (supports both JSON array and NDJSON)
    try {
        $prevErr = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        $statsRaw = & podman stats --no-stream --format json 2>$null | Out-String
        $statsExit = $LASTEXITCODE
        $ErrorActionPreference = $prevErr
        if ($statsExit -ne 0) {
            $Warnings.Add("podman stats exited with code $statsExit (Podman may be stopped); containers list is empty.")
        } else {
            $parsedStats = Parse-PodmanStatsJson -RawText $statsRaw
            foreach ($entry in $parsedStats) {
                $name = ""
                if ($entry.PSObject.Properties["name"]) { $name = [string]$entry.name }
                elseif ($entry.PSObject.Properties["Name"]) { $name = [string]$entry.Name }
                $cleanStatsName = $name.Trim().TrimStart('/')

                $statusVal = "running"
                $healthVal = "unknown"
                if ($cleanStatsName -and $PsByName.ContainsKey($cleanStatsName)) {
                    $statusVal = [string]$PsByName[$cleanStatsName].status
                    $healthVal = [string]$PsByName[$cleanStatsName].health
                }

                $memUsageStr = ""
                $memLimitStr = ""
                if ($entry.PSObject.Properties["mem_usage"]) {
                    $parts = ([string]$entry.mem_usage) -split '/'
                    if ($parts.Count -ge 1) { $memUsageStr = $parts[0].Trim() }
                    if ($parts.Count -ge 2) { $memLimitStr = $parts[1].Trim() }
                } elseif ($entry.PSObject.Properties["MemUsage"]) {
                    $parts = ([string]$entry.MemUsage) -split '/'
                    if ($parts.Count -ge 1) { $memUsageStr = $parts[0].Trim() }
                    if ($parts.Count -ge 2) { $memLimitStr = $parts[1].Trim() }
                }

                $cpuStr = ""
                if ($entry.PSObject.Properties["cpu_percent"]) { $cpuStr = [string]$entry.cpu_percent }
                elseif ($entry.PSObject.Properties["CPUPerc"]) { $cpuStr = [string]$entry.CPUPerc }
                $cpuPct = 0.0
                if ($cpuStr -match '([0-9]+(?:\.[0-9]+)?)') {
                    $cpuPct = [double]$Matches[1]
                }

                $memUsageMB = Convert-SizeToMB -Value $memUsageStr
                $memLimitMB = Convert-SizeToMB -Value $memLimitStr
                if ($null -eq $memUsageMB) { $memUsageMB = 0.0 }
                if ($null -eq $memLimitMB) { $memLimitMB = 0.0 }

                $Containers.Add([ordered]@{
                    name         = $name
                    status       = $statusVal
                    health       = $healthVal
                    mem_limit_mb = $memLimitMB
                    mem_usage_mb = $memUsageMB
                    cpu_pct      = $cpuPct
                })
            }
        }
    } catch {
        $Warnings.Add("podman stats failed: $($_.Exception.Message)")
    }
}

$RunningMemLimitSumMB = 0.0
if ($Containers.Count -gt 0) {
    $sumRunning = 0.0
    foreach ($c in $Containers) {
        $sumRunning += [double]$c.mem_limit_mb
    }
    $RunningMemLimitSumMB = [math]::Round($sumRunning, 2)
}

if ($TotalConfiguredMemLimitMB -le 0 -and $RunningMemLimitSumMB -gt 0) {
    $TotalConfiguredMemLimitMB = $RunningMemLimitSumMB
}

if ($Containers.Count -gt 0 -and $TotalConfiguredMemLimitMB -gt 0) {
    if ([math]::Abs($RunningMemLimitSumMB - $TotalConfiguredMemLimitMB) -gt 1.0) {
        $Warnings.Add("Running container mem_limit sum ($RunningMemLimitSumMB MiB) diverges from merged compose config cap ($TotalConfiguredMemLimitMB MiB).")
    }
    if ($Wsl2MemLimitMB -gt 0 -and $RunningMemLimitSumMB -gt (0.85 * $Wsl2MemLimitMB)) {
        $Warnings.Add("Running container mem_limit sum ($RunningMemLimitSumMB MiB) exceeds 85% of wsl2_mem_limit_mb ($Wsl2MemLimitMB MiB).")
    }
}

$Wsl2RamHeadroomOK = $false
if ($Wsl2MemLimitMB -gt 0) {
    $Wsl2RamHeadroomOK = ($TotalConfiguredMemLimitMB -le (0.85 * $Wsl2MemLimitMB))
}

$Payload = [ordered]@{
    environment              = "LOCAL_WINDOWS_PODMAN"
    timestamp_utc            = [DateTime]::UtcNow.ToString("o")
    git_head                 = $GitHead
    cpu_logical_cores        = $CpuLogicalCores
    host_ram_total_mb        = $HostRamTotalMB
    host_ram_free_mb         = $HostRamFreeMB
    wslconfig_present        = $WslConfigPresent
    wsl2_mem_limit_mb        = $Wsl2MemLimitMB
    wsl2_mem_limit_source    = $Wsl2MemLimitSource
    compose_files            = $NormalizedComposeFiles.ToArray()
    compose_profile          = $Profile
    total_mem_limit_mb       = $TotalConfiguredMemLimitMB
    running_mem_limit_sum_mb = $RunningMemLimitSumMB
    wsl2_ram_headroom_ok     = $Wsl2RamHeadroomOK
    containers               = $Containers.ToArray()
    warnings                 = $Warnings.ToArray()
}

$JsonParent = Split-Path -Path $JsonOut -Parent
if ($JsonParent -and -not (Test-Path $JsonParent)) {
    New-Item -ItemType Directory -Path $JsonParent -Force | Out-Null
}
$Payload | ConvertTo-Json -Depth 6 | Set-Content -Path $JsonOut -Encoding UTF8
Write-Host "[bench-env] Wrote environment metadata to $JsonOut (total_mem_limit_mb=$TotalConfiguredMemLimitMB, wsl2_mem_limit_mb=$Wsl2MemLimitMB, headroom_ok=$Wsl2RamHeadroomOK)"
exit 0

param(
    [switch]$SkipHeavyE2E,
    [string]$JsonOut = "ai-workspace\scratch\phase57-matrix.json",
    [string]$ReportOut = "docs\implementation\phase-49\end-to-end-test-report.md",
    [int]$MaxOutputLines = 60
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ScratchDir = Join-Path $RepoRoot "ai-workspace\scratch"
New-Item -ItemType Directory -Path $ScratchDir -Force | Out-Null

$JsonOutPath = if ([System.IO.Path]::IsPathRooted($JsonOut)) { $JsonOut } else { Join-Path $RepoRoot $JsonOut }
$ReportOutPath = if ([System.IO.Path]::IsPathRooted($ReportOut)) { $ReportOut } else { Join-Path $RepoRoot $ReportOut }
New-Item -ItemType Directory -Path (Split-Path -Parent $JsonOutPath) -Force | Out-Null
New-Item -ItemType Directory -Path (Split-Path -Parent $ReportOutPath) -Force | Out-Null

$TimestampUtc = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
$GitHead = ""
try {
    $GitHead = (& git -C $RepoRoot rev-parse --short HEAD 2>$null).Trim()
} catch {
    $GitHead = "unknown"
}

$ApiPython = Join-Path $RepoRoot "api\.venv\Scripts\python.exe"
$ComposeFile = Join-Path $RepoRoot "deploy\compose\compose.yml"
$UpgradeGuide = Join-Path $RepoRoot "docs\implementation\phase-49\upgrade-and-rollback-guide.md"
$WanBenchJson = Join-Path $ScratchDir "wan-bench.json"
$WanBenchSimJson = Join-Path $ScratchDir "wan-bench-sim.json"

function Test-ArtifactPattern {
    param(
        [string]$RelativePath,
        [string]$Pattern,
        [string]$Name
    )
    $FullPath = Join-Path $RepoRoot $RelativePath
    if (-not (Test-Path $FullPath)) {
        return [ordered]@{
            name     = $Name
            path     = $RelativePath.Replace("\", "/")
            pattern  = $Pattern
            present  = $false
            line     = $null
            status   = "BLOCKED_ON_PHASE_54_56"
            detail   = "File not found: $RelativePath"
        }
    }
    if ([string]::IsNullOrEmpty($Pattern)) {
        return [ordered]@{
            name     = $Name
            path     = $RelativePath.Replace("\", "/")
            pattern  = "(file exists)"
            present  = $true
            line     = $null
            status   = "PASS"
            detail   = "Present on disk"
        }
    }
    $Match = Select-String -Path $FullPath -Pattern $Pattern | Select-Object -First 1
    if ($null -eq $Match) {
        return [ordered]@{
            name     = $Name
            path     = $RelativePath.Replace("\", "/")
            pattern  = $Pattern
            present  = $false
            line     = $null
            status   = "BLOCKED_ON_PHASE_54_56"
            detail   = "Pattern '$Pattern' not found in $RelativePath"
        }
    }
    return [ordered]@{
        name     = $Name
        path     = $RelativePath.Replace("\", "/")
        pattern  = $Pattern
        present  = $true
        line     = $Match.LineNumber
        status   = "PASS"
        detail   = "$($RelativePath.Replace('\', '/')):$($Match.LineNumber)"
    }
}

function Trim-OutputSnippet {
    param(
        [string]$Text,
        [int]$MaxLines = 60
    )
    if ([string]::IsNullOrWhiteSpace($Text)) {
        return "(no output)"
    }
    $Lines = $Text -split "\r?\n"
    if ($Lines.Count -le $MaxLines) {
        return ($Lines -join "`n").TrimEnd()
    }
    $HeadCount = [int][Math]::Floor($MaxLines / 3)
    $TailCount = $MaxLines - $HeadCount
    $Omitted = $Lines.Count - $HeadCount - $TailCount
    $Head = $Lines[0..($HeadCount - 1)]
    $Tail = $Lines[($Lines.Count - $TailCount)..($Lines.Count - 1)]
    return (($Head + "... ($Omitted lines omitted) ..." + $Tail) -join "`n").TrimEnd()
}

function Invoke-CapturedProcess {
    param(
        [string]$FilePath,
        [string]$Arguments,
        [string]$WorkingDirectory = $RepoRoot,
        [int]$TimeoutSec = 180
    )
    $TmpOut = [System.IO.Path]::GetTempFileName()
    $TmpErr = [System.IO.Path]::GetTempFileName()
    $Sw = [System.Diagnostics.Stopwatch]::StartNew()
    $ExitCode = -1
    $StdOut = ""
    $StdErr = ""
    $TimedOut = $false
    try {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $FilePath
        $psi.Arguments = $Arguments
        $psi.WorkingDirectory = $WorkingDirectory
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true

        $Proc = New-Object System.Diagnostics.Process
        $Proc.StartInfo = $psi
        [void]$Proc.Start()

        $OutTask = $Proc.StandardOutput.ReadToEndAsync()
        $ErrTask = $Proc.StandardError.ReadToEndAsync()

        $Exited = $Proc.WaitForExit($TimeoutSec * 1000)
        if (-not $Exited) {
            $TimedOut = $true
            try { $Proc.Kill() } catch {}
            $ExitCode = 124
        } else {
            # Give async stream readers a brief grace window to drain without hanging forever on inherited handles
            [void]$OutTask.Wait(3000)
            [void]$ErrTask.Wait(3000)
            $ExitCode = $Proc.ExitCode
        }
        if ($OutTask.IsCompleted) { $StdOut = $OutTask.Result }
        if ($ErrTask.IsCompleted) { $StdErr = $ErrTask.Result }
        if ($TimedOut) {
            $StdErr += "`n[timeout] Process exceeded ${TimeoutSec}s and was terminated."
        }
    }
    catch {
        $ExitCode = -1
        $StdErr = $_.Exception.Message
    }
    finally {
        $Sw.Stop()
        Remove-Item -Path $TmpOut, $TmpErr -Force -ErrorAction SilentlyContinue
    }
    $Combined = ""
    if (-not [string]::IsNullOrWhiteSpace($StdOut)) { $Combined = $StdOut.TrimEnd() }
    if (-not [string]::IsNullOrWhiteSpace($StdErr)) {
        if ($Combined.Length -gt 0) { $Combined += "`n" }
        $Combined += "[stderr]`n" + $StdErr.TrimEnd()
    }
    return [ordered]@{
        exit_code   = $ExitCode
        duration_ms = [int]$Sw.ElapsedMilliseconds
        stdout      = $StdOut
        stderr      = $StdErr
        output      = $Combined
    }
}

Write-Host "[p57-matrix] 1. Running Phase 54-56 artifact pre-flight checks..."
$PreFlight = @(
    (Test-ArtifactPattern -Name "LiteSink durable WAL (struct)" -RelativePath "gateway\internal\sink\sink.go" -Pattern "type LiteSink struct")
    (Test-ArtifactPattern -Name "LiteSink durable WAL (WAL ref)" -RelativePath "gateway\internal\sink\sink.go" -Pattern "WAL|wal")
    (Test-ArtifactPattern -Name "sitebuf gzip framing (zsb1FlagGzip)" -RelativePath "collectors\internal\sitebuf\buffer.go" -Pattern "zsb1FlagGzip")
    (Test-ArtifactPattern -Name "collector shard lease (shard/lease.go)" -RelativePath "collectors\internal\shard\lease.go" -Pattern "")
    (Test-ArtifactPattern -Name "FlowsColdArchiver.RestoreFlows" -RelativePath "storage\writer\flows_cold_archiver.go" -Pattern "func \(a \*FlowsColdArchiver\) RestoreFlows")
)

$PreFlightOk = $true
foreach ($pf in $PreFlight) {
    Write-Host ("  [{0}] {1} -> {2}" -f $pf.status, $pf.name, $pf.detail)
    if ($pf.status -ne "PASS") { $PreFlightOk = $false }
}

$Results = New-Object System.Collections.ArrayList

function Add-ScenarioResult {
    param(
        [string]$Id,
        [string]$Name,
        [string]$CommandDisplay,
        [string]$EvidenceLabel,
        [string]$Disposition,
        [string]$Status,
        [string]$Artifact,
        [int]$ExitCode,
        [int]$DurationMs,
        [string]$Notes,
        [string]$OutputSnippet
    )
    $Entry = [ordered]@{
        id             = $Id
        name           = $Name
        command        = $CommandDisplay
        evidence_label = $EvidenceLabel
        disposition    = $Disposition
        status         = $Status
        artifact       = $Artifact
        exit_code      = $ExitCode
        duration_ms    = $DurationMs
        notes          = $Notes
        output         = $OutputSnippet
    }
    [void]$Results.Add($Entry)
    Write-Host ("  [S{0}] {1} | {2} | {3} ({4}ms)" -f $Id, $Status, $EvidenceLabel, $Name, $DurationMs)
}

Write-Host "[p57-matrix] 2. Executing 17-scenario E2E matrix (18 rows with 4a/4b split)..."

# Scenario 1: Native host agent ingestion
if ($SkipHeavyE2E) {
    Add-ScenarioResult -Id "1" -Name "Native host agent ingestion" `
        -CommandDisplay "powershell -ExecutionPolicy Bypass -File scripts\verify-vertical-slice.ps1" `
        -EvidenceLabel "NOT_VERIFIED" -Disposition "Local" -Status "SKIPPED" `
        -Artifact "docs/implementation/phase-49/end-to-end-test-report.md#s1" `
        -ExitCode 0 -DurationMs 0 -Notes "Skipped via -SkipHeavyE2E flag" -OutputSnippet "(skipped via -SkipHeavyE2E)"
} else {
    $r = Invoke-CapturedProcess -FilePath "powershell.exe" -Arguments "-NoProfile -ExecutionPolicy Bypass -File `"$RepoRoot\scripts\verify-vertical-slice.ps1`""
    $st = if ($r.exit_code -eq 0) { "PASS" } else { "FAIL" }
    Add-ScenarioResult -Id "1" -Name "Native host agent ingestion" `
        -CommandDisplay "powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify-vertical-slice.ps1" `
        -EvidenceLabel "LOCAL_INTEGRATION_TESTED" -Disposition "Local" -Status $st `
        -Artifact "docs/implementation/phase-49/end-to-end-test-report.md#s1" `
        -ExitCode $r.exit_code -DurationMs $r.duration_ms `
        -Notes "Full vertical slice: Podman Compose standard + migrate + pki + writer + gateway + api + Rust agent-core + ClickHouse + SSE + footprint + UI build" `
        -OutputSnippet (Trim-OutputSnippet -Text $r.output -MaxLines $MaxOutputLines)
}

# Scenario 2: Agentless collector polling
$r = Invoke-CapturedProcess -FilePath "go.exe" -Arguments "-C collectors test ./internal/..."
$st = if ($r.exit_code -eq 0) { "PASS" } else { "FAIL" }
Add-ScenarioResult -Id "2" -Name "Agentless collector polling" `
    -CommandDisplay "go -C collectors test ./internal/..." `
    -EvidenceLabel "UNIT_TESTED" -Disposition "Local" -Status $st `
    -Artifact "docs/implementation/phase-49/end-to-end-test-report.md#s2" `
    -ExitCode $r.exit_code -DurationMs $r.duration_ms `
    -Notes "Runs all Go collector internal package unit tests" `
    -OutputSnippet (Trim-OutputSnippet -Text $r.output -MaxLines $MaxOutputLines)

# Scenario 3: Site Collector forwarding
$r = Invoke-CapturedProcess -FilePath "go.exe" -Arguments "-C collectors run ./cmd/wan-bench -json-out `"$WanBenchJson`""
$st = if ($r.exit_code -eq 0 -and (Test-Path $WanBenchJson)) { "PASS" } else { "FAIL" }
Add-ScenarioResult -Id "3" -Name "Site Collector forwarding" `
    -CommandDisplay "go -C collectors run ./cmd/wan-bench -json-out ai-workspace\scratch\wan-bench.json" `
    -EvidenceLabel "CONTRACT_TESTED" -Disposition "Local" -Status $st `
    -Artifact "ai-workspace/scratch/wan-bench.json" `
    -ExitCode $r.exit_code -DurationMs $r.duration_ms `
    -Notes "Deterministic 100k-flow / 10k-trap flowagg -> protobuf Envelope -> gzip sitebuf round-trip" `
    -OutputSnippet (Trim-OutputSnippet -Text $r.output -MaxLines $MaxOutputLines)

# Scenario 4a: External connector sync (MockServiceNowServer)
$r = Invoke-CapturedProcess -FilePath $ApiPython -Arguments "-m pytest connectors/tests -q"
$st = if ($r.exit_code -eq 0) { "PASS" } else { "FAIL" }
Add-ScenarioResult -Id "4a" -Name "External connector sync (MockServiceNowServer)" `
    -CommandDisplay "api\.venv\Scripts\python.exe -m pytest connectors/tests -q" `
    -EvidenceLabel "CONTRACT_TESTED" -Disposition "Local" -Status $st `
    -Artifact "docs/implementation/phase-49/end-to-end-test-report.md#s4a" `
    -ExitCode $r.exit_code -DurationMs $r.duration_ms `
    -Notes "Local MockServiceNowServer contract and connector sync tests" `
    -OutputSnippet (Trim-OutputSnippet -Text $r.output -MaxLines $MaxOutputLines)

# Scenario 4b: External connector sync (live SaaS tenant)
Add-ScenarioResult -Id "4b" -Name "External connector sync (live SaaS tenant)" `
    -CommandDisplay "N/A (requires live vendor sandbox)" `
    -EvidenceLabel "DEFERRED_TO_REAL_SERVER_VALIDATION" -Disposition "Deferred" -Status "DEFERRED" `
    -Artifact "docs/validation/real-server-validation-register.md" `
    -ExitCode 0 -DurationMs 0 `
    -Notes "Live ServiceNow / Dynatrace / ManageEngine SaaS sync requires external tenant credentials and sandbox" `
    -OutputSnippet "(deferred to real-server validation register)"

# Scenario 5: Entity resolution & provenance
$r = Invoke-CapturedProcess -FilePath $ApiPython -Arguments "-m pytest connectors/tests -k resolution -q"
$st = if ($r.exit_code -eq 0) { "PASS" } else { "FAIL" }
Add-ScenarioResult -Id "5" -Name "Entity resolution & provenance" `
    -CommandDisplay "api\.venv\Scripts\python.exe -m pytest connectors/tests -k resolution -q" `
    -EvidenceLabel "UNIT_TESTED" -Disposition "Local" -Status $st `
    -Artifact "docs/implementation/phase-49/end-to-end-test-report.md#s5" `
    -ExitCode $r.exit_code -DurationMs $r.duration_ms `
    -Notes "Weighted entity resolution and provenance scoring tests" `
    -OutputSnippet (Trim-OutputSnippet -Text $r.output -MaxLines $MaxOutputLines)

# Scenario 6: Attribute conflict handling
$r = Invoke-CapturedProcess -FilePath $ApiPython -Arguments "-m pytest tests/contracts/test_phase48_conformance.py -q"
$st = if ($r.exit_code -eq 0) { "PASS" } else { "FAIL" }
Add-ScenarioResult -Id "6" -Name "Attribute conflict handling" `
    -CommandDisplay "api\.venv\Scripts\python.exe -m pytest tests/contracts/test_phase48_conformance.py -q" `
    -EvidenceLabel "CONTRACT_TESTED" -Disposition "Local" -Status $st `
    -Artifact "docs/implementation/phase-49/end-to-end-test-report.md#s6" `
    -ExitCode $r.exit_code -DurationMs $r.duration_ms `
    -Notes "Phase 48 conformance contract tests including attribute conflict handling" `
    -OutputSnippet (Trim-OutputSnippet -Text $r.output -MaxLines $MaxOutputLines)

# Scenario 7: Metric/log/event normalization
$r = Invoke-CapturedProcess -FilePath $ApiPython -Arguments "-m pytest api/tests -k normalize -q"
$st = if ($r.exit_code -eq 0) { "PASS" } else { "FAIL" }
$s7Note = "API normalization unit tests"
if ($r.exit_code -eq 5) {
    $st = "FAIL"
    $s7Note = "pytest exit code 5: no tests matched -k normalize"
}
Add-ScenarioResult -Id "7" -Name "Metric/log/event normalization" `
    -CommandDisplay "api\.venv\Scripts\python.exe -m pytest api/tests -k normalize -q" `
    -EvidenceLabel "UNIT_TESTED" -Disposition "Local" -Status $st `
    -Artifact "docs/implementation/phase-49/end-to-end-test-report.md#s7" `
    -ExitCode $r.exit_code -DurationMs $r.duration_ms `
    -Notes $s7Note `
    -OutputSnippet (Trim-OutputSnippet -Text $r.output -MaxLines $MaxOutputLines)

# Scenario 8: Local persistence & local-first reads
if ($SkipHeavyE2E) {
    Add-ScenarioResult -Id "8" -Name "Local persistence & local-first reads" `
        -CommandDisplay "powershell -ExecutionPolicy Bypass -File scripts\verify-api-e2e.ps1" `
        -EvidenceLabel "NOT_VERIFIED" -Disposition "Local" -Status "SKIPPED" `
        -Artifact "docs/implementation/phase-49/end-to-end-test-report.md#s8" `
        -ExitCode 0 -DurationMs 0 -Notes "Skipped via -SkipHeavyE2E flag" -OutputSnippet "(skipped via -SkipHeavyE2E)"
} else {
    $r = Invoke-CapturedProcess -FilePath "powershell.exe" -Arguments "-NoProfile -ExecutionPolicy Bypass -File `"$RepoRoot\scripts\verify-api-e2e.ps1`""
    $st = if ($r.exit_code -eq 0) { "PASS" } else { "FAIL" }
    Add-ScenarioResult -Id "8" -Name "Local persistence & local-first reads" `
        -CommandDisplay "powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify-api-e2e.ps1" `
        -EvidenceLabel "LOCAL_INTEGRATION_TESTED" -Disposition "Local" -Status $st `
        -Artifact "docs/implementation/phase-49/end-to-end-test-report.md#s8" `
        -ExitCode $r.exit_code -DurationMs $r.duration_ms `
        -Notes "Full API E2E suite (pytest + Newman) against live Podman Compose standard stack" `
        -OutputSnippet (Trim-OutputSnippet -Text $r.output -MaxLines $MaxOutputLines)
}

# Scenario 9: Cross-tenant isolation
$r = Invoke-CapturedProcess -FilePath "go.exe" -Arguments "-C tests test -count=1 ./isolation/..."
$st = if ($r.exit_code -eq 0) { "PASS" } else { "FAIL" }
Add-ScenarioResult -Id "9" -Name "Cross-tenant isolation" `
    -CommandDisplay "go -C tests test -count=1 ./isolation/..." `
    -EvidenceLabel "LOCAL_INTEGRATION_TESTED" -Disposition "Local" -Status $st `
    -Artifact "docs/implementation/phase-49/end-to-end-test-report.md#s9" `
    -ExitCode $r.exit_code -DurationMs $r.duration_ms `
    -Notes "Cross-tenant isolation tests under tests/isolation" `
    -OutputSnippet (Trim-OutputSnippet -Text $r.output -MaxLines $MaxOutputLines)

# Scenario 10: Duplicate delivery, retry, replay & tombstones
$SitebufPf = $PreFlight | Where-Object { $_.name -like "sitebuf gzip*" }
if ($SitebufPf.status -ne "PASS") {
    Add-ScenarioResult -Id "10" -Name "Duplicate delivery, retry, replay & tombstones" `
        -CommandDisplay "go -C collectors test ./internal/sitebuf/..." `
        -EvidenceLabel "BLOCKED_ON_PHASE_54_56" -Disposition "Local" -Status "BLOCKED_ON_PHASE_54_56" `
        -Artifact "docs/implementation/phase-49/end-to-end-test-report.md#s10" `
        -ExitCode 1 -DurationMs 0 -Notes "Pre-flight failed: $($SitebufPf.detail)" -OutputSnippet $SitebufPf.detail
} else {
    $r = Invoke-CapturedProcess -FilePath "go.exe" -Arguments "-C collectors test ./internal/sitebuf/..."
    $st = if ($r.exit_code -eq 0) { "PASS" } else { "FAIL" }
    Add-ScenarioResult -Id "10" -Name "Duplicate delivery, retry, replay & tombstones" `
        -CommandDisplay "go -C collectors test ./internal/sitebuf/..." `
        -EvidenceLabel "UNIT_TESTED" -Disposition "Local" -Status $st `
        -Artifact "docs/implementation/phase-49/end-to-end-test-report.md#s10" `
        -ExitCode $r.exit_code -DurationMs $r.duration_ms `
        -Notes "sitebuf ring buffer, gzip framing, retry, replay, and eviction unit tests" `
        -OutputSnippet (Trim-OutputSnippet -Text $r.output -MaxLines $MaxOutputLines)
}

# Scenario 11: Stale source, auth expiry, outage & recovery
$r = Invoke-CapturedProcess -FilePath $ApiPython -Arguments "-m pytest connectors/tests -k auth -q"
$st = if ($r.exit_code -eq 0) { "PASS" } else { "FAIL" }
$s11Note = "Simulated auth expiry, stale source, and outage recovery tests"
if ($r.exit_code -eq 5) {
    $st = "FAIL"
    $s11Note = "pytest exit code 5: no tests matched -k auth"
}
Add-ScenarioResult -Id "11" -Name "Stale source, auth expiry, outage & recovery" `
    -CommandDisplay "api\.venv\Scripts\python.exe -m pytest connectors/tests -k auth -q" `
    -EvidenceLabel "SIMULATED" -Disposition "Local" -Status $st `
    -Artifact "docs/implementation/phase-49/end-to-end-test-report.md#s11" `
    -ExitCode $r.exit_code -DurationMs $r.duration_ms `
    -Notes $s11Note `
    -OutputSnippet (Trim-OutputSnippet -Text $r.output -MaxLines $MaxOutputLines)

# Scenario 12: Site Collector disk-full, restart & WAN outage
$r = Invoke-CapturedProcess -FilePath "go.exe" -Arguments "-C collectors run ./cmd/wan-bench -simulate-wan -json-out `"$WanBenchSimJson`""
$st = if ($r.exit_code -eq 0 -and (Test-Path $WanBenchSimJson)) { "PASS" } else { "FAIL" }
Add-ScenarioResult -Id "12" -Name "Site Collector disk-full, restart & WAN outage" `
    -CommandDisplay "go -C collectors run ./cmd/wan-bench -simulate-wan -json-out ai-workspace\scratch\wan-bench-sim.json" `
    -EvidenceLabel "SIMULATED" -Disposition "Local" -Status $st `
    -Artifact "ai-workspace/scratch/wan-bench-sim.json" `
    -ExitCode $r.exit_code -DurationMs $r.duration_ms `
    -Notes "In-process 50ms RTT / 5% loss WAN fault injection; Linux tc netem remains DEFERRED_TO_REAL_SERVER_VALIDATION" `
    -OutputSnippet (Trim-OutputSnippet -Text $r.output -MaxLines $MaxOutputLines)

# Scenario 13: Lite profile (Kafka & SeaweedFS absent)
$r = Invoke-CapturedProcess -FilePath "podman.exe" -Arguments "compose -f `"$ComposeFile`" --profile lite config --services"
$ServicesLite = @($r.stdout -split "\r?\n" | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne "" })
$HasKafkaLite = $ServicesLite -contains "kafka"
$HasSeaweedLite = $ServicesLite -contains "seaweedfs"
$st = if ($r.exit_code -eq 0 -and -not $HasKafkaLite -and -not $HasSeaweedLite) { "PASS" } else { "FAIL" }
$s13Note = "services=[$($ServicesLite -join ', ')]; kafka_present=$HasKafkaLite; seaweedfs_present=$HasSeaweedLite"
Add-ScenarioResult -Id "13" -Name "Lite profile (Kafka & SeaweedFS absent)" `
    -CommandDisplay "podman compose -f deploy/compose/compose.yml --profile lite config --services" `
    -EvidenceLabel "LOCAL_INTEGRATION_TESTED" -Disposition "Local" -Status $st `
    -Artifact "docs/implementation/phase-49/end-to-end-test-report.md#s13" `
    -ExitCode $r.exit_code -DurationMs $r.duration_ms `
    -Notes $s13Note `
    -OutputSnippet (Trim-OutputSnippet -Text $r.output -MaxLines $MaxOutputLines)

# Scenario 14: Distributed profile (Kafka + SeaweedFS present)
$r = Invoke-CapturedProcess -FilePath "podman.exe" -Arguments "compose -f `"$ComposeFile`" --profile standard config --services"
$ServicesStd = @($r.stdout -split "\r?\n" | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne "" })
$HasKafkaStd = $ServicesStd -contains "kafka"
$HasSeaweedStd = $ServicesStd -contains "seaweedfs"
$st = if ($r.exit_code -eq 0 -and $HasKafkaStd -and $HasSeaweedStd) { "PASS" } else { "FAIL" }
$s14Note = "services=[$($ServicesStd -join ', ')]; kafka_present=$HasKafkaStd; seaweedfs_present=$HasSeaweedStd"
Add-ScenarioResult -Id "14" -Name "Distributed profile (Kafka + SeaweedFS present)" `
    -CommandDisplay "podman compose -f deploy/compose/compose.yml --profile standard config --services" `
    -EvidenceLabel "LOCAL_INTEGRATION_TESTED" -Disposition "Local" -Status $st `
    -Artifact "docs/implementation/phase-49/end-to-end-test-report.md#s14" `
    -ExitCode $r.exit_code -DurationMs $r.duration_ms `
    -Notes $s14Note `
    -OutputSnippet (Trim-OutputSnippet -Text $r.output -MaxLines $MaxOutputLines)

# Scenario 15: Schema evolution & mixed-version compatibility
$r = Invoke-CapturedProcess -FilePath "go.exe" -Arguments "-C storage test -short ./..."
$st = if ($r.exit_code -eq 0) { "PASS" } else { "FAIL" }
Add-ScenarioResult -Id "15" -Name "Schema evolution & mixed-version compatibility" `
    -CommandDisplay "go -C storage test -short ./..." `
    -EvidenceLabel "CONTRACT_TESTED" -Disposition "Local" -Status $st `
    -Artifact "docs/implementation/phase-49/end-to-end-test-report.md#s15" `
    -ExitCode $r.exit_code -DurationMs $r.duration_ms `
    -Notes "Storage schema, migration, and compatibility tests (-short)" `
    -OutputSnippet (Trim-OutputSnippet -Text $r.output -MaxLines $MaxOutputLines)

# Scenario 16: Retention, rollup & archive restore
$RestorePf = $PreFlight | Where-Object { $_.name -eq "FlowsColdArchiver.RestoreFlows" }
if ($RestorePf.status -ne "PASS") {
    Add-ScenarioResult -Id "16" -Name "Retention, rollup & archive restore" `
        -CommandDisplay "go -C tests test -count=1 ./load/... + upgrade-and-rollback-guide.md" `
        -EvidenceLabel "BLOCKED_ON_PHASE_54_56" -Disposition "Local" -Status "BLOCKED_ON_PHASE_54_56" `
        -Artifact "docs/implementation/phase-49/upgrade-and-rollback-guide.md" `
        -ExitCode 1 -DurationMs 0 -Notes "Pre-flight failed: $($RestorePf.detail)" -OutputSnippet $RestorePf.detail
} else {
    $r = Invoke-CapturedProcess -FilePath "go.exe" -Arguments "-C tests test -count=1 ./load/..."
    $ExpectedTables = @("metrics_samples", "logs", "events", "flows_raw", "otel_traces")
    $MissingTables = @()
    if (Test-Path $UpgradeGuide) {
        foreach ($tbl in $ExpectedTables) {
            if (-not (Select-String -Path $UpgradeGuide -SimpleMatch -Pattern $tbl -Quiet)) {
                $MissingTables += $tbl
            }
        }
    } else {
        $MissingTables = $ExpectedTables
    }
    $st = if ($r.exit_code -eq 0 -and $MissingTables.Count -eq 0) { "PASS" } else { "FAIL" }
    $s16Note = "Load tests exit=$($r.exit_code); upgrade-and-rollback-guide.md missing tables=[$($MissingTables -join ', ')]"
    Add-ScenarioResult -Id "16" -Name "Retention, rollup & archive restore" `
        -CommandDisplay "go -C tests test -count=1 ./load/... + check upgrade-and-rollback-guide.md FREEZE tables" `
        -EvidenceLabel "LOCAL_INTEGRATION_TESTED" -Disposition "Local" -Status $st `
        -Artifact "docs/implementation/phase-49/upgrade-and-rollback-guide.md" `
        -ExitCode $r.exit_code -DurationMs $r.duration_ms `
        -Notes $s16Note `
        -OutputSnippet (Trim-OutputSnippet -Text $r.output -MaxLines $MaxOutputLines)
}

# Scenario 17: Multi-node HA rebalance & fenced failover
Add-ScenarioResult -Id "17" -Name "Multi-node HA rebalance & fenced failover" `
    -CommandDisplay "N/A (requires multi-node cluster)" `
    -EvidenceLabel "DEFERRED_TO_REAL_SERVER_VALIDATION" -Disposition "Deferred" -Status "DEFERRED" `
    -Artifact "docs/validation/real-server-validation-register.md" `
    -ExitCode 0 -DurationMs 0 `
    -Notes "Multi-node HA collector lease rebalance and fenced failover require a multi-node staging/K8s cluster" `
    -OutputSnippet "(deferred to real-server validation register)"

# Summary counts
$PassCount = @($Results | Where-Object { $_.status -eq "PASS" }).Count
$FailCount = @($Results | Where-Object { $_.status -eq "FAIL" }).Count
$BlockedCount = @($Results | Where-Object { $_.status -eq "BLOCKED_ON_PHASE_54_56" }).Count
$SkippedCount = @($Results | Where-Object { $_.status -eq "SKIPPED" }).Count
$DeferredCount = @($Results | Where-Object { $_.status -eq "DEFERRED" }).Count

$MatrixJson = [ordered]@{
    schema_version  = "1.0"
    timestamp_utc   = $TimestampUtc
    git_head        = $GitHead
    environment     = "LOCAL_WINDOWS_PODMAN"
    preflight_ok    = $PreFlightOk
    preflight       = $PreFlight
    summary         = [ordered]@{
        total_rows = $Results.Count
        pass       = $PassCount
        fail       = $FailCount
        blocked    = $BlockedCount
        skipped    = $SkippedCount
        deferred   = $DeferredCount
    }
    scenarios       = $Results
}

$MatrixJson | ConvertTo-Json -Depth 6 | Set-Content -Path $JsonOutPath -Encoding UTF8
Write-Host "[p57-matrix] 3. Wrote JSON matrix to $JsonOutPath"

# Render Markdown report
$Md = New-Object System.Collections.Generic.List[string]
$Md.Add("# Phase 57 End-to-End Test Report (17-Scenario Matrix)")
$Md.Add("")
$Md.Add("* **Generated (UTC):** ``$TimestampUtc``")
$Md.Add("* **Baseline Commit:** ``$GitHead``")
$Md.Add("* **Environment:** ``LOCAL_WINDOWS_PODMAN`` (Windows 11, PowerShell 5.1, Podman Compose)")
$Md.Add("* **Runner:** ``scripts/verify-phase57-matrix.ps1``")
$Md.Add("* **Machine-Readable Output:** ``$($JsonOut.Replace('\', '/'))``")
$Md.Add("* **Summary:** ``$PassCount PASS`` / ``$FailCount FAIL`` / ``$BlockedCount BLOCKED_ON_PHASE_54_56`` / ``$SkippedCount SKIPPED`` / ``$DeferredCount DEFERRED`` (total ``$($Results.Count)`` rows; 17 scenarios with 4a/4b split)")
$Md.Add("")
$Md.Add("## Phase 54-56 Artifact Pre-Flight")
$Md.Add("")
$Md.Add("| Artifact | Path | Pattern | Status | Detail |")
$Md.Add("| --- | --- | --- | --- | --- |")
foreach ($pf in $PreFlight) {
    $Md.Add("| $($pf.name) | ``$($pf.path)`` | ``$($pf.pattern)`` | ``$($pf.status)`` | $($pf.detail) |")
}
$Md.Add("")
$Md.Add("## 17-Scenario Disposition Summary")
$Md.Add("")
$Md.Add("| # | Scenario | Disposition | Status | Evidence Label | Exit | Duration (ms) | Artifact |")
$Md.Add("| --- | --- | --- | --- | --- | --- | --- | --- |")
foreach ($row in $Results) {
    $Md.Add("| $($row.id) | $($row.name) | $($row.disposition) | ``$($row.status)`` | ``$($row.evidence_label)`` | $($row.exit_code) | $($row.duration_ms) | ``$($row.artifact)`` |")
}
$Md.Add("")
$Md.Add("## Detailed Scenario Evidence")
$Md.Add("")
foreach ($row in $Results) {
    $Anchor = "s$($row.id)"
    $Md.Add("<a id=`"$Anchor`"></a>")
    $Md.Add("### Scenario $($row.id): $($row.name)")
    $Md.Add("")
    $Md.Add("* **Disposition:** $($row.disposition)")
    $Md.Add("* **Status:** ``$($row.status)``")
    $Md.Add("* **Evidence Label:** ``$($row.evidence_label)``")
    $Md.Add("* **Command:** ``$($row.command)``")
    $Md.Add("* **Exit Code:** ``$($row.exit_code)``")
    $Md.Add("* **Duration:** ``$($row.duration_ms) ms``")
    $Md.Add("* **Artifact:** ``$($row.artifact)``")
    $Md.Add("* **Notes:** $($row.notes)")
    $Md.Add("")
    $Md.Add("``````text")
    $Md.Add($row.output)
    $Md.Add("``````")
    $Md.Add("")
}
$Md.Add("## Evidence Taxonomy & Deferred Scope")
$Md.Add("")
$Md.Add("Per ``docs/designs/phase-57-tco-benchmarks-release-gate.md``, this report uses the shared 8-label taxonomy (``UNIT_TESTED``, ``CONTRACT_TESTED``, ``LOCAL_INTEGRATION_TESTED``, ``SIMULATED``, ``LOAD_TESTED``, ``SECURITY_REVIEWED``, ``LIVE_SYSTEM_TESTED``, ``DEFERRED_TO_REAL_SERVER_VALIDATION``) plus ``BLOCKED_ON_PHASE_54_56`` for missing prerequisite artifacts and ``NOT_VERIFIED`` if skipped.")
$Md.Add("")
$Md.Add("The following remain explicitly ``DEFERRED_TO_REAL_SERVER_VALIDATION`` in ``docs/validation/real-server-validation-register.md``:")
$Md.Add("")
$Md.Add("* **Scenario 4b:** Live external SaaS connector sync (ServiceNow, Dynatrace, ManageEngine vendor sandboxes).")
$Md.Add("* **Scenario 12 (real network):** Linux ``tc netem`` 50ms RTT / 5% loss tests (local run uses Go in-process ``SIMULATED`` fault injection).")
$Md.Add("* **Scenario 17:** Multi-node HA collector lease rebalance and fenced failover.")
$Md.Add("* **Human security review & Linux ``-race`` CI:** Deferred per ``AGENTS.md`` and ``docs/validation/real-server-validation-register.md``.")
$Md.Add("")

($Md -join "`n") | Set-Content -Path $ReportOutPath -Encoding UTF8
Write-Host "[p57-matrix] 4. Wrote report to $ReportOutPath"
Write-Host ("[p57-matrix] DONE: {0} PASS, {1} FAIL, {2} BLOCKED, {3} SKIPPED, {4} DEFERRED" -f $PassCount, $FailCount, $BlockedCount, $SkippedCount, $DeferredCount)

if ($FailCount -gt 0 -or $BlockedCount -gt 0) {
    exit 1
}
exit 0

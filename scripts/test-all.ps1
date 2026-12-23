<#
.SYNOPSIS
Unified local test entry point for Zenvora on Windows PowerShell.
Runs Rust (cargo test), Go (go test), Python (pytest), and UI (vitest).
Note: Go -race requires 64-bit CGO gcc and runs in Linux CI (.github/workflows/ci.yml).
#>
$ErrorActionPreference = "Stop"

$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
Push-Location $Root
try {
    Write-Host "=== [1/4] Rust Agent (cargo test --workspace) ==="
    Push-Location agent
    cargo test --workspace
    if ($LASTEXITCODE -ne 0) { throw "Rust tests failed ($LASTEXITCODE)" }
    Pop-Location

    Write-Host "=== [2/4] Go Modules (go test) ==="
    foreach ($mod in @("proto\gen\go", "mapper", "gateway", "collectors")) {
        Write-Host "  -> $mod"
        Push-Location $mod
        go test ./...
        if ($LASTEXITCODE -ne 0) { throw "Go tests failed in $mod ($LASTEXITCODE)" }
        Pop-Location
    }
    foreach ($mod in @("storage", "tests")) {
        Write-Host "  -> $mod (-short)"
        Push-Location $mod
        go test -short ./...
        if ($LASTEXITCODE -ne 0) { throw "Go short tests failed in $mod ($LASTEXITCODE)" }
        Pop-Location
    }

    Write-Host "=== [3/4] Python (pytest) ==="
    $PyBin = if (Test-Path "api\.venv\Scripts\python.exe") { "api\.venv\Scripts\python.exe" } else { "python" }
    $env:PYTHONPATH = ".;api"
    & $PyBin -m pytest api/tests connectors/tests ai/tests scripts/tests -q
    if ($LASTEXITCODE -ne 0) { throw "Python pytest failed ($LASTEXITCODE)" }

    Write-Host "=== [4/4] Frontend UI (vitest) ==="
    npm --prefix ui test
    if ($LASTEXITCODE -ne 0) { throw "UI vitest failed ($LASTEXITCODE)" }

    Write-Host "ALL TESTS PASSED."
} finally {
    Pop-Location
}

param(
    [switch]$SkipFootprint,
    [switch]$RunSoakIfGatewayUp = $true
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Push-Location $RepoRoot

try {
    Write-Host "=== Phase 6 Delivery Verification ==="

    # 1. EDGE-01: Agent footprint gate (<= 7 MB binary, <= 10 MB idle RSS)
    if (-not $SkipFootprint) {
        Write-Host "[1/5] Running agent footprint gate..."
        & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $RepoRoot "scripts\check-agent-footprint.ps1")
        if ($LASTEXITCODE -ne 0) {
            Write-Error "Agent footprint gate failed (exit $LASTEXITCODE)"
            exit 1
        }
    } else {
        Write-Host "[1/5] Skipping agent footprint gate (-SkipFootprint)"
    }

    # 2. API-02: PromQL endpoint unit/router tests
    Write-Host "[2/5] Running PromQL pytest suite..."
    $PrevPythonPath = $env:PYTHONPATH
    $env:PYTHONPATH = ".;api"
    & (Join-Path $RepoRoot "api\.venv\Scripts\pytest.exe") "api/tests/test_promql.py" -q
    $PytestExit = $LASTEXITCODE
    $env:PYTHONPATH = $PrevPythonPath
    if ($PytestExit -ne 0) {
        Write-Error "PromQL pytest failed (exit $PytestExit)"
        exit 1
    }

    # 3. DELIV-01: Helm lint & template across standard, lite, openshift
    Write-Host "[3/5] Running Helm lint & template (standard, lite, openshift)..."
    $ChartDir = Join-Path $RepoRoot "deploy\helm\zenvora"
    $HelmCmd = Get-Command helm -ErrorAction SilentlyContinue
    if ($null -ne $HelmCmd) {
        & helm lint $ChartDir
        if ($LASTEXITCODE -ne 0) { exit 1 }
        & helm lint $ChartDir -f (Join-Path $ChartDir "values-lite.yaml")
        if ($LASTEXITCODE -ne 0) { exit 1 }
        & helm lint $ChartDir -f (Join-Path $ChartDir "values-openshift.yaml")
        if ($LASTEXITCODE -ne 0) { exit 1 }
        & helm template zenvora $ChartDir | Out-Null
        if ($LASTEXITCODE -ne 0) { exit 1 }
        & helm template zenvora $ChartDir -f (Join-Path $ChartDir "values-lite.yaml") | Out-Null
        if ($LASTEXITCODE -ne 0) { exit 1 }
        & helm template zenvora $ChartDir -f (Join-Path $ChartDir "values-openshift.yaml") | Out-Null
        if ($LASTEXITCODE -ne 0) { exit 1 }
    } else {
        $PodmanCmd = Get-Command podman -ErrorAction SilentlyContinue
        if ($null -eq $PodmanCmd) {
            Write-Error "Neither helm nor podman is available to run Helm lint/template"
            exit 1
        }
        $PrevEAP = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        & cmd /c "podman ps >nul 2>&1"
        $PodmanExit = $LASTEXITCODE
        $ErrorActionPreference = $PrevEAP
        if ($PodmanExit -ne 0) {
            Write-Host "[3/5] Podman socket not ready; attempting 'podman machine start' once..."
            $ErrorActionPreference = "Continue"
            & podman machine start
            $StartExit = $LASTEXITCODE
            $ErrorActionPreference = $PrevEAP
            if ($StartExit -ne 0) {
                Write-Error "podman machine start failed; cannot run alpine/helm"
                exit 1
            }
        }
        $MountSpec = "${ChartDir}:/chart:ro,Z"
        $HelmScript = "set -e; helm lint /chart; helm lint /chart -f /chart/values-lite.yaml; helm lint /chart -f /chart/values-openshift.yaml; helm template zenvora /chart >/dev/null; helm template zenvora /chart -f /chart/values-lite.yaml >/dev/null; helm template zenvora /chart -f /chart/values-openshift.yaml >/dev/null"
        & podman run --rm --entrypoint sh -v $MountSpec docker.io/alpine/helm:latest -c $HelmScript
        if ($LASTEXITCODE -ne 0) { exit 1 }
    }

    # 4. DELIV-02: Air-gap bundle dry-run + load harness unit tests
    Write-Host "[4/5] Running air-gap bundle dry-run and load harness tests..."
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $RepoRoot "deploy\airgap\build-bundle.ps1") -DryRun
    if ($LASTEXITCODE -ne 0) {
        Write-Error "Air-gap bundle dry-run failed (exit $LASTEXITCODE)"
        exit 1
    }
    Push-Location (Join-Path $RepoRoot "tests")
    try {
        & go vet ./load/...
        if ($LASTEXITCODE -ne 0) { exit 1 }
        & go test -v ./load/...
        if ($LASTEXITCODE -ne 0) { exit 1 }
    } finally {
        Pop-Location
    }

    # 5. DELIV-02: Short Compose soak burst (when gateway 127.0.0.1:9443 is listening)
    Write-Host "[5/5] Checking for live Compose gateway (127.0.0.1:9443) for short soak burst..."
    $GatewayUp = $false
    if ($RunSoakIfGatewayUp) {
        $Tcp = New-Object System.Net.Sockets.TcpClient
        try {
            $Async = $Tcp.BeginConnect("127.0.0.1", 9443, $null, $null)
            if ($Async.AsyncWaitHandle.WaitOne(1000, $false) -and $Tcp.Connected) {
                $GatewayUp = $true
            }
        } catch {
            $GatewayUp = $false
        } finally {
            $Tcp.Close()
        }
    }

    if ($GatewayUp -and (Test-Path (Join-Path $RepoRoot "deploy\certs\ca.crt"))) {
        Write-Host "[5/5] Gateway is up; running 10s soak burst (--duration 10s --target-rps 5000)..."
        Push-Location (Join-Path $RepoRoot "tests")
        try {
            & go run ./load --duration 10s --target-rps 5000 --workers 10 --samples-per-batch 100 --ca-cert ../deploy/certs/ca.crt --ca-key ../deploy/certs/ca.key
            if ($LASTEXITCODE -ne 0) {
                Write-Error "Short soak burst failed (exit $LASTEXITCODE)"
                exit 1
            }
        } finally {
            Pop-Location
        }
    } else {
        Write-Host "[5/5] Gateway 127.0.0.1:9443 not listening (or certs absent); skipping live soak burst."
    }

    Write-Host "=== Phase 6 Delivery Verification PASSED ==="
    exit 0
} finally {
    Pop-Location
}

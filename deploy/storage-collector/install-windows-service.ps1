[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet("install", "start", "stop", "uninstall")]
    [string]$Action,

    [string]$ServiceName = "ZenvoraSiteCollector",
    [string]$BinaryPath = "C:\Program Files\Zenvora\zenvora-site-collector.exe",
    [string]$ConfigPath = "C:\ProgramData\Zenvora\site-collector.json"
)

$ErrorActionPreference = "Stop"

switch ($Action) {
    "install" {
        if (-not (Test-Path -Path $BinaryPath)) {
            throw "Site Collector binary not found: $BinaryPath"
        }
        $BinArg = "`"$BinaryPath`" --config `"$ConfigPath`""
        Write-Host "[service] installing $ServiceName with binPath: $BinArg"
        sc.exe create $ServiceName binPath= $BinArg start= auto DisplayName= "Zenvora Site Collector"
        if ($LASTEXITCODE -ne 0) {
            throw "sc.exe create failed (exit $LASTEXITCODE)"
        }
        sc.exe description $ServiceName "Zenvora agentless and passive network Site Collector (Go single binary)."
        sc.exe failure $ServiceName reset= 86400 actions= restart/5000/restart/15000/restart/30000
    }
    "start" {
        Write-Host "[service] starting $ServiceName"
        sc.exe start $ServiceName
        if ($LASTEXITCODE -ne 0) {
            throw "sc.exe start failed (exit $LASTEXITCODE)"
        }
    }
    "stop" {
        Write-Host "[service] stopping $ServiceName"
        sc.exe stop $ServiceName
        if ($LASTEXITCODE -ne 0) {
            throw "sc.exe stop failed (exit $LASTEXITCODE)"
        }
    }
    "uninstall" {
        Write-Host "[service] uninstalling $ServiceName"
        sc.exe stop $ServiceName | Out-Null
        sc.exe delete $ServiceName
        if ($LASTEXITCODE -ne 0) {
            throw "sc.exe delete failed (exit $LASTEXITCODE)"
        }
    }
}

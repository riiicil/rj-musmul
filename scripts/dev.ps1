<#
.SYNOPSIS
    Development runner for RJ Musmul.
.DESCRIPTION
    Launches the hardened Electron 45 desktop workstation (pure Node 22+ TypeScript
    Main Process, zero-build Vanilla ESM frontend). Supports optional Chrome DevTools
    Protocol (CDP) debugging via -CdpPort and direct launch via -SkipBuildCheck.
.PARAMETER CdpPort
    Optional remote debugging port (> 0) passed to Electron as --remote-debugging-port.
.PARAMETER SkipBuildCheck
    Skip the Electron TypeScript build step and launch electron/dist/main.js directly.
.EXAMPLE
    .\scripts\dev.ps1
    .\scripts\dev.ps1 -CdpPort 9222
    .\scripts\dev.ps1 -CdpPort 9222 -SkipBuildCheck
#>
param(
    [int]$CdpPort = 0,
    [switch]$SkipBuildCheck
)

$ErrorActionPreference = 'Stop'

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $RepoRoot
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

try {
    $Host.UI.RawUI.WindowTitle = 'RJ Musmul - Dev Runner'
} catch {}

Write-Host '=========================================' -ForegroundColor DarkCyan
Write-Host '         RJ Musmul - Dev Runner          ' -ForegroundColor Cyan
Write-Host '=========================================' -ForegroundColor DarkCyan
Write-Host "Repo Root: $RepoRoot" -ForegroundColor Gray

if ($CdpPort -lt 0 -or $CdpPort -gt 65535) {
    Write-Host '[ERROR] -CdpPort must be between 1 and 65535 (or 0 to disable).' -ForegroundColor Red
    exit 1
}

if (-not (Get-Command 'node' -ErrorAction SilentlyContinue)) {
    Write-Host '[ERROR] Required command "node" not found on PATH. Install Node.js >= 22.' -ForegroundColor Red
    exit 1
}

if (-not (Get-Command 'pnpm' -ErrorAction SilentlyContinue)) {
    Write-Host '[ERROR] Required command "pnpm" not found on PATH. Enable Corepack or install pnpm.' -ForegroundColor Red
    exit 1
}

$NodeModulesPath = Join-Path $RepoRoot 'node_modules'
if (-not (Test-Path -Path $NodeModulesPath -PathType Container)) {
    Write-Host '[ERROR] node_modules directory not found. Run "pnpm install" from the repo root first.' -ForegroundColor Red
    exit 1
}

$WireproxyPath = Join-Path $RepoRoot 'electron\resources\tools\wireproxy.exe'
if (-not (Test-Path -Path $WireproxyPath -PathType Leaf)) {
    Write-Host "[WARN] Missing electron\resources\tools\wireproxy.exe. Run 'node scripts/fetch-wireproxy.mjs' to fetch it." -ForegroundColor Yellow
}

$ElectronExe = Join-Path $RepoRoot 'electron\node_modules\electron\dist\electron.exe'
$MainJs = Join-Path $RepoRoot 'electron\dist\main.js'
$ToolsRoot = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA '.rjmusmul\tools' } else { '' }
$exitCode = 0

try {
    if ($CdpPort -gt 0) {
        if (-not $SkipBuildCheck) {
            Write-Host '[BUILD] Building @rj-musmul/electron...' -ForegroundColor Cyan
            $prevEap = $ErrorActionPreference
            $ErrorActionPreference = 'Continue'
            $global:LASTEXITCODE = 0
            try {
                & pnpm --filter @rj-musmul/electron build
                $exitCode = if ($null -ne $LASTEXITCODE) { [int]$LASTEXITCODE } else { 0 }
            } finally {
                $ErrorActionPreference = $prevEap
            }
            if ($exitCode -ne 0) {
                Write-Host "[ERROR] Electron build failed (exit code $exitCode)." -ForegroundColor Red
            }
        }

        if ($exitCode -eq 0) {
            if (-not (Test-Path -Path $ElectronExe -PathType Leaf)) {
                Write-Host "[ERROR] Electron binary not found at $ElectronExe. Run 'pnpm install' first." -ForegroundColor Red
                $exitCode = 1
            } elseif (-not (Test-Path -Path $MainJs -PathType Leaf)) {
                Write-Host "[ERROR] Built entrypoint not found at $MainJs. Run without -SkipBuildCheck or build @rj-musmul/electron first." -ForegroundColor Red
                $exitCode = 1
            } else {
                $ElectronExe = (Resolve-Path -Path $ElectronExe).Path
                $MainJs = (Resolve-Path -Path $MainJs).Path
                Write-Host "[LAUNCH] Starting Electron with CDP on port $CdpPort..." -ForegroundColor Cyan
                $prevEap = $ErrorActionPreference
                $ErrorActionPreference = 'Continue'
                $global:LASTEXITCODE = 0
                try {
                    # Pipe stdout through Out-Host so PowerShell waits for GUI-subsystem electron.exe and captures LASTEXITCODE.
                    & $ElectronExe $MainJs "--remote-debugging-port=$CdpPort" | Out-Host
                    $exitCode = if ($null -ne $LASTEXITCODE) { [int]$LASTEXITCODE } else { 0 }
                } finally {
                    $ErrorActionPreference = $prevEap
                }
            }
        }
    } elseif ($SkipBuildCheck) {
        if (-not (Test-Path -Path $ElectronExe -PathType Leaf)) {
            Write-Host "[ERROR] Electron binary not found at $ElectronExe. Run 'pnpm install' first." -ForegroundColor Red
            $exitCode = 1
        } elseif (-not (Test-Path -Path $MainJs -PathType Leaf)) {
            Write-Host "[ERROR] Built entrypoint not found at $MainJs. Run without -SkipBuildCheck or build @rj-musmul/electron first." -ForegroundColor Red
            $exitCode = 1
        } else {
            $ElectronExe = (Resolve-Path -Path $ElectronExe).Path
            $MainJs = (Resolve-Path -Path $MainJs).Path
            Write-Host '[LAUNCH] Starting Electron directly (-SkipBuildCheck)...' -ForegroundColor Cyan
            $prevEap = $ErrorActionPreference
            $ErrorActionPreference = 'Continue'
            $global:LASTEXITCODE = 0
            try {
                # Pipe stdout through Out-Host so PowerShell waits for GUI-subsystem electron.exe and captures LASTEXITCODE.
                & $ElectronExe $MainJs | Out-Host
                $exitCode = if ($null -ne $LASTEXITCODE) { [int]$LASTEXITCODE } else { 0 }
            } finally {
                $ErrorActionPreference = $prevEap
            }
        }
    } else {
        Write-Host '[LAUNCH] Starting @rj-musmul/electron dev...' -ForegroundColor Cyan
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        $global:LASTEXITCODE = 0
        try {
            & pnpm --filter @rj-musmul/electron dev
            $exitCode = if ($null -ne $LASTEXITCODE) { [int]$LASTEXITCODE } else { 0 }
        } finally {
            $ErrorActionPreference = $prevEap
        }
    }
} finally {
    $orphanList = @()
    $repoPrefix = $RepoRoot.TrimEnd('\') + '\'
    $toolsPrefix = if (-not [string]::IsNullOrWhiteSpace($ToolsRoot)) { $ToolsRoot.TrimEnd('\') + '\' } else { $null }
    $sidecarProcs = @(Get-Process -Name 'wireproxy', 'xray' -ErrorAction SilentlyContinue)

    foreach ($proc in $sidecarProcs) {
        if ($null -eq $proc) { continue }
        $procPath = $null
        try {
            $procPath = $proc.Path
        } catch {
            $procPath = $null
        }
        if ([string]::IsNullOrWhiteSpace($procPath)) { continue }
        $normalizedPath = $procPath.Replace('/', '\')
        $inRepo = $normalizedPath.StartsWith($repoPrefix, [System.StringComparison]::OrdinalIgnoreCase)
        $inTools = ($null -ne $toolsPrefix) -and $normalizedPath.StartsWith($toolsPrefix, [System.StringComparison]::OrdinalIgnoreCase)
        if ($inRepo -or $inTools) {
            $orphanList += "$($proc.Name) (PID $($proc.Id))"
        }
    }

    if ($orphanList.Count -gt 0) {
        Write-Host ("[WARN] Orphaned sidecar process(es) still running: " + ($orphanList -join ', ')) -ForegroundColor Yellow
    } else {
        Write-Host '[EXIT] No orphaned wireproxy/xray processes detected.' -ForegroundColor Gray
    }
    Write-Host "[EXIT] RJ Musmul dev runner exited (code $exitCode)." -ForegroundColor Cyan
}

exit $exitCode

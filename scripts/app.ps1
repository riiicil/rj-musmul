<#
.SYNOPSIS
    Single-window foreground desktop launcher for RJ Musmul.
.DESCRIPTION
    Launches the hardened Electron 45 desktop shell in the foreground using
    @rj-musmul/electron dev (pure Node 22+ TypeScript Main Process and zero-build
    Vanilla ESM frontend).
.EXAMPLE
    .\scripts\app.ps1
#>

$ErrorActionPreference = 'Stop'

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $RepoRoot
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

try {
    $Host.UI.RawUI.WindowTitle = 'RJ Musmul - App Launcher'
} catch {}

Write-Host '=========================================' -ForegroundColor DarkCyan
Write-Host '        RJ Musmul - App Launcher         ' -ForegroundColor Cyan
Write-Host '=========================================' -ForegroundColor DarkCyan
Write-Host "Repo Root: $RepoRoot" -ForegroundColor Gray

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

$ToolsRoot = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA '.rjmusmul\tools' } else { '' }
$exitCode = 0

Write-Host '[LAUNCH] Starting RJ Musmul Electron shell...' -ForegroundColor Cyan
Write-Host '-----------------------------------------' -ForegroundColor DarkCyan

try {
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $global:LASTEXITCODE = 0
    try {
        & pnpm --filter @rj-musmul/electron dev
        $exitCode = if ($null -ne $LASTEXITCODE) { [int]$LASTEXITCODE } else { 0 }
    } finally {
        $ErrorActionPreference = $prevEap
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
    Write-Host "[EXIT] RJ Musmul launcher exited (code $exitCode)." -ForegroundColor Cyan
}

exit $exitCode

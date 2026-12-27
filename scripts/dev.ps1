<#
.SYNOPSIS
    Development runner for RJ Musmul.
.DESCRIPTION
    Launches the hardened Electron 45 desktop workstation (pure Node 22+ TypeScript
    Main Process, zero-build Vanilla ESM frontend) directly. Rebuilds only when
    outputs are missing or stale unless -SkipBuildCheck or -ForceBuild is passed.
    Supports optional Chrome DevTools Protocol (CDP) debugging via -CdpPort.
.PARAMETER CdpPort
    Optional remote debugging port (1-65535) passed to Electron as --remote-debugging-port.
.PARAMETER SkipBuildCheck
    Skip the staleness check and build step and launch electron/dist/main.js directly.
.PARAMETER ForceBuild
    Always rebuild @rj-musmul/electron even if build outputs appear up to date.
.EXAMPLE
    .\scripts\dev.ps1
    .\scripts\dev.ps1 -CdpPort 9222
    .\scripts\dev.ps1 -CdpPort 9222 -SkipBuildCheck
    .\scripts\dev.ps1 -ForceBuild
#>
param(
    [int]$CdpPort = 0,
    [switch]$SkipBuildCheck,
    [switch]$ForceBuild
)

$ErrorActionPreference = 'Stop'

$RepoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
Set-Location -LiteralPath $RepoRoot
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

. (Join-Path $PSScriptRoot 'lib_launcher.ps1')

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

if ($ForceBuild -and $SkipBuildCheck) {
    Write-Host '[ERROR] Cannot combine -ForceBuild and -SkipBuildCheck.' -ForegroundColor Red
    exit 1
}

if (-not (Get-Command 'node' -ErrorAction SilentlyContinue)) {
    Write-Host '[ERROR] Required command "node" not found on PATH. Install Node.js >= 22.' -ForegroundColor Red
    exit 1
}

$NodeModulesPath = Join-Path $RepoRoot 'node_modules'
if (-not (Test-Path -LiteralPath $NodeModulesPath -PathType Container)) {
    Write-Host '[ERROR] node_modules directory not found. Run "pnpm install" from the repo root first.' -ForegroundColor Red
    exit 1
}

$WireproxyPath = Join-Path $RepoRoot 'electron\resources\tools\wireproxy.exe'
if (-not (Test-Path -LiteralPath $WireproxyPath -PathType Leaf)) {
    Write-Host "[WARN] Missing electron\resources\tools\wireproxy.exe. Run 'node scripts/fetch-wireproxy.mjs' to fetch it." -ForegroundColor Yellow
}

$ElectronExe = Join-Path $RepoRoot 'electron\node_modules\electron\dist\electron.exe'
$MainJs = Join-Path $RepoRoot 'electron\dist\main.js'
$ToolsRoot = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA '.rjmusmul\tools' } else { '' }
$exitCode = 0

try {
    $needsBuild = $false
    if ($ForceBuild) {
        $needsBuild = $true
    } elseif (-not $SkipBuildCheck) {
        $needsBuild = Test-ElectronBuildStale -RepoRoot $RepoRoot
        if (-not $needsBuild) {
            Write-Host '[BUILD] Electron build is up to date; skipping rebuild.' -ForegroundColor Gray
        }
    }

    if ($needsBuild) {
        if (-not (Get-Command 'pnpm' -ErrorAction SilentlyContinue)) {
            Write-Host '[ERROR] Electron build is missing or stale and required command "pnpm" was not found on PATH. Enable Corepack or install pnpm.' -ForegroundColor Red
            $exitCode = 1
        } else {
            $exitCode = Invoke-ElectronBuild -RepoRoot $RepoRoot
            if ($exitCode -ne 0) {
                Write-Host "[ERROR] Electron build failed (exit code $exitCode)." -ForegroundColor Red
            }
        }
    }

    if ($exitCode -eq 0) {
        $extraArgs = @()
        if ($CdpPort -gt 0) {
            $extraArgs = @("--remote-debugging-port=$CdpPort")
            Write-Host "[LAUNCH] Starting Electron with CDP on port $CdpPort..." -ForegroundColor Cyan
        } elseif ($SkipBuildCheck) {
            Write-Host '[LAUNCH] Starting Electron directly (-SkipBuildCheck)...' -ForegroundColor Cyan
        } else {
            Write-Host '[LAUNCH] Starting Electron directly...' -ForegroundColor Cyan
        }
        $exitCode = Start-ElectronDirect -ElectronExe $ElectronExe -MainJs $MainJs -ExtraArgs $extraArgs
    }
} finally {
    Invoke-OrphanSidecarCheck -RepoRoot $RepoRoot -ToolsRoot $ToolsRoot
    Write-Host "[EXIT] RJ Musmul dev runner exited (code $exitCode)." -ForegroundColor Cyan
}

exit $exitCode

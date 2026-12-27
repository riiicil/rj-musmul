<#
.SYNOPSIS
    Single-window foreground desktop launcher for RJ Musmul.
.DESCRIPTION
    Builds @rj-musmul/electron only when build outputs are missing or stale
    (unless -SkipBuild / -SkipBuildCheck is specified), then launches the
    hardened Electron 45 desktop shell directly without an intermediate shell.
.PARAMETER SkipBuild
    Skip the staleness check and build step and launch electron/dist/main.js directly.
.EXAMPLE
    .\scripts\app.ps1
    .\scripts\app.ps1 -SkipBuild
#>
param(
    [Alias('SkipBuildCheck')]
    [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'

$RepoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
Set-Location -LiteralPath $RepoRoot
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

. (Join-Path $PSScriptRoot 'lib_launcher.ps1')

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
    if (-not $SkipBuild) {
        if (Test-ElectronBuildStale -RepoRoot $RepoRoot) {
            if (-not (Get-Command 'pnpm' -ErrorAction SilentlyContinue)) {
                Write-Host '[ERROR] Electron build is missing or stale and required command "pnpm" was not found on PATH. Enable Corepack or install pnpm.' -ForegroundColor Red
                $exitCode = 1
            } else {
                $exitCode = Invoke-ElectronBuild -RepoRoot $RepoRoot
                if ($exitCode -ne 0) {
                    Write-Host "[ERROR] Electron build failed (exit code $exitCode)." -ForegroundColor Red
                }
            }
        } else {
            Write-Host '[BUILD] Electron build is up to date; skipping rebuild.' -ForegroundColor Gray
        }
    }

    if ($exitCode -eq 0) {
        Write-Host '[LAUNCH] Starting RJ Musmul Electron shell...' -ForegroundColor Cyan
        Write-Host '-----------------------------------------' -ForegroundColor DarkCyan
        $exitCode = Start-ElectronDirect -ElectronExe $ElectronExe -MainJs $MainJs
    }
} finally {
    Invoke-OrphanSidecarCheck -RepoRoot $RepoRoot -ToolsRoot $ToolsRoot
    Write-Host "[EXIT] RJ Musmul launcher exited (code $exitCode)." -ForegroundColor Cyan
}

exit $exitCode

<#
.SYNOPSIS
    Shared helper functions for RJ Musmul PowerShell launcher scripts.
.DESCRIPTION
    Provides build staleness detection, Electron build execution, direct
    GUI-subsystem Electron launching, and orphan sidecar process reporting.
    Compatible with Windows PowerShell 5.1.
#>

function Test-ElectronBuildStale {
    [OutputType([bool])]
    param(
        [Parameter(Mandatory = $true)]
        [string]$RepoRoot
    )

    $outputPaths = @(
        (Join-Path $RepoRoot 'electron\dist\main.js'),
        (Join-Path $RepoRoot 'electron\dist\page\gatewayPage.iife.js')
    )

    $oldestOutputUtc = [datetime]::MaxValue
    foreach ($outputPath in $outputPaths) {
        if (-not (Test-Path -LiteralPath $outputPath -PathType Leaf)) {
            return $true
        }
        $outputItem = Get-Item -LiteralPath $outputPath
        if ($outputItem.LastWriteTimeUtc -lt $oldestOutputUtc) {
            $oldestOutputUtc = $outputItem.LastWriteTimeUtc
        }
    }

    $srcDir = Join-Path $RepoRoot 'electron\src'
    if (Test-Path -LiteralPath $srcDir -PathType Container) {
        $srcFiles = Get-ChildItem -LiteralPath $srcDir -Recurse -File -ErrorAction SilentlyContinue
        foreach ($srcFile in $srcFiles) {
            if ($srcFile.LastWriteTimeUtc -gt $oldestOutputUtc) {
                return $true
            }
        }
    }

    $singleInputs = @(
        (Join-Path $RepoRoot 'electron\tsconfig.json'),
        (Join-Path $RepoRoot 'electron\package.json'),
        (Join-Path $RepoRoot 'scripts\build_gateway_page.mjs')
    )

    foreach ($inputPath in $singleInputs) {
        if (Test-Path -LiteralPath $inputPath -PathType Leaf) {
            $inputItem = Get-Item -LiteralPath $inputPath
            if ($inputItem.LastWriteTimeUtc -gt $oldestOutputUtc) {
                return $true
            }
        }
    }

    return $false
}

function Invoke-ElectronBuild {
    [OutputType([int])]
    param(
        [Parameter(Mandatory = $true)]
        [string]$RepoRoot
    )

    Write-Host '[BUILD] Building @rj-musmul/electron...' -ForegroundColor Cyan
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $global:LASTEXITCODE = 0
    $pushed = $false
    $exitCode = 0

    try {
        Push-Location -LiteralPath $RepoRoot
        $pushed = $true
        & pnpm --filter @rj-musmul/electron build | Out-Host
        $exitCode = if ($null -ne $LASTEXITCODE) { [int]$LASTEXITCODE } else { 0 }
    } finally {
        if ($pushed) {
            Pop-Location
        }
        $ErrorActionPreference = $prevEap
    }

    return [int]$exitCode
}

function Invoke-OrphanSidecarCheck {
    param(
        [Parameter(Mandatory = $true)]
        [string]$RepoRoot,
        [AllowEmptyString()]
        [string]$ToolsRoot = ''
    )

    $orphanList = @()
    $repoPrefix = $RepoRoot.Replace('/', '\').TrimEnd('\') + '\'
    $toolsPrefix = if (-not [string]::IsNullOrWhiteSpace($ToolsRoot)) {
        $ToolsRoot.Replace('/', '\').TrimEnd('\') + '\'
    } else {
        $null
    }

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
}

function Start-ElectronDirect {
    [OutputType([int])]
    param(
        [Parameter(Mandatory = $true)]
        [string]$ElectronExe,
        [Parameter(Mandatory = $true)]
        [string]$MainJs,
        [string[]]$ExtraArgs = @()
    )

    if (-not (Test-Path -LiteralPath $ElectronExe -PathType Leaf)) {
        Write-Host "[ERROR] Electron binary not found at $ElectronExe. Run 'pnpm install' first." -ForegroundColor Red
        return 1
    }

    if (-not (Test-Path -LiteralPath $MainJs -PathType Leaf)) {
        Write-Host "[ERROR] Built entrypoint not found at $MainJs. Run without -SkipBuildCheck or build @rj-musmul/electron first." -ForegroundColor Red
        return 1
    }

    $resolvedExe = (Resolve-Path -LiteralPath $ElectronExe).Path
    $resolvedMain = (Resolve-Path -LiteralPath $MainJs).Path
    Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $global:LASTEXITCODE = 0
    $exitCode = 0

    try {
        # Pipe stdout through Out-Host so PowerShell waits for GUI-subsystem electron.exe and captures LASTEXITCODE.
        if ($ExtraArgs -and $ExtraArgs.Count -gt 0) {
            & $resolvedExe $resolvedMain @ExtraArgs | Out-Host
        } else {
            & $resolvedExe $resolvedMain | Out-Host
        }
        $exitCode = if ($null -ne $LASTEXITCODE) { [int]$LASTEXITCODE } else { 0 }
    } finally {
        $ErrorActionPreference = $prevEap
    }

    return [int]$exitCode
}

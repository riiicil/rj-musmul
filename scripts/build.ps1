$ErrorActionPreference = 'Stop'

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
Push-Location $repoRoot
try {
  $wireproxyExe = Join-Path $repoRoot 'electron\resources\tools\wireproxy.exe'
  $sidecarSrc = Join-Path $repoRoot 'electron\src\network\sidecarManager.ts'
  if (-not (Test-Path $sidecarSrc)) {
    throw "Sidecar manifest not found: $sidecarSrc"
  }

  $sidecarText = Get-Content -Raw -Path $sidecarSrc
  $pinMatch = [regex]::Match(
    $sidecarText,
    "wireproxy_windows_amd64\.tar\.gz'[\s\S]*?exeSha256:\s*'([0-9a-f]{64})'"
  )
  if (-not $pinMatch.Success) {
    throw 'Could not read pinned wireproxy.exe SHA-256 from electron/src/network/sidecarManager.ts.'
  }
  $expectedWireproxySha = $pinMatch.Groups[1].Value.ToLowerInvariant()

  $needsFetch = -not (Test-Path $wireproxyExe)
  if (-not $needsFetch) {
    $actualSha = (Get-FileHash -Algorithm SHA256 -Path $wireproxyExe).Hash.ToLowerInvariant()
    if ($actualSha -ne $expectedWireproxySha) {
      Write-Host "[BUILD] wireproxy.exe SHA-256 mismatch ($actualSha != $expectedWireproxySha); re-fetching..."
      $needsFetch = $true
    }
  }

  if ($needsFetch) {
    Write-Host '[BUILD] Fetching verified wireproxy.exe for offline bundling...'
    node scripts/fetch-wireproxy.mjs
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  }

  $finalWireproxySha = (Get-FileHash -Algorithm SHA256 -Path $wireproxyExe).Hash.ToLowerInvariant()
  if ($finalWireproxySha -ne $expectedWireproxySha) {
    throw "wireproxy.exe SHA-256 verification failed. Expected $expectedWireproxySha, got $finalWireproxySha."
  }
  Write-Host "[BUILD] Verified wireproxy.exe SHA-256: $finalWireproxySha"

  Write-Host '[BUILD] Running check.ps1 verification gates...'
  & (Join-Path $PSScriptRoot 'check.ps1')
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

  Write-Host '[BUILD] Packaging Windows NSIS and Portable artifacts...'
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    pnpm --filter @rj-musmul/electron run pack
    $packExit = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prevEap
  }
  if ($packExit -ne 0) { exit $packExit }

  $packagedExe = Join-Path $repoRoot 'dist\win-unpacked\RJ Musmul.exe'
  if (-not (Test-Path $packagedExe)) {
    throw "Packaged executable missing: $packagedExe"
  }

  Write-Host '[BUILD] Verifying packaged Electron fuses...'
  node scripts/verify_electron_fuses.mjs $packagedExe
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

  $distDir = Join-Path $repoRoot 'dist'
  $artifacts = Get-ChildItem -Path $distDir -File -Filter '*.exe' | Sort-Object Name
  if (-not $artifacts -or $artifacts.Count -eq 0) {
    throw "No installer or portable .exe artifacts found in $distDir."
  }

  $sumLines = @()
  foreach ($artifact in $artifacts) {
    $hash = (Get-FileHash -Algorithm SHA256 -Path $artifact.FullName).Hash.ToLowerInvariant()
    $sumLines += "$hash  $($artifact.Name)"
  }
  $sumsPath = Join-Path $distDir 'SHA256SUMS.txt'
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($sumsPath, (($sumLines -join "`n") + "`n"), $utf8NoBom)

  Write-Host "[BUILD] Generated ${sumsPath}:"
  foreach ($line in $sumLines) {
    Write-Host "  $line"
  }
  Write-Host '[BUILD_OK] Release packaging and verification completed.'
} finally {
  Pop-Location
}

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

  $rootPkg = Get-Content -Raw -Path (Join-Path $repoRoot 'package.json') | ConvertFrom-Json
  $appVersion = ([string]$rootPkg.version).Trim()
  if (-not $appVersion) {
    throw "Root package.json is missing a valid 'version' field."
  }

  $distDir = Join-Path $repoRoot 'dist'
  $winUnpacked = Join-Path $distDir 'win-unpacked'
  $packagedExe = Join-Path $winUnpacked 'RJ Musmul.exe'
  if (-not (Test-Path $packagedExe)) {
    throw "Packaged executable missing: $packagedExe"
  }

  Write-Host '[BUILD] Auditing dist/win-unpacked/ for forbidden secrets or scratch files...'
  $forbiddenFileRegex = '(?i)(\.sqlite3(-wal|-shm)?$|^vault\.json$|^\.env(\..+)?$|\.env$|\.(key|pem|conf)$)'
  $forbiddenDirRegex = '(?i)(^|[\\/])(bahan|scratch)([\\/]|$)'
  $unpackedViolations = @()
  Get-ChildItem -Path $winUnpacked -Recurse -Force | ForEach-Object {
    $rel = $_.FullName.Substring($winUnpacked.Length).TrimStart('\', '/')
    if ($rel -match $forbiddenDirRegex -or (-not $_.PSIsContainer -and $_.Name -match $forbiddenFileRegex)) {
      $unpackedViolations += $_.FullName
    }
  }
  if ($unpackedViolations.Count -gt 0) {
    throw ("Packaging hygiene audit failed; forbidden item(s) found in win-unpacked:`n" + ($unpackedViolations -join "`n"))
  }
  Write-Host '[BUILD] win-unpacked hygiene audit passed.'

  Write-Host '[BUILD] Verifying packaged Electron fuses...'
  node scripts/verify_electron_fuses.mjs $packagedExe
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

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

  $installerExe = Join-Path $distDir 'rj-musmul-installer.exe'
  if (-not (Test-Path $installerExe)) {
    throw "Expected NSIS installer missing: $installerExe"
  }

  $releasesDir = Join-Path $repoRoot 'releases'
  if (-not (Test-Path $releasesDir)) {
    New-Item -ItemType Directory -Path $releasesDir -Force | Out-Null
  }
  $zipStage = Join-Path $distDir '_zip_stage'
  $zipPath = Join-Path $releasesDir "v$appVersion.zip"
  if (Test-Path $zipStage) { Remove-Item -Path $zipStage -Recurse -Force }
  if (Test-Path $zipPath) { Remove-Item -Path $zipPath -Force }
  New-Item -ItemType Directory -Path $zipStage -Force | Out-Null

  Write-Host "[BUILD] Creating release archive releases/v$appVersion.zip..."
  try {
    Copy-Item -Path $installerExe -Destination (Join-Path $zipStage 'rj-musmul-installer.exe') -Force
    Copy-Item -Path $sumsPath -Destination (Join-Path $zipStage 'SHA256SUMS.txt') -Force

    foreach ($docFile in @('README.md', 'CHANGELOG.md', 'LICENSE', 'THIRD_PARTY_LICENSES.md')) {
      $srcPath = Join-Path $repoRoot $docFile
      if (-not (Test-Path $srcPath)) {
        throw "Required release archive file missing: $srcPath"
      }
      Copy-Item -Path $srcPath -Destination (Join-Path $zipStage $docFile) -Force
    }

    foreach ($urlFile in @('SC.url', 'SUPPORT ME.url')) {
      $urlSrc = Join-Path (Join-Path $repoRoot 'bahan') $urlFile
      if (Test-Path $urlSrc) {
        Copy-Item -Path $urlSrc -Destination (Join-Path $zipStage $urlFile) -Force
        Write-Host "[BUILD] Included optional link: bahan/$urlFile"
      } else {
        Write-Host "[BUILD] Optional link not present (skipped): bahan/$urlFile"
      }
    }

    Compress-Archive -Path (Join-Path $zipStage '*') -DestinationPath $zipPath -CompressionLevel Optimal -Force
  } finally {
    if (Test-Path $zipStage) {
      Remove-Item -Path $zipStage -Recurse -Force
    }
  }

  $zipItem = Get-Item -Path $zipPath
  $zipSizeMb = [math]::Round($zipItem.Length / 1MB, 2)
  $zipSha = (Get-FileHash -Algorithm SHA256 -Path $zipPath).Hash.ToLowerInvariant()
  Write-Host "[BUILD] Release ZIP created: $zipPath ($($zipItem.Length) bytes / ${zipSizeMb} MiB)"
  Write-Host "[BUILD] Release ZIP SHA-256: $zipSha"
  Write-Host '[BUILD_OK] Release packaging and verification completed.'
} finally {
  Pop-Location
}

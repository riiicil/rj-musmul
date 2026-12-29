$ErrorActionPreference = 'Stop'

Write-Host '[CHECK] Running zero-emoji hygiene scan...'
node scripts/check_no_emoji.mjs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host '[CHECK] Running version synchronization check...'
node scripts/sync_version.mjs --check
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if (Test-Path 'electron/tsconfig.json') {
  Write-Host '[CHECK] Building and typechecking Electron TypeScript...'
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    pnpm --filter @rj-musmul/electron run build
    $buildExit = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prevEap
  }
  if ($buildExit -ne 0) { exit $buildExit }
}

$coreTests = Get-ChildItem -Path 'tests/core' -Filter '*.test.mjs' -ErrorAction SilentlyContinue
if ($coreTests) {
  Write-Host '[CHECK] Running core unit tests...'
  node --test tests/core/*.test.mjs
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

$frontendTests = Get-ChildItem -Path 'tests/frontend' -Filter '*.test.mjs' -ErrorAction SilentlyContinue
if ($frontendTests) {
  Write-Host '[CHECK] Running frontend DOM tests...'
  node --test tests/frontend/*.test.mjs
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

$packagedExe = 'dist/win-unpacked/RJ Musmul.exe'
if (Test-Path $packagedExe) {
  Write-Host '[CHECK] Verifying packaged Electron fuses...'
  node scripts/verify_electron_fuses.mjs $packagedExe
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

Write-Host '[CHECK_OK] All active verification gates passed.'

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  EXPECTED_HARDENED_FUSES,
  FUSE_SENTINEL,
  readElectronFuseWire,
  verifyElectronBinaryFuses
} from '../../scripts/verify_electron_fuses.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8'));
}

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(buf.length >= 24, `PNG too small: ${filePath}`);
  assert.equal(buf.subarray(0, 8).equals(sig), true, `Invalid PNG signature: ${filePath}`);
  assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR', `Missing IHDR chunk: ${filePath}`);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bytes: buf.length
  };
}

function readIcoSizes(filePath) {
  const buf = fs.readFileSync(filePath);
  assert.ok(buf.length >= 6, `ICO too small: ${filePath}`);
  assert.equal(buf.readUInt16LE(0), 0, 'ICO reserved field must be 0');
  assert.equal(buf.readUInt16LE(2), 1, 'ICO type field must be 1');
  const count = buf.readUInt16LE(4);
  assert.ok(buf.length >= 6 + count * 16, 'ICO directory truncated');
  const sizes = [];
  for (let i = 0; i < count; i += 1) {
    const off = 6 + i * 16;
    const width = buf[off] === 0 ? 256 : buf[off];
    const height = buf[off + 1] === 0 ? 256 : buf[off + 1];
    const sizeBytes = buf.readUInt32LE(off + 8);
    const dataOffset = buf.readUInt32LE(off + 12);
    assert.ok(sizeBytes > 0, `ICO frame ${i} has zero length`);
    assert.ok(dataOffset + sizeBytes <= buf.length, `ICO frame ${i} extends past EOF`);
    sizes.push(`${width}x${height}`);
  }
  return sizes;
}

test('package.json and electron/package.json are synced at release version 0.1.0', () => {
  const rootPkg = readJson('package.json');
  const electronPkg = readJson('electron/package.json');
  assert.equal(rootPkg.version, '0.1.0');
  assert.equal(electronPkg.version, '0.1.0');
});

test('electron/package.json bundles wireproxy.exe, includes installer.nsh, and keeps 7 hardened fuses', () => {
  const electronPkg = readJson('electron/package.json');
  const { build } = electronPkg;
  assert.ok(build, 'electron/package.json missing build config');

  assert.equal(build.nsis?.include, 'build/installer.nsh');
  const extra = Array.isArray(build.extraResources) ? build.extraResources : [];
  const hasWireproxy = extra.some(
    (item) =>
      item &&
      typeof item === 'object' &&
      item.from === 'resources/tools/wireproxy.exe' &&
      item.to === 'tools/wireproxy.exe'
  );
  assert.equal(hasWireproxy, true, 'extraResources must bundle wireproxy.exe into tools/');

  assert.deepEqual(build.electronFuses, {
    runAsNode: false,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    grantFileProtocolExtraPrivileges: false
  });
});

test('electron/build/installer.nsh defines NSIS hooks that terminate app and sidecars', () => {
  const nshPath = path.join(REPO_ROOT, 'electron', 'build', 'installer.nsh');
  assert.equal(fs.existsSync(nshPath), true, 'Missing electron/build/installer.nsh');
  const src = fs.readFileSync(nshPath, 'utf8');

  assert.ok(src.includes('!macro customInit'), 'Missing customInit macro');
  assert.ok(src.includes('!macro customUnInit'), 'Missing customUnInit macro');
  assert.ok(src.includes('!macro customCheckAppRunning'), 'Missing customCheckAppRunning macro');
  assert.ok(src.includes('nsExec::ExecToLog'), 'Expected nsExec::ExecToLog usage');
  assert.ok(src.includes('taskkill.exe'), 'Expected explicit taskkill.exe invocation');
  assert.ok(src.includes('/F /T /IM "RJ Musmul.exe"'), 'Must terminate RJ Musmul.exe');
  assert.ok(src.includes('/F /T /IM "wireproxy.exe"'), 'Must terminate wireproxy.exe');
  assert.ok(src.includes('/F /T /IM "xray.exe"'), 'Must terminate xray.exe');
  assert.ok(src.includes('/F /T /IM "cloudflared.exe"'), 'Must terminate cloudflared.exe');
});

test('verify_electron_fuses.mjs exposes expected hardened fuse specs and helpers', () => {
  assert.equal(typeof FUSE_SENTINEL, 'string');
  assert.equal(EXPECTED_HARDENED_FUSES.length, 7);
  assert.equal(typeof readElectronFuseWire, 'function');
  assert.equal(typeof verifyElectronBinaryFuses, 'function');

  const missingReport = verifyElectronBinaryFuses(
    path.join(REPO_ROOT, 'dist', 'nonexistent-rj-musmul.exe')
  );
  assert.equal(missingReport.ok, false);
  assert.ok(missingReport.errors.length >= 1);
});

test('app.ico contains all 7 icon sizes and PNG assets match required dimensions', () => {
  const icoPath = path.join(REPO_ROOT, 'resources', 'icons', 'app.ico');
  const appPngPath = path.join(REPO_ROOT, 'resources', 'icons', 'app.png');
  const mobileIconPath = path.join(REPO_ROOT, 'frontend', 'mobile', 'icon.png');
  const manifest = readJson('frontend/mobile/manifest.webmanifest');

  const sizes = readIcoSizes(icoPath);
  for (const expected of ['16x16', '24x24', '32x32', '48x48', '64x64', '128x128', '256x256']) {
    assert.ok(sizes.includes(expected), `app.ico missing ${expected} frame (got ${sizes.join(', ')})`);
  }

  const appPng = readPngDimensions(appPngPath);
  assert.equal(appPng.width, 512);
  assert.equal(appPng.height, 512);
  assert.ok(appPng.bytes < 1024 * 1024, `app.png should be optimized (< 1 MB), got ${appPng.bytes}`);

  const mobilePng = readPngDimensions(mobileIconPath);
  assert.equal(mobilePng.width, 256);
  assert.equal(mobilePng.height, 256);
  assert.ok(
    mobilePng.bytes < 512 * 1024,
    `frontend/mobile/icon.png should be optimized (< 512 KB), got ${mobilePng.bytes}`
  );
  assert.equal(manifest.icons?.[0]?.sizes, '256x256');
});

test('scripts/build.ps1 and scripts/check.ps1 parse cleanly in PowerShell', { skip: process.platform !== 'win32' }, () => {
  for (const rel of ['scripts/build.ps1', 'scripts/check.ps1']) {
    const fullPath = path.join(REPO_ROOT, rel);
    assert.equal(fs.existsSync(fullPath), true, `Missing ${rel}`);
    const psCmd = [
      '$tokens = $null; $errors = $null;',
      `[System.Management.Automation.Language.Parser]::ParseFile('${fullPath.replace(/'/g, "''")}', [ref]$tokens, [ref]$errors) | Out-Null;`,
      'if ($errors.Count -gt 0) { $errors | ForEach-Object { Write-Error $_.ToString() }; exit 1 }'
    ].join(' ');
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], {
      encoding: 'utf8',
      windowsHide: true
    });
  }
});

test('scripts/check.ps1 wires verify_electron_fuses.mjs conditionally when packaged exe exists', () => {
  const checkSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'check.ps1'), 'utf8');
  assert.ok(checkSrc.includes('dist/win-unpacked/RJ Musmul.exe'));
  assert.ok(checkSrc.includes('Test-Path $packagedExe'));
  assert.ok(checkSrc.includes('node scripts/verify_electron_fuses.mjs $packagedExe'));
});

test('scripts/cdp_smoke.mjs exists and has valid ESM syntax', () => {
  const smokePath = path.join(REPO_ROOT, 'scripts', 'cdp_smoke.mjs');
  assert.equal(fs.existsSync(smokePath), true, 'Missing scripts/cdp_smoke.mjs');
  execFileSync(process.execPath, ['--check', smokePath], { stdio: 'pipe' });
});

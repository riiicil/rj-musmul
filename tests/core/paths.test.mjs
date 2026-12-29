import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  LEGACY_MIGRATION_MARKER,
  migrateLegacyUserDataIfNeeded,
  resolveAppDataLayout,
  resolveExtraResourcesDir,
  resolveFrontendDir,
  resolveIconPath
} from '../../electron/dist/paths.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ELECTRON_DIST = path.join(REPO_ROOT, 'electron', 'dist');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('resolveFrontendDir resolves repo root frontend in dev mode', () => {
  const dir = resolveFrontendDir({
    baseDir: ELECTRON_DIST,
    isPackaged: false,
    appPath: path.join(REPO_ROOT, 'electron')
  });
  assert.equal(path.resolve(dir), path.join(REPO_ROOT, 'frontend'));
  assert.equal(fs.existsSync(path.join(dir, 'index.html')), true);
});

test('resolveFrontendDir falls back to baseDir/../frontend in dev mode when present', () => {
  const tmp = makeTempDir('rjmm-paths-dev-');
  try {
    const baseDir = path.join(tmp, 'electron', 'dist');
    const localFrontend = path.join(tmp, 'electron', 'frontend');
    fs.mkdirSync(baseDir, { recursive: true });
    fs.mkdirSync(localFrontend, { recursive: true });
    fs.writeFileSync(path.join(localFrontend, 'index.html'), '<!doctype html>', 'utf8');

    const resolved = resolveFrontendDir({ baseDir, isPackaged: false });
    assert.equal(path.resolve(resolved), localFrontend);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('resolveFrontendDir resolves appPath/frontend in packaged mode', () => {
  const tmp = makeTempDir('rjmm-paths-pkg-');
  try {
    const appPath = path.join(tmp, 'app.asar');
    const pkgFrontend = path.join(appPath, 'frontend');
    const baseDir = path.join(appPath, 'dist');
    fs.mkdirSync(pkgFrontend, { recursive: true });
    fs.mkdirSync(baseDir, { recursive: true });
    fs.writeFileSync(path.join(pkgFrontend, 'index.html'), '<!doctype html>', 'utf8');

    const resolved = resolveFrontendDir({ baseDir, isPackaged: true, appPath });
    assert.equal(path.resolve(resolved), pkgFrontend);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('resolveExtraResourcesDir prefers electron/resources/tools in dev mode and resourcesPath when packaged', () => {
  const tmp = makeTempDir('rjmm-paths-res-');
  try {
    const baseDir = path.join(tmp, 'electron', 'dist');
    const devResources = path.join(tmp, 'electron', 'resources');
    const fakeElectronResources = path.join(tmp, 'node_modules', 'electron', 'dist', 'resources');
    fs.mkdirSync(baseDir, { recursive: true });
    fs.mkdirSync(path.join(devResources, 'tools'), { recursive: true });
    fs.mkdirSync(fakeElectronResources, { recursive: true });

    const devResolved = resolveExtraResourcesDir({
      baseDir,
      isPackaged: false,
      resourcesPath: fakeElectronResources
    });
    assert.equal(path.resolve(devResolved), devResources);

    const pkgResolved = resolveExtraResourcesDir({
      baseDir,
      isPackaged: true,
      resourcesPath: fakeElectronResources
    });
    assert.equal(path.resolve(pkgResolved), fakeElectronResources);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('resolveIconPath finds repo icon in dev mode and resourcesPath icon first when present', () => {
  const repoIcon = resolveIconPath({
    baseDir: ELECTRON_DIST,
    resourcesPath: path.join(REPO_ROOT, 'nonexistent-resources')
  });
  if (fs.existsSync(path.join(REPO_ROOT, 'resources', 'icons', 'app.ico'))) {
    assert.equal(path.resolve(repoIcon), path.join(REPO_ROOT, 'resources', 'icons', 'app.ico'));
  }

  const tmp = makeTempDir('rjmm-paths-icon-');
  try {
    const resDir = path.join(tmp, 'resources');
    const iconFile = path.join(resDir, 'icons', 'app.ico');
    fs.mkdirSync(path.dirname(iconFile), { recursive: true });
    fs.writeFileSync(iconFile, 'ico', 'utf8');

    const resolved = resolveIconPath({
      baseDir: ELECTRON_DIST,
      resourcesPath: resDir
    });
    assert.equal(path.resolve(resolved), iconFile);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('resolveAppDataLayout handles RJ_MUSMUL_DATA_DIR override, packaged, and isolated dev layouts', () => {
  const tmp = makeTempDir('rjmm-layout-');
  try {
    const overrideDir = path.join(tmp, 'smoke-data');
    const localAppData = path.join(tmp, 'LocalAppData');
    const appData = path.join(tmp, 'RoamingAppData');

    const overrideLayout = resolveAppDataLayout({
      isPackaged: true,
      env: {
        RJ_MUSMUL_DATA_DIR: overrideDir,
        LOCALAPPDATA: localAppData,
        APPDATA: appData
      }
    });
    assert.equal(overrideLayout.mode, 'override');
    assert.equal(overrideLayout.dataDir, path.resolve(overrideDir));
    assert.equal(overrideLayout.userDataDir, path.join(path.resolve(overrideDir), 'user-data'));
    assert.equal(overrideLayout.sessionDataDir, overrideLayout.userDataDir);
    assert.equal(overrideLayout.legacyUserDataDir, null);
    assert.equal(overrideLayout.shouldApplyUserDataPath, true);

    const overrideExplicitArg = resolveAppDataLayout({
      isPackaged: false,
      env: { RJ_MUSMUL_DATA_DIR: overrideDir },
      hasExplicitUserDataArg: true
    });
    assert.equal(overrideExplicitArg.shouldApplyUserDataPath, false);

    const packagedLayout = resolveAppDataLayout({
      isPackaged: true,
      env: { LOCALAPPDATA: localAppData, APPDATA: appData }
    });
    assert.equal(packagedLayout.mode, 'packaged');
    assert.equal(packagedLayout.dataDir, path.join(localAppData, '.rjmusmul'));
    assert.equal(
      packagedLayout.userDataDir,
      path.join(localAppData, '.rjmusmul', 'electron-session')
    );
    assert.equal(packagedLayout.sessionDataDir, packagedLayout.userDataDir);
    assert.equal(
      packagedLayout.legacyUserDataDir,
      path.join(appData, '@rj-musmul', 'electron')
    );

    const devLayout = resolveAppDataLayout({
      isPackaged: false,
      env: { LOCALAPPDATA: localAppData, APPDATA: appData }
    });
    assert.equal(devLayout.mode, 'dev');
    assert.equal(devLayout.dataDir, path.join(localAppData, '.rjmusmul', 'dev'));
    assert.equal(
      devLayout.userDataDir,
      path.join(localAppData, '.rjmusmul', 'electron-session-dev')
    );
    assert.equal(devLayout.sessionDataDir, devLayout.userDataDir);
    assert.equal(devLayout.legacyUserDataDir, null);

    // Ensure dev dataDir/vault/session never collide with packaged paths.
    assert.notEqual(devLayout.dataDir, packagedLayout.dataDir);
    assert.notEqual(devLayout.userDataDir, packagedLayout.userDataDir);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('migrateLegacyUserDataIfNeeded performs one-time non-destructive copy and skips lock files', () => {
  const tmp = makeTempDir('rjmm-migrate-');
  try {
    const legacyDir = path.join(tmp, 'legacy');
    const targetDir = path.join(tmp, 'target');

    assert.equal(
      migrateLegacyUserDataIfNeeded({ legacyDir, targetDir }).reason,
      'missing-legacy'
    );
    assert.equal(
      migrateLegacyUserDataIfNeeded({ legacyDir, targetDir: legacyDir }).reason,
      'same-dir'
    );

    fs.mkdirSync(path.join(legacyDir, 'Partitions', 'acc-1'), { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'Local State'), '{"os_crypt":{}}', 'utf8');
    fs.writeFileSync(path.join(legacyDir, 'Partitions', 'acc-1', 'Cookies'), 'cookie-data', 'utf8');
    fs.writeFileSync(path.join(legacyDir, 'SingletonLock'), 'lock', 'utf8');
    fs.writeFileSync(path.join(legacyDir, 'lockfile'), 'lock', 'utf8');

    fs.mkdirSync(targetDir, { recursive: true });
    const first = migrateLegacyUserDataIfNeeded({ legacyDir, targetDir });
    assert.equal(first.migrated, true);
    assert.equal(first.reason, 'copied');
    assert.equal(first.copiedEntries, 2);
    assert.equal(fs.existsSync(path.join(targetDir, 'Local State')), true);
    assert.equal(
      fs.readFileSync(path.join(targetDir, 'Partitions', 'acc-1', 'Cookies'), 'utf8'),
      'cookie-data'
    );
    assert.equal(fs.existsSync(path.join(targetDir, 'SingletonLock')), false);
    assert.equal(fs.existsSync(path.join(targetDir, 'lockfile')), false);
    assert.equal(fs.existsSync(path.join(targetDir, LEGACY_MIGRATION_MARKER)), true);
    // Non-destructive: legacy folder and contents remain untouched.
    assert.equal(fs.existsSync(path.join(legacyDir, 'Local State')), true);
    assert.equal(fs.existsSync(path.join(legacyDir, 'Partitions', 'acc-1', 'Cookies')), true);

    // Re-running is a no-op.
    const second = migrateLegacyUserDataIfNeeded({ legacyDir, targetDir });
    assert.equal(second.migrated, false);
    assert.equal(second.reason, 'already-initialized');

    // Target with existing Local State (without marker) is also left untouched.
    const existingTarget = path.join(tmp, 'existing-target');
    fs.mkdirSync(existingTarget, { recursive: true });
    fs.writeFileSync(path.join(existingTarget, 'Local State'), '{"keep":true}', 'utf8');
    const skipped = migrateLegacyUserDataIfNeeded({ legacyDir, targetDir: existingTarget });
    assert.equal(skipped.migrated, false);
    assert.equal(skipped.reason, 'already-initialized');
    assert.equal(
      fs.readFileSync(path.join(existingTarget, 'Local State'), 'utf8'),
      '{"keep":true}'
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

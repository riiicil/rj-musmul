import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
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

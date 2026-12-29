import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveTrayIconCandidates } from '../../electron/dist/paths.js';

const pathsSrc = fs.readFileSync(path.resolve(process.cwd(), 'electron/src/paths.ts'), 'utf8');
const mainSrc = fs.readFileSync(path.resolve(process.cwd(), 'electron/src/main.ts'), 'utf8');
const preloadSrc = fs.readFileSync(path.resolve(process.cwd(), 'electron/src/preload.ts'), 'utf8');
const bridgeSrc = fs.readFileSync(
  path.resolve(process.cwd(), 'frontend/services/ipc_bridge.js'),
  'utf8'
);
const settingsSrc = fs.readFileSync(
  path.resolve(process.cwd(), 'frontend/pages/settings.js'),
  'utf8'
);

test('5.2 2.2+C2: main.ts sets unified userData and sessionData before single-instance lock', () => {
  const layoutIdx = mainSrc.indexOf('resolveAppDataLayout(');
  const migrateIdx = mainSrc.indexOf('migrateLegacyUserDataIfNeeded(');
  const userDataIdx = mainSrc.indexOf("app.setPath('userData'");
  const sessionDataIdx = mainSrc.indexOf("app.setPath('sessionData'");
  const lockIdx = mainSrc.indexOf('app.requestSingleInstanceLock()');
  const readyIdx = mainSrc.indexOf('app.whenReady()');

  assert.ok(layoutIdx > 0, 'must resolve app data layout');
  assert.ok(migrateIdx > layoutIdx, 'must migrate legacy userData before switching path');
  assert.ok(userDataIdx > migrateIdx, 'must set userData after migration');
  assert.ok(sessionDataIdx > userDataIdx, 'must set sessionData alongside userData');
  assert.ok(lockIdx > sessionDataIdx, 'must acquire single-instance lock after setPath');
  assert.ok(readyIdx > lockIdx, 'must acquire lock before whenReady');
});

test('5.2 2.1: system tray, close-to-tray intercept, showFromTray, and full quit teardown are wired', () => {
  assert.ok(mainSrc.includes('Tray'), 'must import Tray');
  assert.ok(mainSrc.includes('Menu'), 'must import Menu');
  assert.ok(mainSrc.includes('nativeImage'), 'must import nativeImage');
  assert.ok(mainSrc.includes("const CLOSE_TO_TRAY_KEY = 'close_to_tray';"));
  assert.ok(mainSrc.includes("return getSetting(CLOSE_TO_TRAY_KEY, '0') === '1';"));
  assert.ok(mainSrc.includes("closeToTray: getSetting(CLOSE_TO_TRAY_KEY, '0') === '1'"));
  assert.ok(mainSrc.includes("obj.closeToTray === '0' || obj.closeToTray === '1'"));
  assert.ok(mainSrc.includes('typeof obj.closeToTray === \'boolean\''));
  assert.ok(pathsSrc.includes('export function resolveTrayIconCandidates('));
  assert.ok(pathsSrc.includes("path.join(opts.resourcesPath, 'icons', 'app.png')"));

  // Tray creation must fall back from app.ico -> app.png -> emergency PNG data URL and resize on win32.
  const imgStart = mainSrc.indexOf('function createTrayImage()');
  const hideStart = mainSrc.indexOf('function hideToTray()', imgStart);
  assert.ok(imgStart > 0 && hideStart > imgStart);
  const imgBlock = mainSrc.slice(imgStart, hideStart);
  assert.ok(imgBlock.includes('resolveTrayIconCandidates('));
  assert.ok(imgBlock.includes('nativeImage.createFromPath(candidate)'));
  assert.ok(imgBlock.includes('img.isEmpty()'));
  assert.ok(imgBlock.includes("img.resize({ width: 16, height: 16 })"));
  assert.ok(imgBlock.includes('nativeImage.createFromDataURL(TRAY_FALLBACK_ICON_DATA_URL)'));

  // settings:update must lazily initialize tray when closeToTray is enabled.
  const updateCloseIdx = mainSrc.indexOf('if (obj.closeToTray !== undefined)');
  const updateCloseEndIdx = mainSrc.indexOf('if (obj.studioSoundEnabled !== undefined)', updateCloseIdx);
  assert.ok(updateCloseIdx > 0 && updateCloseEndIdx > updateCloseIdx);
  const updateCloseBlock = mainSrc.slice(updateCloseIdx, updateCloseEndIdx);
  assert.ok(updateCloseBlock.includes('if (isCloseToTrayEnabled())'));
  assert.ok(updateCloseBlock.includes('initTray();'));

  // Close intercept must guard against quitting and headless smoke, lazily init tray, then detach + release lease.
  const closeIdx = mainSrc.indexOf("win.on('close'");
  const closedIdx = mainSrc.indexOf("win.on('closed'", closeIdx);
  assert.ok(closeIdx > 0 && closedIdx > closeIdx);
  const closeBlock = mainSrc.slice(closeIdx, closedIdx);
  assert.ok(closeBlock.includes('!isQuitting'));
  assert.ok(closeBlock.includes('!quitRequested'));
  assert.ok(closeBlock.includes('isCloseToTrayEnabled()'));
  assert.ok(closeBlock.includes('if (!tray)'));
  assert.ok(closeBlock.includes('initTray();'));
  assert.ok(closeBlock.includes('Boolean(tray)'));
  assert.ok(closeBlock.includes('event.preventDefault()'));
  assert.ok(closeBlock.includes('hideToTray()'));

  // hideToTray must hide window, skip taskbar, detach WebContentsViews, and release deck lease.
  const showStart = mainSrc.indexOf('function showFromTray()', hideStart);
  assert.ok(hideStart > 0 && showStart > hideStart);
  const hideBlock = mainSrc.slice(hideStart, showStart);
  assert.ok(hideBlock.includes('windowHiddenInTray = true;'));
  assert.ok(hideBlock.includes('mainWindow.setSkipTaskbar(true);'));
  assert.ok(hideBlock.includes('mainWindow.hide();'));
  assert.ok(hideBlock.includes('boundsController?.detachAll();'));
  assert.ok(hideBlock.includes('deckManager?.syncDeckLease();'));

  // showFromTray restores taskbar entry, window visibility, focus, and re-syncs viewport/bounds/lease.
  const rebuildStart = mainSrc.indexOf('function rebuildTrayMenu()', showStart);
  assert.ok(rebuildStart > showStart);
  const showBlock = mainSrc.slice(showStart, rebuildStart);
  assert.ok(showBlock.includes('windowHiddenInTray = false;'));
  assert.ok(showBlock.includes('mainWindow.setSkipTaskbar(false);'));
  assert.ok(showBlock.includes('if (mainWindow.isMinimized())'));
  assert.ok(showBlock.includes('mainWindow.restore();'));
  assert.ok(showBlock.includes('if (!mainWindow.isVisible())'));
  assert.ok(showBlock.includes('mainWindow.show();'));
  assert.ok(showBlock.includes('mainWindow.focus();'));
  assert.ok(showBlock.includes('syncActiveAccountViewport();'));
  assert.ok(showBlock.includes('boundsController?.syncBounds();'));

  // Quit Musmul must set quitRequested (NOT isQuitting) so before-quit runs full runBoundedTeardown.
  const menuBlock = mainSrc.slice(rebuildStart, mainSrc.indexOf('function initTray()', rebuildStart));
  assert.ok(menuBlock.includes("label: 'Show Musmul'"));
  assert.ok(menuBlock.includes('enabled: false'));
  assert.ok(menuBlock.includes("type: 'separator'"));
  assert.ok(menuBlock.includes("label: 'Quit Musmul'"));
  assert.ok(menuBlock.includes('quitRequested = true;'));
  assert.ok(!menuBlock.includes('isQuitting = true;'));
  assert.ok(menuBlock.includes('app.quit();'));

  // before-quit must destroy tray cleanly; window-all-closed must not quit while kept alive in tray.
  const beforeQuitStart = mainSrc.indexOf("app.on('before-quit'");
  assert.ok(beforeQuitStart > 0);
  const beforeQuitBlock = mainSrc.slice(beforeQuitStart);
  assert.ok(beforeQuitBlock.includes('destroyTray();'));
  assert.ok(beforeQuitBlock.includes('runBoundedTeardown('));
  assert.ok(beforeQuitBlock.includes('!shouldKeepAliveInTray()'));

  // Tray click, double-click, second-instance, and hotkey reuse showFromTray.
  assert.ok(mainSrc.includes("tray.on('click', () => showFromTray());"));
  assert.ok(mainSrc.includes("tray.on('double-click', () => showFromTray());"));
  assert.ok(mainSrc.includes("app.on('second-instance', () => {\n    showFromTray();\n  });"));
  assert.ok(mainSrc.includes('rebuildTrayMenu();'));

  // syncActiveAccountViewport must not re-attach views while hidden in tray.
  const syncStart = mainSrc.indexOf('function syncActiveAccountViewport()');
  const syncBlock = mainSrc.slice(syncStart, syncStart + 300);
  assert.ok(syncBlock.includes('if (windowHiddenInTray)'));

  // Settings UI and ipc_bridge defaults expose closeToTray switch.
  assert.ok(bridgeSrc.includes('closeToTray: false'));
  assert.ok(settingsSrc.includes("makeSwitchControl(\n    'setCloseToTray'"));
  assert.ok(settingsSrc.includes('updateSettings({ closeToTray: nextValue })'));
});

test('5.2 2.4: DailyLogger lifecycle hooks and app:openLogsDir / app:getInfo IPC are wired', () => {
  assert.ok(mainSrc.includes("import { DailyLogger, resolveLogsDir } from './lifecycle/dailyLogger';"));
  assert.ok(mainSrc.includes('new DailyLogger({ logsDir: resolveLogsDir(appDataLayout.dataDir) })'));
  assert.ok(mainSrc.includes('dailyLogger.init();'));
  assert.ok(mainSrc.includes("process.on('uncaughtException'"));
  assert.ok(mainSrc.includes("process.on('unhandledRejection'"));
  assert.ok(mainSrc.includes("dailyLogger?.log(\n      'router'"));
  assert.ok(mainSrc.includes("dailyLogger?.log('vault:health'"));
  assert.ok(mainSrc.includes("handleTrustedIpc('app:getInfo', () => buildAppInfo());"));
  assert.ok(mainSrc.includes("handleTrustedIpc('app:openLogsDir'"));
  assert.ok(mainSrc.includes('shell.openPath(logsDir)'));

  assert.ok(preloadSrc.includes('logsDir?: string;'));
  assert.ok(preloadSrc.includes("ipcRenderer.invoke('app:openLogsDir')"));
  assert.ok(preloadSrc.includes("ipcRenderer.invoke('app:getInfo')"));
  assert.ok(bridgeSrc.includes('export async function openLogsDir()'));
  assert.ok(bridgeSrc.includes('export async function fetchAppInfo()'));
});

test('resolveTrayIconCandidates prefers app.ico and falls back to app.png without duplicates', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rjmm-tray-icons-'));
  try {
    const resIcons = path.join(tmp, 'resources', 'icons');
    const baseDir = path.join(tmp, 'electron', 'dist');
    fs.mkdirSync(resIcons, { recursive: true });
    fs.mkdirSync(baseDir, { recursive: true });
    const ico = path.join(resIcons, 'app.ico');
    const png = path.join(resIcons, 'app.png');
    fs.writeFileSync(png, 'png', 'utf8');

    const pngOnly = resolveTrayIconCandidates({
      baseDir,
      resourcesPath: path.join(tmp, 'resources')
    });
    assert.deepEqual(pngOnly.map((p) => path.resolve(p)), [png]);

    fs.writeFileSync(ico, 'ico', 'utf8');
    const both = resolveTrayIconCandidates({
      baseDir,
      resourcesPath: path.join(tmp, 'resources')
    });
    assert.deepEqual(both.map((p) => path.resolve(p)), [ico, png]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

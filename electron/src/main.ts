import { app, BrowserWindow, dialog, ipcMain, protocol, safeStorage, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { AutoApproveStore, DecisionInbox } from './deck/autoapprove';
import {
  DeckBoundsController,
  HUD_FOOTER_HEIGHT,
  ICON_RAIL_WIDTH,
  TITLEBAR_HEIGHT,
  type ManagedView
} from './deck/bounds';
import { DeckManager } from './deck/deckManager';
import { DownloadFinalizer } from './deck/downloadFinalizer';
import { NewSideChatTracker, OrganizeStore } from './deck/organize';
import { RadarTracker } from './deck/radar';
import {
  dailyBackup,
  loadNodeSqlite,
  openDatabase,
  readSchemaVersion,
  type SqliteDatabase
} from './storage/db';
import { Vault } from './storage/vault';

export const APP_PROTOCOL_SCHEME = 'app';
export const APP_PROTOCOL_HOST = 'rjmm';
export const APP_USER_MODEL_ID = 'com.rjmusmul.desktop';
export const MAX_ACTIVE_VIEWS = 8;

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_PROTOCOL_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: false,
      codeCache: true
    }
  }
]);

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff'
};

let mainWindow: BrowserWindow | null = null;
let database: SqliteDatabase | null = null;
let vault: Vault | null = null;
let boundsController: DeckBoundsController | null = null;
let downloadFinalizer: DownloadFinalizer | null = null;
let deckManager: DeckManager | null = null;
let organizeStore: OrganizeStore | null = null;
let autoApproveStore: AutoApproveStore | null = null;
let radarTracker: RadarTracker | null = null;
let decisionInbox: DecisionInbox | null = null;
let sideChatTracker: NewSideChatTracker | null = null;
let overlayOpen = false;
let dataDirPath = '';

function resolveDataDir(): string {
  const override = (process.env.RJ_MUSMUL_DATA_DIR || '').trim();
  if (override) {
    return path.resolve(override);
  }
  const base = process.env.LOCALAPPDATA || app.getPath('userData');
  return path.join(base, '.rjmusmul');
}

function resolveFrontendDir(): string {
  return path.resolve(__dirname, '..', 'frontend');
}

function resolveIconPath(): string | undefined {
  const candidates = [
    path.join(process.resourcesPath || '', 'icons', 'app.ico'),
    path.resolve(__dirname, '..', '..', 'resources', 'icons', 'app.ico')
  ];
  return candidates.find((p) => p && fs.existsSync(p));
}

function resolveAppVersion(): string {
  try {
    const pkgPath = path.resolve(__dirname, '..', 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
    if (pkg.version) {
      return pkg.version;
    }
  } catch {
    // Fallback to Electron runtime version API.
  }
  return app.getVersion();
}

function isAllowedExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function registerAppProtocol(frontendRoot: string): void {
  const normalizedRoot = path.resolve(frontendRoot);
  protocol.handle(APP_PROTOCOL_SCHEME, (request) => {
    try {
      const url = new URL(request.url);
      if (url.hostname !== APP_PROTOCOL_HOST) {
        return new Response('Forbidden', { status: 403 });
      }
      const rawPath = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      const safeRelative = rawPath.replace(/^\/+/, '');
      const targetPath = path.resolve(normalizedRoot, safeRelative);
      if (!targetPath.startsWith(normalizedRoot + path.sep) && targetPath !== normalizedRoot) {
        return new Response('Forbidden', { status: 403 });
      }
      if (!fs.existsSync(targetPath) || !fs.statSync(targetPath).isFile()) {
        return new Response('Not Found', { status: 404 });
      }
      const ext = path.extname(targetPath).toLowerCase();
      const body = fs.readFileSync(targetPath);
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff'
        }
      });
    } catch {
      return new Response('Bad Request', { status: 400 });
    }
  });
}

function initStorage(): void {
  dataDirPath = resolveDataDir();
  const dbPath = path.join(dataDirPath, 'store.sqlite3');
  const backupDir = path.join(dataDirPath, 'backups');
  const vaultPath = path.join(dataDirPath, 'vault.json');

  const sqlite = loadNodeSqlite();
  const opened = openDatabase(sqlite, dbPath, backupDir);
  database = opened.db;
  dailyBackup(database, backupDir);

  vault = new Vault(
    vaultPath,
    {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (value: string) => safeStorage.encryptString(value),
      decrypt: (blob: Buffer) => safeStorage.decryptString(blob)
    },
    process.platform === 'win32' ? 'dpapi' : 'os-keychain'
  );
  vault.protectPlain();
}

function registerIpcHandlers(): void {
  ipcMain.handle('app:getVersion', () => resolveAppVersion());
  ipcMain.handle('app:getPlatform', () => process.platform);
  ipcMain.handle('app:getStatus', () => ({
    version: resolveAppVersion(),
    platform: process.platform,
    dataDir: dataDirPath,
    dbSchemaVersion: database ? readSchemaVersion(database) : 0,
    dbMode: database ? 'WAL' : 'offline',
    vault: vault
      ? vault.status()
      : { level: 'plain', backend: 'unavailable', unreadable: 0, entryCount: 0 },
    routeLabel: 'Direct',
    activeViews: deckManager ? deckManager.getActiveViewCount() : 0,
    maxViews: MAX_ACTIVE_VIEWS
  }));

  ipcMain.handle('deck:setOverlayOpen', (_event, open: boolean) => {
    overlayOpen = Boolean(open);
    boundsController?.setOverlayOpen(overlayOpen);
    return overlayOpen;
  });

  ipcMain.handle('window:minimize', () => {
    mainWindow?.minimize();
  });
  ipcMain.handle('window:maximizeOrRestore', () => {
    if (!mainWindow) {
      return false;
    }
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
      return false;
    }
    mainWindow.maximize();
    return true;
  });
  ipcMain.handle('window:close', () => {
    mainWindow?.close();
  });

  ipcMain.handle('shell:openExternal', async (_event, url: string) => {
    if (!isAllowedExternalUrl(url)) {
      return false;
    }
    await shell.openExternal(url);
    return true;
  });
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 620,
    frame: false,
    show: false,
    backgroundColor: '#07080a',
    icon: resolveIconPath(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false
    }
  });

  win.setMenu(null);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${APP_PROTOCOL_SCHEME}://${APP_PROTOCOL_HOST}/`)) {
      event.preventDefault();
    }
  });

  win.once('ready-to-show', () => {
    if (process.env.RJ_MUSMUL_HEADLESS_SMOKE !== '1') {
      win.show();
    }
  });

  win.on('resize', () => boundsController?.syncBounds());
  win.on('maximize', () => boundsController?.syncBounds());
  win.on('unmaximize', () => boundsController?.syncBounds());
  win.on('enter-full-screen', () => boundsController?.syncBounds());
  win.on('leave-full-screen', () => boundsController?.syncBounds());

  win.on('closed', () => {
    boundsController?.setHost(null);
    mainWindow = null;
  });

  void win.loadURL(`${APP_PROTOCOL_SCHEME}://${APP_PROTOCOL_HOST}/index.html`);
  return win;
}

app.setAppUserModelId(APP_USER_MODEL_ID);

app.whenReady().then(() => {
  try {
    initStorage();
  } catch (err) {
    dialog.showMessageBoxSync({
      type: 'error',
      title: 'RJ Musmul',
      message: 'Failed to open local storage.',
      detail: String((err as Error)?.message ?? err),
      buttons: ['Exit']
    });
    app.exit(1);
    return;
  }

  registerAppProtocol(resolveFrontendDir());
  registerIpcHandlers();
  mainWindow = createMainWindow();

  radarTracker = new RadarTracker();
  decisionInbox = new DecisionInbox();
  sideChatTracker = new NewSideChatTracker();
  if (database) {
    organizeStore = new OrganizeStore(database);
    autoApproveStore = new AutoApproveStore(database);
    decisionInbox.setLog(autoApproveStore.listLogs());
  }

  downloadFinalizer = new DownloadFinalizer();
  boundsController = new DeckBoundsController({
    titlebarHeight: TITLEBAR_HEIGHT,
    railWidth: ICON_RAIL_WIDTH,
    sidebarWidth: 0,
    toolbarHeight: 0,
    footerHeight: HUD_FOOTER_HEIGHT
  });
  boundsController.setHost({
    getContentBounds: () => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        return { width: 0, height: 0 };
      }
      const bounds = mainWindow.getContentBounds();
      return { width: bounds.width, height: bounds.height };
    },
    addChildView: (view: ManagedView) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.contentView.addChildView(view as unknown as Electron.View);
      }
    },
    removeChildView: (view: ManagedView) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.contentView.removeChildView(view as unknown as Electron.View);
      }
    }
  });
  boundsController.setOverlayOpen(overlayOpen);

  deckManager = new DeckManager({
    bounds: boundsController,
    downloads: downloadFinalizer,
    downloadDir: path.join(app.getPath('downloads'), 'RJ Musmul'),
    maxActiveViews: MAX_ACTIVE_VIEWS,
    onOpenExternal: (url) => {
      if (isAllowedExternalUrl(url)) {
        void shell.openExternal(url);
      }
    },
    onRadarSignal: (accountId, signal) => {
      if (!radarTracker) {
        return;
      }
      const nowSecs = Math.floor(Date.now() / 1000);
      radarTracker.apply(accountId, signal, nowSecs);
      if (signal.kind === 'usage' && database) {
        const usage = radarTracker.usage(accountId);
        database
          .prepare(
            'UPDATE accounts SET weekly_used_pct=?, additional_millions=?, updated_at=? WHERE id=?'
          )
          .run(usage.weeklyUsedPct, usage.additionalMillions, nowSecs, accountId);
      }
    },
    onApproveSignal: (accountId, signal, currentUrl) => {
      if (!decisionInbox || !autoApproveStore || !database) {
        return;
      }
      const row = database
        .prepare('SELECT id, sleeping, route_mode FROM accounts WHERE id=?')
        .get(accountId) as { id: string; sleeping: number; route_mode: string } | undefined;
      // Fail-closed until HybridNetworkRouter is wired in Sub-Phase 1.5.
      const gatesOpen = Boolean(row && !row.sleeping && row.route_mode === 'direct');
      const config = autoApproveStore.getConfig(accountId);
      const res = decisionInbox.handleSignal({
        accountId,
        signal,
        config,
        gatesOpen,
        currentUrl
      });
      if (res.action === 'click') {
        deckManager?.evalInAccount(accountId, res.script);
      } else if (res.action === 'logged') {
        autoApproveStore.appendLog(res.entry);
      }
    },
    onViewClosed: (accountId) => {
      radarTracker?.forget(accountId);
      decisionInbox?.forgetAccount(accountId);
    }
  });
});

app.on('before-quit', () => {
  sideChatTracker?.cancel();
  radarTracker?.clear();
  organizeStore = null;
  autoApproveStore = null;
  decisionInbox = null;
  sideChatTracker = null;
  deckManager?.disposeAll();
  boundsController?.detachAll();
  if (database) {
    try {
      database.close();
    } catch {
      // Ignore close error on shutdown.
    }
    database = null;
  }
});

app.on('window-all-closed', () => {
  app.quit();
});

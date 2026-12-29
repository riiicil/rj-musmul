import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  protocol,
  safeStorage,
  session,
  shell,
  Tray
} from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { ApiController, type ApiConfigPatch } from './api/controller';
import type { ApiAccountSummary } from './api/service';
import type { ApiScope } from './api/types';
import {
  MUSE_CODE_VAULT_KEYS,
  MuseCodeController,
  type MuseCodeProviderInput,
  type MuseCodeProxyConfigPatch,
  type MuseCodeTestInput
} from './addons/museCodeProxy';
import type { MuseCodeProviderSecret } from './addons/museCodeConfig';
import {
  ALLOWED_CLI_IDS,
  GROUP_MEMBER_KINDS,
  GROUP_SCENARIO_TEMPLATES,
  GROUP_WORKFLOW_MODES,
  GroupChatEngine,
  GroupChatError,
  createCliMemberDispatcher,
  createCompositeMemberDispatcher,
  createMuseMemberDispatcher,
  createOpenAiMemberDispatcher,
  detectAvailableClis,
  parseAndValidatePngDataUrl,
  type GroupCandidates,
  type GroupChatCreateInput,
  type GroupChatSendInput,
  type GroupChatUpdatePatch,
  type GroupMemberInput
} from './addons/groupChat';
import { UsageTracker, type UsageRange } from './addons/usageTracker';
import {
  MobileRelayError,
  MobileRelayService,
  type MobileRelayConfigPatch,
  type RelayPairingMode
} from './addons/mobileRelay';
import { DailyLogger, resolveLogsDir } from './lifecycle/dailyLogger';
import { runBoundedTeardown } from './lifecycle/teardown';
import {
  AUTO_APPROVE_MODES,
  AutoApproveStore,
  DecisionInbox,
  type AutoApproveConfig,
  type AutoApproveMode,
  type TrustKind
} from './deck/autoapprove';
import {
  DeckBoundsController,
  HUD_FOOTER_HEIGHT,
  ICON_RAIL_WIDTH,
  TITLEBAR_HEIGHT,
  type ManagedView,
  type StageInsets
} from './deck/bounds';
import {
  DeckManager,
  isPersistableAccountUrl,
  partitionForAccount,
  resolveDeckDownloadDir,
  type DeckAccountRecord
} from './deck/deckManager';
import { DownloadFinalizer } from './deck/downloadFinalizer';
import {
  NEW_CHAT_URL,
  NewSideChatTracker,
  OrganizeStore,
  cleanName,
  validateMuseUrl
} from './deck/organize';
import { RadarTracker } from './deck/radar';
import { GatewayChannelManager } from './gateway/httpChannel';
import { BlobStore } from './workforce/blobs';
import {
  WorkforceCommandError,
  type ApplyMode,
  type SwapReason,
  type WorkforceAccount
} from './workforce/employeeRules';
import { EmployeeService } from './workforce/employeeService';
import { EmployeeStore } from './workforce/employeeStore';
import { MuseFiles } from './workforce/museFiles';
import { TaskService, type TaskListQuery } from './workforce/taskService';
import { StudioCoordinator, isPathInsideDir } from './workforce/studioCoordinator';
import { StudioMediaStore } from './workforce/studioMedia';
import {
  JOB_ORIGINS,
  StudioStore,
  type AssetQuery,
  type JobOrigin,
  type JobQuery
} from './workforce/studioStore';
import {
  StudioCommandError,
  type BatchRow,
  type BatchSettings,
  type ChainPlan,
  type ExtendMode,
  type StudioJobMode
} from './workforce/studioRules';
import { createElectronMediaProbe, shrinkImageElectron } from './workforce/imageFitElectron';
import { parseXrayLink, validateSshFields } from './network/altroute';
import {
  GLOBAL_SCOPE_ID,
  HybridNetworkRouter,
  type AccountRouteMode,
  type HudRouteSummary,
  type NetworkProfileSpec
} from './network/hybridRouter';
import {
  AUTO_CONNECT_ROUTE_KEY,
  LAST_GLOBAL_PROFILE_ID_KEY,
  clearLastGlobalProfileOnBackupImport,
  clearLastGlobalProfileOnDelete,
  clearLastGlobalProfileOnDisconnect,
  recordGlobalConnectResult,
  runAutoConnectGlobalRoute
} from './network/autoConnect';
import { readPickedTextFile } from './network/filePicker';
import { createIpProber } from './network/ipProbe';
import {
  PLACES,
  computeEffectiveIsolation,
  defaultIsolationSettings,
  sanitizeIsolationSettings,
  type IsolationSettings,
  type MediaPermission
} from './network/isolation';
import { manualRouteValid } from './network/routeGate';
import {
  SidecarManager,
  cleanupOrphanSidecars,
  getPinnedSidecarExeSha256,
  installXrayBinary,
  resolveSidecarBinary
} from './network/sidecarManager';
import { parseWireguardConf } from './network/wgconf';
import {
  decryptBackup,
  encryptBackup,
  exportBackupFromDb,
  importBackupToDb
} from './storage/backup';
import {
  dailyBackup,
  deleteAccountRecords,
  loadNodeSqlite,
  normalizeParseBatchDefaults,
  openDatabase,
  optionalNullableString,
  optionalString,
  readSchemaVersion,
  recoverDatabaseFromLatestBackup,
  requireNonEmptyString,
  requireOneOf,
  requirePlainObject,
  requireString,
  type SqliteDatabase
} from './storage/db';
import {
  migrateLegacyUserDataIfNeeded,
  resolveAppDataLayout,
  resolveExtraResourcesDir,
  resolveFrontendDir,
  resolveIconPath,
  resolveTrayIconCandidates,
  type AppDataLayout,
  type MigrateLegacyUserDataResult
} from './paths';
import { AsyncVault, type VaultHealthReport } from './storage/vault';

export const APP_SHELL_CSP =
  "default-src 'self' app://rjmm; img-src 'self' app://rjmm data: blob:; style-src 'self' app://rjmm 'unsafe-inline'; script-src 'self' app://rjmm; font-src 'self' app://rjmm data:; object-src 'none'; base-uri 'self';";
import { AccountLeaseCoordinator } from './workforce/lease';

export const APP_PROTOCOL_SCHEME = 'app';
export const APP_PROTOCOL_HOST = 'rjmm';
export const APP_USER_MODEL_ID = 'com.rjmusmul.desktop';
export const MAX_ACTIVE_VIEWS = 8;

const ALLOWED_HOTKEYS: Record<string, string | null> = {
  'ctrl+alt+v': 'CommandOrControl+Alt+V',
  'ctrl+shift+v': 'CommandOrControl+Shift+V',
  'alt+v': 'Alt+V',
  off: null
};

const VALID_ROUTE_MODES = new Set<string>(['global_vpn', 'account_proxy', 'direct']);
const VALID_USAGE_RANGES = new Set<UsageRange>(['24h', 'today', '7d', '30d', 'all']);
const VALID_USAGE_SCOPES = new Set<'all' | 'muse' | 'byok'>(['all', 'muse', 'byok']);
const STUDIO_SOUND_ENABLED_KEY = 'studio_sound_enabled';
const CLOSE_TO_TRAY_KEY = 'close_to_tray';
const MAX_BACKUP_IMPORT_BYTES = 16 * 1024 * 1024;
const MAX_BASE64_WORKFORCE_FILE_BYTES = 8 * 1024 * 1024;
const MAX_BASE64_WORKFORCE_ZIP_BYTES = 32 * 1024 * 1024;
const MAX_BASE64_REFERENCE_BYTES = 50 * 1024 * 1024;
const MAX_PNG_DATA_URL_CHARS = 12 * 1024 * 1024;
const WORKER_SECRET_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,256}$/;

function decodeBoundedBase64(raw: unknown, label: string, maxBytes: number): Uint8Array {
  const b64 = requireString(raw, label).trim();
  const maxEncodedChars = Math.ceil(maxBytes / 3) * 4 + 4;
  if (b64.length > maxEncodedChars) {
    throw new Error(
      `${label} exceeds the maximum size limit (${Math.round(maxBytes / (1024 * 1024))} MiB).`
    );
  }
  const buf = Buffer.from(b64, 'base64');
  if (buf.length > maxBytes) {
    throw new Error(
      `${label} exceeds the maximum size limit (${Math.round(maxBytes / (1024 * 1024))} MiB).`
    );
  }
  return new Uint8Array(buf);
}

function requireStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) {
    throw new Error(`${label} must be an array.`);
  }
  return value.map((item, idx) => requireNonEmptyString(item, `${label}[${idx}]`));
}

function isTrustedIpcEvent(event: Electron.IpcMainInvokeEvent): boolean {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false;
  }
  if (event.sender !== mainWindow.webContents) {
    return false;
  }
  const mainFrame = mainWindow.webContents.mainFrame;
  if (!event.senderFrame || event.senderFrame !== mainFrame) {
    return false;
  }
  const rawUrl = typeof event.senderFrame.url === 'string' ? event.senderFrame.url : '';
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === `${APP_PROTOCOL_SCHEME}:` && parsed.hostname === APP_PROTOCOL_HOST;
  } catch {
    return false;
  }
}

function handleTrustedIpc(
  channel: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handler: (event: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown
): void {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isTrustedIpcEvent(event)) {
      throw new Error(`Untrusted IPC sender rejected for channel ${channel}.`);
    }
    return handler(event, ...args);
  });
}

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

interface AccountDbRow {
  id: string;
  name: string;
  partition_key: string;
  folder_id: string | null;
  email: string | null;
  email_autofill: number;
  sleeping: number;
  pinned: number;
  route_mode: string;
  route_profile_id: string | null;
  isolation_json: string;
  last_url: string | null;
  last_active_at: number | null;
  weekly_used_pct: number | null;
  additional_millions: number | null;
}

interface ProfileDbRow {
  id: string;
  kind: 'wireguard' | 'vless' | 'vmess' | 'ssh' | 'socks5' | 'http';
  label: string;
  host: string;
  port: number;
  country_hint: string | null;
  front_proxy: string | null;
  tofu_fingerprint: string | null;
  secret_ref: string | null;
  config_hash: string | null;
  created_at: number;
  updated_at: number;
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let dailyLogger: DailyLogger | null = null;
let appDataLayout: AppDataLayout | null = null;
let legacyMigrationResult: MigrateLegacyUserDataResult | null = null;
let database: SqliteDatabase | null = null;
let vault: AsyncVault | null = null;
let sidecarManager: SidecarManager | null = null;
let hybridRouter: HybridNetworkRouter | null = null;
let boundsController: DeckBoundsController | null = null;
let downloadFinalizer: DownloadFinalizer | null = null;
let deckManager: DeckManager | null = null;
let organizeStore: OrganizeStore | null = null;
let autoApproveStore: AutoApproveStore | null = null;
let radarTracker: RadarTracker | null = null;
let decisionInbox: DecisionInbox | null = null;
let sideChatTracker: NewSideChatTracker | null = null;
let accountLeases: AccountLeaseCoordinator | null = null;
let gatewayManager: GatewayChannelManager | null = null;
let blobStore: BlobStore | null = null;
let employeeStore: EmployeeStore | null = null;
let employeeService: EmployeeService | null = null;
let taskService: TaskService | null = null;
let studioStore: StudioStore | null = null;
let studioMedia: StudioMediaStore | null = null;
let studioCoordinator: StudioCoordinator | null = null;
let apiController: ApiController | null = null;
let usageTracker: UsageTracker | null = null;
let museCodeController: MuseCodeController | null = null;
let groupChatEngine: GroupChatEngine | null = null;
let mobileRelayService: MobileRelayService | null = null;
let workforceTimer: ReturnType<typeof setInterval> | null = null;
const jobChangedListeners = new Set<(jobId: string) => void>();
const recordedMuseTurnJobIds = new Set<string>();
let overlayOpen = false;
let lastOverlaySeq = 0;
let dataDirPath = '';
let runtimeDirPath = '';
let localToolsDirPath = '';
let lastVaultHealth: VaultHealthReport | null = null;
let registeredHotkey = 'ctrl+alt+v';
let orphanCleanupComplete = false;
let workforceReady = false;
let windowHiddenInTray = false;
let quitRequested = false;
let isQuitting = false;
let healthTimer: ReturnType<typeof setInterval> | null = null;
let autoSleepTimer: ReturnType<typeof setInterval> | null = null;
let sideChatTimer: ReturnType<typeof setInterval> | null = null;
const lastReportedUrls = new Map<string, string>();
let xrayInstallPromise: Promise<{ version: string; exe: string; sha256: string; source: 'local' }> | null =
  null;

function resolveDataDir(): string {
  if (appDataLayout) {
    return appDataLayout.dataDir;
  }
  return resolveAppDataLayout({
    isPackaged: app.isPackaged,
    env: process.env,
    fallbackBaseDir: app.getPath('appData'),
    appDataDir: app.getPath('appData')
  }).dataDir;
}

function getCurrentLogsDir(): string {
  return dailyLogger?.logsDir || resolveLogsDir(dataDirPath || resolveDataDir());
}

function getExtraResourcesDir(): string | undefined {
  return resolveExtraResourcesDir({
    baseDir: __dirname,
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath
  });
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

function getSetting(key: string, fallback = ''): string {
  if (!database) {
    return fallback;
  }
  const row = database.prepare('SELECT value FROM settings WHERE key=?').get(key) as
    | { value?: string }
    | undefined;
  return row?.value ?? fallback;
}

function setSetting(key: string, value: string): void {
  if (!database) {
    return;
  }
  database
    .prepare(
      'INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'
    )
    .run(key, value);
}

function getDefaultIsolation(): IsolationSettings {
  const raw = getSetting('default_isolation_json', '');
  if (!raw) {
    return defaultIsolationSettings();
  }
  try {
    return sanitizeIsolationSettings(JSON.parse(raw) as Partial<IsolationSettings>);
  } catch {
    return defaultIsolationSettings();
  }
}

function parseAccountIsolation(rawJson: string | null | undefined): IsolationSettings {
  const fallback = getDefaultIsolation();
  if (!rawJson) {
    return fallback;
  }
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Object.keys(parsed).length === 0) {
      return fallback;
    }
    return sanitizeIsolationSettings(parsed as Partial<IsolationSettings>);
  } catch {
    return fallback;
  }
}

function readMediaPermissionsFromDb(): MediaPermission[] {
  if (!database) {
    return [];
  }
  const rows = database
    .prepare('SELECT account_id, host, kind, decision FROM media_permissions')
    .all() as Array<{
    account_id: string;
    host: string;
    kind: MediaPermission['kind'];
    decision: MediaPermission['decision'];
  }>;
  return rows.map((r) => ({
    accountId: r.account_id,
    host: r.host,
    kind: r.kind,
    decision: r.decision
  }));
}

function readAccountRouteMode(accountId: string): AccountRouteMode {
  const row = database
    ?.prepare('SELECT route_mode FROM accounts WHERE id=?')
    .get(accountId) as { route_mode?: string } | undefined;
  return (row?.route_mode && VALID_ROUTE_MODES.has(row.route_mode)
    ? row.route_mode
    : 'global_vpn') as AccountRouteMode;
}

function isRowRouteOpen(row: Pick<AccountDbRow, 'id' | 'route_mode'>): boolean {
  const mode = (VALID_ROUTE_MODES.has(row.route_mode)
    ? row.route_mode
    : 'global_vpn') as AccountRouteMode;
  return Boolean(hybridRouter?.isAccountRouteOpen(row.id, mode));
}

function globalVpnAccountIds(): string[] {
  if (!database) {
    return [];
  }
  const rows = database
    .prepare("SELECT id FROM accounts WHERE route_mode='global_vpn'")
    .all() as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

function hasNetworkProfile(profileId: string): boolean {
  if (!database || !profileId) {
    return false;
  }
  return Boolean(
    database.prepare('SELECT id FROM network_profiles WHERE id=?').get(profileId)
  );
}

const autoConnectStore = {
  get: (key: string, fallback = '') => getSetting(key, fallback),
  set: (key: string, value: string) => setSetting(key, value)
};

async function autoConnectSavedGlobalRoute(profileId?: string): Promise<void> {
  await runAutoConnectGlobalRoute({
    isOrphanCleanupDone: () => orphanCleanupComplete,
    isInitialized: () => Boolean(hybridRouter && deckManager && workforceReady && database),
    getAutoConnectEnabled: () => getSetting(AUTO_CONNECT_ROUTE_KEY, '0') === '1',
    getLastGlobalProfileId: () =>
      profileId !== undefined ? profileId : getSetting(LAST_GLOBAL_PROFILE_ID_KEY, ''),
    isHeadlessSmoke: () => process.env.RJ_MUSMUL_HEADLESS_SMOKE === '1',
    profileExists: hasNetworkProfile,
    resolveProfileSpec,
    connectGlobal: (spec) => {
      if (!hybridRouter) {
        throw new Error('Network router is not ready.');
      }
      return hybridRouter.connectGlobal(spec);
    },
    syncViewport: () => syncActiveAccountViewport(),
    emitRouteGlobal: () => emitDeckChanged('route-global'),
    onError: (err, id) => {
      console.error(`[network:auto-connect] failed for profile ${id}`, err);
      dailyLogger?.log('network:auto-connect', `failed for profile ${id}`, err);
    }
  });
}

function syncActiveAccountViewport(): void {
  if (windowHiddenInTray) {
    boundsController?.detachAll();
    deckManager?.syncDeckLease();
    return;
  }
  const activeId = deckManager?.getActiveAccountId();
  if (!activeId || !database || !deckManager) {
    boundsController?.setActiveView(null);
    return;
  }
  const row = database
    .prepare(
      'SELECT id, name, partition_key, folder_id, email, email_autofill, sleeping, pinned, route_mode, route_profile_id, isolation_json, last_url, last_active_at, weekly_used_pct, additional_millions FROM accounts WHERE id=?'
    )
    .get(activeId) as AccountDbRow | undefined;
  if (!row || row.sleeping) {
    boundsController?.setActiveView(null);
    return;
  }
  deckManager.syncAccountRouteOpen(buildDeckRecord(row), isRowRouteOpen(row));
}

function formatRouteLabel(hud: HudRouteSummary | null): string {
  if (!hud) {
    return 'Blocked';
  }
  if (hud.globalPhase === 'connected') {
    return `${hud.countryHint || hud.globalLabel || 'VPN'}`;
  }
  if (hud.globalPhase === 'connecting') {
    return 'Connecting…';
  }
  return 'Blocked';
}

function emitToRenderer(
  channel:
    | 'rjmm:routeStatus'
    | 'rjmm:deckChanged'
    | 'rjmm:workforceChanged'
    | 'rjmm:studioChanged'
    | 'rjmm:apiChanged'
    | 'rjmm:museCodeChanged'
    | 'rjmm:usageChanged'
    | 'rjmm:groupChatChanged'
    | 'rjmm:mobileRelayChanged',
  payload: unknown
): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function emitDeckChanged(reason: string): void {
  emitToRenderer('rjmm:deckChanged', { reason, ts: Date.now() });
}

function emitWorkforceChanged(type: string, payload: unknown): void {
  emitToRenderer('rjmm:workforceChanged', { type, payload, ts: Date.now() });
}

function emitStudioChanged(type: string, payload: unknown): void {
  emitToRenderer('rjmm:studioChanged', { type, payload, ts: Date.now() });
}

function readWorkforceAccount(row: AccountDbRow): WorkforceAccount {
  const open = isRowRouteOpen(row);
  return {
    id: row.id,
    alias: row.name,
    state: open ? 'ready' : 'proxy_error',
    quotaBlocked: row.weekly_used_pct !== null && row.weekly_used_pct >= 100,
    lastActiveAt: row.last_active_at,
    maxConcurrent: 10
  };
}

function listWorkforceAccounts(): WorkforceAccount[] {
  if (!database) {
    return [];
  }
  const rows = database
    .prepare(
      'SELECT id, name, partition_key, folder_id, email, email_autofill, sleeping, pinned, route_mode, route_profile_id, isolation_json, last_url, last_active_at, weekly_used_pct, additional_millions FROM accounts ORDER BY created_at, rowid'
    )
    .all() as AccountDbRow[];
  return rows.map(readWorkforceAccount);
}

function listApiAccounts(): ApiAccountSummary[] {
  if (!database) {
    return [];
  }
  const rows = database
    .prepare(
      'SELECT id, name, partition_key, folder_id, email, email_autofill, sleeping, pinned, route_mode, route_profile_id, isolation_json, last_url, last_active_at, weekly_used_pct, additional_millions FROM accounts ORDER BY created_at, rowid'
    )
    .all() as AccountDbRow[];
  return rows.map((row) => ({
    ...readWorkforceAccount(row),
    mediaWhenStaffed: true,
    weeklyUsedPct: row.weekly_used_pct,
    additionalMillions: row.additional_millions
  }));
}

function getWorkforceAccount(id: string): WorkforceAccount | null {
  if (!database) {
    return null;
  }
  const row = database
    .prepare(
      'SELECT id, name, partition_key, folder_id, email, email_autofill, sleeping, pinned, route_mode, route_profile_id, isolation_json, last_url, last_active_at, weekly_used_pct, additional_millions FROM accounts WHERE id=?'
    )
    .get(id) as AccountDbRow | undefined;
  return row ? readWorkforceAccount(row) : null;
}

async function stopWorkforceServices(opts?: { fast?: boolean }): Promise<void> {
  workforceReady = false;
  if (workforceTimer) {
    clearInterval(workforceTimer);
    workforceTimer = null;
  }
  jobChangedListeners.clear();
  recordedMuseTurnJobIds.clear();
  const api = apiController;
  const museCode = museCodeController;
  const gc = groupChatEngine;
  const mr = mobileRelayService;
  const sc = studioCoordinator;
  const empSvc = employeeService;
  const taskSvc = taskService;
  apiController = null;
  museCodeController = null;
  groupChatEngine = null;
  mobileRelayService = null;
  usageTracker = null;
  studioCoordinator = null;
  studioStore = null;
  studioMedia = null;
  taskService = null;
  employeeService = null;
  employeeStore = null;
  taskSvc?.stop();
  empSvc?.stop();
  if (opts?.fast) {
    api?.killNow();
  }
  await Promise.allSettled([
    mr ? mr.shutdown() : Promise.resolve(),
    gc ? gc.cancelAll() : Promise.resolve(),
    api ? (opts?.fast ? api.server.close() : api.stop()) : Promise.resolve(),
    museCode ? museCode.stop() : Promise.resolve(),
    sc ? sc.stop() : Promise.resolve(),
    empSvc ? empSvc.idle() : Promise.resolve()
  ]);
}

async function initWorkforceServices(): Promise<void> {
  await stopWorkforceServices();
  if (!database || !gatewayManager || !accountLeases) {
    return;
  }
  const employeesRoot = path.join(dataDirPath, 'employees');
  const libraryDir = path.join(dataDirPath, 'library');
  const thumbsDir = path.join(dataDirPath, 'thumbs');
  const refsDir = path.join(dataDirPath, 'refs');
  blobStore = new BlobStore(employeesRoot);
  employeeStore = new EmployeeStore(database);
  const gm = gatewayManager;
  const leases = accountLeases;
  const empStore = employeeStore;

  usageTracker = new UsageTracker(database, {
    onChange: () => emitToRenderer('rjmm:usageChanged', usageTracker?.getSummary('7d') ?? null)
  });

  const stStore = new StudioStore(database);
  studioStore = stStore;
  studioMedia = new StudioMediaStore({
    libraryDir: () => libraryDir,
    thumbsDir,
    refsDir,
    probe: createElectronMediaProbe()
  });
  studioCoordinator = new StudioCoordinator({
    store: studioStore,
    media: studioMedia,
    leases,
    channelFor: (accountId) => gm.channelFor(accountId),
    dropChannel: (accountId) => gm.dropAccount(accountId),
    accounts: listWorkforceAccounts,
    account: getWorkforceAccount,
    staffOf: (accountId) => {
      const emp = empStore.employeeOfAccount(accountId);
      if (!emp) return null;
      const busy = empStore.openTasks(emp.id).length > 0;
      // Idle staffed accounts join Auto Image/Video rotation; busy employees remain excluded.
      return { busy, mediaWhenStaffed: true };
    },
    shrinkImage: shrinkImageElectron,
    diskFree: async (dir) => {
      const candidates: string[] = [];
      let cur = path.resolve(dir);
      for (let i = 0; i < 6; i += 1) {
        candidates.push(cur);
        const parent = path.dirname(cur);
        if (parent === cur) break;
        cur = parent;
      }
      if (dataDirPath) {
        const resolvedDataDir = path.resolve(dataDirPath);
        if (!candidates.includes(resolvedDataDir)) {
          candidates.push(resolvedDataDir);
        }
      }
      for (const target of candidates) {
        try {
          const st = await fs.promises.statfs(target);
          return Number(st.bavail) * Number(st.bsize);
        } catch {
          // Fall back to nearest existing parent directory before lazy library dir creation.
        }
      }
      return null;
    },
    trashItem: (filePath) => shell.trashItem(filePath),
    showItemInFolder: (filePath) => shell.showItemInFolder(filePath),
    openPath: (filePath) => shell.openPath(filePath),
    emit: (type, payload) => emitStudioChanged(type, payload),
    notify: (n) => emitStudioChanged('notify', n),
    jobChanged: (job) => {
      taskService?.onJob(job);
      if (job.kind === 'chat' && !recordedMuseTurnJobIds.has(job.id)) {
        const fullJob = stStore.getJob(job.id);
        if (
          fullJob &&
          fullJob.state === 'completed' &&
          fullJob.accountId &&
          (fullJob.prompt || fullJob.resultText)
        ) {
          if (recordedMuseTurnJobIds.size >= 10_000) {
            const oldest = recordedMuseTurnJobIds.values().next().value;
            if (oldest !== undefined) recordedMuseTurnJobIds.delete(oldest);
          }
          recordedMuseTurnJobIds.add(job.id);
          const accountAlias = getWorkforceAccount(fullJob.accountId)?.alias ?? fullJob.accountId;
          usageTracker?.recordMuseTurn(
            fullJob.accountId,
            accountAlias,
            fullJob.prompt,
            fullJob.resultText || ''
          );
        }
      }
      for (const fn of jobChangedListeners) {
        fn(job.id);
      }
    },
    log: (level, scope, msg, data) => {
      if (level === 'error') {
        console.error(`[studio:${scope}] ${msg}`, data ?? '');
        dailyLogger?.log(`studio:${scope}`, msg, data);
      }
    }
  });
  const sc = studioCoordinator;

  employeeService = new EmployeeService(empStore, blobStore, {
    now: () => Date.now(),
    accounts: listWorkforceAccounts,
    account: getWorkforceAccount,
    files: (accountId, opts) => new MuseFiles(gm.channelFor(accountId), { wake: opts?.wake }),
    channelOpen: (accountId) => gm.getChannelState(accountId).open,
    useChannel: (accountId) => {
      const relGm = gm.useChannel(accountId);
      const relSc = sc.useChannel(accountId);
      return () => {
        relSc();
        relGm();
      };
    },
    hold: (accountId) => {
      const handle = leases.holdForSwap(accountId, { label: 'account-swap' });
      if (!handle) {
        return null;
      }
      return { release: () => handle.release(), signal: handle.signal };
    },
    holdEmployee: (accountId, label) => {
      const handle = leases.holdForEmployee(accountId, { label: label ?? 'employee-op' });
      return handle ? { release: () => handle.release(), signal: handle.signal } : null;
    },
    emit: (type, payload) => emitWorkforceChanged(type, payload),
    notify: (n) => emitWorkforceChanged('notify', n),
    log: (level, scope, msg, data) => {
      if (level === 'error') {
        console.error(`[workforce:${scope}] ${msg}`, data ?? '');
        dailyLogger?.log(`workforce:${scope}`, msg, data);
      }
    }
  });
  taskService = new TaskService(empStore, employeeService, {
    now: () => Date.now(),
    account: getWorkforceAccount,
    job: (jobId) => sc.getTaskJobRecord(jobId),
    assets: (jobId) => sc.getAssetsForJob(jobId),
    createChatJob: (input) => {
      try {
        return sc.createChatJob({
          prompt: input.prompt,
          accountPref: input.accountId,
          conversationId: input.conversationId,
          clientRequestId: input.clientRequestId,
          origin: 'workforce',
          bind: true
        });
      } catch (err) {
        if (err instanceof StudioCommandError) {
          throw new WorkforceCommandError(err.message, err.code);
        }
        throw err;
      }
    },
    cancelJob: (jobId, opts) => {
      try {
        sc.cancelJob(jobId, opts);
      } catch (err) {
        if (err instanceof StudioCommandError) {
          throw new WorkforceCommandError(err.message, err.code);
        }
        throw err;
      }
    },
    deleteJob: (jobId) => {
      try {
        sc.deleteJob(jobId, { allowWorkforce: true });
      } catch {
        // Ignore cleanup failures for already-removed or still-active jobs.
      }
    },
    emit: (type, payload) => emitWorkforceChanged(type, payload),
    notify: (n) => emitWorkforceChanged('notify', n),
    log: (level, scope, msg, data) => {
      if (level === 'error') {
        console.error(`[workforce:${scope}] ${msg}`, data ?? '');
        dailyLogger?.log(`workforce:${scope}`, msg, data);
      }
    }
  });
  void sc.init().catch((err) => {
    console.error('[studio:init] failed', err);
    dailyLogger?.log('studio:init', 'failed', err);
  });
  employeeService.recover();
  taskService.recover();
  if (vault) {
    apiController = new ApiController({
      db: database,
      studio: sc,
      employees: employeeService,
      tasks: taskService,
      vault,
      accounts: listApiAccounts,
      subscribeJobChanged: (fn) => {
        jobChangedListeners.add(fn);
        return () => {
          jobChangedListeners.delete(fn);
        };
      },
      version: resolveAppVersion(),
      toolsDir: path.join(dataDirPath, 'tools'),
      dataDir: dataDirPath,
      onChange: (status) => emitToRenderer('rjmm:apiChanged', status),
      log: (level, scope, msg, data) => {
        if (level === 'error') {
          console.error(`[api:${scope}] ${msg}`, data ?? '');
          dailyLogger?.log(`api:${scope}`, msg, data);
        }
      }
    });
    await apiController.init();

    museCodeController = new MuseCodeController({
      db: database,
      vault,
      usage: usageTracker,
      onChange: (status) => emitToRenderer('rjmm:museCodeChanged', status)
    });
    await museCodeController.init();
  }

  const resolveGroupChatProvider = async (
    providerId: string
  ): Promise<MuseCodeProviderSecret | null> => {
    if (!museCodeController || !vault) return null;
    const providers = await museCodeController.listProviders();
    const record = providers.find((p) => p.id === providerId);
    if (!record) return null;
    let apiKey = '';
    try {
      apiKey = (await vault.get(`${MUSE_CODE_VAULT_KEYS.keyPrefix}${providerId}`))?.trim() ?? '';
    } catch {
      apiKey = '';
    }
    return { ...record, apiKey };
  };

  const listGroupChatCandidates = async (): Promise<GroupCandidates> => {
    const muse: GroupCandidates['muse'] = [];
    if (database) {
      const rows = database
        .prepare(
          'SELECT id, name, route_mode, weekly_used_pct FROM accounts ORDER BY created_at ASC, rowid ASC'
        )
        .all() as Array<{
        id: string;
        name: string;
        route_mode: string;
        weekly_used_pct: number | null;
      }>;
      for (const row of rows) {
        const open = isRowRouteOpen(row);
        if (!open) {
          muse.push({ accountId: row.id, name: row.name, ready: false, reason: 'Route blocked' });
        } else if (row.weekly_used_pct !== null && row.weekly_used_pct >= 100) {
          muse.push({ accountId: row.id, name: row.name, ready: false, reason: 'Quota reached' });
        } else {
          muse.push({ accountId: row.id, name: row.name, ready: true, reason: null });
        }
      }
    }
    const providerList = museCodeController ? await museCodeController.listProviders() : [];
    const providers: GroupCandidates['providers'] = providerList.map((p) => ({
      providerId: p.id,
      name: p.name,
      model: p.model
    }));
    const clis = detectAvailableClis();
    return { muse, providers, clis };
  };

  const gcDispatcher = createCompositeMemberDispatcher({
    muse: createMuseMemberDispatcher({
      getStudio: () => studioCoordinator,
      subscribeJobChanged: (listener) => {
        jobChangedListeners.add(listener);
        return () => {
          jobChangedListeners.delete(listener);
        };
      }
    }),
    openai: createOpenAiMemberDispatcher({
      resolveProvider: resolveGroupChatProvider,
      usage: usageTracker
    }),
    cli: createCliMemberDispatcher()
  });

  groupChatEngine = new GroupChatEngine({
    db: database,
    dispatcher: gcDispatcher,
    listCandidates: listGroupChatCandidates,
    onChanged: (event) => emitToRenderer('rjmm:groupChatChanged', event)
  });
  groupChatEngine.init();

  if (vault) {
    const mobileDir = path.join(
      resolveFrontendDir({
        baseDir: __dirname,
        isPackaged: app.isPackaged,
        appPath: app.getAppPath()
      }),
      'mobile'
    );
    mobileRelayService = new MobileRelayService({
      db: database,
      vault,
      mobileDir,
      rpc: {
        ping: () => ({
          pong: true as const,
          ts: Date.now(),
          version: resolveAppVersion()
        }),
        status: () => {
          const hud = hybridRouter ? hybridRouter.getHudSummary() : null;
          const cntRow = database
            ? (database.prepare('SELECT COUNT(*) AS cnt FROM accounts').get() as
                | { cnt?: number }
                | undefined)
            : undefined;
          return {
            version: resolveAppVersion(),
            accountCount: Number(cntRow?.cnt ?? 0),
            route: {
              phase: hud?.globalPhase ?? 'off',
              label: formatRouteLabel(hud),
              exitIp: hud?.exitIp ?? null,
              countryHint: hud?.countryHint ?? null
            }
          };
        },
        listAccounts: () => {
          if (!database) {
            return { accounts: [] };
          }
          const rows = database
            .prepare(
              'SELECT id, name, sleeping, route_mode FROM accounts ORDER BY pinned DESC, created_at ASC'
            )
            .all() as Array<{
            id: string;
            name: string;
            sleeping: number;
            route_mode: string;
          }>;
          return {
            accounts: rows.map((row) => {
              const mode = (VALID_ROUTE_MODES.has(row.route_mode)
                ? row.route_mode
                : 'global_vpn') as AccountRouteMode;
              return {
                id: row.id,
                name: row.name,
                routeMode: mode,
                routeOpen: hybridRouter ? hybridRouter.isAccountRouteOpen(row.id, mode) : false,
                sleeping: Boolean(row.sleeping)
              };
            })
          };
        },
        listGroupChats: () => {
          const list = groupChatEngine ? groupChatEngine.list() : [];
          return {
            chats: list.map((g) => ({
              id: g.id,
              name: g.name,
              mode: g.mode,
              memberCount: g.members.length,
              messageCount: g.messageCount,
              running: g.running,
              lastMessageAt: g.lastMessageAt
            }))
          };
        },
        getGroupChatMessages: (chatId, limit) => {
          if (!groupChatEngine) {
            throw new Error('Group Chat is not ready.');
          }
          const detail = groupChatEngine.get(chatId);
          if (!detail) {
            throw new Error('Group chat not found.');
          }
          const sliced = detail.messages.slice(-limit);
          return {
            chatId: detail.id,
            name: detail.name,
            mode: detail.mode,
            running: detail.running,
            messages: sliced.map((m) => ({
              id: m.id,
              seq: m.seq,
              role: m.role,
              senderAlias: m.senderAlias,
              senderKind: m.senderKind,
              content: m.content,
              status: m.status,
              errorMessage: m.errorMessage,
              createdAt: m.createdAt
            }))
          };
        },
        sendGroupChatMessage: (chatId, text) => {
          if (!groupChatEngine) {
            throw new Error('Group Chat is not ready.');
          }
          const res = groupChatEngine.send({ groupId: chatId, text });
          const msgRow = database
            ? (database
                .prepare(
                  "SELECT id FROM group_chat_messages WHERE group_id=? AND run_id=? AND role='user' LIMIT 1"
                )
                .get(chatId, res.runId) as { id?: string } | undefined)
            : undefined;
          return {
            chatId,
            runId: res.runId,
            userMessageId: msgRow?.id ?? ''
          };
        }
      },
      onChange: (status) => emitToRenderer('rjmm:mobileRelayChanged', status),
      log: (level, msg) => {
        if (level === 'error') {
          console.error(`[mobileRelay] ${msg}`);
          dailyLogger?.log('mobileRelay', msg);
        }
      }
    });
    await mobileRelayService.init();
  }

  workforceTimer = setInterval(() => {
    employeeService?.tick();
    taskService?.tick();
  }, 15_000);
  workforceTimer.unref?.();
  workforceReady = true;
}

function formatTrayVpnLabel(hud: HudRouteSummary | null): string {
  if (!hud || hud.globalPhase === 'off' || hud.globalPhase === 'failed') {
    return 'VPN: Blocked';
  }
  if (hud.globalPhase === 'connecting') {
    return 'VPN: Connecting...';
  }
  const label = hud.countryHint || hud.globalLabel || 'Connected';
  const ipPart = hud.exitIp ? ` (${hud.exitIp})` : '';
  return `VPN: Connected - ${label}${ipPart}`;
}

const TRAY_FALLBACK_ICON_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAQAAAC1+jfqAAAAE0lEQVR42mNk+M9Qz0AEYBxVSFUAAP4CEQGqQ3xGAAAAAElFTkSuQmCC';

function isCloseToTrayEnabled(): boolean {
  return getSetting(CLOSE_TO_TRAY_KEY, '0') === '1';
}

function shouldKeepAliveInTray(): boolean {
  return (
    !isQuitting &&
    !quitRequested &&
    process.env.RJ_MUSMUL_HEADLESS_SMOKE !== '1' &&
    Boolean(tray) &&
    isCloseToTrayEnabled()
  );
}

function createTrayImage(): Electron.NativeImage {
  const candidates = resolveTrayIconCandidates({
    baseDir: __dirname,
    resourcesPath: process.resourcesPath
  });
  for (const candidate of candidates) {
    try {
      const img = nativeImage.createFromPath(candidate);
      if (!img.isEmpty()) {
        return process.platform === 'win32' ? img.resize({ width: 16, height: 16 }) : img;
      }
    } catch {
      // Try next tray icon candidate.
    }
  }
  dailyLogger?.log('tray', 'App icon missing or empty; using fallback tray icon');
  return nativeImage.createFromDataURL(TRAY_FALLBACK_ICON_DATA_URL);
}

function hideToTray(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  windowHiddenInTray = true;
  mainWindow.setSkipTaskbar(true);
  mainWindow.hide();
  boundsController?.detachAll();
  deckManager?.syncDeckLease();
}

function showFromTray(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  windowHiddenInTray = false;
  mainWindow.setSkipTaskbar(false);
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
  mainWindow.focus();
  syncActiveAccountViewport();
  boundsController?.syncBounds();
  deckManager?.syncDeckLease();
}

function rebuildTrayMenu(): void {
  if (!tray) {
    return;
  }
  try {
    const vpnLabel = formatTrayVpnLabel(hybridRouter ? hybridRouter.getHudSummary() : null);
    tray.setToolTip(`Musmul - ${vpnLabel}`);
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Show Musmul', click: () => showFromTray() },
        { label: vpnLabel, enabled: false },
        { type: 'separator' },
        {
          label: 'Quit Musmul',
          click: () => {
            quitRequested = true;
            app.quit();
          }
        }
      ])
    );
  } catch (err) {
    dailyLogger?.log('tray', 'Failed to update tray menu', err);
  }
}

function initTray(): boolean {
  if (tray) {
    return true;
  }
  if (process.env.RJ_MUSMUL_HEADLESS_SMOKE === '1') {
    return false;
  }
  try {
    const trayImage = createTrayImage();
    tray = new Tray(trayImage);
    tray.on('click', () => showFromTray());
    tray.on('double-click', () => showFromTray());
    rebuildTrayMenu();
    return true;
  } catch (err) {
    tray = null;
    dailyLogger?.log('tray', 'Failed to create system tray', err);
    return false;
  }
}

function destroyTray(): void {
  if (!tray) {
    return;
  }
  try {
    tray.destroy();
  } catch {
    // Ignore tray teardown errors during exit.
  }
  tray = null;
}

function toggleWindowFromHotkey(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  if (mainWindow.isVisible() && mainWindow.isFocused()) {
    mainWindow.minimize();
  } else {
    showFromTray();
  }
}

function applyGlobalHotkey(rawChoice: string): string {
  const normalized = String(rawChoice || 'ctrl+alt+v').trim().toLowerCase();
  const key = Object.prototype.hasOwnProperty.call(ALLOWED_HOTKEYS, normalized)
    ? normalized
    : 'ctrl+alt+v';
  globalShortcut.unregisterAll();
  const accelerator = ALLOWED_HOTKEYS[key];
  if (accelerator) {
    try {
      globalShortcut.register(accelerator, toggleWindowFromHotkey);
    } catch {
      // OS may reserve the chord; keep preference without crashing.
    }
  }
  registeredHotkey = key;
  return key;
}

function hashConfig(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 16);
}

function parseFrontProxy(raw?: string | null): { host: string; port: number } | undefined {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) {
    return undefined;
  }
  const idx = trimmed.lastIndexOf(':');
  if (idx <= 0) {
    throw new Error('Front proxy must be in host:port format.');
  }
  const host = trimmed.slice(0, idx).trim();
  const port = Number(trimmed.slice(idx + 1).trim());
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Front proxy host or port is invalid.');
  }
  return { host, port };
}

function listProfilesSafe(): Array<Omit<ProfileDbRow, 'secret_ref'> & { hasSecret: boolean }> {
  if (!database) {
    return [];
  }
  const rows = database
    .prepare(
      'SELECT id, kind, label, host, port, country_hint, front_proxy, tofu_fingerprint, secret_ref, config_hash, created_at, updated_at FROM network_profiles ORDER BY updated_at DESC, created_at DESC'
    )
    .all() as ProfileDbRow[];
  return rows.map(({ secret_ref, ...rest }) => ({
    ...rest,
    hasSecret: Boolean(secret_ref)
  }));
}

async function resolveProfileSpec(profileId: string): Promise<NetworkProfileSpec> {
  if (!database || !vault) {
    throw new Error('Storage is not ready.');
  }
  const row = database
    .prepare(
      'SELECT id, kind, label, host, port, country_hint, front_proxy, tofu_fingerprint, secret_ref, config_hash, created_at, updated_at FROM network_profiles WHERE id=?'
    )
    .get(profileId) as ProfileDbRow | undefined;
  if (!row) {
    throw new Error('Network profile not found.');
  }

  const secretRaw = row.secret_ref ? await vault.get(row.secret_ref) : null;
  if (row.kind === 'wireguard') {
    if (!secretRaw) {
      throw new Error('Stored WireGuard config is missing from the vault.');
    }
    return {
      kind: 'wireguard',
      profileId: row.id,
      label: row.label,
      confText: secretRaw,
      countryHint: row.country_hint ?? undefined
    };
  }
  if (row.kind === 'vless' || row.kind === 'vmess') {
    if (!secretRaw) {
      throw new Error('Stored Xray link is missing from the vault.');
    }
    return {
      kind: row.kind,
      profileId: row.id,
      label: row.label,
      linkText: secretRaw,
      countryHint: row.country_hint ?? undefined
    };
  }
  if (row.kind === 'ssh') {
    const parsedSecret = secretRaw
      ? (JSON.parse(secretRaw) as {
          username?: string;
          privateKeyPem?: string;
          knownHostsEntry?: string;
        })
      : {};
    if (!parsedSecret.username || !parsedSecret.knownHostsEntry) {
      throw new Error('Stored SSH credentials are incomplete.');
    }
    return {
      kind: 'ssh',
      profileId: row.id,
      label: row.label,
      host: row.host,
      port: Number(row.port),
      username: parsedSecret.username,
      privateKeyPem: parsedSecret.privateKeyPem,
      knownHostsEntry: parsedSecret.knownHostsEntry,
      countryHint: row.country_hint ?? undefined
    };
  }

  const creds = secretRaw
    ? (JSON.parse(secretRaw) as { username?: string; password?: string })
    : {};
  return {
    kind: row.kind,
    profileId: row.id,
    label: row.label,
    host: row.host,
    port: Number(row.port),
    username: creds.username,
    password: creds.password,
    front: parseFrontProxy(row.front_proxy),
    countryHint: row.country_hint ?? undefined
  };
}

function buildDeckRecord(row: AccountDbRow): DeckAccountRecord {
  const isoSettings = parseAccountIsolation(row.isolation_json);
  const autoCfg = autoApproveStore?.getConfig(row.id);
  const profileHint =
    row.route_mode === 'account_proxy' && row.route_profile_id && database
      ? (() => {
          const p = database
            .prepare('SELECT label, host, country_hint FROM network_profiles WHERE id=?')
            .get(row.route_profile_id) as
            | { label: string; host: string; country_hint: string | null }
            | undefined;
          return p
            ? { name: p.label, endpointHost: p.host, countryHint: p.country_hint }
            : null;
        })()
      : (() => {
          const hud = hybridRouter?.getHudSummary();
          return hud?.countryHint || hud?.globalLabel
            ? { name: hud.globalLabel, countryHint: hud.countryHint }
            : null;
        })();
  return {
    id: row.id,
    name: row.name,
    pinned: Boolean(row.pinned),
    lastUrl: row.last_url,
    lastActiveAt: row.last_active_at,
    isolationSettings: isoSettings,
    profileHint,
    isolation: computeEffectiveIsolation(isoSettings, profileHint),
    autoApproveEnabled: Boolean(autoCfg?.enabled)
  };
}

function buildAppStatus() {
  const hud = hybridRouter ? hybridRouter.getHudSummary() : null;
  const accounting = deckManager
    ? deckManager.getViewAccounting()
    : { totalViews: 0, pinnedViews: 0, detachedBlockedViews: 0, maxActiveViews: MAX_ACTIVE_VIEWS };
  return {
    version: resolveAppVersion(),
    platform: process.platform,
    dataDir: dataDirPath,
    logsDir: getCurrentLogsDir(),
    dbSchemaVersion: database ? readSchemaVersion(database) : 0,
    dbMode: database ? 'WAL' : 'offline',
    vault: vault
      ? vault.status()
      : { level: 'plain' as const, backend: 'unavailable', unreadable: 0, entryCount: 0 },
    vaultHealth: lastVaultHealth,
    routeLabel: formatRouteLabel(hud),
    routePhase: hud?.globalPhase ?? 'off',
    routeExitIp: hud?.exitIp ?? null,
    routeCountryHint: hud?.countryHint ?? null,
    pendingDecisions: decisionInbox ? decisionInbox.listPending().length : 0,
    globalHotkey: registeredHotkey,
    activeViews: accounting.totalViews,
    pinnedViews: accounting.pinnedViews,
    detachedBlockedViews: accounting.detachedBlockedViews,
    maxViews: MAX_ACTIVE_VIEWS
  };
}

function buildDeckSnapshot() {
  const nowSecs = Math.floor(Date.now() / 1000);
  const rows = database
    ? (database
        .prepare(
          'SELECT id, name, partition_key, folder_id, email, email_autofill, sleeping, pinned, route_mode, route_profile_id, isolation_json, last_url, last_active_at, weekly_used_pct, additional_millions FROM accounts ORDER BY pinned DESC, created_at ASC'
        )
        .all() as AccountDbRow[])
    : [];

  const profileLabels = new Map<string, string>();
  if (database) {
    for (const p of listProfilesSafe()) {
      profileLabels.set(p.id, p.label);
    }
  }

  const activeId = deckManager?.getActiveAccountId() ?? null;
  const accounts = rows.map((row) => {
    const mode = (VALID_ROUTE_MODES.has(row.route_mode)
      ? row.route_mode
      : 'global_vpn') as AccountRouteMode;
    const radar = radarTracker?.view(row.id, nowSecs) ?? { status: 'unknown', since: null };
    const isOpen = hybridRouter ? hybridRouter.isAccountRouteOpen(row.id, mode) : false;
    const isViewAwake = deckManager ? deckManager.hasView(row.id) : false;
    const autoCfg = autoApproveStore ? autoApproveStore.getConfig(row.id) : null;
    return {
      id: row.id,
      name: row.name,
      partitionKey: row.partition_key,
      folderId: row.folder_id,
      email: row.email,
      sleeping: Boolean(row.sleeping),
      pinned: Boolean(row.pinned),
      routeMode: mode,
      routeProfileId: row.route_profile_id,
      routeProfileLabel: row.route_profile_id ? profileLabels.get(row.route_profile_id) ?? null : null,
      routeOpen: isOpen,
      radarStatus: radar.status,
      radarSince: radar.since,
      hasUnreadReply: radarTracker ? radarTracker.hasUnreadReply(row.id) : false,
      autoApproveEnabled: Boolean(autoCfg?.enabled),
      autoApproveMode: (autoCfg?.mode ?? 'trusted') as AutoApproveMode,
      weeklyUsedPct: row.weekly_used_pct,
      additionalMillions: row.additional_millions,
      lastUrl: row.last_url,
      awake: isViewAwake,
      active: activeId === row.id,
      zoomFactor: deckManager ? deckManager.getZoom(row.id) : 1.0,
      loadError: deckManager ? deckManager.getLoadError(row.id) : null,
      lease: accountLeases?.getSummary(row.id) ?? null,
      isolation: parseAccountIsolation(row.isolation_json)
    };
  });

  const navState = activeId && deckManager ? deckManager.getNavigationState(activeId) : null;
  const autoApproveConfig =
    activeId && autoApproveStore ? autoApproveStore.getConfig(activeId) : null;
  const activeLease = deckManager
    ? deckManager.getActiveLeaseSummary()
    : activeId && accountLeases
      ? accountLeases.getSummary(activeId)
      : null;
  const accountLeasesMap = deckManager ? deckManager.getAccountLeaseMap() : {};

  return {
    accounts,
    activeAccountId: activeId,
    activeLease,
    accountLeases: accountLeasesMap,
    navigation: navState,
    folders: organizeStore ? organizeStore.listFolders() : [],
    projects: organizeStore ? organizeStore.listProjects() : [],
    pendingDecisions: decisionInbox ? decisionInbox.listPending() : [],
    autoApproveLogs: autoApproveStore ? autoApproveStore.listLogs(50) : [],
    autoApproveConfig,
    sideChatActive: sideChatTracker ? sideChatTracker.getState() !== null : false,
    routeGlobal: hybridRouter ? hybridRouter.getStatus(GLOBAL_SCOPE_ID) : null,
    routeAccounts: hybridRouter ? hybridRouter.listAccountStatuses() : {},
    routeHud: hybridRouter ? hybridRouter.getHudSummary() : null,
    profiles: listProfilesSafe()
  };
}

function getSettingsSnapshot() {
  const extraResourcesDir = getExtraResourcesDir();
  const wireproxyPath = resolveSidecarBinary('wireproxy', {
    extraResourcesDir,
    localToolsDir: localToolsDirPath
  });
  const xrayPath = resolveSidecarBinary('xray', {
    extraResourcesDir,
    localToolsDir: localToolsDirPath
  });
  const sourceOf = (binPath: string | null): string => {
    if (!binPath) {
      return 'missing';
    }
    if (localToolsDirPath && path.resolve(binPath).startsWith(path.resolve(localToolsDirPath))) {
      return 'local';
    }
    return 'bundled';
  };
  const lastGlobalProfileId = getSetting(LAST_GLOBAL_PROFILE_ID_KEY, '').trim();
  return {
    globalHotkey: registeredHotkey,
    autoSleepMinutes: Number(getSetting('auto_sleep_minutes', '0')) || 0,
    autoConnectRoute: getSetting(AUTO_CONNECT_ROUTE_KEY, '0') === '1',
    closeToTray: getSetting(CLOSE_TO_TRAY_KEY, '0') === '1',
    studioSoundEnabled: getSetting(STUDIO_SOUND_ENABLED_KEY, '0') === '1',
    lastGlobalProfileId: lastGlobalProfileId || null,
    logsDir: getCurrentLogsDir(),
    defaultIsolation: getDefaultIsolation(),
    vaultHealth: lastVaultHealth,
    places: PLACES.map((p) => ({ timezone: p.timezone, language: p.language })),
    sidecars: {
      wireproxy: {
        available: Boolean(wireproxyPath),
        source: sourceOf(wireproxyPath)
      },
      xray: {
        available: Boolean(xrayPath),
        source: sourceOf(xrayPath)
      }
    }
  };
}

const SAFE_MEDIA_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime'
};

export type ParsedByteRange =
  | { kind: 'none' }
  | { kind: 'satisfiable'; start: number; end: number }
  | { kind: 'unsatisfiable' };

export function parseHttpByteRange(
  rangeHeader: string | null | undefined,
  totalSize: number
): ParsedByteRange {
  if (!rangeHeader) {
    return { kind: 'none' };
  }
  const trimmed = rangeHeader.trim();
  if (!trimmed) {
    return { kind: 'none' };
  }
  const eqIdx = trimmed.indexOf('=');
  if (eqIdx <= 0) {
    return { kind: 'unsatisfiable' };
  }
  const unit = trimmed.slice(0, eqIdx).trim().toLowerCase();
  if (unit !== 'bytes') {
    return { kind: 'none' };
  }
  const spec = trimmed.slice(eqIdx + 1).trim();
  if (!spec) {
    return { kind: 'unsatisfiable' };
  }
  // Ignore multi-range requests and fall back to full 200 response per RFC 9110.
  if (spec.includes(',')) {
    return { kind: 'none' };
  }
  if (!Number.isInteger(totalSize) || totalSize <= 0) {
    return { kind: 'unsatisfiable' };
  }
  const match = spec.match(/^(\d*)-(\d*)$/);
  if (!match) {
    return { kind: 'unsatisfiable' };
  }
  const [, startStr, endStr] = match;
  if (!startStr && !endStr) {
    return { kind: 'unsatisfiable' };
  }
  if (!startStr) {
    const suffixLen = Number(endStr);
    if (!Number.isSafeInteger(suffixLen) || suffixLen <= 0) {
      return { kind: 'unsatisfiable' };
    }
    const start = Math.max(0, totalSize - suffixLen);
    return { kind: 'satisfiable', start, end: totalSize - 1 };
  }
  const start = Number(startStr);
  if (!Number.isSafeInteger(start) || start < 0 || start >= totalSize) {
    return { kind: 'unsatisfiable' };
  }
  if (!endStr) {
    return { kind: 'satisfiable', start, end: totalSize - 1 };
  }
  const rawEnd = Number(endStr);
  if (!Number.isSafeInteger(rawEnd) || rawEnd < start) {
    return { kind: 'unsatisfiable' };
  }
  return { kind: 'satisfiable', start, end: Math.min(rawEnd, totalSize - 1) };
}

function registerAppProtocol(frontendRoot: string): void {
  const normalizedRoot = path.resolve(frontendRoot);
  protocol.handle(APP_PROTOCOL_SCHEME, async (request) => {
    try {
      const url = new URL(request.url);
      if (url.hostname !== APP_PROTOCOL_HOST) {
        return new Response('Forbidden', { status: 403 });
      }
      if (url.pathname.startsWith('/__media/')) {
        const parts = url.pathname.slice('/__media/'.length).split('/');
        if (parts.length !== 2) {
          return new Response('Bad Request', { status: 400 });
        }
        const [kind, encodedId] = parts;
        if (kind !== 'thumb' && kind !== 'asset') {
          return new Response('Not Found', { status: 404 });
        }
        let assetId = '';
        try {
          assetId = decodeURIComponent(encodedId);
        } catch {
          return new Response('Bad Request', { status: 400 });
        }
        if (
          !assetId ||
          assetId.includes('/') ||
          assetId.includes('\\') ||
          assetId.includes('..') ||
          assetId.includes('\0')
        ) {
          return new Response('Bad Request', { status: 400 });
        }
        if (!studioCoordinator || !dataDirPath) {
          return new Response('Not Found', { status: 404 });
        }
        const targetFile =
          kind === 'thumb'
            ? await studioCoordinator.getAssetThumbPath(assetId)
            : studioCoordinator.getAssetFilePath(assetId);
        if (!targetFile) {
          return new Response('Not Found', { status: 404 });
        }
        const resolvedData = path.resolve(dataDirPath);
        const resolvedFile = path.resolve(targetFile);
        if (!isPathInsideDir(resolvedFile, resolvedData)) {
          return new Response('Forbidden', { status: 403 });
        }
        const ext = path.extname(resolvedFile).toLowerCase();
        const mediaMime = SAFE_MEDIA_MIME[ext];
        if (!mediaMime) {
          return new Response('Forbidden', { status: 403 });
        }
        let fileStat: fs.Stats;
        try {
          fileStat = fs.statSync(resolvedFile);
        } catch {
          return new Response('Not Found', { status: 404 });
        }
        if (!fileStat.isFile()) {
          return new Response('Not Found', { status: 404 });
        }
        const totalSize = fileStat.size;
        const baseHeaders: Record<string, string> = {
          'Content-Type': mediaMime,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'"
        };
        const method = (request.method || 'GET').toUpperCase();
        const range = parseHttpByteRange(request.headers.get('range'), totalSize);
        if (range.kind === 'unsatisfiable') {
          return new Response(null, {
            status: 416,
            headers: {
              ...baseHeaders,
              'Content-Range': `bytes */${totalSize}`
            }
          });
        }
        if (range.kind === 'satisfiable') {
          const { start, end } = range;
          const headers = {
            ...baseHeaders,
            'Content-Range': `bytes ${start}-${end}/${totalSize}`,
            'Content-Length': String(end - start + 1)
          };
          if (method === 'HEAD') {
            return new Response(null, { status: 206, headers });
          }
          const stream = Readable.toWeb(
            fs.createReadStream(resolvedFile, { start, end })
          ) as unknown as ReadableStream<Uint8Array>;
          return new Response(stream, { status: 206, headers });
        }
        const headers = {
          ...baseHeaders,
          'Content-Length': String(totalSize)
        };
        if (method === 'HEAD' || totalSize === 0) {
          return new Response(null, { status: 200, headers });
        }
        const stream = Readable.toWeb(
          fs.createReadStream(resolvedFile)
        ) as unknown as ReadableStream<Uint8Array>;
        return new Response(stream, { status: 200, headers });
      }
      const rawPath = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      const safeRelative = rawPath.replace(/^\/+/, '');
      const targetPath = path.resolve(normalizedRoot, safeRelative);
      if (!isPathInsideDir(targetPath, normalizedRoot)) {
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
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': APP_SHELL_CSP
        }
      });
    } catch {
      return new Response('Bad Request', { status: 400 });
    }
  });
}

async function initStorage(): Promise<void> {
  dataDirPath = resolveDataDir();
  runtimeDirPath = path.join(dataDirPath, 'runtime');
  localToolsDirPath = path.join(dataDirPath, 'tools');

  const dbPath = path.join(dataDirPath, 'store.sqlite3');
  const backupDir = path.join(dataDirPath, 'backups');
  const vaultPath = path.join(dataDirPath, 'vault.json');

  const sqlite = loadNodeSqlite();
  const opened = openDatabase(sqlite, dbPath, backupDir);
  database = opened.db;
  dailyBackup(database, backupDir);

  vault = new AsyncVault(
    vaultPath,
    {
      available: () => safeStorage.isAsyncEncryptionAvailable(),
      encrypt: (value: string) => safeStorage.encryptStringAsync(value),
      decrypt: (blob: Buffer) => safeStorage.decryptStringAsync(blob)
    },
    process.platform === 'win32' ? 'dpapi' : 'os-keychain'
  );
  await vault.init();
  await vault.protectPlain();
  lastVaultHealth = await vault.probeHealth();
  if (!lastVaultHealth.ok) {
    const msg = `check failed (level=${lastVaultHealth.level}, unreadable=${lastVaultHealth.unreadableRefs}, unknown=${lastVaultHealth.unknownFormatRefs}, canWrite=${lastVaultHealth.canWrite}, roundTrip=${lastVaultHealth.cipherRoundTripOk}): ${lastVaultHealth.error ?? 'inspect vault'}`;
    console.warn(`[vault:health] ${msg}`);
    dailyLogger?.log('vault:health', msg);
  } else if (lastVaultHealth.level === 'plain') {
    const msg = `OS encryption unavailable; ${lastVaultHealth.plainCount} secret(s) stored in plain fallback mode.`;
    console.warn(`[vault:health] ${msg}`);
    dailyLogger?.log('vault:health', msg);
  } else {
    dailyLogger?.log(
      'vault:health',
      `ok (level=${lastVaultHealth.level}, backend=${lastVaultHealth.backend}, entries=${lastVaultHealth.entryCount})`
    );
  }
}

function startBackgroundTimers(): void {
  healthTimer = setInterval(() => {
    if (!hybridRouter) {
      return;
    }
    const g = hybridRouter.getStatus(GLOBAL_SCOPE_ID);
    if (g.phase === 'connected') {
      void hybridRouter.checkHealth(GLOBAL_SCOPE_ID);
    }
    for (const [scopeId, status] of Object.entries(hybridRouter.listAccountStatuses())) {
      if (status.phase === 'connected') {
        void hybridRouter.checkHealth(scopeId);
      }
    }
  }, 15_000);
  healthTimer.unref?.();

  autoSleepTimer = setInterval(() => {
    if (!database || !deckManager) {
      return;
    }
    const mins = Number(getSetting('auto_sleep_minutes', '0')) || 0;
    if (mins <= 0) {
      return;
    }
    const slept = deckManager.sleepIdleAccounts(mins * 60_000);
    if (slept.length > 0) {
      const nowSecs = Math.floor(Date.now() / 1000);
      const stmt = database.prepare('UPDATE accounts SET sleeping=1, updated_at=? WHERE id=?');
      for (const accountId of slept) {
        stmt.run(nowSecs, accountId);
      }
      emitDeckChanged('auto-sleep');
    }
  }, 60_000);
  autoSleepTimer.unref?.();

  sideChatTimer = setInterval(() => {
    if (!sideChatTracker || !database || !organizeStore) {
      return;
    }
    const tracking = sideChatTracker.getState();
    if (!tracking) {
      return;
    }
    const projExists = Boolean(
      database.prepare('SELECT id FROM projects WHERE id=?').get(tracking.projectId)
    );
    const accRow = database
      .prepare('SELECT id, sleeping, route_mode FROM accounts WHERE id=?')
      .get(tracking.accountId) as { id: string; sleeping: number; route_mode: string } | undefined;
    const mode = (accRow && VALID_ROUTE_MODES.has(accRow.route_mode)
      ? accRow.route_mode
      : 'global_vpn') as AccountRouteMode;
    const routeAllowed = Boolean(
      accRow && hybridRouter?.isAccountRouteOpen(accRow.id, mode)
    );
    const existingUrls = (
      database
        .prepare('SELECT url FROM project_chats WHERE project_id=?')
        .all(tracking.projectId) as Array<{ url: string }>
    ).map((r) => r.url);

    const result = sideChatTracker.poll({
      now: Date.now(),
      projectExists: projExists,
      accountExists: Boolean(accRow),
      accountSleeping: Boolean(accRow?.sleeping),
      locked: false,
      routeAllowed,
      currentUrl: deckManager?.getAccountUrl(tracking.accountId) ?? null,
      existingUrlsInProject: existingUrls
    });

    if (result.status === 'captured') {
      try {
        organizeStore.saveChat({
          projectId: result.projectId,
          title: result.title,
          url: result.url,
          accountId: result.accountId
        });
      } catch {
        // Ignore duplicate/cap race.
      }
      emitDeckChanged('side-chat-captured');
    } else if (result.status === 'already-saved' || result.status === 'timeout' || result.status === 'error') {
      emitDeckChanged(`side-chat-${result.status}`);
    }
  }, 1_500);
  sideChatTimer.unref?.();
}

function buildAppInfo() {
  return {
    version: resolveAppVersion(),
    platform: process.platform,
    dataDir: dataDirPath || resolveDataDir(),
    userDataDir: app.getPath('userData'),
    logsDir: getCurrentLogsDir(),
    electronVersion: process.versions.electron || '',
    chromeVersion: process.versions.chrome || '',
    nodeVersion: process.versions.node || '',
    osArch: process.arch,
    osRelease: os.release(),
    dbSchemaVersion: database ? readSchemaVersion(database) : 0,
    dbMode: database ? 'WAL' : 'offline'
  };
}

function registerIpcHandlers(): void {
  handleTrustedIpc('app:getVersion', () => resolveAppVersion());
  handleTrustedIpc('app:getPlatform', () => process.platform);
  handleTrustedIpc('app:getStatus', () => buildAppStatus());
  handleTrustedIpc('app:getInfo', () => buildAppInfo());
  handleTrustedIpc('app:openLogsDir', async () => {
    const logsDir = getCurrentLogsDir();
    fs.mkdirSync(logsDir, { recursive: true });
    const openErr = await shell.openPath(logsDir);
    if (openErr) {
      dailyLogger?.log('app', 'Failed to open logs directory', openErr);
      return { ok: false, path: logsDir, error: openErr };
    }
    return { ok: true, path: logsDir };
  });

  handleTrustedIpc('deck:setOverlayOpen', (_event, open: boolean, seq?: number) => {
    if (typeof seq === 'number' && Number.isFinite(seq)) {
      if (seq < lastOverlaySeq) {
        return overlayOpen;
      }
      lastOverlaySeq = seq;
    }
    overlayOpen = Boolean(open);
    boundsController?.setOverlayOpen(overlayOpen);
    deckManager?.syncDeckLease();
    return overlayOpen;
  });

  handleTrustedIpc('deck:setRoute', (_event, route: string) => {
    const cleanRoute = requireNonEmptyString(route, 'Route');
    boundsController?.setRoute(cleanRoute);
    deckManager?.syncDeckLease();
    return cleanRoute;
  });

  handleTrustedIpc('deck:setInsets', (_event, insets: Partial<StageInsets>) => {
    const obj = requirePlainObject(insets, 'Insets') as Partial<StageInsets>;
    boundsController?.setInsets(obj);
    return boundsController?.getState().insets ?? null;
  });

  handleTrustedIpc('deck:getSnapshot', () => buildDeckSnapshot());

  // Accounts
  handleTrustedIpc(
    'account:create',
    (_event, input: { name: string; folderId?: string | null; email?: string | null; routeMode?: string; routeProfileId?: string | null }) => {
      if (!database) {
        throw new Error('Storage is not ready.');
      }
      const obj = requirePlainObject(input, 'Account input');
      const name = cleanName(requireNonEmptyString(obj.name, 'Account name'));
      const id = crypto.randomUUID();
      const partitionKey = partitionForAccount(id).replace(/^persist:/, '');
      const nowSecs = Math.floor(Date.now() / 1000);
      const rawRouteMode = optionalString(obj.routeMode, 'Route mode');
      if (rawRouteMode !== undefined && rawRouteMode !== '' && !VALID_ROUTE_MODES.has(rawRouteMode)) {
        throw new Error('Route mode must be global_vpn, account_proxy, or direct.');
      }
      const routeMode =
        rawRouteMode && VALID_ROUTE_MODES.has(rawRouteMode) ? rawRouteMode : 'global_vpn';
      const rawFolderId = optionalNullableString(obj.folderId, 'Folder ID');
      const folderId = rawFolderId && rawFolderId.trim() ? rawFolderId.trim() : null;
      const rawRouteProfileId = optionalNullableString(obj.routeProfileId, 'Route profile ID');
      const routeProfileId =
        rawRouteProfileId && rawRouteProfileId.trim() ? rawRouteProfileId.trim() : null;
      const rawEmail = optionalNullableString(obj.email, 'Email');
      const email = rawEmail && rawEmail.trim() ? rawEmail.trim().slice(0, 160) : null;
      const isoJson = JSON.stringify(getDefaultIsolation());

      database
        .prepare(
          `INSERT INTO accounts(
            id, name, partition_key, folder_id, email, sleeping, pinned,
            route_mode, route_profile_id, isolation_json, created_at, updated_at
          ) VALUES(?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?)`
        )
        .run(id, name, partitionKey, folderId, email, routeMode, routeProfileId, isoJson, nowSecs, nowSecs);

      emitDeckChanged('account-created');
      return buildDeckSnapshot();
    }
  );

  handleTrustedIpc(
    'account:update',
    async (
      _event,
      accountId: string,
      patch: {
        name?: string;
        folderId?: string | null;
        email?: string | null;
        pinned?: boolean;
        routeMode?: string;
        routeProfileId?: string | null;
        isolation?: Partial<IsolationSettings>;
      }
    ) => {
      if (!database) {
        throw new Error('Storage is not ready.');
      }
      const id = requireNonEmptyString(accountId, 'Account ID');
      const patchObj = requirePlainObject(patch, 'Account update patch');
      const existing = database
        .prepare(
          'SELECT id, name, partition_key, folder_id, email, email_autofill, sleeping, pinned, route_mode, route_profile_id, isolation_json, last_url, last_active_at, weekly_used_pct, additional_millions FROM accounts WHERE id=?'
        )
        .get(id) as AccountDbRow | undefined;
      if (!existing) {
        throw new Error('Account not found.');
      }
      const name =
        patchObj.name !== undefined
          ? cleanName(requireNonEmptyString(patchObj.name, 'Account name'))
          : existing.name;
      const rawFolderId = optionalNullableString(patchObj.folderId, 'Folder ID');
      const folderId =
        rawFolderId !== undefined ? (rawFolderId && rawFolderId.trim() ? rawFolderId.trim() : null) : existing.folder_id;
      const rawEmail = optionalNullableString(patchObj.email, 'Email');
      const email =
        rawEmail !== undefined
          ? rawEmail && rawEmail.trim()
            ? rawEmail.trim().slice(0, 160)
            : null
          : existing.email;
      if (patchObj.pinned !== undefined && typeof patchObj.pinned !== 'boolean') {
        throw new Error('Pinned must be a boolean.');
      }
      const pinned = patchObj.pinned !== undefined ? (patchObj.pinned ? 1 : 0) : existing.pinned;
      let routeMode = existing.route_mode;
      if (patchObj.routeMode !== undefined) {
        const rm = requireString(patchObj.routeMode, 'Route mode');
        if (!VALID_ROUTE_MODES.has(rm)) {
          throw new Error('Route mode must be global_vpn, account_proxy, or direct.');
        }
        routeMode = rm;
      }
      const rawRouteProfileId = optionalNullableString(patchObj.routeProfileId, 'Route profile ID');
      const routeProfileId =
        rawRouteProfileId !== undefined
          ? rawRouteProfileId && rawRouteProfileId.trim()
            ? rawRouteProfileId.trim()
            : null
          : existing.route_profile_id;
      const routeProfileChanged =
        patchObj.routeProfileId !== undefined && routeProfileId !== existing.route_profile_id;
      let resolvedSpec: NetworkProfileSpec | null = null;
      if (routeMode === 'account_proxy' && routeProfileChanged && routeProfileId && hybridRouter) {
        resolvedSpec = await resolveProfileSpec(routeProfileId);
      }
      const isoJson =
        patchObj.isolation !== undefined
          ? JSON.stringify(
              sanitizeIsolationSettings(
                requirePlainObject(patchObj.isolation, 'Isolation settings') as Partial<IsolationSettings>
              )
            )
          : existing.isolation_json;
      const nowSecs = Math.floor(Date.now() / 1000);

      database
        .prepare(
          'UPDATE accounts SET name=?, folder_id=?, email=?, pinned=?, route_mode=?, route_profile_id=?, isolation_json=?, updated_at=? WHERE id=?'
        )
        .run(name, folderId, email, pinned, routeMode, routeProfileId, isoJson, nowSecs, id);

      if (hybridRouter && (patchObj.routeMode !== undefined || routeProfileChanged)) {
        gatewayManager?.closeAccount(id);
        if (patchObj.routeMode !== undefined) {
          await hybridRouter.setAccountMode(id, routeMode as AccountRouteMode);
        }
        if (routeMode === 'account_proxy' && routeProfileChanged) {
          if (resolvedSpec) {
            if (deckManager) {
              await hybridRouter.registerAccountSessionLocked(
                id,
                deckManager.getSessionForAccount(id),
                () => readAccountRouteMode(id)
              );
            }
            await hybridRouter.connectAccount(id, resolvedSpec);
          } else {
            await hybridRouter.disconnectScope(id);
          }
        }
        syncActiveAccountViewport();
      }
      if (patchObj.isolation !== undefined && deckManager?.hasView(id)) {
        const updatedRow = database
          .prepare(
            'SELECT id, name, partition_key, folder_id, email, email_autofill, sleeping, pinned, route_mode, route_profile_id, isolation_json, last_url, last_active_at, weekly_used_pct, additional_millions FROM accounts WHERE id=?'
          )
          .get(id) as AccountDbRow;
        deckManager.updateIsolation(id, buildDeckRecord(updatedRow));
      }

      emitDeckChanged('account-updated');
      return buildDeckSnapshot();
    }
  );

  handleTrustedIpc('account:delete', async (_event, accountId: string) => {
    if (!database) {
      throw new Error('Storage is not ready.');
    }
    const id = requireNonEmptyString(accountId, 'Account ID');
    const existing = database
      .prepare('SELECT name FROM accounts WHERE id=?')
      .get(id) as { name?: string } | undefined;
    accountLeases?.abortAccount(id, 'account-deleted');
    gatewayManager?.dropAccount(id);
    deckManager?.sleepAccount(id);
    await hybridRouter?.disconnectScope(id);
    studioCoordinator?.accountRemoved(id);
    employeeService?.accountRemoved(id, existing?.name ?? null);
    deleteAccountRecords(database, id);
    const accountSession = session.fromPartition(partitionForAccount(id));
    try {
      await accountSession.clearStorageData();
    } catch (err) {
      console.error(`[account:delete] failed to clear storage data for ${id}`, err);
      dailyLogger?.log('account:delete', `failed to clear storage data for ${id}`, err);
    }
    try {
      await accountSession.clearCache();
    } catch (err) {
      console.error(`[account:delete] failed to clear cache for ${id}`, err);
      dailyLogger?.log('account:delete', `failed to clear cache for ${id}`, err);
    }
    lastReportedUrls.delete(id);
    radarTracker?.forget(id);
    decisionInbox?.forgetAccount(id);
    emitDeckChanged('account-deleted');
    return buildDeckSnapshot();
  });

  handleTrustedIpc(
    'account:activate',
    (_event, accountId: string, opts?: { wake?: boolean }) => {
      if (!database || !deckManager) {
        throw new Error('Deck is not ready.');
      }
      const id = requireNonEmptyString(accountId, 'Account ID');
      const optObj = opts !== undefined && opts !== null ? requirePlainObject(opts, 'Activate options') : {};
      const row = database
        .prepare(
          'SELECT id, name, partition_key, folder_id, email, email_autofill, sleeping, pinned, route_mode, route_profile_id, isolation_json, last_url, last_active_at, weekly_used_pct, additional_millions FROM accounts WHERE id=?'
        )
        .get(id) as AccountDbRow | undefined;
      if (!row) {
        throw new Error('Account not found.');
      }
      const shouldWake = optObj.wake !== false;
      if (row.sleeping && !shouldWake) {
        deckManager.activateAccount(buildDeckRecord(row), {
          routeOpen: isRowRouteOpen(row),
          wake: false
        });
        radarTracker?.markViewed(id, Math.floor(Date.now() / 1000));
        emitDeckChanged('account-selected');
        return buildDeckSnapshot();
      }
      const nowSecs = Math.floor(Date.now() / 1000);
      database
        .prepare('UPDATE accounts SET sleeping=0, last_active_at=?, updated_at=? WHERE id=?')
        .run(nowSecs, nowSecs, id);
      const updatedRow = { ...row, sleeping: 0, last_active_at: nowSecs };
      deckManager.activateAccount(buildDeckRecord(updatedRow), {
        routeOpen: isRowRouteOpen(updatedRow),
        wake: true
      });
      radarTracker?.markViewed(id, nowSecs);
      emitDeckChanged('account-activated');
      return buildDeckSnapshot();
    }
  );

  handleTrustedIpc('account:sleep', (_event, accountId: string) => {
    if (!database || !deckManager) {
      throw new Error('Deck is not ready.');
    }
    const id = requireNonEmptyString(accountId, 'Account ID');
    deckManager.sleepAccount(id);
    database
      .prepare('UPDATE accounts SET sleeping=1, updated_at=? WHERE id=?')
      .run(Math.floor(Date.now() / 1000), id);
    emitDeckChanged('account-slept');
    return buildDeckSnapshot();
  });

  handleTrustedIpc(
    'account:navigate',
    (_event, accountId: string, action: 'back' | 'forward' | 'reload' | 'url', url?: string) => {
      if (!deckManager) {
        return false;
      }
      const id = requireNonEmptyString(accountId, 'Account ID');
      const act = requireOneOf(action, ['back', 'forward', 'reload', 'url'] as const, 'Navigation action');
      const row = database
        ?.prepare('SELECT id, route_mode FROM accounts WHERE id=?')
        .get(id) as Pick<AccountDbRow, 'id' | 'route_mode'> | undefined;
      const routeOpen = row ? isRowRouteOpen(row) : false;
      if (act === 'back') {
        const ok = deckManager.navigateBack(id);
        if (ok) {
          emitDeckChanged('navigate');
        }
        return ok;
      }
      if (act === 'forward') {
        const ok = deckManager.navigateForward(id);
        if (ok) {
          emitDeckChanged('navigate');
        }
        return ok;
      }
      if (act === 'reload') {
        const ok = deckManager.reloadAccount(id, { routeOpen });
        emitDeckChanged('reload');
        return ok;
      }
      const targetUrl = requireNonEmptyString(url, 'URL');
      if (!routeOpen) {
        return false;
      }
      const ok = deckManager.loadAccountUrl(id, targetUrl);
      if (ok) {
        emitDeckChanged('navigate');
      }
      return ok;
    }
  );

  handleTrustedIpc(
    'account:zoom',
    (_event, accountId: string, action: 'in' | 'out' | 'reset') => {
      if (!deckManager) {
        return 1.0;
      }
      const id = requireNonEmptyString(accountId, 'Account ID');
      const act = requireOneOf(action, ['in', 'out', 'reset'] as const, 'Zoom action');
      if (act === 'in') {
        return deckManager.zoomIn(id) ?? 1.0;
      }
      if (act === 'out') {
        return deckManager.zoomOut(id) ?? 1.0;
      }
      return deckManager.resetZoom(id) ?? 1.0;
    }
  );

  // Organize (Folders & Projects)
  handleTrustedIpc('organize:createFolder', (_event, name: string) => {
    if (!organizeStore) {
      throw new Error('Storage is not ready.');
    }
    const cleanFolderName = requireNonEmptyString(name, 'Folder name');
    const folder = organizeStore.createFolder(cleanFolderName);
    emitDeckChanged('folder-created');
    return folder;
  });
  handleTrustedIpc('organize:renameFolder', (_event, id: string, name: string) => {
    if (!organizeStore) {
      throw new Error('Storage is not ready.');
    }
    const cleanId = requireNonEmptyString(id, 'Folder ID');
    const cleanFolderName = requireNonEmptyString(name, 'Folder name');
    const folder = organizeStore.renameFolder(cleanId, cleanFolderName);
    emitDeckChanged('folder-renamed');
    return folder;
  });
  handleTrustedIpc('organize:setFolderCollapsed', (_event, id: string, collapsed: boolean) => {
    const cleanId = requireNonEmptyString(id, 'Folder ID');
    organizeStore?.setFolderCollapsed(cleanId, Boolean(collapsed));
    emitDeckChanged('folder-collapsed');
  });
  handleTrustedIpc('organize:deleteFolder', (_event, id: string) => {
    const cleanId = requireNonEmptyString(id, 'Folder ID');
    organizeStore?.deleteFolder(cleanId);
    emitDeckChanged('folder-deleted');
  });

  handleTrustedIpc('organize:createProject', (_event, name: string) => {
    if (!organizeStore) {
      throw new Error('Storage is not ready.');
    }
    const cleanProjectName = requireNonEmptyString(name, 'Project name');
    const project = organizeStore.createProject(cleanProjectName);
    emitDeckChanged('project-created');
    return project;
  });
  handleTrustedIpc('organize:renameProject', (_event, id: string, name: string) => {
    if (!organizeStore) {
      throw new Error('Storage is not ready.');
    }
    const cleanId = requireNonEmptyString(id, 'Project ID');
    const cleanProjectName = requireNonEmptyString(name, 'Project name');
    organizeStore.renameProject(cleanId, cleanProjectName);
    emitDeckChanged('project-renamed');
  });
  handleTrustedIpc('organize:setProjectCollapsed', (_event, id: string, collapsed: boolean) => {
    const cleanId = requireNonEmptyString(id, 'Project ID');
    organizeStore?.setProjectCollapsed(cleanId, Boolean(collapsed));
    emitDeckChanged('project-collapsed');
  });
  handleTrustedIpc('organize:deleteProject', (_event, id: string) => {
    const cleanId = requireNonEmptyString(id, 'Project ID');
    organizeStore?.deleteProject(cleanId);
    emitDeckChanged('project-deleted');
  });

  handleTrustedIpc(
    'organize:saveChat',
    (
      _event,
      input: {
        projectId: string;
        title: string;
        url: string;
        accountId: string;
        tags?: string[];
        status?: string;
      }
    ) => {
      if (!organizeStore) {
        throw new Error('Storage is not ready.');
      }
      const obj = requirePlainObject(input, 'Saved chat input');
      const projectId = requireNonEmptyString(obj.projectId, 'Project ID');
      const title = requireNonEmptyString(obj.title, 'Chat title');
      const url = requireNonEmptyString(obj.url, 'Chat URL');
      const accountId = requireString(obj.accountId ?? '', 'Account ID');
      const tags = obj.tags !== undefined ? requireStringArray(obj.tags, 'Tags') : undefined;
      const status = optionalString(obj.status, 'Chat status');
      const saved = organizeStore.saveChat({
        projectId,
        title,
        url,
        accountId,
        ...(tags !== undefined ? { tags } : {}),
        ...(status !== undefined ? { status } : {})
      });
      emitDeckChanged('chat-saved');
      return saved;
    }
  );
  handleTrustedIpc(
    'organize:updateChat',
    (
      _event,
      chatId: string,
      patch: { title?: string; url?: string; accountId?: string; tags?: string[]; status?: string }
    ) => {
      if (!organizeStore) {
        throw new Error('Storage is not ready.');
      }
      const cleanId = requireNonEmptyString(chatId, 'Chat ID');
      const obj = requirePlainObject(patch, 'Chat update patch');
      const cleanPatch: { title?: string; url?: string; accountId?: string; tags?: string[]; status?: string } = {};
      if (obj.title !== undefined) cleanPatch.title = requireNonEmptyString(obj.title, 'Chat title');
      if (obj.url !== undefined) cleanPatch.url = requireNonEmptyString(obj.url, 'Chat URL');
      if (obj.accountId !== undefined) cleanPatch.accountId = requireString(obj.accountId, 'Account ID');
      if (obj.tags !== undefined) cleanPatch.tags = requireStringArray(obj.tags, 'Tags');
      if (obj.status !== undefined) cleanPatch.status = requireString(obj.status, 'Chat status');
      const updated = organizeStore.updateChat(cleanId, cleanPatch);
      emitDeckChanged('chat-updated');
      return updated;
    }
  );
  handleTrustedIpc('organize:deleteChat', (_event, chatId: string) => {
    const cleanId = requireNonEmptyString(chatId, 'Chat ID');
    organizeStore?.deleteChat(cleanId);
    emitDeckChanged('chat-deleted');
  });
  handleTrustedIpc('organize:addDecision', (_event, projectId: string, text: string) => {
    if (!organizeStore) {
      throw new Error('Storage is not ready.');
    }
    const cleanProjectId = requireNonEmptyString(projectId, 'Project ID');
    const cleanText = requireNonEmptyString(text, 'Decision text');
    const note = organizeStore.addDecision(cleanProjectId, cleanText);
    emitDeckChanged('decision-added');
    return note;
  });
  handleTrustedIpc('organize:updateDecision', (_event, noteId: string, text: string) => {
    if (!organizeStore) {
      throw new Error('Storage is not ready.');
    }
    const cleanNoteId = requireNonEmptyString(noteId, 'Note ID');
    const cleanText = requireNonEmptyString(text, 'Decision text');
    const note = organizeStore.updateDecision(cleanNoteId, cleanText);
    emitDeckChanged('decision-updated');
    return note;
  });
  handleTrustedIpc('organize:deleteDecision', (_event, noteId: string) => {
    const cleanNoteId = requireNonEmptyString(noteId, 'Note ID');
    organizeStore?.deleteDecision(cleanNoteId);
    emitDeckChanged('decision-deleted');
  });
  handleTrustedIpc(
    'organize:startNewSideChat',
    (_event, input: { projectId: string; accountId: string; title: string }) => {
      if (!sideChatTracker || !database || !deckManager) {
        throw new Error('Deck is not ready.');
      }
      const obj = requirePlainObject(input, 'Side chat input');
      const projectId = requireNonEmptyString(obj.projectId, 'Project ID');
      const accountId = requireNonEmptyString(obj.accountId, 'Account ID');
      const title = requireNonEmptyString(obj.title, 'Chat title');
      const exists = database
        .prepare('SELECT id FROM projects WHERE id=?')
        .get(projectId);
      if (!exists) {
        throw new Error('Project not found.');
      }
      const acc = database
        .prepare(
          'SELECT id, name, partition_key, folder_id, email, email_autofill, sleeping, pinned, route_mode, route_profile_id, isolation_json, last_url, last_active_at, weekly_used_pct, additional_millions FROM accounts WHERE id=?'
        )
        .get(accountId) as AccountDbRow | undefined;
      if (!acc) {
        throw new Error('Account not found.');
      }
      if (!isRowRouteOpen(acc)) {
        throw new Error('Account route is blocked. Connect the route before starting a new chat.');
      }
      if (!deckManager.hasView(accountId)) {
        const nowSecs = Math.floor(Date.now() / 1000);
        database
          .prepare('UPDATE accounts SET sleeping=0, last_active_at=?, updated_at=? WHERE id=?')
          .run(nowSecs, nowSecs, accountId);
        const awakeRow = { ...acc, sleeping: 0, last_active_at: nowSecs };
        const opened = deckManager.activateAccount(buildDeckRecord(awakeRow), {
          routeOpen: true,
          wake: true
        });
        if (!opened || !deckManager.hasView(accountId)) {
          throw new Error('Could not open the account view to start a new chat.');
        }
      }
      const targetUrl = validateMuseUrl(NEW_CHAT_URL);
      const currentUrl = deckManager.getAccountUrl(accountId);
      const started = sideChatTracker.start({
        projectId,
        accountId,
        title,
        now: Date.now(),
        baselineUrls: currentUrl ? [currentUrl] : []
      });
      const loaded = deckManager.loadAccountUrl(accountId, targetUrl);
      if (!loaded) {
        sideChatTracker.cancel();
        throw new Error('Could not load a new chat in the account view.');
      }
      emitDeckChanged('side-chat-started');
      return started;
    }
  );
  handleTrustedIpc('organize:cancelNewSideChat', () => {
    sideChatTracker?.cancel();
    emitDeckChanged('side-chat-cancelled');
  });

  // Auto-approve & Decision Inbox
  const applyAutoApproveUpdate = (id: string, saved: AutoApproveConfig) => {
    deckManager?.updateAutoApprove(id, saved.enabled);
    const row = database
      ?.prepare('SELECT id, sleeping, route_mode FROM accounts WHERE id=?')
      .get(id) as { id: string; sleeping: number; route_mode: string } | undefined;
    const mode = (row && VALID_ROUTE_MODES.has(row.route_mode)
      ? row.route_mode
      : 'global_vpn') as AccountRouteMode;
    const gatesOpen = Boolean(
      row && !row.sleeping && hybridRouter?.isAccountRouteOpen(id, mode)
    );
    const promoted = decisionInbox?.reevaluatePending(id, saved, gatesOpen) ?? [];
    for (const item of promoted) {
      deckManager?.evalInAccount(id, item.script);
    }
    emitDeckChanged('auto-approve-updated');
    return saved;
  };

  handleTrustedIpc('autoApprove:getConfig', (_event, accountId: string) => {
    if (!autoApproveStore) {
      throw new Error('Storage is not ready.');
    }
    const id = requireNonEmptyString(accountId, 'Account ID');
    return autoApproveStore.getConfig(id);
  });
  handleTrustedIpc('autoApprove:getState', (_event, accountId: string) => {
    if (!autoApproveStore) {
      throw new Error('Storage is not ready.');
    }
    const id = requireNonEmptyString(accountId, 'Account ID');
    const cfg = autoApproveStore.getConfig(id);
    return {
      ...cfg,
      pending: decisionInbox ? decisionInbox.listPending(id) : []
    };
  });
  handleTrustedIpc(
    'autoApprove:setEnabled',
    (
      _event,
      accountId: string,
      enabled: boolean,
      acknowledgedWarning?: boolean,
      mode?: string
    ) => {
      if (!autoApproveStore || !decisionInbox || !database) {
        throw new Error('Storage is not ready.');
      }
      const id = requireNonEmptyString(accountId, 'Account ID');
      const cleanMode =
        mode !== undefined && mode !== null && mode !== ''
          ? requireOneOf(mode, AUTO_APPROVE_MODES, 'Auto-approve mode')
          : undefined;
      const saved = autoApproveStore.setEnabled(
        id,
        Boolean(enabled),
        Boolean(acknowledgedWarning),
        cleanMode
      );
      return applyAutoApproveUpdate(id, saved);
    }
  );
  handleTrustedIpc(
    'autoApprove:saveConfig',
    (_event, accountId: string, config: AutoApproveConfig) => {
      if (!autoApproveStore || !decisionInbox || !database) {
        throw new Error('Storage is not ready.');
      }
      const id = requireNonEmptyString(accountId, 'Account ID');
      const cfgObj = requirePlainObject(config, 'Auto-approve config') as unknown as AutoApproveConfig;
      const saved = autoApproveStore.saveConfig(id, cfgObj);
      return applyAutoApproveUpdate(id, saved);
    }
  );
  handleTrustedIpc(
    'autoApprove:addTrust',
    (_event, accountId: string, kind: TrustKind, value: string) => {
      if (!autoApproveStore) {
        throw new Error('Storage is not ready.');
      }
      const id = requireNonEmptyString(accountId, 'Account ID');
      const cleanKind = requireOneOf(kind, ['site', 'category', 'chat'] as const, 'Trust kind');
      const cleanValue = requireNonEmptyString(value, 'Trust value');
      const updated = autoApproveStore.addTrust(id, cleanKind, cleanValue);
      emitDeckChanged('auto-approve-trust');
      return updated;
    }
  );
  handleTrustedIpc(
    'autoApprove:removeTrust',
    (_event, accountId: string, kind: TrustKind, value: string) => {
      if (!autoApproveStore) {
        throw new Error('Storage is not ready.');
      }
      const id = requireNonEmptyString(accountId, 'Account ID');
      const cleanKind = requireOneOf(kind, ['site', 'category', 'chat'] as const, 'Trust kind');
      const cleanValue = requireNonEmptyString(value, 'Trust value');
      const updated = autoApproveStore.removeTrust(id, cleanKind, cleanValue);
      emitDeckChanged('auto-approve-trust');
      return updated;
    }
  );
  handleTrustedIpc('autoApprove:dismissPending', (_event, accountId: string, fingerprint: string) => {
    const id = requireNonEmptyString(accountId, 'Account ID');
    const fp = requireNonEmptyString(fingerprint, 'Fingerprint');
    const ok = decisionInbox?.dismissPending(id, fp) ?? false;
    emitDeckChanged('pending-dismissed');
    return ok;
  });
  handleTrustedIpc('autoApprove:clearLogs', () => {
    autoApproveStore?.clearLogs();
    decisionInbox?.clearLog();
    emitDeckChanged('auto-approve-logs-cleared');
  });

  // Network profiles & hybrid routing
  handleTrustedIpc('network:listProfiles', () => listProfilesSafe());
  handleTrustedIpc('network:getStatus', () => ({
    global: hybridRouter ? hybridRouter.getStatus(GLOBAL_SCOPE_ID) : null,
    accounts: hybridRouter ? hybridRouter.listAccountStatuses() : {},
    hud: hybridRouter ? hybridRouter.getHudSummary() : null
  }));

  handleTrustedIpc(
    'network:importWireguard',
    async (_event, input: { label: string; confText: string; countryHint?: string }) => {
      if (!database || !vault) {
        throw new Error('Storage is not ready.');
      }
      const obj = requirePlainObject(input, 'WireGuard import input');
      const confText = requireNonEmptyString(obj.confText, 'WireGuard configuration');
      const rawLabel = optionalString(obj.label, 'Profile label');
      const rawCountry = optionalNullableString(obj.countryHint, 'Country hint');
      const parsed = parseWireguardConf(confText);
      const label = cleanName(rawLabel || 'WireGuard VPN');
      const id = crypto.randomUUID();
      const secretRef = `net:${id}`;
      await vault.set(secretRef, confText);
      const nowSecs = Math.floor(Date.now() / 1000);
      const endpointHost = parsed.peer.endpoint.host;
      const endpointPort = parsed.peer.endpoint.port;
      database
        .prepare(
          'INSERT INTO network_profiles(id, kind, label, host, port, country_hint, secret_ref, config_hash, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run(
          id,
          'wireguard',
          label,
          endpointHost,
          endpointPort,
          rawCountry?.trim() || null,
          secretRef,
          hashConfig(confText),
          nowSecs,
          nowSecs
        );
      emitDeckChanged('profile-added');
      return listProfilesSafe();
    }
  );

  handleTrustedIpc(
    'network:importXray',
    async (_event, input: { label?: string; linkText: string; countryHint?: string }) => {
      if (!database || !vault) {
        throw new Error('Storage is not ready.');
      }
      const obj = requirePlainObject(input, 'Xray import input');
      const linkText = requireNonEmptyString(obj.linkText, 'Xray link');
      const rawLabel = optionalString(obj.label, 'Profile label');
      const rawCountry = optionalNullableString(obj.countryHint, 'Country hint');
      const parsed = parseXrayLink(linkText);
      const label = cleanName(rawLabel || parsed.name || `${parsed.protocol.toUpperCase()} Profile`);
      const id = crypto.randomUUID();
      const secretRef = `net:${id}`;
      await vault.set(secretRef, linkText);
      const nowSecs = Math.floor(Date.now() / 1000);
      database
        .prepare(
          'INSERT INTO network_profiles(id, kind, label, host, port, country_hint, secret_ref, config_hash, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run(
          id,
          parsed.protocol,
          label,
          parsed.host,
          parsed.port,
          rawCountry?.trim() || null,
          secretRef,
          hashConfig(linkText),
          nowSecs,
          nowSecs
        );
      emitDeckChanged('profile-added');
      return listProfilesSafe();
    }
  );

  handleTrustedIpc(
    'network:saveManualProxy',
    async (
      _event,
      input: {
        kind: 'socks5' | 'http';
        label: string;
        host: string;
        port: number;
        username?: string;
        password?: string;
        frontProxy?: string;
        countryHint?: string;
      }
    ) => {
      if (!database || !vault) {
        throw new Error('Storage is not ready.');
      }
      const obj = requirePlainObject(input, 'Manual proxy input');
      const kind = requireOneOf(obj.kind, ['socks5', 'http'] as const, 'Proxy type');
      const host = requireNonEmptyString(obj.host, 'Proxy host');
      if (typeof obj.port !== 'number' || !Number.isInteger(obj.port)) {
        throw new Error('Proxy port must be an integer.');
      }
      const port = obj.port;
      if (!manualRouteValid(kind, host, port)) {
        throw new Error('Invalid proxy type, host, or port.');
      }
      const rawLabel = optionalString(obj.label, 'Profile label');
      const rawUsername = optionalNullableString(obj.username, 'Proxy username');
      const rawPassword = optionalNullableString(obj.password, 'Proxy password');
      const rawFrontProxy = optionalNullableString(obj.frontProxy, 'Front proxy');
      const rawCountry = optionalNullableString(obj.countryHint, 'Country hint');
      if (rawFrontProxy && rawFrontProxy.trim()) {
        parseFrontProxy(rawFrontProxy);
      }
      const label = cleanName(rawLabel || `${kind.toUpperCase()} ${host}`);
      const id = crypto.randomUUID();
      let secretRef: string | null = null;
      if (rawUsername || rawPassword) {
        secretRef = `net:${id}`;
        await vault.set(
          secretRef,
          JSON.stringify({
            username: rawUsername ?? '',
            password: rawPassword ?? ''
          })
        );
      }
      const nowSecs = Math.floor(Date.now() / 1000);
      database
        .prepare(
          'INSERT INTO network_profiles(id, kind, label, host, port, country_hint, front_proxy, secret_ref, config_hash, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run(
          id,
          kind,
          label,
          host,
          port,
          rawCountry?.trim() || null,
          rawFrontProxy?.trim() || null,
          secretRef,
          hashConfig(`${kind}:${host}:${port}:${rawFrontProxy ?? ''}`),
          nowSecs,
          nowSecs
        );
      emitDeckChanged('profile-added');
      return listProfilesSafe();
    }
  );

  handleTrustedIpc(
    'network:saveSshProfile',
    async (
      _event,
      input: {
        label: string;
        host: string;
        port: number;
        username: string;
        privateKeyPem?: string;
        knownHostsEntry: string;
        countryHint?: string;
      }
    ) => {
      if (!database || !vault) {
        throw new Error('Storage is not ready.');
      }
      const obj = requirePlainObject(input, 'SSH profile input');
      const host = requireNonEmptyString(obj.host, 'SSH host');
      if (typeof obj.port !== 'number' || !Number.isInteger(obj.port)) {
        throw new Error('SSH port must be an integer.');
      }
      const port = obj.port;
      const username = requireNonEmptyString(obj.username, 'SSH username');
      const knownHostsEntry = requireNonEmptyString(obj.knownHostsEntry, 'SSH known_hosts entry');
      const privateKeyPem = optionalNullableString(obj.privateKeyPem, 'SSH private key');
      const rawLabel = optionalString(obj.label, 'Profile label');
      const rawCountry = optionalNullableString(obj.countryHint, 'Country hint');
      validateSshFields(host, port, username);
      const label = cleanName(rawLabel || `SSH ${host}`);
      const id = crypto.randomUUID();
      const secretRef = `net:${id}`;
      await vault.set(
        secretRef,
        JSON.stringify({
          username,
          privateKeyPem: privateKeyPem?.trim() || undefined,
          knownHostsEntry
        })
      );
      const nowSecs = Math.floor(Date.now() / 1000);
      database
        .prepare(
          'INSERT INTO network_profiles(id, kind, label, host, port, country_hint, secret_ref, config_hash, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run(
          id,
          'ssh',
          label,
          host,
          port,
          rawCountry?.trim() || null,
          secretRef,
          hashConfig(`ssh:${host}:${port}:${username}`),
          nowSecs,
          nowSecs
        );
      emitDeckChanged('profile-added');
      return listProfilesSafe();
    }
  );

  handleTrustedIpc('network:deleteProfile', async (_event, profileId: string) => {
    if (!database || !vault) {
      throw new Error('Storage is not ready.');
    }
    const cleanProfileId = requireNonEmptyString(profileId, 'Profile ID');
    const row = database
      .prepare('SELECT secret_ref FROM network_profiles WHERE id=?')
      .get(cleanProfileId) as { secret_ref: string | null } | undefined;
    if (row?.secret_ref) {
      await vault.delete(row.secret_ref);
    }
    const referencing = database
      .prepare('SELECT id, route_mode FROM accounts WHERE route_profile_id=?')
      .all(cleanProfileId) as Array<{ id: string; route_mode: string }>;
    const nowSecs = Math.floor(Date.now() / 1000);
    database
      .prepare('UPDATE accounts SET route_profile_id=NULL, updated_at=? WHERE route_profile_id=?')
      .run(nowSecs, cleanProfileId);
    for (const acc of referencing) {
      if (acc.route_mode === 'account_proxy') {
        database
          .prepare("UPDATE accounts SET route_mode='global_vpn', updated_at=? WHERE id=?")
          .run(nowSecs, acc.id);
        await hybridRouter?.disconnectScope(acc.id);
        await hybridRouter?.setAccountMode(acc.id, 'global_vpn');
      }
    }
    clearLastGlobalProfileOnDelete(autoConnectStore, cleanProfileId);
    if (hybridRouter?.getStatus(GLOBAL_SCOPE_ID).profileId === cleanProfileId) {
      await hybridRouter.disconnectScope(GLOBAL_SCOPE_ID);
    }
    database.prepare('DELETE FROM network_profiles WHERE id=?').run(cleanProfileId);
    syncActiveAccountViewport();
    emitDeckChanged('profile-deleted');
    return listProfilesSafe();
  });

  handleTrustedIpc('network:pickWireguardFile', async () => {
    const res = await dialog.showOpenDialog(mainWindow ?? undefined!, {
      title: 'Select WireGuard Configuration (.conf)',
      properties: ['openFile'],
      filters: [
        { name: 'WireGuard Config', extensions: ['conf', 'txt'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    });
    if (res.canceled || !res.filePaths[0]) {
      return { canceled: true };
    }
    const picked = readPickedTextFile(res.filePaths[0]);
    return {
      canceled: false,
      fileName: picked.fileName,
      suggestedLabel: picked.suggestedLabel,
      content: picked.content
    };
  });

  handleTrustedIpc('network:pickSshKeyFile', async () => {
    const res = await dialog.showOpenDialog(mainWindow ?? undefined!, {
      title: 'Select SSH Private Key',
      properties: ['openFile'],
      filters: [
        { name: 'SSH Key', extensions: ['pem', 'key'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    });
    if (res.canceled || !res.filePaths[0]) {
      return { canceled: true };
    }
    const picked = readPickedTextFile(res.filePaths[0]);
    return {
      canceled: false,
      fileName: picked.fileName,
      content: picked.content
    };
  });

  handleTrustedIpc('network:installXray', async () => {
    if (!xrayInstallPromise) {
      xrayInstallPromise = installXrayBinary(localToolsDirPath)
        .catch((err) => {
          dailyLogger?.log('sidecar:xray', 'Failed to install xray binary', err);
          throw err;
        })
        .finally(() => {
          xrayInstallPromise = null;
        });
    }
    const res = await xrayInstallPromise;
    emitDeckChanged('sidecar-installed');
    return {
      installed: true,
      version: res.version,
      source: res.source,
      settings: getSettingsSnapshot()
    };
  });

  handleTrustedIpc('network:connectGlobal', async (_event, profileId: string) => {
    if (!hybridRouter) {
      throw new Error('Network router is not ready.');
    }
    const cleanProfileId = requireNonEmptyString(profileId, 'Profile ID');
    const prevProfileId = hybridRouter.getStatus(GLOBAL_SCOPE_ID).profileId ?? null;
    const spec = await resolveProfileSpec(cleanProfileId);
    if (prevProfileId && prevProfileId !== cleanProfileId) {
      gatewayManager?.closeAccounts(globalVpnAccountIds());
    }
    const status = await hybridRouter.connectGlobal(spec);
    recordGlobalConnectResult(autoConnectStore, cleanProfileId, status);
    syncActiveAccountViewport();
    emitDeckChanged('route-global');
    return status;
  });

  handleTrustedIpc('network:disconnectGlobal', async () => {
    if (!hybridRouter) {
      throw new Error('Network router is not ready.');
    }
    clearLastGlobalProfileOnDisconnect(autoConnectStore);
    const status = await hybridRouter.disconnectScope(GLOBAL_SCOPE_ID);
    syncActiveAccountViewport();
    emitDeckChanged('route-global');
    return status;
  });

  handleTrustedIpc(
    'network:connectAccount',
    async (_event, accountId: string, profileId: string) => {
      if (!hybridRouter || !database || !deckManager) {
        throw new Error('Network router is not ready.');
      }
      const cleanAccountId = requireNonEmptyString(accountId, 'Account ID');
      const cleanProfileId = requireNonEmptyString(profileId, 'Profile ID');
      // Validate and decrypt profile before mutating DB or session route mode.
      const spec = await resolveProfileSpec(cleanProfileId);
      gatewayManager?.closeAccount(cleanAccountId);
      const sess = deckManager.getSessionForAccount(cleanAccountId);
      database
        .prepare("UPDATE accounts SET route_mode='account_proxy', route_profile_id=?, updated_at=? WHERE id=?")
        .run(cleanProfileId, Math.floor(Date.now() / 1000), cleanAccountId);
      await hybridRouter.registerAccountSessionLocked(cleanAccountId, sess, () =>
        readAccountRouteMode(cleanAccountId)
      );
      const status = await hybridRouter.connectAccount(cleanAccountId, spec);
      syncActiveAccountViewport();
      emitDeckChanged('route-account');
      return status;
    }
  );

  handleTrustedIpc('network:connectAccountDirect', async (_event, accountId: string) => {
    if (!hybridRouter || !database || !deckManager) {
      throw new Error('Network router is not ready.');
    }
    const cleanAccountId = requireNonEmptyString(accountId, 'Account ID');
    gatewayManager?.closeAccount(cleanAccountId);
    const sess = deckManager.getSessionForAccount(cleanAccountId);
    database
      .prepare("UPDATE accounts SET route_mode='direct', updated_at=? WHERE id=?")
      .run(Math.floor(Date.now() / 1000), cleanAccountId);
    await hybridRouter.registerAccountSessionLocked(cleanAccountId, sess, () =>
      readAccountRouteMode(cleanAccountId)
    );
    const status = await hybridRouter.connectAccountDirect(cleanAccountId);
    syncActiveAccountViewport();
    emitDeckChanged('route-account');
    return status;
  });

  handleTrustedIpc('network:useGlobalForAccount', async (_event, accountId: string) => {
    if (!hybridRouter || !database || !deckManager) {
      throw new Error('Network router is not ready.');
    }
    const cleanAccountId = requireNonEmptyString(accountId, 'Account ID');
    gatewayManager?.closeAccount(cleanAccountId);
    const sess = deckManager.getSessionForAccount(cleanAccountId);
    await hybridRouter.disconnectScope(cleanAccountId);
    database
      .prepare("UPDATE accounts SET route_mode='global_vpn', updated_at=? WHERE id=?")
      .run(Math.floor(Date.now() / 1000), cleanAccountId);
    await hybridRouter.registerAccountSessionLocked(cleanAccountId, sess, () =>
      readAccountRouteMode(cleanAccountId)
    );
    syncActiveAccountViewport();
    emitDeckChanged('route-account');
    return hybridRouter.getStatus(GLOBAL_SCOPE_ID);
  });

  // Settings
  handleTrustedIpc('settings:get', () => getSettingsSnapshot());
  handleTrustedIpc(
    'settings:update',
    (
      _event,
      patch: {
        globalHotkey?: string;
        autoSleepMinutes?: number;
        autoConnectRoute?: boolean;
        closeToTray?: boolean | '0' | '1';
        studioSoundEnabled?: boolean;
        defaultIsolation?: Partial<IsolationSettings>;
      }
    ) => {
      const obj = requirePlainObject(patch, 'Settings update');
      if (obj.globalHotkey !== undefined) {
        const applied = applyGlobalHotkey(requireString(obj.globalHotkey, 'Global hotkey'));
        setSetting('global_hotkey', applied);
      }
      if (obj.autoSleepMinutes !== undefined) {
        if (typeof obj.autoSleepMinutes !== 'number' || !Number.isFinite(obj.autoSleepMinutes)) {
          throw new Error('Auto-sleep minutes must be a finite number.');
        }
        const mins = Math.max(0, Math.min(240, Math.trunc(obj.autoSleepMinutes)));
        setSetting('auto_sleep_minutes', String(mins));
      }
      if (obj.autoConnectRoute !== undefined) {
        if (typeof obj.autoConnectRoute !== 'boolean') {
          throw new Error('Auto-connect route must be a boolean.');
        }
        setSetting(AUTO_CONNECT_ROUTE_KEY, obj.autoConnectRoute ? '1' : '0');
      }
      if (obj.closeToTray !== undefined) {
        if (typeof obj.closeToTray === 'boolean') {
          setSetting(CLOSE_TO_TRAY_KEY, obj.closeToTray ? '1' : '0');
        } else if (obj.closeToTray === '0' || obj.closeToTray === '1') {
          setSetting(CLOSE_TO_TRAY_KEY, obj.closeToTray);
        } else {
          throw new Error('Close to tray must be a boolean or "0"/"1".');
        }
        if (isCloseToTrayEnabled()) {
          initTray();
        }
      }
      if (obj.studioSoundEnabled !== undefined) {
        if (typeof obj.studioSoundEnabled !== 'boolean') {
          throw new Error('Studio sound enabled must be a boolean.');
        }
        setSetting(STUDIO_SOUND_ENABLED_KEY, obj.studioSoundEnabled ? '1' : '0');
      }
      if (obj.defaultIsolation !== undefined) {
        const isoObj = requirePlainObject(
          obj.defaultIsolation,
          'Default isolation settings'
        ) as Partial<IsolationSettings>;
        const iso = sanitizeIsolationSettings(isoObj);
        setSetting('default_isolation_json', JSON.stringify(iso));
      }
      emitDeckChanged('settings-updated');
      return getSettingsSnapshot();
    }
  );

  handleTrustedIpc(
    'vault:probeHealth',
    async (_event, opts?: { retryEncryptPlain?: boolean }) => {
      if (!vault) {
        throw new Error('Vault is not ready.');
      }
      const cleanOpts =
        opts !== undefined && opts !== null
          ? requirePlainObject(opts, 'Vault health options')
          : {};
      const retryEncryptPlain = cleanOpts.retryEncryptPlain === true;
      lastVaultHealth = await vault.probeHealth({ retryEncryptPlain });
      if (!lastVaultHealth.ok) {
        dailyLogger?.log(
          'vault:health',
          `probe failed (level=${lastVaultHealth.level}, unreadable=${lastVaultHealth.unreadableRefs})`,
          lastVaultHealth.error
        );
      }
      emitDeckChanged('vault-health');
      return lastVaultHealth;
    }
  );

  // Direct gateway status (read-only)
  handleTrustedIpc('gateway:probe', async (_event, accountId: string) => {
    if (!database || !gatewayManager) {
      return { ok: false, reason: 'connect_failed', message: 'Gateway manager is not ready.' };
    }
    const id = requireNonEmptyString(accountId, 'Account ID');
    const row = database
      .prepare('SELECT id, route_mode FROM accounts WHERE id=?')
      .get(id) as Pick<AccountDbRow, 'id' | 'route_mode'> | undefined;
    if (!row) {
      return { ok: false, reason: 'connect_failed', message: 'Account not found.' };
    }
    if (!isRowRouteOpen(row)) {
      return { ok: false, reason: 'proxy', message: 'Account route is blocked.' };
    }
    const probeRes = await gatewayManager.probeAccount(id);
    if (!probeRes.ok) {
      dailyLogger?.log(
        'gateway:probe',
        `account=${id} reason=${probeRes.reason}`,
        probeRes.message
      );
    }
    return probeRes;
  });

  handleTrustedIpc('gateway:getState', (_event, accountId: string) => {
    const id = requireNonEmptyString(accountId, 'Account ID');
    return {
      channel: gatewayManager?.getChannelState(id) ?? {
        hasChannel: false,
        hasPage: false,
        open: false,
        memoryBytes: null
      },
      lease: accountLeases?.getSummary(id) ?? null
    };
  });

  // AI Workforce (employees, snapshots, account swap, tasks)
  handleTrustedIpc('workforce:listEmployees', () => employeeService?.list() ?? []);
  handleTrustedIpc('workforce:getEmployee', (_event, id: string) => {
    if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    return employeeService.get(requireNonEmptyString(id, 'Employee ID'));
  });
  handleTrustedIpc('workforce:getEmployeeDetail', (_event, id: string) => {
    if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    return employeeService.detail(requireNonEmptyString(id, 'Employee ID'));
  });
  handleTrustedIpc('workforce:createEmployee', (_event, input: Record<string, unknown>) => {
    if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    const obj = requirePlainObject(input, 'Employee input');
    return employeeService.create({
      name: obj.name,
      handle: obj.handle,
      description: obj.description,
      avatar: obj.avatar,
      swapMode: obj.swapMode,
      autoSwap: obj.autoSwap
    });
  });
  handleTrustedIpc(
    'workforce:createEmployeeFromAccount',
    async (_event, input: Record<string, unknown>) => {
      if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
      const obj = requirePlainObject(input, 'Employee input');
      const accountId = requireNonEmptyString(obj.accountId, 'Account ID');
      return employeeService.createFromAccount({
        name: obj.name,
        handle: obj.handle,
        description: obj.description,
        avatar: obj.avatar,
        swapMode: obj.swapMode,
        autoSwap: obj.autoSwap,
        accountId
      });
    }
  );
  handleTrustedIpc(
    'workforce:updateEmployee',
    (_event, id: string, patch: Record<string, unknown>) => {
      if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
      const cleanId = requireNonEmptyString(id, 'Employee ID');
      const obj = requirePlainObject(patch, 'Employee patch');
      return employeeService.update(cleanId, obj);
    }
  );
  handleTrustedIpc(
    'workforce:deleteEmployee',
    (_event, id: string, confirmName: string) => {
      if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
      const cleanId = requireNonEmptyString(id, 'Employee ID');
      const cleanConfirm = requireString(confirmName, 'Confirm name');
      employeeService.remove(cleanId, cleanConfirm);
      return { ok: true };
    }
  );
  handleTrustedIpc('workforce:detachEmployee', async (_event, id: string) => {
    if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    return employeeService.detach(requireNonEmptyString(id, 'Employee ID'));
  });
  handleTrustedIpc('workforce:syncEmployee', async (_event, id: string) => {
    if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    return employeeService.sync(requireNonEmptyString(id, 'Employee ID'));
  });
  handleTrustedIpc('workforce:readEmployeeFile', (_event, id: string, filePath: string) => {
    if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    const cleanId = requireNonEmptyString(id, 'Employee ID');
    const cleanFilePath = requireNonEmptyString(filePath, 'File path');
    const file = employeeService.readFileOptional(cleanId, cleanFilePath);
    if (!file.exists) {
      return {
        exists: false,
        path: file.path,
        size: 0,
        sha256: null,
        contentBase64: ''
      };
    }
    return {
      exists: true,
      path: file.path,
      size: file.size,
      sha256: file.sha256,
      contentBase64: file.bytes.toString('base64')
    };
  });
  handleTrustedIpc(
    'workforce:writeEmployeeFile',
    async (_event, id: string, filePath: string, contentBase64: string) => {
      if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
      const cleanId = requireNonEmptyString(id, 'Employee ID');
      const cleanFilePath = requireNonEmptyString(filePath, 'File path');
      const bytes = decodeBoundedBase64(
        contentBase64,
        'Employee file content',
        MAX_BASE64_WORKFORCE_FILE_BYTES
      );
      return employeeService.writeFile(cleanId, cleanFilePath, bytes);
    }
  );
  handleTrustedIpc(
    'workforce:restoreSnapshot',
    async (_event, id: string, snapshotId: string) => {
      if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
      const cleanId = requireNonEmptyString(id, 'Employee ID');
      const cleanSnapshotId = requireNonEmptyString(snapshotId, 'Snapshot ID');
      return employeeService.restore(cleanId, cleanSnapshotId);
    }
  );
  handleTrustedIpc(
    'workforce:exportZip',
    async (_event, id: string, snapshotId?: string | null) => {
      if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
      const cleanId = requireNonEmptyString(id, 'Employee ID');
      const cleanSnapshotId = optionalNullableString(snapshotId, 'Snapshot ID') ?? null;
      const exported = await employeeService.exportZip(cleanId, { snapshotId: cleanSnapshotId });
      return {
        fileName: exported.fileName,
        files: exported.files,
        ageMs: exported.ageMs,
        zipBase64: exported.bytes.toString('base64')
      };
    }
  );
  handleTrustedIpc(
    'workforce:importZip',
    (_event, zipBase64: string, name?: string) => {
      if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
      const bytes = decodeBoundedBase64(zipBase64, 'Employee zip', MAX_BASE64_WORKFORCE_ZIP_BYTES);
      const cleanNameVal = optionalString(name, 'Employee name');
      return employeeService.importZip(bytes, cleanNameVal !== undefined ? { name: cleanNameVal } : {});
    }
  );
  handleTrustedIpc(
    'workforce:previewSwap',
    async (_event, id: string, toAccountId: string, mode?: ApplyMode) => {
      if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
      const cleanId = requireNonEmptyString(id, 'Employee ID');
      const cleanToId = requireNonEmptyString(toAccountId, 'Target account ID');
      const cleanMode = optionalString(mode, 'Swap mode') as ApplyMode | undefined;
      return employeeService.previewSwap(cleanId, cleanToId, cleanMode);
    }
  );
  handleTrustedIpc(
    'workforce:swapAccount',
    async (
      _event,
      id: string,
      toAccountId: string,
      opts?: { mode?: ApplyMode; reason?: SwapReason }
    ) => {
      if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
      const cleanId = requireNonEmptyString(id, 'Employee ID');
      const cleanToId = requireNonEmptyString(toAccountId, 'Target account ID');
      const optObj =
        opts !== undefined && opts !== null
          ? (requirePlainObject(opts, 'Swap options') as { mode?: ApplyMode; reason?: SwapReason })
          : undefined;
      return employeeService.swap(cleanId, cleanToId, optObj);
    }
  );
  handleTrustedIpc('workforce:retrySwap', async (_event, swapId: string) => {
    if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    return employeeService.retrySwap(requireNonEmptyString(swapId, 'Swap ID'));
  });
  handleTrustedIpc('workforce:undoSwap', async (_event, swapId: string) => {
    if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    return employeeService.undoSwap(requireNonEmptyString(swapId, 'Swap ID'));
  });
  handleTrustedIpc('workforce:listTasks', (_event, query?: TaskListQuery) => {
    const cleanQuery =
      query !== undefined && query !== null
        ? (requirePlainObject(query, 'Task list query') as TaskListQuery)
        : {};
    return taskService?.list(cleanQuery) ?? [];
  });
  handleTrustedIpc('workforce:getTaskDetail', (_event, code: string) => {
    if (!taskService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    return taskService.detail(requireNonEmptyString(code, 'Task code'));
  });
  handleTrustedIpc('workforce:assignTask', (_event, input: Record<string, unknown>) => {
    if (!taskService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    const obj = requirePlainObject(input, 'Task input');
    return taskService.assign({
      employee: obj.employee,
      prompt: obj.prompt,
      title: obj.title,
      autonomous: obj.autonomous,
      idempotencyKey:
        optionalNullableString(obj.idempotencyKey, 'Idempotency key') ?? null
    });
  });
  handleTrustedIpc('workforce:replyTask', (_event, code: string, message: string) => {
    if (!taskService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    return taskService.reply(
      requireNonEmptyString(code, 'Task code'),
      requireNonEmptyString(message, 'Reply message')
    );
  });
  handleTrustedIpc('workforce:rerunTask', (_event, code: string) => {
    if (!taskService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    return taskService.rerun(requireNonEmptyString(code, 'Task code'));
  });
  handleTrustedIpc('workforce:cancelTask', (_event, code: string) => {
    if (!taskService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    return taskService.cancel(requireNonEmptyString(code, 'Task code'));
  });
  handleTrustedIpc('workforce:deleteTask', (_event, code: string) => {
    if (!taskService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    taskService.remove(requireNonEmptyString(code, 'Task code'));
    return { ok: true };
  });

  // Studio Image 2 / Video 2 queue, batches, video extend chains, and local library
  handleTrustedIpc('studio:getSnapshot', () => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.getSnapshot();
  });
  handleTrustedIpc('studio:createJobs', (_event, input: Record<string, unknown>) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const obj = requirePlainObject(input, 'Job input');
    const kind =
      obj.kind !== undefined
        ? requireOneOf(obj.kind, ['image', 'video'] as const, 'Job kind')
        : 'image';
    const mode =
      obj.mode !== undefined
        ? requireOneOf(obj.mode, ['text', 'reference'] as const, 'Job mode')
        : 'text';
    const prompt = requireString(obj.prompt ?? '', 'Prompt');
    const referenceIds =
      obj.referenceIds !== undefined ? requireStringArray(obj.referenceIds, 'Reference IDs') : [];
    const accountPref = optionalString(obj.accountPref, 'Account preference') ?? 'auto';
    let repeat = 1;
    if (obj.repeat !== undefined) {
      if (typeof obj.repeat !== 'number' || !Number.isFinite(obj.repeat)) {
        throw new StudioCommandError('Repeat must be a finite number.', 'validation');
      }
      repeat = obj.repeat;
    }
    const clientRequestId = optionalString(obj.clientRequestId, 'Client request ID');
    return studioCoordinator.createJobs({
      kind,
      mode,
      prompt,
      referenceIds,
      accountPref,
      repeat,
      clientRequestId
    });
  });
  handleTrustedIpc('studio:createChatJob', (_event, input: Record<string, unknown>) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const obj = requirePlainObject(input, 'Chat job input');
    const prompt = requireString(obj.prompt ?? '', 'Prompt');
    const referenceIds =
      obj.referenceIds !== undefined ? requireStringArray(obj.referenceIds, 'Reference IDs') : [];
    const accountPref = optionalString(obj.accountPref, 'Account preference') ?? 'auto';
    const conversationId = optionalNullableString(obj.conversationId, 'Conversation ID') ?? null;
    const clientRequestId = optionalString(obj.clientRequestId, 'Client request ID');
    const id = studioCoordinator.createChatJob({
      prompt,
      referenceIds,
      accountPref,
      conversationId,
      origin: 'direct_chat',
      clientRequestId
    });
    return studioCoordinator.getJobDetail(id);
  });
  handleTrustedIpc('studio:queryJobs', (_event, query?: JobQuery) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const q: JobQuery =
      query !== undefined && query !== null
        ? { ...(requirePlainObject(query, 'Job query') as JobQuery) }
        : {};
    const validOrigins = new Set<JobOrigin>(JOB_ORIGINS);
    if (q.origin !== undefined && !validOrigins.has(q.origin)) {
      throw new StudioCommandError('Invalid job origin filter.', 'validation');
    }
    if (Array.isArray(q.origins)) {
      q.origins = q.origins.filter((o): o is JobOrigin => validOrigins.has(o));
    }
    if (Array.isArray(q.excludeOrigins)) {
      q.excludeOrigins = q.excludeOrigins.filter((o): o is JobOrigin => validOrigins.has(o));
    }
    if (
      q.origin === undefined &&
      (!q.origins || q.origins.length === 0) &&
      (!q.excludeOrigins || q.excludeOrigins.length === 0)
    ) {
      q.excludeOrigins = ['group_chat', 'direct_chat'];
    }
    return studioCoordinator.queryJobs(q);
  });
  handleTrustedIpc(
    'studio:getJobDetail',
    (_event, jobId: string, opts?: { attemptsLimit?: number; attemptsOffset?: number }) => {
      if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
      const id = requireNonEmptyString(jobId, 'Job ID');
      if (opts === undefined || opts === null) {
        return studioCoordinator.getJobDetail(id);
      }
      const optObj = requirePlainObject(opts, 'Job detail options');
      const cleanOpts: { attemptsLimit?: number; attemptsOffset?: number } = {};
      if (optObj.attemptsLimit !== undefined) {
        if (typeof optObj.attemptsLimit !== 'number' || !Number.isFinite(optObj.attemptsLimit)) {
          throw new StudioCommandError('attemptsLimit must be a finite number.', 'validation');
        }
        cleanOpts.attemptsLimit = Math.trunc(optObj.attemptsLimit);
      }
      if (optObj.attemptsOffset !== undefined) {
        if (typeof optObj.attemptsOffset !== 'number' || !Number.isFinite(optObj.attemptsOffset)) {
          throw new StudioCommandError('attemptsOffset must be a finite number.', 'validation');
        }
        cleanOpts.attemptsOffset = Math.trunc(optObj.attemptsOffset);
      }
      return studioCoordinator.getJobDetail(id, cleanOpts);
    }
  );
  handleTrustedIpc('studio:jobStateCounts', (_event, batchId?: string | null, search?: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const safeBatchId = optionalNullableString(batchId, 'Batch ID') ?? null;
    const safeSearch = optionalString(search, 'Search');
    return studioCoordinator.jobStateCounts(safeBatchId, safeSearch, {
      excludeOrigins: ['group_chat', 'direct_chat']
    });
  });
  handleTrustedIpc(
    'studio:cancelJob',
    (_event, jobId: string, opts?: { stopRemote?: boolean }) => {
      if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
      const id = requireNonEmptyString(jobId, 'Job ID');
      const optObj = opts !== undefined && opts !== null ? requirePlainObject(opts, 'Cancel options') : {};
      return studioCoordinator.cancelJob(id, {
        ...(optObj.stopRemote !== undefined ? { stopRemote: Boolean(optObj.stopRemote) } : {})
      });
    }
  );
  handleTrustedIpc('studio:retryJob', (_event, jobId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(jobId, 'Job ID');
    return studioCoordinator.retryJob(id);
  });
  handleTrustedIpc('studio:retryNow', (_event, jobId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(jobId, 'Job ID');
    return studioCoordinator.retryNow(id);
  });
  handleTrustedIpc('studio:prioritizeJob', (_event, jobId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(jobId, 'Job ID');
    return studioCoordinator.prioritizeJob(id);
  });
  handleTrustedIpc('studio:changeJobAccount', (_event, jobId: string, accountPref: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(jobId, 'Job ID');
    const pref = requireNonEmptyString(accountPref, 'Account preference');
    return studioCoordinator.changeJobAccount(id, pref);
  });
  handleTrustedIpc(
    'studio:resolveReview',
    (_event, jobId: string, resolution: 'import' | 'resend' | 'dismiss') => {
      if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
      const id = requireNonEmptyString(jobId, 'Job ID');
      const res = requireOneOf(resolution, ['import', 'resend', 'dismiss'] as const, 'Review resolution');
      return studioCoordinator.resolveReview(id, res);
    }
  );
  handleTrustedIpc('studio:markFailedSeen', () => {
    studioCoordinator?.markFailedSeen();
    return { ok: true };
  });
  handleTrustedIpc('studio:deleteJob', (_event, jobId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(jobId, 'Job ID');
    return studioCoordinator.deleteJob(id);
  });
  handleTrustedIpc('studio:clearFinishedJobs', () => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.clearFinishedJobs();
  });
  handleTrustedIpc('studio:conversationView', (_event, conversationId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.conversationView(requireNonEmptyString(conversationId, 'Conversation ID'));
  });
  handleTrustedIpc('studio:pickReferenceFile', async () => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const res = await dialog.showOpenDialog(mainWindow ?? undefined!, {
      title: 'Select Reference Media',
      properties: ['openFile'],
      filters: [{ name: 'Media', extensions: ['png', 'jpg', 'jpeg', 'webp', 'mp4'] }]
    });
    if (res.canceled || !res.filePaths[0]) return null;
    return studioCoordinator.addReferencePath(res.filePaths[0]);
  });
  handleTrustedIpc(
    'studio:addReferenceBytes',
    async (_event, contentBase64: string, name: string) => {
      if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
      const bytes = decodeBoundedBase64(
        contentBase64,
        'Reference content',
        MAX_BASE64_REFERENCE_BYTES
      );
      const cleanFileName = optionalString(name, 'Reference filename')?.trim() || 'reference.png';
      return studioCoordinator.addReferenceBytes(bytes, cleanFileName);
    }
  );
  handleTrustedIpc('studio:pickChatAttachment', async () => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const res = await dialog.showOpenDialog(mainWindow ?? undefined!, {
      title: 'Select Attachment',
      properties: ['openFile'],
      filters: [
        {
          name: 'Supported Files',
          extensions: ['png', 'jpg', 'jpeg', 'webp', 'mp4', 'pdf', 'csv', 'txt', 'md', 'json']
        }
      ]
    });
    if (res.canceled || !res.filePaths[0]) return null;
    return studioCoordinator.addChatAttachmentPath(res.filePaths[0]);
  });
  handleTrustedIpc('studio:referenceFromAsset', async (_event, assetId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(assetId, 'Asset ID');
    return studioCoordinator.referenceFromAsset(id);
  });
  handleTrustedIpc(
    'studio:parseBatch',
    (
      _event,
      text: string,
      defaults: { kind: 'image' | 'video'; mode: StudioJobMode; repeat: number },
      fileName?: string
    ) => {
      if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
      const rawText = requireString(text, 'Batch text');
      const normalizedDefaults = normalizeParseBatchDefaults(defaults);
      const safeFileName = optionalString(fileName, 'File name');
      return studioCoordinator.parseBatch(rawText, normalizedDefaults, safeFileName);
    }
  );
  handleTrustedIpc(
    'studio:saveBatchDraft',
    (_event, input: { id?: string | null; name: string; settings: BatchSettings; rows: BatchRow[] }) => {
      if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
      requirePlainObject(input, 'Batch draft input');
      return studioCoordinator.saveBatchDraft(input);
    }
  );
  handleTrustedIpc('studio:startBatch', async (_event, batchId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(batchId, 'Batch ID');
    return studioCoordinator.startBatch(id);
  });
  handleTrustedIpc('studio:pauseBatch', (_event, batchId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(batchId, 'Batch ID');
    return studioCoordinator.pauseBatch(id);
  });
  handleTrustedIpc('studio:resumeBatch', (_event, batchId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(batchId, 'Batch ID');
    return studioCoordinator.resumeBatch(id);
  });
  handleTrustedIpc('studio:cancelBatchRemaining', (_event, batchId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(batchId, 'Batch ID');
    return studioCoordinator.cancelBatchRemaining(id);
  });
  handleTrustedIpc('studio:retryBatchFailed', (_event, batchId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(batchId, 'Batch ID');
    return studioCoordinator.retryBatchFailed(id);
  });
  handleTrustedIpc('studio:deleteBatchDraft', (_event, batchId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(batchId, 'Batch ID');
    studioCoordinator.deleteBatchDraft(id);
    return { ok: true };
  });
  handleTrustedIpc('studio:deleteBatch', (_event, batchId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(batchId, 'Batch ID');
    return studioCoordinator.deleteBatch(id);
  });
  handleTrustedIpc('studio:listBatches', () => studioCoordinator?.listBatches() ?? []);
  handleTrustedIpc('studio:batchFromAssets', (_event, assetIds: string[]) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.batchFromAssets(requireStringArray(assetIds, 'Asset IDs'));
  });
  handleTrustedIpc('studio:exportBatchCsv', async (_event, batchId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(batchId, 'Batch ID');
    const { name, csv } = studioCoordinator.exportBatchCsv(id);
    const res = await dialog.showSaveDialog(mainWindow ?? undefined!, {
      title: 'Export Batch CSV',
      defaultPath: `${name.replace(/[^a-zA-Z0-9._-]+/g, '_')}.csv`,
      filters: [{ name: 'CSV', extensions: ['csv'] }]
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    fs.writeFileSync(res.filePath, csv, 'utf8');
    return { canceled: false };
  });
  handleTrustedIpc('studio:getExtendEligibility', (_event, assetId: string) =>
    studioCoordinator?.getExtendEligibility(requireNonEmptyString(assetId, 'Asset ID')) ?? null
  );
  handleTrustedIpc(
    'studio:startExtend',
    (
      _event,
      input: {
        assetId: string;
        mode: ExtendMode;
        directive?: string | null;
        plan: ChainPlan;
        clientRequestId?: string;
      }
    ) => {
      if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
      const obj = requirePlainObject(input, 'Extend input');
      const assetId = requireNonEmptyString(obj.assetId, 'Asset ID');
      const mode = requireOneOf(obj.mode, ['auto', 'directive'] as const, 'Extend mode');
      const directive = optionalNullableString(obj.directive, 'Extend directive') ?? null;
      const planObj = requirePlainObject(obj.plan, 'Extend plan');
      const planType = requireOneOf(planObj.type, ['steps', 'target'] as const, 'Extend plan type');
      if (typeof planObj.value !== 'number' || !Number.isFinite(planObj.value)) {
        throw new StudioCommandError('Extend plan value must be a finite number.', 'validation');
      }
      const plan: ChainPlan = { type: planType, value: planObj.value };
      const clientRequestId = optionalString(obj.clientRequestId, 'Client request ID');
      return studioCoordinator.startExtend({
        assetId,
        mode,
        directive,
        plan,
        ...(clientRequestId !== undefined ? { clientRequestId } : {})
      });
    }
  );
  handleTrustedIpc('studio:cancelChain', (_event, chainId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.cancelChain(requireNonEmptyString(chainId, 'Chain ID'));
  });
  handleTrustedIpc('studio:continueChain', (_event, chainId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.continueChain(requireNonEmptyString(chainId, 'Chain ID'));
  });
  handleTrustedIpc('studio:getChainDetail', (_event, chainId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.getChainDetail(requireNonEmptyString(chainId, 'Chain ID'));
  });
  handleTrustedIpc('studio:listChains', () => studioCoordinator?.listChains() ?? []);
  handleTrustedIpc('studio:queryAssets', (_event, query?: AssetQuery) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const cleanQuery =
      query !== undefined && query !== null
        ? (requirePlainObject(query, 'Asset query') as AssetQuery)
        : {};
    return studioCoordinator.queryAssets(cleanQuery);
  });
  handleTrustedIpc('studio:favoriteAsset', (_event, assetId: string, value: boolean) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(assetId, 'Asset ID');
    if (typeof value !== 'boolean') {
      throw new StudioCommandError('Favorite value must be a boolean.', 'validation');
    }
    return studioCoordinator.favoriteAsset(id, value);
  });
  handleTrustedIpc('studio:trashAssets', async (_event, assetIds: string[]) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.trashAssets(requireStringArray(assetIds, 'Asset IDs'));
  });
  handleTrustedIpc('studio:rescanLibrary', async () => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.rescanLibrary();
  });
  handleTrustedIpc('studio:openAssetFolder', (_event, assetId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.openAssetFolder(requireNonEmptyString(assetId, 'Asset ID'));
  });
  handleTrustedIpc('studio:openAssetFile', async (_event, assetId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.openAssetFile(requireNonEmptyString(assetId, 'Asset ID'));
  });
  handleTrustedIpc('studio:readChatText', (_event, assetId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.readChatText(requireNonEmptyString(assetId, 'Asset ID'));
  });

  // Local Agent API, OAuth 2.1, and Cloudflare tunnel
  handleTrustedIpc('api:getStatus', () => apiController?.getStatus() ?? null);
  handleTrustedIpc('api:updateConfig', (_event, patch: ApiConfigPatch) => {
    if (!apiController) throw new Error('Agent API is not ready.');
    const obj = requirePlainObject(patch, 'API config patch') as ApiConfigPatch;
    return apiController.updateConfig(obj);
  });
  handleTrustedIpc('api:listKeys', () => apiController?.listKeys() ?? []);
  handleTrustedIpc('api:createKey', (_event, name: string, scope: ApiScope) => {
    if (!apiController) throw new Error('Agent API is not ready.');
    const cleanNameVal = requireNonEmptyString(name, 'API key name');
    const cleanScope = requireNonEmptyString(scope, 'API key scope') as ApiScope;
    return apiController.createKey(cleanNameVal, cleanScope);
  });
  handleTrustedIpc('api:revokeKey', (_event, id: string) => {
    if (!apiController) throw new Error('Agent API is not ready.');
    return apiController.revokeKey(requireNonEmptyString(id, 'API key ID'));
  });
  handleTrustedIpc('api:recentRequests', (_event, limit?: number) => {
    if (limit !== undefined && (typeof limit !== 'number' || !Number.isFinite(limit))) {
      throw new Error('Request log limit must be a finite number.');
    }
    return apiController?.recentRequests(limit) ?? [];
  });
  handleTrustedIpc('api:listOAuthClients', () => apiController?.listOAuthClients() ?? []);
  handleTrustedIpc('api:revokeOAuthClient', (_event, id: string) => {
    if (!apiController) throw new Error('Agent API is not ready.');
    return apiController.revokeOAuthClient(requireNonEmptyString(id, 'OAuth client ID'));
  });
  handleTrustedIpc('api:pendingConsents', () => apiController?.pendingConsents() ?? []);
  handleTrustedIpc('api:getTunnelStatus', () => apiController?.getTunnelStatus() ?? null);
  handleTrustedIpc('api:setTunnelToken', (_event, token: string) => {
    if (!apiController) throw new Error('Agent API is not ready.');
    return apiController.setTunnelToken(requireNonEmptyString(token, 'Tunnel token'));
  });
  handleTrustedIpc('api:clearTunnelToken', () => {
    if (!apiController) throw new Error('Agent API is not ready.');
    return apiController.clearTunnelToken();
  });
  handleTrustedIpc('api:retryTunnel', () => {
    if (!apiController) throw new Error('Agent API is not ready.');
    return apiController.retryTunnel();
  });

  // Muse Code hot-switch proxy and provider presets
  handleTrustedIpc('museCode:getStatus', () => museCodeController?.getStatus() ?? null);
  handleTrustedIpc('museCode:listPresets', () => museCodeController?.listPresets() ?? []);
  handleTrustedIpc('museCode:listProviders', () =>
    museCodeController ? museCodeController.listProviders() : []
  );
  handleTrustedIpc('museCode:saveProvider', (_event, input: MuseCodeProviderInput) => {
    if (!museCodeController) throw new Error('Muse Code proxy is not ready.');
    const obj = requirePlainObject(input, 'Provider input') as unknown as MuseCodeProviderInput;
    return museCodeController.saveProvider(obj);
  });
  handleTrustedIpc('museCode:deleteProvider', (_event, id: string) => {
    if (!museCodeController) throw new Error('Muse Code proxy is not ready.');
    return museCodeController.deleteProvider(requireNonEmptyString(id, 'Provider ID'));
  });
  handleTrustedIpc('museCode:applyProvider', (_event, providerId: string | null) => {
    if (!museCodeController) throw new Error('Muse Code proxy is not ready.');
    const cleanId = optionalNullableString(providerId, 'Provider ID') ?? null;
    return museCodeController.applyProvider(cleanId);
  });
  handleTrustedIpc('museCode:restoreBackup', () => {
    if (!museCodeController) throw new Error('Muse Code proxy is not ready.');
    return museCodeController.restoreBackup();
  });
  handleTrustedIpc('museCode:testProvider', (_event, input: MuseCodeTestInput) => {
    if (!museCodeController) throw new Error('Muse Code proxy is not ready.');
    const obj = requirePlainObject(input, 'Provider test input') as unknown as MuseCodeTestInput;
    return museCodeController.testProvider(obj);
  });
  handleTrustedIpc('museCode:updateProxyConfig', (_event, patch: MuseCodeProxyConfigPatch) => {
    if (!museCodeController) throw new Error('Muse Code proxy is not ready.');
    const obj = requirePlainObject(patch, 'Proxy config patch') as MuseCodeProxyConfigPatch;
    return museCodeController.updateProxyConfig(obj);
  });

  // Usage analytics ledger
  handleTrustedIpc('usage:getSummary', (_event, range?: UsageRange) => {
    if (!usageTracker) return null;
    const validRange = range && VALID_USAGE_RANGES.has(range) ? range : '7d';
    return usageTracker.getSummary(validRange);
  });
  handleTrustedIpc('usage:getLedger', () => usageTracker?.snapshot() ?? null);
  handleTrustedIpc('usage:exportCsv', (_event, range?: UsageRange) => {
    if (!usageTracker) throw new Error('Usage tracker is not ready.');
    const validRange = range && VALID_USAGE_RANGES.has(range) ? range : '30d';
    return usageTracker.exportCsv(validRange);
  });
  handleTrustedIpc('usage:exportJson', (_event, range?: UsageRange) => {
    if (!usageTracker) throw new Error('Usage tracker is not ready.');
    const validRange = range && VALID_USAGE_RANGES.has(range) ? range : '30d';
    return usageTracker.exportJson(validRange);
  });
  handleTrustedIpc('usage:reset', (_event, scope?: 'all' | 'muse' | 'byok') => {
    if (!usageTracker) throw new Error('Usage tracker is not ready.');
    const validScope = scope && VALID_USAGE_SCOPES.has(scope) ? scope : 'all';
    usageTracker.reset(validScope);
    return { ok: true };
  });

  // Gateway-backed multi-account Group Chat
  const validateGroupMemberInput = (raw: unknown, idx: number): GroupMemberInput => {
    const obj = requirePlainObject(raw, `Member #${idx + 1}`);
    const id = optionalString(obj.id, `Member #${idx + 1} ID`);
    const kind = requireOneOf(obj.kind, GROUP_MEMBER_KINDS, `Member #${idx + 1} kind`);
    const alias = requireNonEmptyString(obj.alias, `Member #${idx + 1} alias`);
    const role = optionalString(obj.role, `Member #${idx + 1} role`);
    const accountId = optionalNullableString(obj.accountId, `Member #${idx + 1} accountId`);
    const providerId = optionalNullableString(obj.providerId, `Member #${idx + 1} providerId`);
    const modelOverride = optionalNullableString(
      obj.modelOverride,
      `Member #${idx + 1} modelOverride`
    );
    const cliIdRaw = optionalNullableString(obj.cliId, `Member #${idx + 1} cliId`);
    const cliId =
      kind === 'cli'
        ? requireOneOf(cliIdRaw, ALLOWED_CLI_IDS, `Member #${idx + 1} cliId`)
        : null;
    return {
      ...(id ? { id } : {}),
      kind,
      alias,
      ...(role !== undefined ? { role } : {}),
      accountId: kind === 'muse' ? requireNonEmptyString(accountId, `Member #${idx + 1} accountId`) : null,
      providerId:
        kind === 'openai' ? requireNonEmptyString(providerId, `Member #${idx + 1} providerId`) : null,
      modelOverride: kind === 'openai' ? (modelOverride ?? null) : null,
      cliId
    };
  };

  handleTrustedIpc('groupChat:templates', () =>
    groupChatEngine
      ? groupChatEngine.templates()
      : GROUP_SCENARIO_TEMPLATES.map((t) => ({ ...t, roles: [...t.roles] }))
  );
  handleTrustedIpc('groupChat:listCandidates', () => {
    if (!groupChatEngine) {
      throw new GroupChatError('Group Chat is not ready.', 'unavailable');
    }
    return groupChatEngine.listCandidates();
  });
  handleTrustedIpc('groupChat:list', () => groupChatEngine?.list() ?? []);
  handleTrustedIpc('groupChat:get', (_event, id: string) => {
    if (!groupChatEngine) {
      throw new GroupChatError('Group Chat is not ready.', 'unavailable');
    }
    const cleanId = requireNonEmptyString(id, 'Group ID');
    return groupChatEngine.get(cleanId);
  });
  handleTrustedIpc('groupChat:create', (_event, rawInput: unknown) => {
    if (!groupChatEngine) {
      throw new GroupChatError('Group Chat is not ready.', 'unavailable');
    }
    const obj = requirePlainObject(rawInput, 'Group input');
    const name = requireNonEmptyString(obj.name, 'Group name');
    const mode = requireOneOf(obj.mode, GROUP_WORKFLOW_MODES, 'Workflow mode');
    if (!Array.isArray(obj.members)) {
      throw new GroupChatError('Group members must be an array.', 'validation');
    }
    const members = obj.members.map((m, i) => validateGroupMemberInput(m, i));
    const templateId = optionalNullableString(obj.templateId, 'Template ID');
    const sharedContext = optionalString(obj.sharedContext, 'Shared context');
    let maxRelayHops: number | undefined;
    if (obj.maxRelayHops !== undefined) {
      if (typeof obj.maxRelayHops !== 'number' || !Number.isFinite(obj.maxRelayHops)) {
        throw new GroupChatError('maxRelayHops must be a finite number.', 'validation');
      }
      maxRelayHops = obj.maxRelayHops;
    }
    const input: GroupChatCreateInput = {
      name,
      mode,
      members,
      ...(templateId !== undefined ? { templateId } : {}),
      ...(sharedContext !== undefined ? { sharedContext } : {}),
      ...(maxRelayHops !== undefined ? { maxRelayHops } : {})
    };
    return groupChatEngine.create(input);
  });
  handleTrustedIpc('groupChat:update', (_event, id: string, rawPatch: unknown) => {
    if (!groupChatEngine) {
      throw new GroupChatError('Group Chat is not ready.', 'unavailable');
    }
    const cleanId = requireNonEmptyString(id, 'Group ID');
    const obj = requirePlainObject(rawPatch, 'Group update patch');
    const patch: GroupChatUpdatePatch = {};
    if (obj.name !== undefined) {
      patch.name = requireNonEmptyString(obj.name, 'Group name');
    }
    if (obj.mode !== undefined) {
      patch.mode = requireOneOf(obj.mode, GROUP_WORKFLOW_MODES, 'Workflow mode');
    }
    if (obj.members !== undefined) {
      if (!Array.isArray(obj.members)) {
        throw new GroupChatError('Group members must be an array.', 'validation');
      }
      patch.members = obj.members.map((m, i) => validateGroupMemberInput(m, i));
    }
    if (obj.templateId !== undefined) {
      patch.templateId = optionalNullableString(obj.templateId, 'Template ID') ?? null;
    }
    if (obj.sharedContext !== undefined) {
      patch.sharedContext = requireString(obj.sharedContext, 'Shared context');
    }
    if (obj.maxRelayHops !== undefined) {
      if (typeof obj.maxRelayHops !== 'number' || !Number.isFinite(obj.maxRelayHops)) {
        throw new GroupChatError('maxRelayHops must be a finite number.', 'validation');
      }
      patch.maxRelayHops = obj.maxRelayHops;
    }
    return groupChatEngine.update(cleanId, patch);
  });
  handleTrustedIpc('groupChat:delete', (_event, id: string) => {
    if (!groupChatEngine) {
      throw new GroupChatError('Group Chat is not ready.', 'unavailable');
    }
    const cleanId = requireNonEmptyString(id, 'Group ID');
    return groupChatEngine.delete(cleanId);
  });
  handleTrustedIpc('groupChat:send', (_event, rawInput: unknown) => {
    if (!groupChatEngine) {
      throw new GroupChatError('Group Chat is not ready.', 'unavailable');
    }
    const obj = requirePlainObject(rawInput, 'Group send input');
    const groupId = requireNonEmptyString(obj.groupId, 'Group ID');
    const text = requireNonEmptyString(obj.text, 'Message text');
    let mentions: string[] | undefined;
    if (obj.mentions !== undefined) {
      if (!Array.isArray(obj.mentions)) {
        throw new GroupChatError('mentions must be an array.', 'validation');
      }
      mentions = obj.mentions.map((m, i) => requireNonEmptyString(m, `Mention #${i + 1}`));
    }
    const quoteMessageId = optionalNullableString(obj.quoteMessageId, 'Quote message ID');
    const clientRequestId = optionalString(obj.clientRequestId, 'Client request ID');
    const input: GroupChatSendInput = {
      groupId,
      text,
      ...(mentions !== undefined ? { mentions } : {}),
      ...(quoteMessageId !== undefined ? { quoteMessageId } : {}),
      ...(clientRequestId !== undefined ? { clientRequestId } : {})
    };
    return groupChatEngine.send(input);
  });
  handleTrustedIpc('groupChat:cancel', (_event, groupId: string) => {
    if (!groupChatEngine) {
      return false;
    }
    const cleanId = requireNonEmptyString(groupId, 'Group ID');
    return groupChatEngine.cancel(cleanId);
  });
  handleTrustedIpc('groupChat:savePng', async (_event, rawInput: unknown) => {
    if (!groupChatEngine) {
      throw new GroupChatError('Group Chat is not ready.', 'unavailable');
    }
    const obj = requirePlainObject(rawInput, 'Save PNG input');
    const groupId = requireNonEmptyString(obj.groupId, 'Group ID');
    const dataUrl = requireNonEmptyString(obj.dataUrl, 'PNG data URL');
    if (dataUrl.length > MAX_PNG_DATA_URL_CHARS) {
      throw new GroupChatError('PNG export payload exceeds size limit.', 'validation');
    }
    const pngBytes = parseAndValidatePngDataUrl(dataUrl);
    const group = groupChatEngine.get(groupId);
    const safeSlug = (group?.name || groupId)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'group-chat';
    const res = await dialog.showSaveDialog(mainWindow ?? undefined!, {
      title: 'Export Group Chat Card',
      defaultPath: `${safeSlug}-${new Date().toISOString().slice(0, 10)}.png`,
      filters: [{ name: 'PNG Image', extensions: ['png'] }]
    });
    if (res.canceled || !res.filePath) {
      return { canceled: true };
    }
    fs.writeFileSync(res.filePath, pngBytes);
    return { canceled: false, filePath: res.filePath, bytes: pngBytes.length };
  });

  // Mobile Companion PWA Relay (LAN/Tailscale + Self-Hosted Worker)
  handleTrustedIpc('mobileRelay:status', () => {
    if (!database || !vault || !mobileRelayService) {
      throw new MobileRelayError('Mobile relay is not ready.', 'unavailable');
    }
    return mobileRelayService.getStatus();
  });
  handleTrustedIpc('mobileRelay:interfaces', () => {
    if (!database || !vault || !mobileRelayService) {
      throw new MobileRelayError('Mobile relay is not ready.', 'unavailable');
    }
    return mobileRelayService.listInterfaces();
  });
  handleTrustedIpc('mobileRelay:configure', (_event, rawPatch: unknown) => {
    if (!database || !vault || !mobileRelayService) {
      throw new MobileRelayError('Mobile relay is not ready.', 'unavailable');
    }
    const obj = requirePlainObject(rawPatch, 'Mobile relay configuration');
    const patch: MobileRelayConfigPatch = {};
    if (obj.enabled !== undefined) {
      if (typeof obj.enabled !== 'boolean') {
        throw new MobileRelayError('enabled must be a boolean.');
      }
      patch.enabled = obj.enabled;
    }
    if (obj.bindHost !== undefined) {
      patch.bindHost = requireString(obj.bindHost, 'Bind host');
    }
    if (obj.port !== undefined) {
      if (typeof obj.port !== 'number' || !Number.isFinite(obj.port)) {
        throw new MobileRelayError('Port must be a finite number.');
      }
      patch.port = Math.trunc(obj.port);
    }
    if (obj.workerBaseUrl !== undefined) {
      patch.workerBaseUrl = requireString(obj.workerBaseUrl, 'Worker URL');
    }
    if (obj.workerSecret !== undefined) {
      const rawSecret = requireString(obj.workerSecret, 'Worker secret').trim();
      if (rawSecret.length > 256) {
        throw new MobileRelayError('Worker secret must be 256 characters or fewer.');
      }
      if (rawSecret.length > 0 && !WORKER_SECRET_RE.test(rawSecret)) {
        throw new MobileRelayError(
          'Worker secret must contain only valid WebSocket subprotocol token characters.'
        );
      }
      patch.workerSecret = rawSecret;
    }
    return mobileRelayService.configure(patch);
  });
  handleTrustedIpc('mobileRelay:start', () => {
    if (!database || !vault || !mobileRelayService) {
      throw new MobileRelayError('Mobile relay is not ready.', 'unavailable');
    }
    return mobileRelayService.start();
  });
  handleTrustedIpc('mobileRelay:stop', () => {
    if (!database || !vault || !mobileRelayService) {
      throw new MobileRelayError('Mobile relay is not ready.', 'unavailable');
    }
    return mobileRelayService.stop();
  });
  handleTrustedIpc('mobileRelay:pair', (_event, rawInput: unknown) => {
    if (!database || !vault || !mobileRelayService) {
      throw new MobileRelayError('Mobile relay is not ready.', 'unavailable');
    }
    const obj = requirePlainObject(rawInput, 'Pair input');
    const label = requireNonEmptyString(obj.label, 'Device label');
    const mode = requireOneOf(obj.mode, ['lan', 'worker'] as const, 'Pairing mode') as RelayPairingMode;
    return mobileRelayService.pair({ label, mode });
  });
  handleTrustedIpc('mobileRelay:listPairings', () => {
    if (!database || !vault || !mobileRelayService) {
      throw new MobileRelayError('Mobile relay is not ready.', 'unavailable');
    }
    return mobileRelayService.listPairings();
  });
  handleTrustedIpc('mobileRelay:revoke', (_event, rawInput: unknown) => {
    if (!database || !vault || !mobileRelayService) {
      throw new MobileRelayError('Mobile relay is not ready.', 'unavailable');
    }
    const obj = requirePlainObject(rawInput, 'Revoke input');
    const pairingId = requireNonEmptyString(obj.pairingId, 'Pairing ID');
    return mobileRelayService.revoke(pairingId);
  });
  handleTrustedIpc('mobileRelay:testWorker', (_event, rawInput: unknown) => {
    if (!database || !vault || !mobileRelayService) {
      throw new MobileRelayError('Mobile relay is not ready.', 'unavailable');
    }
    const obj = requirePlainObject(rawInput, 'Worker test input');
    const url = requireNonEmptyString(obj.url, 'Worker URL');
    return mobileRelayService.testWorker(url);
  });

  // Encrypted backup export / import (OS file dialogs always required; no renderer path bypass)
  handleTrustedIpc(
    'backup:export',
    async (_event, opts: { password: string }) => {
      if (!database || !vault) {
        throw new Error('Storage is not ready.');
      }
      const obj = requirePlainObject(opts, 'Backup export options');
      const password = requireNonEmptyString(obj.password, 'Backup password');
      const res = await dialog.showSaveDialog(mainWindow ?? undefined!, {
        title: 'Export Encrypted Backup',
        defaultPath: `rj-musmul-backup-${new Date().toISOString().slice(0, 10)}.rjmmbak`,
        filters: [{ name: 'RJ Musmul Backup', extensions: ['rjmmbak', 'json'] }]
      });
      if (res.canceled || !res.filePath) {
        return { canceled: true };
      }
      const targetPath = res.filePath;
      const payload = await exportBackupFromDb(database, vault, resolveAppVersion());
      const encrypted = encryptBackup(payload, password);
      fs.writeFileSync(targetPath, encrypted, { encoding: 'utf8', mode: 0o600 });
      return {
        canceled: false,
        filePath: targetPath,
        counts: {
          accounts: payload.accounts.length,
          folders: payload.folders.length,
          projects: payload.projects.length,
          networkProfiles: payload.networkProfiles.length
        }
      };
    }
  );

  handleTrustedIpc(
    'backup:import',
    async (_event, opts: { password: string }) => {
      if (!database || !vault) {
        throw new Error('Storage is not ready.');
      }
      const obj = requirePlainObject(opts, 'Backup import options');
      const password = requireNonEmptyString(obj.password, 'Backup password');
      const res = await dialog.showOpenDialog(mainWindow ?? undefined!, {
        title: 'Import Encrypted Backup',
        properties: ['openFile'],
        filters: [{ name: 'RJ Musmul Backup', extensions: ['rjmmbak', 'json'] }]
      });
      if (res.canceled || !res.filePaths[0]) {
        return { canceled: true };
      }
      const sourcePath = res.filePaths[0];
      const stat = fs.statSync(sourcePath);
      if (!stat.isFile()) {
        throw new Error('Selected backup path is not a regular file.');
      }
      if (stat.size > MAX_BACKUP_IMPORT_BYTES) {
        throw new Error('Backup file exceeds the 16 MiB size limit.');
      }
      const rawJson = fs.readFileSync(sourcePath, 'utf8');
      const payload = decryptBackup(rawJson, password);

      await mobileRelayService?.stop();
      await stopWorkforceServices();
      accountLeases?.abortAll('backup-import');
      gatewayManager?.disposeAll();
      deckManager?.disposeAll();
      let counts: { accounts: number; folders: number; projects: number; networkProfiles: number };
      try {
        if (hybridRouter) {
          await hybridRouter.disconnectScope(GLOBAL_SCOPE_ID);
          for (const scopeId of Object.keys(hybridRouter.listAccountStatuses())) {
            await hybridRouter.disconnectScope(scopeId);
          }
        }
        lastReportedUrls.clear();
        radarTracker?.clear();
        decisionInbox?.clearLog();

        counts = await importBackupToDb(database, vault, payload);
        clearLastGlobalProfileOnBackupImport(autoConnectStore);
      } finally {
        await initWorkforceServices();
        applyGlobalHotkey(getSetting('global_hotkey', 'ctrl+alt+v'));
        emitDeckChanged('backup-imported');
      }
      return { canceled: false, filePath: sourcePath, counts };
    }
  );

  handleTrustedIpc('window:minimize', () => {
    mainWindow?.minimize();
  });
  handleTrustedIpc('window:maximizeOrRestore', () => {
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
  handleTrustedIpc('window:close', () => {
    mainWindow?.close();
  });

  handleTrustedIpc('shell:openExternal', async (_event, url: string) => {
    const targetUrl = requireNonEmptyString(url, 'External URL');
    if (!isAllowedExternalUrl(targetUrl)) {
      return false;
    }
    await shell.openExternal(targetUrl);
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
    icon: resolveIconPath({
      baseDir: __dirname,
      resourcesPath: process.resourcesPath
    }),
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
  win.webContents.on('did-start-navigation', (_event, url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace && url.startsWith(`${APP_PROTOCOL_SCHEME}://${APP_PROTOCOL_HOST}/`)) {
      lastOverlaySeq = 0;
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

  win.on('close', (event) => {
    if (
      !isQuitting &&
      !quitRequested &&
      process.env.RJ_MUSMUL_HEADLESS_SMOKE !== '1' &&
      isCloseToTrayEnabled()
    ) {
      if (!tray) {
        initTray();
      }
      if (Boolean(tray)) {
        event.preventDefault();
        hideToTray();
      }
    }
  });

  win.on('closed', () => {
    boundsController?.setHost(null);
    mainWindow = null;
    if (!isQuitting) {
      gatewayManager?.disposeAll();
      deckManager?.disposeAll();
      app.quit();
    }
  });

  void win.loadURL(`${APP_PROTOCOL_SCHEME}://${APP_PROTOCOL_HOST}/index.html`);
  return win;
}

app.setAppUserModelId(APP_USER_MODEL_ID);

// Unify Electron userData/sessionData under %LOCALAPPDATA%\.rjmusmul:
// - RJ_MUSMUL_DATA_DIR override -> <override>\user-data (isolated smoke/CDP runs)
// - Packaged -> %LOCALAPPDATA%\.rjmusmul\electron-session (one-time migration from legacy %APPDATA%\@rj-musmul\electron)
// - Dev -> %LOCALAPPDATA%\.rjmusmul\dev + electron-session-dev (isolates DPAPI os_crypt & vault.json from packaged builds)
const hasExplicitUserDataArg = process.argv.some(
  (arg) => arg === '--user-data-dir' || arg.startsWith('--user-data-dir=')
);
const initialAppDataDir = app.getPath('appData');
appDataLayout = resolveAppDataLayout({
  isPackaged: app.isPackaged,
  env: process.env,
  fallbackBaseDir: initialAppDataDir,
  appDataDir: initialAppDataDir,
  hasExplicitUserDataArg
});
if (appDataLayout.shouldApplyUserDataPath) {
  fs.mkdirSync(appDataLayout.userDataDir, { recursive: true });
  if (appDataLayout.legacyUserDataDir) {
    legacyMigrationResult = migrateLegacyUserDataIfNeeded({
      legacyDir: appDataLayout.legacyUserDataDir,
      targetDir: appDataLayout.userDataDir
    });
  }
  app.setPath('userData', appDataLayout.userDataDir);
  app.setPath('sessionData', appDataLayout.sessionDataDir);
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  dailyLogger = new DailyLogger({ logsDir: resolveLogsDir(appDataLayout.dataDir) });
  dailyLogger.init();
  dailyLogger.log(
    'app:startup',
    `version=${resolveAppVersion()} mode=${appDataLayout.mode} platform=${process.platform} dataDir=${appDataLayout.dataDir} userData=${app.getPath('userData')} logsDir=${dailyLogger.logsDir}`
  );
  if (legacyMigrationResult && (legacyMigrationResult.migrated || legacyMigrationResult.error)) {
    dailyLogger.log(
      'session:migrate',
      `reason=${legacyMigrationResult.reason} copied=${legacyMigrationResult.copiedEntries} skipped=${legacyMigrationResult.skippedEntries.length}`,
      legacyMigrationResult.error
    );
  }

  process.on('uncaughtException', (err) => {
    dailyLogger?.log('process', 'uncaughtException', err);
    console.error('[process] uncaughtException', err);
  });
  process.on('unhandledRejection', (reason) => {
    dailyLogger?.log('process', 'unhandledRejection', reason);
    console.error('[process] unhandledRejection', reason);
  });

  app.on('second-instance', () => {
    showFromTray();
  });

app.whenReady().then(async () => {
  try {
    await initStorage();
  } catch (err) {
    const initialErrMsg = String((err as Error)?.message ?? err);
    const recoverDir = resolveDataDir();
    const recoverDbPath = path.join(recoverDir, 'store.sqlite3');
    const recoverBackupDir = path.join(recoverDir, 'backups');
    let recovered = false;

    if (process.env.RJ_MUSMUL_HEADLESS_SMOKE !== '1') {
      try {
        const sqlite = loadNodeSqlite();
        const candidate = recoverDatabaseFromLatestBackup(sqlite, recoverDbPath, recoverBackupDir, {
          dryRun: true
        });
        if (!candidate.available) {
          dialog.showMessageBoxSync({
            type: 'error',
            title: 'RJ Musmul',
            message: 'Failed to open local storage.',
            detail: `${initialErrMsg}\n\nNo valid backup was found in ${recoverBackupDir}.`,
            buttons: ['Exit']
          });
        } else {
          const choice = dialog.showMessageBoxSync({
            type: 'error',
            title: 'RJ Musmul',
            message: 'Failed to open local storage.',
            detail: `${initialErrMsg}\n\nA verified backup is available (${path.basename(candidate.backupPath)}). Restore it while preserving the damaged database file?`,
            buttons: ['Restore Latest Backup', 'Exit'],
            defaultId: 1,
            cancelId: 1
          });
          if (choice === 0) {
            const outcome = recoverDatabaseFromLatestBackup(sqlite, recoverDbPath, recoverBackupDir);
            if (outcome.restored) {
              await initStorage();
              recovered = true;
              dialog.showMessageBoxSync({
                type: 'info',
                title: 'RJ Musmul',
                message: 'Local storage restored from backup.',
                detail: `Restored ${path.basename(outcome.backupPath)}. Previous file preserved at ${path.basename(outcome.keptPath)}.`,
                buttons: ['Continue']
              });
            }
          }
        }
      } catch (recoveryErr) {
        dialog.showMessageBoxSync({
          type: 'error',
          title: 'RJ Musmul',
          message: 'Failed to restore local storage from backup.',
          detail: String((recoveryErr as Error)?.message ?? recoveryErr),
          buttons: ['Exit']
        });
      }
    }

    if (!recovered) {
      dailyLogger?.log('storage:init', `failed: ${initialErrMsg}`);
      if (process.env.RJ_MUSMUL_HEADLESS_SMOKE === '1') {
        console.error(`[storage:init] failed: ${initialErrMsg}`);
      }
      app.exit(1);
      return;
    }
  }

  // Wait for orphan sidecar reaping and stale config cleanup before accepting network IPC.
  await cleanupOrphanSidecars(runtimeDirPath);
  orphanCleanupComplete = true;

  const pinnedWireproxySha = getPinnedSidecarExeSha256('wireproxy');
  const pinnedXraySha = getPinnedSidecarExeSha256('xray');
  sidecarManager = new SidecarManager({
    runtimeDir: runtimeDirPath,
    localToolsDir: localToolsDirPath,
    extraResourcesDir: getExtraResourcesDir(),
    expectedSha256ByKind: {
      ...(pinnedWireproxySha ? { wireproxy: pinnedWireproxySha } : {}),
      ...(pinnedXraySha ? { xray: pinnedXraySha } : {})
    }
  });

  hybridRouter = new HybridNetworkRouter({
    sidecars: sidecarManager,
    prober: createIpProber()
  });

  hybridRouter.onStatusChange((status) => {
    dailyLogger?.log(
      'router',
      `${status.scopeId} -> ${status.phase} (${status.kind}: ${status.label})${status.exitIp ? ` exitIp=${status.exitIp}` : ''}`,
      status.error || undefined
    );
    if (status.scopeId === GLOBAL_SCOPE_ID && status.phase !== 'connected' && database) {
      const ids = globalVpnAccountIds();
      deckManager?.markScopeViewsNeedReload(ids);
      gatewayManager?.closeAccounts(ids);
    } else if (
      status.scopeId !== GLOBAL_SCOPE_ID &&
      status.phase !== 'connected' &&
      status.kind !== 'direct'
    ) {
      deckManager?.markScopeViewsNeedReload([status.scopeId]);
      gatewayManager?.closeAccounts([status.scopeId]);
    }
    rebuildTrayMenu();
    syncActiveAccountViewport();
    studioCoordinator?.onAccountChanged();
    taskService?.onAccount();
    if (status.phase === 'connected') {
      employeeService?.tick();
    }
    emitToRenderer('rjmm:routeStatus', {
      status,
      hud: hybridRouter?.getHudSummary() ?? null
    });
  });

  registerAppProtocol(
    resolveFrontendDir({
      baseDir: __dirname,
      isPackaged: app.isPackaged,
      appPath: app.getAppPath()
    })
  );
  registerIpcHandlers();
  mainWindow = createMainWindow();
  initTray();

  radarTracker = new RadarTracker();
  decisionInbox = new DecisionInbox();
  sideChatTracker = new NewSideChatTracker();
  if (database) {
    organizeStore = new OrganizeStore(database);
    autoApproveStore = new AutoApproveStore(database);
    decisionInbox.setLog(autoApproveStore.listLogs());
  }

  applyGlobalHotkey(getSetting('global_hotkey', 'ctrl+alt+v'));

  downloadFinalizer = new DownloadFinalizer();
  boundsController = new DeckBoundsController({
    titlebarHeight: TITLEBAR_HEIGHT,
    railWidth: ICON_RAIL_WIDTH,
    sidebarWidth: 260,
    toolbarHeight: 42,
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

  accountLeases = new AccountLeaseCoordinator();
  deckManager = new DeckManager({
    bounds: boundsController,
    downloads: downloadFinalizer,
    downloadDir: resolveDeckDownloadDir(() => app.getPath('downloads'), dataDirPath),
    leases: accountLeases,
    maxActiveViews: MAX_ACTIVE_VIEWS,
    getMediaPermissions: readMediaPermissionsFromDb,
    onPrepareSession: async (accountId, sess) => {
      if (!hybridRouter) {
        return;
      }
      await hybridRouter.registerAccountSessionLocked(accountId, sess, () =>
        readAccountRouteMode(accountId)
      );
    },
    onOpenExternal: (url) => {
      if (isAllowedExternalUrl(url)) {
        void shell.openExternal(url);
      }
    },
    onSwitchSignal: (target) => {
      if (!database || !deckManager) {
        return;
      }
      const rows = database
        .prepare(
          'SELECT id, name, partition_key, folder_id, email, email_autofill, sleeping, pinned, route_mode, route_profile_id, isolation_json, last_url, last_active_at, weekly_used_pct, additional_millions FROM accounts ORDER BY pinned DESC, created_at ASC'
        )
        .all() as AccountDbRow[];
      if (rows.length === 0) {
        return;
      }
      let nextRow: AccountDbRow | undefined;
      if (target === 'next' || target === 'prev') {
        const activeId = deckManager.getActiveAccountId();
        const curIdx = activeId ? rows.findIndex((r) => r.id === activeId) : -1;
        if (curIdx === -1) {
          nextRow = target === 'next' ? rows[0] : rows[rows.length - 1];
        } else {
          const delta = target === 'next' ? 1 : -1;
          nextRow = rows[(curIdx + delta + rows.length) % rows.length];
        }
      } else if (/^[1-9]$/.test(target)) {
        nextRow = rows[Number(target) - 1];
      }
      if (!nextRow) {
        return;
      }
      if (nextRow.sleeping) {
        deckManager.activateAccount(buildDeckRecord(nextRow), {
          routeOpen: isRowRouteOpen(nextRow),
          wake: false
        });
      } else {
        const nowSecs = Math.floor(Date.now() / 1000);
        database
          .prepare('UPDATE accounts SET last_active_at=?, updated_at=? WHERE id=?')
          .run(nowSecs, nowSecs, nextRow.id);
        const updatedRow = { ...nextRow, last_active_at: nowSecs };
        deckManager.activateAccount(buildDeckRecord(updatedRow), {
          routeOpen: isRowRouteOpen(updatedRow),
          wake: true
        });
        radarTracker?.markViewed(nextRow.id, nowSecs);
      }
      emitDeckChanged('switch-signal');
    },
    onActiveCountChange: () => {
      emitDeckChanged('active-count');
    },
    onUrlChange: (accountId, url) => {
      if (!isPersistableAccountUrl(url)) {
        return;
      }
      if (lastReportedUrls.get(accountId) === url) {
        return;
      }
      lastReportedUrls.set(accountId, url);
      if (database) {
        database
          .prepare('UPDATE accounts SET last_url=?, updated_at=? WHERE id=?')
          .run(url, Math.floor(Date.now() / 1000), accountId);
      }
      emitDeckChanged('url-change');
    },
    onNavigationChange: () => {
      emitDeckChanged('navigation');
    },
    onLoadFailed: () => {
      emitDeckChanged('load-failed');
    },
    onLoadRecovered: () => {
      emitDeckChanged('load-recovered');
    },
    onRenderProcessGone: (accountId) => {
      if (database) {
        database
          .prepare('UPDATE accounts SET sleeping=1, updated_at=? WHERE id=?')
          .run(Math.floor(Date.now() / 1000), accountId);
      }
      emitDeckChanged('render-process-gone');
    },
    canGrantMusePagePermission: (accountId) => {
      if (!database) {
        return false;
      }
      const row = database
        .prepare('SELECT id, sleeping, route_mode FROM accounts WHERE id=?')
        .get(accountId) as { id: string; sleeping: number; route_mode: string } | undefined;
      if (!row || row.sleeping) {
        return false;
      }
      const mode = (VALID_ROUTE_MODES.has(row.route_mode)
        ? row.route_mode
        : 'global_vpn') as AccountRouteMode;
      return Boolean(hybridRouter?.isAccountRouteOpen(accountId, mode));
    },
    onRadarSignal: (accountId, signal) => {
      if (!radarTracker) {
        return;
      }
      const nowSecs = Math.floor(Date.now() / 1000);
      const isActive = deckManager?.getActiveAccountId() === accountId;
      radarTracker.apply(accountId, signal, nowSecs, { active: isActive });
      if (signal.kind === 'usage' && database) {
        const usage = radarTracker.usage(accountId);
        database
          .prepare(
            'UPDATE accounts SET weekly_used_pct=?, additional_millions=?, updated_at=? WHERE id=?'
          )
          .run(usage.weeklyUsedPct, usage.additionalMillions, nowSecs, accountId);
        if (usageTracker && typeof usage.weeklyUsedPct === 'number') {
          try {
            const accRow = database
              .prepare('SELECT name FROM accounts WHERE id=?')
              .get(accountId) as { name?: string } | undefined;
            usageTracker.recordMuseQuota(
              accountId,
              accRow?.name || accountId,
              usage.weeklyUsedPct
            );
          } catch {
            // Keep live radar telemetry resilient to transient usage DB errors.
          }
        }
      }
      emitDeckChanged('radar');
    },
    onApproveSignal: (accountId, signal, currentUrl) => {
      if (!decisionInbox || !autoApproveStore || !database) {
        return;
      }
      const row = database
        .prepare('SELECT id, sleeping, route_mode FROM accounts WHERE id=?')
        .get(accountId) as { id: string; sleeping: number; route_mode: string } | undefined;
      const mode = (row && VALID_ROUTE_MODES.has(row.route_mode)
        ? row.route_mode
        : 'global_vpn') as AccountRouteMode;
      const gatesOpen = Boolean(
        row && !row.sleeping && hybridRouter?.isAccountRouteOpen(accountId, mode)
      );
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
      emitDeckChanged('approve-signal');
    },
    onViewClosed: (accountId) => {
      radarTracker?.forget(accountId);
      decisionInbox?.forgetAccount(accountId);
      emitDeckChanged('view-closed');
    },
    onLeaseChange: () => {
      emitDeckChanged('lease-changed');
    }
  });

  gatewayManager = new GatewayChannelManager({
    getSession: (accountId) => {
      if (!deckManager) {
        throw new Error('Deck is not ready.');
      }
      return deckManager.getSessionForAccount(accountId);
    },
    prepareSession: async (accountId, sess) => {
      if (!hybridRouter) {
        return;
      }
      await hybridRouter.registerAccountSessionLocked(accountId, sess, () =>
        readAccountRouteMode(accountId)
      );
    },
    isRouteOpen: (accountId) => {
      const row = database
        ?.prepare('SELECT id, route_mode FROM accounts WHERE id=?')
        .get(accountId) as Pick<AccountDbRow, 'id' | 'route_mode'> | undefined;
      return row ? isRowRouteOpen(row) : false;
    },
    isDirectAllowed: (accountId) => {
      const row = database
        ?.prepare('SELECT route_mode FROM accounts WHERE id=?')
        .get(accountId) as { route_mode?: string } | undefined;
      return row?.route_mode === 'direct';
    }
  });

  await initWorkforceServices();
  startBackgroundTimers();

  if (
    process.env.RJ_MUSMUL_HEADLESS_SMOKE !== '1' &&
    getSetting(AUTO_CONNECT_ROUTE_KEY, '0') === '1'
  ) {
    const lastId = getSetting(LAST_GLOBAL_PROFILE_ID_KEY, '').trim();
    if (lastId && hasNetworkProfile(lastId)) {
      void autoConnectSavedGlobalRoute(lastId);
    }
  }
});

app.on('before-quit', (event) => {
  if (isQuitting) {
    return;
  }
  event.preventDefault();
  isQuitting = true;
  quitRequested = true;
  dailyLogger?.log('app:teardown', 'starting bounded teardown');
  destroyTray();
  if (healthTimer) {
    clearInterval(healthTimer);
    healthTimer = null;
  }
  if (autoSleepTimer) {
    clearInterval(autoSleepTimer);
    autoSleepTimer = null;
  }
  if (sideChatTimer) {
    clearInterval(sideChatTimer);
    sideChatTimer = null;
  }
  globalShortcut.unregisterAll();
  sideChatTracker?.cancel();
  radarTracker?.clear();
  organizeStore = null;
  autoApproveStore = null;
  decisionInbox = null;
  sideChatTracker = null;

  const router = hybridRouter;
  hybridRouter = null;
  void (async () => {
    const results = await runBoundedTeardown(
      [
        {
          name: 'stopWorkforceServices',
          run: () => stopWorkforceServices({ fast: true })
        },
        {
          name: 'disposeViewsAndGateways',
          run: () => {
            accountLeases?.abortAll('app-quit');
            gatewayManager?.disposeAll();
            deckManager?.disposeAll();
            boundsController?.detachAll();
          }
        },
        {
          name: 'routerShutdown',
          run: async () => {
            if (router) {
              await router.shutdown();
            }
          }
        },
        {
          name: 'closeDatabase',
          run: () => {
            const dbToClose = database;
            database = null;
            if (dbToClose) {
              dbToClose.close();
            }
          }
        }
      ],
      2500,
      3800
    );
    for (const res of results) {
      if (!res.ok) {
        const msg = `${res.timedOut ? 'timed out' : 'failed'} (${res.durationMs}ms): ${res.error ?? 'unknown error'}`;
        console.error(`[teardown:${res.name}] ${msg}`);
        dailyLogger?.log(`teardown:${res.name}`, msg);
      }
    }
    dailyLogger?.log('app:teardown', `complete (${results.length} step(s))`);
    for (const win of BrowserWindow.getAllWindows()) {
      try {
        if (!win.isDestroyed()) {
          win.destroy();
        }
      } catch {
        // Ignore already-destroyed window errors during final exit.
      }
    }
    app.quit();
  })();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !shouldKeepAliveInTray()) {
    app.quit();
  }
});
}

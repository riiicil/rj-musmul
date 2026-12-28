import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  protocol,
  safeStorage,
  shell
} from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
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
import { runBoundedTeardown } from './lifecycle/teardown';
import {
  AutoApproveStore,
  DecisionInbox,
  type AutoApproveConfig,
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
  requireNonEmptyString,
  requireOneOf,
  requirePlainObject,
  requireString,
  type SqliteDatabase
} from './storage/db';
import {
  resolveExtraResourcesDir,
  resolveFrontendDir,
  resolveIconPath
} from './paths';
import { AsyncVault } from './storage/vault';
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
let registeredHotkey = 'ctrl+alt+v';
let orphanCleanupComplete = false;
let workforceReady = false;
let isQuitting = false;
let healthTimer: ReturnType<typeof setInterval> | null = null;
let autoSleepTimer: ReturnType<typeof setInterval> | null = null;
let sideChatTimer: ReturnType<typeof setInterval> | null = null;
const lastReportedUrls = new Map<string, string>();
let xrayInstallPromise: Promise<{ version: string; exe: string; sha256: string; source: 'local' }> | null =
  null;

function resolveDataDir(): string {
  const override = (process.env.RJ_MUSMUL_DATA_DIR || '').trim();
  if (override) {
    return path.resolve(override);
  }
  const base = process.env.LOCALAPPDATA || app.getPath('userData');
  return path.join(base, '.rjmusmul');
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
    }
  });
}

function syncActiveAccountViewport(): void {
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
        sc.deleteJob(jobId);
      } catch {
        // Ignore cleanup failures for already-removed or still-active jobs.
      }
    },
    emit: (type, payload) => emitWorkforceChanged(type, payload),
    notify: (n) => emitWorkforceChanged('notify', n),
    log: (level, scope, msg, data) => {
      if (level === 'error') {
        console.error(`[workforce:${scope}] ${msg}`, data ?? '');
      }
    }
  });
  void sc.init().catch((err) => {
    console.error('[studio:init] failed', err);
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

function toggleWindowFromHotkey(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  if (mainWindow.isVisible() && mainWindow.isFocused()) {
    mainWindow.minimize();
  } else {
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.show();
    mainWindow.focus();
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
    dbSchemaVersion: database ? readSchemaVersion(database) : 0,
    dbMode: database ? 'WAL' : 'offline',
    vault: vault
      ? vault.status()
      : { level: 'plain' as const, backend: 'unavailable', unreadable: 0, entryCount: 0 },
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

  return {
    accounts,
    activeAccountId: activeId,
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
    studioSoundEnabled: getSetting(STUDIO_SOUND_ENABLED_KEY, '0') === '1',
    lastGlobalProfileId: lastGlobalProfileId || null,
    defaultIsolation: getDefaultIsolation(),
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
        if (!fs.existsSync(resolvedFile) || !fs.statSync(resolvedFile).isFile()) {
          return new Response('Not Found', { status: 404 });
        }
        const body = fs.readFileSync(resolvedFile);
        return new Response(body, {
          status: 200,
          headers: {
            'Content-Type': mediaMime,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff'
          }
        });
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
          'X-Content-Type-Options': 'nosniff'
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

function registerIpcHandlers(): void {
  ipcMain.handle('app:getVersion', () => resolveAppVersion());
  ipcMain.handle('app:getPlatform', () => process.platform);
  ipcMain.handle('app:getStatus', () => buildAppStatus());

  ipcMain.handle('deck:setOverlayOpen', (_event, open: boolean, seq?: number) => {
    if (typeof seq === 'number' && Number.isFinite(seq)) {
      if (seq < lastOverlaySeq) {
        return overlayOpen;
      }
      lastOverlaySeq = seq;
    }
    overlayOpen = Boolean(open);
    boundsController?.setOverlayOpen(overlayOpen);
    return overlayOpen;
  });

  ipcMain.handle('deck:setRoute', (_event, route: string) => {
    boundsController?.setRoute(route);
    return route;
  });

  ipcMain.handle('deck:setInsets', (_event, insets: Partial<StageInsets>) => {
    if (insets && typeof insets === 'object') {
      boundsController?.setInsets(insets);
    }
    return boundsController?.getState().insets ?? null;
  });

  ipcMain.handle('deck:getSnapshot', () => buildDeckSnapshot());

  // Accounts
  ipcMain.handle(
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

  ipcMain.handle(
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

  ipcMain.handle('account:delete', async (_event, accountId: string) => {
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
    lastReportedUrls.delete(id);
    radarTracker?.forget(id);
    decisionInbox?.forgetAccount(id);
    emitDeckChanged('account-deleted');
    return buildDeckSnapshot();
  });

  ipcMain.handle(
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

  ipcMain.handle('account:sleep', (_event, accountId: string) => {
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

  ipcMain.handle(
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

  ipcMain.handle(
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
  ipcMain.handle('organize:createFolder', (_event, name: string) => {
    if (!organizeStore) {
      throw new Error('Storage is not ready.');
    }
    const folder = organizeStore.createFolder(name);
    emitDeckChanged('folder-created');
    return folder;
  });
  ipcMain.handle('organize:renameFolder', (_event, id: string, name: string) => {
    if (!organizeStore) {
      throw new Error('Storage is not ready.');
    }
    const cleanId = requireNonEmptyString(id, 'Folder ID');
    const cleanFolderName = requireNonEmptyString(name, 'Folder name');
    const folder = organizeStore.renameFolder(cleanId, cleanFolderName);
    emitDeckChanged('folder-renamed');
    return folder;
  });
  ipcMain.handle('organize:setFolderCollapsed', (_event, id: string, collapsed: boolean) => {
    organizeStore?.setFolderCollapsed(id, collapsed);
    emitDeckChanged('folder-collapsed');
  });
  ipcMain.handle('organize:deleteFolder', (_event, id: string) => {
    organizeStore?.deleteFolder(id);
    emitDeckChanged('folder-deleted');
  });

  ipcMain.handle('organize:createProject', (_event, name: string) => {
    if (!organizeStore) {
      throw new Error('Storage is not ready.');
    }
    const project = organizeStore.createProject(name);
    emitDeckChanged('project-created');
    return project;
  });
  ipcMain.handle('organize:renameProject', (_event, id: string, name: string) => {
    if (!organizeStore) {
      throw new Error('Storage is not ready.');
    }
    const cleanId = requireNonEmptyString(id, 'Project ID');
    const cleanProjectName = requireNonEmptyString(name, 'Project name');
    organizeStore.renameProject(cleanId, cleanProjectName);
    emitDeckChanged('project-renamed');
  });
  ipcMain.handle('organize:setProjectCollapsed', (_event, id: string, collapsed: boolean) => {
    organizeStore?.setProjectCollapsed(id, collapsed);
    emitDeckChanged('project-collapsed');
  });
  ipcMain.handle('organize:deleteProject', (_event, id: string) => {
    organizeStore?.deleteProject(id);
    emitDeckChanged('project-deleted');
  });

  ipcMain.handle(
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
      const saved = organizeStore.saveChat(input);
      emitDeckChanged('chat-saved');
      return saved;
    }
  );
  ipcMain.handle(
    'organize:updateChat',
    (
      _event,
      chatId: string,
      patch: { title?: string; url?: string; accountId?: string; tags?: string[]; status?: string }
    ) => {
      if (!organizeStore) {
        throw new Error('Storage is not ready.');
      }
      const updated = organizeStore.updateChat(chatId, patch);
      emitDeckChanged('chat-updated');
      return updated;
    }
  );
  ipcMain.handle('organize:deleteChat', (_event, chatId: string) => {
    organizeStore?.deleteChat(chatId);
    emitDeckChanged('chat-deleted');
  });
  ipcMain.handle('organize:addDecision', (_event, projectId: string, text: string) => {
    if (!organizeStore) {
      throw new Error('Storage is not ready.');
    }
    const note = organizeStore.addDecision(projectId, text);
    emitDeckChanged('decision-added');
    return note;
  });
  ipcMain.handle('organize:updateDecision', (_event, noteId: string, text: string) => {
    if (!organizeStore) {
      throw new Error('Storage is not ready.');
    }
    const note = organizeStore.updateDecision(noteId, text);
    emitDeckChanged('decision-updated');
    return note;
  });
  ipcMain.handle('organize:deleteDecision', (_event, noteId: string) => {
    organizeStore?.deleteDecision(noteId);
    emitDeckChanged('decision-deleted');
  });
  ipcMain.handle(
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
  ipcMain.handle('organize:cancelNewSideChat', () => {
    sideChatTracker?.cancel();
    emitDeckChanged('side-chat-cancelled');
  });

  // Auto-approve & Decision Inbox
  ipcMain.handle('autoApprove:getConfig', (_event, accountId: string) => {
    if (!autoApproveStore) {
      throw new Error('Storage is not ready.');
    }
    return autoApproveStore.getConfig(accountId);
  });
  ipcMain.handle(
    'autoApprove:saveConfig',
    (_event, accountId: string, config: AutoApproveConfig) => {
      if (!autoApproveStore || !decisionInbox || !database) {
        throw new Error('Storage is not ready.');
      }
      const saved = autoApproveStore.saveConfig(accountId, config);
      deckManager?.updateAutoApprove(accountId, saved.enabled);
      const row = database
        .prepare('SELECT id, sleeping, route_mode FROM accounts WHERE id=?')
        .get(accountId) as { id: string; sleeping: number; route_mode: string } | undefined;
      const mode = (row && VALID_ROUTE_MODES.has(row.route_mode)
        ? row.route_mode
        : 'global_vpn') as AccountRouteMode;
      const gatesOpen = Boolean(
        row && !row.sleeping && hybridRouter?.isAccountRouteOpen(accountId, mode)
      );
      const promoted = decisionInbox.reevaluatePending(accountId, saved, gatesOpen);
      for (const item of promoted) {
        deckManager?.evalInAccount(accountId, item.script);
      }
      emitDeckChanged('auto-approve-updated');
      return saved;
    }
  );
  ipcMain.handle(
    'autoApprove:addTrust',
    (_event, accountId: string, kind: TrustKind, value: string) => {
      if (!autoApproveStore) {
        throw new Error('Storage is not ready.');
      }
      const updated = autoApproveStore.addTrust(accountId, kind, value);
      emitDeckChanged('auto-approve-trust');
      return updated;
    }
  );
  ipcMain.handle(
    'autoApprove:removeTrust',
    (_event, accountId: string, kind: TrustKind, value: string) => {
      if (!autoApproveStore) {
        throw new Error('Storage is not ready.');
      }
      const updated = autoApproveStore.removeTrust(accountId, kind, value);
      emitDeckChanged('auto-approve-trust');
      return updated;
    }
  );
  ipcMain.handle('autoApprove:dismissPending', (_event, accountId: string, fingerprint: string) => {
    const ok = decisionInbox?.dismissPending(accountId, fingerprint) ?? false;
    emitDeckChanged('pending-dismissed');
    return ok;
  });
  ipcMain.handle('autoApprove:clearLogs', () => {
    autoApproveStore?.clearLogs();
    decisionInbox?.clearLog();
    emitDeckChanged('auto-approve-logs-cleared');
  });

  // Network profiles & hybrid routing
  ipcMain.handle('network:listProfiles', () => listProfilesSafe());
  ipcMain.handle('network:getStatus', () => ({
    global: hybridRouter ? hybridRouter.getStatus(GLOBAL_SCOPE_ID) : null,
    accounts: hybridRouter ? hybridRouter.listAccountStatuses() : {},
    hud: hybridRouter ? hybridRouter.getHudSummary() : null
  }));

  ipcMain.handle(
    'network:importWireguard',
    async (_event, input: { label: string; confText: string; countryHint?: string }) => {
      if (!database || !vault) {
        throw new Error('Storage is not ready.');
      }
      const parsed = parseWireguardConf(String(input?.confText ?? ''));
      const label = cleanName(input?.label || 'WireGuard VPN');
      const id = crypto.randomUUID();
      const secretRef = `net:${id}`;
      await vault.set(secretRef, String(input.confText));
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
          input?.countryHint?.trim() || null,
          secretRef,
          hashConfig(input.confText),
          nowSecs,
          nowSecs
        );
      emitDeckChanged('profile-added');
      return listProfilesSafe();
    }
  );

  ipcMain.handle(
    'network:importXray',
    async (_event, input: { label?: string; linkText: string; countryHint?: string }) => {
      if (!database || !vault) {
        throw new Error('Storage is not ready.');
      }
      const linkText = String(input?.linkText ?? '').trim();
      const parsed = parseXrayLink(linkText);
      const label = cleanName(input?.label || parsed.name || `${parsed.protocol.toUpperCase()} Profile`);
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
          input?.countryHint?.trim() || null,
          secretRef,
          hashConfig(linkText),
          nowSecs,
          nowSecs
        );
      emitDeckChanged('profile-added');
      return listProfilesSafe();
    }
  );

  ipcMain.handle(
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
      const kind = input?.kind === 'http' ? 'http' : 'socks5';
      const host = String(input?.host ?? '').trim();
      const port = Number(input?.port ?? 0);
      if (!manualRouteValid(kind, host, port)) {
        throw new Error('Invalid proxy type, host, or port.');
      }
      if (input?.frontProxy) {
        parseFrontProxy(input.frontProxy);
      }
      const label = cleanName(input?.label || `${kind.toUpperCase()} ${host}`);
      const id = crypto.randomUUID();
      let secretRef: string | null = null;
      if (input?.username || input?.password) {
        secretRef = `net:${id}`;
        await vault.set(
          secretRef,
          JSON.stringify({
            username: input.username ?? '',
            password: input.password ?? ''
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
          input?.countryHint?.trim() || null,
          input?.frontProxy?.trim() || null,
          secretRef,
          hashConfig(`${kind}:${host}:${port}:${input?.frontProxy ?? ''}`),
          nowSecs,
          nowSecs
        );
      emitDeckChanged('profile-added');
      return listProfilesSafe();
    }
  );

  ipcMain.handle(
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
      validateSshFields(input.host, Number(input.port), input.username);
      if (!String(input.knownHostsEntry ?? '').trim()) {
        throw new Error('SSH known_hosts entry is required for host-key pinning.');
      }
      const label = cleanName(input.label || `SSH ${input.host}`);
      const id = crypto.randomUUID();
      const secretRef = `net:${id}`;
      await vault.set(
        secretRef,
        JSON.stringify({
          username: input.username.trim(),
          privateKeyPem: input.privateKeyPem?.trim() || undefined,
          knownHostsEntry: input.knownHostsEntry.trim()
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
          input.host.trim(),
          Number(input.port),
          input?.countryHint?.trim() || null,
          secretRef,
          hashConfig(`ssh:${input.host}:${input.port}:${input.username}`),
          nowSecs,
          nowSecs
        );
      emitDeckChanged('profile-added');
      return listProfilesSafe();
    }
  );

  ipcMain.handle('network:deleteProfile', async (_event, profileId: string) => {
    if (!database || !vault) {
      throw new Error('Storage is not ready.');
    }
    const row = database
      .prepare('SELECT secret_ref FROM network_profiles WHERE id=?')
      .get(profileId) as { secret_ref: string | null } | undefined;
    if (row?.secret_ref) {
      await vault.delete(row.secret_ref);
    }
    const referencing = database
      .prepare('SELECT id, route_mode FROM accounts WHERE route_profile_id=?')
      .all(profileId) as Array<{ id: string; route_mode: string }>;
    const nowSecs = Math.floor(Date.now() / 1000);
    database
      .prepare('UPDATE accounts SET route_profile_id=NULL, updated_at=? WHERE route_profile_id=?')
      .run(nowSecs, profileId);
    for (const acc of referencing) {
      if (acc.route_mode === 'account_proxy') {
        database
          .prepare("UPDATE accounts SET route_mode='global_vpn', updated_at=? WHERE id=?")
          .run(nowSecs, acc.id);
        await hybridRouter?.disconnectScope(acc.id);
        await hybridRouter?.setAccountMode(acc.id, 'global_vpn');
      }
    }
    clearLastGlobalProfileOnDelete(autoConnectStore, profileId);
    if (hybridRouter?.getStatus(GLOBAL_SCOPE_ID).profileId === profileId) {
      await hybridRouter.disconnectScope(GLOBAL_SCOPE_ID);
    }
    database.prepare('DELETE FROM network_profiles WHERE id=?').run(profileId);
    syncActiveAccountViewport();
    emitDeckChanged('profile-deleted');
    return listProfilesSafe();
  });

  ipcMain.handle('network:pickWireguardFile', async () => {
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

  ipcMain.handle('network:pickSshKeyFile', async () => {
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

  ipcMain.handle('network:installXray', async () => {
    if (!xrayInstallPromise) {
      xrayInstallPromise = installXrayBinary(localToolsDirPath).finally(() => {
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

  ipcMain.handle('network:connectGlobal', async (_event, profileId: string) => {
    if (!hybridRouter) {
      throw new Error('Network router is not ready.');
    }
    const prevProfileId = hybridRouter.getStatus(GLOBAL_SCOPE_ID).profileId ?? null;
    const spec = await resolveProfileSpec(profileId);
    if (prevProfileId && prevProfileId !== profileId) {
      gatewayManager?.closeAccounts(globalVpnAccountIds());
    }
    const status = await hybridRouter.connectGlobal(spec);
    recordGlobalConnectResult(autoConnectStore, profileId, status);
    syncActiveAccountViewport();
    emitDeckChanged('route-global');
    return status;
  });

  ipcMain.handle('network:disconnectGlobal', async () => {
    if (!hybridRouter) {
      throw new Error('Network router is not ready.');
    }
    clearLastGlobalProfileOnDisconnect(autoConnectStore);
    const status = await hybridRouter.disconnectScope(GLOBAL_SCOPE_ID);
    syncActiveAccountViewport();
    emitDeckChanged('route-global');
    return status;
  });

  ipcMain.handle(
    'network:connectAccount',
    async (_event, accountId: string, profileId: string) => {
      if (!hybridRouter || !database || !deckManager) {
        throw new Error('Network router is not ready.');
      }
      // Validate and decrypt profile before mutating DB or session route mode.
      const spec = await resolveProfileSpec(profileId);
      gatewayManager?.closeAccount(accountId);
      const sess = deckManager.getSessionForAccount(accountId);
      database
        .prepare("UPDATE accounts SET route_mode='account_proxy', route_profile_id=?, updated_at=? WHERE id=?")
        .run(profileId, Math.floor(Date.now() / 1000), accountId);
      await hybridRouter.registerAccountSessionLocked(accountId, sess, () =>
        readAccountRouteMode(accountId)
      );
      const status = await hybridRouter.connectAccount(accountId, spec);
      syncActiveAccountViewport();
      emitDeckChanged('route-account');
      return status;
    }
  );

  ipcMain.handle('network:connectAccountDirect', async (_event, accountId: string) => {
    if (!hybridRouter || !database || !deckManager) {
      throw new Error('Network router is not ready.');
    }
    gatewayManager?.closeAccount(accountId);
    const sess = deckManager.getSessionForAccount(accountId);
    database
      .prepare("UPDATE accounts SET route_mode='direct', updated_at=? WHERE id=?")
      .run(Math.floor(Date.now() / 1000), accountId);
    await hybridRouter.registerAccountSessionLocked(accountId, sess, () =>
      readAccountRouteMode(accountId)
    );
    const status = await hybridRouter.connectAccountDirect(accountId);
    syncActiveAccountViewport();
    emitDeckChanged('route-account');
    return status;
  });

  ipcMain.handle('network:useGlobalForAccount', async (_event, accountId: string) => {
    if (!hybridRouter || !database || !deckManager) {
      throw new Error('Network router is not ready.');
    }
    gatewayManager?.closeAccount(accountId);
    const sess = deckManager.getSessionForAccount(accountId);
    await hybridRouter.disconnectScope(accountId);
    database
      .prepare("UPDATE accounts SET route_mode='global_vpn', updated_at=? WHERE id=?")
      .run(Math.floor(Date.now() / 1000), accountId);
    await hybridRouter.registerAccountSessionLocked(accountId, sess, () =>
      readAccountRouteMode(accountId)
    );
    syncActiveAccountViewport();
    emitDeckChanged('route-account');
    return hybridRouter.getStatus(GLOBAL_SCOPE_ID);
  });

  // Settings
  ipcMain.handle('settings:get', () => getSettingsSnapshot());
  ipcMain.handle(
    'settings:update',
    (
      _event,
      patch: {
        globalHotkey?: string;
        autoSleepMinutes?: number;
        autoConnectRoute?: boolean;
        studioSoundEnabled?: boolean;
        defaultIsolation?: Partial<IsolationSettings>;
      }
    ) => {
      if (patch?.globalHotkey !== undefined) {
        const applied = applyGlobalHotkey(patch.globalHotkey);
        setSetting('global_hotkey', applied);
      }
      if (patch?.autoSleepMinutes !== undefined) {
        const mins = Math.max(0, Math.min(240, Math.trunc(Number(patch.autoSleepMinutes) || 0)));
        setSetting('auto_sleep_minutes', String(mins));
      }
      if (patch?.autoConnectRoute !== undefined) {
        setSetting(AUTO_CONNECT_ROUTE_KEY, patch.autoConnectRoute ? '1' : '0');
      }
      if (patch?.studioSoundEnabled !== undefined) {
        setSetting(STUDIO_SOUND_ENABLED_KEY, patch.studioSoundEnabled ? '1' : '0');
      }
      if (patch?.defaultIsolation !== undefined) {
        const iso = sanitizeIsolationSettings(patch.defaultIsolation);
        setSetting('default_isolation_json', JSON.stringify(iso));
      }
      emitDeckChanged('settings-updated');
      return getSettingsSnapshot();
    }
  );

  // Direct gateway status (read-only)
  ipcMain.handle('gateway:probe', async (_event, accountId: string) => {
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
    return gatewayManager.probeAccount(id);
  });

  ipcMain.handle('gateway:getState', (_event, accountId: string) => {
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
  ipcMain.handle('workforce:listEmployees', () => employeeService?.list() ?? []);
  ipcMain.handle('workforce:getEmployee', (_event, id: string) => {
    if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    return employeeService.get(id);
  });
  ipcMain.handle('workforce:getEmployeeDetail', (_event, id: string) => {
    if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    return employeeService.detail(id);
  });
  ipcMain.handle('workforce:createEmployee', (_event, input: Record<string, unknown>) => {
    if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    return employeeService.create({
      name: input?.name,
      handle: input?.handle,
      description: input?.description,
      avatar: input?.avatar,
      swapMode: input?.swapMode,
      autoSwap: input?.autoSwap
    });
  });
  ipcMain.handle(
    'workforce:createEmployeeFromAccount',
    async (_event, input: Record<string, unknown>) => {
      if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
      return employeeService.createFromAccount({
        name: input?.name,
        handle: input?.handle,
        description: input?.description,
        avatar: input?.avatar,
        swapMode: input?.swapMode,
        autoSwap: input?.autoSwap,
        accountId: String(input?.accountId ?? '')
      });
    }
  );
  ipcMain.handle(
    'workforce:updateEmployee',
    (_event, id: string, patch: Record<string, unknown>) => {
      if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
      return employeeService.update(id, patch ?? {});
    }
  );
  ipcMain.handle(
    'workforce:deleteEmployee',
    (_event, id: string, confirmName: string) => {
      if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
      employeeService.remove(id, confirmName);
      return { ok: true };
    }
  );
  ipcMain.handle('workforce:detachEmployee', async (_event, id: string) => {
    if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    return employeeService.detach(id);
  });
  ipcMain.handle('workforce:syncEmployee', async (_event, id: string) => {
    if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    return employeeService.sync(id);
  });
  ipcMain.handle('workforce:readEmployeeFile', (_event, id: string, filePath: string) => {
    if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    const file = employeeService.readFileOptional(id, filePath);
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
  ipcMain.handle(
    'workforce:writeEmployeeFile',
    async (_event, id: string, filePath: string, contentBase64: string) => {
      if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
      const bytes = new Uint8Array(Buffer.from(String(contentBase64 ?? ''), 'base64'));
      return employeeService.writeFile(id, filePath, bytes);
    }
  );
  ipcMain.handle(
    'workforce:restoreSnapshot',
    async (_event, id: string, snapshotId: string) => {
      if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
      return employeeService.restore(id, snapshotId);
    }
  );
  ipcMain.handle(
    'workforce:exportZip',
    async (_event, id: string, snapshotId?: string | null) => {
      if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
      const exported = await employeeService.exportZip(id, { snapshotId: snapshotId ?? null });
      return {
        fileName: exported.fileName,
        files: exported.files,
        ageMs: exported.ageMs,
        zipBase64: exported.bytes.toString('base64')
      };
    }
  );
  ipcMain.handle(
    'workforce:importZip',
    (_event, zipBase64: string, name?: string) => {
      if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
      const bytes = new Uint8Array(Buffer.from(String(zipBase64 ?? ''), 'base64'));
      return employeeService.importZip(bytes, name !== undefined ? { name } : {});
    }
  );
  ipcMain.handle(
    'workforce:previewSwap',
    async (_event, id: string, toAccountId: string, mode?: ApplyMode) => {
      if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
      return employeeService.previewSwap(id, toAccountId, mode);
    }
  );
  ipcMain.handle(
    'workforce:swapAccount',
    async (
      _event,
      id: string,
      toAccountId: string,
      opts?: { mode?: ApplyMode; reason?: SwapReason }
    ) => {
      if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
      return employeeService.swap(id, toAccountId, opts);
    }
  );
  ipcMain.handle('workforce:retrySwap', async (_event, swapId: string) => {
    if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    return employeeService.retrySwap(swapId);
  });
  ipcMain.handle('workforce:undoSwap', async (_event, swapId: string) => {
    if (!employeeService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    return employeeService.undoSwap(swapId);
  });
  ipcMain.handle('workforce:listTasks', (_event, query?: TaskListQuery) =>
    taskService?.list(query ?? {}) ?? []
  );
  ipcMain.handle('workforce:getTaskDetail', (_event, code: string) => {
    if (!taskService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    return taskService.detail(code);
  });
  ipcMain.handle('workforce:assignTask', (_event, input: Record<string, unknown>) => {
    if (!taskService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    return taskService.assign({
      employee: input?.employee,
      prompt: input?.prompt,
      title: input?.title,
      autonomous: input?.autonomous,
      idempotencyKey:
        typeof input?.idempotencyKey === 'string' ? input.idempotencyKey : null
    });
  });
  ipcMain.handle('workforce:replyTask', (_event, code: string, message: string) => {
    if (!taskService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    return taskService.reply(code, message);
  });
  ipcMain.handle('workforce:rerunTask', (_event, code: string) => {
    if (!taskService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    return taskService.rerun(code);
  });
  ipcMain.handle('workforce:cancelTask', (_event, code: string) => {
    if (!taskService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    return taskService.cancel(code);
  });
  ipcMain.handle('workforce:deleteTask', (_event, code: string) => {
    if (!taskService) throw new WorkforceCommandError('Workforce is not ready.', 'unavailable');
    taskService.remove(code);
    return { ok: true };
  });

  // Studio Image 2 / Video 2 queue, batches, video extend chains, and local library
  ipcMain.handle('studio:getSnapshot', () => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.getSnapshot();
  });
  ipcMain.handle('studio:createJobs', (_event, input: Record<string, unknown>) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.createJobs({
      kind: input?.kind === 'video' ? 'video' : 'image',
      mode: input?.mode === 'reference' ? 'reference' : 'text',
      prompt: String(input?.prompt ?? ''),
      referenceIds: Array.isArray(input?.referenceIds) ? input.referenceIds.map(String) : [],
      accountPref: typeof input?.accountPref === 'string' ? input.accountPref : 'auto',
      repeat: typeof input?.repeat === 'number' ? input.repeat : 1,
      clientRequestId:
        typeof input?.clientRequestId === 'string' ? input.clientRequestId : undefined
    });
  });
  ipcMain.handle('studio:createChatJob', (_event, input: Record<string, unknown>) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = studioCoordinator.createChatJob({
      prompt: String(input?.prompt ?? ''),
      referenceIds: Array.isArray(input?.referenceIds) ? input.referenceIds.map(String) : [],
      accountPref: typeof input?.accountPref === 'string' ? input.accountPref : 'auto',
      conversationId:
        typeof input?.conversationId === 'string' ? input.conversationId : null,
      origin: 'direct_chat',
      clientRequestId:
        typeof input?.clientRequestId === 'string' ? input.clientRequestId : undefined
    });
    return studioCoordinator.getJobDetail(id);
  });
  ipcMain.handle('studio:queryJobs', (_event, query?: JobQuery) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const q: JobQuery = query && typeof query === 'object' ? { ...query } : {};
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
  ipcMain.handle('studio:getJobDetail', (_event, jobId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(jobId, 'Job ID');
    return studioCoordinator.getJobDetail(id);
  });
  ipcMain.handle('studio:jobStateCounts', (_event, batchId?: string | null, search?: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const safeBatchId = optionalNullableString(batchId, 'Batch ID') ?? null;
    const safeSearch = optionalString(search, 'Search');
    return studioCoordinator.jobStateCounts(safeBatchId, safeSearch, {
      excludeOrigins: ['group_chat', 'direct_chat']
    });
  });
  ipcMain.handle(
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
  ipcMain.handle('studio:retryJob', (_event, jobId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(jobId, 'Job ID');
    return studioCoordinator.retryJob(id);
  });
  ipcMain.handle('studio:retryNow', (_event, jobId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(jobId, 'Job ID');
    return studioCoordinator.retryNow(id);
  });
  ipcMain.handle('studio:prioritizeJob', (_event, jobId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(jobId, 'Job ID');
    return studioCoordinator.prioritizeJob(id);
  });
  ipcMain.handle('studio:changeJobAccount', (_event, jobId: string, accountPref: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(jobId, 'Job ID');
    const pref = requireNonEmptyString(accountPref, 'Account preference');
    return studioCoordinator.changeJobAccount(id, pref);
  });
  ipcMain.handle(
    'studio:resolveReview',
    (_event, jobId: string, resolution: 'import' | 'resend' | 'dismiss') => {
      if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
      const id = requireNonEmptyString(jobId, 'Job ID');
      const res = requireOneOf(resolution, ['import', 'resend', 'dismiss'] as const, 'Review resolution');
      return studioCoordinator.resolveReview(id, res);
    }
  );
  ipcMain.handle('studio:markFailedSeen', () => {
    studioCoordinator?.markFailedSeen();
    return { ok: true };
  });
  ipcMain.handle('studio:deleteJob', (_event, jobId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(jobId, 'Job ID');
    return studioCoordinator.deleteJob(id);
  });
  ipcMain.handle('studio:clearFinishedJobs', () => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.clearFinishedJobs();
  });
  ipcMain.handle('studio:conversationView', (_event, conversationId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.conversationView(String(conversationId ?? ''));
  });
  ipcMain.handle('studio:pickReferenceFile', async () => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const res = await dialog.showOpenDialog(mainWindow ?? undefined!, {
      title: 'Select Reference Media',
      properties: ['openFile'],
      filters: [{ name: 'Media', extensions: ['png', 'jpg', 'jpeg', 'webp', 'mp4'] }]
    });
    if (res.canceled || !res.filePaths[0]) return null;
    return studioCoordinator.addReferencePath(res.filePaths[0]);
  });
  ipcMain.handle(
    'studio:addReferenceBytes',
    async (_event, contentBase64: string, name: string) => {
      if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
      const bytes = new Uint8Array(Buffer.from(String(contentBase64 ?? ''), 'base64'));
      return studioCoordinator.addReferenceBytes(bytes, String(name ?? 'reference.png'));
    }
  );
  ipcMain.handle('studio:pickChatAttachment', async () => {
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
  ipcMain.handle('studio:referenceFromAsset', async (_event, assetId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(assetId, 'Asset ID');
    return studioCoordinator.referenceFromAsset(id);
  });
  ipcMain.handle(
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
  ipcMain.handle(
    'studio:saveBatchDraft',
    (_event, input: { id?: string | null; name: string; settings: BatchSettings; rows: BatchRow[] }) => {
      if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
      requirePlainObject(input, 'Batch draft input');
      return studioCoordinator.saveBatchDraft(input);
    }
  );
  ipcMain.handle('studio:startBatch', async (_event, batchId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(batchId, 'Batch ID');
    return studioCoordinator.startBatch(id);
  });
  ipcMain.handle('studio:pauseBatch', (_event, batchId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(batchId, 'Batch ID');
    return studioCoordinator.pauseBatch(id);
  });
  ipcMain.handle('studio:resumeBatch', (_event, batchId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(batchId, 'Batch ID');
    return studioCoordinator.resumeBatch(id);
  });
  ipcMain.handle('studio:cancelBatchRemaining', (_event, batchId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(batchId, 'Batch ID');
    return studioCoordinator.cancelBatchRemaining(id);
  });
  ipcMain.handle('studio:retryBatchFailed', (_event, batchId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(batchId, 'Batch ID');
    return studioCoordinator.retryBatchFailed(id);
  });
  ipcMain.handle('studio:deleteBatchDraft', (_event, batchId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(batchId, 'Batch ID');
    studioCoordinator.deleteBatchDraft(id);
    return { ok: true };
  });
  ipcMain.handle('studio:deleteBatch', (_event, batchId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    const id = requireNonEmptyString(batchId, 'Batch ID');
    return studioCoordinator.deleteBatch(id);
  });
  ipcMain.handle('studio:listBatches', () => studioCoordinator?.listBatches() ?? []);
  ipcMain.handle('studio:batchFromAssets', (_event, assetIds: string[]) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.batchFromAssets(Array.isArray(assetIds) ? assetIds : []);
  });
  ipcMain.handle('studio:exportBatchCsv', async (_event, batchId: string) => {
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
  ipcMain.handle('studio:getExtendEligibility', (_event, assetId: string) =>
    studioCoordinator?.getExtendEligibility(assetId) ?? null
  );
  ipcMain.handle(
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
      return studioCoordinator.startExtend(input);
    }
  );
  ipcMain.handle('studio:cancelChain', (_event, chainId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.cancelChain(chainId);
  });
  ipcMain.handle('studio:continueChain', (_event, chainId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.continueChain(chainId);
  });
  ipcMain.handle('studio:getChainDetail', (_event, chainId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.getChainDetail(chainId);
  });
  ipcMain.handle('studio:listChains', () => studioCoordinator?.listChains() ?? []);
  ipcMain.handle('studio:queryAssets', (_event, query?: AssetQuery) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.queryAssets(query ?? {});
  });
  ipcMain.handle('studio:favoriteAsset', (_event, assetId: string, value: boolean) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.favoriteAsset(assetId, Boolean(value));
  });
  ipcMain.handle('studio:trashAssets', async (_event, assetIds: string[]) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.trashAssets(Array.isArray(assetIds) ? assetIds : []);
  });
  ipcMain.handle('studio:rescanLibrary', async () => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.rescanLibrary();
  });
  ipcMain.handle('studio:openAssetFolder', (_event, assetId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.openAssetFolder(assetId);
  });
  ipcMain.handle('studio:openAssetFile', async (_event, assetId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.openAssetFile(assetId);
  });
  ipcMain.handle('studio:readChatText', (_event, assetId: string) => {
    if (!studioCoordinator) throw new StudioCommandError('Studio is not ready.', 'unavailable');
    return studioCoordinator.readChatText(assetId);
  });

  // Local Agent API, OAuth 2.1, and Cloudflare tunnel
  ipcMain.handle('api:getStatus', () => apiController?.getStatus() ?? null);
  ipcMain.handle('api:updateConfig', (_event, patch: ApiConfigPatch) => {
    if (!apiController) throw new Error('Agent API is not ready.');
    return apiController.updateConfig(patch ?? {});
  });
  ipcMain.handle('api:listKeys', () => apiController?.listKeys() ?? []);
  ipcMain.handle('api:createKey', (_event, name: string, scope: ApiScope) => {
    if (!apiController) throw new Error('Agent API is not ready.');
    return apiController.createKey(name, scope);
  });
  ipcMain.handle('api:revokeKey', (_event, id: string) => {
    if (!apiController) throw new Error('Agent API is not ready.');
    return apiController.revokeKey(id);
  });
  ipcMain.handle('api:recentRequests', (_event, limit?: number) =>
    apiController?.recentRequests(limit) ?? []
  );
  ipcMain.handle('api:listOAuthClients', () => apiController?.listOAuthClients() ?? []);
  ipcMain.handle('api:revokeOAuthClient', (_event, id: string) => {
    if (!apiController) throw new Error('Agent API is not ready.');
    return apiController.revokeOAuthClient(id);
  });
  ipcMain.handle('api:pendingConsents', () => apiController?.pendingConsents() ?? []);
  ipcMain.handle('api:getTunnelStatus', () => apiController?.getTunnelStatus() ?? null);
  ipcMain.handle('api:setTunnelToken', (_event, token: string) => {
    if (!apiController) throw new Error('Agent API is not ready.');
    return apiController.setTunnelToken(token);
  });
  ipcMain.handle('api:clearTunnelToken', () => {
    if (!apiController) throw new Error('Agent API is not ready.');
    return apiController.clearTunnelToken();
  });
  ipcMain.handle('api:retryTunnel', () => {
    if (!apiController) throw new Error('Agent API is not ready.');
    return apiController.retryTunnel();
  });

  // Muse Code hot-switch proxy and provider presets
  ipcMain.handle('museCode:getStatus', () => museCodeController?.getStatus() ?? null);
  ipcMain.handle('museCode:listPresets', () => museCodeController?.listPresets() ?? []);
  ipcMain.handle('museCode:listProviders', () =>
    museCodeController ? museCodeController.listProviders() : []
  );
  ipcMain.handle('museCode:saveProvider', (_event, input: MuseCodeProviderInput) => {
    if (!museCodeController) throw new Error('Muse Code proxy is not ready.');
    return museCodeController.saveProvider(input);
  });
  ipcMain.handle('museCode:deleteProvider', (_event, id: string) => {
    if (!museCodeController) throw new Error('Muse Code proxy is not ready.');
    return museCodeController.deleteProvider(id);
  });
  ipcMain.handle('museCode:applyProvider', (_event, providerId: string | null) => {
    if (!museCodeController) throw new Error('Muse Code proxy is not ready.');
    return museCodeController.applyProvider(providerId ?? null);
  });
  ipcMain.handle('museCode:restoreBackup', () => {
    if (!museCodeController) throw new Error('Muse Code proxy is not ready.');
    return museCodeController.restoreBackup();
  });
  ipcMain.handle('museCode:testProvider', (_event, input: MuseCodeTestInput) => {
    if (!museCodeController) throw new Error('Muse Code proxy is not ready.');
    return museCodeController.testProvider(input ?? {});
  });
  ipcMain.handle('museCode:updateProxyConfig', (_event, patch: MuseCodeProxyConfigPatch) => {
    if (!museCodeController) throw new Error('Muse Code proxy is not ready.');
    return museCodeController.updateProxyConfig(patch ?? {});
  });

  // Usage analytics ledger
  ipcMain.handle('usage:getSummary', (_event, range?: UsageRange) => {
    if (!usageTracker) return null;
    const validRange = range && VALID_USAGE_RANGES.has(range) ? range : '7d';
    return usageTracker.getSummary(validRange);
  });
  ipcMain.handle('usage:getLedger', () => usageTracker?.snapshot() ?? null);
  ipcMain.handle('usage:exportCsv', (_event, range?: UsageRange) => {
    if (!usageTracker) throw new Error('Usage tracker is not ready.');
    const validRange = range && VALID_USAGE_RANGES.has(range) ? range : '30d';
    return usageTracker.exportCsv(validRange);
  });
  ipcMain.handle('usage:exportJson', (_event, range?: UsageRange) => {
    if (!usageTracker) throw new Error('Usage tracker is not ready.');
    const validRange = range && VALID_USAGE_RANGES.has(range) ? range : '30d';
    return usageTracker.exportJson(validRange);
  });
  ipcMain.handle('usage:reset', (_event, scope?: 'all' | 'muse' | 'byok') => {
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

  ipcMain.handle('groupChat:templates', () =>
    groupChatEngine
      ? groupChatEngine.templates()
      : GROUP_SCENARIO_TEMPLATES.map((t) => ({ ...t, roles: [...t.roles] }))
  );
  ipcMain.handle('groupChat:listCandidates', () => {
    if (!groupChatEngine) {
      throw new GroupChatError('Group Chat is not ready.', 'unavailable');
    }
    return groupChatEngine.listCandidates();
  });
  ipcMain.handle('groupChat:list', () => groupChatEngine?.list() ?? []);
  ipcMain.handle('groupChat:get', (_event, id: string) => {
    if (!groupChatEngine) {
      throw new GroupChatError('Group Chat is not ready.', 'unavailable');
    }
    const cleanId = requireNonEmptyString(id, 'Group ID');
    return groupChatEngine.get(cleanId);
  });
  ipcMain.handle('groupChat:create', (_event, rawInput: unknown) => {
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
  ipcMain.handle('groupChat:update', (_event, id: string, rawPatch: unknown) => {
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
  ipcMain.handle('groupChat:delete', (_event, id: string) => {
    if (!groupChatEngine) {
      throw new GroupChatError('Group Chat is not ready.', 'unavailable');
    }
    const cleanId = requireNonEmptyString(id, 'Group ID');
    return groupChatEngine.delete(cleanId);
  });
  ipcMain.handle('groupChat:send', (_event, rawInput: unknown) => {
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
  ipcMain.handle('groupChat:cancel', (_event, groupId: string) => {
    if (!groupChatEngine) {
      return false;
    }
    const cleanId = requireNonEmptyString(groupId, 'Group ID');
    return groupChatEngine.cancel(cleanId);
  });
  ipcMain.handle('groupChat:savePng', async (_event, rawInput: unknown) => {
    if (!groupChatEngine) {
      throw new GroupChatError('Group Chat is not ready.', 'unavailable');
    }
    const obj = requirePlainObject(rawInput, 'Save PNG input');
    const groupId = requireNonEmptyString(obj.groupId, 'Group ID');
    const dataUrl = requireNonEmptyString(obj.dataUrl, 'PNG data URL');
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
  ipcMain.handle('mobileRelay:status', () => {
    if (!database || !vault || !mobileRelayService) {
      throw new MobileRelayError('Mobile relay is not ready.', 'unavailable');
    }
    return mobileRelayService.getStatus();
  });
  ipcMain.handle('mobileRelay:interfaces', () => {
    if (!database || !vault || !mobileRelayService) {
      throw new MobileRelayError('Mobile relay is not ready.', 'unavailable');
    }
    return mobileRelayService.listInterfaces();
  });
  ipcMain.handle('mobileRelay:configure', (_event, rawPatch: unknown) => {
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
    return mobileRelayService.configure(patch);
  });
  ipcMain.handle('mobileRelay:start', () => {
    if (!database || !vault || !mobileRelayService) {
      throw new MobileRelayError('Mobile relay is not ready.', 'unavailable');
    }
    return mobileRelayService.start();
  });
  ipcMain.handle('mobileRelay:stop', () => {
    if (!database || !vault || !mobileRelayService) {
      throw new MobileRelayError('Mobile relay is not ready.', 'unavailable');
    }
    return mobileRelayService.stop();
  });
  ipcMain.handle('mobileRelay:pair', (_event, rawInput: unknown) => {
    if (!database || !vault || !mobileRelayService) {
      throw new MobileRelayError('Mobile relay is not ready.', 'unavailable');
    }
    const obj = requirePlainObject(rawInput, 'Pair input');
    const label = requireNonEmptyString(obj.label, 'Device label');
    const mode = requireOneOf(obj.mode, ['lan', 'worker'] as const, 'Pairing mode') as RelayPairingMode;
    return mobileRelayService.pair({ label, mode });
  });
  ipcMain.handle('mobileRelay:listPairings', () => {
    if (!database || !vault || !mobileRelayService) {
      throw new MobileRelayError('Mobile relay is not ready.', 'unavailable');
    }
    return mobileRelayService.listPairings();
  });
  ipcMain.handle('mobileRelay:revoke', (_event, rawInput: unknown) => {
    if (!database || !vault || !mobileRelayService) {
      throw new MobileRelayError('Mobile relay is not ready.', 'unavailable');
    }
    const obj = requirePlainObject(rawInput, 'Revoke input');
    const pairingId = requireNonEmptyString(obj.pairingId, 'Pairing ID');
    return mobileRelayService.revoke(pairingId);
  });
  ipcMain.handle('mobileRelay:testWorker', (_event, rawInput: unknown) => {
    if (!database || !vault || !mobileRelayService) {
      throw new MobileRelayError('Mobile relay is not ready.', 'unavailable');
    }
    const obj = requirePlainObject(rawInput, 'Worker test input');
    const url = requireNonEmptyString(obj.url, 'Worker URL');
    return mobileRelayService.testWorker(url);
  });

  // Encrypted backup export / import
  ipcMain.handle(
    'backup:export',
    async (_event, opts: { password: string; filePath?: string }) => {
      if (!database || !vault) {
        throw new Error('Storage is not ready.');
      }
      let targetPath = opts?.filePath ? String(opts.filePath).trim() : '';
      if (!targetPath) {
        const res = await dialog.showSaveDialog(mainWindow ?? undefined!, {
          title: 'Export Encrypted Backup',
          defaultPath: `rj-musmul-backup-${new Date().toISOString().slice(0, 10)}.rjmmbak`,
          filters: [{ name: 'RJ Musmul Backup', extensions: ['rjmmbak', 'json'] }]
        });
        if (res.canceled || !res.filePath) {
          return { canceled: true };
        }
        targetPath = res.filePath;
      }
      const payload = await exportBackupFromDb(database, vault, resolveAppVersion());
      const encrypted = encryptBackup(payload, String(opts?.password ?? ''));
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

  ipcMain.handle(
    'backup:import',
    async (_event, opts: { password: string; filePath?: string }) => {
      if (!database || !vault) {
        throw new Error('Storage is not ready.');
      }
      let sourcePath = opts?.filePath ? String(opts.filePath).trim() : '';
      if (!sourcePath) {
        const res = await dialog.showOpenDialog(mainWindow ?? undefined!, {
          title: 'Import Encrypted Backup',
          properties: ['openFile'],
          filters: [{ name: 'RJ Musmul Backup', extensions: ['rjmmbak', 'json'] }]
        });
        if (res.canceled || !res.filePaths[0]) {
          return { canceled: true };
        }
        sourcePath = res.filePaths[0];
      }
      const rawJson = fs.readFileSync(sourcePath, 'utf8');
      const payload = decryptBackup(rawJson, String(opts?.password ?? ''));

      await stopWorkforceServices();
      accountLeases?.abortAll('backup-import');
      gatewayManager?.disposeAll();
      deckManager?.disposeAll();
      if (hybridRouter) {
        await hybridRouter.disconnectScope(GLOBAL_SCOPE_ID);
        for (const scopeId of Object.keys(hybridRouter.listAccountStatuses())) {
          await hybridRouter.disconnectScope(scopeId);
        }
      }
      lastReportedUrls.clear();
      radarTracker?.clear();
      decisionInbox?.clearLog();

      const counts = await importBackupToDb(database, vault, payload);
      clearLastGlobalProfileOnBackupImport(autoConnectStore);
      await initWorkforceServices();
      applyGlobalHotkey(getSetting('global_hotkey', 'ctrl+alt+v'));
      emitDeckChanged('backup-imported');
      return { canceled: false, filePath: sourcePath, counts };
    }
  );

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

app.whenReady().then(async () => {
  try {
    await initStorage();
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

  // Wait for orphan sidecar reaping and stale config cleanup before accepting network IPC.
  await cleanupOrphanSidecars(runtimeDirPath);
  orphanCleanupComplete = true;

  sidecarManager = new SidecarManager({
    runtimeDir: runtimeDirPath,
    localToolsDir: localToolsDirPath,
    extraResourcesDir: getExtraResourcesDir()
  });

  hybridRouter = new HybridNetworkRouter({
    sidecars: sidecarManager,
    prober: createIpProber()
  });

  hybridRouter.onStatusChange((status) => {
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
      2500
    );
    for (const res of results) {
      if (!res.ok) {
        console.error(
          `[teardown:${res.name}] ${res.timedOut ? 'timed out' : 'failed'} (${res.durationMs}ms): ${res.error ?? 'unknown error'}`
        );
      }
    }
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
  app.quit();
});

// Multi-account WebContentsView deck lifecycle manager.
// Resolves R-01 (bounds/overlay detach via DeckBoundsController) and R-02 (isolated
// partitions, untrusted preload-muse.js with zero shell IPC, disable_non_proxied_udp,
// strict navigation allowlist, and tracked auth popups).
//
// Electron APIs are loaded lazily inside runtime methods so pure helpers remain
// directly importable under Node's test runner without an Electron runtime.

import fs from 'node:fs';
import path from 'node:path';
import {
  buildIsolationReassertScript,
  buildIsolationUpdateAndReloadScript,
  computeEffectiveIsolation,
  encodeIsolationArg,
  externalTarget,
  hostMayPromptMedia,
  isAuthPopupHost,
  isExternalSignal,
  isMuseHost,
  lookupMediaPermission,
  mediaScriptState,
  navigationOutcome,
  parseExternalSignal,
  parseSwitchSignal,
  signalHostAllowed,
  type EffectiveIsolation,
  type IsolationSettings,
  type MediaPermission,
  type ProfileLocationHint
} from '../network/isolation';
import {
  buildAutoApproveInitScript,
  buildAutoApproveUpdateScript,
  isApproveSignal,
  parseApproveSignal,
  type AutoApproveSignal
} from './autoapprove';
import type { DeckBoundsController } from './bounds';
import type { DownloadEvent, DownloadFinalizer } from './downloadFinalizer';
import type {
  AccountLeaseCoordinator,
  AccountLeaseHandle,
  AccountLeaseSummary
} from '../workforce/lease';
import {
  buildRadarInitScript,
  isRadarSignal,
  parseRadarSignal,
  radarHostAllowed,
  type RadarPageSignal
} from './radar';

export const MUSE_HOME_URL = 'https://muse.ai/';
export const MIN_ZOOM_FACTOR = 0.5;
export const MAX_ZOOM_FACTOR = 2.0;
export const DEFAULT_ZOOM_FACTOR = 1.0;
export const ZOOM_STEP = 0.1;

export interface DeckLoadError {
  errorCode: number;
  errorDescription: string;
  url: string;
}

export interface DeckAccountRecord {
  id: string;
  name?: string;
  pinned?: boolean;
  lastUrl?: string | null;
  lastActiveAt?: number | null;
  isolationSettings?: Partial<IsolationSettings> | null;
  profileHint?: ProfileLocationHint | null;
  isolation?: EffectiveIsolation;
  autoApproveEnabled?: boolean;
  routeOpen?: boolean;
}

export interface DeckManagerOptions {
  bounds: DeckBoundsController;
  downloads: DownloadFinalizer;
  downloadDir: string;
  leases?: AccountLeaseCoordinator;
  maxActiveViews?: number;
  preloadPath?: string;
  testHomeActive?: boolean;
  electronLoader?: () => typeof import('electron');
  onPrepareSession?: (accountId: string, sess: Electron.Session) => Promise<void> | void;
  getMediaPermissions?: () => readonly MediaPermission[];
  canGrantMusePagePermission?: (accountId: string) => boolean;
  onOpenExternal?: (url: string) => void;
  onSwitchSignal?: (target: string) => void;
  onRadarSignal?: (accountId: string, signal: RadarPageSignal) => void;
  onApproveSignal?: (accountId: string, signal: AutoApproveSignal, currentUrl: string) => void;
  onDownloadEvent?: (accountId: string, event: DownloadEvent) => void;
  onActiveCountChange?: (count: number) => void;
  onUrlChange?: (accountId: string, url: string) => void;
  onNavigationChange?: (accountId: string) => void;
  onLoadFailed?: (accountId: string, error: DeckLoadError) => void;
  onLoadRecovered?: (accountId: string) => void;
  onRenderProcessGone?: (accountId: string) => void;
  onViewClosed?: (accountId: string) => void;
  onLeaseChange?: (accountId: string, summary: AccountLeaseSummary) => void;
}

interface ManagedAccountView {
  accountId: string;
  record: DeckAccountRecord;
  view: Electron.WebContentsView;
  popups: Set<Electron.BrowserWindow>;
  zoomFactor: number;
  lastActiveAt: number;
  loadFailed: boolean;
  lastLoadError: DeckLoadError | null;
  failedLoadGen: number | null;
  needsReloadOnResume: boolean;
  routeOpen: boolean;
  navGen: number;
  activeLoadGen: number;
  sessionPrepared: boolean;
  preparePromise: Promise<void> | null;
}

const EPHEMERAL_AUTH_PATH_RE =
  /^\/(?:auth|oauth|login|signin|sign-in|logout|callback|sso|aymh)(?:\/|$)/i;
const EPHEMERAL_AUTH_PARAMS = new Set([
  'code',
  'state',
  'id_token',
  'access_token',
  'nonce',
  'token',
  'error'
]);

export function resolveDeckDownloadDir(
  getOsDownloadsPath: () => string,
  dataDir: string,
  subdir = 'RJ Musmul'
): string {
  try {
    const osDownloads = String(getOsDownloadsPath() ?? '').trim();
    if (osDownloads) {
      return path.join(osDownloads, subdir);
    }
  } catch {
    // Windows FOLDERID_Downloads can be missing or redirected to an offline drive.
  }
  const fallback = path.join(dataDir, 'downloads');
  fs.mkdirSync(fallback, { recursive: true });
  return fallback;
}

export function sanitizeChromeUserAgent(rawUa: string): string {
  return String(rawUa ?? '')
    .replace(/(?:^|\s+)Electron\/\S+/gi, ' ')
    .replace(/(?:^|\s+)(?:@rj-musmul\/electron|rj-musmul|RJ\s*Musmul)\/\S+/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function isPersistableAccountUrl(rawUrl: string, testHomeActive = false): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (
    testHomeActive &&
    parsed.protocol === 'http:' &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
  ) {
    return true;
  }
  if (parsed.protocol !== 'https:' || !isMuseHost(parsed.hostname)) {
    return false;
  }
  if (EPHEMERAL_AUTH_PATH_RE.test(parsed.pathname)) {
    return false;
  }
  for (const key of parsed.searchParams.keys()) {
    if (EPHEMERAL_AUTH_PARAMS.has(key.toLowerCase())) {
      return false;
    }
  }
  return true;
}

export function clampZoomFactor(factor: number): number {
  if (typeof factor !== 'number' || !Number.isFinite(factor)) {
    return DEFAULT_ZOOM_FACTOR;
  }
  const clamped = Math.min(MAX_ZOOM_FACTOR, Math.max(MIN_ZOOM_FACTOR, factor));
  return Math.round(clamped * 100) / 100;
}

export function partitionForAccount(accountId: string): string {
  const safe = String(accountId ?? '')
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, '_');
  if (!safe) {
    throw new Error('Account ID must not be empty.');
  }
  return `persist:acc-${safe}`;
}

export function shouldAutoSleep(
  lastActiveAt: number | null | undefined,
  now: number,
  idleTimeoutMs: number,
  isActive: boolean,
  pinned: boolean
): boolean {
  if (isActive || pinned) {
    return false;
  }
  if (typeof idleTimeoutMs !== 'number' || !Number.isFinite(idleTimeoutMs) || idleTimeoutMs <= 0) {
    return false;
  }
  if (typeof lastActiveAt !== 'number' || !Number.isFinite(lastActiveAt)) {
    return false;
  }
  return now - lastActiveAt >= idleTimeoutMs;
}

export function isInAppPopupUrl(rawUrl: string, testHomeActive = false): boolean {
  if (rawUrl === 'about:blank') {
    return true;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (
    testHomeActive &&
    parsed.protocol === 'http:' &&
    (host === '127.0.0.1' || host === 'localhost')
  ) {
    return true;
  }
  if (parsed.protocol !== 'https:') {
    return false;
  }
  if (isAuthPopupHost(host) || isMuseHost(host)) {
    return true;
  }
  const lowerPath = parsed.pathname.toLowerCase();
  const hasOAuthPath = lowerPath.includes('/oauth') || lowerPath.includes('/authorize');
  const hasOAuthParams =
    parsed.searchParams.has('client_id') ||
    parsed.searchParams.has('redirect_uri') ||
    parsed.searchParams.has('response_type') ||
    parsed.searchParams.has('oauth_token');
  return hasOAuthPath && hasOAuthParams;
}

const MUSE_ATTACH_PERMISSIONS = new Set<string>([
  'clipboard-read',
  'clipboard-sanitized-write',
  'fileSystem'
]);

function isAttachHostAllowed(host: string, testHomeActive: boolean): boolean {
  return (
    hostMayPromptMedia(host) ||
    (testHomeActive && (host === '127.0.0.1' || host === 'localhost'))
  );
}

function loadElectron(): typeof import('electron') {
  return require('electron') as typeof import('electron');
}

function safeHostOf(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return null;
  }
}

export class DeckManager {
  private readonly bounds: DeckBoundsController;
  private readonly downloads: DownloadFinalizer;
  private readonly downloadDir: string;
  private readonly leases?: AccountLeaseCoordinator;
  private readonly maxActiveViews: number;
  private readonly preloadPath: string;
  private readonly testHomeActive: boolean;
  private readonly electronLoader: () => typeof import('electron');
  private readonly onPrepareSession?: (accountId: string, sess: Electron.Session) => Promise<void> | void;
  private readonly getMediaPermissions: () => readonly MediaPermission[];
  private readonly canGrantMusePagePermission?: (accountId: string) => boolean;
  private readonly onOpenExternal?: (url: string) => void;
  private readonly onSwitchSignal?: (target: string) => void;
  private readonly onRadarSignal?: (accountId: string, signal: RadarPageSignal) => void;
  private readonly onApproveSignal?: (
    accountId: string,
    signal: AutoApproveSignal,
    currentUrl: string
  ) => void;
  private readonly onDownloadEvent?: (accountId: string, event: DownloadEvent) => void;
  private readonly onActiveCountChange?: (count: number) => void;
  private readonly onUrlChange?: (accountId: string, url: string) => void;
  private readonly onNavigationChange?: (accountId: string) => void;
  private readonly onLoadFailed?: (accountId: string, error: DeckLoadError) => void;
  private readonly onLoadRecovered?: (accountId: string) => void;
  private readonly onRenderProcessGone?: (accountId: string) => void;
  private readonly onViewClosed?: (accountId: string) => void;
  private readonly onLeaseChange?: (accountId: string, summary: AccountLeaseSummary) => void;

  private readonly views = new Map<string, ManagedAccountView>();
  private readonly configuredSessions = new WeakSet<Electron.Session>();
  private activeAccountId: string | null = null;
  private activeDeckLease: AccountLeaseHandle | null = null;
  private pendingDeckLeaseAccountId: string | null = null;
  private syncingDeckLease = false;
  private unsubscribeLease: (() => void) | null = null;

  constructor(opts: DeckManagerOptions) {
    this.bounds = opts.bounds;
    this.downloads = opts.downloads;
    this.downloadDir = opts.downloadDir;
    this.leases = opts.leases;
    this.maxActiveViews = Math.max(1, Math.floor(opts.maxActiveViews ?? 8));
    this.preloadPath = opts.preloadPath ?? path.resolve(__dirname, '..', 'preload-muse.js');
    this.testHomeActive = Boolean(opts.testHomeActive);
    this.electronLoader = opts.electronLoader ?? loadElectron;
    this.onPrepareSession = opts.onPrepareSession;
    this.getMediaPermissions = opts.getMediaPermissions ?? (() => []);
    this.canGrantMusePagePermission = opts.canGrantMusePagePermission;
    this.onOpenExternal = opts.onOpenExternal;
    this.onSwitchSignal = opts.onSwitchSignal;
    this.onRadarSignal = opts.onRadarSignal;
    this.onApproveSignal = opts.onApproveSignal;
    this.onDownloadEvent = opts.onDownloadEvent;
    this.onActiveCountChange = opts.onActiveCountChange;
    this.onUrlChange = opts.onUrlChange;
    this.onNavigationChange = opts.onNavigationChange;
    this.onLoadFailed = opts.onLoadFailed;
    this.onLoadRecovered = opts.onLoadRecovered;
    this.onRenderProcessGone = opts.onRenderProcessGone;
    this.onViewClosed = opts.onViewClosed;
    this.onLeaseChange = opts.onLeaseChange;
    if (this.leases) {
      this.unsubscribeLease = this.leases.onChange((accountId, summary) => {
        if (this.activeDeckLease && this.activeDeckLease.isReleased()) {
          this.activeDeckLease = null;
        }
        this.onLeaseChange?.(accountId, summary);
        if (
          !this.syncingDeckLease &&
          this.pendingDeckLeaseAccountId === accountId &&
          summary.exclusiveKind === null
        ) {
          this.syncDeckLease();
        }
      });
    }
  }

  getActiveViewCount(): number {
    return this.views.size;
  }

  getViewAccounting(): {
    totalViews: number;
    pinnedViews: number;
    detachedBlockedViews: number;
    maxActiveViews: number;
  } {
    let pinnedViews = 0;
    let detachedBlockedViews = 0;
    for (const entry of this.views.values()) {
      if (entry.record.pinned) {
        pinnedViews += 1;
      }
      if (!entry.routeOpen || entry.needsReloadOnResume) {
        detachedBlockedViews += 1;
      }
    }
    return {
      totalViews: this.views.size,
      pinnedViews,
      detachedBlockedViews,
      maxActiveViews: this.maxActiveViews
    };
  }

  getActiveAccountId(): string | null {
    return this.activeAccountId;
  }

  hasView(accountId: string): boolean {
    return this.views.has(accountId);
  }

  getAccountLeaseSummary(accountId: string): AccountLeaseSummary | null {
    return this.leases?.getSummary(accountId) ?? null;
  }

  getActiveLeaseSummary(): AccountLeaseSummary | null {
    return this.activeAccountId ? this.getAccountLeaseSummary(this.activeAccountId) : null;
  }

  getAccountLeaseMap(): Record<string, AccountLeaseSummary> {
    const out: Record<string, AccountLeaseSummary> = {};
    if (!this.leases) {
      return out;
    }
    for (const summary of this.leases.listSummaries()) {
      out[summary.accountId] = summary;
    }
    return out;
  }

  private releaseDeckLease(): void {
    this.pendingDeckLeaseAccountId = null;
    const prev = this.activeDeckLease;
    if (!prev) {
      return;
    }
    this.activeDeckLease = null;
    prev.release();
  }

  syncDeckLease(): void {
    if (!this.leases || this.syncingDeckLease) {
      return;
    }
    this.syncingDeckLease = true;
    try {
      const activeId = this.activeAccountId;
      const entry = activeId ? this.views.get(activeId) : undefined;
      const boundsState = this.bounds.getState();
      const shouldHold =
        Boolean(activeId) &&
        Boolean(entry) &&
        boundsState.attached &&
        Boolean(entry?.routeOpen) &&
        !entry?.loadFailed &&
        !entry?.needsReloadOnResume;

      if (!shouldHold || !activeId) {
        this.releaseDeckLease();
        return;
      }

      if (
        this.activeDeckLease &&
        !this.activeDeckLease.isReleased() &&
        this.activeDeckLease.accountId === activeId
      ) {
        this.pendingDeckLeaseAccountId = null;
        return;
      }

      this.releaseDeckLease();
      const handle = this.leases.holdForDeck(activeId, { label: 'Deck active view' });
      if (handle) {
        this.activeDeckLease = handle;
        this.pendingDeckLeaseAccountId = null;
      } else {
        this.activeDeckLease = null;
        this.pendingDeckLeaseAccountId = activeId;
      }
    } finally {
      this.syncingDeckLease = false;
    }
  }

  resolveEffectiveIsolation(record: DeckAccountRecord): EffectiveIsolation {
    if (record.isolation) {
      return record.isolation;
    }
    const perms = this.getMediaPermissions();
    const allowLoopback = this.testHomeActive;
    const microphone = mediaScriptState(perms, record.id, 'microphone', allowLoopback);
    const camera = mediaScriptState(perms, record.id, 'camera', allowLoopback);
    return computeEffectiveIsolation(record.isolationSettings, record.profileHint, {
      microphone,
      camera
    });
  }

  private ensureSessionConfigured(accountId: string): Electron.Session {
    const { session } = this.electronLoader();
    const sess = session.fromPartition(partitionForAccount(accountId));
    if (this.configuredSessions.has(sess)) {
      return sess;
    }
    this.configuredSessions.add(sess);

    if (typeof sess.getUserAgent === 'function' && typeof sess.setUserAgent === 'function') {
      const cleanedUa = sanitizeChromeUserAgent(sess.getUserAgent());
      if (cleanedUa) {
        sess.setUserAgent(cleanedUa);
      }
    }

    sess.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
      const host = safeHostOf(requestingOrigin);
      if (!host) {
        return false;
      }
      if (MUSE_ATTACH_PERMISSIONS.has(permission)) {
        const entry = this.views.get(accountId);
        const routeOk =
          (entry ? entry.routeOpen && !entry.needsReloadOnResume : true) &&
          (this.canGrantMusePagePermission ? this.canGrantMusePagePermission(accountId) : true);
        return routeOk && isAttachHostAllowed(host, this.testHomeActive);
      }
      if (permission !== 'media') {
        return false;
      }
      if (!hostMayPromptMedia(host)) {
        return false;
      }
      const perms = this.getMediaPermissions();
      return (
        lookupMediaPermission(perms, accountId, host, 'microphone') === 'allow' ||
        lookupMediaPermission(perms, accountId, host, 'camera') === 'allow'
      );
    });

    sess.setPermissionRequestHandler((_wc, permission, callback, details) => {
      const requestingUrl = details.requestingUrl || '';
      const host = safeHostOf(requestingUrl);
      if (!host) {
        callback(false);
        return;
      }
      if (MUSE_ATTACH_PERMISSIONS.has(permission)) {
        const entry = this.views.get(accountId);
        const routeOk =
          (entry ? entry.routeOpen && !entry.needsReloadOnResume : true) &&
          (this.canGrantMusePagePermission ? this.canGrantMusePagePermission(accountId) : true);
        callback(routeOk && isAttachHostAllowed(host, this.testHomeActive));
        return;
      }
      if (permission !== 'media') {
        callback(false);
        return;
      }
      if (!hostMayPromptMedia(host)) {
        callback(false);
        return;
      }
      const mediaTypes = 'mediaTypes' in details && Array.isArray(details.mediaTypes) ? details.mediaTypes : [];
      if (mediaTypes.length === 0) {
        callback(false);
        return;
      }
      const perms = this.getMediaPermissions();
      const allowed = mediaTypes.every((type) => {
        if (type === 'audio') {
          return lookupMediaPermission(perms, accountId, host, 'microphone') === 'allow';
        }
        if (type === 'video') {
          return lookupMediaPermission(perms, accountId, host, 'camera') === 'allow';
        }
        return false;
      });
      callback(allowed);
    });

    this.downloads.attachToSession(sess, this.downloadDir, (event) => {
      this.onDownloadEvent?.(accountId, event);
    });

    return sess;
  }

  private evictIfNeeded(incomingId: string): void {
    while (this.views.size >= this.maxActiveViews) {
      let victim: ManagedAccountView | null = null;
      for (const entry of this.views.values()) {
        if (entry.accountId === incomingId || entry.accountId === this.activeAccountId || entry.record.pinned) {
          continue;
        }
        if (!victim || entry.lastActiveAt < victim.lastActiveAt) {
          victim = entry;
        }
      }
      if (!victim) {
        break;
      }
      this.sleepAccount(victim.accountId);
    }
  }

  private handleWillNavigate(
    entry: ManagedAccountView,
    event: Electron.Event,
    targetUrl: string
  ): void {
    const wc = entry.view.webContents;
    const currentUrl = wc.getURL();

    if (isExternalSignal(targetUrl)) {
      event.preventDefault();
      if (signalHostAllowed(currentUrl, this.testHomeActive)) {
        const ext = parseExternalSignal(targetUrl);
        if (ext) {
          this.onOpenExternal?.(ext);
        }
      }
      return;
    }

    const switchTarget = parseSwitchSignal(targetUrl);
    if (switchTarget !== null) {
      event.preventDefault();
      if (signalHostAllowed(currentUrl, this.testHomeActive)) {
        this.onSwitchSignal?.(switchTarget);
      }
      return;
    }

    if (isRadarSignal(targetUrl)) {
      event.preventDefault();
      if (radarHostAllowed(currentUrl, this.testHomeActive)) {
        const signal = parseRadarSignal(targetUrl);
        if (signal) {
          this.onRadarSignal?.(entry.accountId, signal);
        }
      }
      return;
    }

    if (isApproveSignal(targetUrl)) {
      event.preventDefault();
      if (radarHostAllowed(currentUrl, this.testHomeActive)) {
        const signal = parseApproveSignal(targetUrl);
        if (signal) {
          this.onApproveSignal?.(entry.accountId, signal, currentUrl);
        }
      }
      return;
    }

    if (navigationOutcome(targetUrl, this.testHomeActive) !== 'allow_in_app') {
      event.preventDefault();
    }
  }

  private attachAuthPopup(entry: ManagedAccountView, popup: Electron.BrowserWindow): void {
    popup.setMenu(null);
    popup.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    popup.webContents.setWindowOpenHandler(({ url }) => {
      const ext = externalTarget(url);
      if (ext) {
        this.onOpenExternal?.(ext);
      }
      return { action: 'deny' };
    });

    const guardPopupNav = (event: Electron.Event, targetUrl: string): void => {
      const currentUrl = popup.webContents.getURL();
      if (isExternalSignal(targetUrl)) {
        event.preventDefault();
        if (signalHostAllowed(currentUrl, this.testHomeActive)) {
          const ext = parseExternalSignal(targetUrl);
          if (ext) {
            this.onOpenExternal?.(ext);
          }
        }
        return;
      }
      if (isRadarSignal(targetUrl) || isApproveSignal(targetUrl)) {
        event.preventDefault();
        return;
      }
      if (navigationOutcome(targetUrl, this.testHomeActive) !== 'allow_in_app') {
        event.preventDefault();
      }
    };

    popup.webContents.on('will-navigate', (event, targetUrl) => {
      guardPopupNav(event, targetUrl);
    });
    popup.webContents.on('will-redirect', (event, targetUrl, _isInPlace, isMainFrame) => {
      if (isMainFrame !== false) {
        guardPopupNav(event, targetUrl);
      }
    });

    let sawAuthHost = false;
    let autoCloseTimer: NodeJS.Timeout | null = null;
    const inspectPopupUrl = (popupUrl: string): void => {
      const host = safeHostOf(popupUrl);
      if (host && isAuthPopupHost(host) && !isMuseHost(host)) {
        sawAuthHost = true;
      }
      if (sawAuthHost && isPersistableAccountUrl(popupUrl, this.testHomeActive)) {
        if (autoCloseTimer === null) {
          autoCloseTimer = setTimeout(() => {
            autoCloseTimer = null;
            if (!popup.isDestroyed()) {
              popup.close();
            }
          }, 500);
          autoCloseTimer.unref?.();
        }
      }
    };

    popup.webContents.on('did-navigate', (_event, url) => {
      inspectPopupUrl(url);
    });
    popup.webContents.on('did-finish-load', () => {
      if (!popup.webContents.isDestroyed()) {
        inspectPopupUrl(popup.webContents.getURL());
      }
    });

    entry.popups.add(popup);
    popup.on('closed', () => {
      if (autoCloseTimer !== null) {
        clearTimeout(autoCloseTimer);
        autoCloseTimer = null;
      }
      entry.popups.delete(popup);
    });
  }

  private emitUrlChange(entry: ManagedAccountView, url: string): void {
    if (!url) {
      return;
    }
    this.onNavigationChange?.(entry.accountId);
    if (!isPersistableAccountUrl(url, this.testHomeActive)) {
      return;
    }
    if (entry.record.lastUrl === url) {
      return;
    }
    entry.record.lastUrl = url;
    this.onUrlChange?.(entry.accountId, url);
  }

  private resolveStartUrl(record: DeckAccountRecord): string {
    if (
      record.lastUrl &&
      isPersistableAccountUrl(record.lastUrl, this.testHomeActive) &&
      navigationOutcome(record.lastUrl, this.testHomeActive) === 'allow_in_app'
    ) {
      return record.lastUrl;
    }
    return MUSE_HOME_URL;
  }

  private ensureSessionPrepared(entry: ManagedAccountView): Promise<void> {
    if (entry.sessionPrepared || !this.onPrepareSession) {
      entry.sessionPrepared = true;
      return Promise.resolve();
    }
    if (entry.preparePromise) {
      return entry.preparePromise;
    }
    const sess = this.ensureSessionConfigured(entry.accountId);
    const p = Promise.resolve(this.onPrepareSession(entry.accountId, sess))
      .then(() => {
        entry.sessionPrepared = true;
        entry.preparePromise = null;
      })
      .catch((err) => {
        entry.preparePromise = null;
        throw err;
      });
    entry.preparePromise = p;
    return p;
  }

  private reloadEntryToTarget(
    entry: ManagedAccountView,
    opts?: { forceLoadUrl?: boolean }
  ): void {
    const wc = entry.view.webContents;
    if (wc.isDestroyed()) {
      return;
    }
    const startUrl = this.resolveStartUrl(entry.record);
    const currentUrl = wc.getURL();
    entry.navGen += 1;
    const targetGen = entry.navGen;
    entry.activeLoadGen = targetGen;
    entry.failedLoadGen = null;

    const executeLoad = (): void => {
      if (
        this.views.get(entry.accountId) !== entry ||
        wc.isDestroyed() ||
        !entry.routeOpen ||
        entry.needsReloadOnResume ||
        entry.navGen !== targetGen
      ) {
        return;
      }
      entry.activeLoadGen = targetGen;
      const liveUrl = wc.getURL();
      if (
        opts?.forceLoadUrl ||
        entry.loadFailed ||
        !liveUrl ||
        liveUrl === 'about:blank' ||
        liveUrl.startsWith('chrome-error://')
      ) {
        void wc.loadURL(startUrl);
      } else {
        wc.reload();
      }
    };

    if (!entry.sessionPrepared && this.onPrepareSession) {
      void this.ensureSessionPrepared(entry)
        .then(() => {
          executeLoad();
        })
        .catch((err) => {
          if (
            this.views.get(entry.accountId) === entry &&
            !wc.isDestroyed() &&
            entry.navGen === targetGen &&
            entry.routeOpen
          ) {
            const errObj: DeckLoadError = {
              errorCode: -1,
              errorDescription: err instanceof Error ? err.message : String(err),
              url: startUrl
            };
            entry.loadFailed = true;
            entry.lastLoadError = errObj;
            entry.failedLoadGen = targetGen;
            if (this.activeAccountId === entry.accountId) {
              this.bounds.setActiveView(null);
              this.syncDeckLease();
            }
            this.onLoadFailed?.(entry.accountId, errObj);
          }
        });
      return;
    }

    if (
      opts?.forceLoadUrl ||
      entry.loadFailed ||
      !currentUrl ||
      currentUrl === 'about:blank' ||
      currentUrl.startsWith('chrome-error://')
    ) {
      void wc.loadURL(startUrl);
    } else {
      wc.reload();
    }
  }

  private createViewEntry(record: DeckAccountRecord): ManagedAccountView {
    const { WebContentsView } = this.electronLoader();
    const sess = this.ensureSessionConfigured(record.id);
    const eff = this.resolveEffectiveIsolation(record);

    const view = new WebContentsView({
      webPreferences: {
        session: sess,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: false,
        preload: this.preloadPath,
        additionalArguments: [`--rj-isolation=${encodeIsolationArg(eff)}`]
      }
    });
    if (typeof view.setBackgroundColor === 'function') {
      view.setBackgroundColor('#07080a');
    }

    const entry: ManagedAccountView = {
      accountId: record.id,
      record,
      view,
      popups: new Set(),
      zoomFactor: DEFAULT_ZOOM_FACTOR,
      lastActiveAt: Date.now(),
      loadFailed: false,
      lastLoadError: null,
      failedLoadGen: null,
      needsReloadOnResume: false,
      routeOpen: true,
      navGen: 1,
      activeLoadGen: 1,
      sessionPrepared: !this.onPrepareSession,
      preparePromise: null
    };

    const wc = view.webContents;
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');

    wc.on('will-navigate', (event, targetUrl) => {
      this.handleWillNavigate(entry, event, targetUrl);
    });

    wc.on('will-redirect', (event, targetUrl, _isInPlace, isMainFrame) => {
      if (isMainFrame !== false) {
        this.handleWillNavigate(entry, event, targetUrl);
      }
    });

    wc.setWindowOpenHandler(({ url }) => {
      if (isInAppPopupUrl(url, this.testHomeActive)) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 520,
            height: 700,
            autoHideMenuBar: true,
            backgroundColor: '#07080a',
            webPreferences: {
              session: sess,
              sandbox: true,
              contextIsolation: true,
              nodeIntegration: false,
              webSecurity: true,
              spellcheck: false,
              preload: this.preloadPath,
              additionalArguments: [
                `--rj-isolation=${encodeIsolationArg(this.resolveEffectiveIsolation(entry.record))}`
              ]
            }
          }
        };
      }
      const ext = externalTarget(url);
      if (ext) {
        this.onOpenExternal?.(ext);
      }
      return { action: 'deny' };
    });

    wc.on('did-create-window', (popup) => {
      this.attachAuthPopup(entry, popup);
    });

    wc.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace && entry.routeOpen) {
        entry.activeLoadGen = entry.navGen;
      }
    });

    wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (
        !isMainFrame ||
        errorCode === -3 ||
        !entry.routeOpen ||
        entry.activeLoadGen !== entry.navGen
      ) {
        return;
      }
      const err: DeckLoadError = {
        errorCode,
        errorDescription: String(errorDescription || 'Load failed'),
        url: String(validatedURL || '')
      };
      entry.loadFailed = true;
      entry.lastLoadError = err;
      entry.failedLoadGen = entry.activeLoadGen;
      if (this.activeAccountId === entry.accountId) {
        this.bounds.setActiveView(null);
        this.syncDeckLease();
      }
      this.onLoadFailed?.(entry.accountId, err);
    });

    wc.on('did-finish-load', () => {
      const currentUrl = wc.getURL();
      if (!currentUrl || currentUrl === 'about:blank' || currentUrl.startsWith('chrome-error://')) {
        return;
      }
      if (entry.failedLoadGen !== null && entry.failedLoadGen === entry.activeLoadGen) {
        return;
      }
      if (typeof wc.getZoomFactor === 'function') {
        try {
          entry.zoomFactor = clampZoomFactor(wc.getZoomFactor());
        } catch {
          // Ignore zoom read failure on closing webContents.
        }
      }
      if (entry.loadFailed || entry.lastLoadError || entry.failedLoadGen !== null) {
        entry.loadFailed = false;
        entry.lastLoadError = null;
        entry.failedLoadGen = null;
        if (this.activeAccountId === entry.accountId && entry.routeOpen && !entry.needsReloadOnResume) {
          this.bounds.setActiveView(entry.view);
          this.syncDeckLease();
        }
        this.onLoadRecovered?.(entry.accountId);
      }
      this.onNavigationChange?.(entry.accountId);
    });

    wc.on('dom-ready', () => {
      const latestEff = this.resolveEffectiveIsolation(entry.record);
      void wc.executeJavaScript(buildIsolationReassertScript(latestEff), false).catch(() => undefined);
      void wc.executeJavaScript(buildRadarInitScript(this.testHomeActive), false).catch(() => undefined);
      void wc
        .executeJavaScript(
          buildAutoApproveInitScript(Boolean(entry.record.autoApproveEnabled), this.testHomeActive),
          false
        )
        .catch(() => undefined);
    });

    wc.on('did-navigate', (_event, url) => {
      this.emitUrlChange(entry, url);
    });

    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame) {
        this.emitUrlChange(entry, url);
      }
    });

    wc.on('did-redirect-navigation', (_event, _url, _isInPlace, isMainFrame) => {
      if (isMainFrame) {
        this.onNavigationChange?.(entry.accountId);
      }
    });

    wc.on('render-process-gone', () => {
      this.onRenderProcessGone?.(entry.accountId);
      this.sleepAccount(entry.accountId);
    });

    this.views.set(record.id, entry);
    this.onActiveCountChange?.(this.views.size);

    const startUrl = this.resolveStartUrl(record);
    const initGen = entry.navGen;
    if (this.onPrepareSession) {
      this.ensureSessionPrepared(entry)
        .then(() => {
          if (
            this.views.get(record.id) === entry &&
            !wc.isDestroyed() &&
            entry.routeOpen &&
            !entry.needsReloadOnResume &&
            entry.navGen === initGen
          ) {
            entry.activeLoadGen = initGen;
            void wc.loadURL(startUrl);
          }
        })
        .catch((err) => {
          if (
            this.views.get(record.id) === entry &&
            !wc.isDestroyed() &&
            entry.navGen === initGen &&
            entry.routeOpen
          ) {
            const errObj: DeckLoadError = {
              errorCode: -1,
              errorDescription: err instanceof Error ? err.message : String(err),
              url: startUrl
            };
            entry.loadFailed = true;
            entry.lastLoadError = errObj;
            entry.failedLoadGen = initGen;
            if (this.activeAccountId === entry.accountId) {
              this.bounds.setActiveView(null);
              this.syncDeckLease();
            }
            this.onLoadFailed?.(entry.accountId, errObj);
          }
        });
    } else {
      void wc.loadURL(startUrl);
    }

    return entry;
  }

  getSessionForAccount(accountId: string): Electron.Session {
    return this.ensureSessionConfigured(accountId);
  }

  navigateBack(accountId: string): boolean {
    const entry = this.views.get(accountId);
    if (!entry || entry.view.webContents.isDestroyed()) {
      return false;
    }
    const nav = entry.view.webContents.navigationHistory;
    if (nav && typeof nav.canGoBack === 'function' && nav.canGoBack()) {
      nav.goBack();
      this.onNavigationChange?.(accountId);
      return true;
    }
    return false;
  }

  navigateForward(accountId: string): boolean {
    const entry = this.views.get(accountId);
    if (!entry || entry.view.webContents.isDestroyed()) {
      return false;
    }
    const nav = entry.view.webContents.navigationHistory;
    if (nav && typeof nav.canGoForward === 'function' && nav.canGoForward()) {
      nav.goForward();
      this.onNavigationChange?.(accountId);
      return true;
    }
    return false;
  }

  reloadAccount(accountId: string, opts?: { routeOpen?: boolean }): boolean {
    const entry = this.views.get(accountId);
    if (opts?.routeOpen === false) {
      if (entry) {
        entry.routeOpen = false;
        entry.needsReloadOnResume = true;
        entry.navGen += 1;
      }
      if (this.activeAccountId === accountId) {
        this.bounds.setActiveView(null);
        this.syncDeckLease();
      }
      return false;
    }
    if (!entry || entry.view.webContents.isDestroyed()) {
      return false;
    }
    const wasFailed = entry.loadFailed || entry.failedLoadGen !== null;
    entry.routeOpen = true;
    entry.loadFailed = false;
    entry.lastLoadError = null;
    entry.failedLoadGen = null;
    entry.needsReloadOnResume = false;
    if (this.activeAccountId === accountId) {
      this.bounds.setActiveView(entry.view);
      this.syncDeckLease();
    }
    this.reloadEntryToTarget(entry, { forceLoadUrl: wasFailed });
    return true;
  }

  getLoadError(accountId: string): DeckLoadError | null {
    const err = this.views.get(accountId)?.lastLoadError;
    return err ? { ...err } : null;
  }

  loadAccountUrl(accountId: string, url: string): boolean {
    const entry = this.views.get(accountId);
    if (!entry || entry.view.webContents.isDestroyed()) {
      return false;
    }
    if (navigationOutcome(url, this.testHomeActive) !== 'allow_in_app') {
      return false;
    }
    entry.navGen += 1;
    entry.activeLoadGen = entry.navGen;
    entry.failedLoadGen = null;
    void entry.view.webContents.loadURL(url);
    return true;
  }

  getZoom(accountId: string): number {
    return this.views.get(accountId)?.zoomFactor ?? DEFAULT_ZOOM_FACTOR;
  }

  getNavigationState(
    accountId: string
  ): { url: string; canGoBack: boolean; canGoForward: boolean } | null {
    const entry = this.views.get(accountId);
    if (!entry || entry.view.webContents.isDestroyed()) {
      return null;
    }
    const wc = entry.view.webContents;
    const nav = wc.navigationHistory;
    return {
      url: wc.getURL() || entry.record.lastUrl || MUSE_HOME_URL,
      canGoBack: Boolean(nav && typeof nav.canGoBack === 'function' && nav.canGoBack()),
      canGoForward: Boolean(nav && typeof nav.canGoForward === 'function' && nav.canGoForward())
    };
  }

  activateAccount(
    record: DeckAccountRecord,
    opts?: { routeOpen?: boolean; wake?: boolean }
  ): boolean {
    const wake = opts?.wake ?? true;
    const routeOpen = opts?.routeOpen ?? record.routeOpen ?? true;
    this.activeAccountId = record.id;

    if (!wake) {
      this.bounds.setActiveView(null);
      this.syncDeckLease();
      return false;
    }

    if (!routeOpen) {
      const existing = this.views.get(record.id);
      if (existing) {
        existing.record = { ...existing.record, ...record };
        existing.routeOpen = false;
        existing.needsReloadOnResume = true;
        existing.navGen += 1;
      }
      this.bounds.setActiveView(null);
      this.syncDeckLease();
      return false;
    }

    let entry = this.views.get(record.id);
    if (!entry) {
      this.evictIfNeeded(record.id);
      entry = this.createViewEntry(record);
    } else {
      entry.record = { ...entry.record, ...record };
      entry.routeOpen = true;
      if (entry.loadFailed || entry.failedLoadGen !== null || entry.needsReloadOnResume) {
        const wasFailed = entry.loadFailed || entry.failedLoadGen !== null;
        entry.loadFailed = false;
        entry.lastLoadError = null;
        entry.failedLoadGen = null;
        entry.needsReloadOnResume = false;
        this.reloadEntryToTarget(entry, { forceLoadUrl: wasFailed });
      }
    }
    entry.lastActiveAt = Date.now();
    this.bounds.setActiveView(entry.view);
    this.syncDeckLease();
    return true;
  }

  syncAccountRouteOpen(record: DeckAccountRecord, routeOpen: boolean): boolean {
    if (!routeOpen) {
      const existing = this.views.get(record.id);
      if (existing) {
        existing.routeOpen = false;
        existing.needsReloadOnResume = true;
        existing.navGen += 1;
      }
      if (this.activeAccountId === record.id) {
        this.bounds.setActiveView(null);
        this.syncDeckLease();
      }
      return false;
    }
    const existing = this.views.get(record.id);
    if (existing) {
      existing.routeOpen = true;
    }
    if (this.activeAccountId === record.id) {
      return this.activateAccount(record, { routeOpen: true });
    }
    return true;
  }

  markScopeViewsNeedReload(accountIds: readonly string[]): void {
    for (const id of accountIds) {
      const entry = this.views.get(id);
      if (entry) {
        entry.routeOpen = false;
        entry.needsReloadOnResume = true;
        entry.navGen += 1;
      }
      if (this.activeAccountId === id) {
        this.bounds.setActiveView(null);
        this.syncDeckLease();
      }
    }
  }

  wakeAccount(record: DeckAccountRecord): void {
    if (!this.views.has(record.id)) {
      this.evictIfNeeded(record.id);
      this.createViewEntry(record);
    }
  }

  sleepAccount(accountId: string): boolean {
    if (this.activeAccountId === accountId) {
      this.activeAccountId = null;
      this.bounds.setActiveView(null);
      this.syncDeckLease();
    } else if (this.activeDeckLease?.accountId === accountId || this.pendingDeckLeaseAccountId === accountId) {
      this.releaseDeckLease();
    }

    const entry = this.views.get(accountId);
    if (!entry) {
      return false;
    }
    for (const popup of entry.popups) {
      if (!popup.isDestroyed()) {
        popup.destroy();
      }
    }
    entry.popups.clear();

    this.views.delete(accountId);
    try {
      const wc = entry.view.webContents;
      if (!wc.isDestroyed()) {
        (wc as unknown as { close?: () => void }).close?.();
      }
    } catch {
      // Ignore teardown errors on already-destroyed webContents.
    }
    this.onActiveCountChange?.(this.views.size);
    this.onViewClosed?.(accountId);
    return true;
  }

  sleepIdleAccounts(idleTimeoutMs: number, now: number = Date.now()): string[] {
    const slept: string[] = [];
    for (const entry of Array.from(this.views.values())) {
      if (
        shouldAutoSleep(
          entry.lastActiveAt,
          now,
          idleTimeoutMs,
          entry.accountId === this.activeAccountId,
          Boolean(entry.record.pinned)
        )
      ) {
        if (this.sleepAccount(entry.accountId)) {
          slept.push(entry.accountId);
        }
      }
    }
    return slept;
  }

  setZoom(accountId: string, factor: number): number | null {
    const entry = this.views.get(accountId);
    if (!entry) {
      return null;
    }
    const clamped = clampZoomFactor(factor);
    entry.zoomFactor = clamped;
    entry.view.webContents.setZoomFactor(clamped);
    return clamped;
  }

  zoomIn(accountId: string): number | null {
    const entry = this.views.get(accountId);
    if (!entry) {
      return null;
    }
    return this.setZoom(accountId, entry.zoomFactor + ZOOM_STEP);
  }

  zoomOut(accountId: string): number | null {
    const entry = this.views.get(accountId);
    if (!entry) {
      return null;
    }
    return this.setZoom(accountId, entry.zoomFactor - ZOOM_STEP);
  }

  resetZoom(accountId: string): number | null {
    return this.setZoom(accountId, DEFAULT_ZOOM_FACTOR);
  }

  updateIsolation(accountId: string, updated: Partial<DeckAccountRecord>): void {
    const entry = this.views.get(accountId);
    if (!entry) {
      return;
    }
    entry.record = { ...entry.record, ...updated };
    const eff = this.resolveEffectiveIsolation(entry.record);
    void entry.view.webContents
      .executeJavaScript(buildIsolationUpdateAndReloadScript(eff), false)
      .catch(() => undefined);
  }

  getAccountUrl(accountId: string): string | null {
    const entry = this.views.get(accountId);
    if (!entry || entry.view.webContents.isDestroyed()) {
      return null;
    }
    return entry.view.webContents.getURL();
  }

  evalInAccount(accountId: string, script: string): boolean {
    const entry = this.views.get(accountId);
    if (!entry || entry.view.webContents.isDestroyed()) {
      return false;
    }
    void entry.view.webContents.executeJavaScript(script, false).catch(() => undefined);
    return true;
  }

  updateAutoApprove(accountId: string, enabled: boolean): void {
    const entry = this.views.get(accountId);
    if (!entry) {
      return;
    }
    entry.record.autoApproveEnabled = Boolean(enabled);
    if (!entry.view.webContents.isDestroyed()) {
      void entry.view.webContents
        .executeJavaScript(buildAutoApproveUpdateScript(Boolean(enabled), this.testHomeActive), false)
        .catch(() => undefined);
    }
  }

  disposeAll(): void {
    this.releaseDeckLease();
    this.unsubscribeLease?.();
    this.unsubscribeLease = null;
    this.bounds.detachAll();
    this.bounds.setActiveView(null);
    for (const id of Array.from(this.views.keys())) {
      this.sleepAccount(id);
    }
    this.activeAccountId = null;
  }
}

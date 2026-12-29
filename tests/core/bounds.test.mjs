import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  TITLEBAR_HEIGHT,
  ICON_RAIL_WIDTH,
  HUD_FOOTER_HEIGHT,
  clampBounds,
  DeckBoundsController
} = require('../../electron/dist/deck/bounds.js');
const {
  MUSE_HOME_URL,
  MIN_ZOOM_FACTOR,
  MAX_ZOOM_FACTOR,
  DEFAULT_ZOOM_FACTOR,
  DeckManager,
  clampZoomFactor,
  isInAppPopupUrl,
  isPersistableAccountUrl,
  partitionForAccount,
  resolveDeckDownloadDir,
  sanitizeChromeUserAgent,
  shouldAutoSleep
} = require('../../electron/dist/deck/deckManager.js');
const { DownloadFinalizer } = require('../../electron/dist/deck/downloadFinalizer.js');
const { AccountLeaseCoordinator } = require('../../electron/dist/workforce/lease.js');

function makeFakeHost(width, height) {
  const events = [];
  const children = new Set();
  return {
    events,
    children,
    size: { width, height },
    getContentBounds() {
      return { width: this.size.width, height: this.size.height };
    },
    addChildView(view) {
      children.add(view);
      events.push(['add', view.id]);
    },
    removeChildView(view) {
      children.delete(view);
      events.push(['remove', view.id]);
    }
  };
}

function makeFakeView(id) {
  return {
    id,
    boundsHistory: [],
    setBounds(rect) {
      this.boundsHistory.push(rect);
    }
  };
}

test('clampBounds clamps strictly inside titlebar, icon rail, sidebar, toolbar, and HUD footer', () => {
  assert.deepEqual(clampBounds(1000, 700), {
    x: ICON_RAIL_WIDTH,
    y: TITLEBAR_HEIGHT,
    width: 1000 - ICON_RAIL_WIDTH,
    height: 700 - TITLEBAR_HEIGHT - HUD_FOOTER_HEIGHT
  });

  // Expanded sidebar and toolbar with fractional DPI dimensions.
  assert.deepEqual(
    clampBounds(1280.9, 820.7, { sidebarWidth: 240.6, toolbarHeight: 40.4 }),
    { x: 288, y: 76, width: 992, height: 698 }
  );

  // Tiny/negative/NaN windows clamp to zero area safely without negative widths/heights.
  assert.deepEqual(clampBounds(20, 30), { x: 20, y: 30, width: 0, height: 0 });
  assert.deepEqual(clampBounds(-50, Number.NaN), { x: 0, y: 0, width: 0, height: 0 });
});

test('DeckBoundsController detaches on non-deck routes, overlays, nested push/pop, and zero size', () => {
  const host = makeFakeHost(1000, 700);
  const viewA = makeFakeView('a');
  const viewB = makeFakeView('b');
  const ctrl = new DeckBoundsController();

  ctrl.setHost(host);
  ctrl.setActiveView(viewA);
  assert.equal(ctrl.getState().attached, true);
  assert.equal(host.children.has(viewA), true);
  assert.deepEqual(viewA.boundsHistory.at(-1), { x: 48, y: 36, width: 952, height: 618 });

  // Switch active view detaches previous and attaches next.
  ctrl.setActiveView(viewB);
  assert.equal(host.children.has(viewA), false);
  assert.equal(host.children.has(viewB), true);

  // Switching route off deck hides view immediately.
  ctrl.setRoute('settings');
  assert.equal(ctrl.getState().attached, false);
  assert.equal(host.children.size, 0);

  // Returning to deck reattaches cleanly.
  ctrl.setRoute('deck');
  assert.equal(ctrl.getState().attached, true);
  assert.equal(host.children.has(viewB), true);

  // Overlay flag and nested push/pop guard modal stacking.
  ctrl.setOverlayOpen(true);
  assert.equal(ctrl.getState().attached, false);
  ctrl.pushOverlay();
  ctrl.setOverlayOpen(false);
  assert.equal(ctrl.getState().attached, false, 'nested overlayCount > 0 keeps view hidden');
  ctrl.popOverlay();
  assert.equal(ctrl.getState().attached, true);

  // Resize updates bounds; zero-size detaches safely.
  host.size = { width: 1200, height: 800 };
  ctrl.syncBounds();
  assert.deepEqual(viewB.boundsHistory.at(-1), { x: 48, y: 36, width: 1152, height: 718 });

  host.size = { width: 40, height: 40 };
  ctrl.syncBounds();
  assert.equal(ctrl.getState().attached, false);

  // detachAll removes view even when restored.
  host.size = { width: 1000, height: 700 };
  ctrl.syncBounds();
  assert.equal(ctrl.getState().attached, true);
  ctrl.detachAll();
  assert.equal(ctrl.getState().attached, false);
  assert.equal(host.children.size, 0);
});

test('DeckManager pure helpers clamp zoom, sanitize partitions, and evaluate auto-sleep', () => {
  assert.equal(clampZoomFactor(0.1), MIN_ZOOM_FACTOR);
  assert.equal(clampZoomFactor(5.0), MAX_ZOOM_FACTOR);
  assert.equal(clampZoomFactor(Number.NaN), DEFAULT_ZOOM_FACTOR);
  assert.equal(clampZoomFactor(1.156), 1.16);

  assert.equal(partitionForAccount('acc-01'), 'persist:acc-acc-01');
  assert.equal(partitionForAccount('my/acc:1'), 'persist:acc-my_acc_1');
  assert.throws(() => partitionForAccount('   '), /Account ID/);

  const now = 1_000_000;
  assert.equal(shouldAutoSleep(now - 60_000, now, 30_000, false, false), true);
  assert.equal(shouldAutoSleep(now - 10_000, now, 30_000, false, false), false);
  assert.equal(shouldAutoSleep(now - 60_000, now, 30_000, true, false), false);
  assert.equal(shouldAutoSleep(now - 60_000, now, 30_000, false, true), false);
  assert.equal(shouldAutoSleep(now - 60_000, now, 0, false, false), false);
  assert.equal(shouldAutoSleep(null, now, 30_000, false, false), false);
});

function makeFakeElectron() {
  const createdViews = [];
  const sessions = new Map();
  const makeSession = (partition) => {
    if (!sessions.has(partition)) {
      const sess = {
        partition,
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) rj-musmul/0.1.0 Chrome/136.0.0.0 Electron/45.6.1 Safari/537.36',
        getUserAgent() {
          return this.userAgent;
        },
        setUserAgent(ua) {
          this.userAgent = ua;
        },
        setPermissionCheckHandler() {},
        setPermissionRequestHandler() {},
        on() {}
      };
      sessions.set(partition, sess);
    }
    return sessions.get(partition);
  };
  class FakeWebContentsView {
    constructor(opts) {
      this.opts = opts;
      this.backgroundColor = null;
      this.listeners = new Map();
      this.loads = [];
      this.reloads = 0;
      this.currentUrl = '';
      this.visibleHistory = [];
      this.invalidateCount = 0;
      this.windowOpenHandler = null;
      this.canBack = false;
      this.canForward = false;
      this.backCalls = 0;
      this.forwardCalls = 0;
      this.zoomFactor = 1.0;
      const self = this;
      this.webContents = {
        navigationHistory: {
          canGoBack: () => self.canBack,
          canGoForward: () => self.canForward,
          goBack: () => {
            self.backCalls += 1;
          },
          goForward: () => {
            self.forwardCalls += 1;
          }
        },
        setWebRTCIPHandlingPolicy() {},
        setWindowOpenHandler(fn) {
          self.windowOpenHandler = fn;
        },
        on(event, fn) {
          const list = self.listeners.get(event) || [];
          list.push(fn);
          self.listeners.set(event, list);
        },
        emit(event, ...args) {
          for (const fn of self.listeners.get(event) || []) {
            fn(...args);
          }
        },
        getURL: () => self.currentUrl,
        loadURL: async (url) => {
          self.loads.push(url);
          self.currentUrl = url;
        },
        reload: () => {
          self.reloads += 1;
        },
        invalidate: () => {
          self.invalidateCount += 1;
        },
        executeJavaScript: async () => undefined,
        getZoomFactor: () => self.zoomFactor,
        setZoomFactor(z) {
          self.zoomFactor = z;
        },
        isDestroyed: () => false,
        close() {}
      };
      createdViews.push(this);
    }
    setBackgroundColor(color) {
      this.backgroundColor = color;
    }
    setVisible(v) {
      this.visibleHistory.push(Boolean(v));
    }
    setBounds() {}
  }
  return {
    createdViews,
    sessions,
    loader: () => ({
      session: { fromPartition: makeSession },
      WebContentsView: FakeWebContentsView,
      BrowserWindow: class {}
    })
  };
}

test('DeckManager guards blocked viewport, sets #07080a background, handles did-fail-load, and clears blocked activeAccountId on sleep', () => {
  const host = makeFakeHost(1280, 820);
  const bounds = new DeckBoundsController();
  bounds.setHost(host);
  const downloads = new DownloadFinalizer();
  const fake = makeFakeElectron();
  const loadErrors = [];
  const recovered = [];

  const mgr = new DeckManager({
    bounds,
    downloads,
    downloadDir: '.',
    electronLoader: fake.loader,
    onLoadFailed: (id, err) => loadErrors.push({ id, err }),
    onLoadRecovered: (id) => recovered.push(id)
  });

  // Activating while blocked selects account without creating or attaching any view.
  const openedBlocked = mgr.activateAccount({ id: 'a1', name: 'A1' }, { routeOpen: false });
  assert.equal(openedBlocked, false);
  assert.equal(mgr.getActiveAccountId(), 'a1');
  assert.equal(mgr.getActiveViewCount(), 0);
  assert.equal(bounds.getState().attached, false);
  assert.equal(fake.createdViews.length, 0);

  // Sleeping a blocked active account with no view clears activeAccountId cleanly.
  mgr.sleepAccount('a1');
  assert.equal(mgr.getActiveAccountId(), null);

  // Re-activate while blocked, then transition to routeOpen=true.
  mgr.activateAccount({ id: 'a1', name: 'A1' }, { routeOpen: false });
  assert.equal(mgr.getActiveViewCount(), 0);
  assert.equal(mgr.syncAccountRouteOpen({ id: 'a1', name: 'A1' }, true), true);
  assert.equal(mgr.getActiveViewCount(), 1);
  assert.equal(bounds.getState().attached, true);
  const view = fake.createdViews[0];
  assert.equal(view.backgroundColor, '#07080a');

  // Subframe or ERR_ABORTED (-3) must not detach the active view.
  view.webContents.emit('did-fail-load', {}, -130, 'ERR_PROXY_CONNECTION_FAILED', 'https://muse.ai/', false);
  view.webContents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://muse.ai/', true);
  assert.equal(bounds.getState().attached, true);
  assert.equal(mgr.getLoadError('a1'), null);

  // Main-frame load error detaches immediately and records error.
  view.webContents.emit('did-fail-load', {}, -130, 'ERR_PROXY_CONNECTION_FAILED', 'https://muse.ai/', true);
  assert.equal(bounds.getState().attached, false);
  assert.equal(loadErrors.length, 1);
  assert.equal(mgr.getLoadError('a1')?.errorCode, -130);

  // Reloading after a failed load uses loadURL (never wc.reload() on error document) and re-attaches.
  assert.equal(mgr.reloadAccount('a1', { routeOpen: false }), false);
  assert.equal(bounds.getState().attached, false);
  const loadsBeforeReload = view.loads.length;
  assert.equal(mgr.reloadAccount('a1', { routeOpen: true }), true);
  assert.equal(bounds.getState().attached, true);
  assert.equal(mgr.getLoadError('a1'), null);
  assert.equal(view.loads.length, loadsBeforeReload + 1);
  assert.equal(view.reloads, 0);

  // Route drop detaches and marks reload-on-resume; re-opening reloads live view.
  assert.equal(mgr.syncAccountRouteOpen({ id: 'a1', name: 'A1' }, false), false);
  assert.equal(bounds.getState().attached, false);
  assert.equal(mgr.syncAccountRouteOpen({ id: 'a1', name: 'A1' }, true), true);
  assert.equal(bounds.getState().attached, true);
  assert.equal(view.reloads, 1);

  // RC-1: Same-generation did-finish-load on Chromium's empty error document (even with currentUrl='https://muse.ai/') must NOT recover.
  view.webContents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://muse.ai/', true);
  view.currentUrl = 'chrome-error://chromewebdata/';
  view.webContents.emit('did-finish-load');
  assert.ok(mgr.getLoadError('a1'));
  view.currentUrl = 'https://muse.ai/';
  view.webContents.emit('did-finish-load');
  assert.ok(mgr.getLoadError('a1'), 'same-gen did-finish-load must not clear loadError');
  assert.equal(bounds.getState().attached, false);
  assert.deepEqual(recovered, []);

  // After a new navigation starts (loadAccountUrl), did-finish-load DOES recover cleanly.
  assert.equal(mgr.loadAccountUrl('a1', 'https://muse.ai/home'), true);
  view.currentUrl = 'https://muse.ai/home';
  view.webContents.emit('did-finish-load');
  assert.equal(mgr.getLoadError('a1'), null);
  assert.equal(bounds.getState().attached, true);
  assert.deepEqual(recovered, ['a1']);

  mgr.disposeAll();
});

test('2.0c: DeckManager guards onPrepareSession resolution, surfaces rejection, and re-attaches on did-finish-load', async () => {
  const host = makeFakeHost(1280, 820);
  const bounds = new DeckBoundsController();
  bounds.setHost(host);
  const downloads = new DownloadFinalizer();
  const fake = makeFakeElectron();
  const loadErrors = [];
  let releasePrepare;
  let mode = 'hold';

  const mgr = new DeckManager({
    bounds,
    downloads,
    downloadDir: '.',
    electronLoader: fake.loader,
    onPrepareSession: () => {
      if (mode === 'reject') {
        return Promise.reject(new Error('Pin failed'));
      }
      return new Promise((resolve) => {
        releasePrepare = resolve;
      });
    },
    onLoadFailed: (id, err) => loadErrors.push({ id, err })
  });

  // Case 1: route closes before onPrepareSession resolves -> loadURL must NOT run.
  mgr.activateAccount({ id: 'a1', name: 'A1' }, { routeOpen: true });
  const v1 = fake.createdViews[0];
  mgr.markScopeViewsNeedReload(['a1']);
  releasePrepare?.();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(v1.loads.length, 0);

  // Case 2: newer navigation supersedes before onPrepareSession resolves -> initial loadURL skipped.
  mgr.activateAccount({ id: 'a2', name: 'A2' }, { routeOpen: true });
  const v2 = fake.createdViews[1];
  assert.equal(mgr.loadAccountUrl('a2', 'https://muse.ai/thread/new'), true);
  releasePrepare?.();
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(v2.loads, ['https://muse.ai/thread/new']);

  // Case 3: RC-1 same-gen did-finish-load stays detached; new load recovers and re-attaches when routeOpen.
  v2.webContents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://muse.ai/', true);
  assert.equal(bounds.getState().attached, false);
  v2.currentUrl = 'https://muse.ai/';
  v2.webContents.emit('did-finish-load');
  assert.equal(bounds.getState().attached, false, 'same-gen error document finish must stay detached');
  assert.equal(mgr.loadAccountUrl('a2', 'https://muse.ai/thread/recovered'), true);
  v2.currentUrl = 'https://muse.ai/thread/recovered';
  v2.webContents.emit('did-finish-load');
  assert.equal(bounds.getState().attached, true);

  // Case 4: onPrepareSession rejection detaches view and reports load error.
  mode = 'reject';
  mgr.activateAccount({ id: 'a3', name: 'A3' }, { routeOpen: true });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(bounds.getState().attached, false);
  assert.equal(mgr.getLoadError('a3')?.errorDescription, 'Pin failed');
  assert.equal(loadErrors.some((e) => e.id === 'a3'), true);

  mgr.disposeAll();
});

test('2.1: DeckManager activateAccount with wake: false selects sleeping account without creating or attaching a view', () => {
  const host = makeFakeHost(1280, 820);
  const bounds = new DeckBoundsController();
  bounds.setHost(host);
  const downloads = new DownloadFinalizer();
  const fake = makeFakeElectron();

  const mgr = new DeckManager({
    bounds,
    downloads,
    downloadDir: '.',
    electronLoader: fake.loader
  });

  // Activate a1 awake so a view exists and is attached.
  assert.equal(mgr.activateAccount({ id: 'a1', name: 'A1' }, { routeOpen: true }), true);
  assert.equal(mgr.getActiveViewCount(), 1);
  assert.equal(bounds.getState().attached, true);

  // Select sleeping a2 with wake: false -> activeAccountId becomes a2, prior view detaches, zero new views created.
  assert.equal(
    mgr.activateAccount({ id: 'a2', name: 'A2' }, { routeOpen: true, wake: false }),
    false
  );
  assert.equal(mgr.getActiveAccountId(), 'a2');
  assert.equal(mgr.getActiveViewCount(), 1);
  assert.equal(mgr.hasView('a2'), false);
  assert.equal(bounds.getState().attached, false);
  assert.equal(fake.createdViews.length, 1);

  // Explicit wake: true creates and attaches a2.
  assert.equal(
    mgr.activateAccount({ id: 'a2', name: 'A2' }, { routeOpen: true, wake: true }),
    true
  );
  assert.equal(mgr.hasView('a2'), true);
  assert.equal(mgr.getActiveViewCount(), 2);
  assert.equal(bounds.getState().attached, true);

  mgr.disposeAll();
});

test('3.4 RC-2: did-redirect-navigation and ephemeral auth URLs never persist while valid muse.ai URLs deduplicate', () => {
  const host = makeFakeHost(1280, 820);
  const bounds = new DeckBoundsController();
  bounds.setHost(host);
  const downloads = new DownloadFinalizer();
  const fake = makeFakeElectron();
  const urlEvents = [];
  const navEvents = [];

  const mgr = new DeckManager({
    bounds,
    downloads,
    downloadDir: '.',
    electronLoader: fake.loader,
    onUrlChange: (accountId, url) => urlEvents.push({ accountId, url }),
    onNavigationChange: (accountId) => navEvents.push(accountId)
  });

  // Stale non-persistable OAuth lastUrl in DB falls back to MUSE_HOME_URL on boot.
  mgr.activateAccount(
    { id: 'a1', name: 'A1', lastUrl: 'https://www.facebook.com/login/?next=https%3A%2F%2Fmuse.ai' },
    { routeOpen: true }
  );
  const view = fake.createdViews[0];
  assert.deepEqual(view.loads, [MUSE_HOME_URL]);

  // Ephemeral redirects and auth/login URLs must NEVER call onUrlChange.
  view.webContents.emit('did-redirect-navigation', {}, 'https://muse.ai/auth/callback?code=abc&state=1', false, true);
  view.webContents.emit('did-navigate', {}, 'https://muse.ai/login');
  view.webContents.emit('did-navigate', {}, 'https://accounts.google.com/o/oauth2/v2/auth');
  view.webContents.emit('did-navigate', {}, 'https://muse.ai/?code=one-time-token');
  assert.deepEqual(urlEvents, []);
  assert.ok(navEvents.length >= 3, 'live navigation changes should still notify toolbar');

  // Persistable muse.ai workspace URLs emit once and deduplicate across did-navigate / did-navigate-in-page.
  view.webContents.emit('did-navigate', {}, 'https://muse.ai/thread/1');
  view.webContents.emit('did-navigate', {}, 'https://muse.ai/thread/1');
  view.webContents.emit('did-navigate-in-page', {}, 'https://muse.ai/thread/1', true);
  view.webContents.emit('did-navigate-in-page', {}, '', true);
  view.webContents.emit('did-navigate-in-page', {}, 'https://muse.ai/thread/2', false);
  view.webContents.emit('did-navigate-in-page', {}, 'https://muse.ai/thread/2', true);
  assert.deepEqual(urlEvents, [
    { accountId: 'a1', url: 'https://muse.ai/thread/1' },
    { accountId: 'a1', url: 'https://muse.ai/thread/2' }
  ]);

  assert.equal(isPersistableAccountUrl('https://muse.ai/chat/123'), true);
  assert.equal(isPersistableAccountUrl('https://muse.ai/auth/callback'), false);
  assert.equal(isPersistableAccountUrl('https://muse.ai/?state=xyz'), false);
  assert.equal(isPersistableAccountUrl('https://meta.com/aymh'), false);

  mgr.disposeAll();
});

test('2.2 P2D-13: did-fail-load is guarded by navGen/activeLoadGen and routeOpen', async () => {
  const host = makeFakeHost(1280, 820);
  const bounds = new DeckBoundsController();
  bounds.setHost(host);
  const downloads = new DownloadFinalizer();
  const fake = makeFakeElectron();
  const loadErrors = [];
  let rejectPrepare;

  const mgr = new DeckManager({
    bounds,
    downloads,
    downloadDir: '.',
    electronLoader: fake.loader,
    onPrepareSession: (accountId) => {
      if (accountId === 'a3') {
        return new Promise((_resolve, reject) => {
          rejectPrepare = reject;
        });
      }
      return undefined;
    },
    onLoadFailed: (id, err) => loadErrors.push({ id, err })
  });

  mgr.activateAccount({ id: 'a1', name: 'A1' }, { routeOpen: true });
  mgr.activateAccount({ id: 'a2', name: 'A2' }, { routeOpen: true });
  const v1 = fake.createdViews[0];
  const v2 = fake.createdViews[1];

  // syncAccountRouteOpen(false) invalidates navGen; stale did-fail-load is ignored even after routeOpen resumes without reload.
  mgr.syncAccountRouteOpen({ id: 'a1', name: 'A1' }, false);
  v1.webContents.emit('did-fail-load', {}, -130, 'ERR_PROXY_CONNECTION_FAILED', 'https://muse.ai/', true);
  mgr.syncAccountRouteOpen({ id: 'a1', name: 'A1' }, true);
  v1.webContents.emit('did-fail-load', {}, -130, 'ERR_PROXY_CONNECTION_FAILED', 'https://muse.ai/', true);
  assert.equal(loadErrors.length, 0);
  assert.equal(mgr.getLoadError('a1'), null);

  // markScopeViewsNeedReload invalidates navGen on active view; stale did-fail-load is ignored.
  mgr.markScopeViewsNeedReload(['a2']);
  v2.webContents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://muse.ai/', true);
  assert.equal(loadErrors.length, 0);
  assert.equal(mgr.getLoadError('a2'), null);

  // In-place navigation does not re-align activeLoadGen; real main-frame start re-aligns and allows did-fail-load.
  mgr.syncAccountRouteOpen({ id: 'a1', name: 'A1' }, false);
  mgr.syncAccountRouteOpen({ id: 'a1', name: 'A1' }, true);
  v1.webContents.emit('did-start-navigation', {}, 'https://muse.ai/#hash', true, true);
  v1.webContents.emit('did-fail-load', {}, -130, 'ERR_PROXY_CONNECTION_FAILED', 'https://muse.ai/', true);
  assert.equal(loadErrors.length, 0);

  v1.webContents.emit('did-start-navigation', {}, 'https://muse.ai/fresh', false, true);
  v1.webContents.emit('did-fail-load', {}, -130, 'ERR_PROXY_CONNECTION_FAILED', 'https://muse.ai/fresh', true);
  assert.equal(loadErrors.length, 1);
  assert.equal(loadErrors[0].id, 'a1');
  assert.equal(mgr.getLoadError('a1')?.errorCode, -130);

  // Explicit loadAccountUrl advances both navGen and activeLoadGen so new load failures surface.
  assert.equal(mgr.loadAccountUrl('a1', 'https://muse.ai/next'), true);
  v1.webContents.emit('did-fail-load', {}, -106, 'ERR_INTERNET_DISCONNECTED', 'https://muse.ai/next', true);
  assert.equal(loadErrors.length, 2);
  assert.equal(mgr.getLoadError('a1')?.errorCode, -106);

  // Stale onPrepareSession rejection after loadAccountUrl bumped navGen is ignored.
  mgr.activateAccount({ id: 'a3', name: 'A3' }, { routeOpen: true });
  assert.equal(mgr.loadAccountUrl('a3', 'https://muse.ai/override'), true);
  rejectPrepare?.(new Error('Stale prepare error'));
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(mgr.getLoadError('a3'), null);
  assert.equal(loadErrors.length, 2);

  mgr.disposeAll();
});

test('2.2 P2D-13: getViewAccounting reports totalViews, pinned overflow, and detachedBlockedViews', () => {
  const host = makeFakeHost(1280, 820);
  const bounds = new DeckBoundsController();
  bounds.setHost(host);
  const downloads = new DownloadFinalizer();
  const fake = makeFakeElectron();

  const mgr = new DeckManager({
    bounds,
    downloads,
    downloadDir: '.',
    maxActiveViews: 2,
    electronLoader: fake.loader
  });

  assert.deepEqual(mgr.getViewAccounting(), {
    totalViews: 0,
    pinnedViews: 0,
    detachedBlockedViews: 0,
    maxActiveViews: 2
  });

  // 3 pinned accounts exceed maxActiveViews=2 because pinned views are exempt from LRU eviction.
  mgr.activateAccount({ id: 'p1', name: 'P1', pinned: true }, { routeOpen: true });
  mgr.activateAccount({ id: 'p2', name: 'P2', pinned: true }, { routeOpen: true });
  mgr.activateAccount({ id: 'p3', name: 'P3', pinned: true }, { routeOpen: true });

  assert.deepEqual(mgr.getViewAccounting(), {
    totalViews: 3,
    pinnedViews: 3,
    detachedBlockedViews: 0,
    maxActiveViews: 2
  });

  // Blocking p1 and marking p2 for reload yields 2 detachedBlockedViews.
  mgr.syncAccountRouteOpen({ id: 'p1', name: 'P1', pinned: true }, false);
  mgr.markScopeViewsNeedReload(['p2']);

  assert.deepEqual(mgr.getViewAccounting(), {
    totalViews: 3,
    pinnedViews: 3,
    detachedBlockedViews: 2,
    maxActiveViews: 2
  });

  // Adding an unpinned account still keeps all 3 pinned views (overflow to 4).
  mgr.activateAccount({ id: 'u1', name: 'U1', pinned: false }, { routeOpen: true });
  assert.deepEqual(mgr.getViewAccounting(), {
    totalViews: 4,
    pinnedViews: 3,
    detachedBlockedViews: 2,
    maxActiveViews: 2
  });

  mgr.disposeAll();
});

test('3.4 RC-3 & RC-4: UA stripping, window.opener auth popup auto-close, will-redirect, reload prepare guard, repaint, and render-process-gone', async () => {
  const host = makeFakeHost(1280, 820);
  const bounds = new DeckBoundsController();
  bounds.setHost(host);
  const downloads = new DownloadFinalizer();
  const fake = makeFakeElectron();
  const navChanges = [];
  const goneEvents = [];
  const externalUrls = [];
  let releasePrepare;

  assert.equal(
    sanitizeChromeUserAgent(
      'Mozilla/5.0 Chrome/136.0.0.0 rj-musmul/0.1.0 Electron/45.6.1 Safari/537.36'
    ),
    'Mozilla/5.0 Chrome/136.0.0.0 Safari/537.36'
  );

  const mgr = new DeckManager({
    bounds,
    downloads,
    downloadDir: '.',
    electronLoader: fake.loader,
    onPrepareSession: () =>
      new Promise((resolve) => {
        releasePrepare = resolve;
      }),
    onNavigationChange: (id) => navChanges.push(id),
    onRenderProcessGone: (id) => goneEvents.push(id),
    onOpenExternal: (u) => externalUrls.push(u)
  });

  mgr.activateAccount({ id: 'a1', name: 'A1' }, { routeOpen: true });
  const view = fake.createdViews[0];
  const sess = fake.sessions.get('persist:acc-a1');
  assert.ok(!sess.userAgent.includes('Electron/'), 'session UA must strip Electron token');
  assert.ok(!sess.userAgent.includes('rj-musmul/'), 'session UA must strip app token');

  // DeckBoundsController calls setVisible(true) and invalidate() on initial attach.
  assert.equal(view.visibleHistory.at(-1), true);
  assert.equal(view.invalidateCount, 1);

  // RC-4: Reload while onPrepareSession is still pending must wait until prepare resolves.
  assert.equal(mgr.reloadAccount('a1', { routeOpen: true }), true);
  assert.equal(view.loads.length, 0, 'reload must not loadURL before onPrepareSession completes');
  releasePrepare?.();
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(view.loads, [MUSE_HOME_URL]);

  // RC-3: setWindowOpenHandler allows auth popups & about:blank (preserving window.opener) and denies external links.
  const googleRes = view.windowOpenHandler({ url: 'https://accounts.google.com/signin' });
  assert.equal(googleRes.action, 'allow');
  assert.equal(googleRes.overrideBrowserWindowOptions.webPreferences.sandbox, true);
  assert.equal(view.windowOpenHandler({ url: 'about:blank' }).action, 'allow');
  assert.equal(view.windowOpenHandler({ url: 'https://example.com/blog' }).action, 'deny');
  assert.deepEqual(externalUrls, ['https://example.com/blog']);

  // RC-3: did-create-window guards popup will-redirect and auto-closes after returning from auth host to muse.ai.
  const popupListeners = new Map();
  const popupWinListeners = new Map();
  let popupClosed = false;
  let popupUrl = 'https://accounts.google.com/signin';
  const fakePopup = {
    setMenu() {},
    isDestroyed: () => popupClosed,
    close() {
      popupClosed = true;
      for (const fn of popupWinListeners.get('closed') || []) fn();
    },
    destroy() {
      popupClosed = true;
    },
    on(evt, fn) {
      const list = popupWinListeners.get(evt) || [];
      list.push(fn);
      popupWinListeners.set(evt, list);
    },
    webContents: {
      setWebRTCIPHandlingPolicy() {},
      setWindowOpenHandler() {},
      isDestroyed: () => popupClosed,
      getURL: () => popupUrl,
      on(evt, fn) {
        const list = popupListeners.get(evt) || [];
        list.push(fn);
        popupListeners.set(evt, list);
      }
    }
  };
  view.webContents.emit('did-create-window', fakePopup);
  // Disallowed main-frame redirect in popup is prevented.
  let popupRedirectPrevented = false;
  for (const fn of popupListeners.get('will-redirect') || []) {
    fn({ preventDefault: () => { popupRedirectPrevented = true; } }, 'https://evil.example.org/', false, true);
  }
  assert.equal(popupRedirectPrevented, true);
  // Visit Google auth host then land back on persistable muse.ai -> auto-closes popup.
  for (const fn of popupListeners.get('did-navigate') || []) fn({}, 'https://accounts.google.com/signin');
  popupUrl = 'https://muse.ai/';
  for (const fn of popupListeners.get('did-navigate') || []) fn({}, 'https://muse.ai/');
  await new Promise((r) => setTimeout(r, 560));
  assert.equal(popupClosed, true, 'auth popup should auto-close after returning to muse.ai');

  // RC-3: Main-view will-redirect blocks disallowed host on main frame, ignores subframe.
  let mainRedirectPrevented = false;
  view.webContents.emit(
    'will-redirect',
    { preventDefault: () => { mainRedirectPrevented = true; } },
    'https://evil.example.org/phish',
    false,
    true
  );
  assert.equal(mainRedirectPrevented, true);

  // RC-4: navigateBack / navigateForward / did-finish-load emit onNavigationChange.
  navChanges.length = 0;
  view.canBack = true;
  view.canForward = true;
  assert.equal(mgr.navigateBack('a1'), true);
  assert.equal(mgr.navigateForward('a1'), true);
  view.currentUrl = 'https://muse.ai/thread/9';
  view.webContents.emit('did-finish-load');
  assert.deepEqual(navChanges, ['a1', 'a1', 'a1']);

  // RC-4: render-process-gone fires onRenderProcessGone and detaches view with setVisible(false).
  view.webContents.emit('render-process-gone');
  assert.deepEqual(goneEvents, ['a1']);
  assert.equal(view.visibleHistory.at(-1), false);
  assert.equal(mgr.hasView('a1'), false);

  mgr.disposeAll();
});

test('3.7 K37-02/K37-04/K37-09: did-finish-load syncs persisted zoom, UA strips @rj-musmul/electron, and download dir falls back cleanly', () => {
  // K37-09: dev package UA token stripped cleanly.
  assert.equal(
    sanitizeChromeUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 @rj-musmul/electron/0.1.0-dev.0 Chrome/136.0.0.0 Electron/45.6.1 Safari/537.36'
    ),
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/136.0.0.0 Safari/537.36'
  );

  // K37-02: resolveDeckDownloadDir uses OS downloads when available and falls back to dataDir/downloads when missing.
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'rjmm-dl-fallback-'));
  try {
    const okPath = resolveDeckDownloadDir(() => 'C:\\Users\\demo\\Downloads', tmpData);
    assert.equal(okPath, path.join('C:\\Users\\demo\\Downloads', 'RJ Musmul'));

    const fallbackPath = resolveDeckDownloadDir(() => {
      throw new Error('Failed to get downloads path');
    }, tmpData);
    assert.equal(fallbackPath, path.join(tmpData, 'downloads'));
    assert.equal(fs.existsSync(fallbackPath), true);
  } finally {
    fs.rmSync(tmpData, { recursive: true, force: true });
  }

  // K37-04: did-finish-load reads Chromium persisted per-origin zoom, clamps it, and emits onNavigationChange.
  const host = makeFakeHost(1280, 820);
  const bounds = new DeckBoundsController();
  bounds.setHost(host);
  const downloads = new DownloadFinalizer();
  const fake = makeFakeElectron();
  const navChanges = [];

  const mgr = new DeckManager({
    bounds,
    downloads,
    downloadDir: '.',
    electronLoader: fake.loader,
    onNavigationChange: (id) => navChanges.push({ id, zoom: mgr.getZoom(id) })
  });

  mgr.activateAccount({ id: 'a1', name: 'A1' }, { routeOpen: true });
  const view = fake.createdViews[0];
  assert.equal(mgr.getZoom('a1'), 1.0);

  // Simulate Chromium restoring a 125% per-origin zoom on page load.
  view.currentUrl = 'https://muse.ai/';
  view.zoomFactor = 1.25;
  view.webContents.emit('did-finish-load');
  assert.equal(mgr.getZoom('a1'), 1.25);
  assert.deepEqual(navChanges.at(-1), { id: 'a1', zoom: 1.25 });

  // Out-of-bounds persisted zoom clamps safely to MAX_ZOOM_FACTOR.
  view.zoomFactor = 3.5;
  view.webContents.emit('did-finish-load');
  assert.equal(mgr.getZoom('a1'), MAX_ZOOM_FACTOR);
  assert.deepEqual(navChanges.at(-1), { id: 'a1', zoom: MAX_ZOOM_FACTOR });

  mgr.disposeAll();
});

test('4.6 M-11: DeckManager acquires and releases Deck write lease across activate, switch, overlay, route, sleep, exclusive handoff, and dispose', () => {
  const host = makeFakeHost(1280, 820);
  const bounds = new DeckBoundsController();
  bounds.setHost(host);
  const downloads = new DownloadFinalizer();
  const leases = new AccountLeaseCoordinator();
  const fake = makeFakeElectron();
  const leaseEvents = [];

  const mgr = new DeckManager({
    bounds,
    downloads,
    downloadDir: '.',
    leases,
    electronLoader: fake.loader,
    onLeaseChange: (accountId, summary) => leaseEvents.push({ accountId, ...summary })
  });

  // Activating attached Deck view acquires holdForDeck and blocks exclusive employee/swap leases.
  assert.equal(mgr.activateAccount({ id: 'a1', name: 'A1' }, { routeOpen: true }), true);
  assert.equal(leases.getSummary('a1').deckActive, true);
  assert.equal(mgr.getActiveLeaseSummary()?.deckActive, true);
  assert.equal(mgr.getAccountLeaseMap().a1?.deckActive, true);
  assert.equal(leases.holdForEmployee('a1', { label: 'sync' }), null);
  assert.equal(leases.holdForSwap('a1', { label: 'swap' }), null);

  // Opening an overlay releases the Deck lease; closing re-acquires it.
  bounds.setOverlayOpen(true);
  mgr.syncDeckLease();
  assert.equal(leases.getSummary('a1').deckActive, false);
  assert.equal(mgr.getAccountLeaseMap().a1, undefined);

  bounds.setOverlayOpen(false);
  mgr.syncDeckLease();
  assert.equal(leases.getSummary('a1').deckActive, true);

  // Navigating away from Deck releases the Deck lease; returning re-acquires it.
  bounds.setRoute('settings');
  mgr.syncDeckLease();
  assert.equal(leases.getSummary('a1').deckActive, false);

  bounds.setRoute('deck');
  mgr.syncDeckLease();
  assert.equal(leases.getSummary('a1').deckActive, true);

  // Switching account releases a1 lease and acquires a2 lease.
  assert.equal(mgr.activateAccount({ id: 'a2', name: 'A2' }, { routeOpen: true }), true);
  assert.equal(leases.getSummary('a1').deckActive, false);
  assert.equal(leases.getSummary('a2').deckActive, true);
  assert.equal(mgr.getActiveLeaseSummary()?.accountId, 'a2');

  // Detaching via route drop releases lease; sleeping releases lease.
  mgr.syncAccountRouteOpen({ id: 'a2', name: 'A2' }, false);
  assert.equal(leases.getSummary('a2').deckActive, false);
  mgr.syncAccountRouteOpen({ id: 'a2', name: 'A2' }, true);
  assert.equal(leases.getSummary('a2').deckActive, true);

  mgr.sleepAccount('a2');
  assert.equal(leases.getSummary('a2').deckActive, false);

  // Activating an account while an exclusive swap lease is held surfaces the exclusive lease
  // and automatically claims the Deck lease once the exclusive lease releases.
  const swap = leases.holdForSwap('a3', { label: 'swap-profile' });
  assert.ok(swap);
  assert.equal(mgr.activateAccount({ id: 'a3', name: 'A3' }, { routeOpen: true }), true);
  assert.equal(mgr.getActiveLeaseSummary()?.exclusiveKind, 'swap');
  assert.equal(mgr.getActiveLeaseSummary()?.deckActive, false);

  swap.release();
  assert.equal(leases.getSummary('a3').exclusiveKind, null);
  assert.equal(leases.getSummary('a3').deckActive, true);
  assert.equal(mgr.getActiveLeaseSummary()?.deckActive, true);

  // disposeAll releases remaining Deck lease and stops listening.
  mgr.disposeAll();
  assert.equal(leases.getSummary('a3').deckActive, false);
  assert.ok(leaseEvents.length > 0);
});

test('UP-03/UP-04: isInAppPopupUrl separates OAuth popups from external links and attach permissions stay muse.ai-scoped and route-gated', () => {
  assert.equal(isInAppPopupUrl('about:blank'), true);
  assert.equal(isInAppPopupUrl('https://muse.ai/thread/1'), true);
  assert.equal(isInAppPopupUrl('https://accounts.google.com/o/oauth2/v2/auth'), true);
  assert.equal(isInAppPopupUrl('https://sso.example.org/oauth/authorize?client_id=abc&redirect_uri=https://muse.ai'), true);
  assert.equal(isInAppPopupUrl('https://github.com/openai/whisper'), false);
  assert.equal(isInAppPopupUrl('https://example.com/login'), false);
  assert.equal(isInAppPopupUrl('http://accounts.google.com/signin'), false);

  const host = makeFakeHost(1280, 820);
  const bounds = new DeckBoundsController();
  bounds.setHost(host);
  const downloads = new DownloadFinalizer();
  const fake = makeFakeElectron();
  let allowRoute = true;
  let checkHandler;
  let reqHandler;
  const origLoader = fake.loader;
  const wrappedLoader = () => {
    const api = origLoader();
    return {
      ...api,
      session: {
        fromPartition: (partition) => {
          const sess = api.session.fromPartition(partition);
          sess.setPermissionCheckHandler = (fn) => { checkHandler = fn; };
          sess.setPermissionRequestHandler = (fn) => { reqHandler = fn; };
          return sess;
        }
      }
    };
  };

  const mgr = new DeckManager({
    bounds,
    downloads,
    downloadDir: '.',
    electronLoader: wrappedLoader,
    canGrantMusePagePermission: () => allowRoute
  });
  mgr.activateAccount({ id: 'a1', name: 'A1' }, { routeOpen: true });

  assert.equal(checkHandler({}, 'clipboard-read', 'https://muse.ai/'), true);
  assert.equal(checkHandler({}, 'fileSystem', 'https://muse.ai/'), true);
  assert.equal(checkHandler({}, 'clipboard-read', 'https://evil.example.org/'), false);
  allowRoute = false;
  assert.equal(checkHandler({}, 'clipboard-read', 'https://muse.ai/'), false);
  allowRoute = true;

  let reqResult = null;
  reqHandler({}, 'fileSystem', (ok) => { reqResult = ok; }, { requestingUrl: 'https://muse.ai/' });
  assert.equal(reqResult, true);
  reqHandler({}, 'clipboard-read', (ok) => { reqResult = ok; }, { requestingUrl: 'https://evil.example.org/' });
  assert.equal(reqResult, false);

  mgr.disposeAll();
});

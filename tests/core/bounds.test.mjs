import assert from 'node:assert/strict';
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
  MIN_ZOOM_FACTOR,
  MAX_ZOOM_FACTOR,
  DEFAULT_ZOOM_FACTOR,
  DeckManager,
  clampZoomFactor,
  partitionForAccount,
  shouldAutoSleep
} = require('../../electron/dist/deck/deckManager.js');
const { DownloadFinalizer } = require('../../electron/dist/deck/downloadFinalizer.js');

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
      sessions.set(partition, {
        partition,
        setPermissionCheckHandler() {},
        setPermissionRequestHandler() {},
        on() {}
      });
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
      const self = this;
      this.webContents = {
        navigationHistory: { canGoBack: () => false, canGoForward: () => false },
        setWebRTCIPHandlingPolicy() {},
        setWindowOpenHandler() {},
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
        executeJavaScript: async () => undefined,
        setZoomFactor() {},
        isDestroyed: () => false,
        close() {}
      };
      createdViews.push(this);
    }
    setBackgroundColor(color) {
      this.backgroundColor = color;
    }
    setBounds() {}
  }
  return {
    createdViews,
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

  // Reloading when routeOpen=true clears error and re-attaches; did-finish-load clears recovery state.
  assert.equal(mgr.reloadAccount('a1', { routeOpen: false }), false);
  assert.equal(bounds.getState().attached, false);
  assert.equal(mgr.reloadAccount('a1', { routeOpen: true }), true);
  assert.equal(bounds.getState().attached, true);
  assert.equal(mgr.getLoadError('a1'), null);
  assert.equal(view.reloads, 1);

  // Route drop detaches and marks reload-on-resume; re-opening reloads.
  assert.equal(mgr.syncAccountRouteOpen({ id: 'a1', name: 'A1' }, false), false);
  assert.equal(bounds.getState().attached, false);
  assert.equal(mgr.syncAccountRouteOpen({ id: 'a1', name: 'A1' }, true), true);
  assert.equal(bounds.getState().attached, true);
  assert.equal(view.reloads, 2);

  // Verify did-finish-load recovery event clears error and ignores chrome-error://.
  view.webContents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://muse.ai/', true);
  view.currentUrl = 'chrome-error://chromewebdata/';
  view.webContents.emit('did-finish-load');
  assert.ok(mgr.getLoadError('a1'));
  view.currentUrl = 'https://muse.ai/';
  view.webContents.emit('did-finish-load');
  assert.equal(mgr.getLoadError('a1'), null);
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

  // Case 3: did-finish-load recovery re-attaches active view when routeOpen.
  v2.webContents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://muse.ai/', true);
  assert.equal(bounds.getState().attached, false);
  v2.currentUrl = 'https://muse.ai/';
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

test('2.2 P2D-12: did-redirect-navigation triggers onUrlChange and duplicate URLs are deduplicated', () => {
  const host = makeFakeHost(1280, 820);
  const bounds = new DeckBoundsController();
  bounds.setHost(host);
  const downloads = new DownloadFinalizer();
  const fake = makeFakeElectron();
  const urlEvents = [];

  const mgr = new DeckManager({
    bounds,
    downloads,
    downloadDir: '.',
    electronLoader: fake.loader,
    onUrlChange: (accountId, url) => urlEvents.push({ accountId, url })
  });

  mgr.activateAccount({ id: 'a1', name: 'A1', lastUrl: 'https://muse.ai/' }, { routeOpen: true });
  const view = fake.createdViews[0];

  // Duplicate initial URL on did-navigate is suppressed.
  view.webContents.emit('did-navigate', {}, 'https://muse.ai/');
  assert.deepEqual(urlEvents, []);

  // Subframe redirect is ignored; main-frame redirect emits once.
  view.webContents.emit('did-redirect-navigation', {}, 'https://muse.ai/sub', false, false);
  view.webContents.emit('did-redirect-navigation', {}, 'https://muse.ai/login', false, true);
  assert.deepEqual(urlEvents, [{ accountId: 'a1', url: 'https://muse.ai/login' }]);

  // Subsequent did-navigate / did-redirect / did-navigate-in-page with same URL are deduplicated.
  view.webContents.emit('did-navigate', {}, 'https://muse.ai/login');
  view.webContents.emit('did-redirect-navigation', {}, 'https://muse.ai/login', false, true);
  view.webContents.emit('did-navigate-in-page', {}, 'https://muse.ai/login', true);
  assert.equal(urlEvents.length, 1);

  // Empty URL is ignored; new main-frame in-page URL emits once.
  view.webContents.emit('did-navigate-in-page', {}, '', true);
  view.webContents.emit('did-navigate-in-page', {}, 'https://muse.ai/thread/1', false);
  view.webContents.emit('did-navigate-in-page', {}, 'https://muse.ai/thread/1', true);
  assert.deepEqual(urlEvents, [
    { accountId: 'a1', url: 'https://muse.ai/login' },
    { accountId: 'a1', url: 'https://muse.ai/thread/1' }
  ]);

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

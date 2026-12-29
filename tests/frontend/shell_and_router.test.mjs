import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ShimDocument } from './_dom_shim.mjs';

const INDEX_HTML = fs.readFileSync(path.resolve('frontend/index.html'), 'utf8');
const BODY_MATCH = INDEX_HTML.match(/<body>([\s\S]*)<\/body>/i);
const BODY_HTML = BODY_MATCH ? BODY_MATCH[1] : '';

function setupDom() {
  const doc = new ShimDocument();
  doc.body.innerHTML = BODY_HTML;
  const overlayEvents = [];
  const bridge = {
    getAppStatus: async () => ({
      version: '0.1.0-dev.0',
      platform: 'win32',
      dataDir: 'C:\\Users\\test\\AppData\\Local\\.rjmusmul',
      dbSchemaVersion: 1,
      dbMode: 'WAL',
      vault: { level: 'os', backend: 'dpapi', unreadable: 0, entryCount: 0 },
      routeLabel: 'Direct',
      activeViews: 0,
      maxViews: 8
    }),
    setOverlayOpen: async (open) => {
      overlayEvents.push(Boolean(open));
      return Boolean(open);
    },
    windowControls: {
      minimize: async () => {},
      maximizeOrRestore: async () => false,
      close: async () => {}
    }
  };
  globalThis.document = doc;
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: () => {},
    removeEventListener: () => {},
    rjMusmul: bridge
  };
  globalThis.rjMusmul = bridge;
  return { doc, overlayEvents };
}

test('titlebar displays Musmul, nav is progressive (deck+workforce+studio+connect+groupchat+settings), and HUD stays minimal', () => {
  const { doc } = setupDom();
  const brand = doc.getElementById('appTitleBrand');
  assert.ok(brand);
  assert.equal(brand.textContent.trim(), 'Musmul');

  const navBtns = doc.querySelectorAll('.nav-btn[data-route]');
  const navRoutes = navBtns.map((el) => el.getAttribute('data-route'));
  assert.deepEqual(navRoutes, ['deck', 'workforce', 'studio', 'connect', 'groupchat', 'settings']);
  assert.deepEqual(
    navBtns.map((el) => el.getAttribute('data-tooltip')),
    [
      'Deck (Alt+1)',
      'Workforce (Alt+2)',
      'Studio (Alt+3)',
      'Connect (Alt+4)',
      'Group Chat (Alt+5)',
      'Settings (Alt+6 / Ctrl+,)'
    ]
  );
  for (const btn of navBtns) {
    assert.equal(btn.hasAttribute('title'), false, 'Rail nav buttons must use data-tooltip instead of native title');
    assert.equal(btn.getAttribute('aria-label'), btn.getAttribute('data-tooltip'));
  }

  const hudPills = doc.querySelectorAll('#hudFooter .status-pill');
  const visibleHudPills = hudPills.filter((el) => !el.hidden && !el.hasAttribute('hidden'));
  assert.ok(visibleHudPills.length <= 3, `Expected <= 3 visible HUD pills at rest, got ${visibleHudPills.length}`);

  const queuePill = doc.getElementById('hudQueuePill');
  assert.equal(queuePill.tagName, 'BUTTON');
  assert.equal(queuePill.hidden, true);
  assert.equal(queuePill.hasAttribute('hidden'), true);

  // 2.2 initial fail-closed HTML fallbacks
  assert.equal(doc.getElementById('hudRouteText').textContent, 'Route: Blocked');
  assert.equal(doc.getElementById('hudRouteDot').className, 'status-dot status-dot--err');
  assert.equal(doc.getElementById('hudViewsText').textContent, 'Awake: 0/8');
  assert.ok(doc.getElementById('hudViewsPill').getAttribute('title').includes('auto-sleep to save memory'));
  assert.equal(doc.getElementById('hudViewsPill').getAttribute('title').includes('LRU'), false);
  const skipLink = doc.querySelector('.skip-link');
  assert.ok(skipLink, 'Expected skip-to-content link');
  assert.equal(skipLink.getAttribute('href'), '#pageStage');
  assert.equal(doc.getElementById('pageStage').getAttribute('tabindex'), '-1');
  const storagePill = doc.getElementById('hudStoragePill');
  assert.equal(storagePill.tagName, 'BUTTON');
  assert.equal(storagePill.hidden, true);
  assert.equal(storagePill.hasAttribute('hidden'), true);

  // 3.5 P3U-07 Connect rail badge exists inside #navConnectBtn and is hidden at rest
  const connectBadge = doc.getElementById('navConnectBadge');
  assert.ok(connectBadge);
  assert.equal(connectBadge.parentNode.id, 'navConnectBtn');
  assert.equal(connectBadge.hidden, true);
  assert.equal(connectBadge.hasAttribute('hidden'), true);
});

test('router switches routes cleanly and notifies overlay state for non-deck views', async () => {
  const { doc, overlayEvents } = setupDom();
  const { bootstrapApp, updateHud, updateHudQueue } = await import('../../frontend/app.js');
  const { navigateTo, setModalOverlayDelta } = await import('../../frontend/router.js');
  const { getState, setState } = await import('../../frontend/state.js');

  await bootstrapApp();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(doc.getElementById('appVersionTag').textContent, 'v0.1.0-dev.0');
  assert.equal(doc.getElementById('routeBreadcrumb').textContent, 'Deck');

  // 2.2 HUD route, awake/LRU/overflow/detached tooltips, and degraded storage pill lifecycle
  updateHud({
    version: '0.1.0-dev.0',
    dbMode: 'WAL',
    vault: { level: 'os', unreadable: 0 },
    routePhase: 'connected',
    routeCountryHint: 'SG',
    routeLabel: 'SG Proton (Connected)',
    routeExitIp: '198.51.100.42',
    activeViews: 10,
    maxViews: 8,
    detachedBlockedViews: 2
  });
  assert.equal(doc.getElementById('hudRouteText').textContent, 'VPN: SG');
  assert.equal(doc.getElementById('hudRouteDot').className, 'status-dot status-dot--ok');
  assert.ok(doc.getElementById('hudRoutePill').getAttribute('title').includes('Exit IP: 198.51.100.42'));
  assert.equal(doc.getElementById('hudViewsText').textContent, 'Awake: 10/8');
  assert.equal(doc.getElementById('hudViewsPill').hidden, false);
  const viewsTip = doc.getElementById('hudViewsPill').getAttribute('title');
  assert.ok(viewsTip.includes('auto-sleep to save memory'));
  assert.equal(viewsTip.includes('LRU'), false);
  assert.ok(viewsTip.includes('Pinned accounts currently exceed the default awake cap.'));
  assert.ok(viewsTip.includes('Includes 2 detached blocked view(s) awaiting route resume.'));
  assert.equal(doc.getElementById('hudStoragePill').hidden, true);

  updateHud({
    dbMode: 'WAL',
    vault: { level: 'plain', unreadable: 0 },
    routePhase: 'connecting',
    activeViews: 1,
    maxViews: 8
  });
  assert.equal(doc.getElementById('hudRouteText').textContent, 'Route: Connecting…');
  assert.equal(doc.getElementById('hudRouteDot').className, 'status-dot status-dot--warn');
  assert.equal(doc.getElementById('hudStoragePill').hidden, false);
  assert.equal(doc.getElementById('hudStorageText').textContent, 'Vault: Plaintext');
  assert.equal(doc.getElementById('hudStorageDot').className, 'status-dot status-dot--warn');

  updateHud({
    dbMode: 'WAL',
    vault: { level: 'os', unreadable: 2 },
    routePhase: 'off',
    activeViews: 0,
    maxViews: 8
  });
  assert.equal(doc.getElementById('hudRouteText').textContent, 'Route: Blocked');
  assert.equal(doc.getElementById('hudRouteDot').className, 'status-dot status-dot--err');
  assert.equal(doc.getElementById('hudStoragePill').hidden, false);
  assert.equal(doc.getElementById('hudStorageText').textContent, 'Vault: 2 unreadable');
  assert.equal(doc.getElementById('hudStorageDot').className, 'status-dot status-dot--err');

  updateHud({
    dbMode: 'OFFLINE',
    vault: { level: 'os', unreadable: 0 },
    routePhase: 'off',
    activeViews: 0,
    maxViews: 8
  });
  assert.equal(doc.getElementById('hudStoragePill').hidden, false);
  assert.equal(doc.getElementById('hudStorageText').textContent, 'Storage: Offline');
  assert.equal(doc.getElementById('hudStorageDot').className, 'status-dot status-dot--err');

  // Clicking #hudStoragePill from Deck opens Settings backup tab
  doc.getElementById('hudStoragePill').dispatchEvent({ type: 'click' });
  assert.equal(doc.getElementById('routeBreadcrumb').textContent, 'Settings');
  assert.equal(getState().settingsTab, 'backup');
  assert.ok(doc.querySelector('[data-settings-pane="backup"]').classList.contains('is-active'));

  // Clicking #hudStoragePill while already on Settings switches back to backup tab
  setState({ settingsTab: 'network' });
  navigateTo('settings');
  doc.getElementById('hudStoragePill').dispatchEvent({ type: 'click' });
  assert.equal(getState().settingsTab, 'backup');
  assert.ok(doc.querySelector('[data-settings-pane="backup"]').classList.contains('is-active'));

  // Healthy status re-hides #hudStoragePill
  updateHud({
    dbMode: 'WAL',
    vault: { level: 'os', unreadable: 0 },
    routePhase: 'off',
    activeViews: 0,
    maxViews: 8
  });
  assert.equal(doc.getElementById('hudStoragePill').hidden, true);
  assert.equal(doc.getElementById('hudStoragePill').hasAttribute('hidden'), true);

  // 2.6 / CP2 HUD queue pill lifecycle and workforce/studio route switching
  updateHudQueue({ counts: { running: 0, unfinished: 0, review: 0 } });
  assert.equal(doc.getElementById('hudQueuePill').hidden, true);

  // Active running jobs -> routes to studio composer with studioQueueFilter === 'active'
  const runningSnap = { counts: { running: 1, unfinished: 3, review: 0 } };
  setState({ studioSnapshot: runningSnap });
  updateHudQueue(runningSnap);
  assert.equal(doc.getElementById('hudQueuePill').hidden, false);
  assert.equal(doc.getElementById('hudQueueText').textContent, 'Queue: 1 running');
  assert.equal(doc.getElementById('hudQueueDot').className, 'status-dot status-dot--warn');
  doc.getElementById('hudQueuePill').dispatchEvent({ type: 'click' });
  assert.equal(doc.getElementById('routeBreadcrumb').textContent, 'Studio');
  assert.equal(getState().studioTab, 'composer');
  assert.equal(getState().studioQueueFilter, 'active');
  assert.equal(getState().studioQueuePage, 1);
  assert.equal(overlayEvents[overlayEvents.length - 1], true);

  // Review jobs take precedence -> routes to studio composer with studioQueueFilter === 'review'
  navigateTo('deck');
  const reviewSnap = { counts: { running: 1, unfinished: 2, review: 2 } };
  setState({ studioSnapshot: reviewSnap });
  updateHudQueue(reviewSnap);
  assert.equal(doc.getElementById('hudQueueText').textContent, 'Queue: 2 review');
  assert.equal(doc.getElementById('hudQueueDot').className, 'status-dot status-dot--err');
  doc.getElementById('hudQueuePill').dispatchEvent({ type: 'click' });
  assert.equal(doc.getElementById('routeBreadcrumb').textContent, 'Studio');
  assert.equal(getState().studioTab, 'composer');
  assert.equal(getState().studioQueueFilter, 'review');

  // Queued-only jobs (0 review, 0 running) -> routes to studio composer with studioQueueFilter === 'all'
  navigateTo('deck');
  const queuedOnlySnap = { counts: { running: 0, unfinished: 4, review: 0 } };
  setState({ studioSnapshot: queuedOnlySnap });
  updateHudQueue(queuedOnlySnap);
  assert.equal(doc.getElementById('hudQueueText').textContent, 'Queue: 4 queued');
  doc.getElementById('hudQueuePill').dispatchEvent({ type: 'click' });
  assert.equal(doc.getElementById('routeBreadcrumb').textContent, 'Studio');
  assert.equal(getState().studioTab, 'composer');
  assert.equal(getState().studioQueueFilter, 'all');

  navigateTo('workforce');
  assert.equal(doc.getElementById('routeBreadcrumb').textContent, 'Workforce');
  assert.equal(overlayEvents[overlayEvents.length - 1], true);

  navigateTo('connect');
  assert.equal(doc.getElementById('routeBreadcrumb').textContent, 'Connect');
  assert.equal(overlayEvents[overlayEvents.length - 1], true);

  navigateTo('groupchat');
  assert.equal(doc.getElementById('routeBreadcrumb').textContent, 'Group Chat');
  assert.equal(overlayEvents[overlayEvents.length - 1], true);

  // Phase 4.5 P4U-04: Hide Awake pill when activeViews === 0
  updateHud({
    version: '0.1.0-dev.0',
    dbMode: 'WAL',
    vault: { level: 'os', unreadable: 0 },
    routePhase: 'off',
    routeLabel: 'Blocked',
    activeViews: 0,
    maxViews: 8
  });
  assert.equal(doc.getElementById('hudViewsPill').hidden, true);

  // Contiguous rail hotkeys: Alt+5 switches to Group Chat and Alt+6 switches to Settings
  navigateTo('deck');
  doc.dispatchEvent({ type: 'keydown', key: '5', altKey: true, ctrlKey: false, shiftKey: false, metaKey: false, preventDefault() {} });
  assert.equal(doc.getElementById('routeBreadcrumb').textContent, 'Group Chat');
  assert.equal(getState().route, 'groupchat');
  assert.equal(overlayEvents[overlayEvents.length - 1], true);

  doc.dispatchEvent({ type: 'keydown', key: '6', altKey: true, ctrlKey: false, shiftKey: false, metaKey: false, preventDefault() {} });
  assert.equal(doc.getElementById('routeBreadcrumb').textContent, 'Settings');
  assert.equal(getState().route, 'settings');

  // Phase 4.6 M-44: Global Alt+1..6, Ctrl+,, Ctrl+1..9 hotkeys early-return while modal/overlay is open
  navigateTo('deck');
  const { openInfoModal, closeAllModals } = await import('../../frontend/components/dialog_modal.js');
  const closeInfo = openInfoModal({
    title: 'Blocking Dialog',
    body: 'Keep modal open',
    onOpenChange: (open) => void setModalOverlayDelta(open ? 1 : -1)
  });
  assert.equal(getState().overlayCount, 1);
  doc.dispatchEvent({ type: 'keydown', key: '6', altKey: true, ctrlKey: false, shiftKey: false, metaKey: false, preventDefault() {} });
  doc.dispatchEvent({ type: 'keydown', key: ',', altKey: false, ctrlKey: true, shiftKey: false, metaKey: false, preventDefault() {} });
  doc.dispatchEvent({ type: 'keydown', key: '2', altKey: false, ctrlKey: true, shiftKey: false, metaKey: false, preventDefault() {} });
  assert.equal(getState().route, 'deck', 'Route hotkeys must be ignored while modal/overlay is open');
  assert.ok(doc.querySelector('.rc-modal-backdrop'), 'Modal must stay open when global route hotkeys are pressed');
  closeInfo({ immediate: true });
  closeAllModals({ immediate: true });
  assert.equal(getState().overlayCount, 0);

  // Zero em dashes in frontend/app.js (P4U-03)
  const appSrc = fs.readFileSync(path.resolve('frontend/app.js'), 'utf8');
  assert.equal(appSrc.includes('\u2014'), false, 'frontend/app.js must not contain em dashes');

  navigateTo('settings');
  assert.equal(doc.getElementById('routeBreadcrumb').textContent, 'Settings');
  assert.equal(doc.getElementById('diagDb').textContent, 'WAL / v1');

  navigateTo('deck');
  await setModalOverlayDelta(1);
  await setModalOverlayDelta(-1);

  assert.equal(overlayEvents[0], false);
  assert.ok(overlayEvents.includes(true));
  assert.equal(overlayEvents[overlayEvents.length - 1], false);
});

test('tooltip portal stashes/restores title, skips [data-tooltip], and sound chime is a safe no-op in Node', async () => {
  const { doc } = setupDom();
  const { initTooltips } = await import('../../frontend/components/tooltip.js');
  const { playStudioChime } = await import('../../frontend/services/sound.js');

  const ctrl = initTooltips({ delayMs: 0 });
  assert.ok(ctrl.tipEl && doc.getElementById('rcTooltip') === ctrl.tipEl);

  const btn = doc.createElement('button');
  btn.setAttribute('title', 'Connect VPN');
  doc.body.appendChild(btn);

  // Mouseover stashes native title and shows portal tooltip
  doc.dispatchEvent({ type: 'mouseover', target: btn });
  assert.equal(btn.getAttribute('title'), null);
  assert.equal(btn.getAttribute('data-rj-saved-title'), 'Connect VPN');
  assert.ok(ctrl.tipEl.classList.contains('is-visible'));
  assert.equal(ctrl.tipEl.textContent, 'Connect VPN');

  // Escape hides tooltip and restores native title
  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(ctrl.tipEl.classList.contains('is-visible'), false);
  assert.equal(btn.getAttribute('title'), 'Connect VPN');
  assert.equal(btn.getAttribute('data-rj-saved-title'), null);

  // Elements with [data-tooltip] are skipped even if they carry title
  const railBtn = doc.createElement('button');
  railBtn.setAttribute('data-tooltip', 'Deck (Alt+1)');
  railBtn.setAttribute('title', 'Ignored');
  doc.body.appendChild(railBtn);
  doc.dispatchEvent({ type: 'mouseover', target: railBtn });
  assert.equal(ctrl.tipEl.classList.contains('is-visible'), false);
  assert.equal(railBtn.getAttribute('title'), 'Ignored');

  ctrl.dispose();
  assert.equal(doc.getElementById('rcTooltip'), null);

  // Safe no-op smoke for studio sound chime in Node (no AudioContext)
  assert.equal(typeof playStudioChime('ok'), 'boolean');
  assert.equal(typeof playStudioChime('err'), 'boolean');
  assert.equal(playStudioChime('ok'), false);
});

test('Batch 3: desktop UI state persistence round-trips safely, rejects invalid values, and keeps searches transient', async () => {
  const prevStorage = globalThis.localStorage;
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); }
  };

  try {
    const {
      getState,
      hydrateUiPrefs,
      loadUiPref,
      saveUiPref,
      setState
    } = await import('../../frontend/state.js');

    setState({
      deckSidebarTab: 'projects',
      deckFilter: 'pinned',
      deckSearch: 'secret-query',
      workforceSelectedEmployeeId: 'emp-42',
      workforceTab: 'soul',
      workforceSearch: 'wf-query',
      studioTab: 'library',
      studioQueueFilter: 'failed',
      studioLibraryFilter: 'videos',
      studioQueuePageSize: 100,
      studioLibraryPageSize: 25,
      studioQueueSearch: 'q-search',
      studioLibrarySearch: 'l-search',
      studioComposerKind: 'video',
      studioComposerMode: 'reference',
      connectTab: 'relay',
      connectUsageRange: '30d',
      connectApiRequestsPageSize: 50,
      groupChatTab: 'direct',
      groupChatSelectedId: 'grp-7',
      directChatAccountPref: 'acc-9',
      settingsTab: 'backup'
    });

    // Searches remain transient (never stored)
    for (const k of store.keys()) {
      assert.equal(k.toLowerCase().includes('search'), false, `Search key leaked to storage: ${k}`);
    }

    // Corrupt an enum & numeric pref in storage to confirm validation fallback
    store.set('rjmm:studioTab', 'queue');
    store.set('rjmm:deckFilter', 'bogus-filter');
    store.set('rjmm:connectApiReqPageSize', '999');

    const hydrated = hydrateUiPrefs();
    assert.equal(hydrated.deckSidebarTab, 'projects');
    assert.equal(hydrated.deckFilter, 'all');
    assert.equal(hydrated.workforceSelectedEmployeeId, 'emp-42');
    assert.equal(hydrated.workforceTab, 'soul');
    assert.equal(hydrated.studioTab, 'composer');
    assert.equal(hydrated.studioQueueFilter, 'failed');
    assert.equal(hydrated.studioLibraryFilter, 'videos');
    assert.equal(hydrated.studioQueuePageSize, 100);
    assert.equal(hydrated.studioLibraryPageSize, 25);
    assert.equal(hydrated.studioComposerKind, 'video');
    assert.equal(hydrated.studioComposerMode, 'reference');
    assert.equal(hydrated.connectTab, 'relay');
    assert.equal(hydrated.connectUsageRange, '30d');
    assert.equal(hydrated.connectApiRequestsPageSize, 25);
    assert.equal(hydrated.groupChatTab, 'direct');
    assert.equal(hydrated.groupChatSelectedId, 'grp-7');
    assert.equal(hydrated.directChatAccountPref, 'acc-9');
    assert.equal(hydrated.settingsTab, 'backup');

    assert.equal(getState().workforceSelectedEmployeeId, 'emp-42');
    assert.equal(getState().groupChatSelectedId, 'grp-7');

    // Guarded helper handles throwing storage safely
    globalThis.localStorage = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('quota'); },
      removeItem: () => { throw new Error('blocked'); }
    };
    assert.equal(loadUiPref('rjmm:any', 'fallback'), 'fallback');
    assert.doesNotThrow(() => saveUiPref('rjmm:any', 'value'));
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('Phase 5.1 Tier A/B CSS, modal inert, setTitle, and CustomSelect combobox a11y', async () => {
  const { doc } = setupDom();
  const tokensCss = fs.readFileSync(path.resolve('frontend/styles/tokens.css'), 'utf8');
  const resetCss = fs.readFileSync(path.resolve('frontend/styles/reset.css'), 'utf8');
  const componentsCss = fs.readFileSync(path.resolve('frontend/styles/components.css'), 'utf8');
  const pagesCss = fs.readFileSync(path.resolve('frontend/styles/pages.css'), 'utf8');

  // tokens.css: darkened --win-close-hover and tokenized --accent-blue
  assert.ok(tokensCss.includes('--win-close-hover: #c53030;'));
  assert.equal(tokensCss.includes('#d94141'), false);
  assert.ok(tokensCss.includes('--accent-blue: #57c1ff;'));
  assert.equal(componentsCss.includes('#57c1ff'), false);
  assert.equal(pagesCss.includes('#57c1ff'), false);

  // reset.css: global ::placeholder AA contrast & interactive/disabled cursors
  assert.ok(/::placeholder\s*\{[\s\S]*?color:\s*var\(--text-muted\);[\s\S]*?opacity:\s*1;/.test(resetCss));
  assert.ok(/\[aria-disabled='true'\]\s*\{[\s\S]*?cursor:\s*not-allowed;/.test(resetCss));
  assert.ok(/\[role='button'\]:not\(\[aria-disabled='true'\]\)\s*\{[\s\S]*?cursor:\s*pointer;/.test(resetCss));

  // components.css: reduced-motion drawer overhang fix
  assert.ok(/\.rc-modal--drawer[\s\S]*?animation:\s*none\s*!important;\s*transform:\s*none\s*!important;/.test(componentsCss));

  // pages.css: M-49 contrast (--text-muted), sleeping row without opacity: 0.65, M-51 960px 3-col strip
  assert.ok(/\.deck-section-divider\s*\{[\s\S]*?color:\s*var\(--text-muted\);/.test(pagesCss));
  assert.ok(/\.wf-event-time\s*\{[\s\S]*?color:\s*var\(--text-muted\);/.test(pagesCss));
  const sleepingRule = pagesCss.match(/\.deck-account-row\.is-sleeping\s*\{[^}]*\}/);
  assert.ok(sleepingRule && !sleepingRule[0].includes('opacity: 0.65'));
  assert.ok(/@media \(max-width: 960px\)[\s\S]*?\.connect-diag-strip--3\s*\{\s*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/.test(pagesCss));

  // dialog_modal.js: M-42 inert background + ctx.setTitle
  const { openFormModal, closeAllModals } = await import('../../frontend/components/dialog_modal.js');
  let modalCtx = null;
  const closeFn = openFormModal({
    title: 'Initial Title',
    renderContent: (_body, _close, ctx) => {
      modalCtx = ctx;
    },
    onSubmit: async () => true
  });
  assert.equal(doc.getElementById('appShell').hasAttribute('inert'), true);
  assert.equal(doc.getElementById('toastRegion').hasAttribute('inert'), true);
  modalCtx.setTitle('Updated Title');
  assert.equal(doc.querySelector('.rc-modal-title').textContent, 'Updated Title');
  closeFn({ immediate: true });
  assert.equal(doc.getElementById('appShell').hasAttribute('inert'), false);
  assert.equal(doc.getElementById('toastRegion').hasAttribute('inert'), false);

  // custom_select.js: M-47 combobox, aria-controls, Home/End, typeahead, Tab close
  const { CustomSelect } = await import('../../frontend/components/custom_select.js');
  const wrap = doc.createElement('div');
  const sel = doc.createElement('select');
  sel.id = 'testA11ySel';
  for (const [v, t] of [['a', 'Alpha'], ['b', 'Bravo'], ['c', 'Charlie']]) {
    const o = doc.createElement('option');
    o.value = v;
    o.textContent = t;
    sel.appendChild(o);
  }
  wrap.appendChild(sel);
  doc.body.appendChild(wrap);
  const inst = CustomSelect.enhance(sel);
  assert.equal(inst.trigger.getAttribute('role'), 'combobox');
  assert.ok(inst.dropdown.id);
  assert.equal(inst.trigger.getAttribute('aria-controls'), inst.dropdown.id);
  inst.trigger.dispatchEvent({ type: 'keydown', key: 'End', preventDefault() {}, stopPropagation() {} });
  assert.equal(sel.value, 'c');
  inst.trigger.dispatchEvent({ type: 'keydown', key: 'Home', preventDefault() {}, stopPropagation() {} });
  assert.equal(sel.value, 'a');
  inst.trigger.dispatchEvent({ type: 'keydown', key: 'b', preventDefault() {}, stopPropagation() {} });
  assert.equal(sel.value, 'b');
  CustomSelect.open(sel);
  assert.equal(inst.isOpen, true);
  inst.trigger.dispatchEvent({ type: 'keydown', key: 'Tab', preventDefault() {}, stopPropagation() {} });
  assert.equal(inst.isOpen, false);
  CustomSelect.destroy(sel);
  closeAllModals({ immediate: true });
});

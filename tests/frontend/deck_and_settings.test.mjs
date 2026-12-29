import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ShimDocument } from './_dom_shim.mjs';

const INDEX_HTML = fs.readFileSync(path.resolve('frontend/index.html'), 'utf8');
const BODY_MATCH = INDEX_HTML.match(/<body>([\s\S]*)<\/body>/i);
const BODY_HTML = BODY_MATCH ? BODY_MATCH[1] : '';

function makeFullMockBridge() {
  const overlayEvents = [];
  const activatedIds = [];
  const activatedCalls = [];
  const trustCalls = { add: [], remove: [] };
  const pushListeners = new Map();
  let savedSettings = {
    globalHotkey: 'ctrl+alt+v',
    autoSleepMinutes: 30,
    autoConnectRoute: false,
    studioSoundEnabled: false,
    lastGlobalProfileId: null,
    defaultIsolation: {
      timezoneMode: 'auto',
      customTimezone: 'Asia/Singapore',
      languageMode: 'auto',
      customLanguage: 'en-SG',
      geolocation: 'block',
      blockWebrtc: true
    },
    places: [
      { timezone: 'Asia/Singapore', language: 'en-SG' },
      { timezone: 'Asia/Tokyo', language: 'ja-JP' }
    ],
    sidecars: {
      wireproxy: { available: true, source: 'bundled' },
      xray: { available: false, source: 'missing' }
    }
  };
  let profiles = [
    {
      id: 'p1',
      kind: 'wireguard',
      label: 'SG Proton',
      host: '185.159.157.131',
      port: 51820,
      country_hint: 'SG',
      hasSecret: true
    }
  ];
  const accounts = [
    {
      id: 'a1',
      name: '@scriptwriter',
      partitionKey: 'acc-a1',
      folderId: 'f1',
      email: 'writer@example.com',
      sleeping: false,
      pinned: true,
      routeMode: 'global_vpn',
      routeProfileId: 'p1',
      routeProfileLabel: 'SG Proton',
      routeOpen: false,
      radarStatus: 'idle',
      weeklyUsedPct: 82,
      lastUrl: 'https://muse.ai/',
      awake: true,
      active: true,
      zoomFactor: 1.0
    },
    {
      id: 'a2',
      name: '@designer',
      partitionKey: 'acc-a2',
      folderId: 'f1',
      email: 'design@example.com',
      sleeping: true,
      pinned: false,
      routeMode: 'global_vpn',
      routeProfileId: null,
      routeProfileLabel: null,
      routeOpen: false,
      radarStatus: 'unknown',
      weeklyUsedPct: 100,
      lastUrl: null,
      awake: false,
      active: false,
      zoomFactor: 1.0
    }
  ];
  const folders = [{ id: 'f1', name: 'Production', collapsed: false }];
  const projects = [
    {
      id: 'pr1',
      name: 'Launch',
      collapsed: false,
      chats: [
        {
          id: 'c1',
          title: 'Hook Draft',
          url: 'https://muse.ai/thread/abc12345',
          accountId: 'a1',
          tags: ['hook'],
          status: 'done'
        }
      ],
      decisions: [{ id: 'n1', text: 'Keep zero emoji.', createdAt: 100, updatedAt: 100 }]
    }
  ];
  const pendingDecisions = [
    {
      accountId: 'a1',
      fingerprint: 'fp1',
      site: 'example.com',
      category: 'open-site',
      chat: '/thread/abc12345',
      summary: 'Open example.com',
      checkout: false,
      firstSeen: 100
    }
  ];

  const snapshot = () => ({
    accounts,
    activeAccountId: 'a1',
    navigation: { url: 'https://muse.ai/', canGoBack: false, canGoForward: false },
    folders,
    projects,
    pendingDecisions,
    autoApproveLogs: [],
    autoApproveConfig: {
      enabled: false,
      smart: false,
      warned: false,
      trustedSites: [],
      trustedCategories: [],
      trustedChats: []
    },
    sideChatActive: false,
    routeGlobal: {
      scopeId: 'global',
      phase: 'off',
      label: 'Blocked',
      kind: 'blocked',
      countryHint: null,
      exitIp: null,
      error: null
    },
    routeAccounts: {},
    routeHud: {
      globalPhase: 'off',
      globalLabel: 'Blocked',
      countryHint: null,
      exitIp: null,
      connectedScopes: 0,
      failedScopes: 0
    },
    profiles
  });

  const bridge = {
    getAppStatus: async () => ({
      version: '0.1.0-dev.0',
      platform: 'win32',
      dataDir: 'C:\\Users\\test\\AppData\\Local\\.rjmusmul',
      dbSchemaVersion: 2,
      dbMode: 'WAL',
      vault: { level: 'os', backend: 'dpapi', unreadable: 0, entryCount: 1 },
      routeLabel: 'Blocked',
      routePhase: 'off',
      pendingDecisions: 1,
      globalHotkey: savedSettings.globalHotkey,
      activeViews: 1,
      maxViews: 8
    }),
    setOverlayOpen: async (open) => {
      overlayEvents.push(Boolean(open));
      return Boolean(open);
    },
    setRoute: async (r) => r,
    setInsets: async (i) => i,
    deck: { getSnapshot: async () => snapshot() },
    accounts: {
      create: async (input) => {
        accounts.push({
          ...accounts[0],
          id: `a${accounts.length + 1}`,
          name: input.name,
          active: false,
          pinned: false
        });
        return snapshot();
      },
      activate: async (id, opts) => {
        activatedIds.push(id);
        activatedCalls.push([id, opts]);
        return snapshot();
      },
      sleep: async () => snapshot(),
      update: async () => snapshot(),
      delete: async () => snapshot(),
      navigate: async () => true,
      zoom: async () => 1.1
    },
    organize: {
      createFolder: async (name) => {
        folders.push({ id: `f${folders.length + 1}`, name, collapsed: false });
      },
      renameFolder: async (id, name) => {
        const target = folders.find((f) => f.id === id);
        if (!target) {
          throw new Error('Folder not found.');
        }
        target.name = name;
        return target;
      },
      setFolderCollapsed: async () => {},
      deleteFolder: async () => {},
      createProject: async () => {},
      renameProject: async (id, name) => {
        const target = projects.find((p) => p.id === id);
        if (!target) {
          throw new Error('Project not found.');
        }
        target.name = name;
      },
      setProjectCollapsed: async () => {},
      deleteProject: async () => {},
      saveChat: async () => {},
      deleteChat: async () => {},
      addDecision: async () => {},
      deleteDecision: async () => {},
      startNewSideChat: async () => {},
      cancelNewSideChat: async () => {}
    },
    autoApprove: {
      saveConfig: async () => ({}),
      addTrust: async (accountId, kind, value) => {
        trustCalls.add.push({ accountId, kind, value });
        return { ok: true };
      },
      removeTrust: async (accountId, kind, value) => {
        trustCalls.remove.push({ accountId, kind, value });
        return { ok: true };
      },
      dismissPending: async () => true,
      clearLogs: async () => {}
    },
    network: {
      listProfiles: async () => profiles,
      importWireguard: async () => profiles,
      pickWireguardFile: async () => ({
        canceled: false,
        fileName: 'sg-proton.conf',
        suggestedLabel: 'sg-proton',
        content: '[Interface]\nPrivateKey = AAAA\n[Peer]\nPublicKey = BBBB\nEndpoint = 1.2.3.4:51820'
      }),
      pickSshKeyFile: async () => ({
        canceled: false,
        fileName: 'id_ed25519.pem',
        content: '-----BEGIN OPENSSH PRIVATE KEY-----\ntest\n-----END OPENSSH PRIVATE KEY-----'
      }),
      installXray: async () => {
        savedSettings = {
          ...savedSettings,
          sidecars: {
            ...savedSettings.sidecars,
            xray: { available: true, source: 'local' }
          }
        };
        return { installed: true, version: 'v26.11.9', source: 'local', settings: savedSettings };
      },
      deleteProfile: async (id) => {
        profiles = profiles.filter((p) => p.id !== id);
        return profiles;
      },
      connectGlobal: async () => ({ phase: 'connected', label: 'SG Proton', exitIp: '198.51.100.1' }),
      disconnectGlobal: async () => ({ phase: 'failed', label: 'Blocked' }),
      connectAccountDirect: async () => ({ phase: 'off', kind: 'direct' })
    },
    settings: {
      get: async () => savedSettings,
      update: async (patch) => {
        savedSettings = { ...savedSettings, ...patch };
        return savedSettings;
      }
    },
    backup: {
      export: async () => ({ canceled: false, counts: { accounts: 2 } }),
      import: async () => ({ canceled: false, counts: { accounts: 2 } })
    },
    windowControls: {
      minimize: async () => {},
      maximizeOrRestore: async () => false,
      close: async () => {}
    },
    on: (channel, listener) => {
      pushListeners.set(channel, listener);
      return () => pushListeners.delete(channel);
    }
  };

  return { bridge, overlayEvents, activatedIds, activatedCalls, trustCalls, pushListeners, getSavedSettings: () => savedSettings };
}

function setupDom() {
  const doc = new ShimDocument();
  doc.body.innerHTML = BODY_HTML;
  const mock = makeFullMockBridge();
  globalThis.document = doc;
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 820,
    addEventListener: () => {},
    removeEventListener: () => {},
    rjMusmul: mock.bridge
  };
  globalThis.rjMusmul = mock.bridge;
  return { doc, ...mock };
}

test('Deck page renders folders/accounts, filters, projects tab, modals with overlay guard, and hotkeys', async () => {
  const { doc, overlayEvents, activatedIds, pushListeners } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');

  await bootstrapApp();
  await new Promise((r) => setTimeout(r, 15));

  const visibleHudPills = doc
    .querySelectorAll('#hudFooter .status-pill')
    .filter((el) => !el.hidden && !el.hasAttribute('hidden'));
  assert.equal(visibleHudPills.length, 2);
  assert.equal(doc.getElementById('hudRouteText').textContent, 'Route: Blocked');
  assert.equal(doc.querySelectorAll('[data-account-id]').length, 2);

  // Filter sleeping accounts.
  doc.querySelector('[data-filter="sleeping"]').dispatchEvent({ type: 'click', stopPropagation() {} });
  assert.equal(doc.querySelectorAll('[data-account-id]').length, 1);
  doc.querySelector('[data-filter="all"]').dispatchEvent({ type: 'click', stopPropagation() {} });

  // Switch to Projects tab.
  doc.getElementById('deckTabProjects').dispatchEvent({ type: 'click' });
  assert.ok(doc.getElementById('deckListRegion').textContent.includes('Launch'));
  assert.ok(doc.getElementById('deckListRegion').textContent.includes('Hook Draft'));
  doc.getElementById('deckTabAccounts').dispatchEvent({ type: 'click' });

  // Open Add Account modal -> overlay guard toggles true then false on close.
  const beforeLen = overlayEvents.length;
  doc.getElementById('deckAddAccountBtn').dispatchEvent({ type: 'click' });
  assert.equal(overlayEvents[beforeLen], true);
  doc.querySelector('[data-action="cancel"]').dispatchEvent({ type: 'click' });
  assert.equal(overlayEvents[beforeLen + 1], false);

  // Open Network Drawer and close.
  doc.getElementById('deckOpenNetworkBtn').dispatchEvent({ type: 'click' });
  assert.ok(doc.body.textContent.includes('Network Drawer'));
  assert.ok(doc.body.textContent.includes('SG Proton'));
  assert.equal(doc.body.textContent.includes('Network Route Drawer'), false);
  doc.querySelector('[data-action="cancel"]').dispatchEvent({ type: 'click' });

  // Open Decision Inbox modal and verify clean copy without U-02 [UNVERIFIED] prefix.
  doc.getElementById('tbInboxBtn').dispatchEvent({ type: 'click' });
  assert.equal(doc.body.textContent.includes('U-02 [UNVERIFIED]'), false);
  assert.ok(doc.body.textContent.includes('Live muse.ai approval-card selectors are heuristic'));
  doc.querySelector('[data-action="cancel"]').dispatchEvent({ type: 'click' });

  // Global shortcut Ctrl+2 activates second account when accounts exist.
  doc.dispatchEvent({
    type: 'keydown',
    ctrlKey: true,
    shiftKey: false,
    altKey: false,
    key: '2',
    preventDefault() {}
  });
  assert.deepEqual(activatedIds, ['a2']);

  // Ctrl+, opens Settings.
  doc.dispatchEvent({
    type: 'keydown',
    ctrlKey: true,
    shiftKey: false,
    altKey: false,
    key: ',',
    preventDefault() {}
  });
  assert.equal(doc.getElementById('routeBreadcrumb').textContent, 'Settings');

  // Route push event updates HUD live.
  const onRoute = pushListeners.get('rjmm:routeStatus');
  assert.ok(typeof onRoute === 'function');
  onRoute({
    hud: {
      globalPhase: 'connected',
      globalLabel: 'SG Proton',
      countryHint: 'SG',
      exitIp: '198.51.100.1',
      connectedScopes: 1,
      failedScopes: 0
    }
  });
  assert.equal(doc.getElementById('hudRouteText').textContent, 'VPN: SG');
  assert.ok(doc.getElementById('hudRouteDot').className.includes('status-dot--ok'));

  navigateTo('deck');
});

test('Settings page renders tabbed preferences, auto-save, network profiles, backup modal, and diagnostics', async () => {
  const { doc, getSavedSettings } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');

  await bootstrapApp();
  await new Promise((r) => setTimeout(r, 15));
  navigateTo('settings');

  // Centered 4-tab preferences shell
  const tabIds = doc
    .querySelectorAll('[data-settings-tab]')
    .map((el) => el.getAttribute('data-settings-tab'));
  assert.deepEqual(tabIds, ['network', 'privacy', 'workspace', 'backup', 'about']);

  assert.ok(doc.getElementById('settingsProfileList').textContent.includes('SG Proton'));
  assert.equal(doc.getElementById('diagDb').textContent, 'WAL / v2');
  // Phase 4.4 P4M-05: Mobile Companion card moved cleanly to Connect -> Mobile Relay
  assert.equal(doc.getElementById('mobileRelayCard'), null);
  assert.equal(doc.getElementById('mobileRelayEnabled'), null);

  // Privacy tab: Custom Timezone & Custom Language start disabled in auto mode
  doc.querySelector('[data-settings-tab="privacy"]').dispatchEvent({ type: 'click' });
  assert.ok(doc.querySelector('[data-settings-pane="privacy"]').classList.contains('is-active'));
  assert.equal(doc.getElementById('isoCustomTz').disabled, true);
  assert.equal(doc.getElementById('isoCustomLang').disabled, true);

  // Switch Timezone/Language modes to custom -> enables controls
  doc.getElementById('isoTzMode').value = 'custom';
  doc.getElementById('isoTzMode').dispatchEvent({ type: 'change' });
  assert.equal(doc.getElementById('isoCustomTz').disabled, false);

  doc.getElementById('isoLangMode').value = 'custom';
  doc.getElementById('isoLangMode').dispatchEvent({ type: 'change' });
  assert.equal(doc.getElementById('isoCustomLang').disabled, false);

  // Debounced auto-save persists isolation edits
  doc.getElementById('isoGeo').value = 'fake';
  doc.getElementById('isoGeo').dispatchEvent({ type: 'change' });
  assert.equal(doc.getElementById('settingsAutosaveStatus').textContent, 'Unsaved changes\u2026');
  await new Promise((r) => setTimeout(r, 480));
  assert.equal(getSavedSettings().defaultIsolation.geolocation, 'fake');
  assert.equal(doc.getElementById('settingsAutosaveStatus').textContent, 'Saved');

  // Workspace tab: hotkey CustomSelect + auto-sleep stepper auto-save
  doc.querySelector('[data-settings-tab="workspace"]').dispatchEvent({ type: 'click' });
  doc.getElementById('setHotkeySelect').value = 'ctrl+shift+v';
  doc.getElementById('setHotkeySelect').dispatchEvent({ type: 'change' });
  const sleepInput = doc.getElementById('setAutoSleepInput');
  assert.equal(sleepInput.value, '30');
  const sleepWrapper = sleepInput.parentNode;
  sleepWrapper.querySelector('[data-step="-1"]').dispatchEvent({ type: 'click', stopPropagation() {} });
  assert.equal(sleepInput.value, '25');
  await new Promise((r) => setTimeout(r, 480));
  assert.equal(getSavedSettings().globalHotkey, 'ctrl+shift+v');
  assert.equal(getSavedSettings().autoSleepMinutes, 25);

  // Backup tab: encrypted backup modal rejects short passphrase
  doc.querySelector('[data-settings-tab="backup"]').dispatchEvent({ type: 'click' });
  doc.getElementById('exportBackupBtn').dispatchEvent({ type: 'click' });
  doc.getElementById('backupPassInput').value = 'short';
  doc.querySelector('[data-action="submit"]').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(doc.body.textContent.includes('at least 8 characters'));
  doc.querySelector('[data-action="cancel"]').dispatchEvent({ type: 'click' });
});

test('2.0a UX regressions: Blocked badge, Pin/Sleep active states, search focus retention, dirty Settings preservation, pickers, Xray install, and loadError card', async () => {
  const { doc, pushListeners } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { patchDeckLive } = await import('../../frontend/pages/deck.js');
  const { getState, setState } = await import('../../frontend/state.js');

  await bootstrapApp();
  await new Promise((r) => setTimeout(r, 15));

  // P1-11: Awake account with routeOpen=false shows Blocked (badge--err), never Ready.
  const firstRow = doc.querySelector('[data-account-id="a1"]');
  const firstStateBadge = firstRow.querySelector('[data-role="state-badge"]');
  assert.equal(firstStateBadge.textContent, 'Blocked');
  assert.ok(firstStateBadge.className.includes('badge--err'));

  // P1-03 / P26U-02: Pin indicator & sleeping class on single-row item; Sleep/Wake live in chevron popover.
  const firstPin = firstRow.querySelector('.deck-account-pin');
  assert.ok(firstPin && !firstPin.hidden);
  const firstMenuBtn = firstRow.querySelector('.deck-row-menu-btn');
  assert.ok(firstMenuBtn);

  const secondRow = doc.querySelector('[data-account-id="a2"]');
  assert.ok(secondRow.classList.contains('is-sleeping'));
  const secondPin = secondRow.querySelector('.deck-account-pin');
  assert.ok(secondPin && secondPin.hidden);
  const secondStateBadge = secondRow.querySelector('[data-role="state-badge"]');
  assert.equal(secondStateBadge.textContent, 'Sleeping');

  // P1-01: Blocked active account shows dark recovery card with CTA buttons.
  assert.ok(doc.getElementById('deckViewport').textContent.includes('Route Blocked (Fail-Closed)'));
  assert.ok(doc.getElementById('vpConnectRouteBtn'));
  assert.ok(doc.getElementById('vpOptInDirectBtn'));

  // P1-01: loadError renders dark retry card when routeOpen=true.
  const baseSnap = getState().deckSnapshot;
  const errSnap = {
    ...baseSnap,
    accounts: baseSnap.accounts.map((a) =>
      a.id === 'a1'
        ? {
            ...a,
            routeOpen: true,
            loadError: { errorCode: -130, errorDescription: 'ERR_PROXY_CONNECTION_FAILED', url: 'https://muse.ai/' }
          }
        : a
    )
  };
  patchDeckLive(errSnap, { ...getState(), deckSnapshot: errSnap });
  assert.ok(doc.getElementById('deckViewport').textContent.includes('Failed to load Muse'));
  assert.ok(doc.getElementById('deckViewport').textContent.includes('ERR_PROXY_CONNECTION_FAILED'));
  assert.ok(doc.getElementById('vpRetryLoadBtn'));
  patchDeckLive(baseSnap, getState());

  // P1-08: Typing in #deckSearchInput preserves the exact input node instance while filtering.
  const searchInput = doc.getElementById('deckSearchInput');
  searchInput.value = 'designer';
  searchInput.dispatchEvent({ type: 'input' });
  assert.equal(doc.getElementById('deckSearchInput'), searchInput);
  assert.equal(doc.querySelectorAll('[data-account-id]').length, 1);
  assert.equal(doc.querySelector('[data-account-id]').getAttribute('data-account-id'), 'a2');
  searchInput.value = '';
  searchInput.dispatchEvent({ type: 'input' });
  assert.equal(doc.querySelectorAll('[data-account-id]').length, 2);

  // P1-04: WireGuard file picker in Network Drawer populates config and label (expand toggle first when profiles exist).
  doc.getElementById('deckOpenNetworkBtn').dispatchEvent({ type: 'click' });
  const quickToggle = doc.getElementById('drawerQuickImportToggleBtn');
  if (doc.getElementById('drawerQuickImportBody').hidden) {
    quickToggle.dispatchEvent({ type: 'click' });
  }
  doc.getElementById('drawerPickWgBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(doc.getElementById('drawerWgConf').value.includes('PrivateKey = AAAA'));
  assert.equal(doc.getElementById('drawerWgLabel').value, 'sg-proton');
  doc.querySelector('[data-action="cancel"]').dispatchEvent({ type: 'click' });

  // P1-09: Dirty edits on Settings survive background deckChanged and routeStatus pushes.
  navigateTo('settings');
  doc.querySelector('[data-settings-tab="privacy"]').dispatchEvent({ type: 'click' });
  const isoGeo = doc.getElementById('isoGeo');
  const isoLangMode = doc.getElementById('isoLangMode');
  const isoCustomLang = doc.getElementById('isoCustomLang');
  const hkSelect = doc.getElementById('setHotkeySelect');
  isoLangMode.value = 'custom';
  isoLangMode.dispatchEvent({ type: 'change' });
  isoGeo.value = 'fake';
  isoGeo.dispatchEvent({ type: 'change' });
  isoCustomLang.value = 'id-ID';
  isoCustomLang.dispatchEvent({ type: 'input' });
  hkSelect.value = 'alt+v';
  hkSelect.dispatchEvent({ type: 'change' });
  assert.equal(getState().settingsDirty, true);

  pushListeners.get('rjmm:routeStatus')({
    hud: { globalPhase: 'connected', globalLabel: 'SG Proton', countryHint: 'SG', exitIp: '198.51.100.1' }
  });
  assert.equal(doc.getElementById('hudRouteText').textContent, 'VPN: SG');
  pushListeners.get('rjmm:deckChanged')({ reason: 'radar', ts: 1 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(doc.getElementById('isoGeo'), isoGeo);
  assert.equal(isoGeo.value, 'fake');
  assert.equal(isoCustomLang.value, 'id-ID');
  assert.equal(hkSelect.value, 'alt+v');
  assert.equal(doc.getElementById('hudRouteText').textContent, 'VPN: SG');

  // Switch back to Network tab for picker & Xray install checks.
  doc.querySelector('[data-settings-tab="network"]').dispatchEvent({ type: 'click' });

  // P1-04: WireGuard & SSH key file pickers in Settings modals.
  doc.getElementById('setImportWgBtn').dispatchEvent({ type: 'click' });
  doc.getElementById('wgPickFileBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(doc.getElementById('wgConf').value.includes('PrivateKey = AAAA'));
  assert.equal(doc.getElementById('wgLabel').value, 'sg-proton');
  doc.querySelector('[data-action="cancel"]').dispatchEvent({ type: 'click' });

  doc.getElementById('setAddSshBtn').dispatchEvent({ type: 'click' });
  doc.getElementById('sshPickKeyBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(doc.getElementById('sshKey').value.includes('BEGIN OPENSSH PRIVATE KEY'));
  doc.querySelector('[data-action="cancel"]').dispatchEvent({ type: 'click' });

  // P1-04: Actionable Install Xray button updates badge to local and removes install button.
  assert.ok(doc.getElementById('installXrayBtn'));
  doc.getElementById('installXrayBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(doc.getElementById('settingsSidecarsRegion').textContent.includes('xray: local'));
  assert.equal(doc.getElementById('installXrayBtn'), null);

  setState({ settingsDirty: false });
  navigateTo('deck');
});

test('2.0b UI polish: CustomSelect overlay guard & search, stepper clamping, modal tiers/focus trap, Deck polish, and CSS motion', async () => {
  const { doc } = setupDom();
  const { CustomSelect } = await import('../../frontend/components/custom_select.js');
  const { clampStepValue, enhanceNumberStepper } = await import('../../frontend/components/custom_controls.js');
  const { openFormModal } = await import('../../frontend/components/dialog_modal.js');
  const { bootstrapApp } = await import('../../frontend/app.js');

  await bootstrapApp();
  await new Promise((r) => setTimeout(r, 15));

  // P1-02: Deck uses segmented tabs, unified zoom bar, and route meta tooltip
  assert.ok(doc.querySelector('.rj-segment-group #deckTabAccounts'));
  assert.ok(doc.querySelector('.rj-segment-group #deckTabProjects'));
  assert.ok(doc.querySelector('.deck-zoom-bar #tbZoomOutBtn'));
  assert.ok(doc.querySelector('.deck-zoom-bar #tbZoomResetBtn'));
  assert.ok(doc.querySelector('.deck-zoom-bar #tbZoomInBtn'));
  assert.ok(doc.getElementById('deckRouteMeta').getAttribute('title').includes('Fail-closed'));

  // P1-06: Zero inline style="" attributes in deck.js and settings.js
  const deckSrc = fs.readFileSync(path.resolve('frontend/pages/deck.js'), 'utf8');
  const settingsSrc = fs.readFileSync(path.resolve('frontend/pages/settings.js'), 'utf8');
  assert.equal(/style\s*=\s*["']/.test(deckSrc), false, 'deck.js should not contain inline style attributes');
  assert.equal(/style\s*=\s*["']/.test(settingsSrc), false, 'settings.js should not contain inline style attributes');

  // P1-04 & P1-10: CustomSelect searchable mode, change dispatch, Escape handling, and balanced overlay guard
  const guardEvents = [];
  const sel = doc.createElement('select');
  for (let i = 0; i < 25; i += 1) {
    const opt = doc.createElement('option');
    opt.value = `v${i}`;
    opt.textContent = i === 7 ? 'Tokyo Special' : `Option ${i}`;
    sel.appendChild(opt);
  }
  let changedValue = null;
  sel.addEventListener('change', () => {
    changedValue = sel.value;
  });
  const host = doc.createElement('div');
  host.appendChild(sel);
  doc.body.appendChild(host);
  const inst = CustomSelect.enhance(sel, { onOpenChange: (open) => guardEvents.push(open) });
  assert.ok(inst.wrapper.querySelector('.rj-select-search'), 'Expected search input for 25+ options');
  CustomSelect.open(sel);
  assert.equal(CustomSelect.hasOpen(), true);
  assert.deepEqual(guardEvents, [true]);
  inst.searchInput.value = 'Tokyo';
  inst.searchInput.dispatchEvent({ type: 'input' });
  const visibleOpts = inst.wrapper.querySelectorAll('.rj-select-option').filter((o) => !o.hidden);
  assert.equal(visibleOpts.length, 1);
  visibleOpts[0].dispatchEvent({ type: 'click', stopPropagation() {} });
  assert.equal(changedValue, 'v7');
  assert.equal(CustomSelect.hasOpen(), false);
  assert.deepEqual(guardEvents, [true, false]);

  // Destroy while open also balances guard
  CustomSelect.open(sel);
  assert.deepEqual(guardEvents, [true, false, true]);
  CustomSelect.destroy(sel);
  assert.deepEqual(guardEvents, [true, false, true, false]);
  host.remove();

  // P1-04: Stepper clamping and boundary disabling
  assert.equal(clampStepValue('999', 0, 100, 5), 100);
  assert.equal(clampStepValue('-5', 0, 100, 5), 0);
  assert.equal(clampStepValue('1.234', 0, 2, 0.1), 1.2);
  const numInput = doc.createElement('input');
  numInput.setAttribute('type', 'number');
  numInput.setAttribute('min', '0');
  numInput.setAttribute('max', '10');
  numInput.setAttribute('step', '5');
  numInput.value = '5';
  const stepHost = doc.createElement('div');
  stepHost.appendChild(numInput);
  doc.body.appendChild(stepHost);
  const stepInst = enhanceNumberStepper(numInput);
  stepInst.incBtn.dispatchEvent({ type: 'click', stopPropagation() {} });
  assert.equal(numInput.value, '10');
  assert.equal(stepInst.incBtn.disabled, true);
  stepInst.decBtn.dispatchEvent({ type: 'click', stopPropagation() {} });
  stepInst.decBtn.dispatchEvent({ type: 'click', stopPropagation() {} });
  assert.equal(numInput.value, '0');
  assert.equal(stepInst.decBtn.disabled, true);
  stepHost.remove();

  // P1-06 & P1-12: Modal sizing tiers, header/footer, Escape closes nested dropdown first, focus trap & restore
  const triggerBtn = doc.getElementById('deckOpenNetworkBtn');
  triggerBtn.focus();
  assert.equal(doc.activeElement, triggerBtn);

  openFormModal({
    title: 'Tier Check',
    size: 'lg',
    renderContent: (body) => {
      body.innerHTML = `
        <select class="rj-select" id="modalTestSel">
          <option value="a">Alpha</option>
          <option value="b">Beta</option>
        </select>
        <input class="field-input" id="modalTestInput" type="text" />
      `;
      CustomSelect.initAll(body);
    },
    onSubmit: async () => true
  });

  const modalBackdrop = doc.querySelector('.rc-modal-backdrop');
  assert.ok(modalBackdrop);
  assert.ok(modalBackdrop.querySelector('.rc-modal--lg'));
  assert.ok(modalBackdrop.querySelector('.rc-modal-header'));
  assert.ok(modalBackdrop.querySelector('.rc-modal-body'));
  assert.ok(modalBackdrop.querySelector('.rc-modal-footer'));
  assert.ok(modalBackdrop.querySelector('.rc-modal-close'));
  assert.ok(modalBackdrop.contains(doc.activeElement), 'Initial focus should enter modal');

  // Escape closes nested CustomSelect before closing modal
  const modalSel = doc.getElementById('modalTestSel');
  CustomSelect.open(modalSel);
  assert.equal(CustomSelect.hasOpen(), true);
  doc.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
  assert.equal(CustomSelect.hasOpen(), false);
  assert.ok(doc.querySelector('.rc-modal-backdrop'), 'Modal should remain open after closing dropdown');

  // Shift+Tab from first focusable wraps to last; initial focus lands inside body instead of close X
  assert.equal(doc.activeElement, modalBackdrop.querySelector('.rj-select-trigger'));
  const closeX = modalBackdrop.querySelector('.rc-modal-close');
  closeX.focus();
  doc.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: true, preventDefault() {} });
  assert.equal(doc.activeElement, modalBackdrop.querySelector('[data-action="submit"]'));

  // Escape now closes modal and restores focus to triggerBtn
  doc.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
  assert.equal(doc.querySelector('.rc-modal-backdrop'), null);
  assert.equal(doc.activeElement, triggerBtn);

  // P1-04, P1-07, P2G-04: CSS static check for motion keyframes, solid overlay scrim, scrollbars, user-select, and reduced-motion
  const resetCss = fs.readFileSync(path.resolve('frontend/styles/reset.css'), 'utf8');
  const compCss = fs.readFileSync(path.resolve('frontend/styles/components.css'), 'utf8');
  assert.ok(resetCss.includes('::-webkit-scrollbar'));
  assert.ok(resetCss.includes('user-select: text'));
  assert.ok(compCss.includes('background: var(--bg-overlay);'));
  assert.equal(compCss.includes('backdrop-filter: blur(4px)'), false);
  assert.ok(compCss.includes('@keyframes rcModalBackdropIn'));
  assert.ok(compCss.includes('@keyframes rcModalPanelIn'));
  assert.ok(compCss.includes('@keyframes rjToastSlideIn'));
  assert.ok(compCss.includes('@keyframes rjRouteFadeIn'));
  assert.ok(compCss.includes('prefers-reduced-motion: reduce'));
});

test('2.0c concurrency: fetchSeq rejects stale snapshots, live modals update & guard superseded, LIFO Escape, renderContent throw cleanup, and Settings autosave races', async () => {
  const { doc, pushListeners } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { CustomSelect } = await import('../../frontend/components/custom_select.js');
  const { openFormModal, closeAllModals } = await import('../../frontend/components/dialog_modal.js');
  const { flushPendingSettingsSaves } = await import('../../frontend/services/settings_autosave.js');
  const { bumpSliceSeq, commitSliceIfCurrent, getState, nextSliceSeq, setState } = await import('../../frontend/state.js');

  await bootstrapApp();
  await new Promise((r) => setTimeout(r, 15));

  // P2R-03: Out-of-order fetchSeq rejects stale snapshot without overwriting newer connected state.
  const staleSeq = nextSliceSeq('deckSnapshot');
  const freshSeq = bumpSliceSeq('deckSnapshot');
  const connectedSnap = {
    ...getState().deckSnapshot,
    routeGlobal: { scopeId: 'global', phase: 'connected', label: 'SG Proton', exitIp: '198.51.100.1', error: null }
  };
  assert.equal(commitSliceIfCurrent('deckSnapshot', freshSeq, connectedSnap), true);
  const staleBlockedSnap = {
    ...getState().deckSnapshot,
    routeGlobal: { scopeId: 'global', phase: 'off', label: 'Blocked', error: null }
  };
  assert.equal(commitSliceIfCurrent('deckSnapshot', staleSeq, staleBlockedSnap), false);
  assert.equal(getState().deckSnapshot.routeGlobal.phase, 'connected');

  // P2R-04 & P2R-05: Open Network Drawer updates live on deckSnapshot change while keeping Quick Import text,
  // and superseded: true does not show error toast or close modal.
  const origConnectGlobal = globalThis.rjMusmul.network.connectGlobal;
  let resolveSuperseded;
  globalThis.rjMusmul.network.connectGlobal = () =>
    new Promise((resolve) => {
      resolveSuperseded = () => resolve({ scopeId: 'global', phase: 'failed', error: null, superseded: true });
    });

  doc.getElementById('deckOpenNetworkBtn').dispatchEvent({ type: 'click' });
  const quickToggle = doc.getElementById('drawerQuickImportToggleBtn');
  if (doc.getElementById('drawerQuickImportBody').hidden) {
    quickToggle.dispatchEvent({ type: 'click' });
  }
  doc.getElementById('drawerWgLabel').value = 'Unsaved Draft';
  setState({
    deckSnapshot: {
      ...getState().deckSnapshot,
      routeGlobal: { scopeId: 'global', phase: 'off', label: 'Blocked', error: 'Route dropped' }
    }
  });
  assert.ok(doc.getElementById('drawerGlobalMeta').textContent.includes('Route dropped'));
  assert.equal(doc.getElementById('drawerWgLabel').value, 'Unsaved Draft');

  const connectBtn = doc.querySelector('[data-connect]');
  connectBtn.dispatchEvent({ type: 'click' });
  const liveConnectBtn = doc.querySelector('[data-connect]');
  assert.equal(liveConnectBtn.disabled, true);
  assert.equal(liveConnectBtn.textContent, 'Connecting\u2026');
  resolveSuperseded();
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(doc.querySelector('.rc-modal-backdrop'), 'Superseded call should not close drawer');
  assert.equal(doc.body.textContent.includes('Verification failed'), false);
  globalThis.rjMusmul.network.connectGlobal = origConnectGlobal;

  // P2R-10 & P2R-11: Nested modal LIFO Escape closes only topmost modal; navigateTo closes modals; renderContent throw cleans overlayCount.
  const startOverlay = getState().overlayCount;
  openFormModal({
    title: 'Second Modal',
    size: 'sm',
    onOpenChange: (open) => setState({ overlayCount: Math.max(0, getState().overlayCount + (open ? 1 : -1)) }),
    renderContent: (body) => {
      body.textContent = 'Top modal';
    }
  });
  assert.equal(doc.querySelectorAll('.rc-modal-backdrop').length, 2);
  doc.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {}, stopImmediatePropagation() {} });
  assert.equal(doc.querySelectorAll('.rc-modal-backdrop').length, 1);

  const beforeThrowOverlay = getState().overlayCount;
  assert.throws(() => {
    openFormModal({
      title: 'Broken Modal',
      size: 'sm',
      onOpenChange: (open) => setState({ overlayCount: Math.max(0, getState().overlayCount + (open ? 1 : -1)) }),
      renderContent: () => {
        throw new Error('boom');
      }
    });
  }, /boom/);
  assert.equal(getState().overlayCount, beforeThrowOverlay);
  assert.equal(doc.querySelectorAll('.rc-modal-backdrop').length, 1);

  // navigateTo closes open Deck modals cleanly.
  navigateTo('settings');
  assert.equal(doc.querySelectorAll('.rc-modal-backdrop').length, 0);
  closeAllModals({ immediate: true });
  assert.equal(startOverlay >= 0, true);

  // P2R-11: Switching CustomSelect A -> B never drops overlayCount to 0.
  const selA = doc.createElement('select');
  selA.innerHTML = '<option value="1">One</option>';
  const selB = doc.createElement('select');
  selB.innerHTML = '<option value="2">Two</option>';
  const host = doc.createElement('div');
  host.appendChild(selA);
  host.appendChild(selB);
  doc.body.appendChild(host);
  const deltaLog = [];
  CustomSelect.enhance(selA, { onOpenChange: (open) => deltaLog.push(open ? 1 : -1) });
  CustomSelect.enhance(selB, { onOpenChange: (open) => deltaLog.push(open ? 1 : -1) });
  CustomSelect.open(selA);
  CustomSelect.open(selB);
  assert.deepEqual(deltaLog, [1, 1, -1]);
  CustomSelect.destroy(selA);
  CustomSelect.destroy(selB);
  host.remove();

  // P2R-09: Settings auto-save keeps settingsDirty true when a second edit arrives in flight,
  // merges pending patch over background pushes, and forwards { keepalive: true } on flush.
  const origUpdateSettings = globalThis.rjMusmul.settings.update;
  let updateCallCount = 0;
  let releaseFirstSave;
  const savedPayloads = [];
  globalThis.rjMusmul.settings.update = (patch) => {
    updateCallCount += 1;
    savedPayloads.push(patch);
    if (updateCallCount === 1) {
      return new Promise((resolve) => {
        releaseFirstSave = () =>
          resolve({
            ...(getState().settingsData || {}),
            autoSleepMinutes: patch.autoSleepMinutes ?? 30
          });
      });
    }
    return Promise.resolve({
      ...(getState().settingsData || {}),
      ...patch
    });
  };

  setState({ settingsPendingPatch: null, settingsDirty: false, settingsTab: 'workspace' });
  navigateTo('settings');
  const sleepInput = doc.getElementById('setAutoSleepInput');
  sleepInput.value = '45';
  sleepInput.dispatchEvent({ type: 'change' });
  assert.equal(getState().settingsDirty, true);

  // Flush first edit (in flight).
  const firstFlush = flushPendingSettingsSaves();
  await new Promise((r) => setTimeout(r, 10));
  // Edit hotkey while first updateSettings is still in flight.
  const hkSelect = doc.getElementById('setHotkeySelect');
  hkSelect.value = 'alt+v';
  hkSelect.dispatchEvent({ type: 'change' });

  // Background deckChanged push arrives with old settings; pending patch must survive.
  pushListeners.get('rjmm:deckChanged')({ reason: 'radar', ts: 2 });
  await new Promise((r) => setTimeout(r, 10));
  releaseFirstSave();
  await firstFlush;
  await new Promise((r) => setTimeout(r, 460));
  assert.equal(getState().settingsData.autoSleepMinutes, 45);
  assert.equal(getState().settingsData.globalHotkey, 'alt+v');
  assert.equal(getState().settingsPendingPatch, null);
  assert.equal(getState().settingsDirty, false);
  assert.equal(savedPayloads.some((p) => p.globalHotkey === 'alt+v'), true);

  globalThis.rjMusmul.settings.update = origUpdateSettings;
  setState({ settingsPendingPatch: null, settingsDirty: false });
  navigateTo('deck');
});

test('2.0d visual craft & animation fixes: easing split, drawer, keyed tabs/chevrons, phaseTone, active profile rows, contrast, variable fonts, toast cap/dedup, and shell icons', async () => {
  const { doc } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { CustomSelect } = await import('../../frontend/components/custom_select.js');
  const { openFormModal, closeAllModals } = await import('../../frontend/components/dialog_modal.js');
  const { showToast, dismissToast } = await import('../../frontend/components/toast.js');
  const { phaseTone, phaseBadgeClass, formatGlobalSettingsStatus, isActiveGlobalProfile } =
    await import('../../frontend/components/route_status.js');
  const { getState, setState } = await import('../../frontend/state.js');

  await bootstrapApp();
  await new Promise((r) => setTimeout(r, 15));

  // P2U-12: index.html delegates shell icons to icons.js
  assert.ok(doc.getElementById('navDeckBtn').innerHTML.includes('<svg'));
  assert.ok(doc.getElementById('winCloseBtn').innerHTML.includes('<svg'));
  assert.equal(/<svg/.test(INDEX_HTML), false, 'index.html should hydrate SVGs from icons.js');

  // P2G-01, P2G-02, P2G-04, P2G-10, P2U-03, P2U-06, P2U-10, P2U-11 CSS checks
  const tokensCss = fs.readFileSync(path.resolve('frontend/styles/tokens.css'), 'utf8');
  const resetCss = fs.readFileSync(path.resolve('frontend/styles/reset.css'), 'utf8');
  const compCss = fs.readFileSync(path.resolve('frontend/styles/components.css'), 'utf8');
  const pagesCss = fs.readFileSync(path.resolve('frontend/styles/pages.css'), 'utf8');
  const controlsJs = fs.readFileSync(path.resolve('frontend/components/custom_controls.js'), 'utf8');

  assert.ok(tokensCss.includes('--ease-med: cubic-bezier'));
  assert.ok(tokensCss.includes('--ease-out: cubic-bezier'));
  assert.equal(compCss.includes('var(--transition-med)'), false, 'animation must use duration-free easing token');
  assert.ok(compCss.includes('animation-delay: 0ms !important;'));
  assert.ok(compCss.includes('.deck-zoom-btn:active:not(:disabled)'));
  assert.ok(compCss.includes('pointer-events: none;'));
  assert.ok(compCss.includes('color: var(--btn-primary-fg);'));
  assert.ok(tokensCss.includes('--btn-primary-bg: #067a6e;'));
  assert.ok(tokensCss.includes('--btn-primary-fg: #ffffff;'));
  assert.ok(compCss.includes('background: var(--bg-surface);'));
  assert.ok(compCss.includes('z-index: 80;'));
  assert.ok(compCss.includes('z-index: 200;'));
  assert.ok(compCss.includes('z-index: 220;'));
  assert.ok(compCss.includes('z-index: 300;'));
  assert.ok(controlsJs.includes('new WeakMap()'));
  assert.ok(resetCss.includes('::selection'));
  assert.ok(pagesCss.includes('.deck-route-title-text'));
  assert.ok(pagesCss.includes(".deck-folder-toggle[aria-expanded='true'] .deck-folder-chevron"));
  assert.ok(pagesCss.includes('margin-top: 0;'));
  assert.equal(pagesCss.includes('.deck-folder-items {\n    display: flex;\n    flex-direction: column;\n    gap: 3px;\n    animation:'), false);

  // P2U-05: True variable offline WOFF2 fonts with fvar table index 47
  const fontFiles = fs.readdirSync(path.resolve('frontend/assets/fonts'));
  assert.deepEqual(
    fontFiles.sort(),
    ['inter-var.woff2', 'jetbrains-mono-var.woff2', 'plus-jakarta-sans-var.woff2']
  );
  for (const fname of fontFiles) {
    const buf = fs.readFileSync(path.resolve('frontend/assets/fonts', fname));
    assert.equal(buf.subarray(0, 4).toString('ascii'), 'wOF2');
    const numTables = buf.readUInt16BE(12);
    let off = 48;
    let hasFvar = false;
    for (let i = 0; i < numTables; i += 1) {
      const flag = buf[off++];
      const idx = flag & 0x3f;
      if (idx === 47) hasFvar = true;
      if (idx === 63) off += 4;
      while (buf[off++] & 0x80) {}
      if ((idx === 10 || idx === 11) && ((flag >> 6) & 3) === 0) {
        while (buf[off++] & 0x80) {}
      }
    }
    assert.equal(hasFvar, true, `${fname} must be a variable font with fvar table`);
  }

  // P2U-01 & P2U-02: Shared route phase helpers
  assert.equal(phaseTone('connected'), 'ok');
  assert.equal(phaseTone('connecting'), 'warn');
  assert.equal(phaseTone('off'), 'err');
  assert.equal(phaseBadgeClass('connecting'), 'badge badge--warn');
  assert.equal(formatGlobalSettingsStatus({ phase: 'connecting', label: 'SG Proton' }).dotClass, 'status-dot status-dot--warn');
  assert.equal(isActiveGlobalProfile({ id: 'p1', label: 'SG Proton' }, { phase: 'connected', profileId: 'p1', label: 'SG Proton' }), true);
  assert.equal(isActiveGlobalProfile({ id: 'p2', label: 'JP' }, { phase: 'connected', profileId: 'p1', label: 'SG Proton' }), false);

  // P2G-05 & P2G-06: In-place Deck tab switch preserves #deckLayout; keyed folder keeps element identity & single rotating chevron
  const layoutEl = doc.getElementById('deckLayout');
  const folderEl = doc.querySelector('[data-folder-id="f1"]');
  assert.ok(folderEl);
  doc.getElementById('deckTabProjects').dispatchEvent({ type: 'click' });
  assert.equal(doc.getElementById('deckLayout'), layoutEl);
  assert.equal(doc.getElementById('deckFilterRow').hidden, true);
  assert.ok(doc.getElementById('deckAddProjectBtn'));
  doc.getElementById('deckTabAccounts').dispatchEvent({ type: 'click' });
  assert.equal(doc.getElementById('deckLayout'), layoutEl);
  assert.ok(doc.getElementById('deckAddAccountBtn'));
  const chevronAfter = doc.querySelector('[data-folder-id="f1"] .deck-folder-chevron');
  assert.ok(chevronAfter && chevronAfter.innerHTML.includes('m9 18 6-6-6-6'));

  // P2G-07: CustomSelect clears maxHeight on close
  const tempSel = doc.createElement('select');
  tempSel.innerHTML = '<option value="a">A</option><option value="b">B</option>';
  const tempHost = doc.createElement('div');
  tempHost.appendChild(tempSel);
  doc.body.appendChild(tempHost);
  const csInst = CustomSelect.enhance(tempSel);
  CustomSelect.open(tempSel);
  CustomSelect.close(tempSel);
  assert.equal(csInst.dropdown.style.maxHeight, '');
  CustomSelect.destroy(tempSel);
  tempHost.remove();

  // P2G-03: Modal exit keeps CustomSelect mounted until animationend/finalize; docked drawer variant renders cleanly
  const prevGetComputed = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible' });
  try {
    doc.getElementById('deckOpenNetworkBtn').dispatchEvent({ type: 'click' });
    assert.ok(doc.querySelector('.rc-modal-backdrop--drawer'));
    assert.ok(doc.querySelector('.rc-modal--drawer'));
    assert.ok(doc.getElementById('drawerQuickImportToggleBtn'));
    doc.querySelector('.rc-modal-close').dispatchEvent({ type: 'click' });
    closeAllModals({ immediate: true });

    // Atomic popover -> Account Options -> Delete Account handoff never dips overlayCount to 0
    const menuTrigger = doc.querySelector('[data-account-id="a1"] .deck-row-menu-btn');
    const overlayHistory = [];
    const { subscribe } = await import('../../frontend/state.js');
    const unsubOv = subscribe((s) => overlayHistory.push(s.overlayCount));
    menuTrigger.dispatchEvent({ type: 'click', stopPropagation() {} });
    const optsItem = doc.querySelector('#deckRowPopover [data-menu-action="options"]');
    assert.ok(optsItem);
    optsItem.dispatchEvent({ type: 'click', stopPropagation() {} });
    doc.getElementById('deleteAccBtn').dispatchEvent({ type: 'click' });
    unsubOv();
    assert.equal(overlayHistory.includes(0), false, `overlayCount dipped to 0 during handoff: ${JSON.stringify(overlayHistory)}`);
    closeAllModals({ immediate: true });
  } finally {
    globalThis.getComputedStyle = prevGetComputed;
  }

  // P2G-03: Closing a modal with a CustomSelect keeps its wrapper until finalizeClose
  closeAllModals({ immediate: true });
  const closeModal = openFormModal({
    title: 'Exit Check',
    size: 'sm',
    renderContent: (body) => {
      body.innerHTML = '<select class="rj-select" id="exitSel"><option value="1">One</option></select>';
      CustomSelect.initAll(body);
    },
    onSubmit: async () => true
  });
  globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible' });
  try {
    closeModal();
    const closingBackdrops = doc.querySelectorAll('.rc-modal-backdrop.is-closing');
    const closingBackdrop = closingBackdrops[closingBackdrops.length - 1];
    assert.ok(closingBackdrop);
    assert.ok(closingBackdrop.querySelector('.rj-select-wrapper'), 'CustomSelect should survive exit animation');
    closeModal({ immediate: true });
    assert.equal(doc.querySelector('.rc-modal-backdrop'), null);
  } finally {
    globalThis.getComputedStyle = prevGetComputed;
  }

  // P2G-09: Structured toast with icon/title/message/close, dedup, and max cap of 4
  const toastRegion = doc.getElementById('toastRegion');
  toastRegion.innerHTML = '';
  const t1 = showToast('Alpha', 'ok');
  const t1Dup = showToast('Alpha', 'ok');
  assert.equal(t1, t1Dup, 'Duplicate active toast should be deduplicated');
  assert.ok(t1.querySelector('.toast-icon'));
  assert.ok(t1.querySelector('.toast-title'));
  assert.ok(t1.querySelector('.toast-message'));
  assert.ok(t1.querySelector('.toast-close'));
  showToast('Beta', 'info');
  showToast('Gamma', 'warn');
  showToast('Delta', 'err');
  showToast('Epsilon', 'info');
  assert.equal(toastRegion.querySelectorAll('.toast').length, 4, 'Toast stack must cap at 4');
  for (const el of [...toastRegion.children]) {
    dismissToast(el, { immediate: true });
  }

  // P2U-02, P2U-08, P2U-09, P2G-08: Connected Settings row, no orphaned disconnect, scoped autosave badge, inline Backup buttons
  setState({
    deckSnapshot: {
      ...getState().deckSnapshot,
      routeGlobal: {
        scopeId: 'global',
        phase: 'connected',
        profileId: 'p1',
        label: 'SG Proton',
        exitIp: '198.51.100.1',
        error: null
      }
    },
    settingsTab: 'network'
  });
  navigateTo('settings');
  assert.equal(doc.getElementById('settingsAutosaveStatus').hidden, false);
  assert.equal(doc.getElementById('settingsAutosaveStatus').textContent, 'Auto-save on');
  assert.equal(doc.getElementById('settingsGlobalDisconnectWrap'), null);
  assert.ok(doc.querySelector('.profile-row.is-connected'));
  assert.ok(doc.querySelector('.profile-row.is-connected [data-disconnect]'));
  assert.equal(doc.getElementById('setAddProfileBtn').classList.contains('btn--accent-soft'), true);

  doc.querySelector('[data-settings-tab="privacy"]').dispatchEvent({ type: 'click' });
  assert.equal(doc.getElementById('settingsAutosaveStatus').hidden, false);

  doc.querySelector('[data-settings-tab="backup"]').dispatchEvent({ type: 'click' });
  assert.equal(doc.getElementById('settingsAutosaveStatus').hidden, true);
  assert.equal(doc.getElementById('exportBackupBtn').textContent.trim(), 'Export Backup');
  assert.equal(doc.getElementById('importBackupBtn').textContent.trim(), 'Import Backup');

  // P2G-08: In-flight Install Xray button survives background settings live patch
  doc.querySelector('[data-settings-tab="network"]').dispatchEvent({ type: 'click' });
  let releaseInstall;
  const origInstall = globalThis.rjMusmul.network.installXray;
  globalThis.rjMusmul.network.installXray = () =>
    new Promise((resolve) => {
      releaseInstall = () => resolve({ installed: true, version: 'v26.11.9' });
    });
  doc.getElementById('installXrayBtn').dispatchEvent({ type: 'click' });
  assert.equal(doc.getElementById('installXrayBtn').disabled, true);
  const { patchSettingsLiveStatus } = await import('../../frontend/pages/settings.js');
  patchSettingsLiveStatus(getState().status, getState().deckSnapshot, getState().settingsData);
  assert.equal(doc.getElementById('installXrayBtn').disabled, true);
  assert.ok(doc.getElementById('installXrayBtn').textContent.includes('Installing Xray'));
  releaseInstall();
  await new Promise((r) => setTimeout(r, 20));
  globalThis.rjMusmul.network.installXray = origInstall;
  navigateTo('deck');
});

test('2.1 UI polish: calibrated CTA tokens, read-only drawer card, split empty state, quiet chips/sidecars, sleep select vs wake, folder rail, modal footers, + Add Profile menu, Enter submit, and closing inert', async () => {
  const { doc, activatedCalls } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { openFormModal, closeAllModals } = await import('../../frontend/components/dialog_modal.js');
  const { patchDeckLive } = await import('../../frontend/pages/deck.js');
  const { getState, setState } = await import('../../frontend/state.js');

  await bootstrapApp();
  await new Promise((r) => setTimeout(r, 15));

  // P2D-01 & P2D-06: CSS tokens, soft accent buttons, folder tree rail, active bar, calm row icons
  const tokensCss = fs.readFileSync(path.resolve('frontend/styles/tokens.css'), 'utf8');
  const compCss = fs.readFileSync(path.resolve('frontend/styles/components.css'), 'utf8');
  const pagesCss = fs.readFileSync(path.resolve('frontend/styles/pages.css'), 'utf8');
  assert.ok(tokensCss.includes('--btn-primary-bg: #067a6e;'));
  assert.ok(tokensCss.includes('--btn-primary-border: #0d8f82;'));
  assert.ok(tokensCss.includes('--accent-soft-bg: rgba(7, 145, 131, 0.16);'));
  assert.ok(tokensCss.includes('--accent-soft-fg: #2dd4bf;'));
  assert.ok(compCss.includes('.btn--accent-soft'));
  assert.ok(compCss.includes('.rc-modal-footer--split'));
  assert.ok(pagesCss.includes('margin-left: 11px;'));
  assert.ok(pagesCss.includes('border-left: 1px solid var(--rc-border-subtle);'));
  assert.ok(pagesCss.includes('.deck-account-row.is-active::before'));
  assert.ok(pagesCss.includes('opacity: 0.85;'));
  assert.equal(doc.getElementById('deckAddAccountBtn').classList.contains('btn--accent-soft'), true);

  // P2D-04 / P26U-02 / CP2: Single-row layout omits full-row title (uses aria-label) and removes/restores menu button title while popover is open.
  const rowA1 = doc.querySelector('[data-account-id="a1"]');
  assert.equal(rowA1.querySelector('[data-role="route-badge"]'), null);
  assert.equal(rowA1.hasAttribute('title'), false, 'Full account row must not carry native title');
  assert.ok(rowA1.getAttribute('aria-label').includes('Global VPN'));
  const rowA1MenuBtn = rowA1.querySelector('.deck-row-menu-btn');
  assert.equal(rowA1MenuBtn.getAttribute('title'), 'Account actions');
  rowA1MenuBtn.dispatchEvent({ type: 'click', stopPropagation() {} });
  assert.equal(rowA1MenuBtn.hasAttribute('title'), false, 'Menu button must remove title while popover is open');
  doc.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {}, stopImmediatePropagation() {} });
  assert.equal(rowA1MenuBtn.getAttribute('title'), 'Account actions', 'Menu button must restore title on popover close');

  // P2D-04: Zero trailing ellipsis "…" in input/textarea placeholders across deck.js and settings.js.
  const deckSrc = fs.readFileSync(path.resolve('frontend/pages/deck.js'), 'utf8');
  const settingsSrc = fs.readFileSync(path.resolve('frontend/pages/settings.js'), 'utf8');
  const deckPlaceholders = [...deckSrc.matchAll(/placeholder="([^"]*)"/g)].map((m) => m[1]);
  const settingsPlaceholders = [...settingsSrc.matchAll(/placeholder="([^"]*)"/g)].map((m) => m[1]);
  for (const ph of [...deckPlaceholders, ...settingsPlaceholders]) {
    assert.equal(ph.endsWith('\u2026'), false, `Placeholder should not end with ellipsis: ${ph}`);
  }

  // P2D-05 / P26U-02: Clicking sleeping row sends { wake: false }; popover Wake & #vpWakeBtn send { wake: true }.
  activatedCalls.length = 0;
  doc.querySelector('[data-account-id="a2"]').dispatchEvent({ type: 'click', stopPropagation() {} });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(activatedCalls[0], ['a2', { wake: false }]);

  doc.querySelector('[data-account-id="a2"] .deck-row-menu-btn').dispatchEvent({
    type: 'click',
    stopPropagation() {}
  });
  doc.querySelector('#deckRowPopover [data-menu-action="sleep"]').dispatchEvent({
    type: 'click',
    stopPropagation() {}
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(activatedCalls[1], ['a2', { wake: true }]);

  const baseSnap = getState().deckSnapshot;
  const sleepActiveSnap = { ...baseSnap, activeAccountId: 'a2' };
  patchDeckLive(sleepActiveSnap, { ...getState(), deckSnapshot: sleepActiveSnap });
  assert.ok(doc.getElementById('vpWakeBtn'));
  doc.getElementById('vpWakeBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(activatedCalls[2], ['a2', { wake: true }]);

  // P2D-03: Split empty vs unselected viewport state.
  const unselectedSnap = { ...baseSnap, activeAccountId: null };
  patchDeckLive(unselectedSnap, { ...getState(), deckSnapshot: unselectedSnap });
  assert.ok(doc.getElementById('deckViewport').textContent.includes('Select an account'));
  assert.equal(doc.getElementById('vpAddAccountBtn').classList.contains('btn--accent-soft'), true);

  const emptySnap = { ...baseSnap, accounts: [], activeAccountId: null };
  patchDeckLive(emptySnap, { ...getState(), deckSnapshot: emptySnap });
  assert.ok(doc.getElementById('deckViewport').textContent.includes('Add your first Muse account'));
  assert.equal(doc.getElementById('vpAddAccountBtn').classList.contains('btn--primary'), true);

  // P2D-06: Ungrouped divider renders when both folders and ungrouped accounts exist.
  const mixedSnap = {
    ...baseSnap,
    accounts: [
      ...baseSnap.accounts,
      { ...baseSnap.accounts[0], id: 'a3', name: '@solo', folderId: null, active: false, pinned: false }
    ]
  };
  patchDeckLive(mixedSnap, { ...getState(), deckSnapshot: mixedSnap });
  assert.ok(doc.querySelector('[data-role="ungrouped-divider"]'));
  assert.equal(doc.querySelector('[data-role="ungrouped-divider"]').textContent, 'Ungrouped');
  patchDeckLive(baseSnap, { ...getState(), deckSnapshot: baseSnap });

  // P2D-07: Compact #tbInboxBtn shows count badge when pending > 0, icon-only when 0.
  assert.equal(doc.getElementById('tbInboxBtn').querySelector('.deck-inbox-badge').textContent, '1');
  const zeroInboxSnap = { ...baseSnap, pendingDecisions: [] };
  patchDeckLive(zeroInboxSnap, { ...getState(), deckSnapshot: zeroInboxSnap });
  assert.equal(doc.getElementById('tbInboxBtn').querySelector('.deck-inbox-badge'), null);
  patchDeckLive(baseSnap, { ...getState(), deckSnapshot: baseSnap });

  // P2D-02 & P2D-07: Network Drawer top card is read-only when active profile matches list;
  // footer hides when Quick Import collapsed and appears when expanded; fallback disconnect shows if profile missing.
  setState({
    deckSnapshot: {
      ...baseSnap,
      routeGlobal: {
        scopeId: 'global',
        phase: 'connected',
        profileId: 'p1',
        label: 'SG Proton',
        exitIp: '198.51.100.1',
        error: null
      }
    }
  });
  doc.getElementById('deckOpenNetworkBtn').dispatchEvent({ type: 'click' });
  assert.equal(doc.getElementById('drawerDisconnectBtn'), null);
  assert.ok(doc.querySelector('.profile-row.is-connected [data-disconnect-profile="p1"]'));
  const drawerFooter = doc.querySelector('.rc-modal--drawer .rc-modal-footer');
  assert.equal(drawerFooter.hidden, true);
  doc.getElementById('drawerQuickImportToggleBtn').dispatchEvent({ type: 'click' });
  assert.equal(drawerFooter.hidden, false);
  assert.equal(doc.querySelector('.rc-modal--drawer [data-action="submit"]').textContent, 'Save WireGuard Profile');
  assert.equal(doc.getElementById('drawerImportWgBtn'), null);
  // Active profile missing from list -> fallback disconnect appears in top card.
  setState({
    deckSnapshot: {
      ...getState().deckSnapshot,
      routeGlobal: {
        scopeId: 'global',
        phase: 'connected',
        profileId: 'deleted-id',
        label: 'Deleted VPN',
        exitIp: '198.51.100.2',
        error: null
      }
    }
  });
  assert.ok(doc.getElementById('drawerDisconnectBtn'));
  closeAllModals({ immediate: true });
  setState({ deckSnapshot: baseSnap });

  // P2D-07: Account Options split footer (Delete Account left, Save & Apply right; no #applyRouteNowBtn).
  doc.querySelector('[data-account-id="a1"] .deck-row-menu-btn').dispatchEvent({ type: 'click', stopPropagation() {} });
  doc.querySelector('#deckRowPopover [data-menu-action="options"]').dispatchEvent({ type: 'click', stopPropagation() {} });
  assert.ok(doc.querySelector('.rc-modal-footer--split'));
  assert.ok(doc.querySelector('.rc-modal-footer-left #deleteAccBtn'));
  assert.equal(doc.getElementById('applyRouteNowBtn'), null);
  assert.equal(doc.querySelector('.rc-modal-footer-right [data-action="submit"]').textContent, 'Save & Apply');
  closeAllModals({ immediate: true });

  // P2D-07: Decision Inbox moves Save Auto-Approve Rules to footer and Clear Logs to header.
  setState({
    deckSnapshot: {
      ...baseSnap,
      autoApproveLogs: [{ id: 1, summary: 'Approved test' }]
    }
  });
  doc.getElementById('tbInboxBtn').dispatchEvent({ type: 'click' });
  assert.equal(doc.getElementById('aaSaveBtn'), null);
  assert.equal(doc.querySelector('.rc-modal-footer [data-action="submit"]').textContent, 'Save Auto-Approve Rules');
  assert.ok(doc.getElementById('inboxClearLogsBtn'));
  closeAllModals({ immediate: true });
  setState({ deckSnapshot: baseSnap });

  // P2D-07: Enter submits from <input>, never from <textarea>; closing modal sets panel.inert = true.
  let submitCount = 0;
  const closeEnterModal = openFormModal({
    title: 'Enter Submit Check',
    size: 'sm',
    renderContent: (body) => {
      body.innerHTML = '<input id="entIn" type="text" /><textarea id="entTa"></textarea>';
    },
    onSubmit: async () => {
      submitCount += 1;
      return false;
    }
  });
  const taEl = doc.getElementById('entTa');
  taEl.dispatchEvent({ type: 'keydown', key: 'Enter', bubbles: true, target: taEl, preventDefault() {} });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(submitCount, 0);
  const inEl = doc.getElementById('entIn');
  inEl.dispatchEvent({ type: 'keydown', key: 'Enter', bubbles: true, target: inEl, preventDefault() {} });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(submitCount, 1);

  const prevGetComputed = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible' });
  try {
    closeEnterModal();
    const closingPanel = doc.querySelector('.rc-modal-backdrop.is-closing .rc-modal');
    assert.ok(closingPanel);
    assert.equal(closingPanel.inert, true);
    closeEnterModal({ immediate: true });
  } finally {
    globalThis.getComputedStyle = prevGetComputed;
  }

  // P2D-01, P2D-04 & P2D-07: Settings quiet sidecars, + Add Profile menu, Export Backup soft CTA, is-tab-entering fallback.
  setState({ settingsTab: 'network' });
  navigateTo('settings');
  const wpMeta = doc.querySelector('#settingsSidecarsRegion .rc-sidecar-meta');
  assert.ok(wpMeta && wpMeta.textContent.includes('wireproxy: bundled'));
  assert.equal(doc.querySelector('#settingsSidecarsRegion .badge--ok'), null);
  assert.ok(doc.querySelector('#settingsSidecarsRegion .badge--warn'));

  const addProfileBtn = doc.getElementById('setAddProfileBtn');
  const addProfileMenu = doc.getElementById('setAddProfileMenu');
  assert.equal(addProfileMenu.hidden, true);
  assert.equal(addProfileBtn.getAttribute('aria-expanded'), 'false');
  addProfileBtn.dispatchEvent({ type: 'click', stopPropagation() {} });
  assert.equal(addProfileMenu.hidden, false);
  assert.equal(addProfileBtn.getAttribute('aria-expanded'), 'true');
  doc.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(addProfileMenu.hidden, true);

  doc.querySelector('[data-settings-tab="backup"]').dispatchEvent({ type: 'click' });
  assert.equal(doc.getElementById('exportBackupBtn').classList.contains('btn--accent-soft'), true);
  const backupPane = doc.querySelector('[data-settings-pane="backup"]');
  assert.equal(backupPane.classList.contains('is-tab-entering'), true);
  await new Promise((r) => setTimeout(r, 230));
  assert.equal(backupPane.classList.contains('is-tab-entering'), false);

  navigateTo('deck');
});

test('2.2 live route card behind overlay and scoped push refreshes', async () => {
  const { doc, pushListeners } = setupDom();
  const { applyLiveRoutePatch, bootstrapApp, shouldRefreshSettingsForReason } =
    await import('../../frontend/app.js');
  const { closeAllModals } = await import('../../frontend/components/dialog_modal.js');
  const { formatHudRoute } = await import('../../frontend/components/route_status.js');
  const { getState, setState } = await import('../../frontend/state.js');

  await bootstrapApp();
  await new Promise((r) => setTimeout(r, 15));

  // formatHudRoute strips any trailing (Connected) suffix
  const fmt = formatHudRoute({
    routePhase: 'connected',
    routeCountryHint: '',
    routeLabel: 'JP Tokyo (Connected)',
    routeExitIp: '203.0.113.9'
  });
  assert.equal(fmt.text, 'VPN: JP Tokyo');
  assert.equal(fmt.dotClass, 'status-dot status-dot--ok');
  assert.ok(fmt.tooltip.includes('Exit IP: 203.0.113.9'));

  // P2D-10: Network Drawer open (overlayCount > 0) still updates #deckRouteDot, #deckRouteTitle, #deckRouteMeta
  doc.getElementById('deckOpenNetworkBtn').dispatchEvent({ type: 'click' });
  assert.ok(getState().overlayCount > 0);
  const origGetSnap = globalThis.rjMusmul.deck.getSnapshot;
  const connectedGlobal = {
    scopeId: 'global',
    phase: 'connected',
    label: 'SG Proton',
    countryHint: 'SG',
    exitIp: '198.51.100.77',
    error: null
  };
  globalThis.rjMusmul.deck.getSnapshot = async () => ({
    ...(await origGetSnap()),
    routeGlobal: connectedGlobal
  });
  pushListeners.get('rjmm:routeStatus')({
    global: connectedGlobal,
    hud: {
      globalPhase: 'connected',
      globalLabel: 'SG Proton',
      countryHint: 'SG',
      exitIp: '198.51.100.77'
    }
  });
  assert.equal(doc.getElementById('deckRouteDot').className, 'status-dot status-dot--ok');
  assert.equal(doc.getElementById('deckRouteTitle').textContent, 'VPN: SG (SG Proton)');
  assert.equal(doc.getElementById('deckRouteMeta').textContent, 'Exit 198.51.100.77');

  // applyLiveRoutePatch behind overlay also patches #deckRouteCard immediately
  setState({
    deckSnapshot: {
      ...getState().deckSnapshot,
      routeGlobal: {
        scopeId: 'global',
        phase: 'connecting',
        label: 'JP Edge',
        countryHint: 'JP',
        exitIp: null,
        error: null
      }
    }
  });
  applyLiveRoutePatch();
  assert.equal(doc.getElementById('deckRouteDot').className, 'status-dot status-dot--warn');
  assert.equal(doc.getElementById('deckRouteTitle').textContent, 'Connecting: JP Edge');
  assert.equal(doc.getElementById('deckRouteMeta').textContent, 'Verifying exit IP…');
  globalThis.rjMusmul.deck.getSnapshot = origGetSnap;
  closeAllModals({ immediate: true });

  // P2D-11: shouldRefreshSettingsForReason and onDeckChanged reason filtering
  let settingsCalls = 0;
  let statusCalls = 0;
  const origGetSettings = globalThis.rjMusmul.settings.get;
  const origGetStatus = globalThis.rjMusmul.getAppStatus;
  globalThis.rjMusmul.settings.get = async () => {
    settingsCalls += 1;
    return origGetSettings();
  };
  globalThis.rjMusmul.getAppStatus = async () => {
    statusCalls += 1;
    return origGetStatus();
  };
  try {
    const onDeckChanged = pushListeners.get('rjmm:deckChanged');
    for (const reason of ['radar', 'url-change', 'active-count', 'route-global']) {
      assert.equal(shouldRefreshSettingsForReason(reason), false);
      settingsCalls = 0;
      statusCalls = 0;
      onDeckChanged({ reason, ts: Date.now() });
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(settingsCalls, 0, `Expected 0 getSettings() calls for reason=${reason}`);
      const expectedStatus = reason === 'radar' || reason === 'url-change' ? 0 : 1;
      assert.equal(statusCalls, expectedStatus, `Unexpected getAppStatus() count for reason=${reason}`);
    }
    for (const reason of [
      'settings-updated',
      'sidecar-installed',
      'backup-imported',
      'profile-added',
      'profile-deleted'
    ]) {
      assert.equal(shouldRefreshSettingsForReason(reason), true);
      settingsCalls = 0;
      statusCalls = 0;
      onDeckChanged({ reason, ts: Date.now() });
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(settingsCalls, 1, `Expected 1 getSettings() call for reason=${reason}`);
      assert.equal(statusCalls, 1, `Expected 1 getAppStatus() call for reason=${reason}`);
    }
  } finally {
    globalThis.rjMusmul.settings.get = origGetSettings;
    globalThis.rjMusmul.getAppStatus = origGetStatus;
  }
});

test('2.7 auto-connect toggle calls updateSettings immediately and reverts on error', async () => {
  const { doc, getSavedSettings } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { getState, setState } = await import('../../frontend/state.js');

  await bootstrapApp();
  await new Promise((r) => setTimeout(r, 15));
  setState({ settingsTab: 'network' });
  navigateTo('settings');

  const chk = doc.getElementById('setAutoConnectRoute');
  assert.ok(chk, 'Expected #setAutoConnectRoute switch in Network tab');
  assert.equal(chk.checked, false);

  const origUpdate = globalThis.rjMusmul.settings.update;
  const patches = [];
  globalThis.rjMusmul.settings.update = async (patch) => {
    patches.push(patch);
    return origUpdate(patch);
  };
  try {
    chk.checked = true;
    chk.dispatchEvent({ type: 'change' });
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(patches, [{ autoConnectRoute: true }]);
    assert.equal(getSavedSettings().autoConnectRoute, true);
    assert.equal(getState().settingsData.autoConnectRoute, true);

    globalThis.rjMusmul.settings.update = async () => {
      throw new Error('disk full');
    };
    chk.checked = false;
    chk.dispatchEvent({ type: 'change' });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(chk.checked, true);
    assert.equal(chk.disabled, false);
    assert.ok(doc.getElementById('toastRegion').textContent.includes('disk full'));
  } finally {
    globalThis.rjMusmul.settings.update = origUpdate;
  }
  navigateTo('deck');
});

test('2.8 UI craft & shared controls: formatIpcError, makeSwitchControl, modal submittingLabel spinner, and Deck chevron popover + overlay guard + unified status casing', async () => {
  const { doc, overlayEvents } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { formatIpcError } = await import('../../frontend/services/ipc_bridge.js');
  const { makeSwitchControl } = await import('../../frontend/components/custom_controls.js');
  const { openConfirmModal, openFormModal, closeAllModals } = await import('../../frontend/components/dialog_modal.js');
  const { patchDeckLive } = await import('../../frontend/pages/deck.js');
  const { getState } = await import('../../frontend/state.js');

  // P26U-08: formatIpcError strips Electron IPC wrapper and PascalCase Error class prefixes
  assert.equal(
    formatIpcError(new Error("Error invoking remote method 'workforce:sync': WorkforceCommandError: Account route is blocked.")),
    'Account route is blocked.'
  );
  assert.equal(
    formatIpcError(new Error("Error invoking remote method 'a:b': Error: Plain error")),
    'Plain error'
  );
  assert.equal(formatIpcError('Network error: timed out'), 'Network error: timed out');
  assert.equal(formatIpcError('', 'Fallback msg'), 'Fallback msg');
  assert.equal(formatIpcError({}, 'Fallback msg'), 'Fallback msg');

  // P26U-05: makeSwitchControl builds proper .rj-switch wrapper + .rj-switch-track
  const changes = [];
  const sw = makeSwitchControl('testSwitch', true, {
    ariaLabel: 'Test toggle',
    onChange: (val) => changes.push(val)
  });
  assert.ok(sw.wrap.classList.contains('rj-switch'));
  assert.equal(sw.input.id, 'testSwitch');
  assert.equal(sw.input.getAttribute('type'), 'checkbox');
  assert.equal(sw.input.checked, true);
  assert.equal(sw.input.getAttribute('aria-label'), 'Test toggle');
  assert.ok(sw.wrap.querySelector('.rj-switch-track'));
  sw.input.checked = false;
  sw.input.dispatchEvent({ type: 'change' });
  assert.deepEqual(changes, [false]);

  const disabledSw = makeSwitchControl('disSwitch', false, { disabled: true });
  assert.ok(disabledSw.wrap.classList.contains('disabled'));
  assert.equal(disabledSw.input.disabled, true);

  // P26U-09: openFormModal and openConfirmModal show inline .rc-btn-spinner + submittingLabel while pending
  let releaseSubmit;
  openFormModal({
    title: 'Spinner Check',
    submitLabel: 'Adopt',
    submittingLabel: 'Adopting...',
    renderContent: (body) => {
      body.textContent = 'Body';
    },
    onSubmit: () =>
      new Promise((resolve) => {
        releaseSubmit = resolve;
      })
  });
  const submitBtn = doc.querySelector('.rc-modal [data-action="submit"]');
  assert.equal(submitBtn.textContent, 'Adopt');
  submitBtn.dispatchEvent({ type: 'click' });
  assert.equal(submitBtn.disabled, true);
  assert.ok(submitBtn.classList.contains('is-submitting'));
  assert.equal(submitBtn.getAttribute('aria-busy'), 'true');
  assert.ok(submitBtn.querySelector('.rc-btn-spinner svg'));
  assert.equal(submitBtn.querySelector('.rc-btn-label').textContent, 'Adopting...');
  releaseSubmit(false);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(submitBtn.disabled, false);
  assert.equal(submitBtn.classList.contains('is-submitting'), false);
  assert.equal(submitBtn.textContent, 'Adopt');
  closeAllModals({ immediate: true });

  let releaseConfirm;
  openConfirmModal({
    title: 'Confirm Spinner',
    body: 'Sure?',
    confirmLabel: 'Delete',
    submittingLabel: 'Deleting...',
    danger: true,
    onConfirm: () =>
      new Promise((_, reject) => {
        releaseConfirm = () =>
          reject(new Error("Error invoking remote method 'x:y': DomainError: Boom"));
      })
  });
  const confirmBtn = doc.querySelector('.rc-modal [data-action="confirm"]');
  confirmBtn.dispatchEvent({ type: 'click' });
  assert.ok(confirmBtn.classList.contains('is-submitting'));
  assert.equal(confirmBtn.querySelector('.rc-btn-label').textContent, 'Deleting...');
  releaseConfirm();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(confirmBtn.disabled, false);
  assert.equal(doc.querySelector('.rc-modal .field-error').textContent, 'Boom');
  closeAllModals({ immediate: true });

  // P26U-01 & P26U-02: Deck single-row chevron popover, overlay guard, Escape focus restore, and unified status casing
  await bootstrapApp();
  await new Promise((r) => setTimeout(r, 15));

  const row1 = doc.querySelector('[data-account-id="a1"]');
  const trigger1 = row1.querySelector('.deck-row-menu-btn');
  assert.equal(trigger1.getAttribute('aria-haspopup'), 'menu');
  assert.equal(trigger1.getAttribute('aria-expanded'), 'false');

  const beforeOv = overlayEvents.length;
  trigger1.dispatchEvent({ type: 'click', stopPropagation() {} });
  assert.equal(overlayEvents[beforeOv], true);
  assert.equal(trigger1.getAttribute('aria-expanded'), 'true');
  assert.ok(row1.classList.contains('is-menu-open'));
  const popover = doc.getElementById('deckRowPopover');
  assert.ok(popover && popover.getAttribute('role') === 'menu');
  const items = popover.querySelectorAll('.deck-row-popover-item');
  assert.deepEqual(
    items.map((el) => el.getAttribute('data-menu-action')),
    ['pin', 'sleep', 'options']
  );

  // Escape closes popover, decrements overlay guard, and restores focus to trigger
  doc.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {}, stopImmediatePropagation() {} });
  assert.equal(doc.getElementById('deckRowPopover'), null);
  assert.equal(trigger1.getAttribute('aria-expanded'), 'false');
  assert.equal(overlayEvents[beforeOv + 1], false);
  assert.equal(doc.activeElement, trigger1);

  // Unified status badge casing across Ready / Idle / Busy / Done / Approval / Stuck / Sleeping / Blocked
  const baseSnap = getState().deckSnapshot;
  const cases = [
    { patch: { sleeping: true, routeOpen: true, radarStatus: 'idle' }, label: 'Sleeping', dot: 'status-dot--idle' },
    { patch: { sleeping: false, routeOpen: false, radarStatus: 'idle' }, label: 'Blocked', dot: 'status-dot--err' },
    { patch: { sleeping: false, routeOpen: true, radarStatus: 'unknown' }, label: 'Ready', dot: 'status-dot--ok' },
    { patch: { sleeping: false, routeOpen: true, radarStatus: 'idle' }, label: 'Idle', dot: 'status-dot--ok' },
    { patch: { sleeping: false, routeOpen: true, radarStatus: 'working' }, label: 'Busy', dot: 'status-dot--warn' },
    { patch: { sleeping: false, routeOpen: true, radarStatus: 'done' }, label: 'Done', dot: 'status-dot--ok' },
    { patch: { sleeping: false, routeOpen: true, radarStatus: 'waiting-approval' }, label: 'Approval', dot: 'status-dot--err' },
    { patch: { sleeping: false, routeOpen: true, radarStatus: 'stuck' }, label: 'Stuck', dot: 'status-dot--err' }
  ];
  for (const c of cases) {
    const snap = {
      ...baseSnap,
      accounts: baseSnap.accounts.map((a) => (a.id === 'a1' ? { ...a, ...c.patch } : a))
    };
    patchDeckLive(snap, { ...getState(), deckSnapshot: snap });
    const r = doc.querySelector('[data-account-id="a1"]');
    assert.equal(r.querySelector('[data-role="state-badge"]').textContent, c.label);
    assert.ok(r.querySelector('[data-role="account-dot"]').className.includes(c.dot));
  }
});

test('2.9 core UI polish: modal viewport-fixed CustomSelect + keyboard highlight, pagination bar, and Settings studioSoundEnabled toggle', async () => {
  const { doc, getSavedSettings } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { CustomSelect } = await import('../../frontend/components/custom_select.js');
  const { openFormModal, closeAllModals } = await import('../../frontend/components/dialog_modal.js');
  const { paginateItems, mountPaginationBar, destroyPaginationBar } = await import('../../frontend/components/pagination.js');
  const { getState, setState } = await import('../../frontend/state.js');

  await bootstrapApp();
  await new Promise((r) => setTimeout(r, 15));

  // 1. Viewport-fixed CustomSelect inside .rc-modal: .is-viewport-overlay, ArrowDown .is-highlighted, Enter commit, balanced overlay guard
  const selectGuard = [];
  let modalSelectVal = 'a';
  openFormModal({
    title: 'Modal Select Check',
    size: 'sm',
    renderContent: (body) => {
      body.innerHTML = `
        <select class="rj-select" id="modalViewportSel">
          <option value="a">Alpha</option>
          <option value="b">Beta</option>
          <option value="c">Gamma</option>
        </select>
      `;
      const sel = body.querySelector('#modalViewportSel');
      sel.addEventListener('change', () => {
        modalSelectVal = sel.value;
      });
      CustomSelect.enhance(sel, { onOpenChange: (open) => selectGuard.push(open) });
    },
    onSubmit: async () => true
  });

  const modalSel = doc.getElementById('modalViewportSel');
  const modalWrap = modalSel.parentNode.querySelector('.rj-select-wrapper');
  const modalDropdown = modalWrap.querySelector('.rj-select-dropdown');
  const modalTrigger = modalWrap.querySelector('.rj-select-trigger');

  CustomSelect.open(modalSel);
  assert.ok(modalDropdown.classList.contains('is-viewport-overlay'), 'CustomSelect inside .rc-modal must enable .is-viewport-overlay');
  assert.deepEqual(selectGuard, [true]);
  modalTrigger.dispatchEvent({ type: 'keydown', key: 'ArrowDown', preventDefault() {} });
  const highlighted = modalDropdown.querySelector('.rj-select-option.is-highlighted');
  assert.ok(highlighted && highlighted.dataset.value === 'b', 'ArrowDown must highlight next option');
  modalTrigger.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() {} });
  assert.equal(modalSelectVal, 'b');
  assert.equal(CustomSelect.hasOpen(), false);
  assert.deepEqual(selectGuard, [true, false]);
  closeAllModals({ immediate: true });

  // 2. pagination.js: paginateItems clamping + mountPaginationBar render/auto-hide/buttons/Per page
  const clamped = paginateItems([1, 2, 3, 4, 5], 99, 2);
  assert.equal(clamped.page, 3);
  assert.equal(clamped.totalPages, 3);
  assert.deepEqual(clamped.items, [5]);
  const emptySlice = paginateItems([], 2, 25);
  assert.equal(emptySlice.totalItems, 0);
  assert.equal(emptySlice.totalPages, 1);

  const pageHost = doc.createElement('div');
  doc.body.appendChild(pageHost);
  mountPaginationBar(pageHost, { page: 1, totalPages: 1, totalItems: 0, pageSize: 25 });
  assert.equal(pageHost.hidden, true);
  assert.equal(pageHost.innerHTML, '');

  const pageChanges = [];
  const sizeChanges = [];
  const pageGuard = [];
  mountPaginationBar(pageHost, {
    page: 2,
    totalPages: 4,
    totalItems: 95,
    pageSize: 25,
    onPageChange: (p) => pageChanges.push(p),
    onPageSizeChange: (s) => sizeChanges.push(s),
    onOpenChange: (o) => pageGuard.push(o)
  });
  assert.equal(pageHost.hidden, false);
  assert.ok(pageHost.querySelector('.rc-ac-pagination'));
  assert.ok(pageHost.textContent.includes('Showing 26-50 of 95'));
  assert.ok(pageHost.textContent.includes('Page 2 of 4'));

  pageHost.querySelector('[data-page-action="first"]').dispatchEvent({ type: 'click', bubbles: true });
  pageHost.querySelector('[data-page-action="prev"]').dispatchEvent({ type: 'click', bubbles: true });
  pageHost.querySelector('[data-page-action="next"]').dispatchEvent({ type: 'click', bubbles: true });
  pageHost.querySelector('[data-page-action="last"]').dispatchEvent({ type: 'click', bubbles: true });
  assert.deepEqual(pageChanges, [1, 1, 3, 4]);

  const sizeSel = pageHost.querySelector('.rc-ac-page-size-native');
  assert.ok(sizeSel);
  CustomSelect.open(sizeSel);
  assert.deepEqual(pageGuard, [true]);
  sizeSel.value = '50';
  sizeSel.dispatchEvent({ type: 'change' });
  assert.deepEqual(sizeChanges, [50]);
  destroyPaginationBar(pageHost);
  assert.deepEqual(pageGuard, [true, false]);
  pageHost.remove();

  // 3. Settings Workspace tab: #setStudioSoundEnabled toggle persists immediately and reverts on error
  setState({ settingsTab: 'workspace' });
  navigateTo('settings');
  const soundChk = doc.getElementById('setStudioSoundEnabled');
  assert.ok(soundChk, 'Expected #setStudioSoundEnabled in Workspace tab');
  assert.equal(soundChk.checked, false);

  const origUpdate = globalThis.rjMusmul.settings.update;
  const patches = [];
  globalThis.rjMusmul.settings.update = async (patch) => {
    patches.push(patch);
    return origUpdate(patch);
  };
  try {
    soundChk.checked = true;
    soundChk.dispatchEvent({ type: 'change' });
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(patches, [{ studioSoundEnabled: true }]);
    assert.equal(getSavedSettings().studioSoundEnabled, true);
    assert.equal(getState().settingsData.studioSoundEnabled, true);

    globalThis.rjMusmul.settings.update = async () => {
      throw new Error('save failed');
    };
    soundChk.checked = false;
    soundChk.dispatchEvent({ type: 'change' });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(soundChk.checked, true);
    assert.ok(doc.getElementById('toastRegion').textContent.includes('save failed'));
  } finally {
    globalThis.rjMusmul.settings.update = origUpdate;
  }
  navigateTo('deck');
});

test('CP2 tooltip guardrails and Decision Inbox UX: focus-visible, ancestor title stashing, suppressed targets, active account switch label, quiet notice, Trusted Rules chips, and Trust Site', async () => {
  const { doc, trustCalls } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { initTooltips } = await import('../../frontend/components/tooltip.js');
  const { closeAllModals } = await import('../../frontend/components/dialog_modal.js');
  const { getState, setState } = await import('../../frontend/state.js');

  await bootstrapApp();
  await new Promise((r) => setTimeout(r, 15));

  // --- 1. tooltip.js CP2 behaviors ---
  const ctrl = initTooltips({ delayMs: 0 });
  ctrl.dispose();
  const tipCtrl = initTooltips({ delayMs: 0 });

  // focusin without :focus-visible does NOT show tooltip (prevents mouse-click blink)
  const focusBtn = doc.createElement('button');
  focusBtn.setAttribute('title', 'Action tip');
  focusBtn.matches = () => false;
  doc.body.appendChild(focusBtn);
  doc.dispatchEvent({ type: 'focusin', target: focusBtn });
  assert.equal(tipCtrl.tipEl.classList.contains('is-visible'), false, 'focusin without :focus-visible must not show tooltip');

  // focusin WITH :focus-visible DOES show tooltip
  focusBtn.matches = (sel) => sel === ':focus-visible';
  doc.dispatchEvent({ type: 'focusin', target: focusBtn });
  assert.equal(tipCtrl.tipEl.classList.contains('is-visible'), true);
  assert.equal(tipCtrl.tipEl.textContent, 'Action tip');
  tipCtrl.hide();
  assert.equal(focusBtn.getAttribute('title'), 'Action tip');

  // Ancestor title is stashed on child hover and restored on hide
  const ancestor = doc.createElement('div');
  ancestor.setAttribute('title', 'Ancestor hint');
  const childBtn = doc.createElement('button');
  childBtn.setAttribute('title', 'Child hint');
  ancestor.appendChild(childBtn);
  doc.body.appendChild(ancestor);

  doc.dispatchEvent({ type: 'mouseover', target: childBtn });
  assert.equal(tipCtrl.tipEl.classList.contains('is-visible'), true);
  assert.equal(tipCtrl.tipEl.textContent, 'Child hint');
  assert.equal(childBtn.getAttribute('title'), null);
  assert.equal(childBtn.getAttribute('data-rj-saved-title'), 'Child hint');
  assert.equal(ancestor.getAttribute('title'), null);
  assert.equal(ancestor.getAttribute('data-rj-saved-title'), 'Ancestor hint');

  doc.dispatchEvent({ type: 'mouseout', target: childBtn, relatedTarget: doc.body });
  assert.equal(tipCtrl.tipEl.classList.contains('is-visible'), false);
  assert.equal(childBtn.getAttribute('title'), 'Child hint');
  assert.equal(ancestor.getAttribute('title'), 'Ancestor hint');
  assert.equal(ancestor.getAttribute('data-rj-saved-title'), null);

  // [aria-expanded="true"] is suppressed and still stashes ancestor title cleanly
  const expandedBtn = doc.createElement('button');
  expandedBtn.setAttribute('title', 'Menu actions');
  expandedBtn.setAttribute('aria-expanded', 'true');
  ancestor.appendChild(expandedBtn);
  doc.dispatchEvent({ type: 'mouseover', target: expandedBtn });
  assert.equal(tipCtrl.tipEl.classList.contains('is-visible'), false);
  assert.equal(ancestor.getAttribute('title'), null);
  assert.equal(ancestor.getAttribute('data-rj-saved-title'), 'Ancestor hint');
  tipCtrl.hide();
  assert.equal(ancestor.getAttribute('title'), 'Ancestor hint');

  // Disabled control without [data-tooltip-disabled] is suppressed
  const disBtn = doc.createElement('button');
  disBtn.disabled = true;
  disBtn.setAttribute('title', 'Hidden disabled tip');
  doc.body.appendChild(disBtn);
  doc.dispatchEvent({ type: 'mouseover', target: disBtn });
  assert.equal(tipCtrl.tipEl.classList.contains('is-visible'), false);
  tipCtrl.hide();

  // Disabled control WITH [data-tooltip-disabled="true"] shows its reason tooltip
  const disReasonBtn = doc.createElement('button');
  disReasonBtn.disabled = true;
  disReasonBtn.setAttribute('title', 'Attach an account first');
  disReasonBtn.setAttribute('data-tooltip-disabled', 'true');
  doc.body.appendChild(disReasonBtn);
  doc.dispatchEvent({ type: 'mouseover', target: disReasonBtn });
  assert.equal(tipCtrl.tipEl.classList.contains('is-visible'), true);
  assert.equal(tipCtrl.tipEl.textContent, 'Attach an account first');
  tipCtrl.hide();
  assert.equal(disReasonBtn.getAttribute('title'), 'Attach an account first');

  focusBtn.remove();
  ancestor.remove();
  disBtn.remove();
  disReasonBtn.remove();
  tipCtrl.dispose();

  // --- 2. Decision Inbox CP2 upgrades ---
  const baseSnap = getState().deckSnapshot;
  const enrichedSnap = {
    ...baseSnap,
    autoApproveConfig: {
      enabled: true,
      smart: false,
      warned: true,
      trustedSites: ['docs.example.com'],
      trustedCategories: ['open-site'],
      trustedChats: ['/thread/trusted-1']
    },
    pendingDecisions: [
      {
        accountId: 'a1',
        fingerprint: 'fp-non-checkout',
        site: 'assets.example.com',
        category: 'open-site',
        chat: '/thread/abc12345',
        summary: 'Open assets.example.com',
        checkout: false,
        firstSeen: 100
      },
      {
        accountId: 'a1',
        fingerprint: 'fp-checkout',
        site: 'pay.example.com',
        category: 'checkout',
        chat: '/thread/pay99',
        summary: 'Confirm checkout payment',
        checkout: true,
        firstSeen: 101
      }
    ]
  };
  const origGetSnap = globalThis.rjMusmul.deck.getSnapshot;
  globalThis.rjMusmul.deck.getSnapshot = async () => enrichedSnap;
  try {
    setState({ deckSnapshot: enrichedSnap });

    doc.getElementById('tbInboxBtn').dispatchEvent({ type: 'click' });
    const modalBody = doc.querySelector('.rc-modal-body');
    assert.ok(modalBody);

    // Switch label names active account
    assert.equal(doc.getElementById('aaEnabledLabel').textContent, 'Enable Auto-Approve for @scriptwriter');

    // Compact .inbox-notice-quiet when warned === true, with U-02 [UNVERIFIED] stripped (P4U-03)
    const quietNotice = modalBody.querySelector('.inbox-notice-quiet');
    assert.ok(quietNotice, 'Expected .inbox-notice-quiet when warned === true');
    assert.equal(modalBody.querySelector('.notice-banner'), null);
    assert.equal(quietNotice.textContent.includes('U-02 [UNVERIFIED]'), false);
    assert.ok(quietNotice.textContent.includes('Live muse.ai approval-card selectors are heuristic'));

    // Trusted Rules chips render and remove via autoApproveApi.removeTrust
    const trustRegion = doc.getElementById('inboxTrustRegion');
    assert.ok(trustRegion);
    assert.ok(trustRegion.textContent.includes('Trusted Rules (3)'));
    const chips = trustRegion.querySelectorAll('.inbox-trust-chip');
    assert.equal(chips.length, 3);
    const siteChip = chips.find((c) => c.getAttribute('data-trust-kind') === 'site');
    assert.ok(siteChip && siteChip.getAttribute('data-trust-value') === 'docs.example.com');
    siteChip.querySelector('.inbox-trust-chip-remove').dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(trustCalls.remove, [{ accountId: 'a1', kind: 'site', value: 'docs.example.com' }]);

    // Trust Site appears on non-checkout pending cards and calls autoApproveApi.addTrust, omitted on checkout cards
    const pendingCards = doc.getElementById('inboxPendingRegion').querySelectorAll('.inbox-item');
    assert.equal(pendingCards.length, 2);
    const trustBtns = doc.getElementById('inboxPendingRegion').querySelectorAll('[data-trust-site="1"]');
    assert.equal(trustBtns.length, 1, 'Only non-checkout pending card should show Trust Site');
    assert.equal(trustBtns[0].textContent.trim(), 'Trust Site');
    trustBtns[0].dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(trustCalls.add, [{ accountId: 'a1', kind: 'site', value: 'assets.example.com' }]);

    closeAllModals({ immediate: true });
  } finally {
    globalThis.rjMusmul.deck.getSnapshot = origGetSnap;
    setState({ deckSnapshot: baseSnap });
  }
});

test('3.4 RC-4 & RC-5: activateSelf rejects stale switch responses, overlaySeq is monotonic, and modal close drops overlayCount immediately', async () => {
  const { doc } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { closeAllModals, openInfoModal } = await import('../../frontend/components/dialog_modal.js');
  const { rerenderCurrentRoute, setModalOverlayDelta } = await import('../../frontend/router.js');
  const { getState, setState } = await import('../../frontend/state.js');

  const seqCalls = [];
  const origSetOverlay = globalThis.rjMusmul.setOverlayOpen;
  globalThis.rjMusmul.setOverlayOpen = async (open, seq) => {
    seqCalls.push({ open: Boolean(open), seq });
    return origSetOverlay(open, seq);
  };

  const resolvers = new Map();
  const origActivate = globalThis.rjMusmul.accounts.activate;
  globalThis.rjMusmul.accounts.activate = (accountId) =>
    new Promise((resolve) => {
      const snap = getState().deckSnapshot;
      resolvers.set(accountId, () =>
        resolve({
          ...snap,
          activeAccountId: accountId
        })
      );
    });

  const origMatchMedia = globalThis.window.matchMedia;
  try {
    await bootstrapApp();

    // Seed two awake accounts in Deck and verify rapid switch A -> B ignores stale A response.
    const snap = getState().deckSnapshot;
    const twoAccountsSnap = {
      ...snap,
      activeAccountId: 'a1',
      accounts: [
        {
          id: 'a1',
          name: 'Account One',
          sleeping: false,
          pinned: false,
          routeMode: 'global_vpn',
          routeOpen: true,
          lastUrl: 'https://muse.ai/one'
        },
        {
          id: 'a2',
          name: 'Account Two',
          sleeping: false,
          pinned: false,
          routeMode: 'global_vpn',
          routeOpen: true,
          lastUrl: 'https://muse.ai/two'
        }
      ]
    };
    setState({ deckSnapshot: twoAccountsSnap });
    rerenderCurrentRoute();

    const rows = doc.querySelectorAll('.deck-account-row');
    assert.equal(rows.length, 2);

    // Click A1 then immediately click A2; resolve A2 first, then stale A1 last.
    rows[0].dispatchEvent({ type: 'click' });
    rows[1].dispatchEvent({ type: 'click' });
    assert.ok(resolvers.has('a1') && resolvers.has('a2'));
    resolvers.get('a2')();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(getState().deckSnapshot.activeAccountId, 'a2');

    resolvers.get('a1')();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(
      getState().deckSnapshot.activeAccountId,
      'a2',
      'stale activateSelf response for a1 must not overwrite newer a2 selection'
    );

    // RC-5: syncOverlayState sends strictly monotonic overlaySeq values.
    seqCalls.length = 0;
    await setModalOverlayDelta(1);
    await setModalOverlayDelta(-1);
    assert.equal(seqCalls.length, 2);
    assert.equal(seqCalls[0].open, true);
    assert.equal(seqCalls[1].open, false);
    assert.ok(
      typeof seqCalls[0].seq === 'number' &&
        typeof seqCalls[1].seq === 'number' &&
        seqCalls[1].seq > seqCalls[0].seq,
      `expected strictly increasing overlaySeq, got ${JSON.stringify(seqCalls)}`
    );

    // RC-5: Modal close() drops overlayCount immediately even when animated exit runs.
    globalThis.window.matchMedia = () => ({ matches: false });
    const closeModal = openInfoModal({
      title: 'RC-5 Immediate Release',
      body: 'Overlay drops immediately on close().',
      onOpenChange: (open) => void setModalOverlayDelta(open ? 1 : -1)
    });
    assert.equal(getState().overlayCount, 1);
    closeModal();
    assert.equal(
      getState().overlayCount,
      0,
      'overlayCount must drop immediately on modal.close() without waiting 180ms'
    );
    closeAllModals({ immediate: true });
  } finally {
    globalThis.window.matchMedia = origMatchMedia;
    globalThis.rjMusmul.accounts.activate = origActivate;
    globalThis.rjMusmul.setOverlayOpen = origSetOverlay;
  }
});

test('K37-03 & K37-09: Deck saved-chat failure shows error toast, Settings lists Alt+1..5 & Title Case hotkey badge, CustomSelect overlay matches full-width trigger, and #studioRowMenu z-index > toast', async () => {
  const { doc } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { CustomSelect } = await import('../../frontend/components/custom_select.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { setState } = await import('../../frontend/state.js');

  const origActivate = globalThis.rjMusmul.accounts.activate;
  try {
    await bootstrapApp();
    await new Promise((r) => setTimeout(r, 15));

    // K37-03: Clicking a saved project chat whose account activation fails shows an error toast instead of unhandled rejection.
    globalThis.rjMusmul.accounts.activate = async () => {
      throw new Error('Account no longer exists.');
    };
    doc.getElementById('deckTabProjects').dispatchEvent({ type: 'click' });
    const chatRow = doc.querySelector('.deck-chat-row');
    assert.ok(chatRow, 'expected saved project chat row');
    chatRow.dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 20));
    const errToast = doc.querySelector('#toastRegion .toast--err');
    assert.ok(errToast, 'expected error toast when opening saved chat for deleted/unavailable account');
    assert.ok(errToast.textContent.includes('Account no longer exists.'));

    // Phase 4.5 (Settings): Keyboard Shortcuts lists contiguous Alt+1..5 and Alt+6 / Ctrl+, for Settings.
    setState({ settingsTab: 'workspace' });
    navigateTo('settings');
    await new Promise((r) => setTimeout(r, 20));
    const shortcutText = doc.querySelector('.rc-settings-shortcuts-pad')?.textContent || '';
    assert.ok(shortcutText.includes('Alt+1..5'), 'Keyboard Shortcuts must list Alt+1..5');
    assert.ok(shortcutText.includes('Alt+6 / Ctrl+,'), 'Keyboard Shortcuts must list Alt+6 / Ctrl+,');
    assert.ok(
      shortcutText.includes('Deck') &&
        shortcutText.includes('Workforce') &&
        shortcutText.includes('Studio') &&
        shortcutText.includes('Connect') &&
        shortcutText.includes('Group Chat') &&
        shortcutText.includes('Settings'),
      'Shortcuts must name all 6 pages'
    );
    const hkBadge = doc.getElementById('hkActiveBadge');
    assert.equal(hkBadge.textContent, 'Ctrl+Alt+V', 'hotkey badge must use Title Case instead of all-caps');

    // Switch hotkey to 'off' -> badge becomes Title Case 'Off' after save.
    const hkSel = doc.getElementById('setHotkeySelect');
    hkSel.value = 'off';
    hkSel.dispatchEvent({ type: 'change' });
    await new Promise((r) => setTimeout(r, 460));
    assert.equal(hkBadge.textContent, 'Off');

    // K37-09 (CustomSelect): overlay maxW expands to match full-width modal triggers (>= 480px) clamped to viewport.
    const host = doc.createElement('div');
    const sel = doc.createElement('select');
    sel.className = 'rj-select';
    const o1 = doc.createElement('option');
    o1.value = 'one';
    o1.textContent = 'Full-Width Option One';
    sel.appendChild(o1);
    host.appendChild(sel);
    doc.body.appendChild(host);

    const origInnerW = globalThis.window.innerWidth;
    const origInnerH = globalThis.window.innerHeight;
    globalThis.window.innerWidth = 1200;
    globalThis.window.innerHeight = 800;
    try {
      CustomSelect.enhance(sel, { overlay: true });
      const inst = CustomSelect.instances.get(sel);
      inst.trigger.getBoundingClientRect = () => ({
        left: 100,
        top: 120,
        right: 580,
        bottom: 152,
        width: 480,
        height: 32
      });
      inst.dropdown.getBoundingClientRect = () => ({ width: 220, height: 80 });
      CustomSelect.open(sel);
      assert.equal(inst.dropdown.style.minWidth, '480px');
      assert.equal(inst.dropdown.style.maxWidth, '480px');
      CustomSelect.close(sel);
      CustomSelect.destroy(sel);
    } finally {
      globalThis.window.innerWidth = origInnerW;
      globalThis.window.innerHeight = origInnerH;
      host.remove();
    }

    // K37-09 (CSS): .studio-row-menu z-index is 310 (above .toast-region 300).
    const pagesCss = fs.readFileSync(path.resolve('frontend/styles/pages.css'), 'utf8');
    const menuBlock = pagesCss.match(/\.studio-row-menu\s*\{[\s\S]*?\}/);
    assert.ok(menuBlock && /z-index:\s*310\s*;/.test(menuBlock[0]), '.studio-row-menu must have z-index: 310');
  } finally {
    globalThis.rjMusmul.accounts.activate = origActivate;
  }
});

test('R1:F-14: Deck folder and project rename controls wire organizeApi, guard overlays, refresh view, and show formatIpcError toast on error', async () => {
  const { doc, overlayEvents } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { setState } = await import('../../frontend/state.js');

  const renameFolderCalls = [];
  const renameProjectCalls = [];
  const origRenameFolder = globalThis.rjMusmul.organize.renameFolder;
  const origRenameProject = globalThis.rjMusmul.organize.renameProject;
  globalThis.rjMusmul.organize.renameFolder = async (id, name) => {
    renameFolderCalls.push({ id, name });
    return origRenameFolder(id, name);
  };
  globalThis.rjMusmul.organize.renameProject = async (id, name) => {
    renameProjectCalls.push({ id, name });
    return origRenameProject(id, name);
  };

  try {
    setState({ deckSidebarTab: 'accounts', deckFilter: 'all', deckSearch: '' });
    await bootstrapApp();
    await new Promise((r) => setTimeout(r, 15));

    // Folder rename happy path
    const folderBlock = doc.querySelector('[data-folder-id="f1"]');
    assert.ok(folderBlock, 'expected folder f1');
    const renameFolderBtn = folderBlock.querySelector('[data-action="rename-folder"]');
    assert.ok(renameFolderBtn, 'expected rename-folder icon button');
    assert.equal(renameFolderBtn.getAttribute('aria-label'), 'Rename folder');
    assert.equal(renameFolderBtn.getAttribute('title'), 'Rename folder');

    const beforeFolderOv = overlayEvents.length;
    renameFolderBtn.dispatchEvent({ type: 'click', stopPropagation() {} });
    assert.equal(overlayEvents[beforeFolderOv], true, 'opening folder rename modal must set overlay open');
    const folderInput = doc.getElementById('renameFolderInput');
    assert.ok(folderInput, 'expected #renameFolderInput');
    assert.equal(folderInput.value, 'Production');

    folderInput.value = 'Studio Ops';
    doc.querySelector('[data-action="submit"]').dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(renameFolderCalls, [{ id: 'f1', name: 'Studio Ops' }]);
    assert.equal(doc.querySelector('.rc-modal-backdrop'), null, 'folder rename modal must close on success');
    assert.equal(overlayEvents[overlayEvents.length - 1], false, 'closing folder rename modal must release overlay');
    assert.equal(
      doc.querySelector('[data-folder-id="f1"] .deck-folder-name').textContent,
      'Studio Ops (2)'
    );

    // Phase 4.5 F-18: Folder rename error shows SINGLE inline .field-error (no duplicate toast)
    globalThis.rjMusmul.organize.renameFolder = async () => {
      throw new Error("Error invoking remote method 'organize:renameFolder': Error: Folder rename rejected.");
    };
    const folderToastsBefore = doc.querySelectorAll('#toastRegion .toast--err').length;
    doc.querySelector('[data-folder-id="f1"] [data-action="rename-folder"]').dispatchEvent({
      type: 'click',
      stopPropagation() {}
    });
    doc.getElementById('renameFolderInput').value = 'Broken Name';
    doc.querySelector('[data-action="submit"]').dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(doc.querySelectorAll('#toastRegion .toast--err').length, folderToastsBefore, 'Rename error must not emit duplicate toast');
    const folderInlineErr = doc.querySelector('.rc-modal-backdrop .field-error');
    assert.ok(folderInlineErr, 'expected inline .field-error on folder rename failure');
    assert.ok(folderInlineErr.textContent.includes('Folder rename rejected.'));
    assert.equal(folderInlineErr.textContent.includes('Error invoking remote method'), false);
    assert.ok(doc.querySelector('.rc-modal-backdrop'), 'modal stays open on error');
    doc.querySelector('[data-action="cancel"]').dispatchEvent({ type: 'click' });
    assert.equal(overlayEvents[overlayEvents.length - 1], false);

    // Project rename happy path
    doc.getElementById('deckTabProjects').dispatchEvent({ type: 'click' });
    const projBlock = doc.querySelector('[data-project-id="pr1"]');
    assert.ok(projBlock, 'expected project pr1');
    const renameProjBtn = projBlock.querySelector('[data-action="rename-project"]');
    assert.ok(renameProjBtn, 'expected rename-project icon button');
    assert.equal(renameProjBtn.getAttribute('aria-label'), 'Rename project');
    assert.equal(renameProjBtn.getAttribute('title'), 'Rename project');

    const beforeProjOv = overlayEvents.length;
    renameProjBtn.dispatchEvent({ type: 'click', stopPropagation() {} });
    assert.equal(overlayEvents[beforeProjOv], true, 'opening project rename modal must set overlay open');
    const projInput = doc.getElementById('renameProjectInput');
    assert.ok(projInput, 'expected #renameProjectInput');
    assert.equal(projInput.value, 'Launch');

    projInput.value = 'Q1 Release';
    doc.querySelector('[data-action="submit"]').dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(renameProjectCalls, [{ id: 'pr1', name: 'Q1 Release' }]);
    assert.equal(doc.querySelector('.rc-modal-backdrop'), null, 'project rename modal must close on success');
    assert.equal(overlayEvents[overlayEvents.length - 1], false, 'closing project rename modal must release overlay');
    assert.equal(
      doc.querySelector('[data-project-id="pr1"] .deck-folder-name').textContent,
      'Q1 Release (1)'
    );

    // Phase 4.5 F-18: Project rename error shows SINGLE inline .field-error (no duplicate toast)
    globalThis.rjMusmul.organize.renameProject = async () => {
      throw new Error("Error invoking remote method 'organize:renameProject': Error: Project rename rejected.");
    };
    const projToastsBefore = doc.querySelectorAll('#toastRegion .toast--err').length;
    doc.querySelector('[data-project-id="pr1"] [data-action="rename-project"]').dispatchEvent({
      type: 'click',
      stopPropagation() {}
    });
    doc.getElementById('renameProjectInput').value = 'Another Name';
    doc.querySelector('[data-action="submit"]').dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(doc.querySelectorAll('#toastRegion .toast--err').length, projToastsBefore, 'Rename error must not emit duplicate toast');
    const projInlineErr = doc.querySelector('.rc-modal-backdrop .field-error');
    assert.ok(projInlineErr, 'expected inline .field-error on project rename failure');
    assert.ok(projInlineErr.textContent.includes('Project rename rejected.'));
    assert.equal(projInlineErr.textContent.includes('Error invoking remote method'), false);
    assert.ok(doc.querySelector('.rc-modal-backdrop'), 'modal stays open on error');
    doc.querySelector('[data-action="cancel"]').dispatchEvent({ type: 'click' });
    assert.equal(overlayEvents[overlayEvents.length - 1], false);
  } finally {
    globalThis.rjMusmul.organize.renameFolder = origRenameFolder;
    globalThis.rjMusmul.organize.renameProject = origRenameProject;
  }
});

test('Phase 4.5 F-04/F-03/P4U-04: Empty folders stay visible with 0 accounts, Per-Account Profile hidden unless account_proxy, and Settings CustomSelect uses overlay portal', async () => {
  const { doc } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { CustomSelect } = await import('../../frontend/components/custom_select.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { patchDeckLive } = await import('../../frontend/pages/deck.js');
  const { getState, setState } = await import('../../frontend/state.js');

  setState({ deckSidebarTab: 'accounts', deckFilter: 'all', deckSearch: '' });
  await bootstrapApp();
  await new Promise((r) => setTimeout(r, 15));

  // F-04: folders must stay visible when accounts === 0
  const emptyAccSnap = { ...getState().deckSnapshot, accounts: [] };
  patchDeckLive(emptyAccSnap, { ...getState(), deckSnapshot: emptyAccSnap });
  assert.ok(doc.querySelector('[data-folder-id="f1"]'), 'Folder must stay visible when accounts === 0');

  // P4U-04: Add Account modal hides Per-Account Profile unless routeMode === account_proxy
  doc.getElementById('deckAddAccountBtn').dispatchEvent({ type: 'click' });
  const profGroup = doc.getElementById('accProfileGroup');
  const modeSel = doc.getElementById('accRouteModeSelect');
  assert.equal(profGroup.hidden, true);
  modeSel.value = 'account_proxy';
  modeSel.dispatchEvent({ type: 'change' });
  assert.equal(profGroup.hidden, false);
  modeSel.value = 'global_vpn';
  modeSel.dispatchEvent({ type: 'change' });
  assert.equal(profGroup.hidden, true);
  doc.querySelector('[data-action="cancel"]').dispatchEvent({ type: 'click' });

  // F-03: Settings selects use overlay: true (.is-viewport-overlay)
  navigateTo('settings');
  await new Promise((r) => setTimeout(r, 15));
  doc.querySelector('[data-settings-tab="privacy"]').dispatchEvent({ type: 'click' });
  const tzSel = doc.getElementById('isoTzMode');
  const tzInst = CustomSelect.instances.get(tzSel);
  assert.ok(tzInst, 'Expected CustomSelect instance on #isoTzMode');
  assert.equal(tzInst.overlay, true, 'Settings CustomSelect must enable overlay portal');
});

test('Phase 4.6 M-08/M-11/M-29/M-30/M-41/M-43: stacked modal Tab trap, openFormModal setFieldError & IME guard, Deck lease banner, Settings autosave reject-then-edit, and Manual Proxy overlay', async () => {
  const { doc } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { CustomSelect } = await import('../../frontend/components/custom_select.js');
  const { openFormModal, closeAllModals } = await import('../../frontend/components/dialog_modal.js');
  const { navigateTo } = await import('../../frontend/router.js');
  const { patchDeckLive } = await import('../../frontend/pages/deck.js');
  const { getState, setState } = await import('../../frontend/state.js');

  setState({ deckSidebarTab: 'accounts', deckFilter: 'all', deckSearch: '' });
  await bootstrapApp();
  await new Promise((r) => setTimeout(r, 15));

  // M-11: Deck write-lease banner renders for exclusive swap/employee lease and activeJobs > 0
  const baseSnap = getState().deckSnapshot;
  const swapSnap = {
    ...baseSnap,
    activeAccountId: 'a1',
    activeLease: {
      accountId: 'a1',
      exclusiveKind: 'swap',
      exclusiveLabel: 'Swap A->B',
      activeJobs: 0,
      deckActive: false,
      busy: true
    }
  };
  patchDeckLive(swapSnap, { ...getState(), deckSnapshot: swapSnap });
  const swapBanner = doc.getElementById('deckLeaseBanner');
  assert.ok(swapBanner, 'Expected #deckLeaseBanner when swap lease is active');
  assert.ok(swapBanner.textContent.includes('Account swap in progress'));

  const jobsSnap = {
    ...baseSnap,
    activeAccountId: 'a1',
    activeLease: null,
    accountLeases: {
      a1: {
        accountId: 'a1',
        exclusiveKind: null,
        exclusiveLabel: null,
        activeJobs: 2,
        deckActive: true,
        busy: true
      }
    }
  };
  patchDeckLive(jobsSnap, { ...getState(), deckSnapshot: jobsSnap });
  const jobsBanner = doc.getElementById('deckLeaseBanner');
  assert.ok(jobsBanner, 'Expected #deckLeaseBanner when activeJobs > 0');
  assert.ok(jobsBanner.textContent.includes('2 background jobs running'));

  // M-08: Stacked modal Tab trap only traps in topmost modal
  const closeLower = openFormModal({
    title: 'Lower Modal',
    renderContent: (body) => {
      body.innerHTML = '<input id="lowerInp" type="text" />';
    }
  });
  const closeUpper = openFormModal({
    title: 'Upper Modal',
    renderContent: (body) => {
      body.innerHTML = '<input id="upperInp" type="text" />';
    }
  });
  const upperInp = doc.getElementById('upperInp');
  assert.equal(doc.activeElement, upperInp, 'Topmost modal should receive initial focus');
  // Press Tab while focused on last focusable of upper modal -> wraps inside upper modal, never steals focus to lower modal
  const upperCancel = doc.querySelectorAll('.rc-modal-backdrop')[1].querySelector('[data-action="cancel"]');
  upperCancel.focus();
  let tabPrevented = false;
  doc.dispatchEvent({
    type: 'keydown',
    key: 'Tab',
    shiftKey: false,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
      tabPrevented = true;
    }
  });
  assert.equal(tabPrevented, true, 'Topmost modal should handle wrap Tab');
  assert.ok(
    doc.querySelectorAll('.rc-modal-backdrop')[1].contains(doc.activeElement),
    'Focus must remain inside topmost stacked modal'
  );
  closeUpper({ immediate: true });
  closeLower({ immediate: true });

  // M-41 & M-43: IME composing guard on Enter + setFieldError(el, msg) with aria-invalid/aria-describedby + banner outside body scroll
  let modalSubmits = 0;
  let capturedCtx = null;
  const closeForm = openFormModal({
    title: 'Validation Modal',
    renderContent: (body, _close, ctx) => {
      capturedCtx = ctx;
      body.innerHTML = `
        <div class="field-group">
          <label class="field-label" for="valName">Name</label>
          <input class="field-input" id="valName" type="text" />
        </div>
      `;
    },
    onSubmit: async (body, _close, ctx) => {
      modalSubmits += 1;
      const inp = body.querySelector('#valName');
      if (!inp.value.trim()) {
        ctx.setFieldError(inp, 'Name is required.');
        return false;
      }
    }
  });
  const valInp = doc.getElementById('valName');
  const formBody = doc.querySelector('.rc-modal-body');
  // Composing Enter must NOT submit
  formBody.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: true, target: valInp, preventDefault() {} });
  formBody.dispatchEvent({ type: 'keydown', key: 'Enter', keyCode: 229, target: valInp, preventDefault() {} });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(modalSubmits, 0, 'IME composing Enter must not trigger form submit');
  // Real Enter submits and triggers setFieldError
  formBody.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: false, target: valInp, preventDefault() {} });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(modalSubmits, 1);
  assert.equal(valInp.getAttribute('aria-invalid'), 'true');
  const descId = valInp.getAttribute('aria-describedby');
  assert.ok(descId && doc.getElementById(descId).textContent.includes('Name is required.'));
  assert.equal(doc.activeElement, valInp, 'First invalid field must receive focus');
  assert.ok(typeof capturedCtx?.setFieldError === 'function');
  assert.ok(doc.querySelector('.rc-modal-error-banner'), 'Error banner must be mounted above modal footer');
  closeForm({ immediate: true });
  closeAllModals({ immediate: true });

  // M-30: openManualProxyModal passes overlay: true to CustomSelect.initAll
  navigateTo('settings');
  await new Promise((r) => setTimeout(r, 15));
  doc.querySelector('[data-settings-tab="network"]').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 10));
  doc.getElementById('setAddProxyBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 10));
  const mpKindSel = doc.getElementById('mpKind');
  const mpKindInst = CustomSelect.instances.get(mpKindSel);
  assert.ok(mpKindInst, 'Expected CustomSelect instance on #mpKind');
  assert.equal(mpKindInst.overlay, true, 'Manual Proxy modal CustomSelect must enable overlay: true');
  closeAllModals({ immediate: true });

  // M-29: Settings autosave keeps dirtyKeys on save reject so subsequent edit still sends failed key
  const origUpdateSettings = globalThis.rjMusmul.settings.update;
  const sentPayloads = [];
  let failNext = true;
  globalThis.rjMusmul.settings.update = async (patch) => {
    sentPayloads.push({ ...patch });
    if (failNext) {
      failNext = false;
      throw new Error('Transient disk lock');
    }
    return origUpdateSettings(patch);
  };
  try {
    doc.querySelector('[data-settings-tab="workspace"]').dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 10));
    const hkSel = doc.getElementById('setHotkeySelect');
    const sleepInp = doc.getElementById('setAutoSleepInput');

    // Edit globalHotkey -> first flush rejects
    hkSel.value = 'CommandOrControl+Shift+M';
    hkSel.dispatchEvent({ type: 'change' });
    const { flushPendingSettingsSaves } = await import('../../frontend/services/settings_autosave.js');
    await flushPendingSettingsSaves({ captureNow: true });
    assert.equal(sentPayloads.length, 1);
    assert.equal(sentPayloads[0].globalHotkey, 'CommandOrControl+Shift+M');

    // Now edit a DIFFERENT key (autoSleepMinutes) -> retry payload MUST still include globalHotkey!
    sleepInp.value = '45';
    sleepInp.dispatchEvent({ type: 'change' });
    await flushPendingSettingsSaves({ captureNow: true });
    assert.equal(sentPayloads.length, 2);
    assert.equal(
      sentPayloads[1].globalHotkey,
      'CommandOrControl+Shift+M',
      'Failed key must remain in dirtyKeys and be sent on subsequent save'
    );
    assert.equal(sentPayloads[1].autoSleepMinutes, 45);
  } finally {
    globalThis.rjMusmul.settings.update = origUpdateSettings;
  }

  // Batch 2 P1-06 / P2-05 / P2-04 / P2-09: disabled input CSS, action menu nowrap width, Studio prompt header, and proportional SSH/Proxy modal grids
  const compCss2 = fs.readFileSync(path.resolve('frontend/styles/components.css'), 'utf8');
  const pagesCss2 = fs.readFileSync(path.resolve('frontend/styles/pages.css'), 'utf8');
  assert.ok(compCss2.includes('.field-input:disabled'));
  assert.ok(compCss2.includes('.field-textarea:disabled'));
  assert.ok(compCss2.includes('min-width: 224px;'));
  assert.ok(compCss2.includes('white-space: nowrap;'));
  assert.ok(pagesCss2.includes('.studio-prompt-header'));
  assert.ok(pagesCss2.includes('grid-template-columns: minmax(0, 1fr) 110px;'));
  assert.ok(pagesCss2.includes('grid-template-columns: minmax(0, 1fr) 140px;'));

  doc.querySelector('[data-settings-tab="network"]').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 10));
  doc.getElementById('setAddProxyBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(doc.querySelector('.rc-settings-grid-host-port #mpHost'));
  assert.ok(doc.querySelector('.rc-settings-grid-host-port #mpPort'));
  assert.ok(doc.querySelector('.rc-settings-grid-label-country #mpFront'));
  assert.ok(doc.querySelector('.rc-settings-grid-label-country #mpCountry'));
  closeAllModals({ immediate: true });

  doc.getElementById('setAddSshBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(doc.querySelector('.rc-settings-grid-label-country #sshLabel'));
  assert.ok(doc.querySelector('.rc-settings-grid-label-country #sshCountry'));
  assert.ok(doc.querySelector('.rc-settings-grid-host-port #sshHost'));
  assert.ok(doc.querySelector('.rc-settings-grid-host-port #sshPort'));
  const knownHostsGroup = doc.getElementById('sshKnownHosts').closest('.field-group');
  assert.equal(knownHostsGroup.parentNode.classList.contains('field-row'), false, 'known_hosts must have its own full-width row');
  closeAllModals({ immediate: true });
});

test('Batch 4 UP-01 & UP-04: autoApproveApi.setEnabled mode forwarding, Account Options & Decision Inbox mode selector, unread reply dot, scrollIntoView, and zero frontend em-dashes', async () => {
  const { doc } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { closeAllModals } = await import('../../frontend/components/dialog_modal.js');
  const { autoApproveApi } = await import('../../frontend/services/ipc_bridge.js');
  const { patchDeckLive } = await import('../../frontend/pages/deck.js');
  const { getState, setState } = await import('../../frontend/state.js');

  setState({ deckSidebarTab: 'accounts', deckFilter: 'all', deckSearch: '' });
  await bootstrapApp();
  await new Promise((r) => setTimeout(r, 15));

  const setEnabledCalls = [];
  const saveConfigCalls = [];
  const getConfigCalls = [];
  const origSetEnabled = globalThis.rjMusmul.autoApprove.setEnabled;
  const origSaveConfig = globalThis.rjMusmul.autoApprove.saveConfig;
  const origGetConfig = globalThis.rjMusmul.autoApprove.getConfig;
  globalThis.rjMusmul.autoApprove.setEnabled = async (...args) => {
    setEnabledCalls.push(args);
    return { enabled: args[1], warned: args[2], mode: args[3] || 'trusted', smart: args[3] === 'smart' };
  };
  globalThis.rjMusmul.autoApprove.saveConfig = async (accountId, cfg) => {
    saveConfigCalls.push({ accountId, cfg });
    return cfg;
  };
  globalThis.rjMusmul.autoApprove.getConfig = async (accountId) => {
    getConfigCalls.push(accountId);
    return { enabled: true, warned: true, mode: 'all', smart: false, trustedSites: [], trustedCategories: [], trustedChats: [] };
  };

  try {
    // 1. ipc_bridge autoApproveApi.setEnabled forwards optional 4th mode argument
    await autoApproveApi.setEnabled('a1', true, true, 'smart');
    await autoApproveApi.setEnabled('a1', false, true);
    assert.deepEqual(setEnabledCalls, [
      ['a1', true, true, 'smart'],
      ['a1', false, true]
    ]);
    setEnabledCalls.length = 0;

    // 2. Account Options modal exposes Auto-Approve Mode selector when enabled and enforces warning ack
    doc.querySelector('[data-account-id="a1"] .deck-row-menu-btn').dispatchEvent({ type: 'click', stopPropagation() {} });
    doc.querySelector('#deckRowPopover [data-menu-action="options"]').dispatchEvent({ type: 'click', stopPropagation() {} });
    const aaChk = doc.getElementById('editAccAutoApproveEnabled');
    const aaGroup = doc.getElementById('editAccAutoApproveModeGroup');
    const aaMode = doc.getElementById('editAccAutoApproveMode');
    const aaWarned = doc.getElementById('editAccAutoApproveWarned');
    assert.ok(aaChk && aaGroup && aaMode && aaWarned);
    assert.equal(aaGroup.hidden, true);
    const modeLabels = aaMode.querySelectorAll('option').map((o) => o.textContent.trim());
    assert.deepEqual(modeLabels, ['Trusted Only', 'Smart (Read-Only)', 'All Non-Destructive']);
    assert.ok(aaGroup.textContent.includes('Checkout, payment, and destructive actions are always blocked.'));

    aaChk.checked = true;
    aaChk.dispatchEvent({ type: 'change' });
    assert.equal(aaGroup.hidden, false);
    aaMode.value = 'all';
    aaMode.dispatchEvent({ type: 'change' });

    // Submit without warning ack -> rejected inline
    doc.querySelector('.rc-modal [data-action="submit"]').dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(setEnabledCalls.length, 0);
    assert.ok(doc.querySelector('.rc-modal .field-error').textContent.includes('heuristic selector warning'));

    // Check warning ack -> calls setEnabled with 4th mode argument
    aaWarned.checked = true;
    aaWarned.dispatchEvent({ type: 'change' });
    doc.querySelector('.rc-modal [data-action="submit"]').dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(setEnabledCalls, [['a1', true, true, 'all']]);
    closeAllModals({ immediate: true });

    // Non-active account loads its auto-approve config via getConfig
    doc.querySelector('[data-account-id="a2"] .deck-row-menu-btn').dispatchEvent({ type: 'click', stopPropagation() {} });
    doc.querySelector('#deckRowPopover [data-menu-action="options"]').dispatchEvent({ type: 'click', stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(getConfigCalls, ['a2']);
    assert.equal(doc.getElementById('editAccAutoApproveEnabled').checked, true);
    assert.equal(doc.getElementById('editAccAutoApproveMode').value, 'all');
    assert.equal(doc.getElementById('editAccAutoApproveModeGroup').hidden, false);
    closeAllModals({ immediate: true });

    // 3. Decision Inbox modal exposes Auto-Approve Mode selector when enabled and saves mode + synced smart flag
    doc.getElementById('tbInboxBtn').dispatchEvent({ type: 'click' });
    const inboxChk = doc.getElementById('aaEnabledChk');
    const inboxGroup = doc.getElementById('aaModeGroup');
    const inboxMode = doc.getElementById('aaModeSelect');
    const inboxWarned = doc.getElementById('aaWarnedChk');
    assert.ok(inboxChk && inboxGroup && inboxMode && inboxWarned);
    assert.equal(inboxGroup.hidden, true);
    assert.deepEqual(
      inboxMode.querySelectorAll('option').map((o) => o.textContent.trim()),
      ['Trusted Only', 'Smart (Read-Only)', 'All Non-Destructive']
    );
    assert.ok(inboxGroup.textContent.includes('Checkout, payment, and destructive actions are always blocked.'));

    inboxChk.checked = true;
    inboxChk.dispatchEvent({ type: 'change' });
    assert.equal(inboxGroup.hidden, false);
    inboxMode.value = 'smart';
    inboxMode.dispatchEvent({ type: 'change' });
    inboxWarned.checked = true;
    inboxWarned.dispatchEvent({ type: 'change' });
    doc.querySelector('.rc-modal [data-action="submit"]').dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(saveConfigCalls.length, 1);
    assert.equal(saveConfigCalls[0].accountId, 'a1');
    assert.equal(saveConfigCalls[0].cfg.enabled, true);
    assert.equal(saveConfigCalls[0].cfg.mode, 'smart');
    assert.equal(saveConfigCalls[0].cfg.smart, true);
    assert.equal(saveConfigCalls[0].cfg.warned, true);
    closeAllModals({ immediate: true });

    // 4. UP-04: Unread reply indicator dot on inactive rows only, disappearing when activated, plus scrollIntoView on switch
    const baseSnap = getState().deckSnapshot;
    const unreadSnap = {
      ...baseSnap,
      activeAccountId: 'a1',
      accounts: baseSnap.accounts.map((a) =>
        a.id === 'a1'
          ? { ...a, active: true, hasUnreadReply: true }
          : { ...a, active: false, hasUnreadReply: true }
      )
    };
    patchDeckLive(unreadSnap, { ...getState(), deckSnapshot: unreadSnap });

    const activeRow = doc.querySelector('[data-account-id="a1"]');
    const inactiveRow = doc.querySelector('[data-account-id="a2"]');
    const activeDot = activeRow.querySelector('[data-role="unread-dot"]');
    const inactiveDot = inactiveRow.querySelector('[data-role="unread-dot"]');
    assert.ok(activeDot && inactiveDot);
    assert.equal(inactiveDot.getAttribute('aria-label'), 'Unread reply');
    assert.equal(inactiveDot.hidden, false, 'Inactive account with hasUnreadReply must show unread dot');
    assert.equal(activeDot.hidden, true, 'Active account must hide unread dot');
    assert.ok(inactiveRow.getAttribute('aria-label').includes('Unread reply'));

    // Switching active account clears dot (when active or hasUnreadReply=false) and calls scrollIntoView({ block: 'nearest' })
    const scrollCalls = [];
    inactiveRow.scrollIntoView = (opts) => scrollCalls.push(opts);
    const switchedSnap = {
      ...baseSnap,
      activeAccountId: 'a2',
      accounts: baseSnap.accounts.map((a) =>
        a.id === 'a2'
          ? { ...a, active: true, hasUnreadReply: false }
          : { ...a, active: false, hasUnreadReply: false }
      )
    };
    patchDeckLive(switchedSnap, { ...getState(), deckSnapshot: switchedSnap });
    assert.equal(doc.querySelector('[data-account-id="a2"] [data-role="unread-dot"]').hidden, true);
    assert.deepEqual(scrollCalls, [{ block: 'nearest' }]);

    // 5. Verify zero em-dashes across the entire frontend/ directory and Section 15.4 invariants
    const walkFiles = (dir) => {
      const out = [];
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          out.push(...walkFiles(full));
        } else {
          out.push(full);
        }
      }
      return out;
    };
    const emDashHits = [];
    for (const file of walkFiles(path.resolve('frontend'))) {
      if (!/\.(js|mjs|css|html)$/i.test(file)) continue;
      const content = fs.readFileSync(file, 'utf8');
      if (content.includes('\u2014')) {
        emDashHits.push(path.relative(process.cwd(), file));
      }
    }
    assert.deepEqual(emDashHits, [], `Unexpected em-dashes found in frontend/: ${emDashHits.join(', ')}`);

    const pagesCss = fs.readFileSync(path.resolve('frontend/styles/pages.css'), 'utf8');
    assert.ok(/\.studio-row-menu\s*\{[\s\S]*?z-index:\s*310\s*;/.test(pagesCss));
    assert.ok(pagesCss.includes('.studio-job-row.is-running'));
    assert.ok(pagesCss.includes('.deck-unread-dot'));
  } finally {
    globalThis.rjMusmul.autoApprove.setEnabled = origSetEnabled;
    globalThis.rjMusmul.autoApprove.saveConfig = origSaveConfig;
    globalThis.rjMusmul.autoApprove.getConfig = origGetConfig;
  }
});

test('Phase 5.1 Tier A/B Deck & Settings: sr-only h1, shared switches, Create Project/Folder labels, clean copy, and ARIA tabs', async () => {
  const { doc } = setupDom();
  const { renderDeckPage } = await import('../../frontend/pages/deck.js');
  const { renderSettingsPage } = await import('../../frontend/pages/settings.js');
  const { closeAllModals } = await import('../../frontend/components/dialog_modal.js');
  const stage = doc.getElementById('pageStage');

  const cleanupDeck = renderDeckPage(stage);
  const deckH1 = stage.querySelector('h1.sr-only');
  assert.ok(deckH1 && deckH1.textContent === 'Deck');
  assert.equal(doc.body.textContent.includes('127.0.0.1:9'), false);
  assert.equal(doc.body.textContent.includes('Native WebContentsView'), false);

  // Create Folder submit label
  doc.getElementById('deckAddFolderBtn').dispatchEvent({ type: 'click' });
  assert.equal(doc.querySelector('[data-action="submit"]').textContent, 'Create Folder');
  closeAllModals({ immediate: true });

  // Switch to Projects via ArrowRight on Deck tablist and verify Create Project submit label
  const accTab = doc.getElementById('deckTabAccounts');
  assert.equal(accTab.getAttribute('aria-controls'), 'deckListRegion');
  accTab.dispatchEvent({ type: 'keydown', key: 'ArrowRight', preventDefault() {} });
  assert.equal(doc.getElementById('deckTabProjects').getAttribute('aria-selected'), 'true');
  assert.equal(doc.getElementById('deckTabProjects').getAttribute('tabindex'), '0');
  assert.equal(accTab.getAttribute('tabindex'), '-1');
  doc.getElementById('deckAddProjectBtn').dispatchEvent({ type: 'click' });
  assert.equal(doc.querySelector('[data-action="submit"]').textContent, 'Create Project');
  closeAllModals({ immediate: true });
  cleanupDeck?.();

  // Settings: sr-only h1, shared makeSwitchControl on #setAutoConnectRoute & #isoWebrtc, ARIA tabpanels
  stage.innerHTML = '';
  const cleanupSettings = renderSettingsPage(stage);
  const setH1 = stage.querySelector('h1.sr-only');
  assert.ok(setH1 && setH1.textContent === 'Settings');
  for (const id of ['setAutoConnectRoute', 'isoWebrtc']) {
    const chk = doc.getElementById(id);
    assert.ok(chk, `Expected #${id}`);
    assert.ok(chk.getAttribute('aria-label'), `Expected aria-label on #${id}`);
    assert.ok(chk.parentNode?.classList?.contains('rj-switch'));
    assert.equal(chk.parentNode.querySelector('.rj-switch-track')?.getAttribute('aria-hidden'), 'true');
  }
  const setTabNet = doc.getElementById('settingsTab_network');
  assert.equal(setTabNet.getAttribute('aria-controls'), 'settingsPane_network');
  assert.equal(doc.getElementById('settingsPane_network').getAttribute('aria-labelledby'), 'settingsTab_network');
  cleanupSettings?.();
});

test('Sub-Phase 5.3 B1/A3/A4/A5/A9: Decision Inbox renders auto-approve log rows safely without focusing Clear Logs, and CSS invariants hold', async () => {
  const { doc } = setupDom();
  const { renderDeckPage } = await import('../../frontend/pages/deck.js');
  const { getState, setState } = await import('../../frontend/state.js');
  const { closeAllModals } = await import('../../frontend/components/dialog_modal.js');
  const stage = doc.getElementById('pageStage');

  const cleanupDeck = renderDeckPage(stage);
  const baseSnap = getState().deckSnapshot;
  const olderTs = 1_735_400_000;
  const newerTs = 1_735_400_120;

  setState({
    deckSnapshot: {
      ...baseSnap,
      activeAccountId: null,
      pendingDecisions: [],
      autoApproveLogs: [
        {
          ts: olderTs,
          accountId: 'a1',
          site: 'docs.example.com',
          category: 'open-site',
          chat: '/thread/one',
          summary: 'Allowed docs navigation',
          matchedBy: 'site'
        },
        {
          ts: newerTs,
          accountId: 'a2',
          site: 'cdn.example.org',
          category: 'download',
          chat: '/thread/two',
          summary: 'Allowed asset download',
          matchedBy: 'smart'
        }
      ]
    }
  });

  doc.getElementById('tbInboxBtn').dispatchEvent({ type: 'click' });
  const clearBtn = doc.getElementById('inboxClearLogsBtn');
  assert.ok(clearBtn, 'Expected Clear Logs button when logs exist');
  assert.notEqual(
    doc.activeElement,
    clearBtn,
    'Decision Inbox must not auto-focus destructive Clear Logs button'
  );

  const logRows = doc.querySelectorAll('#inboxLogsRegion .inbox-log-row');
  assert.equal(logRows.length, 2, 'Expected both auto-approve log entries rendered');
  assert.equal(logRows[0].querySelector('.inbox-log-target')?.textContent, 'cdn.example.org');
  assert.ok(logRows[0].textContent.includes('Smart'));
  assert.ok(logRows[0].textContent.includes('Download'));
  assert.ok(logRows[0].textContent.includes('Allowed asset download'));
  assert.ok(logRows[0].textContent.includes('@designer'));
  assert.ok(logRows[0].textContent.includes('/thread/two'));
  assert.ok(logRows[0].querySelector('.inbox-log-time')?.textContent.length > 0);
  assert.equal(logRows[1].querySelector('.inbox-log-target')?.textContent, 'docs.example.com');
  assert.ok(logRows[1].textContent.includes('Open Site'));

  // Updating entry content at the same logs.length must refresh rendered rows.
  setState({
    deckSnapshot: {
      ...baseSnap,
      activeAccountId: null,
      pendingDecisions: [],
      autoApproveLogs: [
        {
          ts: olderTs + 10,
          accountId: 'a1',
          site: 'docs.example.com',
          category: 'open-site',
          chat: '/thread/one',
          summary: 'Updated log entry summary',
          matchedBy: 'category'
        },
        {
          ts: newerTs + 10,
          accountId: 'a2',
          site: 'news.example.net',
          category: 'open-site',
          chat: '/thread/three',
          summary: 'Allowed news check',
          matchedBy: 'all'
        }
      ]
    }
  });
  const updatedRows = doc.querySelectorAll('#inboxLogsRegion .inbox-log-row');
  assert.equal(updatedRows[0].querySelector('.inbox-log-target')?.textContent, 'news.example.net');
  assert.ok(updatedRows[1].textContent.includes('Updated log entry summary'));

  closeAllModals({ immediate: true });
  setState({ deckSnapshot: baseSnap });
  cleanupDeck?.();

  // CSS invariants: A3, A4, A5, A9
  const pagesCss = fs.readFileSync(path.resolve('frontend/styles/pages.css'), 'utf8');
  const compCss = fs.readFileSync(path.resolve('frontend/styles/components.css'), 'utf8');
  const resetCss = fs.readFileSync(path.resolve('frontend/styles/reset.css'), 'utf8');

  for (const sel of ['.deck-search-input:focus-visible', '.wf-composer-title:focus-visible', '.wf-composer-input:focus-visible']) {
    const idx = pagesCss.indexOf(sel);
    assert.ok(idx >= 0, `Expected ${sel} rule`);
    const block = pagesCss.slice(idx, pagesCss.indexOf('}', idx) + 1);
    assert.ok(block.includes('outline: none;'), `${sel} must use outline: none`);
    assert.equal(block.includes('outline: 2px solid var(--accent-bright)'), false, `${sel} must not use harsh cyan outline`);
  }

  for (const sel of ['.deck-account-row.is-active', '.wf-emp-row.is-active', '.wf-task-row.is-active']) {
    const idx = pagesCss.indexOf(`${sel} {`);
    assert.ok(idx >= 0, `Expected ${sel} rule`);
    const block = pagesCss.slice(idx, pagesCss.indexOf('}', idx) + 1);
    assert.equal(block.includes('box-shadow: inset 2px 0 0'), false, `${sel} must not use curved inset box-shadow`);
    assert.ok(pagesCss.includes(`${sel}::before`), `Expected ${sel}::before vertical bar`);
  }

  assert.ok(/\.connect-cli-menu\s*\{[\s\S]*?min-width:\s*176px;[\s\S]*?width:\s*max-content;/.test(pagesCss));
  assert.ok(/\.rj-action-menu-item:focus-visible\s*\{[\s\S]*?outline:\s*none;/.test(compCss));
  const utilIdx = resetCss.indexOf('@layer utilities');
  assert.ok(utilIdx >= 0, 'Expected @layer utilities in reset.css');
  assert.ok(resetCss.indexOf('.mono {', utilIdx) > utilIdx, 'Expected .mono inside @layer utilities');
  assert.ok(resetCss.indexOf('.tabular-nums {', utilIdx) > utilIdx, 'Expected .tabular-nums inside @layer utilities');
});

test('Sub-Phase 5.4 2.3/2.4/2.5/B5/B12/B13/C4/A11: Network Drawer auto-connect, Open Logs Folder, About tab + Copy System Info, Deck Projects search & Note tag, sidecar pills, clean timezone, and Decision Inbox dirty submit', async () => {
  const { doc, getSavedSettings } = setupDom();
  let openLogsCalls = 0;
  let copiedText = '';
  globalThis.rjMusmul.openLogsDir = async () => {
    openLogsCalls += 1;
    return { ok: true };
  };
  globalThis.rjMusmul.getAppInfo = async () => ({
    version: '0.1.0',
    electronVersion: '45.0.0',
    chromeVersion: '132.0.0',
    nodeVersion: '22.14.0',
    dbSchemaVersion: 2,
    dbMode: 'WAL',
    platform: 'win32',
    arch: 'x64',
    dataDir: 'C:\\Users\\test\\AppData\\Local\\.rjmusmul',
    logsDir: 'C:\\Users\\test\\AppData\\Local\\.rjmusmul\\logs'
  });
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      clipboard: {
        writeText: async (txt) => {
          copiedText = String(txt || '');
        }
      }
    }
  });

  try {
    const { setState } = await import('../../frontend/state.js');
    const { closeAllModals } = await import('../../frontend/components/dialog_modal.js');
    const { bootstrapApp } = await import('../../frontend/app.js');
    const { navigateTo } = await import('../../frontend/router.js');
    setState({ settingsTab: 'network', deckSidebarTab: 'accounts', deckSearch: '' });
    await bootstrapApp();
    await new Promise((r) => setTimeout(r, 30));
    navigateTo('deck');
    await new Promise((r) => setTimeout(r, 30));

    // B5: Dynamic search placeholder & Note tag on Decision Notes
    const deckSearchEl = doc.getElementById('deckSearchInput');
    assert.equal(deckSearchEl.placeholder || deckSearchEl.getAttribute('placeholder'), 'Search accounts');
    doc.getElementById('deckTabProjects').dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(deckSearchEl.placeholder, 'Search projects & notes');
    assert.equal(deckSearchEl.getAttribute('aria-label'), 'Search projects and notes');
    const noteRow = doc.querySelector('.deck-note-row');
    assert.ok(noteRow);
    assert.ok(noteRow.querySelector('.deck-note-tag')?.textContent.includes('Note'));

    // 2.3: Network Drawer Auto-Connect toggle saves via updateSettings
    doc.getElementById('deckOpenNetworkBtn').dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 25));
    const drawerAuto = doc.getElementById('drawerAutoConnectRoute');
    assert.ok(drawerAuto, 'Expected #drawerAutoConnectRoute in Network Drawer');
    assert.equal(drawerAuto.checked, false);
    drawerAuto.checked = true;
    drawerAuto.dispatchEvent({ type: 'change' });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(getSavedSettings().autoConnectRoute, true);
    closeAllModals({ immediate: true });

    // C4: Decision Inbox footer keeps Close + Save Auto-Approve Rules; submit stays disabled & neutral until dirty
    doc.getElementById('tbInboxBtn').dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 25));
    const inboxSubmit = doc.querySelector('.rc-modal [data-action="submit"]');
    const inboxCancel = doc.querySelector('.rc-modal [data-action="cancel"]');
    assert.ok(inboxCancel && inboxSubmit);
    assert.equal(inboxSubmit.disabled, true);
    assert.equal(inboxSubmit.classList.contains('btn--primary'), false);
    closeAllModals({ immediate: true });

    // A11: Account Options Delete Account button drops btn--sm
    const optBtn = doc.querySelector('.deck-account-row [data-account-options], #btnAccountOptions, [aria-label*="options" i]');
    if (optBtn) {
      optBtn.dispatchEvent({ type: 'click' });
      await new Promise((r) => setTimeout(r, 20));
      const delBtn = doc.getElementById('deleteAccBtn');
      if (delBtn) assert.equal(delBtn.classList.contains('btn--sm'), false);
      closeAllModals({ immediate: true });
    }

    // B12, B13, 2.4, 2.5: Settings sidecar pills, clean IANA timezone, Open Logs Folder, About tab + Copy System Info
    navigateTo('settings');
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(doc.querySelectorAll('.settings-sidecar-pill').length >= 2);

    doc.querySelector('[data-settings-tab="privacy"]').dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 15));
    const tzOpts = doc.getElementById('isoCustomTz').options.map((o) => o.textContent);
    assert.ok(tzOpts.includes('Asia/Singapore'));
    assert.equal(tzOpts.some((t) => t.includes('(en-SG)')), false);

    doc.querySelector('[data-settings-tab="backup"]').dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(doc.getElementById('settingsAutosaveStatus').hidden, true);
    const backupPane = doc.getElementById('settingsPane_backup');
    assert.ok(doc.getElementById('settingsDiagGrid').classList.contains('rc-diag-grid'));
    assert.equal(doc.getElementById('diagVersion'), null);
    assert.equal(doc.getElementById('diagPlatform'), null);
    assert.ok(doc.getElementById('diagDb'));
    assert.ok(doc.getElementById('diagVault'));
    assert.ok(doc.getElementById('diagDataDir'));
    assert.ok(doc.getElementById('diagLogsDir'));
    assert.equal(backupPane.textContent.includes('App Version'), false);
    assert.equal(backupPane.textContent.includes('Platform'), false);
    assert.ok(backupPane.textContent.includes('SQLite Mode / Schema'));
    assert.ok(backupPane.textContent.includes('Vault Protection'));
    const backupOpenLogs = doc.getElementById('backupOpenLogsBtn');
    assert.ok(backupOpenLogs);
    backupOpenLogs.dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(openLogsCalls, 1);

    doc.querySelector('[data-settings-tab="about"]').dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 30));
    const aboutPane = doc.getElementById('settingsPane_about');
    assert.ok(aboutPane.classList.contains('is-active'));
    assert.equal(doc.getElementById('settingsAutosaveStatus').hidden, true);
    const aboutLogo = doc.querySelector('.about-logo');
    assert.equal(aboutLogo?.getAttribute('src'), 'assets/app_icon.png');
    assert.equal(aboutLogo?.getAttribute('alt'), 'Musmul');
    assert.equal(doc.querySelector('.about-wordmark')?.textContent, 'Musmul');
    assert.ok(doc.getElementById('aboutVersionBadge')?.textContent.startsWith('v'));
    assert.ok(aboutPane.textContent.includes('Zero Telemetry & License'));
    assert.ok(doc.getElementById('aboutRuntimeGrid').classList.contains('rc-diag-grid'));
    assert.ok(aboutPane.textContent.includes('SQLite Mode / Schema'));
    assert.equal(aboutPane.textContent.includes('SQLite Schema / Mode'), false);
    assert.equal(doc.getElementById('aboutElectron')?.textContent, '45.0.0');
    assert.equal(aboutPane.textContent.includes('Local Paths'), false);
    assert.equal(doc.getElementById('aboutDataDir'), null);
    assert.equal(doc.getElementById('aboutLogsDir'), null);
    assert.equal(doc.getElementById('aboutOpenLogsBtn'), null);
    assert.equal(openLogsCalls, 1);

    doc.getElementById('aboutCopyInfoBtn').dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(copiedText.includes('Musmul'));
    assert.equal(copiedText.includes('C:\\Users\\test'), false, 'Copy System Info must omit user paths');
  } finally {
    if (prevNavDesc) {
      Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    }
  }
});

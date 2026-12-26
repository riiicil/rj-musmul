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
  const pushListeners = new Map();
  let savedSettings = {
    globalHotkey: 'ctrl+alt+v',
    autoSleepMinutes: 30,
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
      activate: async (id) => {
        activatedIds.push(id);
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
      setFolderCollapsed: async () => {},
      deleteFolder: async () => {},
      createProject: async () => {},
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

  return { bridge, overlayEvents, activatedIds, pushListeners, getSavedSettings: () => savedSettings };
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

  assert.equal(doc.querySelectorAll('#hudFooter .status-pill').length, 3);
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
  assert.ok(doc.body.textContent.includes('Network Route Drawer'));
  assert.ok(doc.body.textContent.includes('SG Proton'));
  doc.querySelector('[data-action="cancel"]').dispatchEvent({ type: 'click' });

  // Open Decision Inbox modal and verify U-02 notice.
  doc.getElementById('tbInboxBtn').dispatchEvent({ type: 'click' });
  assert.ok(doc.body.textContent.includes('U-02 [UNVERIFIED]'));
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
  assert.equal(doc.getElementById('hudRouteText').textContent, 'Route: SG (Connected)');
  assert.ok(doc.getElementById('hudRouteDot').className.includes('status-dot--ok'));

  navigateTo('deck');
});

test('Settings page renders network profiles, isolation, hotkeys, backup modal, and diagnostics', async () => {
  const { doc, getSavedSettings } = setupDom();
  const { bootstrapApp } = await import('../../frontend/app.js');
  const { navigateTo } = await import('../../frontend/router.js');

  await bootstrapApp();
  await new Promise((r) => setTimeout(r, 15));
  navigateTo('settings');

  assert.ok(doc.getElementById('settingsProfileList').textContent.includes('SG Proton'));
  assert.equal(doc.getElementById('diagDb').textContent, 'WAL / v2');

  // Save isolation defaults.
  doc.getElementById('isoGeo').value = 'fake';
  doc.getElementById('saveIsoBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(getSavedSettings().defaultIsolation.geolocation, 'fake');

  // Save hotkey and auto-sleep.
  doc.getElementById('setHotkeySelect').value = 'ctrl+shift+v';
  doc.getElementById('setAutoSleepSelect').value = '15';
  doc.getElementById('saveHotkeyBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(getSavedSettings().globalHotkey, 'ctrl+shift+v');
  assert.equal(getSavedSettings().autoSleepMinutes, 15);

  // Encrypted backup modal rejects short passphrase.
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

  // P1-03: Pin & Sleep active state, aria-pressed, icon swap, and .is-sleeping class.
  const firstPin = firstRow.querySelector('[data-action="pin"]');
  assert.ok(firstPin.classList.contains('is-active'));
  assert.equal(firstPin.getAttribute('aria-pressed'), 'true');
  const firstSleep = firstRow.querySelector('[data-action="sleep"]');
  assert.ok(!firstSleep.classList.contains('is-active'));
  assert.equal(firstSleep.getAttribute('aria-pressed'), 'false');
  assert.ok(firstSleep.innerHTML.includes('M12 3a6 6'));

  const secondRow = doc.querySelector('[data-account-id="a2"]');
  assert.ok(secondRow.classList.contains('is-sleeping'));
  const secondPin = secondRow.querySelector('[data-action="pin"]');
  assert.ok(!secondPin.classList.contains('is-active'));
  assert.equal(secondPin.getAttribute('aria-pressed'), 'false');
  const secondSleep = secondRow.querySelector('[data-action="sleep"]');
  assert.ok(secondSleep.classList.contains('is-active'));
  assert.equal(secondSleep.getAttribute('aria-pressed'), 'true');
  assert.ok(secondSleep.innerHTML.includes('polygon points="6 4 20 12 6 20 6 4"'));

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

  // P1-04: WireGuard file picker in Network Drawer populates config and label.
  doc.getElementById('deckOpenNetworkBtn').dispatchEvent({ type: 'click' });
  doc.getElementById('drawerPickWgBtn').dispatchEvent({ type: 'click' });
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(doc.getElementById('drawerWgConf').value.includes('PrivateKey = AAAA'));
  assert.equal(doc.getElementById('drawerWgLabel').value, 'sg-proton');
  doc.querySelector('[data-action="cancel"]').dispatchEvent({ type: 'click' });

  // P1-09: Dirty edits on Settings survive background deckChanged and routeStatus pushes.
  navigateTo('settings');
  const isoGeo = doc.getElementById('isoGeo');
  const isoCustomLang = doc.getElementById('isoCustomLang');
  const hkSelect = doc.getElementById('setHotkeySelect');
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
  assert.equal(doc.getElementById('hudRouteText').textContent, 'Route: SG (Connected)');
  pushListeners.get('rjmm:deckChanged')({ reason: 'radar', ts: 1 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(doc.getElementById('isoGeo'), isoGeo);
  assert.equal(isoGeo.value, 'fake');
  assert.equal(isoCustomLang.value, 'id-ID');
  assert.equal(hkSelect.value, 'alt+v');
  assert.equal(doc.getElementById('hudRouteText').textContent, 'Route: Blocked');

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

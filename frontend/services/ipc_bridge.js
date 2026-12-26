function getBridge() {
  return typeof globalThis !== 'undefined' ? globalThis.rjMusmul || null : null;
}

function emptyDeckSnapshot() {
  return {
    accounts: [],
    activeAccountId: null,
    navigation: null,
    folders: [],
    projects: [],
    pendingDecisions: [],
    autoApproveLogs: [],
    autoApproveConfig: null,
    sideChatActive: false,
    routeGlobal: {
      scopeId: 'global',
      phase: 'off',
      label: 'Blocked',
      kind: 'blocked',
      countryHint: null,
      exitIp: null,
      directIp: null,
      forwarderPort: null,
      error: null,
      updatedAt: 0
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
    profiles: []
  };
}

function defaultSettingsSnapshot() {
  return {
    globalHotkey: 'ctrl+alt+v',
    autoSleepMinutes: 0,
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
      { timezone: 'Asia/Tokyo', language: 'ja-JP' },
      { timezone: 'Asia/Jakarta', language: 'id-ID' },
      { timezone: 'Europe/Amsterdam', language: 'nl-NL' },
      { timezone: 'Europe/London', language: 'en-GB' },
      { timezone: 'America/New_York', language: 'en-US' },
      { timezone: 'UTC', language: 'en-US' }
    ],
    sidecars: {
      wireproxy: { available: false, source: 'missing' },
      xray: { available: false, source: 'missing' }
    }
  };
}

export async function fetchAppStatus() {
  const bridge = getBridge();
  if (!bridge || typeof bridge.getAppStatus !== 'function') {
    return {
      version: '0.1.0-dev.0',
      platform: 'browser',
      dataDir: 'unavailable',
      dbSchemaVersion: 0,
      dbMode: 'offline',
      vault: { level: 'plain', backend: 'unavailable', unreadable: 0, entryCount: 0 },
      routeLabel: 'Blocked',
      routePhase: 'off',
      routeExitIp: null,
      routeCountryHint: null,
      pendingDecisions: 0,
      globalHotkey: 'ctrl+alt+v',
      activeViews: 0,
      maxViews: 8
    };
  }
  return bridge.getAppStatus();
}

export async function notifyOverlayOpen(open) {
  const bridge = getBridge();
  if (bridge && typeof bridge.setOverlayOpen === 'function') {
    return bridge.setOverlayOpen(Boolean(open));
  }
  return Boolean(open);
}

export async function notifyRoute(route) {
  const bridge = getBridge();
  if (bridge && typeof bridge.setRoute === 'function') {
    return bridge.setRoute(String(route || 'deck'));
  }
  return String(route || 'deck');
}

export async function setStageInsets(insets) {
  const bridge = getBridge();
  if (bridge && typeof bridge.setInsets === 'function') {
    return bridge.setInsets(insets);
  }
  return insets;
}

export async function fetchDeckSnapshot() {
  const bridge = getBridge();
  if (bridge?.deck && typeof bridge.deck.getSnapshot === 'function') {
    return bridge.deck.getSnapshot();
  }
  return emptyDeckSnapshot();
}

export async function createAccount(input) {
  const bridge = getBridge();
  if (bridge?.accounts?.create) {
    return bridge.accounts.create(input);
  }
  throw new Error('Desktop backend is unavailable.');
}

export async function updateAccount(accountId, patch) {
  const bridge = getBridge();
  if (bridge?.accounts?.update) {
    return bridge.accounts.update(accountId, patch);
  }
  throw new Error('Desktop backend is unavailable.');
}

export async function deleteAccount(accountId) {
  const bridge = getBridge();
  if (bridge?.accounts?.delete) {
    return bridge.accounts.delete(accountId);
  }
  throw new Error('Desktop backend is unavailable.');
}

export async function activateAccount(accountId, opts) {
  const bridge = getBridge();
  if (bridge?.accounts?.activate) {
    return opts !== undefined
      ? bridge.accounts.activate(accountId, opts)
      : bridge.accounts.activate(accountId);
  }
  throw new Error('Desktop backend is unavailable.');
}

export async function sleepAccount(accountId) {
  const bridge = getBridge();
  if (bridge?.accounts?.sleep) {
    return bridge.accounts.sleep(accountId);
  }
  throw new Error('Desktop backend is unavailable.');
}

export async function navigateAccount(accountId, action, url) {
  const bridge = getBridge();
  if (bridge?.accounts?.navigate) {
    return bridge.accounts.navigate(accountId, action, url);
  }
  return false;
}

export async function zoomAccount(accountId, action) {
  const bridge = getBridge();
  if (bridge?.accounts?.zoom) {
    return bridge.accounts.zoom(accountId, action);
  }
  return 1.0;
}

export const organizeApi = {
  createFolder: (name) => getBridge()?.organize?.createFolder(name),
  renameFolder: (id, name) => getBridge()?.organize?.renameFolder(id, name),
  setFolderCollapsed: (id, collapsed) => getBridge()?.organize?.setFolderCollapsed(id, collapsed),
  deleteFolder: (id) => getBridge()?.organize?.deleteFolder(id),
  createProject: (name) => getBridge()?.organize?.createProject(name),
  renameProject: (id, name) => getBridge()?.organize?.renameProject(id, name),
  setProjectCollapsed: (id, collapsed) => getBridge()?.organize?.setProjectCollapsed(id, collapsed),
  deleteProject: (id) => getBridge()?.organize?.deleteProject(id),
  saveChat: (input) => getBridge()?.organize?.saveChat(input),
  updateChat: (chatId, patch) => getBridge()?.organize?.updateChat(chatId, patch),
  deleteChat: (chatId) => getBridge()?.organize?.deleteChat(chatId),
  addDecision: (projectId, text) => getBridge()?.organize?.addDecision(projectId, text),
  updateDecision: (noteId, text) => getBridge()?.organize?.updateDecision(noteId, text),
  deleteDecision: (noteId) => getBridge()?.organize?.deleteDecision(noteId),
  startNewSideChat: (input) => getBridge()?.organize?.startNewSideChat(input),
  cancelNewSideChat: () => getBridge()?.organize?.cancelNewSideChat()
};

export const autoApproveApi = {
  getConfig: (accountId) => getBridge()?.autoApprove?.getConfig(accountId),
  saveConfig: (accountId, config) => getBridge()?.autoApprove?.saveConfig(accountId, config),
  addTrust: (accountId, kind, value) => getBridge()?.autoApprove?.addTrust(accountId, kind, value),
  removeTrust: (accountId, kind, value) =>
    getBridge()?.autoApprove?.removeTrust(accountId, kind, value),
  dismissPending: (accountId, fingerprint) =>
    getBridge()?.autoApprove?.dismissPending(accountId, fingerprint),
  clearLogs: () => getBridge()?.autoApprove?.clearLogs()
};

export const networkApi = {
  listProfiles: async () => (getBridge()?.network?.listProfiles ? getBridge().network.listProfiles() : []),
  getStatus: async () =>
    getBridge()?.network?.getStatus
      ? getBridge().network.getStatus()
      : { global: null, accounts: {}, hud: null },
  importWireguard: (input) => getBridge()?.network?.importWireguard(input),
  importXray: (input) => getBridge()?.network?.importXray(input),
  saveManualProxy: (input) => getBridge()?.network?.saveManualProxy(input),
  saveSshProfile: (input) => getBridge()?.network?.saveSshProfile(input),
  deleteProfile: (profileId) => getBridge()?.network?.deleteProfile(profileId),
  pickWireguardFile: () => getBridge()?.network?.pickWireguardFile(),
  pickSshKeyFile: () => getBridge()?.network?.pickSshKeyFile(),
  installXray: () => getBridge()?.network?.installXray(),
  connectGlobal: (profileId) => getBridge()?.network?.connectGlobal(profileId),
  disconnectGlobal: () => getBridge()?.network?.disconnectGlobal(),
  connectAccount: (accountId, profileId) => getBridge()?.network?.connectAccount(accountId, profileId),
  connectAccountDirect: (accountId) => getBridge()?.network?.connectAccountDirect(accountId),
  useGlobalForAccount: (accountId) => getBridge()?.network?.useGlobalForAccount(accountId)
};

export async function fetchSettings() {
  const bridge = getBridge();
  if (bridge?.settings && typeof bridge.settings.get === 'function') {
    return bridge.settings.get();
  }
  return defaultSettingsSnapshot();
}

export async function updateSettings(patch) {
  const bridge = getBridge();
  if (bridge?.settings && typeof bridge.settings.update === 'function') {
    return bridge.settings.update(patch);
  }
  return defaultSettingsSnapshot();
}

export async function exportEncryptedBackup(opts) {
  const bridge = getBridge();
  if (bridge?.backup && typeof bridge.backup.export === 'function') {
    return bridge.backup.export(opts);
  }
  throw new Error('Desktop backend is unavailable.');
}

export async function importEncryptedBackup(opts) {
  const bridge = getBridge();
  if (bridge?.backup && typeof bridge.backup.import === 'function') {
    return bridge.backup.import(opts);
  }
  throw new Error('Desktop backend is unavailable.');
}

export function subscribeEvents({ onRouteStatus, onDeckChanged } = {}) {
  const bridge = getBridge();
  if (!bridge || typeof bridge.on !== 'function') {
    return () => {};
  }
  const unsubs = [];
  if (typeof onRouteStatus === 'function') {
    unsubs.push(bridge.on('rjmm:routeStatus', onRouteStatus));
  }
  if (typeof onDeckChanged === 'function') {
    unsubs.push(bridge.on('rjmm:deckChanged', onDeckChanged));
  }
  return () => {
    for (const unsub of unsubs) {
      if (typeof unsub === 'function') {
        unsub();
      }
    }
  };
}

export function bindWindowControls() {
  const bridge = getBridge();
  if (!bridge || !bridge.windowControls) {
    return;
  }
  const minBtn = document.getElementById('winMinimizeBtn');
  const maxBtn = document.getElementById('winMaximizeBtn');
  const closeBtn = document.getElementById('winCloseBtn');
  minBtn?.addEventListener('click', () => void bridge.windowControls.minimize());
  maxBtn?.addEventListener('click', () => void bridge.windowControls.maximizeOrRestore());
  closeBtn?.addEventListener('click', () => void bridge.windowControls.close());
}

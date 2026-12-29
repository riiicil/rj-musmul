function getBridge() {
  return typeof globalThis !== 'undefined' ? globalThis.rjMusmul || null : null;
}

const IPC_WRAPPER_PREFIX_RE = /^Error invoking remote method\s+(?:'[^']*'|"[^"]*"|\S+)\s*:\s*/i;
const ERROR_CLASS_PREFIX_RE = /^(?:[A-Z][A-Za-z0-9_]*Error|Error):\s*/;

/**
 * Strip Electron IPC invocation wrappers and leading error class prefixes
 * to produce a clean user-facing message.
 * @param {unknown} err
 * @param {string} [fallback='Operation failed.']
 * @returns {string}
 */
export function formatIpcError(err, fallback = 'Operation failed.') {
  let msg = '';
  if (typeof err === 'string') {
    msg = err;
  } else if (err && typeof err.message === 'string') {
    msg = err.message;
  } else if (err !== null && err !== undefined) {
    msg = String(err);
  }
  msg = msg.trim();
  if (!msg || msg === '[object Object]') {
    return fallback;
  }
  for (let i = 0; i < 4; i += 1) {
    const next = msg.replace(IPC_WRAPPER_PREFIX_RE, '').replace(ERROR_CLASS_PREFIX_RE, '').trim();
    if (next === msg) {
      break;
    }
    msg = next;
  }
  return msg || fallback;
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
    autoConnectRoute: false,
    closeToTray: false,
    studioSoundEnabled: false,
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
      logsDir: 'unavailable',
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

export async function openLogsDir() {
  const bridge = getBridge();
  if (bridge && typeof bridge.openLogsDir === 'function') {
    return bridge.openLogsDir();
  }
  throw new Error('Desktop backend is unavailable.');
}

export async function fetchAppInfo() {
  const bridge = getBridge();
  if (bridge && typeof bridge.getAppInfo === 'function') {
    return bridge.getAppInfo();
  }
  return null;
}

export async function notifyOverlayOpen(open, seq) {
  const bridge = getBridge();
  if (bridge && typeof bridge.setOverlayOpen === 'function') {
    return seq !== undefined
      ? bridge.setOverlayOpen(Boolean(open), seq)
      : bridge.setOverlayOpen(Boolean(open));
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
  setEnabled: (accountId, enabled, acknowledgedWarning, mode) =>
    mode !== undefined
      ? getBridge()?.autoApprove?.setEnabled?.(
          accountId,
          Boolean(enabled),
          Boolean(acknowledgedWarning),
          mode
        )
      : getBridge()?.autoApprove?.setEnabled?.(
          accountId,
          Boolean(enabled),
          Boolean(acknowledgedWarning)
        ),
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

function requireBridgeFn(fn) {
  if (typeof fn !== 'function') {
    throw new Error('Desktop backend is unavailable.');
  }
  return fn;
}

export function emptyStudioSnapshot() {
  return {
    jobs: [],
    batches: [],
    chains: [],
    counts: {
      unfinished: 0,
      review: 0,
      failedUnseen: 0,
      running: 0,
      assets: 0
    },
    diskState: 'ok',
    diskFreeBytes: null,
    compat: 'unknown',
    busyConversations: {},
    rev: 0
  };
}

export const gatewayApi = {
  probe: (accountId) => requireBridgeFn(getBridge()?.gateway?.probe)(accountId),
  getState: (accountId) =>
    getBridge()?.gateway?.getState ? getBridge().gateway.getState(accountId) : null
};

export const workforceApi = {
  listEmployees: async () =>
    getBridge()?.workforce?.listEmployees ? getBridge().workforce.listEmployees() : [],
  getEmployee: (id) => requireBridgeFn(getBridge()?.workforce?.getEmployee)(id),
  getEmployeeDetail: (id) => requireBridgeFn(getBridge()?.workforce?.getEmployeeDetail)(id),
  createEmployee: (input) => requireBridgeFn(getBridge()?.workforce?.createEmployee)(input),
  createEmployeeFromAccount: (input) =>
    requireBridgeFn(getBridge()?.workforce?.createEmployeeFromAccount)(input),
  updateEmployee: (id, patch) =>
    requireBridgeFn(getBridge()?.workforce?.updateEmployee)(id, patch),
  deleteEmployee: (id, confirmName) =>
    requireBridgeFn(getBridge()?.workforce?.deleteEmployee)(id, confirmName),
  detachEmployee: (id) => requireBridgeFn(getBridge()?.workforce?.detachEmployee)(id),
  syncEmployee: (id) => requireBridgeFn(getBridge()?.workforce?.syncEmployee)(id),
  readEmployeeFile: (id, filePath) =>
    requireBridgeFn(getBridge()?.workforce?.readEmployeeFile)(id, filePath),
  writeEmployeeFile: (id, filePath, contentBase64) =>
    requireBridgeFn(getBridge()?.workforce?.writeEmployeeFile)(id, filePath, contentBase64),
  restoreSnapshot: (id, snapshotId) =>
    requireBridgeFn(getBridge()?.workforce?.restoreSnapshot)(id, snapshotId),
  exportZip: (id, snapshotId) =>
    requireBridgeFn(getBridge()?.workforce?.exportZip)(id, snapshotId),
  importZip: (zipBase64, name) =>
    requireBridgeFn(getBridge()?.workforce?.importZip)(zipBase64, name),
  previewSwap: (id, toAccountId, mode) =>
    requireBridgeFn(getBridge()?.workforce?.previewSwap)(id, toAccountId, mode),
  swapAccount: (id, toAccountId, opts) =>
    requireBridgeFn(getBridge()?.workforce?.swapAccount)(id, toAccountId, opts),
  retrySwap: (swapId) => requireBridgeFn(getBridge()?.workforce?.retrySwap)(swapId),
  undoSwap: (swapId) => requireBridgeFn(getBridge()?.workforce?.undoSwap)(swapId),
  listTasks: async (query) =>
    getBridge()?.workforce?.listTasks ? getBridge().workforce.listTasks(query) : [],
  getTaskDetail: (code) => requireBridgeFn(getBridge()?.workforce?.getTaskDetail)(code),
  assignTask: (input) => requireBridgeFn(getBridge()?.workforce?.assignTask)(input),
  replyTask: (code, message) => requireBridgeFn(getBridge()?.workforce?.replyTask)(code, message),
  rerunTask: (code) => requireBridgeFn(getBridge()?.workforce?.rerunTask)(code),
  cancelTask: (code) => requireBridgeFn(getBridge()?.workforce?.cancelTask)(code),
  deleteTask: (code) => requireBridgeFn(getBridge()?.workforce?.deleteTask)(code)
};

export const studioApi = {
  getSnapshot: async () =>
    getBridge()?.studio?.getSnapshot ? getBridge().studio.getSnapshot() : emptyStudioSnapshot(),
  createJobs: (input) => requireBridgeFn(getBridge()?.studio?.createJobs)(input),
  createChatJob: (input) => requireBridgeFn(getBridge()?.studio?.createChatJob)(input),
  queryJobs: async (query) =>
    getBridge()?.studio?.queryJobs ? getBridge().studio.queryJobs(query) : { items: [], total: 0 },
  getJobDetail: (jobId) => requireBridgeFn(getBridge()?.studio?.getJobDetail)(jobId),
  jobStateCounts: async (batchId, search) =>
    getBridge()?.studio?.jobStateCounts
      ? getBridge().studio.jobStateCounts(batchId, search)
      : {},
  cancelJob: (jobId, opts) => requireBridgeFn(getBridge()?.studio?.cancelJob)(jobId, opts),
  retryJob: (jobId) => requireBridgeFn(getBridge()?.studio?.retryJob)(jobId),
  retryNow: (jobId) => requireBridgeFn(getBridge()?.studio?.retryNow)(jobId),
  prioritizeJob: (jobId) => requireBridgeFn(getBridge()?.studio?.prioritizeJob)(jobId),
  changeJobAccount: (jobId, accountPref) =>
    requireBridgeFn(getBridge()?.studio?.changeJobAccount)(jobId, accountPref),
  resolveReview: (jobId, resolution) =>
    requireBridgeFn(getBridge()?.studio?.resolveReview)(jobId, resolution),
  markFailedSeen: () => requireBridgeFn(getBridge()?.studio?.markFailedSeen)(),
  conversationView: (conversationId) =>
    requireBridgeFn(getBridge()?.studio?.conversationView)(conversationId),
  pickReferenceFile: () => requireBridgeFn(getBridge()?.studio?.pickReferenceFile)(),
  addReferenceBytes: (contentBase64, name) =>
    requireBridgeFn(getBridge()?.studio?.addReferenceBytes)(contentBase64, name),
  pickChatAttachment: () => requireBridgeFn(getBridge()?.studio?.pickChatAttachment)(),
  referenceFromAsset: (assetId) =>
    requireBridgeFn(getBridge()?.studio?.referenceFromAsset)(assetId),
  parseBatch: (text, defaults, fileName) =>
    requireBridgeFn(getBridge()?.studio?.parseBatch)(text, defaults, fileName),
  saveBatchDraft: (input) => requireBridgeFn(getBridge()?.studio?.saveBatchDraft)(input),
  startBatch: (batchId) => requireBridgeFn(getBridge()?.studio?.startBatch)(batchId),
  pauseBatch: (batchId) => requireBridgeFn(getBridge()?.studio?.pauseBatch)(batchId),
  resumeBatch: (batchId) => requireBridgeFn(getBridge()?.studio?.resumeBatch)(batchId),
  cancelBatchRemaining: (batchId) =>
    requireBridgeFn(getBridge()?.studio?.cancelBatchRemaining)(batchId),
  retryBatchFailed: (batchId) => requireBridgeFn(getBridge()?.studio?.retryBatchFailed)(batchId),
  deleteBatchDraft: (batchId) => requireBridgeFn(getBridge()?.studio?.deleteBatchDraft)(batchId),
  listBatches: async () =>
    getBridge()?.studio?.listBatches ? getBridge().studio.listBatches() : [],
  batchFromAssets: (assetIds) => requireBridgeFn(getBridge()?.studio?.batchFromAssets)(assetIds),
  exportBatchCsv: (batchId) => requireBridgeFn(getBridge()?.studio?.exportBatchCsv)(batchId),
  getExtendEligibility: (assetId) =>
    requireBridgeFn(getBridge()?.studio?.getExtendEligibility)(assetId),
  startExtend: (input) => requireBridgeFn(getBridge()?.studio?.startExtend)(input),
  cancelChain: (chainId) => requireBridgeFn(getBridge()?.studio?.cancelChain)(chainId),
  continueChain: (chainId) => requireBridgeFn(getBridge()?.studio?.continueChain)(chainId),
  getChainDetail: (chainId) => requireBridgeFn(getBridge()?.studio?.getChainDetail)(chainId),
  listChains: async () =>
    getBridge()?.studio?.listChains ? getBridge().studio.listChains() : [],
  queryAssets: async (query) =>
    getBridge()?.studio?.queryAssets
      ? getBridge().studio.queryAssets(query)
      : { items: [], total: 0 },
  favoriteAsset: (assetId, value) =>
    requireBridgeFn(getBridge()?.studio?.favoriteAsset)(assetId, value),
  trashAssets: (assetIds) => requireBridgeFn(getBridge()?.studio?.trashAssets)(assetIds),
  rescanLibrary: () => requireBridgeFn(getBridge()?.studio?.rescanLibrary)(),
  openAssetFolder: (assetId) => requireBridgeFn(getBridge()?.studio?.openAssetFolder)(assetId),
  openAssetFile: (assetId) => requireBridgeFn(getBridge()?.studio?.openAssetFile)(assetId),
  readChatText: (assetId) => requireBridgeFn(getBridge()?.studio?.readChatText)(assetId)
};

export const connectApi = {
  getStatus: async () => (getBridge()?.api?.getStatus ? getBridge().api.getStatus() : null),
  updateConfig: (patch) => requireBridgeFn(getBridge()?.api?.updateConfig)(patch),
  listKeys: async () => (getBridge()?.api?.listKeys ? getBridge().api.listKeys() : []),
  createKey: (name, scope) => requireBridgeFn(getBridge()?.api?.createKey)(name, scope),
  revokeKey: (id) => requireBridgeFn(getBridge()?.api?.revokeKey)(id),
  recentRequests: async (limit) =>
    getBridge()?.api?.recentRequests ? getBridge().api.recentRequests(limit) : [],
  listOAuthClients: async () =>
    getBridge()?.api?.listOAuthClients ? getBridge().api.listOAuthClients() : [],
  revokeOAuthClient: (id) => requireBridgeFn(getBridge()?.api?.revokeOAuthClient)(id),
  pendingConsents: async () =>
    getBridge()?.api?.pendingConsents ? getBridge().api.pendingConsents() : [],
  getTunnelStatus: async () =>
    getBridge()?.api?.getTunnelStatus ? getBridge().api.getTunnelStatus() : null,
  setTunnelToken: (token) => requireBridgeFn(getBridge()?.api?.setTunnelToken)(token),
  clearTunnelToken: () => requireBridgeFn(getBridge()?.api?.clearTunnelToken)(),
  retryTunnel: () => requireBridgeFn(getBridge()?.api?.retryTunnel)()
};

export const museCodeApi = {
  getStatus: async () =>
    getBridge()?.museCode?.getStatus ? getBridge().museCode.getStatus() : null,
  listPresets: async () =>
    getBridge()?.museCode?.listPresets ? getBridge().museCode.listPresets() : [],
  listProviders: async () =>
    getBridge()?.museCode?.listProviders ? getBridge().museCode.listProviders() : [],
  saveProvider: (input) => requireBridgeFn(getBridge()?.museCode?.saveProvider)(input),
  deleteProvider: (id) => requireBridgeFn(getBridge()?.museCode?.deleteProvider)(id),
  applyProvider: (providerId) => requireBridgeFn(getBridge()?.museCode?.applyProvider)(providerId),
  restoreBackup: () => requireBridgeFn(getBridge()?.museCode?.restoreBackup)(),
  testProvider: (input) => requireBridgeFn(getBridge()?.museCode?.testProvider)(input),
  updateProxyConfig: (patch) => requireBridgeFn(getBridge()?.museCode?.updateProxyConfig)(patch)
};

export const usageApi = {
  getSummary: async (range) =>
    getBridge()?.usage?.getSummary ? getBridge().usage.getSummary(range) : null,
  getLedger: async () => (getBridge()?.usage?.getLedger ? getBridge().usage.getLedger() : null),
  exportCsv: (range) => requireBridgeFn(getBridge()?.usage?.exportCsv)(range),
  exportJson: (range) => requireBridgeFn(getBridge()?.usage?.exportJson)(range),
  reset: (scope) => requireBridgeFn(getBridge()?.usage?.reset)(scope)
};

export const groupChatApi = {
  templates: async () =>
    getBridge()?.groupChat?.templates ? getBridge().groupChat.templates() : [],
  listCandidates: async () =>
    getBridge()?.groupChat?.listCandidates
      ? getBridge().groupChat.listCandidates()
      : { muse: [], providers: [], clis: [] },
  list: async () => (getBridge()?.groupChat?.list ? getBridge().groupChat.list() : []),
  get: async (id) => (getBridge()?.groupChat?.get ? getBridge().groupChat.get(id) : null),
  create: (input) => requireBridgeFn(getBridge()?.groupChat?.create)(input),
  update: (id, patch) => requireBridgeFn(getBridge()?.groupChat?.update)(id, patch),
  delete: (id) => requireBridgeFn(getBridge()?.groupChat?.delete)(id),
  send: (input) => requireBridgeFn(getBridge()?.groupChat?.send)(input),
  cancel: (groupId) => requireBridgeFn(getBridge()?.groupChat?.cancel)(groupId),
  savePng: (input) => requireBridgeFn(getBridge()?.groupChat?.savePng)(input),
  onChanged: (cb) => {
    const bridge = getBridge();
    if (bridge?.groupChat && typeof bridge.groupChat.onChanged === 'function') {
      return bridge.groupChat.onChanged(cb);
    }
    if (bridge && typeof bridge.on === 'function') {
      return bridge.on('rjmm:groupChatChanged', cb);
    }
    return () => {};
  }
};

export function defaultMobileRelayStatus() {
  return {
    enabled: false,
    bindHost: '127.0.0.1',
    port: 18422,
    workerBaseUrl: '',
    roomId: null,
    lanRunning: false,
    lanUrl: null,
    lanError: null,
    workerConfigured: false,
    workerConnected: false,
    workerPeers: 0,
    workerError: null,
    activePairingCount: 0
  };
}

export const mobileRelayApi = {
  status: async () =>
    getBridge()?.mobileRelay?.status
      ? getBridge().mobileRelay.status()
      : defaultMobileRelayStatus(),
  interfaces: async () =>
    getBridge()?.mobileRelay?.interfaces ? getBridge().mobileRelay.interfaces() : [],
  configure: (patch) => requireBridgeFn(getBridge()?.mobileRelay?.configure)(patch),
  start: () => requireBridgeFn(getBridge()?.mobileRelay?.start)(),
  stop: () => requireBridgeFn(getBridge()?.mobileRelay?.stop)(),
  pair: (input) => requireBridgeFn(getBridge()?.mobileRelay?.pair)(input),
  listPairings: async () =>
    getBridge()?.mobileRelay?.listPairings ? getBridge().mobileRelay.listPairings() : [],
  revoke: (input) =>
    requireBridgeFn(getBridge()?.mobileRelay?.revoke)(
      typeof input === 'string' ? { pairingId: input } : input
    ),
  testWorker: (input) =>
    requireBridgeFn(getBridge()?.mobileRelay?.testWorker)(
      typeof input === 'string' ? { url: input } : input
    ),
  onChanged: (cb) => {
    const bridge = getBridge();
    if (bridge?.mobileRelay && typeof bridge.mobileRelay.onChanged === 'function') {
      return bridge.mobileRelay.onChanged(cb);
    }
    if (bridge && typeof bridge.on === 'function') {
      return bridge.on('rjmm:mobileRelayChanged', cb);
    }
    return () => {};
  }
};

export async function openExternalUrl(url) {
  const bridge = getBridge();
  if (bridge && typeof bridge.openExternal === 'function') {
    return bridge.openExternal(String(url || ''));
  }
  return false;
}

export function subscribeEvents({
  onRouteStatus,
  onDeckChanged,
  onWorkforceChanged,
  onStudioChanged,
  onApiChanged,
  onMuseCodeChanged,
  onUsageChanged,
  onGroupChatChanged,
  onMobileRelayChanged
} = {}) {
  const bridge = getBridge();
  if (!bridge) {
    return () => {};
  }
  const unsubs = [];
  if (typeof bridge.on === 'function') {
    if (typeof onRouteStatus === 'function') {
      unsubs.push(bridge.on('rjmm:routeStatus', onRouteStatus));
    }
    if (typeof onDeckChanged === 'function') {
      unsubs.push(bridge.on('rjmm:deckChanged', onDeckChanged));
    }
    if (typeof onWorkforceChanged === 'function') {
      unsubs.push(bridge.on('rjmm:workforceChanged', onWorkforceChanged));
    }
    if (typeof onStudioChanged === 'function') {
      unsubs.push(bridge.on('rjmm:studioChanged', onStudioChanged));
    }
    if (typeof onApiChanged === 'function') {
      unsubs.push(bridge.on('rjmm:apiChanged', onApiChanged));
    }
    if (typeof onMuseCodeChanged === 'function') {
      unsubs.push(bridge.on('rjmm:museCodeChanged', onMuseCodeChanged));
    }
    if (typeof onUsageChanged === 'function') {
      unsubs.push(bridge.on('rjmm:usageChanged', onUsageChanged));
    }
  }
  if (typeof onGroupChatChanged === 'function') {
    if (bridge?.groupChat && typeof bridge.groupChat.onChanged === 'function') {
      unsubs.push(bridge.groupChat.onChanged(onGroupChatChanged));
    } else if (typeof bridge.on === 'function') {
      unsubs.push(bridge.on('rjmm:groupChatChanged', onGroupChatChanged));
    }
  }
  if (typeof onMobileRelayChanged === 'function') {
    if (bridge?.mobileRelay && typeof bridge.mobileRelay.onChanged === 'function') {
      unsubs.push(bridge.mobileRelay.onChanged(onMobileRelayChanged));
    } else if (typeof bridge.on === 'function') {
      unsubs.push(bridge.on('rjmm:mobileRelayChanged', onMobileRelayChanged));
    }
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

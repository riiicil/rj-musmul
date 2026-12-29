import { contextBridge, ipcRenderer } from 'electron';

export interface AppStatusPayload {
  version: string;
  platform: string;
  dataDir: string;
  logsDir?: string;
  dbSchemaVersion: number;
  dbMode: string;
  vault: {
    level: 'os' | 'plain';
    backend: string;
    unreadable: number;
    entryCount: number;
  };
  routeLabel: string;
  routePhase?: string;
  routeExitIp?: string | null;
  routeCountryHint?: string | null;
  pendingDecisions?: number;
  globalHotkey?: string;
  activeViews: number;
  maxViews: number;
}

const ALLOWED_PUSH_CHANNELS = new Set([
  'rjmm:routeStatus',
  'rjmm:deckChanged',
  'rjmm:workforceChanged',
  'rjmm:studioChanged',
  'rjmm:apiChanged',
  'rjmm:museCodeChanged',
  'rjmm:usageChanged',
  'rjmm:groupChatChanged',
  'rjmm:mobileRelayChanged'
]);

contextBridge.exposeInMainWorld('rjMusmul', {
  getVersion: () => ipcRenderer.invoke('app:getVersion') as Promise<string>,
  getPlatform: () => ipcRenderer.invoke('app:getPlatform') as Promise<string>,
  getAppStatus: () => ipcRenderer.invoke('app:getStatus') as Promise<AppStatusPayload>,
  getAppInfo: () => ipcRenderer.invoke('app:getInfo'),
  openLogsDir: () =>
    ipcRenderer.invoke('app:openLogsDir') as Promise<{
      ok: boolean;
      path: string;
      error?: string;
    }>,
  setOverlayOpen: (open: boolean, seq?: number) =>
    ipcRenderer.invoke('deck:setOverlayOpen', Boolean(open), seq) as Promise<boolean>,
  setRoute: (route: string) =>
    ipcRenderer.invoke('deck:setRoute', String(route || 'deck')) as Promise<string>,
  setInsets: (insets: Record<string, number>) =>
    ipcRenderer.invoke('deck:setInsets', insets),
  deck: {
    getSnapshot: () => ipcRenderer.invoke('deck:getSnapshot')
  },
  accounts: {
    create: (input: unknown) => ipcRenderer.invoke('account:create', input),
    update: (accountId: string, patch: unknown) =>
      ipcRenderer.invoke('account:update', accountId, patch),
    delete: (accountId: string) => ipcRenderer.invoke('account:delete', accountId),
    activate: (accountId: string, opts?: { wake?: boolean }) =>
      ipcRenderer.invoke('account:activate', accountId, opts),
    sleep: (accountId: string) => ipcRenderer.invoke('account:sleep', accountId),
    navigate: (accountId: string, action: string, url?: string) =>
      ipcRenderer.invoke('account:navigate', accountId, action, url),
    zoom: (accountId: string, action: string) =>
      ipcRenderer.invoke('account:zoom', accountId, action)
  },
  organize: {
    createFolder: (name: string) => ipcRenderer.invoke('organize:createFolder', name),
    renameFolder: (id: string, name: string) =>
      ipcRenderer.invoke('organize:renameFolder', id, name),
    setFolderCollapsed: (id: string, collapsed: boolean) =>
      ipcRenderer.invoke('organize:setFolderCollapsed', id, Boolean(collapsed)),
    deleteFolder: (id: string) => ipcRenderer.invoke('organize:deleteFolder', id),
    createProject: (name: string) => ipcRenderer.invoke('organize:createProject', name),
    renameProject: (id: string, name: string) =>
      ipcRenderer.invoke('organize:renameProject', id, name),
    setProjectCollapsed: (id: string, collapsed: boolean) =>
      ipcRenderer.invoke('organize:setProjectCollapsed', id, Boolean(collapsed)),
    deleteProject: (id: string) => ipcRenderer.invoke('organize:deleteProject', id),
    saveChat: (input: unknown) => ipcRenderer.invoke('organize:saveChat', input),
    updateChat: (chatId: string, patch: unknown) =>
      ipcRenderer.invoke('organize:updateChat', chatId, patch),
    deleteChat: (chatId: string) => ipcRenderer.invoke('organize:deleteChat', chatId),
    addDecision: (projectId: string, text: string) =>
      ipcRenderer.invoke('organize:addDecision', projectId, text),
    updateDecision: (noteId: string, text: string) =>
      ipcRenderer.invoke('organize:updateDecision', noteId, text),
    deleteDecision: (noteId: string) => ipcRenderer.invoke('organize:deleteDecision', noteId),
    startNewSideChat: (input: unknown) =>
      ipcRenderer.invoke('organize:startNewSideChat', input),
    cancelNewSideChat: () => ipcRenderer.invoke('organize:cancelNewSideChat')
  },
  autoApprove: {
    getConfig: (accountId: string) => ipcRenderer.invoke('autoApprove:getConfig', accountId),
    getState: (accountId: string) => ipcRenderer.invoke('autoApprove:getState', accountId),
    setEnabled: (
      accountId: string,
      enabled: boolean,
      acknowledgedWarning?: boolean,
      mode?: string
    ) =>
      ipcRenderer.invoke(
        'autoApprove:setEnabled',
        accountId,
        Boolean(enabled),
        Boolean(acknowledgedWarning),
        mode
      ),
    saveConfig: (accountId: string, config: unknown) =>
      ipcRenderer.invoke('autoApprove:saveConfig', accountId, config),
    addTrust: (accountId: string, kind: string, value: string) =>
      ipcRenderer.invoke('autoApprove:addTrust', accountId, kind, value),
    removeTrust: (accountId: string, kind: string, value: string) =>
      ipcRenderer.invoke('autoApprove:removeTrust', accountId, kind, value),
    dismissPending: (accountId: string, fingerprint: string) =>
      ipcRenderer.invoke('autoApprove:dismissPending', accountId, fingerprint),
    clearLogs: () => ipcRenderer.invoke('autoApprove:clearLogs')
  },
  network: {
    listProfiles: () => ipcRenderer.invoke('network:listProfiles'),
    getStatus: () => ipcRenderer.invoke('network:getStatus'),
    importWireguard: (input: unknown) => ipcRenderer.invoke('network:importWireguard', input),
    importXray: (input: unknown) => ipcRenderer.invoke('network:importXray', input),
    saveManualProxy: (input: unknown) => ipcRenderer.invoke('network:saveManualProxy', input),
    saveSshProfile: (input: unknown) => ipcRenderer.invoke('network:saveSshProfile', input),
    deleteProfile: (profileId: string) => ipcRenderer.invoke('network:deleteProfile', profileId),
    pickWireguardFile: () => ipcRenderer.invoke('network:pickWireguardFile'),
    pickSshKeyFile: () => ipcRenderer.invoke('network:pickSshKeyFile'),
    installXray: () => ipcRenderer.invoke('network:installXray'),
    connectGlobal: (profileId: string) => ipcRenderer.invoke('network:connectGlobal', profileId),
    disconnectGlobal: () => ipcRenderer.invoke('network:disconnectGlobal'),
    connectAccount: (accountId: string, profileId: string) =>
      ipcRenderer.invoke('network:connectAccount', accountId, profileId),
    connectAccountDirect: (accountId: string) =>
      ipcRenderer.invoke('network:connectAccountDirect', accountId),
    useGlobalForAccount: (accountId: string) =>
      ipcRenderer.invoke('network:useGlobalForAccount', accountId)
  },
  gateway: {
    probe: (accountId: string) => ipcRenderer.invoke('gateway:probe', accountId),
    getState: (accountId: string) => ipcRenderer.invoke('gateway:getState', accountId)
  },
  workforce: {
    listEmployees: () => ipcRenderer.invoke('workforce:listEmployees'),
    getEmployee: (id: string) => ipcRenderer.invoke('workforce:getEmployee', id),
    getEmployeeDetail: (id: string) => ipcRenderer.invoke('workforce:getEmployeeDetail', id),
    createEmployee: (input: unknown) => ipcRenderer.invoke('workforce:createEmployee', input),
    createEmployeeFromAccount: (input: unknown) =>
      ipcRenderer.invoke('workforce:createEmployeeFromAccount', input),
    updateEmployee: (id: string, patch: unknown) =>
      ipcRenderer.invoke('workforce:updateEmployee', id, patch),
    deleteEmployee: (id: string, confirmName: string) =>
      ipcRenderer.invoke('workforce:deleteEmployee', id, confirmName),
    detachEmployee: (id: string) => ipcRenderer.invoke('workforce:detachEmployee', id),
    syncEmployee: (id: string) => ipcRenderer.invoke('workforce:syncEmployee', id),
    readEmployeeFile: (id: string, filePath: string) =>
      ipcRenderer.invoke('workforce:readEmployeeFile', id, filePath),
    writeEmployeeFile: (id: string, filePath: string, contentBase64: string) =>
      ipcRenderer.invoke('workforce:writeEmployeeFile', id, filePath, contentBase64),
    restoreSnapshot: (id: string, snapshotId: string) =>
      ipcRenderer.invoke('workforce:restoreSnapshot', id, snapshotId),
    exportZip: (id: string, snapshotId?: string | null) =>
      ipcRenderer.invoke('workforce:exportZip', id, snapshotId),
    importZip: (zipBase64: string, name?: string) =>
      ipcRenderer.invoke('workforce:importZip', zipBase64, name),
    previewSwap: (id: string, toAccountId: string, mode?: string) =>
      ipcRenderer.invoke('workforce:previewSwap', id, toAccountId, mode),
    swapAccount: (id: string, toAccountId: string, opts?: unknown) =>
      ipcRenderer.invoke('workforce:swapAccount', id, toAccountId, opts),
    retrySwap: (swapId: string) => ipcRenderer.invoke('workforce:retrySwap', swapId),
    undoSwap: (swapId: string) => ipcRenderer.invoke('workforce:undoSwap', swapId),
    listTasks: (query?: unknown) => ipcRenderer.invoke('workforce:listTasks', query),
    getTaskDetail: (code: string) => ipcRenderer.invoke('workforce:getTaskDetail', code),
    assignTask: (input: unknown) => ipcRenderer.invoke('workforce:assignTask', input),
    replyTask: (code: string, message: string) =>
      ipcRenderer.invoke('workforce:replyTask', code, message),
    rerunTask: (code: string) => ipcRenderer.invoke('workforce:rerunTask', code),
    cancelTask: (code: string) => ipcRenderer.invoke('workforce:cancelTask', code),
    deleteTask: (code: string) => ipcRenderer.invoke('workforce:deleteTask', code)
  },
  studio: {
    getSnapshot: () => ipcRenderer.invoke('studio:getSnapshot'),
    createJobs: (input: unknown) => ipcRenderer.invoke('studio:createJobs', input),
    createChatJob: (input: unknown) => ipcRenderer.invoke('studio:createChatJob', input),
    queryJobs: (query?: unknown) => ipcRenderer.invoke('studio:queryJobs', query),
    getJobDetail: (jobId: string, opts?: { attemptsLimit?: number; attemptsOffset?: number }) =>
      ipcRenderer.invoke('studio:getJobDetail', jobId, opts),
    jobStateCounts: (batchId?: string | null, search?: string) =>
      ipcRenderer.invoke('studio:jobStateCounts', batchId, search),
    cancelJob: (jobId: string, opts?: unknown) =>
      ipcRenderer.invoke('studio:cancelJob', jobId, opts),
    retryJob: (jobId: string) => ipcRenderer.invoke('studio:retryJob', jobId),
    retryNow: (jobId: string) => ipcRenderer.invoke('studio:retryNow', jobId),
    prioritizeJob: (jobId: string) => ipcRenderer.invoke('studio:prioritizeJob', jobId),
    changeJobAccount: (jobId: string, accountPref: string) =>
      ipcRenderer.invoke('studio:changeJobAccount', jobId, accountPref),
    resolveReview: (jobId: string, resolution: string) =>
      ipcRenderer.invoke('studio:resolveReview', jobId, resolution),
    markFailedSeen: () => ipcRenderer.invoke('studio:markFailedSeen'),
    deleteJob: (jobId: string) => ipcRenderer.invoke('studio:deleteJob', jobId),
    clearFinishedJobs: () => ipcRenderer.invoke('studio:clearFinishedJobs'),
    conversationView: (conversationId: string) =>
      ipcRenderer.invoke('studio:conversationView', conversationId),
    pickReferenceFile: () => ipcRenderer.invoke('studio:pickReferenceFile'),
    addReferenceBytes: (contentBase64: string, name: string) =>
      ipcRenderer.invoke('studio:addReferenceBytes', contentBase64, name),
    pickChatAttachment: () => ipcRenderer.invoke('studio:pickChatAttachment'),
    referenceFromAsset: (assetId: string) =>
      ipcRenderer.invoke('studio:referenceFromAsset', assetId),
    parseBatch: (text: string, defaults: unknown, fileName?: string) =>
      ipcRenderer.invoke('studio:parseBatch', text, defaults, fileName),
    saveBatchDraft: (input: unknown) => ipcRenderer.invoke('studio:saveBatchDraft', input),
    startBatch: (batchId: string) => ipcRenderer.invoke('studio:startBatch', batchId),
    pauseBatch: (batchId: string) => ipcRenderer.invoke('studio:pauseBatch', batchId),
    resumeBatch: (batchId: string) => ipcRenderer.invoke('studio:resumeBatch', batchId),
    cancelBatchRemaining: (batchId: string) =>
      ipcRenderer.invoke('studio:cancelBatchRemaining', batchId),
    retryBatchFailed: (batchId: string) => ipcRenderer.invoke('studio:retryBatchFailed', batchId),
    deleteBatchDraft: (batchId: string) => ipcRenderer.invoke('studio:deleteBatchDraft', batchId),
    deleteBatch: (batchId: string) => ipcRenderer.invoke('studio:deleteBatch', batchId),
    listBatches: () => ipcRenderer.invoke('studio:listBatches'),
    batchFromAssets: (assetIds: string[]) => ipcRenderer.invoke('studio:batchFromAssets', assetIds),
    exportBatchCsv: (batchId: string) => ipcRenderer.invoke('studio:exportBatchCsv', batchId),
    getExtendEligibility: (assetId: string) =>
      ipcRenderer.invoke('studio:getExtendEligibility', assetId),
    startExtend: (input: unknown) => ipcRenderer.invoke('studio:startExtend', input),
    cancelChain: (chainId: string) => ipcRenderer.invoke('studio:cancelChain', chainId),
    continueChain: (chainId: string) => ipcRenderer.invoke('studio:continueChain', chainId),
    getChainDetail: (chainId: string) => ipcRenderer.invoke('studio:getChainDetail', chainId),
    listChains: () => ipcRenderer.invoke('studio:listChains'),
    queryAssets: (query?: unknown) => ipcRenderer.invoke('studio:queryAssets', query),
    favoriteAsset: (assetId: string, value: boolean) =>
      ipcRenderer.invoke('studio:favoriteAsset', assetId, value),
    trashAssets: (assetIds: string[]) => ipcRenderer.invoke('studio:trashAssets', assetIds),
    rescanLibrary: () => ipcRenderer.invoke('studio:rescanLibrary'),
    openAssetFolder: (assetId: string) => ipcRenderer.invoke('studio:openAssetFolder', assetId),
    openAssetFile: (assetId: string) => ipcRenderer.invoke('studio:openAssetFile', assetId),
    readChatText: (assetId: string) => ipcRenderer.invoke('studio:readChatText', assetId)
  },
  api: {
    getStatus: () => ipcRenderer.invoke('api:getStatus'),
    updateConfig: (patch: unknown) => ipcRenderer.invoke('api:updateConfig', patch),
    listKeys: () => ipcRenderer.invoke('api:listKeys'),
    createKey: (name: string, scope: string) => ipcRenderer.invoke('api:createKey', name, scope),
    revokeKey: (id: string) => ipcRenderer.invoke('api:revokeKey', id),
    recentRequests: (limit?: number) => ipcRenderer.invoke('api:recentRequests', limit),
    listOAuthClients: () => ipcRenderer.invoke('api:listOAuthClients'),
    revokeOAuthClient: (id: string) => ipcRenderer.invoke('api:revokeOAuthClient', id),
    pendingConsents: () => ipcRenderer.invoke('api:pendingConsents'),
    getTunnelStatus: () => ipcRenderer.invoke('api:getTunnelStatus'),
    setTunnelToken: (token: string) => ipcRenderer.invoke('api:setTunnelToken', token),
    clearTunnelToken: () => ipcRenderer.invoke('api:clearTunnelToken'),
    retryTunnel: () => ipcRenderer.invoke('api:retryTunnel')
  },
  museCode: {
    getStatus: () => ipcRenderer.invoke('museCode:getStatus'),
    listPresets: () => ipcRenderer.invoke('museCode:listPresets'),
    listProviders: () => ipcRenderer.invoke('museCode:listProviders'),
    saveProvider: (input: unknown) => ipcRenderer.invoke('museCode:saveProvider', input),
    deleteProvider: (id: string) => ipcRenderer.invoke('museCode:deleteProvider', id),
    applyProvider: (providerId: string | null) =>
      ipcRenderer.invoke('museCode:applyProvider', providerId),
    restoreBackup: () => ipcRenderer.invoke('museCode:restoreBackup'),
    testProvider: (input: unknown) => ipcRenderer.invoke('museCode:testProvider', input),
    updateProxyConfig: (patch: unknown) => ipcRenderer.invoke('museCode:updateProxyConfig', patch)
  },
  usage: {
    getSummary: (range?: string) => ipcRenderer.invoke('usage:getSummary', range),
    getLedger: () => ipcRenderer.invoke('usage:getLedger'),
    exportCsv: (range?: string) => ipcRenderer.invoke('usage:exportCsv', range),
    exportJson: (range?: string) => ipcRenderer.invoke('usage:exportJson', range),
    reset: (scope?: string) => ipcRenderer.invoke('usage:reset', scope)
  },
  groupChat: {
    templates: () => ipcRenderer.invoke('groupChat:templates'),
    listCandidates: () => ipcRenderer.invoke('groupChat:listCandidates'),
    list: () => ipcRenderer.invoke('groupChat:list'),
    get: (id: string) => ipcRenderer.invoke('groupChat:get', id),
    create: (input: unknown) => ipcRenderer.invoke('groupChat:create', input),
    update: (id: string, patch: unknown) => ipcRenderer.invoke('groupChat:update', id, patch),
    delete: (id: string) => ipcRenderer.invoke('groupChat:delete', id),
    send: (input: unknown) => ipcRenderer.invoke('groupChat:send', input),
    cancel: (groupId: string) => ipcRenderer.invoke('groupChat:cancel', groupId),
    savePng: (input: unknown) => ipcRenderer.invoke('groupChat:savePng', input),
    onChanged: (listener: (payload: unknown) => void) => {
      if (typeof listener !== 'function') {
        return () => undefined;
      }
      const wrapped = (_event: Electron.IpcRendererEvent, payload: unknown) => {
        listener(payload);
      };
      ipcRenderer.on('rjmm:groupChatChanged', wrapped);
      return () => {
        ipcRenderer.removeListener('rjmm:groupChatChanged', wrapped);
      };
    }
  },
  mobileRelay: {
    status: () => ipcRenderer.invoke('mobileRelay:status'),
    interfaces: () => ipcRenderer.invoke('mobileRelay:interfaces'),
    configure: (patch: unknown) => ipcRenderer.invoke('mobileRelay:configure', patch),
    start: () => ipcRenderer.invoke('mobileRelay:start'),
    stop: () => ipcRenderer.invoke('mobileRelay:stop'),
    pair: (input: unknown) => ipcRenderer.invoke('mobileRelay:pair', input),
    listPairings: () => ipcRenderer.invoke('mobileRelay:listPairings'),
    revoke: (input: unknown) => ipcRenderer.invoke('mobileRelay:revoke', input),
    testWorker: (input: unknown) => ipcRenderer.invoke('mobileRelay:testWorker', input),
    onChanged: (listener: (payload: unknown) => void) => {
      if (typeof listener !== 'function') {
        return () => undefined;
      }
      const wrapped = (_event: Electron.IpcRendererEvent, payload: unknown) => {
        listener(payload);
      };
      ipcRenderer.on('rjmm:mobileRelayChanged', wrapped);
      return () => {
        ipcRenderer.removeListener('rjmm:mobileRelayChanged', wrapped);
      };
    }
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    update: (patch: unknown) => ipcRenderer.invoke('settings:update', patch)
  },
  vault: {
    probeHealth: (opts?: { retryEncryptPlain?: boolean }) =>
      ipcRenderer.invoke('vault:probeHealth', opts)
  },
  backup: {
    export: (opts: unknown) => ipcRenderer.invoke('backup:export', opts),
    import: (opts: unknown) => ipcRenderer.invoke('backup:import', opts)
  },
  windowControls: {
    minimize: () => ipcRenderer.invoke('window:minimize') as Promise<void>,
    maximizeOrRestore: () => ipcRenderer.invoke('window:maximizeOrRestore') as Promise<boolean>,
    close: () => ipcRenderer.invoke('window:close') as Promise<void>
  },
  openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url) as Promise<boolean>,
  on: (channel: string, listener: (payload: unknown) => void) => {
    if (!ALLOWED_PUSH_CHANNELS.has(channel) || typeof listener !== 'function') {
      return () => undefined;
    }
    const wrapped = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      listener(payload);
    };
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  }
});

import { contextBridge, ipcRenderer } from 'electron';

export interface AppStatusPayload {
  version: string;
  platform: string;
  dataDir: string;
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

const ALLOWED_PUSH_CHANNELS = new Set(['rjmm:routeStatus', 'rjmm:deckChanged']);

contextBridge.exposeInMainWorld('rjMusmul', {
  getVersion: () => ipcRenderer.invoke('app:getVersion') as Promise<string>,
  getPlatform: () => ipcRenderer.invoke('app:getPlatform') as Promise<string>,
  getAppStatus: () => ipcRenderer.invoke('app:getStatus') as Promise<AppStatusPayload>,
  setOverlayOpen: (open: boolean) =>
    ipcRenderer.invoke('deck:setOverlayOpen', Boolean(open)) as Promise<boolean>,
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
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    update: (patch: unknown) => ipcRenderer.invoke('settings:update', patch)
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

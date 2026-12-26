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
  activeViews: number;
  maxViews: number;
}

contextBridge.exposeInMainWorld('rjMusmul', {
  getVersion: () => ipcRenderer.invoke('app:getVersion') as Promise<string>,
  getPlatform: () => ipcRenderer.invoke('app:getPlatform') as Promise<string>,
  getAppStatus: () => ipcRenderer.invoke('app:getStatus') as Promise<AppStatusPayload>,
  setOverlayOpen: (open: boolean) => ipcRenderer.invoke('deck:setOverlayOpen', Boolean(open)) as Promise<boolean>,
  windowControls: {
    minimize: () => ipcRenderer.invoke('window:minimize') as Promise<void>,
    maximizeOrRestore: () => ipcRenderer.invoke('window:maximizeOrRestore') as Promise<boolean>,
    close: () => ipcRenderer.invoke('window:close') as Promise<void>
  },
  openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url) as Promise<boolean>
});

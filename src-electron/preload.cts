import { installNimiElectronRuntimeBridge } from '@nimiplatform/kit/shell/electron/preload-cjs';
import { contextBridge, ipcRenderer } from 'electron';

installNimiElectronRuntimeBridge({ contextBridge, ipcRenderer });

contextBridge.exposeInMainWorld('ceNimiHost', {
  connect: (payload: Record<string, unknown>) => ipcRenderer.invoke('ce:connect', payload),
  disconnect: () => ipcRenderer.invoke('ce:disconnect'),
  getConnection: () => ipcRenderer.invoke('ce:get-connection'),
  openExternal: (url: string) => ipcRenderer.invoke('ce:open-external', { url }),
  testConnection: (payload: Record<string, unknown>) =>
    ipcRenderer.invoke('ce:test-connection', payload),
});

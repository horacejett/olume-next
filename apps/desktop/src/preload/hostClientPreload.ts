// 延续资源用量窗口的最小桥接方式，不暴露通用 invoke、文件路径、令牌或事件对象。
import { contextBridge, ipcRenderer } from 'electron';
import { readAttachedThemeModeFromArgv } from '../shared/windowBackdrop.js';
import {
  HOST_CLIENT_CONNECT, HOST_CLIENT_CONNECTION, HOST_CLIENT_PRESENTED, HOST_CLIENT_QUEUE_CHANGED, type HostClientWindowApi,
} from '../shared/hostClientWindow.js';

if (process.isMainFrame) {
  const api: HostClientWindowApi = {
    attachedMode: readAttachedThemeModeFromArgv(process.argv),
    connect: () => ipcRenderer.invoke(HOST_CLIENT_CONNECT),
    list: () => ipcRenderer.invoke('local-db:sessions:list', 100, 'active', { fresh: true }),
    queue: id => ipcRenderer.invoke('maker:input:get-projection', id),
    enqueue: (id, text) => ipcRenderer.invoke('maker:input:enqueue', id, { clientId: crypto.randomUUID(), text }),
    remove: (id, clientId) => ipcRenderer.invoke('maker:input:remove', id, clientId),
    summary: () => ipcRenderer.invoke('local-db:sessions:startup-auto-resume-summary'),
    onQueueChanged(callback) {
      const listener = () => callback();
      ipcRenderer.on(HOST_CLIENT_QUEUE_CHANGED, listener);
      return () => ipcRenderer.removeListener(HOST_CLIENT_QUEUE_CHANGED, listener);
    },
    onDisconnect(callback) {
      const listener = () => callback();
      ipcRenderer.on(HOST_CLIENT_CONNECTION, listener);
      return () => ipcRenderer.removeListener(HOST_CLIENT_CONNECTION, listener);
    },
    presented: loaded => ipcRenderer.send(HOST_CLIENT_PRESENTED, loaded),
  };
  contextBridge.exposeInMainWorld('olumeHostClient', api);
}

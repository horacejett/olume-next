// 独立窗口通过专用 preload 访问有限的查询和暂停队列操作。
export const HOST_CLIENT_CONNECT = 'host-client:connect';
export const HOST_CLIENT_PRESENTED = 'host-client:presented';
export const HOST_CLIENT_QUEUE_CHANGED = 'host-client:queue-changed';
export const HOST_CLIENT_CONNECTION = 'host-client:connection';

export interface HostClientListItem {
  id: string;
  title: string | null;
  updatedAt: string;
}

export interface HostClientQueue {
  pendingQueue: Array<{ clientId: string; text: string; held?: boolean }>;
}

export interface HostClientWindowApi {
  readonly attachedMode?: 'light' | 'dark';
  connect(): Promise<{ mode: 'dark' | 'light'; allowQueueEdits: boolean }>;
  list(): Promise<HostClientListItem[]>;
  queue(sessionId: string): Promise<HostClientQueue>;
  enqueue(sessionId: string, text: string): Promise<HostClientQueue>;
  remove(sessionId: string, clientId: string): Promise<HostClientQueue>;
  summary(): Promise<{ mode: string; count: number }>;
  onQueueChanged(callback: () => void): () => void;
  onDisconnect(callback: () => void): () => void;
  presented(loaded: boolean): void;
}

declare global {
  interface Window {
    olumeHostClient?: HostClientWindowApi;
  }
}

declare const cindy: import('./contracts').Desktop & {
  node: { request(request: {method: string, params: Record<string, unknown>, timeoutMs: number}): Promise<{ok: boolean, result?: Record<string, unknown>, errorCode?: string}> };
  onHostMessage(callback: (message: { type: string }) => void): void;
};

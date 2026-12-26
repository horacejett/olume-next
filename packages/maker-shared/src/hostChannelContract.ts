// Copyright 2026 XD Inc. Apache-2.0。摘自 makecindy/cindy v0.1.198 的 hostChannelContract.ts。
// 保留桌面参数与无参 null 语义，仅包含本机独立 Host 支持的会话、暂停队列和设置操作。
export interface HostChannelDef {
  readonly desktopChannel: string;
  readonly webPath: string;
  readonly hostPath: string;
  readonly method?: 'POST' | 'GET';
  readonly body?: (args: unknown[]) => unknown;
  readonly map?: (response: unknown) => unknown;
  readonly trustedRenderer?: boolean;
  readonly ownerBound?: boolean;
}

export const HOST_CONTRACT_CHANNELS: readonly HostChannelDef[] = [
  {
    desktopChannel: 'local-db:conversations:search',
    webPath: 'localDb.conversations.search',
    hostPath: '/api/conversations/search',
    body: ([request]) => ({ request }),
  },
  {
    desktopChannel: 'local-db:sessions:list',
    webPath: 'localDb.sessions.list',
    hostPath: '/api/sessions/list',
    body: ([limit, status, options] = []) =>
      limit !== undefined || status !== undefined || options !== undefined
        ? { limit, status, options }
        : null,
  },
  {
    desktopChannel: 'local-db:sessions:get',
    webPath: 'localDb.sessions.get',
    hostPath: '/api/sessions/get',
    body: ([sessionId]) => ({ sessionId }),
  },
  {
    desktopChannel: 'local-db:sessions:interrupted-pending',
    webPath: 'localDb.sessions.interruptedPending',
    hostPath: '/api/sessions/interrupted-pending',
    body: () => null,
  },
  {
    desktopChannel: 'local-db:sessions:interrupted-resume-candidates',
    webPath: 'localDb.sessions.interruptedResumeCandidates',
    hostPath: '/api/sessions/interrupted-candidates',
    body: () => null,
  },
  {
    desktopChannel: 'maker:input:get-projection',
    webPath: 'maker.input.getProjection',
    hostPath: '/api/input/projection',
    body: ([sessionId]) => ({ sessionId }),
  },
  {
    desktopChannel: 'maker:input:enqueue',
    webPath: 'maker.input.enqueue',
    hostPath: '/api/input/enqueue',
    body: ([sessionId, item, options]) => ({ sessionId, item, ...(options === undefined ? {} : { options }) }),
  },
  {
    desktopChannel: 'maker:input:remove',
    webPath: 'maker.input.remove',
    hostPath: '/api/input/remove',
    body: ([sessionId, clientId, options]) => ({ sessionId, clientId, ...(options === undefined ? {} : { options }) }),
  },
  {
    desktopChannel: 'maker:input:set-hold',
    webPath: 'maker.input.setHold',
    hostPath: '/api/input/set-hold',
    body: ([sessionId, clientId, options]) => ({ sessionId, clientId, ...(options === undefined ? {} : { options }) }),
  },
  {
    desktopChannel: 'appearance-settings:set-patch',
    webPath: 'appearanceSettings.setPatch',
    hostPath: '/api/settings/appearance/set',
    body: ([patch]) => ({ patch: patch ?? {} }),
  },
  {
    desktopChannel: 'appearance-settings:reset',
    webPath: 'appearanceSettings.reset',
    hostPath: '/api/settings/appearance/reset',
    body: () => ({}),
  },
  {
    desktopChannel: 'layout:set',
    webPath: 'layout.set',
    hostPath: '/api/settings/layout/set',
    body: ([layout]) => ({ layout: layout ?? {} }),
    map: (response) => ({ layout: response, persisted: true }),
  },
  {
    desktopChannel: 'layout:reset',
    webPath: 'layout.reset',
    hostPath: '/api/settings/layout/reset',
    body: () => ({}),
    map: (response) => ({ layout: response, persisted: true }),
  },
];

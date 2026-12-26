import type { IpcMainInvokeEvent, WebContents } from 'electron';
import type { ProjectActionScope } from './createProjectFromTask.js';
import {
  activeOwnerScopeKey,
  getActiveAppSession,
  isAppSessionBoundaryPending,
  onAppSessionInvalidated,
} from './appSessionState.js';
import { getActiveAuthRealm, getAuthState } from './authManager.js';
import { isHostClientMode } from './host-client-mode.js';
import { assertTrustedAppRendererEvent } from './security/trustedAppRenderer.js';
import { throwIpcError } from './utils/ipcValidate.js';
import { subscribeWebContentsEvents } from './webContentsEventHubCore.js';

interface WindowDocument {
  owner: string;
  frame: Electron.WebFrameMain;
}

const windows = new WeakMap<WebContents, { current?: WindowDocument }>();
let generation = 0;
onAppSessionInvalidated(() => { generation++; });

function trackWindow(sender: WebContents) {
  const existing = windows.get(sender);
  if (existing) return existing;
  const entry: { current?: WindowDocument } = {};
  const revoke = () => { entry.current = undefined; };
  subscribeWebContentsEvents(
    sender,
    ['destroyed', revoke, 'once'],
    ['render-process-gone', revoke],
    ['did-navigate', revoke],
    ['did-start-navigation', (
      details: { isMainFrame?: boolean; isSameDocument?: boolean },
      _url: string, same: boolean, main: boolean,
    ) => {
      if ((details.isMainFrame ?? main) && !(details.isSameDocument ?? same)) revoke();
    }],
  );
  windows.set(sender, entry);
  return entry;
}

function currentOwner() {
  if (isHostClientMode() || !getActiveAppSession().dataOwnerId ||
      isAppSessionBoundaryPending() || getAuthState().ownerBoundaryPending) {
    throwIpcError('PRECONDITION_FAILED', '本机项目暂不可用');
  }
  return JSON.stringify([generation, activeOwnerScopeKey(), getActiveAuthRealm()]);
}

export function captureTaskProjectWindow(
  event: IpcMainInvokeEvent,
  chooseDirectory: () => Promise<string | null>,
): ProjectActionScope {
  assertTrustedAppRendererEvent(event);
  const owner = currentOwner();
  const frame = event.senderFrame;
  if (!frame) throwIpcError('CONNECTION_CANCELLED', '任务窗口已关闭');
  const entry = trackWindow(event.sender);
  if (entry.current?.frame !== frame || entry.current.owner !== owner) {
    entry.current = { frame, owner };
  }
  const document = entry.current;
  const assertCurrent = () => {
    if (entry.current !== document || owner !== currentOwner() ||
        event.sender.isDestroyed() || event.senderFrame !== frame) {
      throwIpcError('PRECONDITION_FAILED', '任务窗口或账户已切换');
    }
    assertTrustedAppRendererEvent(event);
  };
  return { document, chooseDirectory, assertCurrent, assertDelivery: assertCurrent };
}

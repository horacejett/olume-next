// Copyright 2026 XD Inc. Apache-2.0。适配 makecindy/cindy v0.1.198 host-ipc-proxy.ts 的
// registerHostIpcProxies。使用 WebContents 自有的 IPC 注册器，原有全局和远程处理器不参与委托。
import { BrowserWindow, type WebContents } from 'electron';
import { getActiveDataOwnerPushStamp, isAppSessionBoundaryPending, onAppSessionInvalidated } from './appSessionState.js';
import { MAKER_INVOKE } from './maker-ipc/channels.js';
import { readWindowThemeSnapshot } from './window-theme-mode-store.js';
import { projectHostQueue, toHostQueueArgs } from './hostQueueProjection.js';
import { isDeviceLinkInvoke } from './device-link/invoke-context.js';
import { isTrustedAppRendererEvent, isTrustedAppRendererWindow } from './security/trustedAppRenderer.js';
import { throwIpcError } from './utils/ipcValidate.js';
import { matchesHostIpcOwnerStamp } from '../../../../packages/maker-shared/src/hostIpcRegistry.js';
import {
  attachDesktopHost, DELEGATED_CHANNELS, type DesktopHostPolicy, type DesktopHostSession,
} from './host-delegation.js';

interface Binding {
  revoke(): void;
  readWindowThemeSnapshot(): ReturnType<typeof readWindowThemeSnapshot>;
}

const bindings = new WeakMap<WebContents, { revoke: () => void; registered: Set<string> }>();

// 对应 host-delegation.ts 的 installUnsupportedMakerFallbacks。恢复对话框也会经 maker:send
// 发起续跑，不能将独立任务编号交给嵌入式调度器，或从嵌入式库混入其他账号的告警。
const channels = new Set([
  ...DELEGATED_CHANNELS,
  'appearance-settings:import-wallpaper', 'appearance-settings:remove-wallpaper', 'appearance-settings:reset-fields',
  ...Object.values(MAKER_INVOKE).filter(channel => channel.startsWith('maker:input:')),
  MAKER_INVOKE.SEND, MAKER_INVOKE.CREATE_SESSION, MAKER_INVOKE.IMAGES_RETRY, MAKER_INVOKE.PERSIST_TURN_ERROR_DEFERRED,
  'local-db:sessions:interrupted-awaiting-answer', 'local-db:sessions:error-tail-pending',
  'local-db:sessions:dismiss-pending-alerts', 'local-db:sessions:ack-interrupted',
  'local-db:sessions:touchUserSend', 'local-db:sessions:restore-if-archived',
  'local-db:sessions:create', 'local-db:sessions:update', 'local-db:sessions:resolve-references',
]);

// 仅由主进程在明确选择目标窗口后调用。失联、撤销或导航都不能将已接管的请求回退到原用户库。
export async function registerHostIpcProxies(
  sender: WebContents, session: DesktopHostSession, policy: DesktopHostPolicy = {},
): Promise<Binding> {
  if (isDeviceLinkInvoke() || sender.isDestroyed() || !isTrustedAppRendererWindow(BrowserWindow.fromWebContents(sender))) {
    throwIpcError('PERMISSION_DENIED', '仅允许已登记的应用窗口接入独立 Host');
  }
  const previous = bindings.get(sender);
  previous?.revoke();
  const frame = sender.mainFrame;
  const localOwner = { ...getActiveDataOwnerPushStamp() };
  const lifetime = new AbortController();
  let proxy: Awaited<ReturnType<typeof attachDesktopHost>> | undefined;

  const onNavigate = (details: { isMainFrame?: boolean; isSameDocument?: boolean },
    _url: string, isInPlace: boolean, isMainFrame: boolean) => {
    if ((details.isMainFrame ?? isMainFrame) && !(details.isSameDocument ?? isInPlace)) revoke();
  };
  const unsubscribe = onAppSessionInvalidated(revoke);
  function revoke() {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    proxy = undefined;
    unsubscribe();
    sender.removeListener('destroyed', revoke);
    sender.removeListener('render-process-gone', revoke);
    sender.removeListener('did-start-navigation', onNavigate);
  }
  const registered = previous?.registered ?? new Set<string>();
  bindings.set(sender, { revoke, registered });
  sender.once('destroyed', revoke);
  sender.once('render-process-gone', revoke);
  sender.on('did-start-navigation', onNavigate);

  function checkDocument() {
    if (lifetime.signal.aborted || sender.isDestroyed() || sender.mainFrame !== frame ||
        !isTrustedAppRendererWindow(BrowserWindow.fromWebContents(sender))) {
      revoke();
      throwIpcError('CONNECTION_CANCELLED', '当前窗口接入已失效');
    }
    // 桌面与 Host 维护各自的 generation，账号应一致，两端代次不能交叉比较。
    if (isAppSessionBoundaryPending() || !localOwner.dataOwnerId || localOwner.dataOwnerId !== session.owner.dataOwnerId ||
        !matchesHostIpcOwnerStamp(getActiveDataOwnerPushStamp(), localOwner)) {
      revoke();
      throwIpcError('OWNER_CHANGED', '窗口所属账号已更换');
    }
  }

  function currentProxy() {
    checkDocument();
    if (!proxy) throwIpcError('PRECONDITION_FAILED', '独立 Host 尚未接入');
    return proxy;
  }

  try {
    // 握手完成前也不透传至全局 handler。只替换本模块前一轮注册的窗口处理器。
    for (const channel of channels) {
      if (registered.delete(channel)) sender.ipc.removeHandler(channel);
      sender.ipc.handle(channel, async (event, ...args) => {
        if (event.sender !== sender || event.senderFrame !== frame || isDeviceLinkInvoke() || !isTrustedAppRendererEvent(event)) {
          throwIpcError('PERMISSION_DENIED', '当前请求不是来自已绑定的应用顶层页面');
        }
        const host = currentProxy();
        if (channel.startsWith('appearance-settings:')) {
          const result = await host.invoke(channel, ...args);
          checkDocument();
          const value = channel === 'appearance-settings:get' && result && typeof result === 'object' && 'value' in result
            ? result.value : result;
          // 字体和壁纸的乐观更新依赖确认事件。只回送发起窗口，不能广播到其他账号。
          sender.send('appearance-settings:changed', value);
          return result;
        }
        if (!channel.startsWith('maker:input:')) return host.invoke(channel, ...args);
        const reply = await host.invoke(channel, ...toHostQueueArgs(channel, args));
        return projectHostQueue(channel, args, reply);
      });
      registered.add(channel);
    }
    proxy = await attachDesktopHost(session, { ...policy, desktop: true }, checkDocument, lifetime.signal);
    checkDocument();
    return { revoke, readWindowThemeSnapshot: () => readWindowThemeSnapshot(currentProxy().clientData) };
  } catch (error) {
    revoke();
    throw error;
  }
}

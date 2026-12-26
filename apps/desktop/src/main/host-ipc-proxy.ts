// Copyright 2026 XD Inc. Apache-2.0。适配 makecindy/cindy v0.1.198 host-ipc-proxy.ts 的
// registerHostIpcProxies。使用 WebContents 自有的 IPC 注册器，原有全局和远程处理器不参与委托。
import { BrowserWindow, type WebContents } from 'electron';
import { HOST_CLIENT_QUEUE_CHANGED } from '../shared/hostClientWindow.js';
import { isIpcError } from '../shared/ipc-errors.js';
import { isHostClientMode } from './host-client-mode.js';
import { getActiveDataOwnerPushStamp, isAppSessionBoundaryPending, onAppSessionInvalidated } from './appSessionState.js';
import { MAKER_INVOKE } from './maker-ipc/channels.js';
import { readWindowThemeSnapshot } from './window-theme-mode-store.js';
import { projectHostQueue, toHostQueueArgs } from './hostQueueProjection.js';
import { isDeviceLinkInvoke } from './device-link/invoke-context.js';
import { isTrustedAppRendererEvent, isTrustedAppRendererWindow } from './security/trustedAppRenderer.js';
import { throwIpcError } from './utils/ipcValidate.js';
import { matchesHostIpcOwnerStamp } from '../../../../packages/maker-shared/src/hostIpcRegistry.js';
import {
  attachDesktopHost, startHostQueueBridge, DELEGATED_CHANNELS, type DesktopHostPolicy, type DesktopHostSession,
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
  onInvalidated?: () => void,
): Promise<Binding> {
  if (isDeviceLinkInvoke() || sender.isDestroyed() || !isTrustedAppRendererWindow(BrowserWindow.fromWebContents(sender))) {
    throwIpcError('PERMISSION_DENIED', '仅允许已登记的应用窗口接入独立 Host');
  }
  const previous = bindings.get(sender);
  previous?.revoke();
  const frame = sender.mainFrame;
  const localOwner = { ...getActiveDataOwnerPushStamp() };
  // 专用客户端不伪造云登录。只在全新签出进程允许经启动管道核验的合成账号。
  const isolated = isHostClientMode();
  const ownerAllowed = isolated
    ? localOwner.dataOwnerId === null && localOwner.ownerGeneration === 0 && session.owner.dataOwnerId === 'isolated-probe'
    : !!localOwner.dataOwnerId && localOwner.dataOwnerId === session.owner.dataOwnerId;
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
    onInvalidated?.();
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
    if (isAppSessionBoundaryPending() || !ownerAllowed || isolated !== isHostClientMode() ||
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

  // 专用窗口在失去身份或连接时清空旧资料。普通业务错误仍交由调用方处理。
  async function invoke(channel: string, args: unknown[]) {
    try {
      return await currentProxy().invoke(channel, ...args);
    } catch (error) {
      if (onInvalidated && isIpcError(error) && (error.code === 'OWNER_CHANGED' ||
          error.code === 'CONNECTION_FAILED' || error.code === 'CONNECTION_CANCELLED')) revoke();
      throw error;
    }
  }

  try {
    // 握手完成前也不透传至全局 handler。只替换本模块前一轮注册的窗口处理器。
    for (const channel of channels) {
      if (registered.delete(channel)) sender.ipc.removeHandler(channel);
      sender.ipc.handle(channel, async (event, ...args) => {
        if (event.sender !== sender || event.senderFrame !== frame || isDeviceLinkInvoke() || !isTrustedAppRendererEvent(event)) {
          throwIpcError('PERMISSION_DENIED', '当前请求不是来自已绑定的应用顶层页面');
        }
        if (channel.startsWith('appearance-settings:')) {
          const result = await invoke(channel, args);
          checkDocument();
          const value = channel === 'appearance-settings:get' && result && typeof result === 'object' && 'value' in result
            ? result.value : result;
          // 字体和壁纸的乐观更新依赖确认事件。只回送发起窗口，不能广播到其他账号。
          sender.send('appearance-settings:changed', value);
          return result;
        }
        if (!channel.startsWith('maker:input:')) return invoke(channel, args);
        const reply = await invoke(channel, toHostQueueArgs(channel, args));
        return projectHostQueue(channel, args, reply);
      });
      registered.add(channel);
    }
    proxy = await attachDesktopHost(session, { ...policy, desktop: true }, checkDocument, lifetime.signal);
    checkDocument();
    if (isolated) {
      startHostQueueBridge(session, lifetime.signal, checkDocument, () => sender.send(HOST_CLIENT_QUEUE_CHANGED), revoke);
      checkDocument();
    }
    return { revoke, readWindowThemeSnapshot: () => readWindowThemeSnapshot(currentProxy().clientData) };
  } catch (error) {
    revoke();
    throw error;
  }
}

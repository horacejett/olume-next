// Copyright 2026 XD Inc. Apache-2.0。适配 makecindy/cindy v0.1.198 的 host-delegation.ts、
// host-ipc-proxy.ts。只消费启动器已经固定的本机端点，不读环境中的地址、令牌或用户目录。
import type { AttachedClientDataLayout } from './attachedClientDataCore.js';
import { HOST_CONTRACT_CHANNELS } from '../../../../packages/maker-shared/src/hostChannelContract.js';
import {
  HOST_IPC_ENTRIES, HOST_STARTUP_RESUME_CAPABILITY, HOST_IPC_REJECTION,
  checkHostIpcArgs, checkHostIpcValue, findHostIpcEntry, isHostIpcOwnerStamp, matchesHostIpcOwnerStamp,
  type HostIpcOwnerStamp,
} from '../../../../packages/maker-shared/src/hostIpcRegistry.js';
import {
  verifyHostAttachmentIdentity, type CutoverReleaseIdentity, type EndpointIdentity,
} from './hostAttachConsistencyCore.js';
import { isIpcError, isIpcErrorCode } from '../shared/ipc-errors.js';
import { throwIpcError } from './utils/ipcValidate.js';

export interface HostCallOptions {
  readonly signal?: AbortSignal;
  readonly desktop?: boolean;
  readonly timeoutMs?: number;
}

export interface DesktopHostSession {
  readonly endpoint: EndpointIdentity;
  readonly owner: HostIpcOwnerStamp;
  assertCurrent(): void;
  prepareClientData?(signal: AbortSignal, assertCurrent: () => void): AttachedClientDataLayout | null;
  request(path: string, body: unknown, options?: HostCallOptions): Promise<unknown>;
  invoke(channel: string, args: readonly unknown[], options?: HostCallOptions): Promise<unknown>;
}

// v0.1.206 host-ipc-proxy.ts 的实例确认记录。隔离窗口与控制器分进程，
// 只把已确认的实例和账号代次通过父进程管道交接，不把恢复声明权交给窗口。
export type StartupResumeConfirmation = HostIpcOwnerStamp & { readonly instance: string };

export interface DesktopHostPolicy {
  readonly allowQueueEdits?: boolean;
  readonly allowSettingsEdits?: boolean;
  readonly allowStartupResume?: boolean;
  readonly startupResumeConfirmation?: StartupResumeConfirmation;
  readonly expectedRelease?: CutoverReleaseIdentity;
  readonly desktop?: boolean;
}

const STARTUP_SUMMARY = 'local-db:sessions:startup-auto-resume-summary';
const DECLARATION = { capabilities: [HOST_STARTUP_RESUME_CAPABILITY] };
// v198 Host device-link.ts:763。桌面会话引用和可信上下文不能悄悄降级为普通文本。
const routes = new Map(HOST_CONTRACT_CHANNELS.map(entry => [entry.desktopChannel, entry]));
routes.set('maker:input:update-text', {
  desktopChannel: 'maker:input:update-text', webPath: 'maker.input.updateText', hostPath: '/api/input/update-text',
  body: ([sessionId, clientId, newText, sessionRefs, trustedContexts, opts]) => {
    if (sessionRefs != null || trustedContexts != null) unsupported();
    return { sessionId, clientId, newText, opts };
  },
});
const APPEARANCE_GET = 'appearance-settings:get';
export const DELEGATED_CHANNELS = [APPEARANCE_GET, ...routes.keys(), ...HOST_IPC_ENTRIES.map(entry => entry.channel)];

function ownerChanged(): never {
  throwIpcError('OWNER_CHANGED', '当前账号或会话已更换，请重新接入');
}

function unsupported(): never {
  throwIpcError('UNSUPPORTED_CAPABILITY', '当前独立 Host 不支持此操作');
}

function delegatedError(error: unknown): never {
  if (isIpcError(error)) throw error;
  const code = error && typeof error === 'object' && 'hostCode' in error ? error.hostCode : undefined;
  if (code === HOST_IPC_REJECTION.ownerScopeChanged) ownerChanged();
  if (code === HOST_IPC_REJECTION.contractMismatch || code === HOST_IPC_REJECTION.channelUnsupported) unsupported();
  if (isIpcErrorCode(code)) throwIpcError(code, '独立 Host 无法完成请求');
  throwIpcError('CONNECTION_FAILED', '独立 Host 连接已失效，请重新接入');
}

// 先无声明探测，再检查双方身份。只有显式获准的客户端才会请求启动恢复。
export async function attachDesktopHost(
  session: DesktopHostSession,
  policy: DesktopHostPolicy,
  assertCurrent: () => void,
  signal: AbortSignal,
) {
  const endpoint = { ...session.endpoint };
  const options = { signal, desktop: policy.desktop === true };
  const owner = { ...session.owner };
  const expectedRelease = policy.expectedRelease && { ...policy.expectedRelease };
  const allowSettingsEdits = policy.allowSettingsEdits === true;
  const allowQueueEdits = policy.allowQueueEdits === true;
  const allowStartupResume = policy.allowStartupResume === true;
  const inherited = options.desktop && policy.startupResumeConfirmation?.instance === endpoint.instanceId &&
    matchesHostIpcOwnerStamp(policy.startupResumeConfirmation, owner);
  let disconnected = false;
  const check = () => {
    if (disconnected) throwIpcError('CONNECTION_FAILED', '独立 Host 已断开，请重新接入');
    if (signal.aborted) throwIpcError('CONNECTION_CANCELLED', '窗口已关闭或接入已撤销');
    assertCurrent();
    if (!owner.dataOwnerId || !matchesHostIpcOwnerStamp(session.owner, owner)) ownerChanged();
    try { session.assertCurrent(); } catch (error) {
      disconnected = true;
      delegatedError(error);
    }
  };
  async function guarded(work: () => Promise<unknown>) {
    check();
    try { return await work(); }
    catch (error) { delegatedError(error); }
    finally { check(); }
  }
  const post = (path: string, body: unknown) => session.request(path, body, options);
  async function attachment(declare: boolean) {
    const reply = await guarded(() => post('/control/attachment', declare ? DECLARATION : null));
    if (!verifyHostAttachmentIdentity(reply, endpoint, expectedRelease)) {
      throwIpcError('PRECONDITION_FAILED', '独立 Host 启动身份不匹配');
    }
    const capabilities = (reply as { capabilities?: unknown }).capabilities;
    return Array.isArray(capabilities) && capabilities.includes(HOST_STARTUP_RESUME_CAPABILITY);
  }
  const offered = await attachment(false);
  const auth = await guarded(() => post('/api/auth/state', {}));
  if (!isHostIpcOwnerStamp(auth) || !('canEnterApp' in auth) || auth.canEnterApp !== true ||
      !matchesHostIpcOwnerStamp(auth, owner)) ownerChanged();
  check();
  const layout = session.prepareClientData?.(signal, check) ?? null;
  check();
  // 未声明时读取摘要会锁定 disabled。只接收同实例的确认，不能把能力探测当成声明。
  const confirmed = offered && (inherited || (allowStartupResume && await attachment(true)));

  async function invoke(channel: string, args: unknown[]) {
    if (channel === APPEARANCE_GET) {
      if (args.length) throwIpcError('INVALID_PARAMS', '读取外观不接受参数');
      const profile = await post('/api/profile', {});
      if (!profile || typeof profile !== 'object' || !('appearance' in profile) ||
          !profile.appearance || typeof profile.appearance !== 'object' || Array.isArray(profile.appearance)) unsupported();
      // 附加窗口只取外观有效值，不向窗口提供资料路径或伪造本地覆盖字段。
      return { value: profile.appearance };
    }
    const entry = findHostIpcEntry(channel);
    const route = routes.get(channel);
    if (!entry && !route) unsupported();
    if (options.desktop && channel === 'local-db:conversations:search') unsupported();
    if (route?.hostPath.startsWith('/api/settings/')) {
      if (!allowSettingsEdits) throwIpcError('PERMISSION_DENIED', '未授权修改独立 Host 设置');
      const valid = channel.endsWith(':reset')
        ? args.length === 0
        : args.length === 1 && args[0] !== null && typeof args[0] === 'object' && !Array.isArray(args[0]);
      if (!valid) throwIpcError('INVALID_PARAMS', '设置参数无效');
    }
    const writesQueue = entry ? entry.access === 'write' : channel.startsWith('maker:input:') && channel !== 'maker:input:get-projection';
    if (writesQueue && !allowQueueEdits) throwIpcError('PERMISSION_DENIED', '未授权编辑本机暂停队列');
    if (entry) {
      if (channel === 'maker:input:move' || channel === 'maker:input:merge') {
        // v198 窗口携带 Host stamp。旧 preload 只传 opts，由本次已绑定的文档提供代次。
        const index = entry.params.length;
        if (args.length > index) {
          if (args.length !== index + 1 || !matchesHostIpcOwnerStamp(args[index], owner)) ownerChanged();
          args = args.slice(0, index);
        }
      }
      let end = args.length;
      while (end && args[end - 1] === undefined) end--;
      const wire = args.slice(0, end);
      if (checkHostIpcArgs(entry, wire)) throwIpcError('INVALID_PARAMS', 'Host 请求参数无效');
      if (channel === STARTUP_SUMMARY && !confirmed) return { mode: 'disabled', count: 0 };
      let result: unknown;
      try {
        result = await session.invoke(channel, wire, options);
      } catch (error) {
        // 上游旧版只在声明确认且摘要契约缺失时返回 none，连接故障不能伪装成空结果。
        if (channel === STARTUP_SUMMARY && error && typeof error === 'object' && 'contractUnavailable' in error &&
            error.contractUnavailable === true) return { mode: 'none', count: 0 };
        throw error;
      }
      if (checkHostIpcValue(entry.result, result)) unsupported();
      return result;
    }
    if (!route) unsupported();
    if (channel === 'local-db:sessions:get' && (options.desktop || args[1] !== undefined)) {
      if (args[1] !== undefined && !matchesHostIpcOwnerStamp(args[1], owner)) ownerChanged();
      const response = await post(route.hostPath, { sessionId: args[0], owner }) as { owner?: unknown; session?: unknown } | null;
      if (!response || !Object.hasOwn(response, 'session') || !matchesHostIpcOwnerStamp(response.owner, owner)) unsupported();
      return response.session;
    }
    if (channel === 'maker:input:get-projection' && args[1] !== undefined) unsupported();
    const result = await post(route.hostPath, route.body?.(args) ?? null);
    return options.desktop && route.map ? route.map(result) : result;
  }

  return {
    owner: Object.freeze(owner),
    get startupResumeConfirmation(): StartupResumeConfirmation | undefined {
      check();
      return confirmed && !inherited ? { ...owner, instance: endpoint.instanceId } : undefined;
    },
    get clientData() { check(); return layout; },
    invoke: (channel: string, ...args: unknown[]) => guarded(() => invoke(channel, args)),
  };
}

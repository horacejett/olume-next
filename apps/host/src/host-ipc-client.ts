// Copyright 2026 XD Inc. Apache-2.0。移植自 makecindy/cindy v0.1.198 host-ipc-client.ts，绑定启动器确认的实例和身份。
import {
  HOST_IPC_CONTRACT_HEADER, HOST_IPC_DEFAULT_TIMEOUT_MS, HOST_IPC_MANIFEST_PATH, HOST_IPC_MANIFEST_TIMEOUT_MS,
  HOST_IPC_PROTOCOL, HOST_IPC_REJECTION, findHostIpcEntry, hostIpcFingerprint, hostIpcPath, isHostIpcOwnerStamp,
  HOST_SESSION_VIEW_HEADER,
} from './host-ipc-registry.js';
import type { DesktopHostSession, HostCallOptions } from '../../desktop/src/main/host-delegation.js';
import { controlRequest, openControlEvents } from './control.mjs';

// 保留旧调用者按毫秒指定超时的接口，桌面额外传递撤销信号及视图选项。
export interface HostIpcSession {
  readonly request: (pathname: string, body: unknown, timeoutMs?: number) => Promise<unknown>;
  readonly invoke: (channel: string, args: readonly unknown[], timeoutMs?: number) => Promise<unknown>;
}

function callOptions(input: number | HostCallOptions = {}): HostCallOptions {
  return typeof input === 'number' ? { timeoutMs: input } : input;
}

interface AuthState {
  canEnterApp?: unknown;
  dataOwnerId?: unknown;
  ownerGeneration?: unknown;
  hostUnavailable?: { reason?: unknown } | null;
}
interface Manifest { protocol?: unknown; instanceId?: unknown; entries?: unknown }

const refused = (status: number, code: string) =>
  Object.assign(new Error(`Host control request failed (${status}): ${code}`), { hostCode: code });

interface Endpoint { instanceId: string; pid: number; baseUrl: string }

export async function openHostIpcSession(profile: string, pinned: () => Endpoint): Promise<DesktopHostSession & HostIpcSession> {
  const endpoint = pinned();
  // 每次读令牌前及收到结果后都复核原管道，含清单与调用之间的等待。
  function assertCurrent() {
    if (pinned() !== endpoint) throw new Error('当前 Host 身份已更换');
  }
  async function send(pathname: string, body: unknown, timeoutMs?: number, headers?: Record<string, string>, signal?: AbortSignal) {
    signal?.throwIfAborted();
    assertCurrent();
    try {
      return await controlRequest(profile, endpoint, pathname, body, timeoutMs, headers, signal) as unknown;
    } finally {
      assertCurrent();
    }
  }
  const auth = await send('/api/auth/state', {}) as AuthState | null;
  const reason = auth?.hostUnavailable?.reason;
  if (auth?.canEnterApp !== true || !isHostIpcOwnerStamp(auth) || !auth.dataOwnerId) {
    const error = refused(409, 'owner_runtime_unavailable');
    if (reason === 'HOST_PROFILE_IN_USE_BY_DESKTOP') Object.assign(error, { reason });
    throw error;
  }
  const owner = Object.freeze({ dataOwnerId: auth.dataOwnerId, ownerGeneration: auth.ownerGeneration });
  const view = { [HOST_SESSION_VIEW_HEADER]: 'desktop' };
  const headers = {
    'x-cindy-host-owner': owner.dataOwnerId,
    'x-cindy-host-owner-generation': String(owner.ownerGeneration),
  };
  return {
    endpoint: Object.freeze({ ...endpoint }), owner, assertCurrent,
    async openEvents(query, signal) {
      signal.throwIfAborted();
      assertCurrent();
      const response = await openControlEvents(profile, endpoint, query, headers, signal);
      try {
        assertCurrent();
        return response;
      } catch (error) {
        await response.body?.cancel().catch(() => {});
        throw error;
      }
    },
    request(pathname, body, input?: HostCallOptions | number) {
      const { timeoutMs, signal, desktop } = callOptions(input);
      const projected = desktop && (pathname === '/api/sessions/list' || pathname === '/api/sessions/get');
      return send(pathname, body, timeoutMs, projected ? { ...headers, ...view } : headers, signal);
    },
    async invoke(channel, args, input?: HostCallOptions | number) {
      const { timeoutMs = HOST_IPC_DEFAULT_TIMEOUT_MS, signal, desktop } = callOptions(input);
      const local = findHostIpcEntry(channel);
      if (!local) throw refused(501, HOST_IPC_REJECTION.channelUnsupported);
      const manifest = await send(HOST_IPC_MANIFEST_PATH, {}, HOST_IPC_MANIFEST_TIMEOUT_MS, undefined, signal) as Manifest | null;
      if (!manifest || manifest.instanceId !== endpoint.instanceId) throw refused(409, HOST_IPC_REJECTION.instanceChanged);
      if (manifest.protocol !== HOST_IPC_PROTOCOL) throw refused(409, HOST_IPC_REJECTION.contractMismatch);
      const offered = Array.isArray(manifest.entries)
        ? (manifest.entries as { channel?: unknown; fingerprint?: unknown }[]).find(item => item?.channel === channel) : undefined;
      if (typeof offered?.fingerprint !== 'string') {
        throw Object.assign(refused(501, HOST_IPC_REJECTION.channelUnsupported), { contractUnavailable: true });
      }
      const fingerprint = hostIpcFingerprint(local);
      if (offered.fingerprint !== fingerprint) {
        throw Object.assign(refused(409, HOST_IPC_REJECTION.contractMismatch), { contractUnavailable: true });
      }
      const reply = await send(hostIpcPath(channel), { args, owner }, timeoutMs,
        { [HOST_IPC_CONTRACT_HEADER]: fingerprint, ...(desktop && channel === 'local-db:sessions:get-many' ? view : {}) }, signal) as { ok?: unknown; result?: unknown } | null;
      if (reply?.ok !== true) throw refused(409, HOST_IPC_REJECTION.contractMismatch);
      return reply.result;
    },
  };
}

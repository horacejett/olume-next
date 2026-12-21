// Copyright 2026 XD Inc. Apache-2.0。移植自 makecindy/cindy v0.1.198 host-ipc-client.ts，绑定启动器确认的实例和身份。
import {
  HOST_IPC_CONTRACT_HEADER, HOST_IPC_DEFAULT_TIMEOUT_MS, HOST_IPC_MANIFEST_PATH, HOST_IPC_MANIFEST_TIMEOUT_MS,
  HOST_IPC_PROTOCOL, HOST_IPC_REJECTION, findHostIpcEntry, hostIpcFingerprint, hostIpcPath,
} from './host-ipc-registry.js';
import { controlRequest } from './control.mjs';

export interface HostIpcSession {
  readonly request: (pathname: string, body: unknown, timeoutMs?: number) => Promise<unknown>;
  readonly invoke: (channel: string, args: readonly unknown[], timeoutMs?: number) => Promise<unknown>;
}

interface AuthState {
  canEnterApp?: unknown;
  dataOwnerId?: unknown;
  ownerGeneration?: unknown;
  hostUnavailable?: { reason?: unknown } | null;
}
interface Manifest { protocol?: unknown; instanceId?: unknown; entries?: unknown }

const refused = (status: number, code: string) => new Error(`Host control request failed (${status}): ${code}`);

interface Endpoint { instanceId: string; pid: number; baseUrl: string }

export async function openHostIpcSession(profile: string, pinned: () => Endpoint): Promise<HostIpcSession> {
  const endpoint = pinned();
  // 每次读令牌前及收到结果后都复核原管道，含清单与调用之间的等待。
  async function send(pathname: string, body: unknown, timeoutMs?: number, headers?: Record<string, string>) {
    if (pinned() !== endpoint) throw new Error('当前 Host 身份已更换');
    const reply: unknown = await controlRequest(profile, endpoint, pathname, body, timeoutMs, headers);
    if (pinned() !== endpoint) throw new Error('当前 Host 身份已更换');
    return reply;
  }
  const auth = await send('/api/auth/state', {}) as AuthState | null;
  if (auth?.canEnterApp !== true || typeof auth.dataOwnerId !== 'string' || !Number.isSafeInteger(auth.ownerGeneration)) {
    const error = refused(409, 'owner_runtime_unavailable');
    if (auth?.hostUnavailable?.reason === 'HOST_PROFILE_IN_USE_BY_DESKTOP') Object.assign(error, { reason: auth.hostUnavailable.reason });
    throw error;
  }
  const owner = { dataOwnerId: auth.dataOwnerId, ownerGeneration: auth.ownerGeneration as number };
  const headers = {
    'x-cindy-host-owner': owner.dataOwnerId,
    'x-cindy-host-owner-generation': String(owner.ownerGeneration),
  };
  return {
    request: (pathname, body, timeoutMs) => send(pathname, body, timeoutMs, headers),
    async invoke(channel, args, timeoutMs = HOST_IPC_DEFAULT_TIMEOUT_MS) {
      const local = findHostIpcEntry(channel);
      if (!local) throw refused(501, HOST_IPC_REJECTION.channelUnsupported);
      const manifest = await send(HOST_IPC_MANIFEST_PATH, {}, HOST_IPC_MANIFEST_TIMEOUT_MS) as Manifest | null;
      if (!manifest || manifest.instanceId !== endpoint.instanceId) throw refused(409, HOST_IPC_REJECTION.instanceChanged);
      if (manifest.protocol !== HOST_IPC_PROTOCOL) throw refused(409, HOST_IPC_REJECTION.contractMismatch);
      const offered = Array.isArray(manifest.entries)
        ? (manifest.entries as { channel?: unknown; fingerprint?: unknown }[]).find(item => item?.channel === channel) : undefined;
      if (typeof offered?.fingerprint !== 'string') throw refused(501, HOST_IPC_REJECTION.channelUnsupported);
      const fingerprint = hostIpcFingerprint(local);
      if (offered.fingerprint !== fingerprint) throw refused(409, HOST_IPC_REJECTION.contractMismatch);
      const reply = await send(hostIpcPath(channel), { args, owner }, timeoutMs,
        { [HOST_IPC_CONTRACT_HEADER]: fingerprint }) as { ok?: unknown; result?: unknown } | null;
      if (reply?.ok !== true) throw refused(409, HOST_IPC_REJECTION.contractMismatch);
      return reply.result;
    },
  };
}

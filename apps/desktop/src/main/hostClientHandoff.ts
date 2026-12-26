// Copyright 2026 XD Inc. Apache-2.0。适配 makecindy/cindy v0.1.206 host-cutover-launch.ts。
// 合成资料没有发行版交接服务。只信任父进程专有管道，不从全局配置发现或接管 Host。
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { identity } from '../../../host/src/host-file-identity.js';
import { openHostIpcSession } from '../../../host/src/host-ipc-client.js';
import { isHostIpcOwnerStamp, matchesHostIpcOwnerStamp } from '../../../../packages/maker-shared/src/hostIpcRegistry.js';
import { isLoopbackHostEndpoint, verifyHostAttachmentIdentity } from './hostAttachConsistencyCore.js';
import { assertAttachedClientDataCurrent } from './attachedClientDataCore.js';
import type { HostClientStartup } from './hostClientStartup.js';
import type { DesktopHostSession } from './host-delegation.js';
import { readBoundedFileNoFollowSync } from './utils/readBoundedFile.js';

function reject(): never {
  throw new Error('无法核验隔离 Host 的启动身份');
}

// 4 KiB 足以容纳一次交接。父端始终持有管道，断开后不再接受下一次交接。
export function receiveHostHandoff(pipe: Duplex, offline: () => void, close: () => void) {
  const first = Promise.withResolvers<unknown>();
  let buffer = '';
  let received = false;
  let disconnected = false;
  let ended = false;
  const timer = setTimeout(finish, 5000);
  function finish() {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    first.reject(new Error('隔离桌面控制管道已关闭'));
    close();
  }
  pipe.once('error', finish);
  pipe.once('end', finish);
  pipe.once('close', finish);
  pipe.setEncoding('utf8');
  pipe.on('data', (part: string) => {
    if (ended) return;
    buffer += part;
    if (Buffer.byteLength(buffer, 'utf8') > 4096) return finish();
    let end: number;
    while (!ended && (end = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (line === 'close') return finish();
      if (received) {
        if (line !== 'offline') return finish();
        if (!disconnected) offline();
        disconnected = true;
      } else {
        clearTimeout(timer);
        received = true;
        try { first.resolve(JSON.parse(line)); } catch { finish(); }
      }
    }
  });
  return first.promise;
}

export async function openAttachedSession(startup: HostClientStartup, message: unknown, isConnected: () => boolean) {
  if (!message || typeof message !== 'object') reject();
  const input = message as Record<string, unknown>;
  const { home, layout, parent } = startup;
  const { endpoint, owner, allowQueueEdits, startupResumeConfirmation: confirmation } = input;
  if (input.protocol !== 1 || input.controllerPid !== parent || input.scope !== layout.scope ||
      typeof allowQueueEdits !== 'boolean' || !isHostIpcOwnerStamp(owner) || owner.dataOwnerId !== 'isolated-probe' ||
      !isLoopbackHostEndpoint(endpoint) || Object.keys(endpoint).some(key => !['pid', 'instanceId', 'baseUrl'].includes(key)) ||
      endpoint.pid === parent || endpoint.pid === process.pid) reject();

  if (confirmation !== undefined && (!isHostIpcOwnerStamp(confirmation) || !matchesHostIpcOwnerStamp(confirmation, owner) ||
      !('instance' in confirmation) || confirmation.instance !== endpoint.instanceId)) reject();

  const fixed = Object.freeze({ ...endpoint });
  const control = join(home, 'olume-host-control');
  const token = join(control, 'host-api-token');
  const record = join(control, 'host-endpoint.json');
  function pinned() {
    assertAttachedClientDataCurrent(layout);
    if (!isConnected() || process.ppid !== parent || identity(control, true) !== input.controlIdentity ||
        identity(token) !== input.tokenIdentity || identity(record) !== input.endpointIdentity) reject();
    const bytes = readBoundedFileNoFollowSync(record, 4096, { containWithin: control });
    if (!bytes) reject();
    const current: unknown = JSON.parse(bytes.toString('utf8'));
    if (!isLoopbackHostEndpoint(current) || current.pid !== fixed.pid || current.instanceId !== fixed.instanceId ||
        current.baseUrl !== fixed.baseUrl || Object.keys(current).length !== 3) reject();
    return fixed;
  }

  const client = await openHostIpcSession(control, () => {
    try {
      return pinned();
    } catch {
      // 文件被替换成链接时也必须撤权，不能将校验错误当成可继续操作的业务冲突。
      startup.lifetime.signal.throwIfAborted();
      return reject();
    }
  });
  if (!matchesHostIpcOwnerStamp(client.owner, owner)) reject();
  const probe = await client.request('/control/attachment', null, { signal: startup.lifetime.signal });
  if (!verifyHostAttachmentIdentity(probe, fixed)) reject();
  const session: DesktopHostSession = {
    ...client,
    prepareClientData: () => layout,
  };
  const startupResumeConfirmation = confirmation === undefined ? undefined : { ...owner, instance: fixed.instanceId };
  return { session, allowQueueEdits, startupResumeConfirmation };
}

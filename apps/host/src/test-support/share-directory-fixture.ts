// Copyright 2026 XD Inc. Apache-2.0。适配 makecindy/cindy v0.1.206 test-support/share-directory-fixture.ts。
// 测试用内存会话、列表与链路替代 Electron 和服务端。共享列表使用真实解析器，撤权绑定临时目录实体。
import { mkdtempSync, realpathSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createProviderShareApi, ProviderShareScopeChangedError, type ProviderShareReceived } from '@cindy/device-link';
import {
  assertRevocationCurrent, captureRevocation, closeControlSettingTarget, DEVICE_LINK_REVOCATION_COUNTS_V1,
  type DeviceLinkSettingTarget,
} from '../../../../packages/maker-shared/src/deviceLinkRevocation.js';
import { createHostShareDirectory, type HostShareDirectoryDeps } from '../agent/provider-share-directory.js';
import { identity } from '../host-file-identity.js';

export const owner = 'synthetic-provider-group-owner';
let activeOwner = owner;
let generation = 0;

// 对应 provider-group-fixture 的易失会话。切回相同账号也不能复用旧捕获。
export function commitVolatileAppSession(mode: 'cloud', dataOwnerId: string, forceBumpGeneration = false) {
  const normalized = dataOwnerId.trim();
  if (mode !== 'cloud' || !normalized) throw new Error('测试会话缺少账号');
  if (forceBumpGeneration || normalized !== activeOwner) generation++;
  activeOwner = normalized;
}
const ownerKey = () => ['cloud', activeOwner, generation].join(':');

interface ListReply {
  rows: Array<Pick<ProviderShareReceived, 'shareId'> & Partial<ProviderShareReceived>>;
}

function receivedShares(hosts: Map<string, string>) {
  const queue: ListReply[] = [];
  let last: ListReply = { rows: [] };
  let hits = 0;
  const list = {
    get hits() { return hits; },
    reply(reply: ListReply) { queue.push(reply); },
  };
  const api = createProviderShareApi({
    captureScope() {
      const key = ownerKey();
      return { isCurrent: () => ownerKey() === key };
    },
    async request(path, { method }) {
      if (path !== '/api/device-link/provider-shares/received' || method !== 'GET') throw new Error('共享目录只读');
      hits++;
      last = queue.shift() ?? last;
      // providerShareReceivedParity.ts 的 parityRow。
      return { shares: last.rows.map(row => ({
        memberId: 'member-' + row.shareId, providerId: 'anthropic', providerLabel: 'Anthropic',
        hostDeviceId: hosts.get(row.shareId), deviceName: 'Owner Mac',
        owner: { displayName: 'Owner', avatarUrl: null, region: 'global' }, status: 'active',
        hostOnline: true, hostCapable: true, ...row,
      })) };
    },
  });
  let received: ProviderShareReceived[] | undefined;
  const accessEpochs = new Map<string, { fingerprint: string; epoch: number }>();
  let accessSequence = 0;
  async function refresh(reason: 'poll' | 'start' | 'access-failure') {
    if (reason === 'start') received = undefined;
    const rows = await api.listReceived();
    // providerShareGuestCore.emitChanged 的权限指纹。显示信息刷新不改变代次。
    const current = new Map(rows.map(share => [share.shareId,
      JSON.stringify([share.memberId, share.providerId, share.hostDeviceId, share.status])]));
    for (const id of new Set([...accessEpochs.keys(), ...current.keys()])) {
      const fingerprint = current.get(id);
      if (!fingerprint) accessEpochs.delete(id);
      else if (accessEpochs.get(id)?.fingerprint !== fingerprint) accessEpochs.set(id, { fingerprint, epoch: ++accessSequence });
    }
    received = rows;
  }
  let lastAccessFailureRefreshAt = 0;
  const guest = {
    start() { void refresh('start'); },
    state: () => received ? 'confirmed' : 'unavailable',
    refresh, list: () => received ?? [],
    accessEpoch: (shareId: string) => accessEpochs.get(shareId)?.epoch ?? 0,
    refreshAfterAccessFailure() {
      const now = Date.now();
      if (now - lastAccessFailureRefreshAt < 10_000) return;
      lastAccessFailureRefreshAt = now;
      void refresh('access-failure').catch(error => {
        if (!(error instanceof ProviderShareScopeChangedError)) throw error;
      });
    },
  };
  return { guest, list };
}

export async function until(read: () => boolean) {
  const deadline = Date.now() + 4_000;
  while (!read()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the loopback state');
    await nextTurn();
  }
}

export async function shareDirectoryFixture(t: { after(cleanup: () => void): void }, settingsAuthority: 'desktop' | 'host' = 'desktop',
  shares: Array<[shareId: string, hostDeviceId: string]> = [['a', 'desk'], ['b', 'desk']],
  invoke: HostShareDirectoryDeps['read'] = async () => ({ ok: true, result: { providers: [] } })) {
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'olume-share-')));
  const scope = { ownerId: owner, profileKey: identity(profile, true) };
  commitVolatileAppSession('cloud', owner, true);
  const initial = ownerKey();
  t.after(() => {
    commitVolatileAppSession('cloud', owner, true);
    if (identity(profile, true) === scope.profileKey) rmdirSync(profile);
  });
  const { guest, list } = receivedShares(new Map(shares));
  const profileHold = { held: true };
  let holdGeneration = 0;
  let live: object | undefined = {};
  const evidence: { format: unknown; counts: Record<string, number> } = { format: DEVICE_LINK_REVOCATION_COUNTS_V1, counts: {} };
  let disabledControlDeviceIds: readonly string[] = [];
  const settings = () => ({
    status: 'ready' as const, ownerId: activeOwner, profileKey: identity(profile, true), disabledControlDeviceIds, evidence,
  });
  const directory = createHostShareDirectory({
    ownerKey, isBoundaryPending: () => ownerKey() !== initial, holdGeneration: () => holdGeneration,
    shares: guest,
    revocation: () => live && settingsAuthority === 'desktop' ? {
      capture: target => captureRevocation(target, settings(), scope),
      assertCurrent: captured => assertRevocationCurrent(captured, settings(), scope),
    } : null,
    async read(read) {
      // 对应 device-link.invokeGuardedDeviceRead 在发送和交付结果前的双重校验。
      const link = live;
      const ready = () => {
        read.signal.throwIfAborted();
        read.assertCurrent();
        if (!link || live !== link) throw new Error('共享链路已变化');
      };
      ready();
      const result = await invoke(read);
      ready();
      return result;
    },
  });
  return {
    list, received: { guest, profileHold }, directory, evidence,
    trusted: identity(profile, true) === scope.profileKey,
    current: () => live,
    stopLink() { live = undefined; },
    relink() { live = {}; },
    hold() { profileHold.held = true; },
    release() { profileHold.held = false; },
    holdChanged() { holdGeneration++; },
    closeSetting(target: DeviceLinkSettingTarget) {
      const { control, count } = closeControlSettingTarget({ disabledControlDeviceIds, revocationCounts: evidence.counts }, target);
      if (control) disabledControlDeviceIds = control.disabledControlDeviceIds;
      evidence.counts[count.key] = count.value;
    },
  };
}

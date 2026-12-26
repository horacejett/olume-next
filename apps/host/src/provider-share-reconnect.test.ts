// Copyright 2026 XD Inc. Apache-2.0。适配 Cindy v0.1.206 assembly/provider-share-command.test.ts。
// 本仓的 Host test 入口只扫描 src/*.test.ts。直接带上上游原测试，再用合成属主名单联测接线。
import './agent/wave4/providerShareReconnectGateCore.test.ts';
import './agent/provider-share-owned.test.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { providerShareGuestPeer, providerShareHostPeer, type ProviderShareOwned } from '@cindy/device-link';
import { createHostOwnedShareSnapshot } from './agent/provider-share-owned.ts';
import { createHostShareReconnect } from './assembly/provider-share-reconnect.ts';
import { findHostIpcEntry } from './host-ipc-registry.js';

test('分享重连仅供显式装配，不默认注册 Host 命令或通过其他生产入口授予权限', () => {
  const root = import.meta.dirname;
  const users = fs.readdirSync(root, { recursive: true }).map(String).filter(file =>
    /\.[cm]?[jt]s$/.test(file) && !file.includes('.test.') && !file.startsWith('test-support') &&
    /provider-share-(?:reconnect|owned)|createHost(?:ShareReconnect|OwnedShareSnapshot)|providerShare(?:OwnedSnapshot|ReconnectGate)Core|createProviderShareReconnectGate/
      .test(fs.readFileSync(path.join(root, file), 'utf8')));
  assert.deepEqual(users.sort(), [
    path.join('agent', 'provider-share-owned.ts'),
    path.join('agent', 'wave4', 'providerShareReconnectGateCore.ts'),
    path.join('assembly', 'provider-share-reconnect.ts'),
  ]);
  assert.equal(findHostIpcEntry('provider-share:command'), undefined);
});

const guest = providerShareGuestPeer('share-a', 'member-a', 'guest-device');
const owner = providerShareHostPeer('share-a', 'owner-device');
const joined = '2026-12-01T00:00:00.000Z';

function setup(t: TestContext) {
  const row: ProviderShareOwned = {
    shareId: 'share-a', hostDeviceId: 'owner-device', providerId: 'provider-a', providerLabel: '测试',
    createdAt: joined, requests: [], members: [{
      memberId: 'member-a', displayName: '来宾', avatarUrl: null, region: 'global', status: 'active', joinedAt: joined,
    }],
  };
  const state = { online: true, held: false, remote: true, authorized: true, generation: 1,
    reads: 0, abortFailures: 0, reading: undefined as Promise<void> | undefined };
  const snapshot = createHostOwnedShareSnapshot({
    async listOwned() {
      state.reads++;
      await state.reading;
      return [structuredClone(row)];
    },
    ownerScopeKey: () => 'scope-a', ownerLifetime: () => state.generation, shareOwnerKey: () => 'owner-a',
    isAuthenticated: () => true, isBoundaryPending: () => false, isProfileHeld: () => state.held,
    profileHoldGeneration: () => 0, selfDeviceId: () => 'owner-device',
    remoteControlEnabled: () => state.remote, providerRemote: () => state.authorized, memberReady: () => true,
  });
  // 对应上游 providerShareLifecycleCore 的捕获检查。重连不能恢复同一成员的旧授权。
  function captureGuest(peer: string) {
    const result = snapshot.guestAccess(peer);
    assert.ok('access' in result);
    const revision = snapshot.revision();
    return { access: result.access, assertCurrent() {
      assert.equal(snapshot.revision(), revision);
      assert.ok('access' in snapshot.guestAccess(peer));
    } };
  }
  const changes = new Set<() => void>();
  const aborted: string[][] = [];
  const synced: string[] = [];
  const timers = new Map<unknown, () => void>();
  const command = createHostShareReconnect({
    guestAccess: snapshot.guestAccess, lastReadFinished: snapshot.lastReadFinished,
    complete: snapshot.complete, refresh: snapshot.refresh, accessStamp: () => String(snapshot.revision()),
    captureGuest, captureExecutionGuest: captureGuest,
  }, {
    relay: {
      online: () => state.online,
      onChanged(listener) { changes.add(listener); return () => { changes.delete(listener); }; },
    },
    effects: {
      async abortControllers(match) {
        aborted.push([guest, owner, 'local-peer'].filter(match));
        if (state.abortFailures > 0) { state.abortFailures--; throw new Error('中止失败'); }
      },
    },
    timers: {
      set(work) { timers.set(work, work); return work; },
      clear(handle) { timers.delete(handle); },
    },
    restartSync: () => synced.push('restart'),
    receivedShares: () => ({ requests: () => ({ async refresh(reason) { synced.push(reason); } }) }),
  });
  t.after(() => { command.stop(); snapshot.stop(); });
  function relay(online: boolean) {
    state.online = online;
    for (const listener of changes) listener();
  }
  return { row, state, snapshot, command, relay, changes, aborted, synced, timers };
}

test('重连只中止来宾，完整名单读回前拒绝所有准入，读回后复核成员是否已被移除', async t => {
  const f = setup(t);
  const view = f.command.lifecycle;
  await f.snapshot.refresh('start');
  const grant = view.captureGuest(guest);
  const execution = view.captureExecutionGuest(guest);
  grant.assertCurrent();
  execution.assertCurrent();
  const first = view.accessStamp();
  f.relay(false);
  await setImmediate();
  assert.deepEqual(f.aborted, [[guest]]);
  assert.equal(view.accessStamp(), null);
  const pending = Promise.withResolvers<void>();
  f.state.reading = pending.promise;
  f.relay(true);
  assert.deepEqual(f.synced, ['restart', 'reconnect']);
  assert.equal(f.state.reads, 2);
  assert.equal(f.command.reconnect.open(), false);
  assert.deepEqual(view.guestAccess(guest), { denied: 'host-not-running' });
  f.row.members = [];
  pending.resolve();
  await setImmediate();
  assert.equal(f.state.reads, 3);
  assert.ok(f.command.reconnect.open());
  assert.notEqual(view.accessStamp(), first);
  assert.deepEqual(view.guestAccess(guest), { denied: 'member-not-active' });
  assert.throws(grant.assertCurrent, /expired/);
  assert.throws(execution.assertCurrent, /expired/);
});

test('暂停期间继续中止来宾，恢复后须重新读取属主名单，重试不会绕过远程授权', async t => {
  const f = setup(t);
  const view = f.command.lifecycle;
  await f.snapshot.refresh('start');
  f.state.abortFailures = 2;
  f.relay(false);
  f.state.held = true;
  f.relay(true);
  await setImmediate();
  assert.equal(f.timers.size, 1);
  const [run] = f.timers.values();
  f.timers.clear();
  run();
  await setImmediate();
  assert.deepEqual(f.aborted, [[guest], [guest], [guest]]);
  assert.equal(f.state.reads, 1);
  assert.equal(f.command.reconnect.open(), false);
  f.state.held = false;
  f.state.remote = false;
  await f.snapshot.refresh('release');
  assert.deepEqual(view.guestAccess(guest), { denied: 'remote-control-off' });
  f.state.remote = true;
  f.state.authorized = false;
  assert.deepEqual(view.guestAccess(guest), { denied: 'provider-not-remote' });
  f.state.authorized = true;
  const grant = view.captureGuest(guest);
  f.state.generation++;
  assert.throws(grant.assertCurrent);
  assert.ok('denied' in view.guestAccess(guest));
  f.command.stop();
  assert.equal(f.changes.size, 0);
  f.relay(false);
  assert.equal(f.aborted.length, 3);
  assert.equal(f.command.reconnect.open(), false);
});

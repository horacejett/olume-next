// Copyright 2026 XD Inc. Apache-2.0。适配 makecindy/cindy v0.1.206 agent/provider-share-directory.test.ts。
// 沿用目录入口、拒绝语义和跨代检查。以隔离链路端口验证发送前与交付前边界。
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import {
  CONTROLLER_CAPABILITY_PROVIDER_LOGO_KINDS_V2, DeviceLinkError, providerShareHostPeer, type InvokeResultPayload,
} from '@cindy/device-link';
import { DeviceLinkRevocationError } from '../../../packages/maker-shared/src/deviceLinkRevocation.js';
import { commitVolatileAppSession, owner, shareDirectoryFixture, until } from './test-support/share-directory-fixture.ts';

const ARGS = [{ capabilities: [CONTROLLER_CAPABILITY_PROVIDER_LOGO_KINDS_V2] }];
const UNAVAILABLE = /REMOTE_AGENT_SHARE_UNAVAILABLE/;
const SHARE_UNAVAILABLE = '[REMOTE_AGENT_SHARE_UNAVAILABLE] the shared provider is not available right now';
const ROWS = [{ shareId: 'a' }, { shareId: 'b' }];
const guard = { signal: new AbortController().signal, assertCurrent() {} };
const CLOSES = {
  'device setting': ['device', 'desk'],
  'share setting': ['share', 'a'],
} as const;
const ok = { ok: true, result: { providers: [] } } as const;

async function confirmed(t: TestContext, settingsAuthority: 'desktop' | 'host' = 'desktop',
  invoke?: Parameters<typeof shareDirectoryFixture>[3]) {
  const invoked: string[] = [];
  const f = await shareDirectoryFixture(t, settingsAuthority, undefined, async read => {
    assert.equal(read.channel, 'maker:provider:list');
    assert.deepEqual(read.args, ARGS);
    invoked.push(read.peer);
    return invoke ? invoke(read) : ok;
  });
  f.list.reply({ rows: ROWS });
  f.received.guest.start();
  await until(() => f.received.guest.state() === 'confirmed');
  f.release();
  return {
    ...f, invoked,
    read: (shareId: string) => f.directory.readCatalog(shareId, ARGS, guard),
    async refreshStillActive() {
      f.list.reply({ rows: ROWS });
      await f.received.guest.refresh('poll');
    },
  };
}

test('共享目录只接受单个能力列表，读请求带上共享主机和撤权凭据', async t => {
  const f = await confirmed(t, 'desktop', async read => {
    assert.equal(read.peer, providerShareHostPeer('a', 'desk'));
    assert.equal(read.revocationStamp, f.directory.captureShareGuestAccess('a').revocation.stamp);
    assert.deepEqual(JSON.parse(read.flightKey), ['a', 'member-a', 'desk', f.received.guest.accessEpoch('a')]);
    return ok;
  });
  for (const args of [[], [null], [{ capabilities: [1] }], [{ capabilities: [], other: true }], [...ARGS, ...ARGS]]) {
    await assert.rejects(f.directory.readCatalog('a', args, guard), { code: 'INVALID_PARAMS' });
  }
  assert.deepEqual(f.invoked, []);
  await assert.rejects(f.read('absent'), UNAVAILABLE);
  assert.deepEqual(await f.read('a'), ok);
  assert.deepEqual(f.invoked, [providerShareHostPeer('a', 'desk')]);
});

test('设置关闭后，即使列表仍为活动也不发出读取', async t => {
  for (const [label, target] of Object.entries(CLOSES)) {
    await t.test(label, async t => {
      const f = await confirmed(t);
      const old = f.directory.captureShareGuestAccess('a');
      await f.closeSetting(target);
      await f.refreshStillActive();
      assert.throws(old.assertCurrent, DeviceLinkRevocationError);
      assert.throws(() => f.directory.captureShareGuestAccess('a'), DeviceLinkRevocationError);
      await assert.rejects(f.read('a'), DeviceLinkRevocationError);
      if (label === 'share setting') assert.deepEqual(await f.read('b'), ok);
      else await assert.rejects(f.read('b'), DeviceLinkRevocationError);
      assert.deepEqual(f.invoked, label === 'share setting' ? [providerShareHostPeer('b', 'desk')] : []);
    });
  }
  await t.test('unknown evidence', async t => {
    const f = await confirmed(t);
    f.evidence.format = undefined;
    await assert.rejects(f.read('a'), DeviceLinkRevocationError);
    assert.deepEqual(f.invoked, []);
  });
  await t.test('the default Host settings authority offers no revocation evidence', async t => {
    const f = await confirmed(t, 'host');
    assert.throws(() => f.directory.captureShareGuestAccess('a'), DeviceLinkRevocationError);
    await assert.rejects(f.read('a'), DeviceLinkRevocationError);
    assert.deepEqual(f.invoked, []);
  });
  await t.test('the list pauses the share', async t => {
    const f = await confirmed(t);
    const old = f.directory.captureShareGuestAccess('a');
    f.list.reply({ rows: [{ shareId: 'a', status: 'paused' }, { shareId: 'b' }] });
    await f.received.guest.refresh('poll');
    await assert.rejects(f.read('a'), UNAVAILABLE);
    await f.refreshStillActive();
    assert.throws(old.assertCurrent, UNAVAILABLE);
    assert.deepEqual(f.invoked, []);
  });
});

test('有效拒绝使旧授权失效且不改变访问代次，短时间内只刷新一次', async t => {
  let reply: InvokeResultPayload = { ok: false, error: { code: 'ACCESS_REVOKED', message: 'share revoked' } };
  const f = await confirmed(t, 'desktop', async () => reply);
  const old = f.directory.captureShareGuestAccess('a');
  const other = f.directory.captureShareGuestAccess('b');
  const epoch = f.received.guest.accessEpoch('a');
  const refused = { ok: false, error: { code: 'IPC_ERROR', message: SHARE_UNAVAILABLE } };
  assert.deepEqual(await f.read('a'), refused);
  assert.throws(old.assertCurrent, UNAVAILABLE);
  assert.doesNotThrow(other.assertCurrent);
  assert.deepEqual([f.list.hits, f.received.guest.accessEpoch('a')], [2, epoch]);
  reply = { ok: false, error: { code: 'IPC_ERROR', message: '[REMOTE_AGENT_PROVIDER_NOT_ALLOWED] off' } };
  assert.deepEqual(await f.read('a'), refused);
  assert.deepEqual([f.list.hits, f.received.guest.accessEpoch('a')], [2, epoch]);
  reply = { ok: false, error: { code: 'IPC_ERROR', message: 'disk full' } };
  assert.deepEqual(await f.read('a'), reply);
  reply = { ok: true, result: { providers: 'none' } };
  await assert.rejects(f.read('a'), { code: 'INTERNAL' });
  reply = ok;
  assert.deepEqual(await f.read('a'), ok);
  assert.equal(f.list.hits, 2);
  assert.equal(f.directory.captureShareGuestAccess('a').refusal, 2);
});

test('普通链路失败保留错误码，已过期请求抛出的拒绝不刷新列表', async t => {
  let fail = new DeviceLinkError('LINK_NOT_OPEN', 'control link closed by peer');
  const f = await confirmed(t, 'desktop', async () => { throw fail; });
  await assert.rejects(f.read('a'), { code: 'LINK_NOT_OPEN', message: fail.message });
  assert.equal(f.list.hits, 1);
  fail = new DeviceLinkError('ACCESS_REVOKED', 'closed');
  const stale = f.read('a');
  f.holdChanged();
  await assert.rejects(stale, { code: 'ACCESS_REVOKED', message: SHARE_UNAVAILABLE });
  assert.equal(f.list.hits, 1);
  assert.equal(f.directory.captureShareGuestAccess('a').refusal, 0);
  await assert.rejects(f.read('a'), { code: 'ACCESS_REVOKED', message: SHARE_UNAVAILABLE });
  assert.equal(f.list.hits, 2);
  assert.equal(f.directory.captureShareGuestAccess('a').refusal, 1);
});

test('取消、资料锁定、账号往返或设置关闭均阻断在途交付', async t => {
  const f = await confirmed(t, 'desktop', async () => ({ ok: false, error: { code: 'REMOTE_DISABLED', message: 'disabled' } }));
  const controller = new AbortController();
  const cancelled = f.directory.readCatalog('a', ARGS, { ...guard, signal: controller.signal });
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  await assert.rejects(f.directory.readCatalog('a', ARGS, { ...guard, signal: controller.signal }), { name: 'AbortError' });
  assert.equal(f.invoked.length, 1);
  const held = f.read('a');
  f.holdChanged();
  await assert.rejects(held, { code: 'NOT_CONNECTED' });
  assert.equal(f.directory.captureShareGuestAccess('a').refusal, 0);
  const closing = f.read('a');
  f.closeSetting(['share', 'a']);
  await assert.rejects(closing, DeviceLinkRevocationError);
  const switched = f.read('b');
  commitVolatileAppSession('cloud', 'synthetic-other-owner', true);
  commitVolatileAppSession('cloud', owner, true);
  await assert.rejects(switched, { code: 'NOT_CONNECTED' });
  assert.equal(f.list.hits, 1);
});

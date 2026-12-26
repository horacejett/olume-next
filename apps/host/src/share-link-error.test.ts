// Copyright 2026 XD Inc. Apache-2.0。适配 makecindy/cindy v0.1.206 poll.test.ts 与 agentNetSharing.test.ts 的链路错误用例。
import assert from 'node:assert/strict';
import test from 'node:test';
import { DeviceLinkError, providerShareHostPeer, REMOTE_AGENT_CHANNEL, shortDeviceRef } from '@cindy/device-link';
import { BRAND_NAME } from '../../../packages/maker-shared/src/branding.ts';
import { canRetrySharedTaskRecovery, sharedTaskFailureReason, sharedTaskRecoveryFor } from '../../desktop/src/shared/sharedTaskRecovery.ts';
import { remoteAgentLinkError } from './agent/share-link-error.ts';
import type { HostShareExecutorLink } from './agent/wave4/providerShareExecutorLinkContract.ts';
import { createHostShareTaskExecutor } from './assembly/provider-share-task-executor.ts';
import { shareDirectoryFixture, until } from './test-support/share-directory-fixture.ts';

test('链路错误保留原始传输码，并向共享任务提供可识别的恢复原因', () => {
  for (const [code, displayCode, reason] of [
    ['INVOKE_TIMEOUT', 'REMOTE_AGENT_TIMEOUT', 'timeout'],
    ['TIMEOUT', 'REMOTE_AGENT_TIMEOUT', 'timeout'],
    ['BACKPRESSURE', 'REMOTE_AGENT_LINK_BUSY', 'rate'],
    ['DEVICE_UNRESPONSIVE', 'REMOTE_AGENT_UNRESPONSIVE', 'timeout'],
    ['DEVICE_OFFLINE', 'REMOTE_AGENT_OFFLINE', 'offline'],
    ['ACCESS_REVOKED', 'REMOTE_AGENT_ACCESS_DENIED', 'denied'],
    ['REMOTE_DISABLED', 'REMOTE_AGENT_ACCESS_DENIED', 'denied'],
  ] as const) {
    const error = remoteAgentLinkError({ code, message: 'detail' });
    assert.ok('code' in error && error.code === code);
    assert.equal(error.message, `[${displayCode}] [${code}] detail`);
    assert.equal(sharedTaskRecoveryFor(error.message, 'share:a'), reason);
  }
});

test('保留 IPC 内层错误、分享拒绝详情和旧版提示的本地品牌', () => {
  const ipc = remoteAgentLinkError({ code: 'IPC_ERROR', message: '[ACCESS_REVOKED] blocked' });
  assert.ok('code' in ipc && ipc.code === 'IPC_ERROR');
  assert.equal(ipc.message, '[REMOTE_AGENT_ACCESS_DENIED] [ACCESS_REVOKED] blocked');
  const serialized = remoteAgentLinkError(new Error('[DEVICE_LINK_TIMEOUT] timeout'));
  assert.equal('code' in serialized, false);
  assert.equal(serialized.message, '[REMOTE_AGENT_TIMEOUT] [DEVICE_LINK_TIMEOUT] timeout');
  const message = '[REMOTE_AGENT_SHARE_PAUSED] paused';
  for (const code of ['ACCESS_REVOKED', 'REMOTE_DISABLED']) {
    assert.equal(remoteAgentLinkError({ code, message }, 'private-target').message, message);
  }
  const old = remoteAgentLinkError({ code: 'CHANNEL_NOT_ALLOWED' });
  assert.ok('code' in old && old.code === 'REMOTE_AGENT_PEER_TOO_OLD');
  assert.ok(old.message.startsWith(`[REMOTE_AGENT_PEER_TOO_OLD] ${BRAND_NAME} `));
});

test('属主授权信息过期时保留失败阶段且不自动重试', () => {
  const message = '[SHARED_TASK_RECOVERY_authorization] [SHARED_TASK_STAGE_owner] expired';
  const error = remoteAgentLinkError({ code: 'IPC_ERROR', message });
  assert.equal(error.message, `[REMOTE_AGENT_UNAVAILABLE] ${message}`);
  assert.equal(sharedTaskFailureReason(error), 'authorization');
  assert.equal(canRetrySharedTaskRecovery(error), false);
});

test('只有明确未写出的本地链路异常保留原始 cause', () => {
  const transport = new DeviceLinkError('BACKPRESSURE', 'queue full');
  assert.equal(remoteAgentLinkError(transport).cause, undefined);
  transport.inFlight = true;
  assert.equal(remoteAgentLinkError(transport).cause, undefined);
  transport.inFlight = false;
  assert.equal(remoteAgentLinkError(transport).cause, transport);
});

test('分配被拒仅附加脱敏目标，写出前取消保留原因，两者均不授予执行权限', async t => {
  const shareId = 'private-share';
  const deviceId = 'private-owner-device';
  const f = await shareDirectoryFixture(t, 'desktop', [[shareId, deviceId]]);
  if (!f.trusted) return t.skip('无法识别临时目录身份');
  f.list.reply({ rows: [{ shareId }] });
  f.received.guest.start();
  await until(() => f.received.guest.state() === 'confirmed');
  f.release();

  const cancel = new AbortController();
  const reason = new Error('取消分配');
  let writes = 0;
  const link: HostShareExecutorLink = {
    connectionStamp: () => '1',
    async connect() { return '1'; },
    async send(target, args, options) {
      assert.equal(target.role, 'owner');
      assert.deepEqual(args, [{ op: 'allocate', sessionId: 's1', agentKind: 'claude-code', model: 'model-a' }]);
      options.beforeDispatch();
      if (options.cancelBeforeWrite === cancel.signal) cancel.abort(reason);
      options.preSend();
      writes++;
      options.onRequestWritten();
      return { ok: false, error: { code: 'DEVICE_OFFLINE', message: 'offline' } };
    },
    onPeerClosed: () => () => {},
  };
  const executor = createHostShareTaskExecutor({
    writable: () => true, shareDirectory: () => f.directory, link: () => link, sameRegion: () => true,
  });
  t.after(() => executor.dispose());
  const memberKey = `share:${shareId}`;
  const target = { shareId, memberKey, providerId: 'anthropic', agentDeviceId: memberKey };
  const handoff = (signal: AbortSignal) => executor.handoff('s1', target, () => {}, signal,
    { agentKind: 'claude-code', model: 'model-a' });
  const peer = shortDeviceRef(providerShareHostPeer(shareId, deviceId));
  assert.ok(!peer.includes(shareId) && !peer.includes(deviceId));
  await assert.rejects(handoff(new AbortController().signal), {
    code: 'DEVICE_OFFLINE',
    message: `[REMOTE_AGENT_OFFLINE] [DEVICE_OFFLINE] offline\nrequestedTarget=${peer}; channel=${REMOTE_AGENT_CHANNEL}`,
  });
  assert.equal(executor.authorization('s1', memberKey), null);
  await assert.rejects(handoff(cancel.signal), error => error === reason);
  assert.equal(writes, 1);
  assert.equal(executor.authorization('s1', memberKey), null);
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// 只连接主演练提供的回环宿主；真实发布进程执行鉴权、状态机和持久化。
function client(fetch, origin, token) {
  return async (route, body, { actor, method = body === undefined ? 'GET' : 'POST' } = {}) => {
    const response = await fetch(origin + '/v1' + route, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
        ...(actor ? { 'X-Chat-Actor': actor } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    assert.equal(response.status, 200, `${method} ${route}`);
    return response.json();
  };
}

/** 外部真人创建跨主人两步计划，在未执行时进入完整冷备。 */
export async function prepareSharedPlanRecovery({ fetch, origin, shared, secrets }) {
  const host = client(fetch, origin, shared.host.accessToken);
  const guest = client(fetch, origin, shared.guest.accessToken);
  const guestId = (await guest('/me')).actor.id;
  async function bot(api, device) {
    const created = await api('/actors', { operationId: randomUUID(), kind: 'bot',
      externalId: randomUUID(), name: '合成分工伙伴' });
    await api(`/actors/${created.id}`, { homeDeviceId: device, expectedHomeDeviceId: null }, { method: 'PATCH' });
    return created.id;
  }
  const hostBot = await bot(host, 'shared-host');
  const guestBot = await bot(guest, 'shared-guest');
  const room = await host('/conversations', { operationId: randomUUID(), kind: 'group',
    name: '合成跨主人分工', participants: [hostBot] });
  const invitation = await host(`/conversations/${room.id}/invite-links`, { operationId: randomUUID() });
  secrets.push(invitation.token);
  await guest('/invite-links/accept', { operationId: randomUUID(), token: invitation.token });
  await guest(`/conversations/${room.id}/members`, { operationId: randomUUID(), actorId: guestBot, action: 'invite' });
  const source = await guest(`/conversations/${room.id}/messages`, { operationId: randomUUID(),
    content: [{ type: 'text', text: '合成分工请求' }], mentions: [hostBot, guestBot], deferExecution: true });
  const plan = await guest(`/conversations/${room.id}/plans`, { operationId: randomUUID(),
    sourceMessageId: source.id, organizerId: hostBot, request: '合成分工请求',
    steps: [{ botId: hostBot, task: '合成交流步骤' }, { botId: guestBot, task: '合成本人步骤' }] });
  assert.equal(plan.creator_id, guestId);
  assert.equal(plan.requesterAuthorization, undefined);
  assert.ok(plan.steps.every(step => step.authorization === undefined));
  await guest(`/conversations/${room.id}/plans/${plan.id}`, {
    operationId: randomUUID(), action: 'start', expectedRevision: plan.revision,
  });
  return { roomId: room.id, planId: plan.id, hostBot, guestBot, guestId };
}

/** 冷恢复后重新登录，旧计划仍按chat→owner分离，不能把访客提升为宿主。 */
export async function verifySharedPlanRecovery({ saved, fetch, origin, login, ownerPassword, guestPassword }) {
  const hostTokens = await login('password', ownerPassword, 'shared-host');
  const guestTokens = await login('password', guestPassword, 'shared-guest', { username: 'synthetic.shared' });
  const host = client(fetch, origin, hostTokens.accessToken);
  const guest = client(fetch, origin, guestTokens.accessToken);
  const route = `/conversations/${saved.roomId}`;
  const read = async () => (await guest(`${route}/plans?ids=${saved.planId}`))[0];
  assert.equal((await read()).creator_id, saved.guestId);
  async function execute(api, botId, mode, position) {
    const { execution } = await api('/executions/claim', { operationId: randomUUID(),
      executorId: 'release-shared-plan', accessPolicyVersion: 1, planVersion: 1 }, { actor: botId });
    assert.ok(execution, '冷恢复后的计划步骤可领取');
    assert.equal(execution.plan_id, saved.planId);
    assert.equal(execution.plan_step, position);
    assert.equal(execution.requester_id, saved.guestId);
    assert.equal(execution.access_mode, mode);
    assert.equal(execution.requesterAuthorization, undefined);
    await api(`${route}/executions/${execution.id}`, { operationId: randomUUID(),
      executorId: 'release-shared-plan', epoch: execution.epoch, action: 'complete',
      content: [{ type: 'text', text: '合成步骤交付，无模型调用' }] }, { actor: botId });
  }
  await execute(host, saved.hostBot, 'chat', 0);
  const waiting = await read();
  assert.equal(waiting.status, 'waiting');
  await guest(`${route}/plans/${saved.planId}`, { operationId: randomUUID(),
    action: 'continue', expectedRevision: waiting.revision });
  await execute(guest, saved.guestBot, 'owner', 1);
  assert.equal((await read()).status, 'done');
}

import assert from 'node:assert/strict';

const base = '/api/device-link/shared-tasks';
async function ok(response) {
  assert.equal(response.status, 200);
  return response.json();
}

/** 使用真正发布进程的双账户和媒体入口，返回仅供本次冷恢复验收的上下文。 */
export async function prepareSharedTaskRecovery({ request, login, deviceSocket, fetch, ownerPassword, guestPassword, secrets }) {
  const host = await login('password', ownerPassword, 'shared-host');
  const guest = await login('password', guestPassword, 'shared-guest', { username: 'synthetic.shared' });
  assert.notEqual(host.membership.id, guest.membership.id);
  await deviceSocket(host.accessToken, { remoteControlEnabled: false, capabilities: ['shared-task-v2'] });
  const task = await ok(await request(base, host.accessToken, { sessionId: 'release-shared-task', title: '合成共享任务' }));
  const invited = await ok(await request(`${base}/${task.sharedTaskId}/invites`, host.accessToken, {}));
  secrets.push(invited.invitation);
  const joined = await ok(await request(`${base}/join`, guest.accessToken, { invitation: invited.invitation, displayName: '合成访客' }));
  assert.equal(joined.status, 'joined');
  const detail = await ok(await request(`${base}/${task.sharedTaskId}`, guest.accessToken));
  assert.equal(detail.ownerAccountId, host.membership.id);
  assert.equal(detail.guests[0].accountId, guest.membership.id);
  const bytes = Buffer.from('SYNTHETIC shared task attachment');
  const put = await ok(await request('/api/device-link/media/presign-put', guest.accessToken, {
    sharedTaskId: task.sharedTaskId, size: bytes.length, ext: 'txt', contentType: 'text/plain',
  }));
  assert.equal((await fetch(put.putUrl, { method: 'PUT', body: bytes })).status, 200);
  const get = await ok(await request('/api/device-link/media/presign-get', host.accessToken, { key: put.key }));
  assert.deepEqual(Buffer.from(await (await fetch(get.getUrl)).arrayBuffer()), bytes);
  return { taskId: task.sharedTaskId, invitation: invited.invitation, key: put.key, getUrl: get.getUrl, host, guest };
}

/** 冷恢复撤销登录会话，不能把归档中的任务或旧邀请当成新的授权。 */
export async function verifySharedTaskRecovery({ saved, request, login, fetch, ownerPassword, guestPassword }) {
  assert.equal((await request(base, saved.host.accessToken)).status, 401);
  assert.equal((await request(base, saved.guest.accessToken)).status, 401);
  const host = await login('password', ownerPassword, 'shared-host-restored');
  const guest = await login('password', guestPassword, 'shared-guest-restored', { username: 'synthetic.shared' });
  const closed = await ok(await request(`${base}/${saved.taskId}`, host.accessToken));
  assert.equal(closed.status, 'closed');
  assert.equal(closed.ownerAccountId, saved.host.membership.id);
  assert.equal((await request(`${base}/${saved.taskId}`, guest.accessToken)).status, 404);
  assert.equal((await request(`${base}/join`, guest.accessToken, { invitation: saved.invitation, displayName: '合成访客' })).status, 404);
  assert.equal((await request('/api/device-link/media/presign-get', host.accessToken, { key: saved.key })).status, 404);
  assert.equal((await fetch(saved.getUrl)).status, 403);
}

/** 仅针对候选发起，升级时旧版先按原合同创建无来源的任务。 */
export async function prepareDeviceContinuity({ request, fetch, origin, login, deviceSocket, ownerPassword }) {
  const endpoint = '/api/device-link/plugin-automation-host';
  const key = 'public/cindy-contacts';
  const runId = 'synthetic-release-run';
  const deviceId = 'synthetic-automation-host';
  async function register() {
    const { accessToken } = await login('password', ownerPassword, deviceId);
    await deviceSocket(accessToken, { remoteControlEnabled: false, capabilities: ['shared-task-v2'] });
    return accessToken;
  }
  const select = (token, revision) => fetch(origin + endpoint, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, revision, useThisDevice: true }),
  });
  const read = token => request(endpoint + '?key=' + encodeURIComponent(key), token);
  const run = async (token, action) => ok(await request(endpoint + '/run', token, { key, action, runId }));
  const before = await register();
  const { sharedTaskId } = await ok(await request(base, before, {
    sessionId: 'synthetic-with-source', title: '带来源的合成任务', sessionSource: 'desktop',
  }));
  const detail = async token => ok(await request(`${base}/${sharedTaskId}`, token));
  assert.equal((await detail(before)).sessionSource, 'desktop');
  const choice = await ok(await select(before, 0));
  assert.equal(choice.deviceId, deviceId);
  assert.equal(choice.revision, 1);
  assert.equal(choice.isPrimary, true);
  assert.deepEqual(await run(before, 'acquire'), { granted: true, validForMs: 30_000 });

  return async function verifyAfterRestore() {
    assert.equal((await read(before)).status, 401);
    const current = await register();
    const closed = await detail(current);
    assert.equal(closed.status, 'closed');
    assert.equal(closed.sessionSource, 'desktop');
    // 仍是同一台电脑，恢复已撤销原登录。保留选机版本，旧主机授权与续租均不得继承。
    assert.deepEqual(await ok(await read(current)), {
      revision: 1, selected: false, isPrimary: false, deviceId: null, deviceName: null,
    });
    assert.equal((await select(current, 0)).status, 409);
    assert.deepEqual(await run(current, 'renew'), { granted: false, validForMs: 0 });
    const selected = await ok(await select(current, 1));
    assert.equal(selected.revision, 2);
    assert.equal(selected.isPrimary, true);
    assert.deepEqual(await run(current, 'renew'), { granted: false, validForMs: 0 });
  };
}

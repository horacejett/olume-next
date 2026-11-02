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

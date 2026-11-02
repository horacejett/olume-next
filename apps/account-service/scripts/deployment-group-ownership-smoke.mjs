import assert from 'node:assert/strict';

async function ok(response) {
  assert.equal(response.status, 200);
  return response.json();
}

/** 在实际发布宿主交接给另一合成账户，并让原数据宿主离群。 */
export async function prepareOwnershipRecovery({ request, shared, botId, secrets }) {
  const ownerToken = shared.host.accessToken;
  const guestToken = shared.guest.accessToken;
  const former = (await ok(await request('/v1/me', ownerToken))).actor.id;
  const successor = (await ok(await request('/v1/me', guestToken))).actor.id;
  const room = await ok(await request('/v1/conversations', ownerToken, {
    operationId: 'release-ownership-group', kind: 'group', name: '合成群交接', participants: [botId],
  }));
  const invitation = await ok(await request(`/v1/conversations/${room.id}/invite-links`, ownerToken, {
    operationId: 'release-ownership-invite',
  }));
  secrets.push(invitation.token);
  await ok(await request('/v1/invite-links/accept', guestToken, {
    operationId: 'release-ownership-join', token: invitation.token,
  }));
  const externalBot = await ok(await request('/v1/actors', guestToken, {
    operationId: 'release-external-bot', kind: 'bot', externalId: 'release-external-bot', name: '合成来宾伙伴',
  }));
  await ok(await request(`/v1/conversations/${room.id}/members`, guestToken, {
    operationId: 'release-external-bot-invite', actorId: externalBot.id, action: 'invite',
  }));
  const members = await ok(await request(`/v1/conversations/${room.id}/members`, ownerToken));
  const externalMember = members.find(member => member.id === externalBot.id);
  assert.equal(externalMember.ownerActorId, successor);
  assert.equal(externalMember.guestAccess, 'chat');
  assert.equal((await request(`/v1/conversations/${room.id}/bot-access`, ownerToken, {
    operationId: 'release-external-forged-grant', actorId: externalBot.id, access: 'tools', expectedRevision: externalMember.accessRevision,
  })).status, 403);
  await ok(await request(`/v1/conversations/${room.id}/bot-access`, guestToken, {
    operationId: 'release-external-owner-grant', actorId: externalBot.id, access: 'tools', expectedRevision: externalMember.accessRevision,
  }));
  await ok(await request(`/v1/conversations/${room.id}/transfer`, ownerToken, {
    operationId: 'release-ownership-transfer', actorId: successor,
  }));
  await ok(await request(`/v1/conversations/${room.id}/members`, ownerToken, {
    operationId: 'release-ownership-leave', actorId: former, action: 'leave',
  }));
  assert.equal((await request(`/v1/conversations/${room.id}/snapshot`, ownerToken)).status, 403);
  assert.equal((await request('/v1/invite-links/preview', guestToken, { token: invitation.token })).status, 409);
  const changes = await ok(await request(`/v1/changes?scope=actor:${successor}&after=0&limit=1`, guestToken));
  assert.equal(typeof changes.head, 'string');
  assert.ok(BigInt(changes.head) >= BigInt(changes.cursor));
  return { roomId: room.id, former, successor, botId, externalBotId: externalBot.id, invitation: invitation.token };
}

/** 完整冷恢复保留新群主/离群撤权，新主仍能通过原入口解散。 */
export async function verifyOwnershipRecovery({ saved, request, login, ownerPassword, guestPassword }) {
  const former = await login('password', ownerPassword, 'ownership-former-restored');
  const successor = await login('password', guestPassword, 'ownership-successor-restored', { username: 'synthetic.shared' });
  assert.equal((await request(`/v1/conversations/${saved.roomId}/snapshot`, former.accessToken)).status, 403);
  const snapshot = await ok(await request(`/v1/conversations/${saved.roomId}/snapshot`, successor.accessToken));
  assert.equal(snapshot.members.find(member => member.id === saved.successor).role, 'owner');
  assert.equal(snapshot.members.find(member => member.id === saved.former).state, 'left');
  assert.equal(snapshot.members.find(member => member.id === saved.botId).state, 'left');
  const members = await ok(await request(`/v1/conversations/${saved.roomId}/members`, successor.accessToken));
  assert.equal(members.find(member => member.id === saved.externalBotId).state, 'joined');
  assert.equal(members.find(member => member.id === saved.externalBotId).ownerActorId, saved.successor);
  assert.equal(members.find(member => member.id === saved.externalBotId).guestAccess, 'tools');
  assert.equal((await request('/v1/invite-links/preview', successor.accessToken, { token: saved.invitation })).status, 409);
  await ok(await request(`/v1/conversations/${saved.roomId}/dissolve`, successor.accessToken, {
    operationId: 'release-successor-dissolve', expectedRevision: snapshot.room.revision,
  }));
  const dissolved = await ok(await request(`/v1/conversations/${saved.roomId}/snapshot`, successor.accessToken));
  assert.equal(dissolved.room.dissolved_by, saved.successor);
}

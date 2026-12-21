import { expect, it } from 'vitest';
import { createProviderShareService } from '@cindy/device-link-sharing/provider-shares';
import { createSharingRepositories, emptySharingState } from '@cindy/device-link-sharing/repositories';

const host = { accountId: 'owner', deviceId: 'host' };
const guest = { accountId: 'guest', deviceId: 'visitor' };

async function fixture(directJoin?: unknown) {
  const state = emptySharingState();
  const { providers } = createSharingRepositories({ read: () => state, transaction: work => work(state) }, 'network');
  let now = Date.UTC(2026, 11, 1);
  const service = createProviderShareService(providers, {
    now: () => now,
    hostCapability: 'share',
    hostStatus: async () => ({ online: true, capabilities: ['share'] }),
    identityCards: {
      verify: async (_, { subject }) => ({ displayName: subject, avatarUrl: null, region: 'cn' }),
      inspect: async () => { throw new Error('Unexpected cross-region lookup'); },
    },
  });
  const link = await service.createLink(host, {
    providerId: 'fixture', providerLabel: 'Fixture', deviceName: 'Host', identityCard: 'card', directJoin,
  });
  return { service, link, state, now, advance: (ms: number) => { now += ms; } };
}

it('keeps previously issued links pending until the sharing host approves', async () => {
  const { service, link, state } = await fixture();
  // 旧版签发的链接只记录五分钟有效期，没有直加授权。
  expect(state.links[0]).not.toHaveProperty('directJoin');
  const request = await service.createRequest(guest, link.invitation, 'card');
  expect(request.status).toBe('pending');
  await expect(service.createRequest(guest, link.invitation, 'card')).resolves.toEqual(request);
  await expect(service.listReceived(guest)).resolves.toEqual([]);
  const [owned] = await service.listOwner(host);
  expect(owned.members).toEqual([]);
  expect(owned.requests).toMatchObject([{ requestId: request.requestId, pairingCode: request.pairingCode }]);
  await expect(service.approve(guest, request.requestId)).rejects.toThrow();
  const approved = await service.approve(host, request.requestId);
  await expect(service.listReceived(guest)).resolves.toMatchObject([approved]);
  await expect(service.createRequest(guest, link.invitation, 'card')).rejects.toMatchObject({ code: 'PROVIDER_SHARE_ALREADY_MEMBER' });
});

it('retains the original expiry for an unused approval link', async () => {
  const { service, link, advance } = await fixture();
  advance(5 * 60_000);
  await expect(service.createRequest(guest, link.invitation, 'card')).rejects.toMatchObject({ code: 'PROVIDER_SHARE_LINK_EXPIRED' });
  await expect(service.listReceived(guest)).resolves.toEqual([]);
});

it('accepts only explicit boolean opt-in and returns the direct mode to both participants', async () => {
  await expect(fixture('true')).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  const { service, link, now } = await fixture(true);
  expect(link).toMatchObject({ directJoin: true, expiresAt: new Date(now + 24 * 60 * 60_000).toISOString() });
  await expect(service.preview(guest, link.invitation)).resolves.toMatchObject({ directJoin: true });
  await expect(service.listOwner(host)).resolves.toMatchObject([{ links: [{ directJoin: true }] }]);
  const joined = await service.createRequest(guest, link.invitation, 'card');
  expect(joined.status).toBe('approved');
  await expect(service.createRequest(guest, link.invitation, 'card')).resolves.toEqual(joined);
  await expect(service.listOwner(host)).resolves.toMatchObject([{ links: [], requests: [], members: [{ memberId: joined.memberId }] }]);
});

it('expires a direct invitation at the same instant in preview, owner list and acceptance', async () => {
  const { service, link, advance } = await fixture(true);
  advance(24 * 60 * 60_000 - 1);
  await expect(service.preview(guest, link.invitation)).resolves.toMatchObject({ state: 'unused' });
  advance(1);
  await expect(service.preview(guest, link.invitation)).resolves.toMatchObject({ state: 'expired' });
  await expect(service.listOwner(host)).resolves.toMatchObject([{ links: [] }]);
  await expect(service.createRequest(guest, link.invitation, 'card')).rejects.toMatchObject({ code: 'PROVIDER_SHARE_LINK_EXPIRED' });
  await expect(service.listReceived(guest)).resolves.toEqual([]);
});

it.each([false, true])('allows only the issuing device to withdraw an unused link (direct %s)', async direct => {
  const { service, link } = await fixture(direct);
  await expect(service.revokeLink({ ...host, deviceId: 'other' }, link.linkId)).rejects.toMatchObject({ code: 'PROVIDER_SHARE_NOT_HOST_DEVICE' });
  await expect(service.preview(guest, link.invitation)).resolves.toMatchObject({ state: 'unused' });
  const revoked = await service.revokeLink(host, link.linkId);
  await expect(service.revokeLink(host, link.linkId)).resolves.toEqual(revoked);
  await expect(service.preview(guest, link.invitation)).resolves.toMatchObject({ state: 'used' });
  await expect(service.createRequest(guest, link.invitation, 'card')).rejects.toMatchObject({ code: 'PROVIDER_SHARE_LINK_USED' });
  await expect(service.listOwner(host)).resolves.toMatchObject([{ links: [], requests: [], members: [] }]);
});

it('does not reinstate a removed member when a delayed direct join is retried', async () => {
  const { service, link } = await fixture(true);
  const joined = await service.createRequest(guest, link.invitation, 'card');
  expect(joined.memberId).toBeTruthy();
  await service.setMemberStatus(host, joined.memberId!, 'remove');
  await expect(service.createRequest(guest, link.invitation, 'card')).rejects.toMatchObject({ code: 'PROVIDER_SHARE_LINK_USED' });
  await expect(service.listReceived(guest)).resolves.toEqual([]);
});

import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, assert, expect, it, vi } from 'vitest';
import { createPrivateNetwork, generateIdentity, createJoinRequest, approveJoin, startAgentNetRelay } from '@cindy/agent-net-relay';
import { AgentNetClient, openEncryptedMedia, submitJoin } from '@cindy/agent-net-relay/client';
import { parseAgentNetMediaKey } from '@cindy/agent-net-protocol';
import { DL_MEDIA_FETCH_CHANNEL, FILE_INLINE_MAX_BYTES } from '@cindy/device-link';
import { runInvoke } from '../dispatch.js';
import { removeSession, writeBuffer } from '../../imageCacheStore.js';
import { installAgentNetMediaRouting } from '../agentNetMedia.js';
import { installAgentNetMediaBackend } from '../agentNetMediaRouting.js';
import * as endpoints from '../../clientEndpointsService.js';
import * as appSession from '../../appSessionState.js';
import * as runtime from '../agentNetRuntime.js';
import * as relayRouting from '../selfHostedRelayRouting.js';

vi.mock('../settings-store', () => ({
  readDeviceLinkSettings: () => ({
    remoteControlEnabled: true, revokedControllers: [],
  }),
}));

afterEach(() => {
  installAgentNetMediaBackend(null);
  vi.restoreAllMocks();
});

it('encrypts an uncached media fetch for each requesting member and reuses only its own upload', async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'olume-dispatch-media-'));
  const sessionId = randomUUID();
  const { root, identity, bootstrap } = createPrivateNetwork('Media test');
  const relay = await startAgentNetRelay({ dataDir, bootstrap, port: 0, udpPort: 0 });
  try {
    const host = new AgentNetClient(relay.url, identity, bootstrap.ownerCertificate, bootstrap.rootPublicKey);
    async function joinMember(deviceId: string) {
      const member = generateIdentity(deviceId);
      const { joinCode } = await host.request<{ joinCode: string }>('POST', '/join-codes');
      const secret = randomBytes(32).toString('base64url');
      const request = createJoinRequest(member, bootstrap.networkId, joinCode, deviceId, secret);
      await submitJoin(relay.url, request);
      const certificate = approveJoin(root, request, secret, bootstrap.ownerCertificate.subject);
      await host.request('POST', '/join-requests/' + request.requestId + '/approve', { certificate });
      return new AgentNetClient(relay.url, member, certificate, bootstrap.rootPublicKey);
    }
    const phone = await joinMember('phone');
    const laptop = await joinMember('laptop');
    const members = [phone, laptop];
    // 只配置本地测试中继，保留实际账户能力检查。
    vi.spyOn(endpoints, 'getClientEndpoint').mockReturnValue('');
    const session = vi.spyOn(appSession, 'getActiveAppSession')
      .mockReturnValue({ mode: 'local', generation: 0, dataOwnerId: null });
    const slot = randomUUID();
    vi.spyOn(relayRouting, 'activeSelfHostedRelay').mockReturnValue({
      relayId: slot, name: bootstrap.name, baseUrl: relay.url, role: 'owner', credential: '',
      deviceId: identity.deviceId, ownerPublicKey: bootstrap.rootPublicKey, signingSeed: '',
    });
    vi.spyOn(runtime, 'agentNetMediaTarget').mockImplementation(peer => {
      const member = members.find(client => client.identity.deviceId === peer);
      return member ? { api: host, recipient: peer, transportKey: member.identity.transportKey, slot } : null;
    });
    installAgentNetMediaRouting();

    const bytes = randomBytes(FILE_INLINE_MAX_BYTES + 1);
    const { url } = await writeBuffer({ sessionId, buffer: bytes, mimeType: 'image/png' });
    const fetchMedia = (peer: string) => runInvoke(peer, { channel: DL_MEDIA_FETCH_CHANNEL, args: [{ url }] });
    expect(await fetchMedia('phone')).toMatchObject({ ok: false, error: { code: 'MEDIA_FETCH_FAILED', message: expect.stringContaining('PERMISSION_DENIED') } });
    session.mockReturnValue({ mode: 'cloud', generation: 1, dataOwnerId: 'owner' });
    const prepared = await runInvoke('phone', {
      channel: DL_MEDIA_FETCH_CHANNEL, args: [{ url, prepareOnly: true, metadataOnly: true, mediaStart: 'image' }],
    });
    assert(prepared.ok, JSON.stringify(prepared));
    expect(prepared.result).toMatchObject({ inlineBase64: bytes.toString('base64'), ossKey: '' });
    const keys = await Promise.all(members.map(async (member, index) => {
      const reply = await fetchMedia(member.identity.deviceId);
      assert(reply.ok, JSON.stringify(reply));
      expect(reply.result).toMatchObject({ mimeType: 'image/png', size: bytes.length });
      const key = (reply.result as { ossKey: string }).ossKey;
      const reference = parseAgentNetMediaKey(key)!;
      const stored = await readFile(path.join(dataDir, 'media', reference.id));
      expect(stored.includes(bytes)).toBe(false);
      const response = await openEncryptedMedia(member, reference.id, reference.headerSha256, undefined, reference.contentType);
      expect(Buffer.from(await response.arrayBuffer()).equals(bytes)).toBe(true);
      const other = members[1 - index];
      await expect(openEncryptedMedia(other, reference.id, reference.headerSha256, undefined, reference.contentType)).rejects.toThrow();
      return key;
    }));
    expect(keys[0]).not.toBe(keys[1]);
    for (const [index, member] of members.entries()) {
      expect(await fetchMedia(member.identity.deviceId)).toMatchObject({ ok: true, result: { ossKey: keys[index] } });
    }
    expect(await fetchMedia('unroutable')).toMatchObject({
      ok: false, error: { code: 'MEDIA_FETCH_FAILED', message: 'AGENT_NET_ENCRYPTED_MEDIA_TARGET_REQUIRED' },
    });
  } finally {
    await relay.close();
    await removeSession(sessionId);
    await rm(dataDir, { recursive: true, force: true });
  }
});

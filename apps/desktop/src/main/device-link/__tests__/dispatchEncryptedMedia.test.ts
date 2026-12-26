import { randomBytes, randomUUID } from 'node:crypto';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, assert, expect, it, vi } from 'vitest';
import { createPrivateNetwork, generateIdentity, createJoinRequest, approveJoin, startAgentNetRelay } from '@cindy/agent-net-relay';
import { AgentNetClient, openEncryptedMedia, submitJoin } from '@cindy/agent-net-relay/client';
import { MAX_MEDIA_BINARY_CHUNK_BYTES, parseAgentNetMediaKey } from '@cindy/agent-net-protocol';
import { DL_MEDIA_FETCH_CHANNEL, FILE_INLINE_MAX_BYTES } from '@cindy/device-link';
import { purgeRevokedController, runInvoke } from '../dispatch.js';
import { removeSession, writeBuffer } from '../../imageCacheStore.js';
import { installAgentNetMediaRouting } from '../agentNetMedia.js';
import { installAgentNetMediaBackend } from '../agentNetMediaRouting.js';
import * as endpoints from '../../clientEndpointsService.js';
import * as appSession from '../../appSessionState.js';
import * as sharing from '../agentNetSharing.js';
import * as runtime from '../agentNetRuntime.js';
import * as relayRouting from '../selfHostedRelayRouting.js';

const settings = vi.hoisted(() => ({
  remoteControlEnabled: true, revokedControllers: [] as string[],
  controllerRevocationVersions: { phone: 0 }, remoteControlRevocationVersion: 0,
}));
vi.mock('../settings-store', () => ({ readDeviceLinkSettings: () => settings }));

afterEach(() => {
  installAgentNetMediaBackend(null);
  vi.restoreAllMocks();
});

async function withMediaRelay(test: (fixture: {
  dataDir: string;
  sessionId: string;
  members: AgentNetClient[];
  login(): void;
}) => Promise<void>) {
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

    // 两台本地成员之间无分享授权，避免回收时访问正式账号的分享保险库。
    vi.spyOn(sharing, 'agentNetSharingMediaClient').mockReturnValue(null);
    vi.spyOn(runtime, 'agentNetClientForMediaSlot').mockImplementation((id, network) =>
      id === slot && network === bootstrap.networkId ? host : null);
    await test({
      dataDir, sessionId, members,
      login: () => session.mockReturnValue({ mode: 'cloud', generation: 1, dataOwnerId: 'owner' }),
    });
  } finally {
    await relay.close();
    await removeSession(sessionId);
    await rm(dataDir, { recursive: true, force: true });
  }
}

it('encrypts an uncached media fetch for each requesting member and reuses only its own upload', () =>
  withMediaRelay(async ({ dataDir, sessionId, members, login }) => {
    const bytes = randomBytes(FILE_INLINE_MAX_BYTES + 1);
    const { url } = await writeBuffer({ sessionId, buffer: bytes, mimeType: 'image/png' });
    const fetchMedia = (peer: string) => runInvoke(peer, { channel: DL_MEDIA_FETCH_CHANNEL, args: [{ url }] });
    expect(await fetchMedia('phone')).toMatchObject({ ok: false, error: { code: 'MEDIA_FETCH_FAILED', message: expect.stringContaining('PERMISSION_DENIED') } });
    login();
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
  }));

it('exports the requested version once and retires jobs after device or global revocation', () =>
  withMediaRelay(async ({ dataDir, members: [phone, laptop], login }) => {
    login();
    // 大于一次中继二进制分段，实测跨段加密与回收。
    const bytes = randomBytes(MAX_MEDIA_BINARY_CHUNK_BYTES + 7);
    const file = path.join(dataDir, 'export.pdf');
    await writeFile(file, bytes);
    const url = 'xdt-file://open?path=' + encodeURIComponent(file);
    const invoke = (arg: unknown, peer = 'phone') => runInvoke(peer, { channel: DL_MEDIA_FETCH_CHANNEL, args: [arg] });
    const prepared = await invoke({ url, prepareOnly: true, metadataOnly: true });
    assert(prepared.ok, JSON.stringify(prepared));
    expect(prepared.result).toMatchObject({ supportsFileExport: true, size: bytes.length, mimeType: 'application/pdf' });
    const { version } = prepared.result as { version: string };
    async function start(recipient = 'phone') {
      const job = await invoke({ url, fileExport: { action: 'start', version } }, recipient);
      assert(job.ok, JSON.stringify(job));
      const { transferId } = job.result as { transferId: string };
      expect(transferId).toBeTruthy();
      return (action = 'status', peer = recipient) => invoke({ fileExport: { action, transferId } }, peer);
    }
    const control = await start();
    await expect(control('cancel', 'laptop')).resolves.toMatchObject({ ok: false, error: { message: 'FILE_EXPORT_UNAVAILABLE' } });
    const ready = await control();
    assert(ready.ok, JSON.stringify(ready));
    expect(ready.result).toMatchObject({ size: bytes.length, version });
    const { ossKey } = ready.result as { ossKey: string };
    const reference = parseAgentNetMediaKey(ossKey)!;
    const open = (member: AgentNetClient) => openEncryptedMedia(member, reference.id, reference.headerSha256, undefined, reference.contentType);
    await expect(open(laptop)).rejects.toThrow();
    const response = await open(phone);
    expect(Buffer.from(await response.arrayBuffer()).equals(bytes)).toBe(true);
    await expect(control('accept')).resolves.toMatchObject({ ok: true });
    await expect(control()).resolves.toMatchObject({ ok: false, error: { message: 'FILE_EXPORT_UNAVAILABLE' } });

    for (const change of ['device', 'global', 'immediate']) {
      const stale = await start();
      const uploaded = await stale();
      assert(uploaded.ok, JSON.stringify(uploaded));
      const key = parseAgentNetMediaKey((uploaded.result as { ossKey: string }).ossKey)!;
      // 前两种情况模拟两次轮询之间完成撤销与恢复。最后一种走本机撤权入口。
      if (change === 'device') settings.controllerRevocationVersions.phone++;
      if (change === 'global') settings.remoteControlRevocationVersion++;
      if (change === 'immediate') {
        const unaffected = await start('laptop');
        purgeRevokedController('phone');
        await expect(unaffected()).resolves.toMatchObject({ ok: true, result: { size: bytes.length, version } });
        await expect(unaffected('accept')).resolves.toMatchObject({ ok: true });
      }
      const message = change === 'immediate' ? 'FILE_EXPORT_UNAVAILABLE' : 'ACCESS_REVOKED';
      await expect(stale('accept')).resolves.toMatchObject({ ok: false, error: { message } });
      await expect(stale()).resolves.toMatchObject({ ok: false, error: { message: 'FILE_EXPORT_UNAVAILABLE' } });
      await vi.waitFor(async () => {
        await expect(access(path.join(dataDir, 'media', key.id))).rejects.toMatchObject({ code: 'ENOENT' });
      });
    }
  }));

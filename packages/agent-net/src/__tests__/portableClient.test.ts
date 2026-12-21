import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { expect, it, vi } from 'vitest';
import { createPrivateNetwork, generateIdentity, signature, verifyCertificate } from './localCertificates.js';
import { requestPayload, type DelegationRequest, type MemberAuthorization } from '@cindy/agent-net-protocol';
import { PortableAgentNetClient, type BinarySocket } from '../portableClient.js';

it('sends the App label in portable presence and accepts additive directory metadata', async () => {
  const identity = generateIdentity('app-controller'), { bootstrap } = createPrivateNetwork('App metadata', identity);
  let receive: BinarySocket['onmessage'] = null, ready!: () => void;
  const listening = new Promise<void>(resolve => { ready = resolve; });
  const send = vi.fn();
  const ws: BinarySocket = { readyState: 1, bufferedAmount: 0, binaryType: '', onerror: null, onclose: null,
    get onmessage() { return receive; }, set onmessage(callback) { receive = callback; ready(); }, send, close() {} };
  const api = new PortableAgentNetClient('https://relay.example.test', { identity,
    sign: async text => signature(identity.signingPrivateKey, text), random: async () => Buffer.alloc(32, 17).toString('base64url') },
    bootstrap.ownerCertificate, bootstrap.rootPublicKey, { verifyCertificate, assertCurrent() {},
      sha256: value => createHash('sha256').update(value).digest('base64url'), createWebSocket: () => ws });
  const connected = api.connect();
  await listening;
  ws.onmessage!({ data: JSON.stringify({ type: 'hello', deviceId: identity.deviceId, protocolVersion: 2,
    devices: [{ certificate: bootstrap.ownerCertificate, name: 'Phone', app: 'olume', online: true, remoteControlEnabled: false, capabilities: [] }], delegations: [] }) });
  const uplink = await connected;
  try {
    uplink.presence(false, [], { platform: 'ios', app: 'olume' });
    expect(JSON.parse(send.mock.calls.at(-1)![0] as string)).toMatchObject({ type: 'presence', app: 'olume', platform: 'ios' });
    expect(uplink.devices[0].app).toBe('olume');
  } finally { uplink.close(); }
});

it('accepts >128 up to 512 delegationRequests in the portable client and rejects >512', async () => {
  const identity = generateIdentity('host-owner'), { bootstrap } = createPrivateNetwork('Delegation batch', identity);
  const now = Date.now();
  const makeRequest = (i: number): DelegationRequest => {
    const key = (tag: number) => {
      const buf = Buffer.alloc(32, tag);
      buf.writeUInt32BE(i + 1, 0);
      return buf.toString('base64url');
    };
    return {
      id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      kind: 'provider-share',
      resourceId: 'share-1',
      networkId: bootstrap.ownerCertificate.networkId,
      hostDeviceId: identity.deviceId,
      guestDeviceId: 'guest-' + i,
      guestSigningKey: key(11),
      guestTransportKey: key(22),
      scope: { memberId: 'member-' + i, guestSubject: 'guest-account', memberVersion: 1 },
      requestedAt: now,
      expiresAt: now + 60_000,
    };
  };
  const batch200 = Array.from({ length: 200 }, (_, i) => makeRequest(i));
  const batch513 = Array.from({ length: 513 }, (_, i) => makeRequest(i));
  const devices = [{ certificate: bootstrap.ownerCertificate, name: 'Host', online: true, remoteControlEnabled: false, capabilities: [] }];

  const portable = new PortableAgentNetClient('https://relay.example.test', { identity,
    sign: async text => signature(identity.signingPrivateKey, text), random: async () => Buffer.alloc(32, 19).toString('base64url') },
    bootstrap.ownerCertificate, bootstrap.rootPublicKey, { verifyCertificate, assertCurrent() {},
      sha256: value => createHash('sha256').update(value).digest('base64url'),
      createWebSocket() { throw new Error('unused'); } });
  expect(portable.trustedDirectory(devices, [], batch200)).toBe(true);
  expect(portable.trustedDirectory(devices, [], batch513)).toBe(false);

  const other = createPrivateNetwork('Other root', identity);
  const changedSubject = { ...bootstrap.ownerCertificate, subject: 'someone-else' };
  const forgedRole = { ...bootstrap.ownerCertificate, role: 'member' as const };
  for (const certificate of [other.bootstrap.ownerCertificate, changedSubject, forgedRole]) {
    expect(portable.trustedDirectory([{ ...devices[0], certificate }], [])).toBe(false);
  }
});

it('通过本机 HTTP 验证设备目录请求签名，拒绝更换根密钥和篡改后的目录', async () => {
  const identity = generateIdentity('desktop');
  const { bootstrap } = createPrivateNetwork('Local directory', identity);
  const { rootPublicKey, ownerCertificate } = bootstrap;
  const devices = [{ certificate: ownerCertificate, name: 'Desktop', online: true, remoteControlEnabled: true, capabilities: [] }];
  let response = { rootPublicKey, devices };
  const requests: Array<{ authorization: string; method: string; path: string }> = [];
  const server = createServer((req, res) => {
    requests.push({ authorization: req.headers.authorization ?? '', method: req.method!, path: req.url! });
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(response));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('LOCAL_ADDRESS_UNAVAILABLE');
    const client = new PortableAgentNetClient('http://127.0.0.1:' + address.port, {
      identity, sign: async text => signature(identity.signingPrivateKey, text),
      random: async () => randomBytes(32).toString('base64url'),
    }, ownerCertificate, rootPublicKey, {
      verifyCertificate, assertCurrent() {}, createWebSocket() { throw new Error('unused'); },
      sha256: value => createHash('sha256').update(value).digest('base64url'),
    });
    await expect(client.directory()).resolves.toEqual(devices);
    response = { rootPublicKey: createPrivateNetwork('Other', identity).bootstrap.rootPublicKey, devices };
    await expect(client.directory()).rejects.toThrow('UNTRUSTED_DIRECTORY');
    response = { rootPublicKey, devices: [{ ...devices[0], certificate: { ...ownerCertificate, subject: 'other' } }] };
    await expect(client.directory()).rejects.toThrow('UNTRUSTED_DIRECTORY');
    expect(requests).toHaveLength(3);
    const nonces = new Set<string>();
    for (const { authorization, method, path } of requests) {
      expect(method).toBe('GET');
      expect(path).toBe('/api/agent-net/directory');
      expect(authorization).toMatch(/^AgentNet /);
      const { certificate, proof }: MemberAuthorization = JSON.parse(Buffer.from(authorization.split(' ')[1], 'base64url').toString());
      expect(certificate).toEqual(ownerCertificate);
      const bodyHash = createHash('sha256').digest('base64url');
      const signed = Buffer.from(requestPayload(method, path, bodyHash, proof));
      expect(verify(null, signed, createPublicKey(identity.signingPrivateKey), Buffer.from(proof.signature, 'base64url'))).toBe(true);
      nonces.add(proof.nonce);
    }
    expect(nonces.size).toBe(3);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

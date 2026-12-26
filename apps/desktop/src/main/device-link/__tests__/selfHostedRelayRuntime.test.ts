/**
 * 测试价值
 * - 生产入口与可观察结果：注册后的 self-hosted-relay:command IPC；部署完成会保存并切换中转，
 *   账号切换后的迟到部署/退出响应不能改写新账号配置或覆盖新部署进度。
 * - Bug/规则依据：appSessionState.activeOwnerScopeKey 的异步账号边界；原部署回调跨 await 读取当前账号，
 *   会将旧账号的部署记录写入新账号，切换中转在等待退出旧中转时也有同样问题。
 * - 现有覆盖缺口：部署器测试只验证 SSH 步骤，没有经过运行时 IPC 与账号切换，故单独覆盖该模块。
 * - 最小失败输入：挂起一次部署或退出请求，换账号，再让原请求完成。
 * - tier：unit；SSH、存储和 Electron 为进程内 fake，无网络、磁盘或真实等待。
 * - 单文件实测：1.39 秒（6 例，测试体 22ms，Windows）。
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { relayPublicKeyOf } from '@cindy/device-link';
import { nodeRelayAuthCrypto } from '@cindy/device-link/node-relay-crypto';
import type { RelayConfig } from '../selfHostedRelayConfig';
import type { SelfHostedRelayCommand, SelfHostedRelayCommandResult } from '../../../shared/selfHostedRelay';

const h = vi.hoisted(() => ({
  owner: 'account-a',
  save: vi.fn(),
  files: new Map<string, string>(),
  secrets: new Map<string, { credential: string; seed: string }>(),
  broadcast: vi.fn(),
  trusted: vi.fn(),
  generation: 0,
  remote: false,
  mode: 'cloud' as 'cloud' | 'local',
  config: new Map<string, RelayConfig>(),
  handlers: new Map<string, (event: unknown, raw: unknown) => Promise<SelfHostedRelayCommandResult>>(),
  invalidated: () => {},
  authChanged: () => {},
  write: vi.fn(),
  deleteSecrets: vi.fn(),
  restart: vi.fn(),
  deploy: vi.fn(),
  directory: vi.fn(),
  bootstrap: vi.fn(),
  loadPeer: vi.fn(),
  uninstall: vi.fn(),
  startServer: vi.fn(),
}));

vi.mock('electron', () => ({
  dialog: { showSaveDialog: h.save },
  app: { on: vi.fn(), getVersion: () => 'test' },
  ipcMain: { handle: (key: string, fn: never) => h.handlers.set(key, fn) },
}));
vi.mock('node:fs', () => ({ default: {
  existsSync: () => true, rmSync: vi.fn(),
  writeFileSync: (path: string, data: string, options: { mode: number }) => {
    if (options.mode !== 0o600 || path === 'not-writable.json') throw new Error('Failed: ' + path);
    h.files.set(path, data);
  },
} }));
vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => `${h.owner}:${h.generation}`,
  getActiveAppSession: () => ({ mode: h.mode, dataOwnerId: h.owner, generation: h.generation }),
  isAppSessionBoundaryPending: () => false,
  onAppSessionInvalidated: (cb: () => void) => { h.invalidated = cb; },
}));
vi.mock('../../clientEndpointsService.js', () => ({
  getClientEndpoint: () => 'https://auth.example.test',
  loadClientEndpointsForRealm: h.loadPeer,
  getClientEndpointForRealm: () => 'https://peer.example.test',
}));
vi.mock('../agentNetRuntime.js', () => ({
  agentNetClientForRelay: () => ({ directory: h.directory }),
  ensureOwnerAgentNetBootstrap: h.bootstrap,
}));
vi.mock('../../authManager.js', () => ({
  getActiveAuthRealm: () => 'cn',
  getAuthState: () => ({ isAuthenticated: true }),
  getCurrentUserId: () => h.owner,
  getDeviceId: () => 'test-device',
  onAuthStateChange: (cb: () => void) => { h.authChanged = cb; },
}));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('../../security/trustedAppRenderer.js', () => ({ assertTrustedAppRendererEvent: h.trusted }));
vi.mock('../../utils/ipcValidate.js', () => ({ throwIpcError: (code: string) => { throw new Error(code); } }));
vi.mock('../invoke-context.js', () => ({ getDeviceLinkInvokeContext: () => h.remote ? {} : null }));
vi.mock('../deviceName.js', () => ({ deviceName: () => 'Test computer' }));
vi.mock('../providerShareApi.js', () => ({ providerShareLinkApp: () => 'cindy' }));
vi.mock('../settings-store.js', () => ({ readDeviceLinkSettings: () => ({ keepAwake: true }) }));
vi.mock('../selfHostedRelayFrameAuth.js', () => ({ refreshRelayCertificatesSoon: vi.fn() }));
vi.mock('../index.js', () => ({
  broadcast: h.broadcast, getDeviceLinkConnectionIssue: () => null,
  restartDeviceLinkForRelayChange: h.restart, setKeepAwakeEnabled: vi.fn(),
}));
vi.mock('@cindy/device-link-relay', () => ({
  createDeviceCredential: () => ({ credential: 'fake-credential' }),
  hashSecret: () => 'fake-hash', initializeRelay: vi.fn(), startRelayServer: h.startServer,
}));
vi.mock('../selfHostedRelayDeploy.js', () => ({
  bundledRelayVersion: () => '0.2.0', deployRelayToServer: h.deploy, uninstallRelayFromServer: h.uninstall,
  RelayDeployError: class extends Error {},
}));
vi.mock('../selfHostedRelayConfig.js', () => ({
  readRelayConfig: () => structuredClone(h.config.get(h.owner)),
  writeRelayConfig: (value: RelayConfig) => {
    h.write(h.owner, structuredClone(value));
    h.config.set(h.owner, structuredClone(value));
  },
  readRelaySecrets: (id: string) => h.secrets.get(id) ?? { credential: 'fake-credential', seed: 'A'.repeat(43) },
  writeRelaySecrets: (id: string, value: { credential: string; seed: string }) => h.secrets.set(id, value),
  deleteRelaySecrets: h.deleteSecrets,
  activeSelfHostedRelay: () => {
    const active = h.config.get(h.owner)?.active;
    return active ? { ...active, credential: 'fake-credential', signingSeed: 'A'.repeat(43) } : null;
  },
  activeRelayOrigin: () => h.config.get(h.owner)?.active?.origin ?? null,
  secureStorageAvailable: () => true, installSelfHostedRelayRouting: vi.fn(),
  relayDataPath: () => 'in-memory-relay-data',
}));

import { getState, registerSelfHostedRelayIpc } from '../selfHostedRelayRuntime';

function emptyConfig(): RelayConfig {
  return { version: 2, active: null, host: { enabled: false, port: 47820, listenAll: false, externalUrl: null, relayId: null }, deployment: null };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const command = (value: SelfHostedRelayCommand) => h.handlers.get('self-hosted-relay:command')!({}, value);
const deployCommand: SelfHostedRelayCommand = {
  type: 'deploy', sshHostId: 'test-server', address: '203.0.113.10', name: 'Test relay', replaceExisting: false,
};

async function switchOwner(owner: string) {
  h.invalidated();
  h.owner = owner;
  h.generation += 1;
  h.authChanged();
  await vi.runAllTimersAsync();
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  h.save.mockReset();
  h.bootstrap.mockReset();
  h.files.clear();
  h.secrets.clear();
  h.owner = 'account-a';
  h.remote = false;
  h.mode = 'cloud';
  h.generation += 1;
  h.config = new Map([['account-a', emptyConfig()], ['account-b', emptyConfig()]]);
  registerSelfHostedRelayIpc();
  await vi.runAllTimersAsync();
});

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('远端转发不能修改本机中转或发起 SSH 部署', async () => {
  h.remote = true;
  await expect(command(deployCommand)).rejects.toThrow('PERMISSION_DENIED');
  expect(h.deploy).not.toHaveBeenCalled();
  expect(h.write).not.toHaveBeenCalled();
  expect(h.startServer).not.toHaveBeenCalled();
});

it('保留登录凭证也不能在本地模式发起中转部署', async () => {
  h.mode = 'local';
  const result = await command(deployCommand);
  expect(result.error).toBe('NOT_SIGNED_IN');
  expect(result.state.available).toBe(false);
  expect(h.deploy).not.toHaveBeenCalled();
  expect(h.write).not.toHaveBeenCalled();
});

it('真实 IPC 生成 OLUME 加入链接，管理请求使用中转凭证', async () => {
  h.config.get('account-a')!.active = {
    relayId: '11111111-1111-4111-8111-111111111111', name: 'Office',
    baseUrl: 'https://relay.test.invalid', role: 'owner', origin: 'server',
    deviceId: 'test-device', ownerPublicKey: 'Q'.repeat(43),
  };
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ code: 'C'.repeat(43), requests: [] })));
  vi.stubGlobal('fetch', fetchMock);
  const result = await command({ type: 'create-join-link' });
  expect(result.error).toBeUndefined();
  expect(result.state.joinLink?.link).toMatch(/^olume:\/\/relay\/join\?/);
  expect(fetchMock).toHaveBeenCalledWith('https://relay.test.invalid/api/device-link/relay/admin/join-codes',
    expect.objectContaining({ headers: expect.objectContaining({ authorization: 'CindyRelay fake-credential' }) }));
});

it('records a completed deployment and activates it for the account that started it', async () => {
  h.deploy.mockResolvedValue({ relayVersion: '0.2.0' });
  await command(deployCommand);
  await vi.runAllTimersAsync();
  expect(h.config.get('account-a')?.deployment?.complete).toBe(true);
  expect(h.config.get('account-a')?.active?.origin).toBe('server');
  expect(getState().deployJob?.status).toBe('done');
  expect(h.restart).toHaveBeenCalledOnce();
});

it('部署时核验私有网络目录，换账号后不能再次签发或核验', async () => {
  h.deploy.mockImplementationOnce(async params => {
    params.agentNetBootstrap();
    await params.verifyAgentNet(params.baseUrl);
    return { relayVersion: '0.6.0' };
  });
  await command(deployCommand);
  await vi.runAllTimersAsync();
  const params = h.deploy.mock.calls[0][0];
  expect(params).toMatchObject({
    agentNetAuthIssuer: 'https://auth.example.test',
    agentNetAuthRegion: 'cn',
    agentNetAuthPeer: { issuer: 'https://peer.example.test', region: 'global' },
  });
  expect(h.bootstrap).toHaveBeenCalledWith(params.init.relayId, 'Test relay');
  expect(h.directory).toHaveBeenCalledOnce();
  await switchOwner('account-b');
  expect(params.agentNetBootstrap).toThrow();
  await expect(params.verifyAgentNet(params.baseUrl)).rejects.toThrow();
  expect(h.bootstrap).toHaveBeenCalledOnce();
  expect(h.directory).toHaveBeenCalledOnce();
});

it('发现另一区域时切换账号不会进入部署步骤', async () => {
  const peer = deferred<void>();
  h.loadPeer.mockReturnValueOnce(peer.promise);
  await command(deployCommand);
  await switchOwner('account-b');
  peer.resolve();
  await vi.runAllTimersAsync();
  expect(h.deploy).not.toHaveBeenCalled();
  expect(h.bootstrap).not.toHaveBeenCalled();
});

// Bug：重启后进度对象不存在，持久部署记录仍须能继续，并保留已写入服务器的主人身份。tier: unit。
it('resumes an incomplete persisted deployment with the same relay identity', async () => {
  h.deploy.mockRejectedValueOnce(new Error('connection lost'));
  await command(deployCommand);
  await vi.runAllTimersAsync();
  const previous = structuredClone(h.config.get('account-a')!.deployment!);
  await switchOwner('account-b');
  await switchOwner('account-a');
  expect(getState().deployJob).toBeNull();
  expect(getState().deployment?.relayVersion).toBe('');
  h.deploy.mockResolvedValueOnce({ relayVersion: '0.2.0' });
  await command(deployCommand);
  await vi.runAllTimersAsync();
  expect(h.deploy.mock.calls.at(-1)![0].init.relayId).toBe(previous.relayId);
  expect(h.config.get('account-a')!.deployment?.complete).toBe(true);
});

it.each(['resolve', 'reject'] as const)('ignores an old deployment that later %s after a new account starts its own', async (outcome) => {
  const old = deferred<{ relayVersion: string }>();
  const next = deferred<{ relayVersion: string }>();
  h.deploy.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
  await command(deployCommand);
  await vi.runAllTimersAsync();
  const oldStep = h.deploy.mock.calls[0][0].onStep;
  await switchOwner('account-b');
  expect(getState().deployJob).toBeNull();
  await command(deployCommand);
  const before = structuredClone(h.config.get('account-b'));
  h.write.mockClear();
  if (outcome === 'resolve') old.resolve({ relayVersion: '0.2.0' });
  else old.reject(new Error('old server failed'));
  await vi.runAllTimersAsync();
  expect(h.write).not.toHaveBeenCalled();
  expect(h.config.get('account-b')).toEqual(before);
  expect(getState().deployJob?.status).toBe('running');
  expect(() => oldStep('upload')).toThrow();
  next.resolve({ relayVersion: '0.2.0' });
  await vi.runAllTimersAsync();
  expect(getState().deployJob?.status).toBe('done');
});

it('does not clear a new account’s settings when an old member leave finishes', async () => {
  const leaving = deferred<Response>();
  vi.stubGlobal('fetch', vi.fn(() => leaving.promise));
  h.config.get('account-a')!.active = {
    relayId: 'old-relay', name: 'Old relay', baseUrl: 'https://relay.invalid', origin: 'join', role: 'member',
    deviceId: 'test-device', ownerPublicKey: 'A'.repeat(43),
  };
  const pending = command({ type: 'use-official' });
  await switchOwner('account-b');
  h.write.mockClear();
  leaving.resolve(new Response(null, { status: 204 }));
  const result = await pending;
  expect(result.error).toBe('NOT_SIGNED_IN');
  expect(h.write).not.toHaveBeenCalled();
  expect(h.deleteSecrets).not.toHaveBeenCalled();
  expect(h.restart).not.toHaveBeenCalled();
});

it('closes a local relay that finishes starting after its owner leaves', async () => {
  const starting = deferred<{ port: number; close: ReturnType<typeof vi.fn> }>();
  const close = vi.fn(async () => {});
  h.config.get('account-a')!.host.relayId = 'existing-relay';
  h.startServer.mockReturnValueOnce(starting.promise);
  const pending = command({ type: 'enable-host', port: 47820, listenAll: false, externalUrl: null });
  await vi.runAllTimersAsync();
  expect(h.startServer).toHaveBeenCalledOnce();
  await switchOwner('account-b');
  h.write.mockClear();
  starting.resolve({ port: 47820, close });
  expect((await pending).error).toBe('NOT_SIGNED_IN');
  expect(close).toHaveBeenCalledWith({ retire: false });
  expect(getState().host.running).toBe(false);
  expect(h.write).not.toHaveBeenCalled();
});

// #7722 discussion_r4403720703：Runtime 到中转内核的公开配置合同必须传入媒体对外地址。
// 经真实管理 IPC 启动并更改反向代理地址；配套内核媒体用例验证该选项生成可用签名 URL，tier: unit。
it('applies the configured public media address and restarts when it changes', async () => {
  const close = vi.fn(async () => {});
  h.startServer.mockResolvedValue({ port: 47820, close });
  h.config.get('account-a')!.host.relayId = 'existing-relay';
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ name: 'Home relay' }))));
  try {
    for (const externalUrl of ['https://relay.home.example', 'https://new-relay.home.example']) {
      const result = await command({ type: 'enable-host', port: 47820, listenAll: true, externalUrl });
      expect(result.error).toBeUndefined();
      expect(result.state.host.running).toBe(true);
      expect(h.startServer).toHaveBeenLastCalledWith(expect.objectContaining({
        publicUrl: externalUrl, trustProxyHeaders: false,
      }));
    }
    expect(h.startServer).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(1);
  } finally { await command({ type: 'disable-host' }); }
});

it('does not remove another account’s deployment after a delayed uninstall', async () => {
  h.deploy.mockResolvedValueOnce({ relayVersion: '0.2.0' });
  await command(deployCommand);
  await vi.runAllTimersAsync();
  const uninstall = deferred<void>();
  h.uninstall.mockReturnValueOnce(uninstall.promise);
  await command({ type: 'uninstall-deployment', removeData: true });
  await switchOwner('account-b');
  h.write.mockClear();
  h.deleteSecrets.mockClear();
  uninstall.resolve();
  await vi.runAllTimersAsync();
  expect(h.write).not.toHaveBeenCalled();
  expect(h.deleteSecrets).not.toHaveBeenCalled();
  expect(getState().deployJob).toBeNull();
});

const RELAY_ID = '6f1c2a4e-8b3d-4c5e-9f60-718293a4b5c6';
const exportRequest = { type: 'export-agent-net-bootstrap', relayId: RELAY_ID } as const;

function exportFixture() {
  const ownerPublicKey = relayPublicKeyOf(nodeRelayAuthCrypto, 'A'.repeat(43))!;
  h.config.get(h.owner)!.deployment = {
    relayId: RELAY_ID, ownerPublicKey, name: 'Selected', complete: true, sshHostId: 'test-server',
    baseUrl: 'https://relay.example.org', address: 'relay.example.org', deployedAt: new Date().toISOString(), relayVersion: '1',
  };
  h.save.mockResolvedValue({ canceled: false, filePath: 'selected.json' });
  const networkId = 'private:' + RELAY_ID;
  const ownerCertificate = { v: 2, role: 'owner', networkId, subject: h.owner, deviceId: 'test-device',
    signingKey: 'sign', transportKey: 'transport', issuedAt: 1, expiresAt: 2, serial: 'serial', signature: 'sig' } as const;
  const bootstrap = { networkId, name: 'Selected', rootPublicKey: ownerPublicKey, ownerCertificate };
  const extra = {
    ...bootstrap, seed: 'secret', credential: 'secret', token: 'secret',
    ownerCertificate: { ...ownerCertificate, signingPrivateKey: 'secret', transportPrivateKey: 'secret' },
  };
  h.bootstrap.mockReturnValue(extra);
  return bootstrap;
}

it('exports only public bootstrap fields for the selected deployment without deploying or switching', async () => {
  const expected = exportFixture();
  expect((await command({ type: 'state' })).state.deployment?.relayId).toBe(RELAY_ID);
  expect(h.save).not.toHaveBeenCalled();
  const initialUpdates = h.broadcast.mock.calls.length;
  for (let i = 0; i < 2; i++) {
    expect((await command(exportRequest)).error).toBeUndefined();
    expect(JSON.parse(h.files.get('selected.json')!)).toEqual(expected);
  }
  expect(h.bootstrap).toHaveBeenCalledWith(RELAY_ID, 'Selected');
  expect(h.save).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: 'agent-net-bootstrap.json' }));
  expect(h.deploy).not.toHaveBeenCalled();
  expect(h.restart).not.toHaveBeenCalled();
  expect(h.broadcast).toHaveBeenCalledTimes(initialUpdates);
  expect(h.write).not.toHaveBeenCalled();
});

it('passes the exported owner certificate through the relay verifier and reuses it on a second export', async () => {
  exportFixture();
  const runtime = await vi.importActual<typeof import('../agentNetRuntime.js')>('../agentNetRuntime.js');
  h.bootstrap.mockImplementation(runtime.ensureOwnerAgentNetBootstrap);
  const { verifyCertificate } = await import('@cindy/agent-net-relay');
  expect((await command(exportRequest)).error).toBeUndefined();
  const first = h.files.get('selected.json')!;
  const { rootPublicKey, ownerCertificate } = JSON.parse(first);
  expect(verifyCertificate(rootPublicKey, ownerCertificate, Date.now())).toBe(true);
  expect(ownerCertificate).toMatchObject({ networkId: 'private:' + RELAY_ID, role: 'owner', subject: h.owner, deviceId: 'test-device' });
  expect((await command(exportRequest)).error).toBeUndefined();
  expect(h.files.get('selected.json')).toBe(first);
});

it('cancels bootstrap export before initializing any identity', async () => {
  exportFixture();
  h.save.mockResolvedValueOnce({ canceled: true });
  expect((await command(exportRequest)).error).toBeUndefined();
  expect(h.bootstrap).not.toHaveBeenCalled();
  expect(h.files.has('selected.json')).toBe(false);
});

it('rejects missing owner credentials and a replaced deployment key after choosing the file', async () => {
  exportFixture();
  h.secrets.set(RELAY_ID, { credential: '', seed: 'A'.repeat(43) });
  expect((await command(exportRequest)).error).toBe('NOT_OWNER');
  expect(h.save).not.toHaveBeenCalled();
  h.secrets.delete(RELAY_ID);
  h.save.mockImplementationOnce(async () => {
    h.secrets.set(RELAY_ID, { credential: 'other', seed: 'Q'.repeat(43) });
    return { canceled: false, filePath: 'selected.json' };
  });
  expect((await command(exportRequest)).error).toBe('NOT_OWNER');
  expect(h.bootstrap).not.toHaveBeenCalled();
  expect(h.files.has('selected.json')).toBe(false);
});

it('does not save when the original bootstrap identity fails validation', async () => {
  exportFixture();
  h.bootstrap.mockImplementationOnce(() => { throw new Error('AGENT_NET_IDENTITY_MISMATCH'); });
  expect((await command(exportRequest)).error).toBe('NOT_OWNER');
  expect(h.files.has('selected.json')).toBe(false);
});

it('requires a trusted local window and a complete owned deployment with the selected ID', async () => {
  exportFixture();
  h.remote = true;
  await expect(command(exportRequest)).rejects.toThrow('PERMISSION_DENIED');
  h.remote = false;
  h.trusted.mockImplementationOnce(() => { throw new Error('UNTRUSTED'); });
  await expect(command(exportRequest)).rejects.toThrow('UNTRUSTED');
  await expect(command({ ...exportRequest, relayId: 'not-a-relay' })).rejects.toThrow('INVALID_PARAMS');
  expect((await command({ ...exportRequest, relayId: '11111111-1111-4111-8111-111111111111' })).error).toBe('NOT_OWNER');
  h.config.get(h.owner)!.deployment!.complete = false;
  expect((await command(exportRequest)).error).toBe('NOT_OWNER');
  h.mode = 'local';
  expect((await command(exportRequest)).error).toBe('NOT_SIGNED_IN');
  expect(h.save).not.toHaveBeenCalled();
  expect(h.bootstrap).not.toHaveBeenCalled();
});

it('only trusts the destination picked in the native dialog and returns no bootstrap data', async () => {
  exportFixture();
  const request = { ...exportRequest, filePath: 'ignored.json' };
  const result = await command(request);
  expect(result.error).toBeUndefined();
  expect([...h.files.keys()]).toEqual(['selected.json']);
  expect(JSON.stringify(result)).not.toMatch(/ownerCertificate|selected\.json|signingPrivateKey/);
});

it('discards an export across an owner boundary even when the original account is restored', async () => {
  exportFixture();
  const save = deferred<{ canceled: false; filePath: string }>();
  h.save.mockReturnValueOnce(save.promise);
  const pending = command(exportRequest);
  expect(h.save).toHaveBeenCalledOnce();
  await switchOwner('account-b');
  await switchOwner('account-a');
  save.resolve({ canceled: false, filePath: 'selected.json' });
  expect((await pending).error).toBe('NOT_SIGNED_IN');
  expect(h.bootstrap).not.toHaveBeenCalled();
  expect(h.files.size).toBe(0);
});

it('revalidates login mode after choosing the file', async () => {
  exportFixture();
  h.save.mockImplementationOnce(async () => {
    h.mode = 'local';
    return { canceled: false, filePath: 'selected.json' };
  });
  expect((await command(exportRequest)).error).toBe('NOT_SIGNED_IN');
  expect(h.bootstrap).not.toHaveBeenCalled();
  expect(h.files.size).toBe(0);
});

it.each(['networkId', 'deviceId', 'subject', 'role'] as const)(
  'rejects a mismatched owner certificate %s', async field => {
    const value = exportFixture();
    h.bootstrap.mockReturnValueOnce({ ...value, ownerCertificate: { ...value.ownerCertificate, [field]: 'wrong' } });
    expect((await command(exportRequest)).error).toBe('NOT_OWNER');
    expect(h.files.size).toBe(0);
  },
);

it('reports native dialog and write failures without exposing paths', async () => {
  exportFixture();
  h.save.mockRejectedValueOnce(new Error('not-writable.json'));
  expect((await command(exportRequest)).error).toBe('BOOTSTRAP_SAVE_FAILED');
  expect(h.bootstrap).not.toHaveBeenCalled();
  h.save.mockResolvedValueOnce({ canceled: false, filePath: 'not-writable.json' });
  const result = await command(exportRequest);
  expect(result.error).toBe('BOOTSTRAP_SAVE_FAILED');
  expect(JSON.stringify(result)).not.toContain('not-writable.json');
  expect(h.files.size).toBe(0);
});

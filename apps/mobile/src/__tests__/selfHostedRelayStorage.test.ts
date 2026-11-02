import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const storage = vi.hoisted(() => ({
  config: new Map<string, string>(),
  secrets: new Map<string, string>(),
  writeConfig: vi.fn(),
  removeConfig: vi.fn(),
  writeSecret: vi.fn(),
}));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {
  getItem: async (key: string) => storage.config.get(key) ?? null,
  setItem: storage.writeConfig,
  removeItem: storage.removeConfig,
} }));
vi.mock('@/auth/secureStorage', () => ({
  getSecureItem: async (key: string) => storage.secrets.get(key) ?? null,
  setSecureItem: storage.writeSecret,
  deleteSecureItem: async (key: string) => { storage.secrets.delete(key); },
}));
vi.mock('@/config/env', () => ({ setDeviceLinkApiBaseOverride: vi.fn() }));
vi.mock('@/debug/mobileDebugLog', () => ({ mobileDebugLog: vi.fn() }));

async function boot(account = 'owner-a') {
  const owner = await import('@/auth/authOwnerGeneration');
  const relay = await import('@/device-link/selfHostedRelay');
  const route = await import('@/device-link/selfHostedRelayRouting');
  owner.setMobileAuthOwner(account, 'cn');
  await route.waitForSelfHostedRelayRoute();
  return { owner, relay, route };
}
const relayInput = {
  relayId: 'relay-1', name: 'Synthetic relay', baseUrl: 'https://relay.example.invalid:8443',
  deviceId: 'phone-1', ownerPublicKey: 'A'.repeat(43), credential: 'synthetic-relay-credential', seed: 'B'.repeat(43),
};
beforeEach(async () => {
  const owner = await import('@/auth/authOwnerGeneration');
  const route = await import('@/device-link/selfHostedRelayRouting');
  owner.invalidateMobileAuthOwnerForSwitch();
  await route.waitForSelfHostedRelayRoute();
  storage.config.clear(); storage.secrets.clear();
  storage.writeConfig.mockReset().mockImplementation(async (key: string, value: string) => { storage.config.set(key, value); });
  storage.removeConfig.mockReset().mockImplementation(async (key: string) => { storage.config.delete(key); });
  storage.writeSecret.mockReset().mockImplementation(async (key: string, value: string) => { storage.secrets.set(key, value); });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
});
afterEach(() => vi.unstubAllGlobals());

it('同账号重启恢复签名身份；普通配置不含秘密，秘密仅保留在本设备', async () => {
  const f = await boot();
  await f.relay.saveSelfHostedRelay({ ...relayInput, owner: f.owner.getMobileAuthOwner() });
  expect(storage.writeSecret).toHaveBeenCalledWith(expect.any(String), expect.any(String), { thisDeviceOnly: true });
  const config = [...storage.config.values()].join();
  expect(config).not.toContain(relayInput.credential);
  expect(config).not.toContain(relayInput.seed);
  // reset-modules: 模拟应用重启，重新装载认证与中转模块，验证磁盘恢复而非内存缓存。
  vi.resetModules();
  const restarted = await boot();
  expect(restarted.route.getActiveSelfHostedRelay()).toMatchObject({ credential: relayInput.credential,
    signing: { deviceId: 'phone-1', seed: relayInput.seed } });
});

it('账号切换立即移除内存凭证，切回才恢复本账号配置', async () => {
  const f = await boot();
  await f.relay.saveSelfHostedRelay({ ...relayInput, owner: f.owner.getMobileAuthOwner() });
  f.owner.invalidateMobileAuthOwnerForSwitch();
  expect(f.route.getActiveSelfHostedRelay()).toBeNull();
  expect(f.route.selfHostedRelayAuthorizationFor(relayInput.baseUrl)).toEqual({ kind: 'blocked' });
  f.owner.setMobileAuthOwner('owner-b', 'cn');
  await f.route.waitForSelfHostedRelayRoute();
  expect(f.route.getActiveSelfHostedRelay()).toBeNull();
  f.owner.setMobileAuthOwner('owner-a', 'cn');
  await f.route.waitForSelfHostedRelayRoute();
  expect(f.route.getActiveSelfHostedRelay()?.credential).toBe(relayInput.credential);
});

it('配置写入失败恢复旧秘密，不把新凭证配给旧中转', async () => {
  const f = await boot();
  await f.relay.saveSelfHostedRelay({ ...relayInput, owner: f.owner.getMobileAuthOwner() });
  const previous = [...storage.secrets.values()];
  storage.writeConfig.mockRejectedValueOnce(new Error('synthetic disk full'));
  await expect(f.relay.saveSelfHostedRelay({ ...relayInput, credential: 'replacement',
    owner: f.owner.getMobileAuthOwner() })).rejects.toThrow('synthetic disk full');
  expect([...storage.secrets.values()]).toEqual(previous);
  expect(f.route.getActiveSelfHostedRelay()?.credential).toBe(relayInput.credential);
});

it('恢复备份时缺本机秘密则保留设置并阻断请求，不能用账户 token 替代', async () => {
  const f = await boot();
  await f.relay.saveSelfHostedRelay({ ...relayInput, owner: f.owner.getMobileAuthOwner() });
  storage.secrets.clear();
  // reset-modules: 模拟应用重启，重新装载认证与中转模块，验证磁盘恢复而非内存缓存。
  vi.resetModules();
  const restarted = await boot();
  expect(restarted.route.getActiveSelfHostedRelay()).toMatchObject({ credential: null, signing: null });
  expect(restarted.route.selfHostedRelayAuthorizationFor(relayInput.baseUrl)).toEqual({ kind: 'blocked' });
});

it('删除设置失败不假装退出；成功退出后迟到请求仍不能携带账户 token', async () => {
  const f = await boot();
  await f.relay.saveSelfHostedRelay({ ...relayInput, owner: f.owner.getMobileAuthOwner() });
  storage.removeConfig.mockRejectedValueOnce(new Error('synthetic disk locked'));
  await expect(f.relay.clearSelfHostedRelay()).rejects.toThrow('synthetic disk locked');
  expect(f.route.getActiveSelfHostedRelay()?.credential).toBe(relayInput.credential);
  await f.relay.clearSelfHostedRelay();
  expect(f.route.getActiveSelfHostedRelay()).toBeNull();
  expect(storage.config.size).toBe(0);
  expect(storage.secrets.size).toBe(0);
  expect(f.route.selfHostedRelayAuthorizationFor(relayInput.baseUrl)).toEqual({ kind: 'blocked' });
  expect(fetch).toHaveBeenCalledWith(`${relayInput.baseUrl}/api/device-link/devices/phone-1`, expect.objectContaining({
    method: 'DELETE', headers: { Authorization: `CindyRelay ${relayInput.credential}` },
  }));
});

it('换账号时迟到的保存归属原账号，不发布到新账号路由', async () => {
  const f = await boot();
  let release!: () => void;
  storage.writeSecret.mockImplementationOnce(async (key: string, value: string) => {
    await new Promise<void>(resolve => { release = resolve; });
    storage.secrets.set(key, value);
  });
  const save = f.relay.saveSelfHostedRelay({ ...relayInput, owner: f.owner.getMobileAuthOwner() });
  f.owner.setMobileAuthOwner('owner-b', 'cn');
  await f.route.waitForSelfHostedRelayRoute();
  release(); await save;
  expect(f.route.getActiveSelfHostedRelay()).toBeNull();
  f.owner.setMobileAuthOwner('owner-a', 'cn');
  await f.route.waitForSelfHostedRelayRoute();
  expect(f.route.getActiveSelfHostedRelay()?.credential).toBe(relayInput.credential);
});

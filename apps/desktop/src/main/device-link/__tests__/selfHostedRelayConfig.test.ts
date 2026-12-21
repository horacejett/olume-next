/** 临时目录验证配置恢复和 owner 隔离；safeStorage 用测试编码器替代，不访问钥匙串。 */
import fs from 'node:fs';
import { createPrivateNetwork } from '@cindy/agent-net-relay';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ root: '', owner: 'owner-a' as string | null, available: true }));
vi.mock('electron', () => ({ safeStorage: {
  isEncryptionAvailable: () => h.available,
  getSelectedStorageBackend: () => 'test',
  encryptString: (value: string) => Buffer.from(Buffer.from(value).map(byte => byte ^ 0xa5)),
  decryptString: (value: Buffer) => Buffer.from(value.map(byte => byte ^ 0xa5)).toString('utf8'),
} }));
vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => h.owner,
  getActiveAppSession: () => ({ dataOwnerId: h.owner }),
  ownerScopedUserDataPath: (...parts: string[]) => path.join(h.root, h.owner ?? 'signed-out', ...parts),
}));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ warn: vi.fn() }) }));

import {
  activeSelfHostedRelay, invalidateRelayConfigCache, readRelayConfig, readRelaySecrets,
  relayDataPath, writeRelayConfig, writeRelaySecrets,
} from '../selfHostedRelayConfig';

const relayId = '11111111-1111-4111-8111-111111111111';
const secrets = { credential: 'synthetic-relay-credential', seed: 'A'.repeat(43) };

beforeEach(() => {
  h.root = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-relay-config-'));
  h.owner = 'owner-a';
  h.available = true;
  invalidateRelayConfigCache();
});
afterEach(() => { fs.rmSync(h.root, { recursive: true, force: true }); });

it('重新读取后恢复当前 owner 的选择与凭证，另一 owner 和未登录态读不到它', () => {
  const config = readRelayConfig();
  config.active = { relayId, name: 'Office', baseUrl: 'https://relay.test.invalid', role: 'member',
    origin: 'join', deviceId: 'desktop-a', ownerPublicKey: 'Q'.repeat(43) };
  writeRelaySecrets(relayId, secrets);
  writeRelayConfig(config);
  expect(fs.readFileSync(relayDataPath('config.json'), 'utf8')).not.toContain(secrets.credential);
  expect(fs.readFileSync(relayDataPath('secrets', `${relayId}.enc`), 'utf8')).not.toContain(secrets.credential);
  invalidateRelayConfigCache();
  expect(activeSelfHostedRelay()).toMatchObject({ relayId, credential: secrets.credential });
  h.owner = 'owner-b';
  expect(readRelayConfig().active).toBeNull();
  expect(readRelaySecrets(relayId)).toBeNull();
  h.owner = 'owner-a';
  expect(activeSelfHostedRelay()?.credential).toBe(secrets.credential);
  h.owner = null;
  expect(activeSelfHostedRelay()).toBeNull();
  expect(() => writeRelayConfig(config)).toThrow('NOT_SIGNED_IN');
});

it('安全存储不可用或秘密损坏时不启用中转，也不写入明文后备', () => {
  h.available = false;
  expect(() => writeRelaySecrets(relayId, secrets)).toThrow('SECURE_STORAGE_UNAVAILABLE');
  expect(fs.existsSync(relayDataPath('secrets'))).toBe(false);
  h.available = true;
  writeRelaySecrets(relayId, secrets);
  fs.writeFileSync(relayDataPath('secrets', `${relayId}.enc`), 'corrupt');
  invalidateRelayConfigCache();
  expect(readRelaySecrets(relayId)).toBeNull();
  expect(() => writeRelaySecrets('../escape', secrets)).toThrow('INVALID_RELAY_ID');
});

it('无设备签名的旧配置只保留端口设置，不自动复用旧凭证或启动', () => {
  fs.mkdirSync(relayDataPath(), { recursive: true });
  fs.writeFileSync(relayDataPath('config.json'), JSON.stringify({ version: 1,
    host: { enabled: true, port: 48123, relayId }, active: { relayId } }));
  fs.writeFileSync(relayDataPath('credential.enc'), 'synthetic-legacy');
  fs.writeFileSync(relayDataPath('owner-credential.enc'), 'synthetic-legacy');
  const config = readRelayConfig();
  expect(config).toMatchObject({ version: 2, active: null, host: { enabled: false, port: 48123, relayId: null } });
  expect(fs.existsSync(relayDataPath('credential.enc'))).toBe(false);
  expect(fs.existsSync(relayDataPath('owner-credential.enc'))).toBe(false);
});

it('重新读取 Agent Net 凭据时保留成员证书，不复用已切换账户的缓存', () => {
  const { identity, bootstrap } = createPrivateNetwork('test');
  const record = {
    ...secrets,
    credential: '',
    agentNet: {
      version: 2 as const,
      certificate: bootstrap.ownerCertificate,
      rootPublicKey: bootstrap.rootPublicKey,
      signingPrivateKey: identity.signingPrivateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
      transportPrivateKey: identity.transportPrivateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    },
  };
  writeRelaySecrets(relayId, record);
  expect(readRelaySecrets(relayId, { fresh: true })).toEqual(record);
  h.owner = 'owner-b';
  expect(readRelaySecrets(relayId, { fresh: true })).toBeNull();
  h.owner = 'owner-a';
  expect(readRelaySecrets(relayId)).toEqual(record);
  fs.rmSync(relayDataPath('secrets', relayId + '.enc'));
  expect(readRelaySecrets(relayId, { fresh: true })).toBeNull();
});

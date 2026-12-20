import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { expect, it, vi } from 'vitest';
import { createConsole } from '../src/console.js';
import { ensureWorkspaceKey } from '../connection-state.js';

it('大目录通过加密分片完整恢复，原请求、游标不可重放，地址必须属于内置运行库', async () => {
  const bridge = createConsole();
  const key = randomBytes(32);
  const session = randomUUID();
  const start = {
    runtime: {
      fetch: vi.fn(async () => Response.json({ data: bytes })),
      close: async () => {},
    },
    adminToken: 'private-admin',
    runtimeToken: 'private-runtime',
  };
  const bytes = randomBytes(500000).toString('base64');
  function packet(path: string) {
    const id = randomUUID();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from('request:' + id));
    const plain = JSON.stringify({ path, method: 'GET' });
    const ciphertext = Buffer.concat([iv, cipher.update(plain), cipher.final(), cipher.getAuthTag()]).toString('base64');
    return { id, session, ciphertext };
  }
  bridge.open(session, key.toString('hex'));
  const request = packet('/api/providers?locale=zh-CN');
  const part = await bridge.handle(start, request);
  expect(part.next).toBeTruthy();
  expect(JSON.stringify(part)).not.toContain('private-admin');
  const read = { id: request.id, session, cursor: part.next };
  const tail = await bridge.handle(start, read);
  expect(tail.next).toBeUndefined();
  const data = Buffer.concat([Buffer.from(part.bytes!, 'base64'), Buffer.from(tail.bytes!, 'base64')]);
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
  decipher.setAAD(Buffer.from('response:' + request.id));
  decipher.setAuthTag(data.subarray(-16));
  const payload = gunzipSync(Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]));
  expect(JSON.parse(JSON.parse(payload.toString()).body).data).toEqual(bytes);
  for (const replay of [read, request, packet('//example.invalid/api/secret'), packet('/oauth/callback')]) {
    await expect(bridge.handle(start, replay)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  }
  expect(start.runtime.fetch).toHaveBeenCalledTimes(1);
  bridge.close();
  await expect(bridge.handle(start, request)).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
});

it('已有账号密钥暂不可读时禁止创建替换密钥', async () => {
  const read = vi.fn(async () => Response.json([{ key: 'connector_runtime_key', saved: false }]));
  vi.stubGlobal('fetch', read);
  try {
    await expect(ensureWorkspaceKey({ connectorPlatformEnabled: true })).rejects.toThrow('原有连接器密钥');
    await expect(ensureWorkspaceKey({ connectorScope: 'old' })).rejects.toThrow('原有连接器密钥');
    expect(read).toHaveBeenCalledTimes(2);
    for (const [path] of read.mock.calls) expect(path).toBe('/secrets');
  } finally { vi.unstubAllGlobals(); }
});

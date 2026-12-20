// 从 Cindy v0.1.184 botCanonicalSession 的 #15312 用例移植，使用真实缓存、账本和附件归一化。
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { beginAppSessionBoundary } from '../../appSessionState.js';
import * as blobStore from '../../cindy-media/blobStore.js';
import * as ledger from '../../cindy-media/ledger.js';
import { readPrivateChatImage } from '../../cindy-media/privateChatImage.js';
import { getSessionDir } from '../../imageCacheStore.js';
import { clearCurrentDbClient, getCurrentDbClientSnapshot, setCurrentDbClient } from '../../localDb/client/current.js';
import * as schema from '../../localDb/schema.js';
import { normalizeUserMessage } from '../normalizeAttachments.js';
import {
  assertPrivateChatContextCurrent, prependPrivateChatContext, privateMessageParts, type PrivateChatContext,
} from '../privateChatContext.js';

const h = vi.hoisted(() => ({ dir: '' }));
vi.mock('electron', () => ({ app: { getPath: () => h.dir } }));
// 原图必须来自本地已授权缓存，测试不加载网络与设备凭据链。
vi.mock('../../device-link/mediaTransfer.js', () => ({}));

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const hash = createHash('sha256').update(png).digest('hex');
const blob = `cindy-media://blobs/${hash}.png`;
const legacy = 'xdt-image://chat/chart.png';

describe('私聊原图只采信来源会话的受管记录', () => {
  let db: Database.Database;
  let chart: string;
  let file: string;
  let context: PrivateChatContext;

  function grant(sessionId: string) {
    db.prepare("INSERT INTO media_refs (id, hash, ref_kind, ref_id, created_at) VALUES (?, ?, 'session-attachment', ?, 1)")
      .run(sessionId, hash, sessionId);
  }

  beforeEach(async () => {
    h.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-dm-images-'));
    db = new Database(':memory:');
    db.exec(await fs.readFile(path.resolve(__dirname, '../../../../drizzle/0070_woozy_harpoon.sql'), 'utf8'));
    db.prepare("INSERT INTO media_blobs VALUES (?, '.png', 'image/png', ?, 0, 1, 1)").run(hash, png.length);
    const unexpected = async (): Promise<never> => { throw new Error('意外访问业务数据'); };
    setCurrentDbClient({
      drizzle: drizzle(db, { schema }), exec: unexpected, query: unexpected, queryOne: unexpected,
      tx: unexpected, vecAvailable: false, dispose: async () => {},
    }, 'owner-a');
    context = { owner: getCurrentDbClientSnapshot()!, text: '[引用说明] chart.png', imageUrls: [legacy], sourceSessionId: 'chat' };
    chart = path.join(getSessionDir('chat'), 'chart.png');
    file = blobStore.resolveSafe(blob).absPath;
    for (const name of [chart, file]) {
      await fs.mkdir(path.dirname(name), { recursive: true });
      await fs.writeFile(name, png);
    }
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    clearCurrentDbClient();
    db.close();
    await fs.rm(h.dir, { recursive: true, force: true });
  });

  it('话题准备使用目标会话，授权限定来源会话，去重后仍携带文字', async () => {
    const prepare = vi.fn(normalizeUserMessage);
    const wire = await prependPrivateChatContext('解释图表', context, 'thread', prepare);
    const image = { type: 'image', path: chart, mimeType: 'image/png', managedUrl: legacy, pathOrigin: 'desktop-host' };
    expect(prepare).toHaveBeenCalledWith('thread', { type: 'user', content: [{ type: 'image', path: legacy }] });
    expect(wire).toMatchObject({ content: [{ type: 'text' }, { type: 'text', text: '解释图表' }, image] });
    prepare.mockClear();
    expect(await prependPrivateChatContext({ type: 'user', content: [image] }, context, 'thread', prepare))
      .toMatchObject({ content: [{ type: 'text' }, image] });
    expect(prepare).not.toHaveBeenCalled();
    expect(await fs.readdir(getSessionDir('chat'))).toEqual(['chart.png']);
  });

  it('BOT 回答只解析 Markdown 正文图片，来源会话有账本授权才可取回原字节并附入模型消息', async () => {
    const content = [
      `\`![示例](${legacy})\``, '![站外](https://example.invalid/abc.png)', '[文件](file:///tmp/a.png)',
      `![原图][figure]\n\n[figure]: ${blob}\n\n![重复](${blob})`,
    ].join('\n');
    const request = { sessionId: 'chat', role: 'assistant', content, index: 0, assertCurrent: vi.fn(async () => {}) };
    context.imageUrls = privateMessageParts(content, 'assistant').imageUrls;
    expect(context.imageUrls).toEqual([blob]);
    expect(privateMessageParts(JSON.stringify({ text: content, images: [{ url: legacy }] }), 'assistant').imageUrls)
      .toEqual([blob]);
    grant('thread');
    const prepare = vi.fn(normalizeUserMessage);
    expect(await prependPrivateChatContext('查看', context, 'thread', prepare)).toContain('部分背景图片未随本轮送达');
    expect(prepare).not.toHaveBeenCalled();
    await expect(readPrivateChatImage(request)).rejects.toThrow('PRIVATE_CHAT_IMAGE_UNAVAILABLE');
    grant('chat');
    const original = await readPrivateChatImage(request);
    expect(original).toMatchObject({ bytes: png, mimeType: 'image/png' });
    expect(await prependPrivateChatContext('查看', context, 'thread', prepare))
      .toMatchObject({ content: [{ type: 'text' }, { type: 'text' }, { type: 'image', path: file, managedUrl: blob }] });
    db.exec('DELETE FROM media_refs');
    await expect(original.assertCurrent()).rejects.toThrow('PRIVATE_CHAT_CONTEXT_CHANGED');
    await expect(assertPrivateChatContextCurrent(context)).rejects.toThrow('PRIVATE_CHAT_CONTEXT_CHANGED');
  });

  it('同名缓存、任意路径、伪造 MIME、目录链接和内容与哈希不符均不可读', async () => {
    grant('chat');
    await fs.writeFile(file, Buffer.concat([png, png]));
    const dir = path.dirname(chart);
    await fs.writeFile(path.join(dir, 'fake.png'), 'text');
    await fs.link(chart, path.join(dir, 'alias.png'));
    await fs.symlink(file, path.join(dir, 'outside.png'), 'file');
    await fs.mkdir(getSessionDir('other'));
    await fs.writeFile(path.join(getSessionDir('other'), 'chart.png'), png);
    const prepare = vi.fn(normalizeUserMessage);
    context.imageUrls = [
      chart, blob, 'xdt-image://other/chart.png', 'xdt-image://chat/..%2Fother%2Fchart.png',
      ...['alias.png', 'fake.png', 'outside.png', 'chart.png?x=1', 'chart.png#x'].map(name => `xdt-image://chat/${name}`),
    ];
    expect(await prependPrivateChatContext('保留文字', context, 'thread', prepare)).toContain('部分背景图片未随本轮送达');
    await fs.rm(dir, { recursive: true });
    await fs.symlink(getSessionDir('other'), dir, 'junction');
    context.imageUrls = [legacy];
    expect(await prependPrivateChatContext('保留文字', context, 'thread', prepare)).toContain('保留文字');
    expect(prepare).not.toHaveBeenCalled();
  });

  it('已获授权且正在读取的受管图片若被撤权，阻断本轮而不静默降级', async () => {
    grant('chat');
    context.imageUrls = [blob];
    const canRead = ledger.sessionCanRead;
    vi.spyOn(ledger, 'sessionCanRead').mockImplementationOnce(async (...args) => {
      const ok = await canRead(...args);
      db.exec('DELETE FROM media_refs');
      return ok;
    });
    const prepare = vi.fn(normalizeUserMessage);
    await expect(prependPrivateChatContext('解释', context, 'chat', prepare)).rejects.toThrow('PRIVATE_CHAT_CONTEXT_CHANGED');
    expect(prepare).not.toHaveBeenCalled();
  });

  it('准备期间撤权或同账号重登都中断发送，重新读取时才能重试', async () => {
    grant('chat');
    context.imageUrls = [blob];
    await expect(prependPrivateChatContext('解释', context, 'chat', async (target, message) => {
      db.exec('DELETE FROM media_refs');
      return normalizeUserMessage(target, message);
    })).rejects.toThrow('PRIVATE_CHAT_CONTEXT_CHANGED');
    grant('chat');
    await expect(prependPrivateChatContext('重试', { ...context, imageChecks: [] }, 'chat', async (target, message) => {
      setCurrentDbClient(context.owner.client, 'owner-a');
      return normalizeUserMessage(target, message);
    })).rejects.toThrow('OWNER_CHANGED');
    await expect(assertPrivateChatContextCurrent(context)).rejects.toThrow('OWNER_CHANGED');
  });

  it('无法用归一化的其他文件顶替原图，也不能在发送前替换已验证的缓存', async () => {
    expect(await prependPrivateChatContext('说明', context, 'chat', async () =>
      ({ type: 'user', content: [{ type: 'image', path: file, mimeType: 'image/png', managedUrl: legacy }] })))
      .toContain('部分背景图片未随本轮送达');
    await prependPrivateChatContext('说明', context, 'chat', normalizeUserMessage);
    await fs.writeFile(chart, Buffer.concat([png, png]));
    await expect(assertPrivateChatContextCurrent(context)).rejects.toThrow('PRIVATE_CHAT_CONTEXT_CHANGED');
  });

  it('设备取件按去重后的受管地址定位，未授权的受管图仍占用自己的序号', async () => {
    const content = JSON.stringify({ images: [
      { path: file }, { url: '/tmp/a.png' }, { url: 'xdt-image://another/chart.png' },
      { url: blob }, { url: blob }, { url: legacy }, { url: legacy },
    ] });
    const request = { content, role: 'user', sessionId: 'chat', assertCurrent: async () => {} };
    await expect(readPrivateChatImage({ ...request, index: 0 })).rejects.toThrow('PRIVATE_CHAT_IMAGE_UNAVAILABLE');
    await expect(readPrivateChatImage({ ...request, index: 1 })).resolves.toMatchObject({ bytes: png, extension: 'png' });
    await expect(readPrivateChatImage({ ...request, index: 2 })).rejects.toThrow('PRIVATE_CHAT_IMAGE_UNAVAILABLE');
  });

  it('账号已开始切换、数据库尚未替换时也拒绝旧图片', async () => {
    await prependPrivateChatContext('解释', context, 'chat', normalizeUserMessage);
    const release = beginAppSessionBoundary();
    try {
      await expect(assertPrivateChatContextCurrent(context)).rejects.toThrow('OWNER_CHANGED');
    } finally {
      release();
    }
  });

  it('已有附件计入六张上限，网页取件限 8 MiB，模型限 20 MiB', async () => {
    const prepare = vi.fn(normalizeUserMessage);
    const images = Array.from({ length: 6 }, (_, i) => ({ type: 'image', path: String(i) }));
    const wire = await prependPrivateChatContext({ type: 'user', content: images }, context, 'thread', prepare);
    expect(wire).toMatchObject({ content: [{ type: 'text', text: expect.stringContaining('部分背景图片') }, ...images] });
    await fs.truncate(chart, 8 * 1024 * 1024 + 1);
    const content = JSON.stringify({ images: [{ url: legacy, path: file, base64: '不采信' }] });
    await expect(readPrivateChatImage({ content, role: 'user', sessionId: 'chat', index: 0, assertCurrent: async () => {} }))
      .rejects.toThrow('PRIVATE_CHAT_IMAGE_UNAVAILABLE');
    await fs.truncate(chart, 20 * 1024 * 1024 + 1);
    expect(await prependPrivateChatContext('解释', context, 'thread', prepare)).toContain('部分背景图片未随本轮送达');
    expect(prepare).not.toHaveBeenCalled();
  });
});

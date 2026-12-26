import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeishuIM, IMMessageEvent } from '@cindy/im';
import { writeBlob } from '../../../cindy-media/blobStore';
import { recordBlob } from '../../../cindy-media/ledger';
import type { DbClient } from '../../../localDb/client/DbClient';
import { clearCurrentDbClient, setCurrentDbClient } from '../../../localDb/client/current';
import * as schema from '../../../localDb/schema';
import { createGroupHistoryMcpServer } from '../../../mcp-integrations/groupHistoryMcpServer';
import { buildFeishuAdapter } from '../../feishu/adapter';
import { beginGroupHistoryAccess, resetGroupHistoryAccessForTests } from '../groupHistoryAccess';

const temp = vi.hoisted(() => ({ dir: '' }));
vi.mock('electron', () => ({ app: { getPath: () => temp.dir } }));

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const context = { sessionId: 'test', sessionInstanceId: 'instance', workingDir: '/tmp', agentKind: 'claude-code' as const };
let db: Database.Database;
let owner: DbClient;

beforeEach(async () => {
  temp.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'feishu-history-images-'));
  db = new Database(':memory:');
  const sql = await fs.readFile(path.resolve(__dirname, '../../../../../drizzle/0070_woozy_harpoon.sql'), 'utf8');
  db.exec(sql);
  owner = { drizzle: drizzle(db, { schema }) } as unknown as DbClient;
  setCurrentDbClient(owner, 'fixture');
});
afterEach(async () => {
  resetGroupHistoryAccessForTests();
  clearCurrentDbClient();
  db.close();
  await fs.rm(temp.dir, { recursive: true, force: true });
});

describe('飞书群历史图片从适配器到 MCP 和本地媒体账本', () => {
  it.each(['正常', '账本无记录', '文件已回收', '类型不符', '成员撤销'])('%s', async scenario => {
    const blob = await writeBlob({ buffer: scenario === '类型不符' ? Buffer.from('%PDF-1.7') : png, mimeType: 'image/png' });
    if (scenario !== '账本无记录') await recordBlob({ ...blob, isCache: true }, owner.drizzle);
    if (scenario === '文件已回收') await fs.rm(temp.dir, { recursive: true });
    let allowed = true;
    const discard = vi.fn(async () => {});
    const readHistoryImages = vi.fn<FeishuIM['readHistoryImages']>(async (_, chatId, thread, current, onStaged) => {
      expect([chatId, thread]).toEqual(['oc_test', 'omt_topic']);
      expect(current?.()).toBe(true);
      onStaged!(discard);
      if (scenario === '成员撤销') allowed = false;
      return [{ kind: 'image', originalName: 'private.png', absPath: '/unused', mimeType: blob.mimeType, url: blob.url }];
    });
    const adapter = buildFeishuAdapter({
      getService: () => 'feishu',
      getBotAppId: () => 'cli_test',
      getOwnerOpenId: () => 'ou_owner',
      getStatus: () => ({ kind: 'connected', appId: 'cli_test' }),
      captureMessageAccess: (current: () => boolean) => () => {
        try { return current(); } catch { return false; }
      },
      readHistoryImages,
    } as unknown as FeishuIM, { agentKind: 'claude-code', defaultModel: 'test', defaultPermissionMode: 'auto', effortOverrides: {} });
    const event: IMMessageEvent = {
      channelName: 'feishu', chatId: 'oc_test', contextId: 'cli_test', senderId: 'g/oc_test/omt_topic', invoked: true,
      messageId: 'om_question', text: '查看图片', attachments: [], unsupported: [],
      speaker: { id: 'ou_member', name: 'member', isOwner: false },
      assertCurrent: () => { if (!allowed) throw new Error('REVOKED'); },
    };
    const scope = adapter.groupHistoryAccessFor!(event)!;
    const release = beginGroupHistoryAccess({ ...context, scope });
    const server = createGroupHistoryMcpServer({ getSessionContext: () => context });
    const client = new Client({ name: 'test', version: '0.0.0' });
    const [clientTx, serverTx] = InMemoryTransport.createLinkedPair();
    try {
      await Promise.all([server.connect(serverTx), client.connect(clientTx)]);
      const tools = await client.listTools();
      expect(tools.tools.find(t => t.name === 'get_images')?.annotations).toMatchObject({ readOnlyHint: true });
      const result = await client.callTool({ name: 'get_images', arguments: { message_id: 'om_image' } });
      expect(readHistoryImages).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(result)).not.toContain(blob.hash);
      expect(JSON.stringify(result)).not.toContain('private.png');
      if (scenario === '正常') {
        expect(result.content).toContainEqual({ type: 'image', data: png.toString('base64'), mimeType: 'image/png' });
        expect(discard).not.toHaveBeenCalled();
      } else {
        expect(result.isError).toBe(true);
        expect(result.content).not.toContainEqual(expect.objectContaining({ type: 'image' }));
        expect(discard).toHaveBeenCalledTimes(1);
      }
      release();
      const after = await client.callTool({ name: 'get_images', arguments: { message_id: 'om_image' } });
      expect(JSON.stringify(after)).toContain('NO_ACTIVE_IM_SCOPE');
      expect(readHistoryImages).toHaveBeenCalledTimes(1);
    } finally {
      release();
      await client.close();
      await server.close();
    }
  });
});

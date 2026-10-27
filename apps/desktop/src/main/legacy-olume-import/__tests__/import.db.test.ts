/**
 * 测试价值：LegacyImportController.handle → 真实 session.importShare / 媒体入库 → 读取 / 撤销。
 * 依据：M02 合同和生产旧版并行保护约束；预检测试没有目标写入、恢复、owner 或窗口边界。
 * 最小失败输入：一个 Chat + 两个附件；响应丢失、扫描后改一字、跨窗口 token 或目标修改。
 * tier：db；合成临时目录和内存 SQLite，无网络、真实 HOME、模型或 Electron 进程。
 * 实测耗时写入 docs/olume/iterations/legacy-import-ui.md。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LegacyImportController, type LegacyImportHost } from '../controller.js';
import { ImportFailure } from '../errors.js';
import type { ImportScope } from '../jobs.js';
import { tx } from '../../localDb/worker/opHandlers/tx.js';
import { registerCjkSeg } from '../../localDb/registerCjkSeg.js';
import * as schema from '../../localDb/schema.js';
import { createTables } from './targetFixture.js';
import type { LegacyImportReply, LegacyImportReceipt } from '../../../shared/legacyOlumeImport.js';
import { assertSeparateSource } from '../isolation.js';
import { writePreflightReport } from '../export.js';
import { digest } from '../plan.js';
import { assertLegacyHistoryWritable } from '../guard.js';

let root = '';
vi.mock('electron', () => ({ app: { getPath: () => root } }));
vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => 'fixture-owner',
  dataOwnerStorageKey: () => 'a'.repeat(20),
  getActiveAppSession: () => ({ mode: 'local', dataOwnerId: 'fixture', generation: 1 }),
  isAppSessionBoundaryPending: () => false,
}));
const { ingestMedia } = await import('../../cindy-media/ingest.js');
const { resolveSafe } = await import('../../cindy-media/blobStore.js');
const { removeSessionRefs } = await import('../../cindy-media/ledger.js');
let db: Database.Database;
let controller: LegacyImportController;
let host: LegacyImportHost;
let scope: ImportScope;
let generation = 1;
let source: string;
let token: string;
let exported = '';
let exportTarget: string | undefined;
let ackLost = false;
let afterTx: (() => void) | undefined;
let beforeIngest: (() => Promise<void>) | undefined;
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aKk0AAAAASUVORK5CYII=',
  'base64',
);
function messages() {
  return [
    {
      id: 'user-one',
      role: 'user',
      content: '合成中文历史 ![remote](https://example.invalid/secret)',
      createdAt: 1000,
      attachments: [{ filename: 'note.txt', localPath: 'chat-one/note.txt', size: 3 }],
    },
    {
      id: 'assistant-one',
      role: 'assistant',
      content: '你好',
      reasoning: '合成推理',
      stopped: true,
      createdAt: 1001,
      attachments: [{ filename: 'image.png', localPath: 'chat-one/image.png', size: png.length }],
    },
  ];
}
function writeMessages(values: unknown[] = messages()) {
  fs.writeFileSync(
    path.join(source, 'conversations/chat-one.jsonl'),
    values.map((v) => JSON.stringify(v)).join('\n') + '\n',
  );
}
function ok(reply: LegacyImportReply): asserts reply is Extract<LegacyImportReply, { ok: true }> {
  expect(reply).toMatchObject({ ok: true });
  if (!reply.ok) throw new Error(reply.code);
}
async function chooseScan(sender = 1): Promise<void> {
  const chosen = await controller.handle(sender, { action: 'choose' });
  ok(chosen);
  token = chosen.token!;
  const scan = await controller.handle(sender, { action: 'scan', token });
  ok(scan);
}
async function imported(): Promise<LegacyImportReceipt> {
  const reply = await controller.handle(1, { action: 'import', token, key: 'chat:1' });
  ok(reply);
  return reply.receipts![0];
}
function count(table: string) {
  return (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
}
function sourceSnapshot() {
  return [
    'conversations.json',
    'conversations/chat-one.jsonl',
    'attachments/chat-one/note.txt',
    'attachments/chat-one/image.png',
  ].map((name) => ({
    name,
    hash: digest(fs.readFileSync(path.join(source, name))),
    mtime: fs.statSync(path.join(source, name)).mtimeMs,
  }));
}
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'olume-import-db-')));
  source = path.join(root, 'copy');
  fs.mkdirSync(path.join(source, 'conversations'), { recursive: true });
  fs.mkdirSync(path.join(source, 'attachments/chat-one'), { recursive: true });
  fs.writeFileSync(
    path.join(source, 'conversations.json'),
    JSON.stringify({
      version: 1,
      conversations: [
        { id: 'chat-one', title: '合成标题不进入报告', createdAt: 1000, updatedAt: 1001 },
      ],
    }),
  );
  writeMessages();
  fs.writeFileSync(path.join(source, 'attachments/chat-one/note.txt'), 'abc');
  fs.writeFileSync(path.join(source, 'attachments/chat-one/image.png'), png);
  db = new Database(':memory:');
  createTables(db);
  db.exec(
    fs.readFileSync(path.resolve(__dirname, '../../../../drizzle/0070_woozy_harpoon.sql'), 'utf8'),
  );
  db.exec(
    'ALTER TABLE media_refs ADD COLUMN label text; CREATE TABLE messages_fts_rows (fts_rowid INTEGER PRIMARY KEY, message_id TEXT UNIQUE); CREATE VIRTUAL TABLE messages_fts USING fts5(message_id UNINDEXED, session_id UNINDEXED, role UNINDEXED, content);',
  );
  registerCjkSeg(db);
  const ledger = drizzle(db, { schema });
  generation = 1;
  exported = '';
  ackLost = false;
  afterTx = undefined;
  beforeIngest = undefined;
  exportTarget = path.join(root, 'report.json');
  scope = {
    key: 'owner-a',
    journalRoot: path.join(root, 'journal'),
    assertSourceIsolated: (selected) =>
      assertSeparateSource(selected, [
        path.join(root, 'journal'),
        path.join(root, 'tasks'),
        path.join(root, 'cindy-media'),
      ]),
    assertCurrent: () => {
      if (generation !== 1) throw new ImportFailure('OWNER_CHANGED');
    },
    db: {
      queryOne: async <T>(sql: string, params: unknown[] = []) =>
        db.prepare(sql).get(...params) as T | undefined,
      exec: async (sql, params = []) => db.prepare(sql).run(...params),
      tx: async <T>(name: string, args: unknown) => {
        const result = tx(db, { name, args });
        afterTx?.();
        if (ackLost) {
          ackLost = false;
          throw new Error('lost ack');
        }
        return result as T;
      },
    },
    workspace: (id) => {
      const target = path.join(root, 'tasks', id);
      fs.mkdirSync(target, { recursive: true });
      return target;
    },
    ingest: async (buffer, mimeType, id, check) => {
      await beforeIngest?.();
      check();
      const result = await ingestMedia(
        {
          buffer,
          mimeType,
          refs: [{ refKind: 'import', refId: id, originSessionId: id, originKind: 'user' }],
          assertStillValid: check,
          refCompensationScope: {
            journalDir: path.join(root, 'compensation'),
            ownerStorageKey: 'a'.repeat(20),
            assertStillValid: check,
          },
        },
        ledger,
      );
      return { url: result.url, filePath: resolveSafe(result.url).absPath };
    },
    removeRefs: async (id) => {
      await removeSessionRefs(id, ledger);
    },
    changed: () => {},
    lock: async (_id, task) => {
      fs.mkdirSync(scope.journalRoot, { recursive: true });
      return task();
    },
  };
  host = {
    capture: () => {
      scope.assertCurrent();
      return scope;
    },
    choose: async () => source,
    export: async (_sender, sourceRoot, report, check) => {
      if (!exportTarget) return;
      await check();
      writePreflightReport(sourceRoot, exportTarget, report, scope.assertCurrent);
      exported = report;
    },
  };
  controller = new LegacyImportController(host);
});
afterEach(() => {
  controller.reset();
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('旧 OLume Chat 导入闭环', () => {
  it('Given 来源变动使准备中断 When 重新选副本扫描并重试 Then 可导入新快照且旧暂存引用不重复', async () => {
    await chooseScan();
    beforeIngest = async () =>
      writeMessages([{ ...messages()[0], content: '稳定后的新副本' }, messages()[1]]);
    expect(await controller.handle(1, { action: 'import', token, key: 'chat:1' })).toEqual({
      ok: false,
      code: 'SOURCE_CHANGED',
    });
    beforeIngest = undefined;
    await chooseScan();
    expect((await imported()).state).toBe('committed');
    expect(count('sessions')).toBe(1);
    expect(count('media_refs')).toBe(1);
    expect(
      (db.prepare("SELECT content FROM messages WHERE role='user'").get() as { content: string })
        .content,
    ).toContain('稳定后的新副本');
  });

  it('Given 两段具名 Chat When 本地按标题选择第二段 Then 目标正确且导出不含标题日期正文', async () => {
    fs.writeFileSync(
      path.join(source, 'conversations.json'),
      JSON.stringify({
        version: 1,
        conversations: [
          { id: 'chat-one', title: '第一段合成历史', createdAt: 1000, updatedAt: 1001 },
          { id: 'chat-two', title: '第二段合成历史', createdAt: 2000, updatedAt: 2001 },
        ],
      }),
    );
    fs.writeFileSync(
      path.join(source, 'conversations/chat-two.jsonl'),
      JSON.stringify({
        id: 'second-user',
        role: 'user',
        content: '所选第二段正文',
        createdAt: 2000,
      }) + '\n',
    );
    const chosen = await controller.handle(1, { action: 'choose' });
    ok(chosen);
    token = chosen.token!;
    const scan = await controller.handle(1, { action: 'scan', token });
    ok(scan);
    expect(scan.preview!.chats[1]).toMatchObject({
      key: 'chat:2',
      title: '第二段合成历史',
      createdAt: 2000,
      eligible: true,
    });
    ok(await controller.handle(1, { action: 'export', token }));
    expect(exported).not.toContain('合成历史');
    expect(exported).not.toContain('createdAt');
    expect(exported).not.toContain('所选第二段正文');
    ok(await controller.handle(1, { action: 'import', token, key: 'chat:2' }));
    expect(db.prepare('SELECT title FROM sessions').get()).toEqual({ title: '第二段合成历史' });
    expect(
      (db.prepare('SELECT content FROM messages').get() as { content: string }).content,
    ).toContain('所选第二段正文');
  });
  it('Given 事务提交间隙来源变化 When 最后复核 Then 只撤回新任务并保留原始来源', async () => {
    await chooseScan();
    afterTx = () => writeMessages([{ ...messages()[0], content: '旧版仍在写' }]);
    expect(await controller.handle(1, { action: 'import', token, key: 'chat:1' })).toEqual({
      ok: false,
      code: 'SOURCE_CHANGED',
    });
    expect(db.prepare('SELECT status FROM sessions').get()).toEqual({ status: 'deleted' });
    expect(fs.readFileSync(path.join(source, 'conversations/chat-one.jsonl'), 'utf8')).toContain(
      '旧版仍在写',
    );
    const records = await controller.handle(1, { action: 'list' });
    ok(records);
    expect(records.receipts![0].state).toBe('undone');
  });

  it('Given 报告保存目标位于源内或经符号链接绕入 When 导出 Then 拒绝覆盖旧数据', async () => {
    await chooseScan();
    const before = sourceSnapshot();
    for (const target of ['conversations.json', 'attachments/chat-one/image.png']) {
      exportTarget = path.join(source, target);
      expect(await controller.handle(1, { action: 'export', token })).toEqual({
        ok: false,
        code: 'SOURCE_TARGET_OVERLAP',
      });
    }
    const alias = path.join(root, 'source-alias');
    fs.symlinkSync(source, alias, 'junction');
    exportTarget = path.join(alias, 'report.json');
    expect(await controller.handle(1, { action: 'export', token })).toEqual({
      ok: false,
      code: 'SOURCE_TARGET_OVERLAP',
    });
    expect(sourceSnapshot()).toEqual(before);
    expect(fs.existsSync(path.join(source, 'report.json'))).toBe(false);
  });
  it('Given 来源与目标目录重叠 When 选择副本 Then 在创建目标目录前拒绝', async () => {
    host.choose = async () => root;
    expect(await controller.handle(1, { action: 'choose' })).toEqual({
      ok: false,
      code: 'SOURCE_TARGET_OVERLAP',
    });
    expect(fs.existsSync(path.join(root, 'journal'))).toBe(false);
    expect(count('sessions')).toBe(0);
  });
  it('Given 原生保存取消或扫描后源已变 When 导出 Then 不落报告', async () => {
    await chooseScan();
    exportTarget = undefined;
    ok(await controller.handle(1, { action: 'export', token }));
    expect(exported).toBe('');
    exportTarget = path.join(root, 'report.json');
    writeMessages([{ ...messages()[0], content: '变更' }]);
    expect(await controller.handle(1, { action: 'export', token })).toEqual({
      ok: false,
      code: 'SOURCE_CHANGED',
    });
    expect(fs.existsSync(exportTarget)).toBe(false);
  });

  it('Given 完整 Chat 和附件 When 通过 IPC 业务入口导入 Then 可读、可搜索、媒体入账且来源零修改', async () => {
    const before = sourceSnapshot();
    await chooseScan();
    ok(await controller.handle(1, { action: 'export', token }));
    expect(exported).not.toContain(source);
    expect(exported).not.toContain('合成标题');
    expect(exported).not.toContain('example.invalid');
    const receipt = await imported();
    expect(receipt.state).toBe('committed');
    expect(count('sessions')).toBe(1);
    expect(count('messages')).toBe(2);
    const rows = db.prepare('SELECT content FROM messages ORDER BY created_at').all() as {
      content: string;
    }[];
    expect(JSON.parse(rows[0].content).text).toContain('合成中文历史');
    expect(fs.readFileSync(JSON.parse(rows[0].content).files[0].path, 'utf8')).toBe('abc');
    const response = JSON.parse(rows[1].content) as string;
    expect(response).toContain('合成推理');
    expect(response).toContain('"stopped": true');
    const url = response.match(/cindy-media:\/\/[^)]+/)![0];
    expect(fs.readFileSync(resolveSafe(url).absPath)).toEqual(png);
    expect(count('media_refs')).toBe(1);
    expect(
      db
        .prepare("SELECT message_id FROM messages_fts WHERE messages_fts MATCH '中 文 历 史'")
        .all(),
    ).toHaveLength(1);
    expect(sourceSnapshot()).toEqual(before);
    expect(() => assertLegacyHistoryWritable(receipt.id)).toThrow();
    expect(() => assertLegacyHistoryWritable('ordinary-task')).not.toThrow();
    ok(await controller.handle(1, { action: 'undo', id: receipt.id }));
    expect(db.prepare('SELECT status FROM sessions').get()).toEqual({ status: 'deleted' });
    expect(sourceSnapshot()).toEqual(before);
    expect(count('media_refs')).toBe(1);
  });
  it('Given 相同副本 When 重复导入或重启后再导入 Then 只有同一个目标和附件引用', async () => {
    await chooseScan();
    const first = await imported();
    expect(await imported()).toEqual(first);
    controller = new LegacyImportController(host);
    await chooseScan();
    expect(await imported()).toEqual(first);
    expect(count('sessions')).toBe(1);
    expect(count('media_refs')).toBe(1);
  });
  it('Given 事务已提交但响应丢失 When 重启恢复 Then 对账找到原任务而非删除附件或复制任务', async () => {
    await chooseScan();
    ackLost = true;
    expect(await controller.handle(1, { action: 'import', token, key: 'chat:1' })).toEqual({
      ok: false,
      code: 'IMPORT_FAILED',
    });
    controller = new LegacyImportController(host);
    const recovered = await controller.handle(1, { action: 'list' });
    ok(recovered);
    expect(recovered.receipts![0].state).toBe('committed');
    await chooseScan();
    await imported();
    expect(count('sessions')).toBe(1);
    expect(count('media_refs')).toBe(1);
  });
  it.each(['edit', 'missing'] as const)(
    'Given 扫描后来源 %s When 导入 Then 拒绝写目标',
    async (change) => {
      await chooseScan();
      if (change === 'edit')
        writeMessages([{ ...messages()[0], content: '已变化' }, messages()[1]]);
      else fs.unlinkSync(path.join(source, 'attachments/chat-one/image.png'));
      expect(await controller.handle(1, { action: 'import', token, key: 'chat:1' })).toEqual({
        ok: false,
        code: 'SOURCE_CHANGED',
      });
      expect(count('sessions')).toBe(0);
      expect(count('media_refs')).toBe(0);
    },
  );
  it('Given 写目标附件时旧版修改来源 When 提交前复核 Then 拒绝任务提交并保留可核验中断回执', async () => {
    await chooseScan();
    beforeIngest = async () => {
      writeMessages([{ ...messages()[0], content: '并发写' }, messages()[1]]);
    };
    expect(await controller.handle(1, { action: 'import', token, key: 'chat:1' })).toEqual({
      ok: false,
      code: 'SOURCE_CHANGED',
    });
    expect(count('sessions')).toBe(0);
    const list = await controller.handle(1, { action: 'list' });
    ok(list);
    expect(list.receipts![0].state).toBe('interrupted');
    ok(await controller.handle(1, { action: 'undo', id: list.receipts![0].id }));
    expect(count('media_refs')).toBe(0);
  });
  it('Given 准备中取消 When 重启后重试 Then 不留下半个任务', async () => {
    await chooseScan();
    beforeIngest = async () => {
      await controller.handle(1, { action: 'cancel', token });
    };
    expect(await controller.handle(1, { action: 'import', token, key: 'chat:1' })).toEqual({
      ok: false,
      code: 'CANCELLED',
    });
    expect(count('sessions')).toBe(0);
    beforeIngest = undefined;
    controller = new LegacyImportController(host);
    await chooseScan();
    expect((await imported()).state).toBe('committed');
    expect(count('sessions')).toBe(1);
  });
  it('Given 窗口令牌 When 另一个窗口或任意路径请求 When 调用 Then 拒绝且无目标写入', async () => {
    await chooseScan();
    expect(await controller.handle(2, { action: 'scan', token })).toEqual({
      ok: false,
      code: 'PREVIEW_EXPIRED',
    });
    expect(await controller.handle(1, { action: 'choose', sourcePath: source })).toEqual({
      ok: false,
      code: 'INVALID_REQUEST',
    });
    controller.release(1);
    expect(await controller.handle(1, { action: 'scan', token })).toEqual({
      ok: false,
      code: 'PREVIEW_EXPIRED',
    });
    expect(count('sessions')).toBe(0);
  });
  it('Given owner 在准备中切换 When 继续导入 Then 不向新 owner 或旧任务写入', async () => {
    await chooseScan();
    beforeIngest = async () => {
      generation++;
    };
    expect(await controller.handle(1, { action: 'import', token, key: 'chat:1' })).toEqual({
      ok: false,
      code: 'OWNER_CHANGED',
    });
    expect(count('sessions')).toBe(0);
    expect(count('media_refs')).toBe(0);
  });
  it('Given 已导入内容被编辑 When 撤销 Then 保留用户修改', async () => {
    await chooseScan();
    const item = await imported();
    db.prepare('UPDATE messages SET content=? WHERE role=?').run(
      JSON.stringify('用户修改'),
      'assistant',
    );
    expect(await controller.handle(1, { action: 'undo', id: item.id })).toEqual({
      ok: false,
      code: 'TARGET_CHANGED',
    });
    expect(db.prepare('SELECT status FROM sessions').get()).toEqual({ status: 'active' });
  });
  it('Given Chat 包含工具活动 When 扫描 Then 明确阻止导入', async () => {
    writeMessages([{ ...messages()[0], toolActivities: [{ name: 'shell', result: '不可运行' }] }]);
    const chosen = await controller.handle(1, { action: 'choose' });
    ok(chosen);
    token = chosen.token!;
    const scan = await controller.handle(1, { action: 'scan', token });
    ok(scan);
    expect(scan.preview!.chats[0]).toMatchObject({
      eligible: false,
      reasons: ['UNSUPPORTED_MESSAGE'],
    });
    expect(count('sessions')).toBe(0);
  });
});

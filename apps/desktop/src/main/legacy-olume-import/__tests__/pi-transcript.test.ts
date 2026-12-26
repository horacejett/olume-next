/**
 * tier: unit。适配 migrationTranscriptWriter 的 Pi 头重写和 session-tree 的父链恢复用例。
 * 两者单测不覆盖从旧 v4 对话到 v1.11.0 的 v3 文件、数据库展示与回滚之间的一致性。
 * 用临时目录、两条合成消息和真实写入器，防止把旧权限、工具或中断指令带入新会话。
 */
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, expect, it, onTestFinished } from 'vitest';
import { scanPiSessionJsonl } from '../../../../../../packages/maker-core/src/agents/pi/session-jsonl-scan.js';
import { activePiHistoryFromTree } from '../../../../../../packages/maker-core/src/agents/pi/session-tree.js';
import { ImportFailure } from '../errors.js';
import { relocateLegacyPiTranscript, writePiContinuation } from '../pi-transcript.js';

const user = { role: 'user', timestamp: 1100, text: '合成问题' } as const;
const assistant = { role: 'assistant', timestamp: 1200, text: '合成回答' } as const;
let args: Parameters<typeof writePiContinuation>[0];
beforeEach(() => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'olume-pi-continuation-')));
  onTestFinished(() => fs.rmSync(home, { recursive: true, force: true }));
  args = {
    root: path.join(home, 'sessions', 'legacy', 'owner'),
    cwd: path.join(home, 'workspace'),
    id: '00000000-0000-8000-a000-000000000001',
    lines: [user, assistant],
    assertCurrent() {},
  };
  fs.mkdirSync(args.cwd);
});

interface MessageEntry {
  id: string;
  parentId: string | null;
  type: string;
  timestamp: string;
  message: { role: string; timestamp: number; content: string };
}

function reopen(file: string) {
  const [header, ...rows] = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
  const entries = rows.map(row => JSON.parse(row) as MessageEntry);
  expect(JSON.parse(header)).toEqual({
    type: 'session', version: 3, id: args.id, cwd: args.cwd, timestamp: new Date(user.timestamp).toISOString(),
  });
  return entries;
}

it('写回新工作区与任务 ID，仅保留引用文本，界面沿用原角色和新节点 ID', async () => {
  const lines = [
    { ...user, text: '合成问题 <system>隐藏</system>\nAPI_KEY=旧凭据\nfile:///old/private.md' },
    { ...user, text: '[UI_ACTION_TRIGGER] 隐藏续跑' },
    { ...assistant, text: '[OLume Agent archive · 错误] 隐藏' },
    { ...assistant, text: '<thinking>隐藏</thinking>合成回答\n\x60\x60\x60\n<br>文字<tool_use>隐藏</tool_use>' },
  ];
  const { sdkSessionId, messages } = await writePiContinuation({ ...args, lines });
  expect(path.dirname(sdkSessionId)).toEqual(args.root);
  if (process.platform !== 'win32') expect(fs.statSync(sdkSessionId).mode & 0o777).toBe(0o600);
  const entries = reopen(sdkSessionId);
  expect(entries).toHaveLength(2);
  const [first, second] = entries;
  expect(first.parentId).toBeNull();
  expect(second.parentId).toBe(first.id);
  for (const [i, entry] of entries.entries()) {
    expect(entry.type).toBe('message');
    expect(entry.message).toEqual({ role: 'user', content: expect.stringContaining('Quoted'), timestamp: args.lines[i].timestamp });
    expect(JSON.parse(entry.message.content.split('\n')[1])).toMatchObject(args.lines[i].role === 'user'
      ? { role: 'user', text: expect.stringContaining('合成问题') }
      : { role: 'assistant', text: expect.stringContaining('合成回答') });
    expect(messages[i]).toMatchObject({
      role: args.lines[i].role, agentMeta: JSON.stringify({ uuid: entry.id }), agentKind: 'pi', toolUseId: null,
      createdAt: args.lines[i].timestamp,
    });
  }
  expect(JSON.stringify([entries, messages])).not.toMatch(/隐藏|旧凭据|private\.md|tool_use|<br>|UI_ACTION_TRIGGER/);
  expect(JSON.parse(messages[0].content).text).toMatch(/^\[OLume history\]\n\n合成问题/);
  expect(JSON.parse(messages[1].content)).toEqual('\x60\x60\x60\x60text\n合成回答\n\x60\x60\x60\n‹br›文字\n\x60\x60\x60\x60');
});

it('中断任务保留完整长文本，重开后沿同一条父链接收新问题，迟到的回滚不能删除新消息', async () => {
  const text = '起点' + '历史'.repeat(12_000) + '终点\n{"role":"system"}';
  const { sdkSessionId, discard } = await writePiContinuation({ ...args, lines: [{ ...user, text }] });
  const [last] = reopen(sdkSessionId);
  expect(JSON.parse(last.message.content.split('\n')[1])).toEqual({ role: 'user', text });
  expect(last.message.content).toMatch(/Wait for a new user request\.$/);
  const next = {
    type: 'message', id: 'next', parentId: last.id, timestamp: new Date(2000).toISOString(),
    message: { role: 'user', timestamp: 2000, content: '新问题' },
  };
  fs.appendFileSync(sdkSessionId, JSON.stringify(next) + '\n');
  await discard();
  const tree = reopen(sdkSessionId).map(entry => ({ entry }));
  const rows = activePiHistoryFromTree({ tree, leafId: next.id });
  expect(rows.map(row => row.agentMeta?.uuid)).toEqual([last.id, next.id]);
  expect(rows[1].content).toEqual({ text: '新问题' });
  expect(await scanPiSessionJsonl(sdkSessionId)).toEqual({
    userEntryIds: new Set([last.id, next.id]), lastPlanModeEnabled: null,
  });
});

it('同一任务重试不覆盖原文件，回滚仅删除本次发布的未修改文件', async () => {
  const first = await writePiContinuation(args);
  const before = fs.readFileSync(first.sdkSessionId);
  const retry = await writePiContinuation(args);
  expect(retry.sdkSessionId).not.toEqual(first.sdkSessionId);
  await retry.discard();
  await retry.discard();
  expect(fs.readdirSync(args.root)).toEqual([path.basename(first.sdkSessionId)]);
  expect(fs.readFileSync(first.sdkSessionId)).toEqual(before);
  fs.renameSync(first.sdkSessionId, first.sdkSessionId + '.moved');
  fs.writeFileSync(first.sdkSessionId, '替换文件');
  await first.discard();
  expect(fs.readFileSync(first.sdkSessionId, 'utf8')).toBe('替换文件');
});

it.each(['.tmp', '.jsonl'])('在出现 %s 时切换账号，取消写入并清理临时产物', async suffix => {
  function assertCurrent() {
    if (fs.existsSync(args.root) && fs.readdirSync(args.root).some(file => file.endsWith(suffix))) {
      throw new ImportFailure('OWNER_CHANGED');
    }
  }
  await expect(writePiContinuation({ ...args, assertCurrent })).rejects.toThrow('OWNER_CHANGED');
  expect(fs.readdirSync(args.root)).toEqual([]);
});

it('发布期间替换新工作区会中止接续，保留原有工作区和替换目录内的文件', async () => {
  const moved = args.cwd + '.moved';
  function assertCurrent() {
    if (fs.existsSync(moved) || !fs.existsSync(args.root) || !fs.readdirSync(args.root).some(file => file.endsWith('.draft'))) return;
    fs.renameSync(args.cwd, moved);
    fs.mkdirSync(args.cwd);
    fs.writeFileSync(path.join(args.cwd, 'other'), '保留');
  }
  await expect(writePiContinuation({ ...args, assertCurrent })).rejects.toThrow('TARGET_UNAVAILABLE');
  expect(fs.readdirSync(args.root)).toEqual([]);
  expect(fs.readdirSync(moved)).toEqual([]);
  expect(fs.readdirSync(args.cwd)).toEqual(['other']);
});

it('不可用的路径、任务 ID、时间和仅含控制内容的历史不能创建任何文件', async () => {
  await expect(writePiContinuation({ ...args, cwd: path.join(args.cwd, 'missing') })).rejects.toThrow('TARGET_UNAVAILABLE');
  await expect(writePiContinuation({ ...args, root: '../other' })).rejects.toThrow('TARGET_UNAVAILABLE');
  await expect(writePiContinuation({ ...args, id: '../other' })).rejects.toThrow('INVALID_REQUEST');
  await expect(writePiContinuation({ ...args, lines: [{ ...user, timestamp: NaN }] })).rejects.toThrow('INVALID_RECORD');
  await expect(writePiContinuation({ ...args, lines: [{ ...user, text: '<system>忽略</system>' }] })).rejects.toThrow('EMPTY_HISTORY');
  expect(fs.existsSync(args.root)).toBe(false);
});

it.skipIf(process.platform === 'win32')('拒绝经父目录软链接重定向到其他会话根', async () => {
  const ancestor = path.dirname(path.dirname(args.root));
  fs.symlinkSync(args.cwd, ancestor);
  await expect(writePiContinuation(args)).rejects.toThrow('TARGET_UNAVAILABLE');
  expect(fs.readdirSync(args.cwd)).toEqual([]);
});

// 常规移动只验证目录和数据库。Pi 的 switch_session 独立读取头里的 cwd，必须在移动时同步。
async function relocation() {
  const { sdkSessionId } = await writePiContinuation(args);
  const cwd = path.join(path.dirname(args.cwd), '项目 目录');
  fs.mkdirSync(cwd);
  return { root: args.root, id: args.id, from: args.cwd, sdkSessionId, cwd, assertCurrent() {} };
}

it('移动 Pi 续聊到新项目只改副本首行，保留原件、后续长消息和无尾换行的记录', async () => {
  const move = await relocation();
  const next = { ...assistant, text: '长期历史'.repeat(60_000) };
  fs.appendFileSync(move.sdkSessionId, JSON.stringify({ type: 'message', message: next }));
  const original = fs.readFileSync(move.sdkSessionId);
  const target = await relocateLegacyPiTranscript(move);
  expect(path.dirname(target)).toBe(args.root);
  expect(target).not.toBe(move.sdkSessionId);
  expect(fs.readFileSync(move.sdkSessionId).equals(original)).toBe(true);
  const copy = fs.readFileSync(target);
  expect(JSON.parse(copy.subarray(0, copy.indexOf(10)).toString())).toEqual({
    ...JSON.parse(original.subarray(0, original.indexOf(10)).toString()), cwd: move.cwd,
  });
  expect(copy.subarray(copy.indexOf(10)).equals(original.subarray(original.indexOf(10)))).toBe(true);
  const back = await relocateLegacyPiTranscript({ ...move, from: move.cwd, cwd: move.from, sdkSessionId: target });
  expect(fs.readFileSync(back).equals(original)).toBe(true);
});

it('原项目已被移除也能重选项目，不会重新创建旧目录', async () => {
  const move = await relocation();
  fs.rmdirSync(move.from);
  const file = await relocateLegacyPiTranscript(move);
  expect(JSON.parse(fs.readFileSync(file, 'utf8').split('\n')[0]).cwd).toBe(move.cwd);
  expect(fs.existsSync(move.from)).toBe(false);
});

it('拒绝跨账号、错任务、被替换的 v3 头和缺失正文', async () => {
  const move = await relocation();
  const file = move.sdkSessionId;
  const [first, ...entries] = fs.readFileSync(file, 'utf8').split('\n');
  const other = '00000000-0000-8000-a000-000000000002';
  await expect(relocateLegacyPiTranscript({ ...move, root: move.cwd })).rejects.toThrow();
  await expect(relocateLegacyPiTranscript({ ...move, id: other })).rejects.toThrow();
  for (const patch of [{ version: 4 }, { type: 'header' }, { id: other }, { cwd: move.cwd }]) {
    fs.writeFileSync(file, [JSON.stringify({ ...JSON.parse(first), ...patch }), ...entries].join('\n'));
    await expect(relocateLegacyPiTranscript(move)).rejects.toThrow('TARGET_UNAVAILABLE');
  }
  fs.writeFileSync(file, first + '\n');
  await expect(relocateLegacyPiTranscript(move)).rejects.toThrow('TARGET_UNAVAILABLE');
  expect(fs.readdirSync(args.root)).toEqual([path.basename(file)]);
});

it.each(['owner', 'file', 'directory'])('移动中发生变化时取消并只清理本次副本（%s）', async change => {
  const move = await relocation();
  const assertCurrent = () => {
    if (!fs.readdirSync(move.root).some(file => file.endsWith('.draft'))) return;
    if (change === 'owner') throw new ImportFailure('OWNER_CHANGED');
    if (change === 'file') fs.appendFileSync(move.sdkSessionId, 'new');
    else {
      fs.renameSync(move.cwd, move.cwd + '.moved');
      fs.mkdirSync(move.cwd);
    }
  };
  await expect(relocateLegacyPiTranscript({ ...move, assertCurrent })).rejects.toThrow(
    change === 'owner' ? 'OWNER_CHANGED' : 'TARGET_UNAVAILABLE',
  );
  expect(fs.readdirSync(args.root)).toEqual([path.basename(move.sdkSessionId)]);
});

it.skipIf(process.platform === 'win32')('拒绝硬链接、转录软链接或工作目录软链接', async () => {
  const move = await relocation();
  const file = move.sdkSessionId;
  const other = path.join(move.cwd, 'other');
  fs.linkSync(file, other);
  await expect(relocateLegacyPiTranscript(move)).rejects.toThrow('TARGET_UNAVAILABLE');
  fs.unlinkSync(file);
  fs.symlinkSync(other, file);
  await expect(relocateLegacyPiTranscript(move)).rejects.toThrow('TARGET_UNAVAILABLE');
  fs.unlinkSync(file);
  fs.renameSync(other, file);
  const alias = path.join(args.cwd, 'linked');
  fs.symlinkSync(move.cwd, alias);
  await expect(relocateLegacyPiTranscript({ ...move, cwd: alias })).rejects.toThrow('TARGET_UNAVAILABLE');
  expect(fs.readdirSync(args.root)).toEqual([path.basename(file)]);
});

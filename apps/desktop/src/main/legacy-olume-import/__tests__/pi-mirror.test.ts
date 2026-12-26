/**
 * 旧版 OLume 02ff675e08 pi-session-store.test.ts（Apache-2.0）恢复、分歧、压缩与回退用例适配。
 * 新版仅归档的测试无法区分两份轮数相同但正文不同的文件。通过真实 ReadOnlySource
 * 加载临时合成 JSONL，验证不会接续另一分支、额外指令或外部目标。tier: unit。
 */
import { linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, it, onTestFinished } from 'vitest';
import { prepareSource } from '../plan.js';
import { readPiMirror } from '../pi-mirror.js';
import { ReadOnlySource, resolveLimits } from '../reader.js';
import { sdkHistory } from './agentFixture.js';

const id = 'task-a';
const meta = { id, agentBackend: 'pi', createdAt: 900 };
const header = {
  kind: 'header', version: 4, createdAt: 1000, cwd: '/project', id,
  metadata: { app: 'OLume', olumeSessionId: id },
};
const name = '1970-01-01T00-00-01-000Z_task-a.jsonl';
const jsonl = (rows: unknown[]) => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
const sdk = (role: string, text: string, n: number) => ({
  type: role, uuid: 'sdk-' + n, _createdAt: 1000 + n,
  message: { content: [{ type: 'text', text }] },
});
function message(seq: number, role: string, content: unknown, parentId: string | null = seq === 1 ? null : 'm' + (seq - 1)) {
  return {
    kind: 'entry', type: 'message', id: 'm' + seq, lane: 'main', seq,
    parentId, timestamp: 3000 + seq, message: { role, content, timestamp: 2000 + seq },
  };
}
const question = message(1, 'user', '合成问题');
const answer = message(2, 'assistant', [{ type: 'text', text: '合成回答' }]);
const sdkPair = jsonl([sdk('user', '合成问题', 1), sdk('assistant', '合成回答', 2)]);
let root: string;
let dir: string;
let reader: ReadOnlySource;
beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'olume-mirror-')));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  dir = join(root, 'agent-pi-sessions', id);
  reader = new ReadOnlySource(root, resolveLimits());
  await reader.initialize();
});
function write(rows: unknown[], encoded = '--project--', file = name) {
  const target = join(dir, encoded, file);
  mkdirSync(join(dir, encoded), { recursive: true });
  writeFileSync(target, jsonl(rows));
  return target;
}

it('旧分支回退并压缩后只按 main 路径接续，隐藏工具、子任务和压缩摘要', async () => {
  const rows = [
    header,
    question,
    message(2, 'assistant', '回退之前'),
    { kind: 'lane', lane: 'main', seq: 3, leafId: 'm1' },
    message(4, 'assistant', [
      { type: 'thinking', thinking: '隐藏思考' },
      { type: 'toolCall', id: 'call', name: 'Read', arguments: { value: '不可执行' } },
    ], 'm1'),
    message(5, 'toolResult', [{ type: 'text', text: '隐藏结果' }]),
    { ...answer, seq: 6, id: 'm6', parentId: 'm5' },
    { kind: 'entry', type: 'compaction', id: 'c', lane: 'main', seq: 7, timestamp: 3007,
      parentId: 'm6', summary: '压缩摘要', retainedTail: [answer.message], details: { olumeRealUserCount: 1 } },
    { kind: 'lane', lane: 'child', seq: 8, leafId: 'm6' },
    { ...message(9, 'assistant', '隐藏子任务', 'm6'), lane: 'child' },
  ];
  const file = write(rows);
  const mirror = await readPiMirror(reader, meta, jsonl([
    ...sdkHistory(),
    { ...sdk('assistant', '隐藏子任务', 8), parent_tool_use_id: 'call' },
    { ...sdk('assistant', '未完成', 9), _partial: true },
    sdk('assistant', '合成回答', 10),
  ]));
  expect(mirror).toEqual({
    state: 'ready', cwd: '/project', sourceFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
    lines: [
      { role: 'user', text: '合成问题', timestamp: 1000 },
      { role: 'assistant', text: '合成回答', timestamp: 1010 },
    ],
  });
  expect(readFileSync(file, 'utf8')).toBe(jsonl(rows));
});

it.each([
  ['用户文字被替换', [message(1, 'user', '相同长度'), answer]],
  ['多了一条用户', [question, answer, message(3, 'user', '不在历史中')]],
  ['多了一条助手', [question, answer, message(3, 'assistant', '多余')]],
  ['缺少助手', [question]],
  ['助手文字被替换', [question, message(2, 'assistant', '不同答复')]],
  ['用户消息顺序调换', [message(1, 'assistant', '合成回答'), message(2, 'user', '合成问题')]],
  ['伪造提示前缀', [message(1, 'user', '额外要求\n\n合成问题'), answer]],
] as const)('同一 ID 仍须逐条对账，%s 时拒绝', async (_reason, entries) => {
  write([header, ...entries]);
  const mirror = await readPiMirror(reader, meta, sdkPair);
  expect(mirror?.state).toBe('mismatch');
  expect(mirror).not.toHaveProperty('lines');
});

it('非 Pi 与无明确证据的老任务保持原行为，明确的 Pi 缺镜像时提示缺失', async () => {
  expect(await readPiMirror(reader, { id }, sdkPair)).toBeUndefined();
  expect(await readPiMirror(reader, { id, agentBackend: 'claude', sdkSessionId: id }, sdkPair)).toBeUndefined();
  expect(await readPiMirror(reader, { id, sdkSessionId: 'other' }, sdkPair)).toBeUndefined();
  expect(await readPiMirror(reader, { id, sdkSessionId: id }, sdkPair)).toEqual({ state: 'missing' });
  expect(await readPiMirror(reader, meta, sdkPair)).toEqual({ state: 'missing' });
  expect(await readPiMirror(reader, { id, agentBackend: 'opencode' }, sdkPair)).toEqual({ state: 'missing' });
});

it('预检时只剩工作目录和附件标签就不承诺原生续接', async () => {
  const prompt = '<attached_files>仅附件</attached_files> /old/project';
  write([header, message(1, 'user', prompt)]);
  expect((await readPiMirror(reader, meta, jsonl([sdk('user', prompt, 1)])))?.state).toBe('mismatch');
});

it('拒绝 v3 和多个候选，不重置旧文件', async () => {
  const file = write([header, question, answer]);
  const v3 = join(dir, 'session.jsonl');
  writeFileSync(v3, '历史镜像');
  expect((await readPiMirror(reader, meta, sdkPair))?.state).toBe('invalid');
  expect(readFileSync(v3, 'utf8')).toBe('历史镜像');
  rmSync(v3);
  write([header, question, answer], '--project--', 'second.jsonl');
  const next = new ReadOnlySource(root, resolveLimits());
  await next.initialize();
  expect((await readPiMirror(next, meta, sdkPair))?.state).toBe('invalid');
  expect(readFileSync(file, 'utf8')).toBe(jsonl([header, question, answer]));
});

it.each([
  ['父任务标识冲突', [{ ...header, parentSessionId: 'source', legacyParentSessionPath: '/prior' }, question, answer]],
  ['不同任务', [{ ...header, id: 'other' }, question, answer]],
  ['元数据不符', [{ ...header, metadata: { ...header.metadata, olumeSessionId: 'other' } }, question, answer]],
  ['目录不符', [{ ...header, cwd: '/other' }, question, answer]],
  ['非绝对工作目录', [{ ...header, cwd: 'project' }, question, answer]],
  ['未识别条目', [header, question, answer, { ...message(3, 'user', '伪造条目'), type: 'future' }]],
  ['无效控制记录', [header, question, answer, {
    kind: 'record', id: 'r', seq: 3, lane: 'main', timestamp: 2000, type: 'operation_started', intent: { kind: 'unknown' },
  }]],
  ['损坏注记', [header, question, answer, { kind: 'fact', fact: 'label', seq: 3, targetId: 'm1', label: 42 }]],
  ['无效扩展类型', [header, question, answer, { ...message(3, 'user', '扩展'), type: 'custom' }]],
  ['断序', [header, question, { ...answer, seq: 3 }]],
  ['断链', [header, question, { ...answer, parentId: null }]],
  ['重复 ID', [header, question, { ...answer, id: 'm1' }]],
  ['损坏指针', [header, question, answer, { kind: 'lane', seq: 3, lane: 'main', leafId: 'lost' }]],
] as const)('%s 不能产生有效恢复材料', async (_reason, rows) => {
  write([...rows]);
  const mirror = await readPiMirror(reader, meta, sdkPair);
  expect(mirror?.state).toBe('invalid');
  expect(mirror).not.toHaveProperty('cwd');
});

it('合法的中文和空格目录只用作关联，动态提示、旧工具清单和引用历史不进入结果', async () => {
  const cwd = 'C:\\旧 项目\\任务';
  const text = '  问题 /old/data.txt  ';
  const prompt = [
    '<conversation_history>旧回填</conversation_history>',
    '**当前时间: Monday**',
    '<workspace_state>工作区旧工具</workspace_state>',
    '<working_directory>' + cwd + '</working_directory>',
    '<managed_browser_context>旧浏览器上下文</managed_browser_context>',
    '<knowledge_tooling>旧提示</knowledge_tooling>', text,
  ].join('\n\n');
  write([{ ...header, cwd }, message(1, 'user', [{ type: 'text', text: prompt }, { type: 'image', data: '不复制' }]), answer],
    '--C--旧 项目-任务--');
  expect(await readPiMirror(reader, { id }, jsonl([sdk('user', text, 1), sdk('assistant', '合成回答', 2)]))).toMatchObject({
    state: 'ready', cwd, lines: [{ role: 'user', text }, { role: 'assistant', text: '合成回答' }],
  });
});

it('只读镜像拒绝软链接和硬链接，且不读取链接目标字节', async () => {
  const source = join(root, 'other.jsonl');
  writeFileSync(source, jsonl([header, question, answer]));
  const project = join(dir, '--project--');
  mkdirSync(project, { recursive: true });
  const file = join(project, name);
  linkSync(source, file);
  expect((await readPiMirror(reader, meta, sdkPair))?.state).toBe('invalid');
  expect(reader.bytesRead).toBe(0);
  if (process.platform === 'win32') return;
  rmSync(file);
  symlinkSync(source, file);
  const next = new ReadOnlySource(root, resolveLimits());
  await next.initialize();
  expect((await readPiMirror(next, meta, sdkPair))?.state).toBe('invalid');
  expect(next.bytesRead).toBe(0);
});

it('指纹覆盖正文之外的变化，扫描内换文件及取消不能静默降级', async () => {
  const file = write([header, question, answer]);
  const original = await readPiMirror(reader, meta, sdkPair);
  writeFileSync(file, jsonl([header, question, { ...answer, timestamp: 1234567 }]));
  await expect(readPiMirror(reader, meta, sdkPair)).rejects.toMatchObject({ reason: 'SOURCE_CHANGED' });
  const abort = new AbortController();
  const next = new ReadOnlySource(root, resolveLimits(), abort.signal);
  await next.initialize();
  const updated = await readPiMirror(next, meta, sdkPair);
  expect(updated?.sourceFingerprint).not.toBe(original?.sourceFingerprint);
  abort.abort();
  await expect(readPiMirror(next, meta, sdkPair)).rejects.toMatchObject({ reason: 'CANCELLED' });
});

it('长历史逐条验证到最初一轮，旧分支深度不消耗调用栈', async () => {
  const entries: unknown[] = [header];
  const archive: unknown[] = [];
  for (let n = 1; n <= 12_000; n++) {
    const role = n % 2 === 1 ? 'user' : 'assistant';
    entries.push(message(n, role, '消息 ' + n));
    archive.push(sdk(role, '消息 ' + n, n));
  }
  write(entries);
  const mirror = await readPiMirror(reader, meta, jsonl(archive));
  expect(mirror?.state === 'ready' && mirror.lines.length).toBe(12_000);
  archive[0] = sdk('user', '首轮被修改', 1);
  expect((await readPiMirror(reader, meta, jsonl(archive)))?.state).toBe('mismatch');
});

it('真实预检只返回可见对话的证据，不泄露镜像、工作目录和内部提示', async () => {
  const cwd = '/old/project-a';
  const prompt = '**当前时间: Monday**\n\n<working_directory>' + cwd + '</working_directory>\n\n合成问题';
  const sdkRows = [
    sdk('user', '合成问题', 1),
    { ...sdk('assistant', '子 BOT 输出', 2), parent_tool_use_id: 'task' },
    sdk('assistant', '第一段', 3),
    sdk('assistant', '第二段', 4),
  ];
  const file = write([
    { ...header, cwd }, message(1, 'user', prompt),
    message(2, 'assistant', [{ type: 'text', text: '第一段' }, { type: 'thinking', thinking: '不可见思考' }, { type: 'text', text: '第二段' }]),
  ], '--old-project-a--');
  mkdirSync(join(root, 'agent-sessions'));
  writeFileSync(join(root, 'agent-sessions.json'), JSON.stringify({
    version: 2, sessions: [{ ...meta, title: '任务甲', workspaceId: 'project-a' }],
  }));
  writeFileSync(join(root, 'agent-sessions', id + '.jsonl'), jsonl(sdkRows));
  const result = await prepareSource(root, new AbortController().signal);
  expect(result.preview.agents[0]).toMatchObject({ eligible: true, pi: { state: 'ready', child: true } });
  expect(JSON.stringify(result.preview)).not.toMatch(/工作目录|old-project-a|旧回填|不可见思考|\/old\/project-a/);
  expect(JSON.stringify(result.agents.get('agent:1')?.piEvidence)).not.toMatch(/当前时间|合成问题|不可见思考|\/old\/project-a/);
  expect(result.preview.report.items.find(item => item.category === 'agent' && item.history)?.history?.nativeResume)
    .toBe('pi-conversion');
  const corrupt = readFileSync(file, 'utf8') + '{"seq":3';
  writeFileSync(file, corrupt);
  const after = await prepareSource(root, new AbortController().signal);
  expect(after.preview.agents[0]).toMatchObject({ eligible: true, pi: { state: 'invalid' } });
  expect(readFileSync(file, 'utf8')).toBe(corrupt);
});

it('镜像根缺失不为逐个旧任务耗尽扫描额度，之后出现目录仍会报告变化', async () => {
  const source = new ReadOnlySource(root, resolveLimits({ maxFiles: 2 }));
  await source.initialize();
  for (const item of ['a', 'b', 'c', 'd']) {
    expect(await readPiMirror(source, { ...meta, id: item }, sdkPair)).toEqual({ state: 'missing' });
  }
  write([header, question, answer]);
  await expect(source.verify()).rejects.toMatchObject({ reason: 'SOURCE_CHANGED' });
});

it('两轮输入不能靠同一条用户消息的两个文本块冒充', async () => {
  const first = sdk('user', '问题一', 1);
  const second = sdk('user', '问题二', 2);
  write([header, message(1, 'user', [...first.message.content, ...second.message.content])]);
  expect((await readPiMirror(reader, meta, jsonl([first, second])))?.state).toBe('mismatch');
});

it('压缩前的实际用户数必须与旧版镜像的累计计数一致', async () => {
  write([header, question, answer, {
    kind: 'entry', type: 'compaction', id: 'c', lane: 'main', seq: 3, timestamp: 3003,
    parentId: 'm2', summary: '历史摘要', retainedTail: [answer.message], details: { olumeRealUserCount: 2 },
  }]);
  expect((await readPiMirror(reader, meta, sdkPair))?.state).toBe('mismatch');
});

it('空白行对镜像是损坏，禁止跳过后继续拼装 v4', async () => {
  const file = write([header, question, answer]);
  writeFileSync(file, jsonl([header, question]) + '\n' + jsonl([answer]));
  expect((await readPiMirror(reader, meta, sdkPair))?.state).toBe('invalid');
});

it('SDK 的助手异常与界面隐藏指令不能进入对话，隐藏指令本身不足以生成接续历史', async () => {
  const control = '[UI_ACTION_TRIGGER] 隐藏操作';
  const archive = jsonl([
    sdk('user', control, 1),
    { ...sdk('assistant', '中断说明', 2), error: 'interrupted' },
    sdk('user', '合成问题', 3),
    sdk('assistant', '合成回答', 4),
  ]);
  write([header, message(1, 'user', control), message(2, 'user', '合成问题'), message(3, 'assistant', '合成回答')]);
  expect(await readPiMirror(reader, meta, archive)).toMatchObject({
    state: 'ready', lines: [{ role: 'user', text: '合成问题' }, { role: 'assistant', text: '合成回答' }],
  });
  const trigger = sdk('user', control, 1);
  const next = new ReadOnlySource(root, resolveLimits());
  await next.initialize();
  write([header, message(1, 'user', control)]);
  expect((await readPiMirror(next, meta, jsonl([trigger])))?.state).toBe('mismatch');
});

it('自包含的 fork 只读取本任务，执行记录和注记不参与对话', async () => {
  write([
    { ...header, parentSessionId: 'another-task' }, question, answer,
    { kind: 'fact', fact: 'name', name: '内部标题', seq: 3 },
    { kind: 'fact', fact: 'label', targetId: 'm1', label: '旧标签', seq: 4 },
    { kind: 'record', id: 'r1', lane: 'main', timestamp: 3005, seq: 5, type: 'operation_started', intent: { kind: 'run' } },
    { kind: 'record', id: 'r2', lane: 'main', timestamp: 3006, seq: 6, type: 'operation_finished', runId: 'r1' },
    { kind: 'entry', id: 'm7', lane: 'main', parentId: 'm2', timestamp: 3007, seq: 7,
      type: 'custom', customType: 'note', data: '旧私有描述' },
  ]);
  expect(await readPiMirror(reader, meta, sdkPair)).toMatchObject({
    state: 'ready', lines: [{ role: 'user', text: '合成问题' }, { role: 'assistant', text: '合成回答' }],
  });
});

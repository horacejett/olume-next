/**
 * 测试价值：真实 prepareSource 解析 Agent JSONL，而非只测形状检查器。
 * 依据：M02 只读归档；旧预检不覆盖工具配对、顺序或安全展示投影。
 * 最小输入：用户、思考、工具调用和结果；tier unit，临时合成副本，无运行时。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { prepareSource } from '../plan';
import { sdkHistory } from './agentFixture';

let root: string;
function write(values: unknown[] = sdkHistory()) {
  fs.writeFileSync(
    path.join(root, 'agent-sessions/agent-one.jsonl'),
    values.map((v) => JSON.stringify(v)).join('\n'),
  );
}
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'olume-agent-plan-')));
  fs.mkdirSync(path.join(root, 'agent-sessions'));
  fs.writeFileSync(
    path.join(root, 'agent-sessions.json'),
    JSON.stringify({
      version: 2,
      sessions: [{ id: 'agent-one', title: '合成 Agent', createdAt: 1000 }],
    }),
  );
  write();
});
it('Given 早期 role/events When 归档 Then 保留正文、工具与错误事件类别', async () => {
  write([
    {
      id: 'old-user',
      role: 'user',
      content: '<attached_files>\n- secret: /never/read\n</attached_files>',
      createdAt: 1000,
    },
    {
      id: 'old-assistant',
      role: 'assistant',
      content: '原始汇总文本',
      createdAt: 900,
      events: [
        {
          type: 'tool_start',
          toolUseId: 'old-call',
          toolName: 'AskUserQuestion',
          input: { questions: [] },
        },
        {
          type: 'tool_result',
          toolUseId: 'old-call',
          result: '{"xdt_image":{"url":"https://example.invalid/private"}}',
          isError: false,
        },
        { type: 'error', message: '历史失败' },
      ],
    },
    {
      id: 'old-status',
      role: 'status',
      content: '停止',
      createdAt: 1001,
      errorCanRetry: true,
      errorActions: [{ type: 'retry' }],
    },
  ]);
  const result = await prepareSource(root, new AbortController().signal);
  expect(result.preview.agents[0]).toMatchObject({
    eligible: true,
    reasons: ['EXTERNAL_PATH_NOT_READ', 'AGENT_TIMELINE_NORMALIZED'],
  });
  const messages = result.agents.get('agent:1')!.messages;
  expect(messages.map((message) => message.role)).toEqual([
    'user',
    'assistant',
    'tool_use',
    'tool_result',
    'assistant',
    'assistant',
  ]);
  expect(messages[2]).toMatchObject({ toolName: 'legacy:AskUserQuestion' });
  expect(() => JSON.parse(messages[3].text)).toThrow();
  expect(messages[5].text).toContain('legacy status');
  expect(
    messages.every(
      (message, index) => index === 0 || message.createdAt >= messages[index - 1].createdAt,
    ),
  ).toBe(true);
});
it.each([
  [
    'truncated',
    {
      type: 'assistant',
      message: { content: [{ type: 'text', text: '[内容已截断: 原始 300K chars 超出存储限制]' }] },
    },
    'TRUNCATED_HISTORY',
  ],
  [
    'partial',
    { type: 'assistant', _partial: true, message: { content: [] } },
    'AGENT_CONTEXT_REVIEW_REQUIRED',
  ],
  [
    'nested',
    { type: 'assistant', parent_tool_use_id: 'parent', message: { content: [] } },
    'AGENT_CONTEXT_REVIEW_REQUIRED',
  ],
  [
    'replay',
    { type: 'assistant', isReplay: true, message: { content: [] } },
    'AGENT_CONTEXT_REVIEW_REQUIRED',
  ],
  [
    'synthetic',
    { type: 'user', isSynthetic: true, message: { content: [] } },
    'AGENT_CONTEXT_REVIEW_REQUIRED',
  ],
  ['unknown', { type: 'future_event' }, 'UNSUPPORTED_MESSAGE'],
  [
    'image',
    {
      type: 'user',
      message: { content: [{ type: 'image', source: { type: 'url', url: 'file:///never-read' } }] },
    },
    'AGENT_ATTACHMENT_UNVERIFIED',
  ],
  [
    'orphan',
    {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'missing', content: 'orphan' }] },
    },
    'AGENT_TOOL_SEQUENCE',
  ],
  ['time', { type: 'result', _createdAt: -1 }, 'INVALID_RECORD'],
])('Given %s 记录 When 预演 Then 整项阻止并提供源行号', async (_name, record, reason) => {
  write([...sdkHistory(), record]);
  const result = await prepareSource(root, new AbortController().signal);
  expect(result.preview.agents[0]).toMatchObject({
    eligible: false,
    issues: [{ line: 5, reason }],
  });
  expect(result.agents.size).toBe(0);
});
it('Given 缺失或重复工具结果 When 预演 Then 不显示虚假的工具完成状态', async () => {
  write(sdkHistory().slice(0, 2));
  expect(
    (await prepareSource(root, new AbortController().signal)).preview.agents[0].reasons,
  ).toContain('AGENT_TOOL_SEQUENCE');
  const duplicate = {
    type: 'user',
    uuid: 'second-result',
    message: { content: [{ type: 'tool_result', tool_use_id: 'call', content: 'again' }] },
  };
  write([...sdkHistory(), duplicate]);
  expect(
    (await prepareSource(root, new AbortController().signal)).preview.agents[0].reasons,
  ).toContain('AGENT_TOOL_SEQUENCE');
});
it('Given 损坏行和重复标识 When 预演 Then 不跳过坏行导入部分任务', async () => {
  fs.appendFileSync(path.join(root, 'agent-sessions/agent-one.jsonl'), '\n{"broken"');
  expect(
    (await prepareSource(root, new AbortController().signal)).preview.agents[0].issues,
  ).toEqual([{ line: 5, reason: 'INVALID_JSON' }]);
  write([...sdkHistory(), sdkHistory()[0]]);
  expect(
    (await prepareSource(root, new AbortController().signal)).preview.agents[0].reasons,
  ).toContain('DUPLICATE_ID');
});
it('Given 遮蔽思考 When 归档 Then 不把签名伪装为已恢复的思考文本', async () => {
  write([
    {
      type: 'assistant',
      message: { content: [{ type: 'redacted_thinking', data: 'opaque-signature' }] },
    },
  ]);
  const result = await prepareSource(root, new AbortController().signal);
  expect(result.agents.get('agent:1')!.messages[0]).toMatchObject({
    role: 'thinking',
    text: '',
    isRedacted: true,
  });
  expect(result.agents.get('agent:1')!.archive).toContain('opaque-signature');
});
it.each(['absolute', 'symlink', 'size'])(
  'Given %s 附件 When 预演 Then 不越界读取也不导入部分任务',
  async (kind) => {
    fs.mkdirSync(path.join(root, 'attachments/agent-one'), { recursive: true });
    const file = path.join(root, 'attachments/agent-one/file.txt');
    if (kind === 'symlink') fs.symlinkSync('/never-read', file);
    else fs.writeFileSync(file, 'abc');
    write([
      {
        ...sdkHistory()[0],
        attachments: [
          {
            filename: 'file.txt',
            localPath: kind === 'absolute' ? '/never-read' : 'agent-one/file.txt',
            size: kind === 'size' ? 4 : 3,
          },
        ],
      },
    ]);
    const candidate = (await prepareSource(root, new AbortController().signal)).preview.agents[0];
    expect(candidate.eligible).toBe(false);
    expect(candidate.reasons).toContain(
      { absolute: 'PATH_REJECTED', symlink: 'SYMLINK_REJECTED', size: 'SIZE_MISMATCH' }[kind],
    );
  },
);
it('旧任务的连接仅进入待确认索引，不把标识或运行配置复制到新任务', async () => {
  const indexFile = path.join(root, 'agent-sessions.json');
  const original = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
  const id = 'github/work-legacy-source';
  original.sessions[0].dataSourceId = id;
  original.sessions[0].settings = { token: 'legacy-synthetic-secret' };
  const fixture = JSON.stringify(original);
  fs.writeFileSync(indexFile, fixture);
  const result = await prepareSource(root, new AbortController().signal);
  expect(result.preview.agents[0]).toMatchObject({ connectorReviewRequired: true, eligible: true });
  const plan = result.agents.get('agent:1')!;
  expect(plan.connectorReview?.reference).toMatch(/^[a-f0-9]{64}$/);
  expect(JSON.stringify({ preview: result.preview, plan })).not.toContain(id);
  expect(JSON.stringify(result.preview)).not.toContain('legacy-synthetic-secret');
  expect(fs.readFileSync(indexFile, 'utf8')).toBe(fixture);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
it('Given SDK 历史 When 预演 Then 形成包含类型的只读归档候选', async () => {
  const result = await prepareSource(root, new AbortController().signal);
  expect(result.preview.agents[0]).toMatchObject({
    eligible: true,
    tools: 1,
    thinking: 1,
    events: 1,
  });
  const messages = result.agents.get('agent:1')!.messages;
  expect(messages.map((message) => message.role)).toEqual([
    'user',
    'thinking',
    'tool_use',
    'tool_result',
    'assistant',
  ]);
  expect(messages[2]).toMatchObject({ toolName: 'legacy:Read', toolUseId: 'archive-tool-1' });
  expect(messages[3]).toMatchObject({
    toolUseId: 'archive-tool-1',
    text: expect.stringContaining('is_error=true'),
  });
  expect(messages[4].text).toContain('cancelled');
});

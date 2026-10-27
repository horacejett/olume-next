/**
 * 测试价值：公开 scanLegacyOlume 的匿名预检结果、源文件零修改及读取边界。
 * 依据：M01 合同、credentials-and-local-storage「凭证不入仓」、engineering-conventions §3.2。
 * 现有覆盖：原生 session importer 不理解旧 OLume 索引，也不提供此只读边界。
 * 最小失败输入：一条坏 JSONL、../ 附件、未知版本或源文件被替换，均不能成为成功迁移。
 * tier：unit；单进程临时合成目录，无数据库、外网、子进程或真实用户目录。
 * 实测耗时见 docs/olume/iterations/legacy-preflight.md。
 */
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  scanLegacyOlume,
  type Category,
  type PreflightOptions,
  type PreflightReport,
} from '../index.js';

// 监测真实读取入口，同时保留真实文件系统语义；仅用于受控竞态与越界读取断言。
vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  return { ...original, open: vi.fn(original.open), lstat: vi.fn(original.lstat) };
});

let base: string;
let sequence = 0;
beforeAll(async () => {
  base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'olume-preflight-test-')));
});
afterAll(async () => {
  await fs.rm(base, { recursive: true, force: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function fixture(files: Record<string, unknown>): Promise<string> {
  const root = path.join(base, String(++sequence));
  await fs.mkdir(root);
  for (const [logicalPath, value] of Object.entries(files)) {
    const filename = path.join(root, ...logicalPath.split('/'));
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.writeFile(filename, typeof value === 'string' ? value : JSON.stringify(value));
  }
  return root;
}

function index(version: number, field: string, values: unknown[]): unknown {
  return { version, [field]: values };
}
function lines(...values: unknown[]): string {
  return (
    values.map((value) => (typeof value === 'string' ? value : JSON.stringify(value))).join('\n') +
    '\n'
  );
}
function items(report: PreflightReport, category: Category) {
  return report.items.filter((item) => item.category === category);
}
function reasons(report: PreflightReport) {
  return [
    ...report.reasons,
    ...report.items.flatMap((item) => item.reasons),
    ...report.sources.flatMap((source) => source.reasons),
  ];
}

async function snapshot(root: string): Promise<unknown[]> {
  const result: unknown[] = [];
  async function walk(directory: string): Promise<void> {
    for (const name of (await fs.readdir(directory)).sort()) {
      const filename = path.join(directory, name);
      const stat = await fs.lstat(filename, { bigint: true });
      result.push([
        path.relative(root, filename),
        stat.mode.toString(),
        stat.mtimeNs.toString(),
        stat.ctimeNs.toString(),
        stat.isSymbolicLink()
          ? await fs.readlink(filename)
          : stat.isFile()
            ? (await fs.readFile(filename)).toString('base64')
            : null,
      ]);
      if (stat.isDirectory()) await walk(filename);
    }
  }
  await walk(root);
  return result;
}

const provider = {
  id: 'provider-one',
  provider: 'openai',
  source: 'personal',
  baseUrl: 'https://invalid.example/v1',
  enabled: true,
  apiKey: 'INVALID_TEST_SECRET_ONLY',
  models: [{ id: 'synthetic-model', enabled: true }],
};
const automation = {
  id: 'schedule-one',
  active: true,
  prompt: '合成测试',
  scheduleType: 'daily',
  timeOfDay: '09:30',
  channelId: 'provider-one',
};

describe('显式目录的旧数据只读预检', () => {
  it('Given 完整合成来源，When 重复预检，Then 返回确定性候选和依赖且源树逐字节不变', async () => {
    const sourcePath = await fixture({
      'channels.json': index(3, 'channels', [provider]),
      'agent-workspaces.json': index(2, 'workspaces', [{ id: 'workspace-one', slug: 'example' }]),
      'conversations.json': index(1, 'conversations', [
        { id: 'chat-one', channelId: 'provider-one' },
      ]),
      'conversations/chat-one.jsonl': lines(
        {
          id: 'm1',
          role: 'user',
          content: '合成消息',
          attachments: [{ localPath: 'chat-one/file.txt', size: 3 }],
        },
        { id: 'm2', role: 'assistant', content: '回答' },
      ),
      'attachments/chat-one/file.txt': 'abc',
      'agent-sessions.json': index(2, 'sessions', [
        {
          id: 'agent-one',
          workspaceId: 'workspace-one',
          sdkSessionId: 'synthetic-native-id',
          backend: 'claude',
        },
      ]),
      'agent-sessions/agent-one.jsonl': lines(
        { type: 'assistant', message: { content: [{ type: 'text', text: '合成结果' }] } },
        { type: 'result', result: '合成结果' },
      ),
      'automations.json': index(4, 'automations', [
        { ...automation, sourceSessionId: 'agent-one' },
      ]),
    });
    const before = await snapshot(sourcePath);
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected network'));
    const first = await scanLegacyOlume({ sourcePath });
    const second = await scanLegacyOlume({ sourcePath });
    expect(second).toEqual(first);
    expect(await snapshot(sourcePath)).toEqual(before);
    expect(fetch).not.toHaveBeenCalled();
    expect(first).toMatchObject({
      recognized: true,
      inventoryComplete: true,
      importImplemented: false,
    });
    expect(items(first, 'chat')[0]).toMatchObject({
      status: 'needs-conversion',
      history: {
        historyReadable: 'candidate',
        recognizedMessages: 2,
        nativeResume: 'unverified',
        contextRebuild: 'candidate',
      },
      dependencies: [{ kind: 'provider', state: 'present', item: 'provider:1' }],
    });
    expect(items(first, 'agent')[0].history).toMatchObject({
      recognizedMessages: 1,
      metadataRecords: 1,
      nativeResume: 'unverified',
    });
    expect(items(first, 'attachment')[0]).toMatchObject({
      status: 'importable',
      counts: { bytes: 3, references: 1 },
    });
    expect(items(first, 'provider')[0].status).toBe('needs-authorization');
    expect(items(first, 'automation')[0]).toMatchObject({
      status: 'needs-conversion',
      schedule: { originalActive: true, importState: 'paused' },
    });
    expect(first.totals['needs-conversion']).toBe(3);
  });

  it('Given 坏行、未知分块和截断，Then 后续历史仍被识别并明确保真缺口', async () => {
    const sourcePath = await fixture({
      'agent-sessions.json': index(2, 'sessions', [{ id: 'a' }, { id: 'missing' }]),
      'agent-sessions/a.jsonl': lines(
        { role: 'user', content: '有效' },
        '{broken',
        { type: 'assistant', _truncated: true, message: { content: [{ type: 'future-block' }] } },
        { role: 'assistant', content: '末尾有效' },
      ),
    });
    const report = await scanLegacyOlume({ sourcePath });
    expect(items(report, 'agent')[0].history).toMatchObject({
      historyReadable: 'partial',
      recognizedMessages: 3,
      unsupportedMessages: 1,
      corruptLines: 1,
      issues: [
        { line: 2, reason: 'INVALID_JSON' },
        { line: 3, reason: 'UNSUPPORTED_MESSAGE' },
      ],
    });
    expect(items(report, 'agent')[0].reasons).toContain('TRUNCATED_HISTORY');
    expect(items(report, 'agent')[1].status).toBe('missing');
  });

  it('Given 未知索引版本和恢复候选，Then 不采用 bak 或 tmp，也不影响其他类别', async () => {
    const sourcePath = await fixture({
      'conversations.json': index(99, 'conversations', [{ id: 'not-read' }]),
      'conversations.json.bak': index(1, 'conversations', [{ id: 'backup' }]),
      'conversations/not-read.jsonl': lines({ role: 'user', content: '不读' }),
      'channels.json': index(3, 'channels', [provider]),
      'automations.json': '{invalid',
      'automations.json.tmp': index(4, 'automations', [automation]),
    });
    const before = await snapshot(sourcePath);
    const report = await scanLegacyOlume({ sourcePath });
    expect(report.sources.find((source) => source.kind === 'conversations.json')).toMatchObject({
      version: 99,
      status: 'unsupported',
      reasons: ['RECOVERY_CANDIDATE_NOT_USED', 'UNKNOWN_VERSION'],
    });
    expect(items(report, 'provider')[0].status).toBe('needs-authorization');
    expect(items(report, 'automation')).toHaveLength(0);
    expect(items(report, 'chat')[0].reasons).toContain('ORPHAN_HISTORY');
    expect(await snapshot(sourcePath)).toEqual(before);
    expect(
      vi
        .mocked(fs.open)
        .mock.calls.some(
          ([filename]) =>
            String(filename).endsWith('.bak') ||
            String(filename).endsWith('.tmp') ||
            String(filename).endsWith('not-read.jsonl'),
        ),
    ).toBe(false);
  });

  it('Given 名称、正文、URL、密文和异常都含敏感哨兵，Then 报告仅返回匿名标识和原因码', async () => {
    const canary = 'INVALID_SYNTHETIC_PRIVATE_CANARY';
    const sourcePath = await fixture({
      'channels.json': index(3, 'channels', [
        {
          ...provider,
          id: canary,
          name: canary,
          baseUrl: `https://invalid.example/${canary}?token=${canary}`,
          apiKey: canary,
        },
      ]),
      'conversations.json': index(1, 'conversations', [
        { id: canary, title: canary, channelId: canary },
      ]),
      [`conversations/${canary}.jsonl`]: lines(
        { role: 'user', content: canary },
        `{"password":"${canary}`,
      ),
      'knowledge-sources.json': index(1, 'sources', [{ id: canary, encryptedCredential: canary }]),
      'olume-credentials.json': canary,
    });
    const report = await scanLegacyOlume({ sourcePath });
    expect(JSON.stringify(report)).not.toContain(canary);
    expect(JSON.stringify(report)).not.toContain(sourcePath);
    expect(JSON.stringify(report)).not.toContain('invalid.example');
    expect(items(report, 'chat')[0].history?.corruptLines).toBe(1);
    expect(
      vi
        .mocked(fs.open)
        .mock.calls.some(([filename]) => String(filename).endsWith('olume-credentials.json')),
    ).toBe(false);
  });

  it('Given 重复 ID、路径逃逸和跨会话附件，Then 拒绝读外部内容并继续有效记录', async () => {
    const sourcePath = await fixture({
      'conversations.json': index(1, 'conversations', [
        { id: 'dup' },
        { id: 'DUP' },
        { id: '../outside' },
        { id: 'valid' },
      ]),
      'conversations/valid.jsonl': lines({
        role: 'user',
        content: 'ok',
        attachments: [
          { localPath: '../outside', size: 1 },
          { localPath: 'other/file.txt', size: 1 },
          { localPath: 'valid/missing.txt', size: 1 },
          { localPath: 'valid/present.txt', size: 8 },
        ],
      }),
      'attachments/valid/present.txt': 'ok',
    });
    const report = await scanLegacyOlume({ sourcePath });
    expect(items(report, 'chat').map((item) => item.status)).toEqual([
      'corrupt',
      'corrupt',
      'corrupt',
      'needs-conversion',
    ]);
    expect(items(report, 'attachment').map((item) => item.status)).toEqual([
      'blocked',
      'blocked',
      'missing',
      'corrupt',
    ]);
    expect(items(report, 'attachment').at(-1)?.reasons).toContain('SIZE_MISMATCH');
    expect(
      vi
        .mocked(fs.open)
        .mock.calls.map(([filename]) => path.relative(sourcePath, String(filename))),
    ).toEqual(['conversations.json', path.join('conversations', 'valid.jsonl')]);
  });

  it('Given 静态文件或父目录符号链接，Then 不跟随链接读取', async (context) => {
    const sourcePath = await fixture({
      'conversations.json': index(1, 'conversations', [{ id: 'a' }]),
    });
    const outside = await fixture({ 'a.jsonl': lines({ role: 'user', content: '外部' }) });
    try {
      await fs.symlink(outside, path.join(sourcePath, 'conversations'), 'junction');
    } catch (error) {
      if (['EPERM', 'EACCES', 'ENOSYS'].includes(String((error as NodeJS.ErrnoException).code))) {
        context.skip();
        return;
      }
      throw error;
    }
    const report = await scanLegacyOlume({ sourcePath });
    expect(items(report, 'chat')[0]).toMatchObject({
      status: 'blocked',
      reasons: ['SYMLINK_REJECTED'],
    });
    const linkedRoot = path.join(base, 'linked-root');
    await fs.symlink(sourcePath, linkedRoot, 'junction');
    const linkedReport = await scanLegacyOlume({ sourcePath: linkedRoot });
    expect(linkedReport.reasons).toEqual(['SYMLINK_REJECTED']);
    expect(
      vi.mocked(fs.open).mock.calls.some(([filename]) => String(filename).endsWith('a.jsonl')),
    ).toBe(false);
  });

  it.each([
    'relative',
    '',
    '//server/share',
    '\\\\server\\share',
    '\\\\?\\C:\\device',
    'https://invalid.example/source',
    '/dev/null',
  ])('Given 非本地显式路径 %s，Then 文件系统操作前拒绝', async (sourcePath) => {
    const report = await scanLegacyOlume({ sourcePath });
    expect(report.inventoryComplete).toBe(false);
    expect(report.reasons).toEqual(['INVALID_SOURCE_PATH']);
    expect(fs.open).not.toHaveBeenCalled();
    expect(fs.lstat).not.toHaveBeenCalled();
  });

  it('Given 归档、空目录或缺失来源，Then 不自动猜测 HOME 或解压', async () => {
    const sourcePath = await fixture({});
    const empty = await scanLegacyOlume({ sourcePath });
    expect(empty.recognized).toBe(false);
    expect(empty.reasons).toContain('SOURCE_UNRECOGNIZED');
    const archive = await scanLegacyOlume({
      sourcePath: path.join(sourcePath, 'synthetic.olume-backup'),
    });
    expect(archive.reasons).toEqual(['ARCHIVE_NOT_SUPPORTED']);
    const missing = await scanLegacyOlume({ sourcePath: path.join(sourcePath, 'absent') });
    expect(missing.reasons).toEqual(['MISSING_FILE']);
  });

  it.each<Partial<PreflightOptions['limits']>>([
    { maxFileBytes: 8 },
    { maxTotalBytes: 16 },
    { maxEntries: 1 },
    { maxItems: 1 },
    { maxLineBytes: 8 },
    { maxLines: 1 },
    { maxJsonDepth: 1 },
    { maxFiles: 1 },
    { maxFileBytes: -1 },
  ])('Given 资源超过限制 %j，Then 返回不完整预检并保留来源', async (limits) => {
    const sourcePath = await fixture({
      'conversations.json': index(1, 'conversations', [{ id: 'a' }, { id: 'b' }]),
      'conversations/a.jsonl': lines(
        { role: 'user', content: 'first' },
        { role: 'assistant', content: 'second' },
      ),
    });
    const before = await snapshot(sourcePath);
    const report = await scanLegacyOlume({ sourcePath, limits });
    expect(report.inventoryComplete).toBe(false);
    expect(report.reasons).toContain('LIMIT_EXCEEDED');
    expect(await snapshot(sourcePath)).toEqual(before);
  });

  it('Given 日周月间隔和一次性任务，Then 报告语义差异并一律要求未来导入暂停', async () => {
    const sourcePath = await fixture({
      'automations.json': index(4, 'automations', [
        automation,
        { ...automation, id: 'weekly', scheduleType: 'weekly', dayOfWeek: 0 },
        {
          ...automation,
          id: 'monthly',
          scheduleType: 'monthly',
          dayOfMonth: 31,
          maxRuns: 2,
          notificationTargets: [{ chatId: 'synthetic' }],
        },
        {
          ...automation,
          id: 'interval',
          scheduleType: 'interval',
          intervalMinutes: 7,
          activeWeekdays: [1, 2],
          activeWindowStart: '09:00',
          activeWindowEnd: '18:00',
        },
        {
          ...automation,
          id: 'once',
          scheduleType: 'once',
          scheduledAt: 1,
          completedAt: 2,
          active: false,
        },
        { ...automation, id: 'bad-time', timeOfDay: '25:99' },
      ]),
    });
    const report = await scanLegacyOlume({ sourcePath });
    const schedules = items(report, 'automation');
    expect(schedules.slice(0, 5).every((item) => item.schedule?.importState === 'paused')).toBe(
      true,
    );
    expect(schedules[2].reasons).toEqual(
      expect.arrayContaining([
        'TIMEZONE_REQUIRED',
        'RUN_LIMIT_DIFFERS',
        'DAILY_SESSION_DIFFERS',
        'NOTIFICATION_REBIND_REQUIRED',
      ]),
    );
    expect(schedules[2].reasons).not.toContain('MONTH_END_CLAMP_DIFFERS');
    expect(schedules[3].reasons).toContain('INTERVAL_WINDOW_DIFFERS');
    expect(schedules[4].reasons).toContain('ONCE_REVIEW_REQUIRED');
    expect(schedules[4].reasons).not.toContain('TIMEZONE_REQUIRED');
    expect(schedules[5].status).toBe('corrupt');
    expect(schedules[0].dependencies).toContainEqual({ kind: 'provider', state: 'unverified' });
  });

  it('Given 托管通道、OAuth 和旧版本，Then 不把它们误报为可直接迁移的自配模型', async () => {
    const sourcePath = await fixture({
      'channels.json': index(2, 'channels', [
        provider,
        { ...provider, id: 'managed', source: 'official', managed: true },
        { ...provider, id: 'oauth', provider: 'openai-codex' },
        { ...provider, id: 'unknown', provider: 'future' },
      ]),
      'automations.json': index(3, 'automations', [automation]),
    });
    const report = await scanLegacyOlume({ sourcePath });
    expect(items(report, 'provider').map((item) => item.status)).toEqual([
      'needs-authorization',
      'unsupported',
      'needs-authorization',
      'unsupported',
    ]);
    expect(items(report, 'provider')[0].reasons).toContain('LEGACY_VERSION');
    expect(items(report, 'provider')[2].reasons).toContain('OAUTH_REAUTH_REQUIRED');
    expect(items(report, 'automation')[0].reasons).toContain('LEGACY_SCHEDULE_REQUIRES_MIGRATION');
  });

  it('Given 尚未实现的类别，Then 发现边界且不读取或执行技能、MCP、原生会话与数据库', async () => {
    const sourcePath = await fixture({
      'agent-workspaces.json': index(2, 'workspaces', [{ id: 'w', slug: 'workspace' }]),
      'agent-workspaces/workspace/mcp.json': {
        servers: { unsafe: { command: 'DO_NOT_EXECUTE', env: { TOKEN: 'INVALID_SECRET' } } },
      },
      'agent-workspaces/workspace/skills/example/SKILL.md': '不执行',
      'agent-workspaces/workspace/.claude/memory/file.md': '不读',
      'bots/b/record.json': { schemaVersion: 1, profile: { id: 'b', sessionId: 'absent' } },
      'meetings/index.json': index(1, 'meetings', [{ id: 'm' }]),
      'knowledge-sources.json': index(1, 'sources', [{ id: 'k' }]),
      'planning.db': 'not-a-database',
      'sdk-config/projects/native.jsonl': '不读',
    });
    const report = await scanLegacyOlume({ sourcePath });
    for (const category of [
      'mcp',
      'skill',
      'memory',
      'bot',
      'meeting',
      'knowledge',
      'native-session',
      'other',
    ] as const) {
      expect(items(report, category).some((item) => item.status === 'unsupported')).toBe(true);
    }
    const readNames = vi
      .mocked(fs.open)
      .mock.calls.map(([filename]) => path.basename(String(filename)));
    expect(readNames).not.toContain('mcp.json');
    expect(readNames).not.toContain('SKILL.md');
    expect(readNames).not.toContain('planning.db');
    expect(readNames).not.toContain('native.jsonl');
    expect(reasons(report)).not.toContain('PATH_REJECTED');
  });

  it('Given 取消或读取中源文件被替换，Then 返回失效报告且不抛含路径的底层异常', async () => {
    const sourcePath = await fixture({ 'channels.json': index(3, 'channels', [provider]) });
    const controller = new AbortController();
    controller.abort();
    const cancelled = await scanLegacyOlume({ sourcePath, signal: controller.signal });
    expect(cancelled.reasons).toEqual(['CANCELLED']);
    expect(fs.open).not.toHaveBeenCalled();
    const originalOpen = (
      await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    ).open;
    vi.mocked(fs.open).mockImplementationOnce(async (...args: Parameters<typeof fs.open>) => {
      const handle = await originalOpen(...args);
      await fs.writeFile(path.join(sourcePath, 'channels.json'), '{}');
      return handle;
    });
    const changed = await scanLegacyOlume({ sourcePath });
    expect(changed.reasons).toEqual(['SOURCE_CHANGED']);
    expect(changed.inventoryComplete).toBe(false);
    expect(JSON.stringify(changed)).not.toContain(sourcePath);
  });

  it('Given 消息分块字段损坏或父会话缺件，Then 不报告完整历史与可用依赖', async () => {
    const sourcePath = await fixture({
      'agent-sessions.json': index(2, 'sessions', [
        { id: 'child', parentSessionId: 'parent' },
        { id: 'parent' },
      ]),
      'agent-sessions/child.jsonl': lines(
        { role: 'user', content: '有效' },
        { type: 'assistant', message: { content: [{ type: 'text', text: 7 }] } },
      ),
    });
    const report = await scanLegacyOlume({ sourcePath });
    expect(items(report, 'agent')[0].history).toMatchObject({
      historyReadable: 'partial',
      recognizedMessages: 1,
      corruptLines: 1,
    });
    expect(items(report, 'agent')[0].dependencies).toEqual([
      { kind: 'session', state: 'missing', item: 'agent:2' },
    ]);
    expect(items(report, 'agent')[0].reasons).toContain('DEPENDENCY_MISSING');
  });

  it('Given 文件打开后被删除，Then 识别来源变化而非普通缺件', async () => {
    const sourcePath = await fixture({ 'channels.json': index(3, 'channels', [provider]) });
    const originalOpen = (
      await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    ).open;
    vi.mocked(fs.open).mockImplementationOnce(async (...args: Parameters<typeof fs.open>) => {
      const handle = await originalOpen(...args);
      await fs.unlink(path.join(sourcePath, 'channels.json'));
      return handle;
    });
    const report = await scanLegacyOlume({ sourcePath });
    expect(report.reasons).toEqual(['SOURCE_CHANGED']);
    expect(report.inventoryComplete).toBe(false);
  });

  it('Given 旧存储截断标记及子代理上下文，Then 不把嵌套图片丢失误报成完整历史', async () => {
    const sourcePath = await fixture({
      'agent-sessions.json': index(2, 'sessions', [{ id: 'a' }]),
      'agent-sessions/a.jsonl': lines({
        type: 'user',
        parent_tool_use_id: 'synthetic-parent',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'synthetic-tool',
              content: [{ type: 'image', _truncated: true, _originalLength: 900000 }],
            },
          ],
        },
      }),
    });
    const report = await scanLegacyOlume({ sourcePath });
    expect(items(report, 'agent')[0].history).toMatchObject({
      historyReadable: 'partial',
      contextRebuild: 'blocked',
      corruptLines: 0,
    });
    expect(items(report, 'agent')[0].reasons).toEqual(
      expect.arrayContaining(['TRUNCATED_HISTORY', 'AGENT_CONTEXT_REVIEW_REQUIRED']),
    );
  });

  it('Given 多次引用同一附件与大小写路径碰撞，Then 去重引用并阻止歧义路径', async () => {
    const sourcePath = await fixture({
      'conversations.json': index(1, 'conversations', [{ id: 'a' }]),
      'conversations/a.jsonl': lines({
        role: 'user',
        content: '合成',
        attachments: [
          { localPath: 'a/file.txt', size: 3 },
          { localPath: 'a/file.txt', size: 3 },
          { localPath: 'a/FILE.txt', size: 3 },
        ],
      }),
      'attachments/a/file.txt': 'abc',
      'agent-workspaces.json': index(2, 'workspaces', [
        { id: 'w1', slug: 'workspace' },
        { id: 'w2', slug: 'WORKSPACE' },
      ]),
    });
    const report = await scanLegacyOlume({ sourcePath });
    expect(items(report, 'attachment')).toHaveLength(2);
    expect(items(report, 'attachment')[0].counts?.references).toBe(2);
    expect(
      items(report, 'attachment').every(
        (item) => item.status === 'blocked' && item.reasons.includes('PATH_COLLISION'),
      ),
    ).toBe(true);
    expect(items(report, 'workspace').every((item) => item.status === 'corrupt')).toBe(true);
  });

  it('Given JSONL 末行没有换行，Then 行数预算仍包含末行', async () => {
    const sourcePath = await fixture({
      'conversations.json': index(1, 'conversations', [{ id: 'a' }]),
      'conversations/a.jsonl': lines(
        { role: 'user', content: 'first' },
        { role: 'assistant', content: 'second' },
      ).trimEnd(),
    });
    const report = await scanLegacyOlume({ sourcePath, limits: { maxLines: 1 } });
    expect(report.inventoryComplete).toBe(false);
    expect(report.reasons).toContain('LIMIT_EXCEEDED');
  });
});

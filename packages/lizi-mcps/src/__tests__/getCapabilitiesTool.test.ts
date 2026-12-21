import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { createXdtHelperMcpServer } from '../lizi_xdtHelperMcpServer.js';
import { CAPABILITIES, findCapability, listCapabilityIndex } from '../xdt-helper/capabilities.js';
import type { LiziMcpLogger } from '../types.js';

/**
 * get_capabilities 的行为契约测试。
 *
 * 此前只有 toolErrorTelemetry.test.ts 覆盖了它的 schema / 遥测,没有任何测试校验
 * 「能力索引与按 key 查询」这条真正被模型走的路径 —— 新增或改名 capability 时,
 * 索引缺项、detail 为空、UNKNOWN_KEY 的 available 列表过期都不会被发现。
 */

const sessionCtx = {
  agentKind: 'claude-code' as const,
  workingDir: '/tmp',
  sessionId: 'sess-capabilities',
};

function makeLogger(): LiziMcpLogger {
  return { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

async function connect(server: McpServer) {
  const [clientTx, serverTx] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'capabilities-test-client', version: '0.0.0' });
  await Promise.all([server.connect(serverTx), client.connect(clientTx)]);
  return {
    client,
    cleanup: async () => {
      await client.close();
      await server.close();
    },
  };
}

/** call_tool 的返回体是 JSON 文本块,取出来解析。 */
function parsePayload(result: unknown): Record<string, unknown> {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content;
  const first = content?.[0];
  if (!first || first.type !== 'text' || !first.text) {
    throw new Error('tool result has no text content');
  }
  return JSON.parse(first.text) as Record<string, unknown>;
}

describe('capabilities data source', () => {
  it('每条 capability 的 key / title / oneLiner / detail 都非空', () => {
    expect(CAPABILITIES.length).toBeGreaterThan(0);
    for (const entry of CAPABILITIES) {
      expect(entry.key.trim()).not.toBe('');
      expect(entry.title.trim()).not.toBe('');
      expect(entry.oneLiner.trim()).not.toBe('');
      expect(entry.detail.trim()).not.toBe('');
    }
  });

  it('自我管理和调度入口都区分定时任务的保存地点与实际运行位置', () => {
    for (const key of ['self-management', 'scheduler']) {
      const detail = findCapability(key)?.detail;
      expect(detail).toContain('schedule_list_models');
      expect(detail).toContain('agentDeviceId');
      expect(detail).not.toContain('cindy_scheduler');
    }
  });

  it('key 不重复', () => {
    const keys = CAPABILITIES.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('listCapabilityIndex 只暴露索引字段,不带 detail', () => {
    for (const item of listCapabilityIndex()) {
      expect(Object.keys(item).sort()).toEqual(['key', 'oneLiner', 'title']);
    }
  });

  it('about-cindy 覆盖产品身份与源码仓库', () => {
    const entry = findCapability('about-cindy');
    expect(entry).toBeDefined();
    expect(entry!.detail).toContain('https://github.com/horacejett/olume-next');
    // 执行位置不能被写死成客户端:SSH 远程工作区下 agent 进程在远端主机。
    expect(entry!.detail).toContain('SSH 远程工作区');
    // 官网是区域敏感的:两个都要给,只给国际版会把大陆用户导错。
    expect(entry!.detail).toContain('https://olume.cn');
    expect(entry!.detail).toContain('https://olume.ai');
  });

  it('issue-tracker 不套固定问卷,并说明自动附加环境含 Harness / 模型 ID', () => {
    const entry = findCapability('issue-tracker');
    expect(entry).toBeDefined();
    expect(entry!.detail).toContain('不套固定问卷');
    expect(entry!.detail).toContain('Harness / 模型 ID');
    expect(entry!.detail).toContain('提交时的任务环境');
    expect(entry!.detail).toContain('不要声称截图已附');
    expect(entry!.detail).toContain('不写源码级方案');
    expect(entry!.detail).toContain('不一定是出问题的那个');
    expect(entry!.detail).toContain('实际故障环境按需写进正文');
  });

  it('session-handoff 写明 send_to_session 发给已有任务时 target_session_id 必传, 省略即进入新建 (#4884)', () => {
    const entry = findCapability('session-handoff');
    expect(entry).toBeDefined();
    expect(entry!.detail).toContain('target_session_id 必传');
    expect(entry!.detail).toContain('list_sessions');
    expect(entry!.detail).toContain('wake_kind=created');
    // jump 撞忙已改为入队,旧的「本工具不排队」说法会误导 skill 自己 retry/backoff。
    expect(entry!.detail).not.toContain('本工具不排队');
    expect(entry!.detail).toContain('wake_kind=queued');
  });

  it('collab-mode 明确 Pi 可作本地 Lead 和 Worker，且不扩大到 SSH 远程 Pi', () => {
    const entry = findCapability('collab-mode');

    expect(entry).toBeDefined();
    expect(entry!.detail).toContain('Claude Code / Codex / Pi 本地项目或对话 session');
    expect(entry!.detail).toContain('也都可以作为 Worker');
    expect(entry!.detail).toContain('SSH 远程 Lead 与 Worker 当前只支持 Claude Code / Codex');
  });
});

describe('get_capabilities tool', () => {
  it('不传 key 时返回包含 about-cindy 的索引', async () => {
    const h = await connect(createXdtHelperMcpServer({ logger: makeLogger() }, sessionCtx));
    try {
      const payload = parsePayload(
        await h.client.callTool({
          name: 'call_tool',
          arguments: { name: 'get_capabilities', args: {} },
        }),
      );

      expect(payload.ok).toBe(true);
      const caps = payload.capabilities as Array<{ key: string; detail?: unknown }>;
      expect(caps.map((c) => c.key)).toContain('about-cindy');
      // 索引不应该带 detail —— 否则渐进式发现省 token 的意义就没了。
      expect(caps.every((c) => c.detail === undefined)).toBe(true);
    } finally {
      await h.cleanup();
    }
  });

  it('传 key=about-cindy 时返回 ok 与非空 detail', async () => {
    const h = await connect(createXdtHelperMcpServer({ logger: makeLogger() }, sessionCtx));
    try {
      const payload = parsePayload(
        await h.client.callTool({
          name: 'call_tool',
          arguments: { name: 'get_capabilities', args: { key: 'about-cindy' } },
        }),
      );

      expect(payload.ok).toBe(true);
      const capability = payload.capability as { key: string; detail: string };
      expect(capability.key).toBe('about-cindy');
      expect(capability.detail.trim().length).toBeGreaterThan(0);
    } finally {
      await h.cleanup();
    }
  });

  it('未知 key 返回 UNKNOWN_KEY,且 available 列表与当前清单同步', async () => {
    const h = await connect(createXdtHelperMcpServer({ logger: makeLogger() }, sessionCtx));
    try {
      const payload = parsePayload(
        await h.client.callTool({
          name: 'call_tool',
          arguments: { name: 'get_capabilities', args: { key: 'no-such-capability' } },
        }),
      );

      expect(payload.ok).toBe(false);
      expect(payload.errorCode).toBe('UNKNOWN_KEY');
      const data = payload.data as { requested: string; available: string[] };
      expect(data.requested).toBe('no-such-capability');
      expect(data.available).toContain('about-cindy');
      expect(data.available).toEqual(CAPABILITIES.map((c) => c.key));
    } finally {
      await h.cleanup();
    }
  });

  it('给任务返回真实媒体工具和当前模型选择步骤', async () => {
    const h = await connect(createXdtHelperMcpServer({ logger: makeLogger() }, sessionCtx));
    try {
      const payload = parsePayload(await h.client.callTool({
        name: 'call_tool',
        arguments: { name: 'get_capabilities', args: { key: 'ai-art' } },
      }));
      expect(payload.ok).toBe(true);
      expect(payload.capability).toMatchObject({ key: 'ai-art' });
      const { detail } = payload.capability as { detail: string };
      expect(detail).toContain('media 工具');
      expect(detail).toContain('list_models');
      expect(detail).toContain('image.generate');
      expect(detail).not.toContain('image_generate');
    } finally {
      await h.cleanup();
    }
  });
});

describe('当前任务的工具发现与执行', () => {
  // v0.1.198 跨机创建：注册表单测无法覆盖 MCP 发现、授权和回执传递。用内存 transport 跑模型实际调用路径。
  it('发现跨机新建参数，逐次授权原请求，返回目标电脑和实际执行目录', async () => {
    const name = 'send_to_session';
    const args = {
      message: 'Start work', device: 'work-pc', title: 'Work', project_path: '/projects/product',
      working_dir: '/projects/product', use_worktree: true, agent_kind: 'codex',
      model: 'model-a', effort: 'high', fast: false,
    };
    const sendToSession = vi.fn(async () => ({
      ok: true as const, targetDeviceId: 'work-pc', targetSessionId: 'work-pc::child',
      agentKind: 'codex' as const, wakeKind: 'created' as const, targetTitle: 'Work', targetLastUserSendAt: null,
      projectDir: '/projects/product', workspaceKind: 'project' as const,
      workingDir: '/worktrees/child', worktreePath: '/worktrees/child',
    }));
    let allow = false;
    const h = await connect(createXdtHelperMcpServer({
      sendToSession,
      authorizeCall: async input => {
        expect(input).toMatchObject({ server: 'cindy_helper', sessionId: sessionCtx.sessionId, tool: name, args });
        return allow ? { ok: true } : { ok: false, errorCode: 'USER_CANCELLED', message: '取消' };
      },
    }, sessionCtx));
    const create = async () => parsePayload(await h.client.callTool({ name: 'call_tool', arguments: { name, args } }));
    try {
      const exact = parsePayload(await h.client.callTool({ name: 'list_tools', arguments: { name } }));
      expect(exact).toMatchObject({ tool: { name, inputSchema: {
        properties: { device: { type: 'string' }, project_path: expect.any(Object) }, additionalProperties: false,
      } } });
      expect(await create()).toMatchObject({ ok: false, errorCode: 'USER_CANCELLED' });
      expect(sendToSession).not.toHaveBeenCalled();
      allow = true;
      expect(await create()).toMatchObject({
        ok: true, target_device_id: 'work-pc', target_session_id: 'work-pc::child', wake_kind: 'created',
        project_path: '/projects/product', workspace_kind: 'project', working_dir: '/worktrees/child',
        worktree_path: '/worktrees/child',
      });
      expect(sendToSession).toHaveBeenCalledWith(expect.objectContaining({
        dispatcherSessionId: sessionCtx.sessionId, message: 'Start work', device: 'work-pc', title: 'Work',
        projectDir: '/projects/product', workingDir: '/projects/product', useWorktree: true,
        agentKind: 'codex', model: 'model-a', effort: 'high', fast: false,
      }));
    } finally {
      await h.cleanup();
    }
  });

  it('撤权后隐藏原有操作并拒绝旧调用，恢复后仍逐次授权', async () => {
    let surface: 'bot' | 'default' | 'restricted' = 'bot';
    let allow = true;
    const list = vi.fn(async () => ({ ok: true as const, skills: [] }));
    const name = 'list_teammate_skills';
    const h = await connect(createXdtHelperMcpServer({
      botSkills: { list, save: vi.fn() },
      resolveSurface: async () => surface,
      authorizeCall: async input => allow || input.tool !== name
        ? { ok: true } : { ok: false, errorCode: 'TASK_OUT_OF_SCOPE', message: '当前轮次不可用' },
    }, { ...sessionCtx, sessionInstanceId: 'turn-a' }));
    const call = async (tool: string, args = {}) => parsePayload(await h.client.callTool({ name: tool, arguments: args }));
    const query = () => call('list_tools', { query: '伙伴技能' });
    const visible = async () => (await h.client.listTools()).tools.some(tool => tool.name === name);
    const detail = () => call('call_tool', { name: 'get_capabilities', args: {
      scope: 'control', key: 'teammates.capabilities', operation: name,
    } });
    try {
      expect(await visible()).toBe(true);
      expect(await query()).toMatchObject({ items: [expect.objectContaining({ key: 'teammates.capabilities' })] });
      const exact = await call('list_tools', { name });
      expect(exact).toMatchObject({ tool: { name, inputSchema: { additionalProperties: false } } });
      expect(await detail()).toMatchObject({ control: { operations: [
        expect.objectContaining({ name, inputSchema: (exact.tool as { inputSchema: unknown }).inputSchema }),
      ] } });
      expect(list).not.toHaveBeenCalled();
      expect(await call('call_tool', { name, args: {} })).toMatchObject({ ok: true });
      expect(list).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        callerSessionId: sessionCtx.sessionId, callerSessionInstanceId: 'turn-a',
      }));

      surface = 'default';
      expect(await visible()).toBe(false);
      expect(JSON.stringify(await query())).not.toContain('teammates.capabilities');
      expect(await detail()).toMatchObject({ errorCode: 'UNKNOWN_CONTROL' });
      expect(await call('list_tools', { name })).toMatchObject({ errorCode: 'CAPABILITY_NOT_AVAILABLE' });
      expect(await call(name)).toMatchObject({ errorCode: 'CAPABILITY_NOT_AVAILABLE' });
      expect(await call('call_tool', { name })).toMatchObject({ errorCode: 'CAPABILITY_NOT_AVAILABLE' });
      surface = 'restricted';
      expect(await query()).toMatchObject({ ok: false, errorCode: 'CAPABILITY_NOT_AVAILABLE' });
      surface = 'bot';
      allow = false;
      expect(await visible()).toBe(true);
      expect(await call(name)).toMatchObject({ errorCode: 'TASK_OUT_OF_SCOPE' });
      expect(await call('call_tool', { name })).toMatchObject({ errorCode: 'TASK_OUT_OF_SCOPE' });
      expect(list).toHaveBeenCalledTimes(1);
      allow = true;
      expect(await call(name)).toMatchObject({ ok: true });
      expect(list).toHaveBeenCalledTimes(2);
    } finally { await h.cleanup(); }
  });

  it('按会话和可见操作分页，拒绝旧游标、混合查询与未注册操作', async () => {
    const rename = vi.fn();
    const ctx = { ...sessionCtx, sessionInstanceId: 'instance-1' };
    const h = await connect(createXdtHelperMcpServer({
      setCurrentSessionTitle: rename, setSessionsStatus: vi.fn(), renameSessions: vi.fn(),
      completeSessions: vi.fn(), openSession: vi.fn(),
      sessionControl: {
        updateQueuedMessage: vi.fn(), cancelQueuedMessage: vi.fn(), steerQueuedMessage: vi.fn(),
        moveQueuedMessage: vi.fn(), steerSession: vi.fn(), stopSessionTurn: vi.fn(),
        getSessionRuntime: vi.fn(), setSessionRuntime: vi.fn(),
      },
    }, { ...sessionCtx, getSessionContext: () => ctx }));
    const read = async (args = {}) => parsePayload(await h.client.callTool({
      name: 'call_tool', arguments: { name: 'get_capabilities', args: { scope: 'control', ...args } },
    }));
    const discover = async (args: Record<string, string>) =>
      parsePayload(await h.client.callTool({ name: 'list_tools', arguments: args }));
    try {
      expect(JSON.stringify(await read()).length).toBeLessThan(2500);
      expect(await read({ key: 'native.set_current_session_title' })).toMatchObject({
        control: { operations: [expect.objectContaining({ name: 'set_current_session_title' })] },
      });
      expect(await discover({ name: 'send_to_session' })).toMatchObject({ errorCode: 'CAPABILITY_NOT_AVAILABLE' });
      expect(await discover({ query: '任务', category: 'control' })).toMatchObject({ errorCode: 'INVALID_ARGS' });
      expect(await read({ key: 'missing' })).toMatchObject({ errorCode: 'UNKNOWN_CONTROL' });
      expect(await read({ key: 'tasks.inbox', operation: 'archive_sessions' })).toMatchObject({ errorCode: 'UNKNOWN_OPERATION' });
      for (const query of ['archive session task', '归档任务 archive session', '归档任务', '把这些任务归档', '取消归档']) {
        const items = (await discover({ query })).items as { key: string }[];
        expect(items[0], query).toMatchObject({ key: 'tasks.organization', availability: 'available' });
      }
      const page = await read({ category: 'tasks' });
      expect(page.complete).toBe(false);
      const next = await read({ category: 'tasks', cursor: page.nextCursor });
      const firstKeys = new Set((page.items as { key: string }[]).map(item => item.key));
      expect((next.items as { key: string }[]).every(item => !firstKeys.has(item.key))).toBe(true);
      expect(await read({ toolQuery: '任务', cursor: page.nextCursor })).toMatchObject({ errorCode: 'INVALID_CURSOR' });
      ctx.sessionInstanceId = 'instance-2';
      expect(await read({ category: 'tasks', cursor: page.nextCursor })).toMatchObject({ errorCode: 'INVALID_CURSOR' });
      expect(rename).not.toHaveBeenCalled();
    } finally { await h.cleanup(); }
  });
});

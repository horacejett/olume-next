// 移植 Cindy v0.1.206 #24940 的 plan-mode.test.ts 和 maker.test.ts 固定提交断言。
// 本入口只暴露只读工具，使用合成的宿主读取器，测试不启动 SDK 或工作区。
import { describe, expect, it, vi } from 'vitest';
import { projectSnapshotNote } from '../project-checkout.js';
import { runProjectQuery, SNAPSHOT_QUERY_TOOL, type ProjectQueryOptions } from '../project-query.js';

const commit = 'b'.repeat(40);
const ancestor = 'a'.repeat(40);

function fixture() {
  const read = vi.fn(async () => 'pinned');
  const snapshot = { commit, read, activate: vi.fn() };
  const options: ProjectQueryOptions = {
    sessionId: 'session-ordinary-project',
    readOnlyTools: true,
    isCurrent: () => true,
    snapshot,
  };
  return { snapshot, options };
}

function request(operation: string, args: Record<string, unknown> = {}) {
  return { operation, arguments_json: JSON.stringify(args) };
}

describe('固定提交的本地项目查询', () => {
  it('在工具索引与检出前说明中列出六项只读操作，不向模型提供激活或写入入口', () => {
    const operations = ['snapshot_list', 'snapshot_read', 'snapshot_search', 'snapshot_log', 'snapshot_show', 'snapshot_branches'];
    expect(SNAPSHOT_QUERY_TOOL.name).toBe('cindy_project_query');
    expect(SNAPSHOT_QUERY_TOOL.inputSchema).toEqual({
      type: 'object', required: ['operation', 'arguments_json'], additionalProperties: false,
      properties: { operation: { type: 'string', enum: operations }, arguments_json: { type: 'string' } },
    });
    const note = projectSnapshotNote(commit);
    expect(note).toContain(commit);
    for (const operation of operations) {
      expect(SNAPSHOT_QUERY_TOOL.description).toContain(operation);
      expect(note).toContain(operation);
    }
    expect(note).not.toMatch(/cindy_request_worktree|snapshot_document/);
    expect(projectSnapshotNote('HEAD')).toBe('');
  });

  it('读取固定版本并向三项历史操作传递 SHA，始终不触发检出', async () => {
    const { snapshot, options } = fixture();
    await expect(runProjectQuery({ operation: 'snapshot_read', arguments_json: '{"path":"test.ts"}' }, options))
      .resolves.toBe('pinned');
    for (const operation of ['snapshot_log', 'snapshot_show', 'snapshot_branches']) {
      await expect(runProjectQuery({ operation, arguments_json: JSON.stringify({ sha: snapshot.commit }) }, options))
        .resolves.toBe('pinned');
      expect(snapshot.read).toHaveBeenCalledWith(operation, { sha: snapshot.commit });
    }
    expect(snapshot.activate).not.toHaveBeenCalled();
  });

  it('将未指定 SHA、祖先提交、文件路径、字面搜索和分页参数原样传递', async () => {
    const { snapshot, options } = fixture();
    const cases = [
      ['snapshot_log', {}],
      ['snapshot_show', { sha: ancestor, offset: 0, limit: 201 }],
      ['snapshot_list', { path: '.', offset: 1 }],
      ['snapshot_search', { query: 'foo[bar]', path: 'src', limit: 1 }],
    ] as const;
    for (const [operation, args] of cases) {
      await expect(runProjectQuery(request(operation, args), options)).resolves.toBe('pinned');
      expect(snapshot.read).toHaveBeenLastCalledWith(operation, args);
    }
    expect(snapshot.read).toHaveBeenCalledTimes(cases.length);
  });

  it('支持 SHA-256 仓库但不能在同一请求中混用两种哈希长度', async () => {
    const { snapshot, options } = fixture();
    snapshot.commit = 'e'.repeat(64);
    await expect(runProjectQuery(request('snapshot_show', { sha: commit }), options)).resolves.toBeUndefined();
    await expect(runProjectQuery(request('snapshot_show', { sha: 'f'.repeat(64) }), options)).resolves.toBe('pinned');
    expect(snapshot.read).toHaveBeenCalledOnce();
  });

  it('拒绝未授权的工具、非对象参数、跨操作字段及非法页码，不调用宿主', async () => {
    const { snapshot, options } = fixture();
    for (const invalid of [
      null, {}, Object.create(request('snapshot_list')), { ...request('snapshot_log'), sessionId: 'other' },
      ...['[]', 'null', '{', 3, ' '.repeat(16_384) + '{}'].map(arguments_json => ({ operation: 'snapshot_list', arguments_json })),
      ...['snapshot_document', 'github_info', 'cindy_request_worktree', 'snapshot_write', 'toString'].map(name => request(name)),
      request('snapshot_read', { path: 'test.ts', sha: ancestor }), request('snapshot_read'),
      request('snapshot_list', { path: 12 }), request('snapshot_search', { query: '\n' }),
      request('snapshot_search', { query: 'x', sha: ancestor }), request('snapshot_branches', { path: '.' }),
      request('snapshot_log', { offset: 0.5 }), request('snapshot_log', { offset: -1 }),
      request('snapshot_show', { limit: 0 }), request('snapshot_show', { limit: '3' }),
      request('snapshot_log', { sha: 'HEAD' }), request('snapshot_branches', { sha: commit.toUpperCase() }),
    ]) {
      await expect(runProjectQuery(invalid, options)).resolves.toBeUndefined();
    }
    expect(snapshot.read).not.toHaveBeenCalled();
  });

  it('只接受当前只读会话的有效固定提交', async () => {
    const { snapshot, options } = fixture();
    for (const overrides of [
      { sessionId: '' }, { sessionId: '   ' }, { readOnlyTools: false }, { isCurrent: () => false },
      { snapshot: { ...snapshot, commit: 'HEAD' } },
    ]) {
      const context = { ...options, ...overrides } as ProjectQueryOptions;
      await expect(runProjectQuery(request('snapshot_log'), context)).resolves.toBeUndefined();
    }
    expect(snapshot.read).not.toHaveBeenCalled();
  });

  it('读取期间切换会话会丢弃迟到结果，宿主异常不泄漏路径或原始错误', async () => {
    const { snapshot, options } = fixture();
    const pending = Promise.withResolvers<string>();
    snapshot.read.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('SYNTHETIC_PRIVATE_PATH'));
    let current = true;
    const result = runProjectQuery(request('snapshot_list'), { ...options, isCurrent: () => current });
    expect(snapshot.read).toHaveBeenCalledOnce();
    current = false;
    pending.resolve('previous-owner');
    await expect(result).resolves.toBeUndefined();
    await expect(runProjectQuery(request('snapshot_list'), options)).resolves.toBeUndefined();
    expect(snapshot.read).toHaveBeenCalledTimes(2);
  });

  it('即使会话标记未更新，宿主在读取中更换固定提交也不返回旧结果', async () => {
    const { snapshot, options } = fixture();
    const result = runProjectQuery(request('snapshot_log'), options);
    snapshot.commit = ancestor;
    await expect(result).resolves.toBeUndefined();
  });
});

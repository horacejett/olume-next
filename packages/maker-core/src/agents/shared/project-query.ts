// 移植 Cindy v0.1.206 #24940（Apache-2.0）SNAPSHOT_QUERY_TOOL 和 runProjectQuery 的快照读取分支。
// 仅允许宿主绑定的六项本地查询，无通用工具调用、文档写入或工作区激活接口。
import { isProjectCommit } from './project-checkout.js';

const snapshotOperations = Object.freeze([
  'snapshot_list', 'snapshot_read', 'snapshot_search', 'snapshot_log', 'snapshot_show', 'snapshot_branches',
] as const);

export type ProjectSnapshotOperation = (typeof snapshotOperations)[number];

export const SNAPSHOT_QUERY_TOOL = {
  name: 'cindy_project_query',
  description: 'Inspect the pinned project commit. Pass arguments_json as a JSON object encoded as text. ' +
    'snapshot_list: optional path. snapshot_read: relative file path in path. snapshot_search: literal query, optional path. ' +
    'snapshot_log lists commits, snapshot_show lists changed files against the first parent, snapshot_branches lists containing local branches. ' +
    'Only these three accept optional sha (full lowercase hash of the pinned commit or an ancestor, defaults to pinned). ' +
    'Paginate with offset (nextOffset) and limit. Read only. No repository writes or downloads.',
  inputSchema: {
    type: 'object', required: ['operation', 'arguments_json'], additionalProperties: false,
    properties: { operation: { type: 'string', enum: snapshotOperations }, arguments_json: { type: 'string' } },
  },
} as const;

export interface ProjectQueryOptions {
  sessionId: string;
  readOnlyTools: true;
  /** 宿主校验绑定的账号、会话世代和项目。 */
  isCurrent: () => boolean;
  snapshot: {
    commit: string;
    read: (operation: ProjectSnapshotOperation, args: Record<string, unknown>) => Promise<string>;
  };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

// 在派发前按操作拒绝额外参数。路径隔离和祖先关系必须由读取仓库的宿主再次核验。
function validSnapshotArgs(operation: ProjectSnapshotOperation, args: Record<string, unknown>, commit: string): boolean {
  const { offset, limit, sha, path, query } = args;
  if (offset !== undefined && (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0)) return false;
  if (limit !== undefined && (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1)) return false;

  const search = operation === 'snapshot_search';
  const history = operation === 'snapshot_log' || operation === 'snapshot_show' || operation === 'snapshot_branches';
  const allowed = [history ? 'sha' : 'path', 'limit', 'offset'];
  if (search) allowed.push('query');
  if (Object.keys(args).some(key => !allowed.includes(key))) return false;
  if (history) return sha === undefined || (isProjectCommit(sha) && sha.length === commit.length);
  if (path !== undefined && typeof path !== 'string') return false;
  if (operation === 'snapshot_read') return !!path && path !== '.';
  return !search || (typeof query === 'string' && !!query.trim() && query.length <= 512 && !/[\r\n\0]/.test(query));
}

export async function runProjectQuery(input: unknown, options: ProjectQueryOptions): Promise<string | undefined> {
  try {
    const { sessionId, readOnlyTools, snapshot, isCurrent } = options;
    if (readOnlyTools !== true || typeof sessionId !== 'string' || !sessionId.trim() || isCurrent() !== true) return;
    const { commit } = snapshot;
    if (!isProjectCommit(commit)) return;

    const request = record(input);
    if (!request || Object.keys(request).length !== 2
      || !Object.hasOwn(request, 'operation') || !Object.hasOwn(request, 'arguments_json')) return;
    const { operation: name, arguments_json: json } = request;
    const operation = snapshotOperations.find(value => value === name);
    if (!operation || typeof json !== 'string' || json.length > 16_384) return;
    const args = record(JSON.parse(json));
    if (!args || !validSnapshotArgs(operation, args, commit)) return;

    const text = await snapshot.read(operation, args);
    if (isCurrent() !== true || options.sessionId !== sessionId || options.snapshot.commit !== commit) return;
    return text;
  } catch {
    // 与上游一致，宿主错误或会话失效时不把本地路径和原始错误返回给模型。
    return;
  }
}

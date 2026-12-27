/**
 * chatHistoryReader.ts —— 给 cindy_helper 的 history 类 MCP 工具用的纯查询层。
 *
 * 三个函数:
 *  - listWorkdirsForHistory  → 列出所有出现在 sessions.working_dir 里的目录 + 聚合
 *  - listSessionsForHistory  → 按 workdir / 时间段 / agentKind 过滤 session 列表
 *  - getMessagesForHistory   → 按多种过滤组合拉 messages, JOIN session 元数据
 *
 * 设计要点:
 *  - 消息按 (createdAt, rowid)、其它历史按 (createdAt, id) 分页，保证同毫秒顺序稳定
 *  - 不暴露 IPC, 仅供 mcp-providers.ts 注入给 xdt-helper MCP server
 *  - content / agentMeta JSON 解析复用 mapper.ts 已有逻辑, 保证形态一致
 *  - 时间参数从工具层进来时已经是 unix ms (由 tool handler 把 ISO 转好); reader 不做时间转换
 */

import { and, asc, desc, eq, gt, gte, lt, inArray, isNotNull, isNull, ne, not, or, sql } from 'drizzle-orm';

import type { HistoryCompanion } from '@cindy/mcps';
import { historyCompanionJson, parseHistoryCompanion, teammateHistoryFilter } from './historyCompanion';
import { COMPANION_DIRECT_CLIENT_PREFIX, COMPANION_HISTORY_CLIENT_PREFIX } from '../companion-cloud/mirror.js';
import type { DbClient } from './client/DbClient.js';
import { fetchMessageCounts } from './messageCounts.js';
import { historyPageWithinBudget } from './historyPageBudget';
import { getDbClient } from './client/current';
import { sessions, messages } from './schema';
import { messageToCamel } from './mapper';
import { parseOrcaRemoteLead, type OrcaRemoteLead } from '../../shared/orcaRemoteWorker.js';
import { remoteVisibleSessionSql } from './ipc/botRemoteVisibility.js';
import {
  managedDialogueRootLikePatterns,
  normalizeHistoryWorkingDir,
  resolveStoredWorkingDirCandidates,
} from './workingDirHistoryFilter';

const messageRowid = sql<number>`"messages"."rowid"`;

function remoteOrcaHistoryIdentity(raw: unknown): { orcaRemoteLead?: OrcaRemoteLead } {
  const lead = parseOrcaRemoteLead(raw);
  return lead ? { orcaRemoteLead: lead } : {};
}

// ── Types ───────────────────────────────────────────────────────────────────

export type HistoryOrder = 'asc' | 'desc';
export type HistoryAgentKind = 'cc' | 'codex' | 'pi' | 'acp';

export interface HistoryCursor {
  createdAt: number; // unix ms
  id: string;
  /** SQLite insertion-order tie-breaker for message history cursors. */
  rowid?: number;
}

export interface HistoryPage<T> {
  items: T[];
  nextCursor: HistoryCursor | null;
  hasMore: boolean;
}

// ── list_workdirs ───────────────────────────────────────────────────────────

export interface ListWorkdirsParams {
  sessionIds?: string[] | null;
  limit: number;
  cursor: HistoryCursor | null; // cursor.createdAt = lastSessionAt 的 ms; cursor.id = workingDir 字符串
  order: HistoryOrder;
}

export interface WorkdirAggregate {
  workingDir: string;
  sessionCount: number;
  firstSessionAt: number; // unix ms
  lastSessionAt: number; // unix ms
  agentKinds: string[];
}

/**
 * 列出所有 sessions.workingDir(去 NULL + 去 deleted), 按最后活动时间排序。
 * Cursor 形态: { createdAt: lastSessionAt(ms), id: workingDir(string) }
 *
 * slash-variant 合组在内存做(SQL 表达式复刻 normalizeWorkingDirForStorage 会
 * 产生第二份归一实现, 漂移风险大于收益)。物化集合的有界性靠 SQL 侧排除
 * app-managed dialogue 目录保证(见下), 剩余行数是用户项目数量级(< 100),
 * 全量拉回 + 内存合并 + over-fetch 判 hasMore 开销可忽略。
 */
export async function listWorkdirsForHistory(
  params: ListWorkdirsParams,
): Promise<HistoryPage<WorkdirAggregate>> {
  const scopedSessionIds = params.sessionIds ?? null;
  if (scopedSessionIds !== null && scopedSessionIds.length === 0) {
    return { items: [], nextCursor: null, hasMore: false };
  }
  const db = getDbClient().drizzle;
  const orderFn = params.order === 'asc' ? asc : desc;
  // SQLite GROUP_CONCAT 没有内置 DISTINCT 区分; 用 sql 表达式更直观, 后端再 split
  const lastTs = sql<number>`MAX(${sessions.createdAt})`;
  const firstTs = sql<number>`MIN(${sessions.createdAt})`;
  const cnt = sql<number>`COUNT(*)`;
  const kinds = sql<string>`GROUP_CONCAT(DISTINCT ${sessions.agentKind})`;

  // 基础过滤: 不要 deleted, 不要无 workingDir
  const baseConds = [ne(sessions.status, 'deleted'), isNotNull(sessions.workingDir)];
  if (scopedSessionIds !== null) baseConds.push(inArray(sessions.id, scopedSessionIds));
  // 排除 app-managed dialogue 子树(<userData>/dialogues/<day>/<sessionId>):
  // 每个 standalone dialogue 会话一个目录, 是无界增长源——不排除的话大聊天历史
  // 用户一次 list_workdirs 会物化上千个单会话组(Codex review)。它们是内部
  // 实现细节而非用户项目目录, 对「按目录组织历史」没有检索意义。显式指定了
  // 真实目录的 dialogue 不在 managed root 下, 不受影响。模式带分隔符边界,
  // 相邻目录(如 <root>-project)不受误伤(见 managedDialogueRootLikePatterns)。
  for (const pattern of managedDialogueRootLikePatterns()) {
    baseConds.push(sql`${sessions.workingDir} NOT LIKE ${pattern} ESCAPE '!'`);
  }

  const rows = await db
    .select({
      workingDir: sessions.workingDir,
      sessionCount: cnt,
      firstSessionAt: firstTs,
      lastSessionAt: lastTs,
      agentKinds: kinds,
    })
    .from(sessions)
    .where(and(...baseConds))
    .groupBy(sessions.workingDir)
    .orderBy(orderFn(lastTs), orderFn(sessions.workingDir));

  const merged = new Map<string, WorkdirAggregate>();
  for (const r of rows) {
    const key = normalizeHistoryWorkingDir(r.workingDir) ?? (r.workingDir as string);
    const agentKinds = (r.agentKinds ?? '').split(',').filter((s) => s.length > 0);
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, {
        workingDir: key,
        sessionCount: Number(r.sessionCount),
        firstSessionAt: Number(r.firstSessionAt),
        lastSessionAt: Number(r.lastSessionAt),
        agentKinds,
      });
      continue;
    }
    existing.sessionCount += Number(r.sessionCount);
    existing.firstSessionAt = Math.min(existing.firstSessionAt, Number(r.firstSessionAt));
    existing.lastSessionAt = Math.max(existing.lastSessionAt, Number(r.lastSessionAt));
    existing.agentKinds = [...new Set([...existing.agentKinds, ...agentKinds])];
  }
  // tiebreak 必须与下方 afterCursor 的 `>` / `<` 用同一比较语义(JS 码元序,
  // 与旧 SQL 路径的 SQLite BINARY collation 对齐)。混用 localeCompare 会在
  // lastSessionAt 相同且目录跨页边界时漏项/重复(如 'a' vs 'B' 两种序相反)。
  const compareDir = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  const ordered = [...merged.values()].sort((a, b) => {
    const byTime = params.order === 'asc'
      ? a.lastSessionAt - b.lastSessionAt
      : b.lastSessionAt - a.lastSessionAt;
    if (byTime !== 0) return byTime;
    return params.order === 'asc'
      ? compareDir(a.workingDir, b.workingDir)
      : compareDir(b.workingDir, a.workingDir);
  });
  const afterCursor = params.cursor
    ? ordered.filter((item) => params.order === 'asc'
      ? item.lastSessionAt > params.cursor!.createdAt ||
        (item.lastSessionAt === params.cursor!.createdAt && item.workingDir > params.cursor!.id)
      : item.lastSessionAt < params.cursor!.createdAt ||
        (item.lastSessionAt === params.cursor!.createdAt && item.workingDir < params.cursor!.id))
    : ordered;
  const hasMore = afterCursor.length > params.limit;
  const items = hasMore ? afterCursor.slice(0, params.limit) : afterCursor;
  const last = items[items.length - 1];
  const nextCursor: HistoryCursor | null = hasMore && last
    ? { createdAt: last.lastSessionAt, id: last.workingDir }
    : null;
  return { items, nextCursor, hasMore };
}

// ── list_sessions ───────────────────────────────────────────────────────────

export interface ListSessionsParams {
  teammateId?: string;
  source?: string;
  timeField?: 'created' | 'activity';
  remoteVisibleOnly?: boolean;
  sessionIds?: string[] | null;
  workdir: string | null;
  fromMs: number | null;
  toMs: number | null;
  agentKind: HistoryAgentKind | null;
  includeDeleted: boolean;
  limit: number;
  cursor: HistoryCursor | null;
  order: HistoryOrder;
}

export interface SessionSummary {
  pinnedAt: number | null;
  hiddenAt: number | null;
  lastActivityAt: number;
  companion: HistoryCompanion | null;
  id: string;
  title: string;
  workingDir: string | null;
  agentKind: string;
  workspaceKind: string;
  model: string;
  status: string;
  source: string;
  orcaRole: string | null;
  orcaRemoteLead?: OrcaRemoteLead;
  parentSessionId: string | null;
  createdAt: number;
  updatedAt: number;
  userSendAt: number | null;
  messageCount: number;
}

export async function listSessionsForHistory(
  params: ListSessionsParams,
): Promise<HistoryPage<SessionSummary>> {
  const scopedSessionIds = params.sessionIds ?? null;
  if (scopedSessionIds !== null && scopedSessionIds.length === 0) {
    return { items: [], nextCursor: null, hasMore: false };
  }
  const db = getDbClient().drizzle;
  const orderFn = params.order === 'asc' ? asc : desc;

  const lastActivityAt = sql<number>`MAX(${sessions.createdAt}, ${sessions.updatedAt}, COALESCE(${sessions.userSendAt}, 0))`;
  const time = params.timeField === 'activity' ? lastActivityAt : sql<number>`${sessions.createdAt}`;
  const conds = [];
  if (params.teammateId) conds.push(teammateHistoryFilter(sql`${sessions.id}`, params.teammateId));
  if (params.source) conds.push(sql`${sessions.source} = ${params.source}`);
  if (params.remoteVisibleOnly) conds.push(sql.raw(remoteVisibleSessionSql('sessions')));
  if (scopedSessionIds !== null) conds.push(inArray(sessions.id, scopedSessionIds));
  if (!params.includeDeleted) conds.push(ne(sessions.status, 'deleted'));
  if (params.workdir !== null) {
    const candidates = await resolveStoredWorkingDirCandidates(params.workdir);
    if (candidates.length === 0) return { items: [], nextCursor: null, hasMore: false };
    conds.push(inArray(sessions.workingDir, candidates));
  }
  if (params.fromMs !== null) conds.push(gte(time, params.fromMs));
  if (params.toMs !== null) conds.push(lt(time, params.toMs));
  if (params.agentKind !== null) conds.push(eq(sessions.agentKind, params.agentKind));

  if (params.cursor) {
    const { createdAt: c, id } = params.cursor;
    if (params.order === 'desc') {
      conds.push(
        or(lt(time, c), and(eq(time, c), lt(sessions.id, id))),
      );
    } else {
      conds.push(
        or(
          sql`${time} > ${c}`,
          and(eq(time, c), sql`${sessions.id} > ${id}`),
        ),
      );
    }
  }

  const fetchLimit = params.limit + 1;

  const sessionRows = await db
    .select({
      lastActivityAt,
      companionJson: historyCompanionJson(sql`${sessions.id}`),
      id: sessions.id,
      title: sessions.title,
      workingDir: sessions.workingDir,
      agentKind: sessions.agentKind,
      workspaceKind: sessions.workspaceKind,
      model: sessions.model,
      status: sessions.status,
      pinnedAt: sessions.pinnedAt,
      hiddenAt: sessions.hiddenAt,
      source: sessions.source,
      orcaRole: sessions.orcaRole,
      orcaRemoteLead: sessions.orcaRemoteLead,
      parentSessionId: sessions.parentSessionId,
      createdAt: sessions.createdAt,
      updatedAt: sessions.updatedAt,
      userSendAt: sessions.userSendAt,
    })
    .from(sessions)
    .where(and(...conds))
    .orderBy(orderFn(time), orderFn(sessions.id))
    .limit(fetchLimit);

  const sliced = sessionRows.slice(0, params.limit);

  const countMap = await fetchMessageCounts(db, sliced.map(session => session.id));

  const items: SessionSummary[] = historyPageWithinBudget(sliced.map((r) => ({
    lastActivityAt: r.lastActivityAt,
    companion: parseHistoryCompanion(r.companionJson),
    id: r.id,
    title: r.title,
    workingDir: r.workingDir,
    agentKind: r.agentKind,
    workspaceKind: r.workspaceKind,
    model: r.model,
    status: r.status,
    pinnedAt: r.pinnedAt,
    hiddenAt: r.hiddenAt,
    source: r.source,
    orcaRole: r.orcaRole,
    ...remoteOrcaHistoryIdentity(r.orcaRemoteLead),
    parentSessionId: r.parentSessionId,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    userSendAt: r.userSendAt,
    messageCount: countMap.get(r.id) ?? 0,
  })));
  const hasMore = sessionRows.length > items.length;
  const last = items[items.length - 1];
  const nextCursor: HistoryCursor | null = hasMore && last
    ? { createdAt: params.timeField === 'activity' ? last.lastActivityAt : last.createdAt, id: last.id }
    : null;
  return { items, nextCursor, hasMore };
}

export type HistoryRole =
  | 'user'
  | 'assistant'
  | 'tool_use'
  | 'tool_result'
  | 'ask_user'
  | 'plan_review'
  | 'thinking'
  | 'error';

export interface GetMessagesParams {
  sessionIds: string[] | null;
  workdir: string | null;
  fromMs: number | null;
  toMs: number | null;
  agentKind: HistoryAgentKind | null;
  roles: HistoryRole[] | null;
  pluginProgressInputId?: string;
  pluginOutputMessageId?: string;
  includeRewound: boolean;
  limit: number;
  cursor: HistoryCursor | null; // (messages.createdAt(ms), messages.rowid); id remains for legacy cursors
  order: HistoryOrder;
  tieBreaker?: 'rowid' | 'id' | 'cloud-id';
  roomOrder?: {
    sessionIds: string[];
    sourceIds: string[];
    positions: ReadonlyMap<string, HistoryCursor>;
  };
}

export interface HistoryMessage {
  historySortId?: string;
  id: string;
  /** Stable send/terminal identity, distinct from the storage row ID. */
  clientId?: string;
  sessionId: string;
  sessionWorkingDir: string | null;
  sessionAgentKind: string;
  sessionTitle: string;
  role: string;
  content: unknown; // JSON.parse 后原样
  toolUseId: string | null;
  agentMeta: unknown; // JSON.parse 后原样 (可能 null)
  createdAt: number; // unix ms
  rewindAt: number | null;
}

/**
 * workdir / agentKind 这两个过滤本质是 sessions 表上的字段。直接挂在
 * messages JOIN sessions 的 WHERE 里, planner 在大库下会陷入两难:
 *   - 走 sessions 索引拿 sessionId 集合 → 全量取 messages 内存排序;
 *   - 走 messages.createdAt 索引反向扫 → 大量行被 workdir post-filter 丢掉。
 * 两条路都跟库总量线性。
 *
 * 改成两段: 先用 idx_sessions_workdir_created 把候选 sessionId 拿出来,
 * 再以 IN-list 喂 messages 查询走 idx_messages_session_created。
 * 命中 sessionId 数 > MAX_WORKDIR_SESSION_RESOLUTION 时退回 join 模式 ——
 * 此时 IN-list 自身会膨胀, 不优化反而让 planner 自决更合适。
 */
const MAX_WORKDIR_SESSION_RESOLUTION = 5000;

export const HISTORY_CLOUD_ID_PREFIX = 'cloud:';

export function cloudHistoryPosition(message: { id: string; seq: string; createdAt: number }): HistoryCursor {
  const sequence = /^\d{1,20}$/.test(message.seq) ? message.seq.padStart(20, '0') + ':' : '';
  return { createdAt: message.createdAt, id: HISTORY_CLOUD_ID_PREFIX + sequence + message.id };
}

export function historyCloudSortId(message: Pick<HistoryMessage, 'id' | 'clientId' | 'historySortId'>): string {
  if (message.historySortId !== undefined) return message.historySortId;
  return message.clientId?.startsWith(COMPANION_HISTORY_CLIENT_PREFIX)
    ? HISTORY_CLOUD_ID_PREFIX + message.clientId.slice(COMPANION_HISTORY_CLIENT_PREFIX.length)
    : message.id;
}

export function compareHistoryMessageOrder(a: HistoryCursor, b: HistoryCursor, order: HistoryOrder): number {
  const diff = a.createdAt !== b.createdAt
    ? a.createdAt - b.createdAt
    : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  return order === 'desc' ? -diff : diff;
}

function excludeRoomCopies(room: NonNullable<GetMessagesParams['roomOrder']>) {
  const startsWith = (prefix: string) => sql`substr(${messages.clientId}, 1, ${prefix.length}) = ${prefix}`;
  const directBody = sql`substr(${messages.clientId}, ${COMPANION_DIRECT_CLIENT_PREFIX.length + 1})`;
  const directSeparator = sql`instr(${directBody}, ':')`;
  const directSource = sql`substr(${directBody}, ${directSeparator} + 1)`;
  const sourceId = sql`CASE
    WHEN ${startsWith(COMPANION_HISTORY_CLIENT_PREFIX)}
      THEN substr(${messages.clientId}, ${COMPANION_HISTORY_CLIENT_PREFIX.length + 1})
    WHEN ${startsWith(COMPANION_DIRECT_CLIENT_PREFIX)} AND ${directSeparator} > 0 AND instr(${directSource}, ':') = 0
      THEN ${directSource}
    END`;
  return not(and(
    inArray(messages.sessionId, room.sessionIds),
    sql`coalesce(${sourceId}, '') IN (SELECT value FROM json_each(${JSON.stringify(room.sourceIds)}))`,
  )!);
}

export async function getMessagesForHistory(
  params: GetMessagesParams,
  client?: DbClient,
): Promise<HistoryPage<HistoryMessage>> {
  if (params.sessionIds !== null && params.sessionIds.length === 0) {
    return { items: [], nextCursor: null, hasMore: false };
  }
  const db = (client ?? getDbClient()).drizzle;
  const orderFn = params.order === 'asc' ? asc : desc;

  // ── 两段查询: 当存在 sessions 侧过滤(workdir / agentKind), 先预解析 sessionId 集合 ──
  let sessionIdsToFilter = params.sessionIds;
  let dropSessionTableConds = false;
  // workdir 候选解析一次, 预解析分支与下方降级 join 分支复用同一集合
  const workdirCandidates =
    params.workdir !== null ? await resolveStoredWorkingDirCandidates(params.workdir) : null;
  if (workdirCandidates !== null && workdirCandidates.length === 0) {
    return { items: [], nextCursor: null, hasMore: false };
  }
  if (params.workdir !== null || params.agentKind !== null) {
    const sessionConds = [];
    if (workdirCandidates !== null) {
      sessionConds.push(inArray(sessions.workingDir, workdirCandidates));
    }
    if (params.agentKind !== null) sessionConds.push(eq(sessions.agentKind, params.agentKind));
    if (sessionIdsToFilter !== null && sessionIdsToFilter.length > 0) {
      sessionConds.push(inArray(sessions.id, sessionIdsToFilter));
    }
    const sessionRows = await db
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(...sessionConds))
      .limit(MAX_WORKDIR_SESSION_RESOLUTION + 1);
    if (sessionRows.length <= MAX_WORKDIR_SESSION_RESOLUTION) {
      const ids = sessionRows.map((r) => r.id);
      if (ids.length === 0) {
        // 无任何 session 命中 sessions 侧过滤 → 后续 messages 查询必为空
        return { items: [], nextCursor: null, hasMore: false };
      }
      sessionIdsToFilter = ids;
      dropSessionTableConds = true;
    }
    // else: 命中 session 过多, 降级到 join 模式 — 保持原 conds, 让 planner 自决
  }

  const conds = [];
  if (!params.includeRewound) conds.push(isNull(messages.rewindAt));
  if (sessionIdsToFilter !== null && sessionIdsToFilter.length > 0) {
    conds.push(inArray(messages.sessionId, sessionIdsToFilter));
  }
  if (!dropSessionTableConds) {
    if (workdirCandidates !== null) {
      conds.push(inArray(sessions.workingDir, workdirCandidates));
    }
    if (params.agentKind !== null) conds.push(eq(sessions.agentKind, params.agentKind));
  }
  if (params.fromMs !== null) conds.push(gte(messages.createdAt, params.fromMs));
  if (params.toMs !== null) conds.push(lt(messages.createdAt, params.toMs));
  if (params.pluginProgressInputId !== undefined) {
    const progress = sql`json_extract(${messages.agentMeta}, '$.pluginProgressInputId') = ${params.pluginProgressInputId}`;
    conds.push(eq(messages.role, 'assistant'),
      params.pluginOutputMessageId === undefined ? progress : or(progress, eq(messages.clientId, params.pluginOutputMessageId)),
      sql`json_extract(${messages.agentMeta}, '$.failedSamplingAttempt') IS NULL`);
  }
  if (params.roles !== null && params.roles.length > 0) {
    conds.push(inArray(messages.role, params.roles));
  }

  const useCloudOrder = params.tieBreaker === 'cloud-id';
  const roomOrder = useCloudOrder && params.roomOrder?.sessionIds.length && params.roomOrder.sourceIds.length
    ? params.roomOrder
    : undefined;
  const useRowidOrder = params.tieBreaker !== 'id' && !useCloudOrder
    && (!params.cursor || params.cursor.rowid !== undefined);
  const idOrder = useCloudOrder
    ? sql<string>`CASE WHEN substr(${messages.clientId}, 1, ${COMPANION_HISTORY_CLIENT_PREFIX.length}) = ${COMPANION_HISTORY_CLIENT_PREFIX}
      THEN ${HISTORY_CLOUD_ID_PREFIX} || substr(${messages.clientId}, ${COMPANION_HISTORY_CLIENT_PREFIX.length + 1})
      ELSE ${messages.id} END`
    : messages.id;
  const pageConds = [...conds];
  if (roomOrder) pageConds.push(excludeRoomCopies(roomOrder));

  if (params.cursor) {
    const { createdAt: c, id, rowid } = params.cursor;
    const compare = params.order === 'desc' ? lt : gt;
    const tieBreaker = useRowidOrder && rowid !== undefined
      ? compare(messageRowid, rowid)
      : compare(sql<string>`${idOrder}`, id);
    const afterCursor = or(compare(messages.createdAt, c), and(eq(messages.createdAt, c), tieBreaker));
    if (afterCursor) pageConds.push(afterCursor);
  }

  const fetchLimit = params.limit + 1;

  const selectMessages = () => db.select({
      m: messages,
      rowid: messageRowid,
      sWorkingDir: sessions.workingDir,
      sAgentKind: sessions.agentKind,
      sTitle: sessions.title,
    })
    .from(messages)
    .innerJoin(sessions, eq(messages.sessionId, sessions.id));

  const rows = await selectMessages()
    .where(and(...pageConds))
    .orderBy(orderFn(messages.createdAt), orderFn(useRowidOrder ? messageRowid : idOrder))
    .limit(fetchLimit);

  if (roomOrder) {
    const cursor = params.cursor;
    const ids = [...roomOrder.positions]
      .filter(([, position]) => !cursor || compareHistoryMessageOrder(position, cursor, params.order) > 0)
      .sort((a, b) => compareHistoryMessageOrder(a[1], b[1], params.order))
      .slice(0, fetchLimit)
      .map(([id]) => id);
    if (ids.length) {
      const projected = await selectMessages().where(and(...conds,
        sql`${messages.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`,
      ));
      rows.push(...projected);
      const position = ({ m }: typeof rows[number]) => roomOrder.positions.get(m.id)
        ?? { createdAt: m.createdAt, id: historyCloudSortId(m) };
      rows.sort((a, b) => compareHistoryMessageOrder(position(a), position(b), params.order));
    }
  }

  const sliced = rows.slice(0, params.limit);
  const items: HistoryMessage[] = historyPageWithinBudget(sliced.map((r) => {
    const camel = messageToCamel(r.m);
    const position = roomOrder?.positions.get(camel.id);
    return {
      id: camel.id,
      clientId: camel.clientId,
      sessionId: camel.sessionId,
      sessionWorkingDir: r.sWorkingDir,
      sessionAgentKind: r.sAgentKind,
      sessionTitle: r.sTitle,
      role: camel.role,
      content: camel.content,
      toolUseId: camel.toolUseId,
      agentMeta: camel.agentMeta,
      createdAt: position?.createdAt ?? r.m.createdAt,
      rewindAt: r.m.rewindAt,
      ...(position ? { historySortId: position.id } : {}),
    };
  }));
  const hasMore = rows.length > items.length;
  const last = items[items.length - 1];
  const nextCursor: HistoryCursor | null = hasMore && last
    ? {
      createdAt: last.createdAt,
      id: useCloudOrder ? historyCloudSortId(last) : last.id,
      ...(useRowidOrder && typeof sliced[items.length - 1]?.rowid === 'number'
        ? { rowid: sliced[items.length - 1].rowid }
        : {}),
    }
    : null;
  return { items, nextCursor, hasMore };
}

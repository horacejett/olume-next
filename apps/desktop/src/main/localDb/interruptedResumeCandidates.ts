/**
 * 启动「继续上次中断的任务」弹窗的数据源。
 *
 * 中断判定完全复用 listInterruptedPendingRows(startedAt > endedAt 且早于本进程启动),
 * 先分出仍需用户回答的卡片，再为可续跑会话补两项展示素材:
 *  - interruptedAt:中断那一轮最后一条落库消息的时间(崩溃时刻无从得知,最后一次
 *    落库是最接近的可观察值);该轮没有任何落库消息时回退到 turn 开始时间;
 *  - lastToolUse:中断那一轮最后一次工具调用的原始 toolName / input,由 IPC 层格式化成
 *    与灵动岛同源的「正在做什么」文案。没有工具调用时为 null,界面只显示项目与时间。
 *
 * 必须走 `.select().from()` builder:生产 worker 模式的 drizzleProxy 只路由带 toSQL 的
 * builder(同 sessionActiveTurn.ts 的说明)。
 */

import { and, desc, eq, gt, gte, inArray, isNull, sql } from 'drizzle-orm';

import { getDbClient } from './client/current';
import type { DbClient } from './client/DbClient';
import { listInterruptedPendingRows } from './sessionActiveTurn';
import { messages } from './schema';
import { interruptedAskCardState, isBlockingAskUserToolName, type InterruptedAwaitingAnswer } from '../../shared/interruptedTurn';

export interface InterruptedTurnToolUse {
  toolName: string;
  input: unknown;
}

export interface InterruptedResumeCandidateRow {
  sessionId: string;
  interruptedAt: number;
  lastToolUse: InterruptedTurnToolUse | null;
}

/** 同毫秒批量落库时以 rowid 保持写入顺序(与 messages:list 口径一致)。 */
const messageRowid = sql<number>`rowid`;

function parseToolUse(raw: string | null): InterruptedTurnToolUse | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const { toolName, input } = parsed as { toolName?: unknown; input?: unknown };
    return typeof toolName === 'string' && toolName ? { toolName, input } : null;
  } catch {
    return null;
  }
}

function parseJsonRecord(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function readAskResolvedAt(agentMeta: string | null): number | null {
  const review = parseJsonRecord(agentMeta).autoReviewUserText;
  const acceptedAt = review && typeof review === 'object' ? (review as Record<string, unknown>).acceptedAt : null;
  return typeof acceptedAt === 'number' ? acceptedAt : null;
}

async function hasAgentWorkAfter(db: DbClient['drizzle'], sessionId: string, after: number): Promise<boolean> {
  const rows = await db
    .select({ role: messages.role, content: messages.content })
    .from(messages)
    .where(
      and(
        eq(messages.sessionId, sessionId),
        isNull(messages.rewindAt),
        gt(messages.createdAt, after),
        inArray(messages.role, ['assistant', 'thinking', 'tool_use', 'ask_user', 'plan_review']),
      ),
    )
    .orderBy(desc(messages.createdAt), desc(messageRowid))
    .limit(4);
  return rows.some((row) => row.role !== 'tool_use'
    || !isBlockingAskUserToolName(parseJsonRecord(row.content).toolName));
}

export async function findInterruptedAwaitingAnswerCards(
  rows: readonly { sessionId: string; startedAt: number }[],
  client?: DbClient,
): Promise<Map<string, string>> {
  if (rows.length === 0) return new Map();
  const db = (client ?? getDbClient()).drizzle;
  const isBlockingAskCard = sql`CASE WHEN json_valid(${messages.content}) THEN
    COALESCE(json_extract(${messages.content}, '$.delivery') <> 'async', 1)
    AND COALESCE(json_extract(${messages.content}, '$.requestId') NOT GLOB 'async-question:*', 1)
    AND COALESCE(json_extract(${messages.content}, '$.requestId') NOT GLOB 'codex:*:async:*', 1)
    ELSE 0 END`;
  const matches = await Promise.all(
    rows.map(async ({ sessionId, startedAt }) => {
      const [card] = await db
        .select({ clientId: messages.clientId, content: messages.content, agentMeta: messages.agentMeta })
        .from(messages)
        .where(
          and(
            eq(messages.sessionId, sessionId),
            isNull(messages.rewindAt),
            gte(messages.createdAt, startedAt),
            eq(messages.role, 'ask_user'),
            isBlockingAskCard,
          ),
        )
        .orderBy(desc(messages.createdAt), desc(messageRowid))
        .limit(1);
      if (!card) return null;
      const state = interruptedAskCardState(parseJsonRecord(card.content));
      if (state === 'settled') return null;
      if (state === 'open') return [sessionId, card.clientId] as const;
      const resolvedAt = readAskResolvedAt(card.agentMeta);
      if (resolvedAt !== null && (await hasAgentWorkAfter(db, sessionId, resolvedAt))) return null;
      return [sessionId, card.clientId] as const;
    }),
  );
  return new Map(matches.filter((match) => match !== null));
}

export async function listInterruptedAwaitingAnswer(client: DbClient): Promise<InterruptedAwaitingAnswer[]> {
  const rows = await listInterruptedPendingRows(client);
  const cards = await findInterruptedAwaitingAnswerCards(rows, client);
  return Array.from(cards, ([sessionId, askClientId]) => ({ sessionId, askClientId }));
}

export async function listInterruptedResumeCandidateRows(
  client: DbClient = getDbClient(),
): Promise<InterruptedResumeCandidateRow[]> {
  const interrupted = await listInterruptedPendingRows(client);
  const awaitingAnswer = await findInterruptedAwaitingAnswerCards(interrupted, client);
  const pending = interrupted.filter((row) => !awaitingAnswer.has(row.sessionId));
  if (pending.length === 0) return [];
  const db = client.drizzle;
  return Promise.all(
    pending.map(async ({ sessionId, startedAt }) => {
      const inTurn = and(
        eq(messages.sessionId, sessionId),
        isNull(messages.rewindAt),
        gte(messages.createdAt, startedAt),
      );
      const [lastMessage] = await db
        .select({ createdAt: messages.createdAt })
        .from(messages)
        .where(inTurn)
        .orderBy(desc(messages.createdAt), desc(messageRowid))
        .limit(1);
      const [lastTool] = await db
        .select({ content: messages.content })
        .from(messages)
        .where(and(inTurn, eq(messages.role, 'tool_use')))
        .orderBy(desc(messages.createdAt), desc(messageRowid))
        .limit(1);
      return {
        sessionId,
        interruptedAt: lastMessage?.createdAt ?? startedAt,
        lastToolUse: parseToolUse(lastTool?.content ?? null),
      };
    }),
  );
}

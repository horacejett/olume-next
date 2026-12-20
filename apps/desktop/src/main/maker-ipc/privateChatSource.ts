// #15312：私聊根消息和引用共用同一条宿主来源校验，异步准备图片后再复核一次。
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { and, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';

import { BOT_DM_THREAD_ROUTE_PREFIX, parseBotDmThreadRouteKey } from '../../shared/botDmThread.js';
import { assertPrivateChatOwner, privateMessageParts } from '../cindy-media/privateChatImage.js';
import { isCompanionShadowed } from '../companion-cloud/homes.js';
import { getDeviceLinkInvokeContext } from '../device-link/invoke-context.js';
import { isSessionSharedTaskActive } from '../device-link/sharedTaskDispatch.js';
import type { CurrentDbClientSnapshot } from '../localDb/client/current.js';
import { botProfiles, botSessionLinks, messages, sessions } from '../localDb/schema.js';

const canonical = alias(botSessionLinks, 'canonical');
const main = alias(sessions, 'main_chat');
const threadRoot = alias(messages, 'thread_root');

interface PrivateChatSource {
  targetSessionId: string;
  sourceSessionId: string;
  clientId: string;
  role?: 'user' | 'assistant';
}

interface BotHistoryImageSource extends PrivateChatSource {
  role: 'user' | 'assistant';
  messageId: string;
  botId: string;
}

/** 两条入口都要核对当前归属。仅允许历史只读入口查看已迁出 BOT，模型不得使用它的内容。 */
async function readSource(
  owner: CurrentDbClientSnapshot,
  source: (PrivateChatSource & { kind: 'model' }) | (BotHistoryImageSource & { kind: 'history' }),
) {
  const { targetSessionId, sourceSessionId, clientId } = source;
  const sameSession = targetSessionId === sourceSessionId;
  const read = async () => {
    assertPrivateChatOwner(owner);
    if (getDeviceLinkInvokeContext()?.sharedTask) return null;
    const [row] = await owner.client.drizzle.select({
      messageId: messages.id, role: messages.role, content: messages.content, createdAt: messages.createdAt,
      source: sessions.source, clearedAt: sessions.clearedAt,
      linkId: botSessionLinks.id, linkRole: botSessionLinks.role, routeKey: botSessionLinks.routeKey,
      botId: botProfiles.id, botStatus: botProfiles.status, hiddenAt: botProfiles.hiddenAt,
      canonicalLinkId: canonical.id, mainId: main.id, mainClearedAt: main.clearedAt,
      rootId: threadRoot.id, rootRole: threadRoot.role, rootCreatedAt: threadRoot.createdAt,
    }).from(sessions)
      .innerJoin(messages, and(eq(messages.sessionId, sourceSessionId), eq(messages.clientId, clientId)))
      .leftJoin(botSessionLinks, eq(botSessionLinks.sessionId, sessions.id))
      .leftJoin(botProfiles, eq(botProfiles.id, botSessionLinks.botId))
      .leftJoin(canonical, and(eq(canonical.sessionId, botProfiles.canonicalSessionId),
        eq(canonical.botId, botProfiles.id), eq(canonical.role, 'canonical'), isNull(canonical.archivedAt)))
      .leftJoin(main, and(eq(main.id, canonical.sessionId), eq(main.source, 'bot'), eq(main.status, 'active'),
        isNull(main.hiddenAt), isNull(main.remoteHostId), isNull(main.agentDeviceId), isNull(main.orcaRole)))
      // 话题里引用自己的消息时，主对话的根消息也必须仍可见。clientId 本身可含冒号。
      .leftJoin(threadRoot, and(eq(botSessionLinks.role, 'thread'), eq(threadRoot.sessionId, main.id),
        eq(threadRoot.clientId, sql`substr(${botSessionLinks.routeKey}, length(${BOT_DM_THREAD_ROUTE_PREFIX} || ${main.id} || ':') + 1)`),
        inArray(threadRoot.role, ['user', 'assistant']), isNull(threadRoot.rewindAt),
        or(isNull(main.clearedAt), gt(threadRoot.createdAt, main.clearedAt))))
      .where(and(eq(sessions.id, targetSessionId), eq(sessions.status, 'active'),
        isNull(sessions.hiddenAt), isNull(sessions.remoteHostId), isNull(sessions.agentDeviceId), isNull(sessions.orcaRole),
        isNull(botSessionLinks.archivedAt), isNull(messages.rewindAt)))
      .limit(1);
    assertPrivateChatOwner(owner);
    if (!row || (row.role !== 'user' && row.role !== 'assistant')) return null;
    if ((sameSession || source.kind === 'history') && row.role !== source.role) return null;
    if (source.kind === 'history' && (row.messageId !== source.messageId || row.botId !== source.botId)) return null;
    if (isSessionSharedTaskActive(targetSessionId) || (row.mainId && isSessionSharedTaskActive(row.mainId))) return null;
    const clearedAt = sameSession ? row.clearedAt : row.mainClearedAt;
    if (clearedAt !== null && row.createdAt <= clearedAt) return null;
    // 兼容旧的普通会话文本引用，但不从该入口为普通任务附图。
    if (row.source !== 'bot') return source.kind === 'model' && sameSession && !row.linkId ? row : null;
    if (!row.botId || row.botStatus !== 'active' || row.hiddenAt || !row.mainId) return null;
    if (source.kind === 'model' && isCompanionShadowed(row.botId)) return null;
    if (row.linkRole === 'canonical') return sameSession && targetSessionId === row.mainId ? row : null;
    if (row.linkRole !== 'thread' || !row.rootId) return null;
    const root = parseBotDmThreadRouteKey(row.routeKey);
    if (!root || row.mainId !== root.rootSessionId) return null;
    if (!sameSession && (sourceSessionId !== root.rootSessionId || clientId !== root.rootClientId)) return null;
    return row;
  };

  const row = await read();
  if (!row) return null;
  // 历史取图会缓存复核回调，避免让回调长期持有完整消息正文。
  const snapshot = (value: typeof row) => ({
    ...value, content: createHash('sha256').update(value.content).digest('hex'),
  });
  const expected = snapshot(row);
  const assertCurrent = async () => {
    const current = await read();
    if (!current || !isDeepStrictEqual(expected, snapshot(current))) throw new Error('PRIVATE_CHAT_CONTEXT_CHANGED');
  };
  return { row, assertCurrent };
}

/** 引用必须在同会话内，只有话题背景允许引用它在主对话里的根消息。 */
export async function readPrivateChatSource(owner: CurrentDbClientSnapshot, source: PrivateChatSource) {
  if (source.role && source.targetSessionId !== source.sourceSessionId) return null;
  const result = await readSource(owner, { ...source, kind: 'model' });
  if (!result) return null;
  const { row, assertCurrent } = result;
  const parts = privateMessageParts(row.content, row.role);
  return { ...parts, role: row.role, imageUrls: row.source === 'bot' ? parts.imageUrls : [], assertCurrent };
}

export async function readBotHistoryImageSource(owner: CurrentDbClientSnapshot, source: BotHistoryImageSource) {
  const result = await readSource(owner, { ...source, kind: 'history' });
  return result && { content: result.row.content, assertCurrent: result.assertCurrent };
}

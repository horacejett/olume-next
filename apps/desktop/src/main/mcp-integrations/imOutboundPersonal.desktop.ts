import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { decodeDiscordLaneUserId, decodeFeishuLaneUserId, decodeTelegramLaneUserId, encodeFeishuLaneUserId, encodeTelegramLaneUserId } from '@cindy/im';
import { feishuBotGroups } from '../im/feishu/groupList.js';
import { listTelegramKnownGroups, readTelegramLocalMessages } from '../im/telegram/groupWindow.js';
import { decodeDingTalkLaneUserId, decodeWecomLane, encodeDingTalkLaneUserId, encodeWecomGroupLane } from '@cindy/im';
import { and, eq, like, sql } from 'drizzle-orm';
import { discordIm, dingtalkIm, wecomIm, feishuIm, telegramIm, wechatIm } from '../im/host.js';
import { DINGTALK_PERSONAL_GROUP_WINDOW, WECOM_PERSONAL_GROUP_WINDOW } from '../im/shared/channelGroupWindow.js';
import { getDbClient } from '../localDb/client/current.js';
import { sessions } from '../localDb/schema.js';
import {
  hashPayload, makeTargetEntry, mapLocalGroupMessages, PersonalIdempotencyCache, shouldInclude,
  type PersonalImAdapter,
} from './imOutboundAdapters.js';
import {
  encodeImTargetId, IM_CHANNEL_FORMATTING, type ImOutboundChannelStatus, type ImOutboundReadMessagesOutcome,
  type ImOutboundEditOutcome, type ImOutboundDeleteOutcome, type ImOutboundReactionOutcome,
  type ImOutboundPinOutcome, type ImOutboundPollOutcome,
  type ImOutboundSendOutcome, type ImOutboundTargetCapabilities, type ImOutboundTargetEntry, type ParsedImTargetId,
} from './imOutboundMcpServer.js';

// v192 的 chatSources 按当前连接和会话来源定位群，避免将不同 BOT 的本地历史合并。
function nameFromTitle(title: string | null): string | null {
  const name = title?.replace(/^\[[^\]]*\]\s*/, '').replace(/^.{1,8}?群聊\s*·\s*/, '').trim();
  return name || null;
}

export async function locallyUsedImChats(channel: 'wecom' | 'dingtalk' | 'feishu' | 'telegram', botId: string) {
  const db = getDbClient().drizzle;
  const rows = channel === 'feishu'
    ? await db.select({ lane: sessions.feishuOpenId, title: sessions.title }).from(sessions)
      .where(and(eq(sessions.source, 'feishu'), eq(sessions.feishuBotAppId, botId), like(sessions.feishuOpenId, 'g/%')))
    : await db.select({ lane: sessions.imUserId, title: channel === 'wecom' ? sql<null>`null` : sessions.title }).from(sessions)
      .where(and(eq(sessions.source, channel), eq(sessions.imBotContextId, botId),
        like(sessions.imUserId, channel === 'wecom' ? 'group/%' : 'g/%')));
  const byChat = new Map<string, string | null>();
  for (const row of rows) {
    if (!row.lane) continue;
    const lane = channel === 'wecom' ? decodeWecomLane(row.lane) : null;
    const chatId = channel === 'feishu' ? decodeFeishuLaneUserId(row.lane)?.chatId
      : channel === 'telegram' ? decodeTelegramLaneUserId(row.lane)?.chatId
      : channel === 'dingtalk' ? decodeDingTalkLaneUserId(row.lane)?.conversationId
      : lane?.kind === 'group' ? lane.targetId : null;
    if (!chatId) continue;
    const isMain = row.lane.split('/').length <= 2;
    if (!byChat.has(chatId) || (isMain && row.title)) byChat.set(chatId, isMain ? nameFromTitle(row.title) : byChat.get(chatId) ?? null);
  }
  return [...byChat].map(([chatId, name]) => ({ chatId, name }));
}

function personalSendErrorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && ['CALLER_CHANGED', 'PERMISSION_DENIED', 'DELIVERY_UNKNOWN', 'BOT_NOT_CONNECTED'].includes(code)) return code;
  if (error instanceof Error && ['BOT_NOT_CONNECTED', 'PERMISSION_DENIED'].includes(error.message)) return error.message;
  return 'SEND_FAILED';
}

function assertPersonalWecomTarget(target: ParsedImTargetId): void {
  if (wecomIm.getStatus().kind !== 'connected' || wecomIm.getConfigState().botId?.trim() !== target.scopeId) {
    throw new Error('BOT_NOT_CONNECTED');
  }
  if (target.kind === 'dm' && wecomIm.getOwnerUserId().trim() !== target.chatId) {
    throw new Error('PERMISSION_DENIED');
  }
}

export async function withTempFile<T>(
  bytes: Buffer,
  fileName: string,
  beforeUse: () => void,
  work: (tempPath: string) => Promise<T>,
): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-im-'));
  await fs.chmod(dir, 0o700).catch(() => undefined);
  const safeBase = path.basename(fileName).replace(/[\r\n\0/\\]/g, '_') || 'attachment';
  const tempPath = path.join(dir, safeBase);
  try {
    await fs.writeFile(tempPath, bytes, { mode: 0o600 });
    beforeUse();
    return await work(tempPath);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function safeErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) {
    return error.message.slice(0, 300);
  }
  return fallback;
}

const FEISHU_REACTION_CACHE_MAX = 512;

function extractTelegramNativeIdForChat(expectedChatId: string, raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) return trimmed;
  const sep = trimmed.indexOf('|');
  if (sep <= 0) return null;
  const chatPart = trimmed.slice(0, sep);
  const msgPart = trimmed.slice(sep + 1);
  if (chatPart !== expectedChatId || !/^\d+$/.test(msgPart)) return null;
  return msgPart;
}

function isSendPhotoMime(mimeType: string): boolean {
  return mimeType === 'image/png' || mimeType === 'image/jpeg' || mimeType === 'image/webp';
}

function chunkDiscordPlain(text: string, limit = 1900): string[] {
  if (text.length <= limit) return [text];
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > 0) {
    if (rest.length <= limit) {
      chunks.push(rest);
      break;
    }
    let cut = rest.lastIndexOf('\n', limit);
    if (cut < Math.floor(limit / 2)) cut = limit;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, '');
  }
  return chunks;
}

function personalDiscordCapabilities(): ImOutboundTargetCapabilities {
  return {
    sendText: true,
    sendFile: true,
    editMessage: true,
    deleteMessage: true,
    replyMessage: true,
    reactions: true,
    pinMessage: true,
    readMessages: true,
    sendPoll: true,
  };
}

function personalTelegramCapabilities(kind: 'dm' | 'group'): ImOutboundTargetCapabilities {
  return {
    sendText: true,
    sendFile: true,
    editMessage: true,
    deleteMessage: true,
    replyMessage: true,
    reactions: true,
    pinMessage: true,
    readMessages: kind === 'group',
    sendPoll: true,
  };
}

function personalFeishuCapabilities(kind: 'dm' | 'group'): ImOutboundTargetCapabilities {
  return {
    sendText: true,
    sendFile: true,
    editMessage: true,
    deleteMessage: true,
    replyMessage: true,
    reactions: true,
    pinMessage: true,
    readMessages: kind === 'group',
    sendPoll: false,
  };
}

function personalWechatCapabilities(): ImOutboundTargetCapabilities {
  return {
    sendText: true,
    sendFile: true,
    editMessage: false,
    deleteMessage: false,
    replyMessage: false,
    reactions: false,
    pinMessage: false,
    readMessages: false,
    sendPoll: false,
  };
}

function personalWecomCapabilities(kind: 'dm' | 'group'): ImOutboundTargetCapabilities {
  return {
    sendText: true,
    sendFile: true,
    editMessage: false,
    deleteMessage: false,
    replyMessage: false,
    reactions: false,
    pinMessage: false,
    readMessages: kind === 'group',
    sendPoll: false,
  };
}

function personalDingtalkCapabilities(kind: 'dm' | 'group'): ImOutboundTargetCapabilities {
  return {
    sendText: true,
    sendFile: false,
    editMessage: false,
    deleteMessage: false,
    replyMessage: false,
    reactions: false,
    pinMessage: false,
    readMessages: kind === 'group',
    sendPoll: false,
  };
}

export function hasPersonalImOutbound(): boolean {
  return [discordIm, wecomIm, dingtalkIm, feishuIm, telegramIm, wechatIm].some(im => im.getStatus().kind === 'connected');
}

export function createPersonalImOutbound(): PersonalImAdapter {
  const idempotency = new PersonalIdempotencyCache();

  const feishuReactionIds = new Map<string, string>();

  function rememberFeishuReaction(appId: string, messageId: string, emoji: string, reactionId: string): void {
    const key = `${appId}:${messageId}:${emoji}`;
    feishuReactionIds.delete(key);
    feishuReactionIds.set(key, reactionId);
    while (feishuReactionIds.size > FEISHU_REACTION_CACHE_MAX) {
      const oldest = feishuReactionIds.keys().next().value;
      if (oldest === undefined) break;
      feishuReactionIds.delete(oldest);
    }
  }

  function lookupFeishuReaction(appId: string, messageId: string, emoji: string): string | null {
    return feishuReactionIds.get(`${appId}:${messageId}:${emoji}`) ?? null;
  }

  function forgetFeishuReaction(appId: string, messageId: string, reactionId: string): void {
    const prefix = `${appId}:${messageId}:`;
    for (const [key, val] of feishuReactionIds) {
      if (key.startsWith(prefix) && val === reactionId) {
        feishuReactionIds.delete(key);
      }
    }
  }

  async function verifyPersonalFeishuMessageInTarget(
    target: ParsedImTargetId,
    messageId: string,
    requireOwnBotMessage: boolean,
  ): Promise<{ ok: true; msg: Record<string, unknown> } | { ok: false; errorCode: string; error: string }> {
    let msg: Record<string, unknown> | null;
    try {
      msg = await feishuIm.getMessage(messageId);
    } catch (error) {
      return { ok: false, errorCode: 'NOT_FOUND', error: safeErrorMessage(error, 'Failed to fetch Feishu message.') };
    }
    if (!msg || msg.deleted === true) {
      return { ok: false, errorCode: 'NOT_FOUND', error: 'Target Feishu message was not found or already deleted.' };
    }
    const msgChatId = typeof msg.chat_id === 'string' ? msg.chat_id : '';
    if (target.kind === 'group') {
      if (!msgChatId || msgChatId !== target.chatId) {
        return { ok: false, errorCode: 'PERMISSION_DENIED', error: 'Message does not belong to the target Feishu group.' };
      }
    } else {
      if (!msgChatId) {
        return { ok: false, errorCode: 'PERMISSION_DENIED', error: 'Could not verify Feishu DM chat ownership.' };
      }
      try {
        const chatInfo = await feishuIm.getChatInfo(msgChatId);
        if (chatInfo.chat_mode !== 'p2p') {
          return { ok: false, errorCode: 'PERMISSION_DENIED', error: 'Target DM cannot operate on a Feishu group message.' };
        }
      } catch (error) {
        return { ok: false, errorCode: 'PERMISSION_DENIED', error: safeErrorMessage(error, 'Failed to verify Feishu DM chat.') };
      }
      try {
        const members = await feishuIm.listChatMembers(msgChatId);
        if (!members.items.some((m) => m.memberId === target.chatId)) {
          return { ok: false, errorCode: 'PERMISSION_DENIED', error: 'Feishu DM message does not belong to the configured owner chat.' };
        }
      } catch {
        return { ok: false, errorCode: 'PERMISSION_DENIED', error: 'Unable to verify the configured Feishu DM member.' };
      }
    }
    if (requireOwnBotMessage) {
      const sender = msg.sender as { sender_type?: unknown; id?: unknown } | undefined;
      if (
        sender?.sender_type !== 'app' ||
        typeof sender.id !== 'string' ||
        sender.id !== target.scopeId
      ) {
        return { ok: false, errorCode: 'NOT_OWN_MESSAGE', error: 'Can only edit or retract messages sent by this Feishu bot.' };
      }
    }
    return { ok: true, msg };
  }

  function resolvePersonalTelegramLane(
    target: ParsedImTargetId,
    threadId: string | null,
    assertCurrent: () => void,
  ): { ok: true; lane: string; assertTargetCurrent: () => void } | { ok: false; errorCode: string; error: string } {
    const assertTargetCurrent = () => {
      assertCurrent();
      if (telegramIm.getStatus().kind !== 'connected' || telegramIm.botContextId !== target.scopeId) {
        throw new Error('BOT_NOT_CONNECTED');
      }
      if (target.kind === 'dm') {
        const currentOwner = telegramIm.getOwnerUserId().trim();
        if (!currentOwner || target.chatId !== currentOwner) {
          throw new Error('PERMISSION_DENIED');
        }
      }
    };
    if (telegramIm.getStatus().kind !== 'connected' || telegramIm.botContextId !== target.scopeId) {
      return { ok: false, errorCode: 'BOT_NOT_CONNECTED', error: 'Telegram 连接已断开或绑定已变更。' };
    }
    const ownerId = telegramIm.getOwnerUserId().trim();
    if (target.kind === 'dm') {
      if (!ownerId || target.chatId !== ownerId) {
        return { ok: false, errorCode: 'PERMISSION_DENIED', error: 'Telegram 仅可私信绑定的用户。' };
      }
      if (threadId) {
        return { ok: false, errorCode: 'INVALID_ARGS', error: 'thread_id is only supported for Telegram group topics.' };
      }
      return { ok: true, lane: ownerId, assertTargetCurrent };
    }
    if (!target.chatId.startsWith('-')) {
      return { ok: false, errorCode: 'INVALID_ARGS', error: 'Telegram group chat_id must start with "-".' };
    }
    return { ok: true, lane: encodeTelegramLaneUserId(target.chatId, threadId), assertTargetCurrent };
  }

  function resolvePersonalFeishuLane(
    target: ParsedImTargetId,
    threadId: string | null,
  ): { ok: true; lane: string; assertBot: () => void } | { ok: false; errorCode: string; error: string } {
    const assertBot = () => {
      if (feishuIm.getStatus().kind !== 'connected' || feishuIm.getBotAppId() !== target.scopeId) {
        throw new Error('BOT_NOT_CONNECTED');
      }
      if (target.kind === 'dm') {
        const currentOwner = feishuIm.getOwnerOpenId()?.trim() || '';
        if (!currentOwner || target.chatId !== currentOwner) {
          throw new Error('PERMISSION_DENIED');
        }
      }
    };
    if (feishuIm.getStatus().kind !== 'connected' || feishuIm.getBotAppId() !== target.scopeId) {
      return { ok: false, errorCode: 'BOT_NOT_CONNECTED', error: '飞书连接已断开或绑定已变更。' };
    }
    const ownerOpenId = feishuIm.getOwnerOpenId()?.trim() || '';
    if (target.kind === 'dm') {
      if (!ownerOpenId || target.chatId !== ownerOpenId) {
        return { ok: false, errorCode: 'PERMISSION_DENIED', error: '飞书仅可私信绑定的用户。' };
      }
      return { ok: true, lane: ownerOpenId, assertBot };
    }
    if (!target.chatId.startsWith('oc_')) {
      return { ok: false, errorCode: 'INVALID_ARGS', error: 'Feishu group chat_id must start with "oc_".' };
    }
    return { ok: true, lane: encodeFeishuLaneUserId(target.chatId, threadId), assertBot };
  }

  function resolvePersonalDiscordLane(
    target: ParsedImTargetId,
    threadId: string | null,
  ): { ok: true; laneId: string } | { ok: false; errorCode: string; error: string } {
    if (discordIm.getStatus().kind !== 'connected' || discordIm.botContextId !== target.scopeId) {
      return { ok: false, errorCode: 'BOT_NOT_CONNECTED', error: 'Discord 连接已断开或绑定已变更。' };
    }
    const ownerId = discordIm.getOwnerUserId().trim();
    if (target.kind === 'dm') {
      if (!ownerId || target.chatId !== ownerId) {
        return { ok: false, errorCode: 'PERMISSION_DENIED', error: 'Discord 仅可私信绑定的用户。' };
      }
      return { ok: true, laneId: ownerId };
    }
    if (target.kind !== 'channel') {
      return { ok: false, errorCode: 'INVALID_TARGET_ID', error: '请选择已授权的 Discord 频道。' };
    }
    const laneId = threadId ? `g/${target.chatId}/${threadId}` : `g/${target.chatId}`;
    return { ok: true, laneId };
  }

  async function listPersonalDiscord(
    targets: ImOutboundTargetEntry[],
    channels: ImOutboundChannelStatus[],
    assertCurrent: () => void,
    explicitFilter: boolean,
  ): Promise<void> {
    const status = discordIm.getStatus();
    const botId = discordIm.botContextId;
    if (status.kind !== 'connected' || !botId) {
      if (explicitFilter || botId) {
        channels.push({ channel: 'discord', transport: 'personal', available: false, reason: 'not_connected', formatting: IM_CHANNEL_FORMATTING.discord });
      }
      return;
    }
    const ownerId = discordIm.getOwnerUserId().trim();
    if (ownerId) {
      targets.push(
        makeTargetEntry(
          { transport: 'personal', channel: 'discord', scopeId: botId, kind: 'dm', chatId: ownerId, threadId: null },
          { name: 'Discord 私信（本人）', scopeName: null, capabilities: personalDiscordCapabilities() },
        ),
      );
    }
    let incomplete = false;
    try {
      const tools = discordIm.captureTools(undefined, assertCurrent);
      const listed = await tools.listChannels();
      incomplete = listed.incomplete;
      for (const lane of listed.lanes) {
        const decoded = decodeDiscordLaneUserId(lane.laneId);
        if (!decoded) continue;
        targets.push(
          makeTargetEntry(
            {
              transport: 'personal',
              channel: 'discord',
              scopeId: botId,
              kind: 'channel',
              chatId: `${decoded.guildId}/${decoded.channelId}`,
              threadId: decoded.threadId ?? null,
            },
            { name: lane.name, scopeName: null, capabilities: personalDiscordCapabilities() },
          ),
        );
      }
    } catch {
      incomplete = true;
    }
    channels.push({
      channel: 'discord',
      transport: 'personal',
      available: true,
      formatting: IM_CHANNEL_FORMATTING.discord,
      ...(incomplete ? { incomplete: true, note: '仅显示已授权的 Discord 频道和活跃话题。' } : {}),
    });
  }

  async function listPersonalTelegram(
    targets: ImOutboundTargetEntry[],
    channels: ImOutboundChannelStatus[],
    explicitFilter: boolean,
  ): Promise<void> {
    const status = telegramIm.getStatus();
    const botId = telegramIm.botContextId;
    if (status.kind !== 'connected' || !botId) {
      if (explicitFilter || botId) {
        channels.push({ channel: 'telegram', transport: 'personal', available: false, reason: 'not_connected', formatting: IM_CHANNEL_FORMATTING.telegram });
      }
      return;
    }
    const botUsername = telegramIm.getBotUsername();
    const scopeName = botUsername ? `@${botUsername}` : null;
    const ownerId = telegramIm.getOwnerUserId().trim();
    if (ownerId) {
      targets.push(
        makeTargetEntry(
          { transport: 'personal', channel: 'telegram', scopeId: botId, kind: 'dm', chatId: ownerId, threadId: null },
          { name: 'Telegram（本人）', scopeName, capabilities: personalTelegramCapabilities('dm') },
        ),
      );
    }
    const groups = new Map<string, string | null>();
    try {
      for (const row of await listTelegramKnownGroups(botId)) {
        groups.set(row.chatId, row.chatName?.trim() || null);
      }
    } catch {
      // 允许从已同步的会话补充本地群名。
    }
    try {
      for (const row of await locallyUsedImChats('telegram', botId)) {
        if (!groups.has(row.chatId) || (!groups.get(row.chatId) && row.name)) {
          groups.set(row.chatId, row.name);
        }
      }
    } catch {
      // 允许从已同步的会话补充本地群名。
    }
    for (const [chatId, name] of groups) {
      targets.push(
        makeTargetEntry(
          { transport: 'personal', channel: 'telegram', scopeId: botId, kind: 'group', chatId, threadId: null },
          { name, scopeName, capabilities: personalTelegramCapabilities('group') },
        ),
      );
    }
    channels.push({ channel: 'telegram', transport: 'personal', available: true, formatting: IM_CHANNEL_FORMATTING.telegram });
  }

  async function listPersonalFeishu(
    targets: ImOutboundTargetEntry[],
    channels: ImOutboundChannelStatus[],
    refresh: boolean,
    explicitFilter: boolean,
  ): Promise<void> {
    const status = feishuIm.getStatus();
    const appId = feishuIm.getBotAppId();
    if (status.kind !== 'connected' || !appId) {
      if (explicitFilter || appId) {
        channels.push({ channel: 'feishu', transport: 'personal', available: false, reason: 'not_connected', formatting: IM_CHANNEL_FORMATTING.feishu });
      }
      return;
    }
    const ownerOpenId = feishuIm.getOwnerOpenId()?.trim() || '';
    if (ownerOpenId) {
      targets.push(
        makeTargetEntry(
          { transport: 'personal', channel: 'feishu', scopeId: appId, kind: 'dm', chatId: ownerOpenId, threadId: null },
          { name: '飞书（本人）', scopeName: appId, capabilities: personalFeishuCapabilities('dm') },
        ),
      );
    }
    const groups = new Map<string, string | null>();
    let incomplete = false;
    try {
      for (const row of await feishuBotGroups(feishuIm, appId, refresh)) {
        groups.set(row.chatId, row.name);
      }
    } catch {
      incomplete = true;
    }
    try {
      for (const row of await locallyUsedImChats('feishu', appId)) {
        if (!groups.has(row.chatId) || (!groups.get(row.chatId) && row.name)) {
          groups.set(row.chatId, row.name);
        }
      }
    } catch {
      // 允许从已同步的会话补充本地群名。
    }
    for (const [chatId, name] of groups) {
      targets.push(
        makeTargetEntry(
          { transport: 'personal', channel: 'feishu', scopeId: appId, kind: 'group', chatId, threadId: null },
          { name, scopeName: appId, capabilities: personalFeishuCapabilities('group') },
        ),
      );
    }
    channels.push({
      channel: 'feishu',
      transport: 'personal',
      available: true,
      formatting: IM_CHANNEL_FORMATTING.feishu,
      ...(incomplete ? { incomplete: true, note: '飞书群列表暂时无法刷新，当前显示本地已知的群。' } : {}),
    });
  }

  async function listPersonalWechat(
    targets: ImOutboundTargetEntry[],
    channels: ImOutboundChannelStatus[],
    explicitFilter: boolean,
  ): Promise<void> {
    const status = wechatIm.getStatus();
    const peerId = (await wechatIm.getMostRecentPeerId())?.trim() || '';
    if (status.kind !== 'connected') {
      if (explicitFilter || peerId) {
        channels.push({ channel: 'wechat', transport: 'personal', available: false, reason: 'not_connected', formatting: IM_CHANNEL_FORMATTING.wechat });
      }
      return;
    }
    if (peerId) {
      targets.push(
        makeTargetEntry(
          { transport: 'personal', channel: 'wechat', scopeId: 'default', kind: 'dm', chatId: peerId, threadId: null },
          { name: '微信（最近联系）', scopeName: null, capabilities: personalWechatCapabilities() },
        ),
      );
    }
    channels.push({
      channel: 'wechat',
      transport: 'personal',
      available: Boolean(peerId),
      formatting: IM_CHANNEL_FORMATTING.wechat,
      ...(!peerId ? { reason: 'no_known_peer', note: '请先在微信中向 BOT 发送消息。' } : {}),
    });
  }

  async function listPersonalWecom(
    targets: ImOutboundTargetEntry[],
    channels: ImOutboundChannelStatus[],
    explicitFilter: boolean,
  ): Promise<void> {
    const status = wecomIm.getStatus();
    const botId = wecomIm.getConfigState().botId?.trim() || '';
    if (status.kind !== 'connected' || !botId) {
      if (explicitFilter || botId) {
        channels.push({ channel: 'wecom', transport: 'personal', available: false, reason: 'not_connected', formatting: IM_CHANNEL_FORMATTING.wecom });
      }
      return;
    }
    const ownerId = wecomIm.getOwnerUserId().trim();
    if (ownerId) {
      targets.push(
        makeTargetEntry(
          { transport: 'personal', channel: 'wecom', scopeId: botId, kind: 'dm', chatId: ownerId, threadId: null },
          { name: '企业微信（本人）', scopeName: botId, capabilities: personalWecomCapabilities('dm') },
        ),
      );
    }
    const groups = new Map<string, string | null>();
    try {
      for (const row of await WECOM_PERSONAL_GROUP_WINDOW.listKnownGroups(botId)) {
        groups.set(row.chatId, row.chatName?.trim() || null);
      }
    } catch {
      // 仍可从另一份本地记录或绑定的本人账号获取目标。
    }
    try {
      for (const row of await locallyUsedImChats('wecom', botId)) {
        if (!groups.has(row.chatId) || (!groups.get(row.chatId) && row.name)) {
          groups.set(row.chatId, row.name);
        }
      }
    } catch {
      // 仍可从另一份本地记录或绑定的本人账号获取目标。
    }
    for (const [chatId, name] of groups) {
      targets.push(
        makeTargetEntry(
          { transport: 'personal', channel: 'wecom', scopeId: botId, kind: 'group', chatId, threadId: null },
          { name, scopeName: botId, capabilities: personalWecomCapabilities('group') },
        ),
      );
    }
    channels.push({ channel: 'wecom', transport: 'personal', available: true, formatting: IM_CHANNEL_FORMATTING.wecom });
  }

  async function listPersonalDingtalk(
    targets: ImOutboundTargetEntry[],
    channels: ImOutboundChannelStatus[],
    explicitFilter: boolean,
  ): Promise<void> {
    const status = dingtalkIm.getStatus();
    const pub = dingtalkIm.getPublicState();
    const appKey = pub.appKey?.trim() || '';
    if (status.kind !== 'connected' || !appKey) {
      if (explicitFilter || appKey) {
        channels.push({ channel: 'dingtalk', transport: 'personal', available: false, reason: 'not_connected', formatting: IM_CHANNEL_FORMATTING.dingtalk });
      }
      return;
    }
    const ownerId = dingtalkIm.getOwnerUserId().trim();
    if (ownerId) {
      targets.push(
        makeTargetEntry(
          { transport: 'personal', channel: 'dingtalk', scopeId: appKey, kind: 'dm', chatId: ownerId, threadId: null },
          { name: '钉钉（本人）', scopeName: appKey, capabilities: personalDingtalkCapabilities('dm') },
        ),
      );
    }
    const groups = new Map<string, string | null>();
    try {
      for (const row of await DINGTALK_PERSONAL_GROUP_WINDOW.listKnownGroups(appKey)) {
        groups.set(row.chatId, row.chatName?.trim() || null);
      }
    } catch {
      // 仍可从另一份本地记录或绑定的本人账号获取目标。
    }
    try {
      for (const row of await locallyUsedImChats('dingtalk', appKey)) {
        if (!groups.has(row.chatId) || (!groups.get(row.chatId) && row.name)) {
          groups.set(row.chatId, row.name);
        }
      }
    } catch {
      // 仍可从另一份本地记录或绑定的本人账号获取目标。
    }
    for (const [chatId, name] of groups) {
      targets.push(
        makeTargetEntry(
          { transport: 'personal', channel: 'dingtalk', scopeId: appKey, kind: 'group', chatId, threadId: null },
          { name, scopeName: appKey, capabilities: personalDingtalkCapabilities('group') },
        ),
      );
    }
    channels.push({
      channel: 'dingtalk',
      transport: 'personal',
      available: true,
      formatting: IM_CHANNEL_FORMATTING.dingtalk,
      note: '支持发送纯文本和读取本地群记录。',
    });
  }

  async function sendPersonalMessage(
    target: ParsedImTargetId,
    params: {
      text: string;
      threadId: string | null;
      replyToMessageId?: string;
      silent?: boolean;
      format?: 'auto' | 'plain';
      idempotencyKey: string;
    },
    assertCurrent: () => void,
  ): Promise<ImOutboundSendOutcome> {
    const targetId = encodeImTargetId(target);
    const cacheKey = `personal:${target.channel}:${target.scopeId}:send_message:${params.idempotencyKey}`;
    const fingerprint = hashPayload({
      targetId,
      text: params.text,
      threadId: params.threadId,
      replyToMessageId: params.replyToMessageId ?? null,
      silent: params.silent ?? false,
      format: params.format ?? 'auto',
    });
    return idempotency.run(cacheKey, fingerprint, async (): Promise<ImOutboundSendOutcome> => {
      try {
        if (target.kind !== 'dm' && target.kind !== (target.channel === 'discord' ? 'channel' : 'group')) {
          return { ok: false, errorCode: 'INVALID_TARGET_ID', error: '请使用已连接通道返回的收件人。' };
        }
        switch (target.channel) {
          case 'discord': {
            const resolved = resolvePersonalDiscordLane(target, params.threadId);
            if (!resolved.ok) return resolved;
            const tools = discordIm.captureTools(undefined, assertCurrent);
            const chunks = chunkDiscordPlain(params.text);
            const messageIds: string[] = [];
            for (let idx = 0; idx < chunks.length; idx += 1) {
              const chunk = chunks[idx]!;
              try {
                const sent = await tools.send(resolved.laneId, chunk, {
                  ...(idx === 0 && params.replyToMessageId ? { replyTo: params.replyToMessageId } : {}),
                  ...(params.silent !== undefined ? { silent: params.silent } : {}),
                });
                messageIds.push(sent.messageId);
              } catch (error) {
                if (messageIds.length > 0) {
                  return {
                    ok: false,
                    errorCode: 'DELIVERY_UNKNOWN',
                    error: '部分消息可能已送达，请核对 Discord 频道后再试。',
                  };
                }
                throw error;
              }
            }
            assertCurrent();
            return {
              ok: true,
              deliveryState: 'sent',
              messageId: messageIds[0]!,
              ...(messageIds.length > 1 ? { messageIds } : {}),
              target_id: targetId,
              channel: 'discord',
              transport: 'personal',
              renderedMode: 'markdown',
            };
          }
          case 'telegram': {
            const resolved = resolvePersonalTelegramLane(target, params.threadId, assertCurrent);
            if (!resolved.ok) return resolved;
            const sent = await telegramIm.sendOutboundMarkdown(resolved.lane, params.text, {
              assertCurrent: resolved.assertTargetCurrent,
              ...(params.replyToMessageId ? { replyToMessageId: params.replyToMessageId } : {}),
              ...(params.silent !== undefined ? { disableNotification: params.silent } : {}),
              ...(params.format ? { format: params.format } : {}),
            });
            assertCurrent();
            return {
              ok: true,
              deliveryState: 'sent',
              messageId: sent.messageId,
              ...(sent.messageIds.length > 1 ? { messageIds: sent.messageIds } : {}),
              target_id: targetId,
              channel: 'telegram',
              transport: 'personal',
              renderedMode: sent.renderedMode,
            };
          }
          case 'feishu': {
            const resolved = resolvePersonalFeishuLane(target, params.threadId);
            if (!resolved.ok) return resolved;
            const assertTargetCurrent = () => {
              assertCurrent();
              resolved.assertBot();
            };
            if (params.replyToMessageId) {
              const verified = await verifyPersonalFeishuMessageInTarget(target, params.replyToMessageId, false);
              assertTargetCurrent();
              if (!verified.ok) return verified;
            }
            const plain = params.format === 'plain';
            const sent = await feishuIm.sendProactiveText(resolved.lane, params.text, {
              plain,
              replyToMessageId: params.replyToMessageId,
              assertCurrent: assertTargetCurrent,
            }).catch((error: unknown) => {
              assertTargetCurrent();
              throw error;
            });
            assertCurrent();
            return {
              ok: true,
              deliveryState: 'sent',
              messageId: sent.messageId,
              target_id: targetId,
              channel: 'feishu',
              transport: 'personal',
              renderedMode: plain ? 'plain_text' : 'card_v2',
            };
          }
          case 'wechat': {
            if (wechatIm.getStatus().kind !== 'connected') {
              return { ok: false, errorCode: 'BOT_NOT_CONNECTED', error: '微信连接已断开。' };
            }
            const recentPeer = (await wechatIm.getMostRecentPeerId())?.trim() || '';
            assertCurrent();
            if (target.kind !== 'dm' || !recentPeer || target.chatId !== recentPeer) {
              return { ok: false, errorCode: 'PERMISSION_DENIED', error: '微信仅可私信最近联系的用户。' };
            }
            const sent = await wechatIm.sendText(target.chatId, params.text, { assertCurrent });
            assertCurrent();
            return {
              ok: true,
              deliveryState: 'sent',
              messageId: sent.messageId,
              target_id: targetId,
              channel: 'wechat',
              transport: 'personal',
              renderedMode: 'plain_text',
            };
          }
          case 'wecom': {
            if (wecomIm.getStatus().kind !== 'connected' || wecomIm.getConfigState().botId?.trim() !== target.scopeId) {
              return { ok: false, errorCode: 'BOT_NOT_CONNECTED', error: '企业微信连接已断开或绑定已变更。' };
            }
            const ownerId = wecomIm.getOwnerUserId().trim();
            let lane: string;
            if (target.kind === 'dm') {
              if (!ownerId || target.chatId !== ownerId) {
                return { ok: false, errorCode: 'PERMISSION_DENIED', error: '企业微信仅可私信绑定的用户。' };
              }
              lane = ownerId;
            } else {
              lane = encodeWecomGroupLane(target.chatId);
            }
            const assertDelivery = () => {
              assertCurrent();
              assertPersonalWecomTarget(target);
            };
            const sent =
              params.format === 'plain'
                ? await wecomIm.sendText(lane, params.text, { assertCurrent: assertDelivery })
                : await wecomIm.sendMarkdownText(lane, params.text, { assertCurrent: assertDelivery });
            assertCurrent();
            return {
              ok: true,
              deliveryState: 'sent',
              messageId: sent.messageId,
              target_id: targetId,
              channel: 'wecom',
              transport: 'personal',
              renderedMode: params.format === 'plain' ? 'plain_text' : 'markdown',
            };
          }
          case 'dingtalk': {
            if (dingtalkIm.getStatus().kind !== 'connected' || dingtalkIm.getPublicState().appKey?.trim() !== target.scopeId) {
              return { ok: false, errorCode: 'BOT_NOT_CONNECTED', error: '钉钉连接已断开或绑定已变更。' };
            }
            const ownerId = dingtalkIm.getOwnerUserId().trim();
            let lane: string;
            if (target.kind === 'dm') {
              if (!ownerId || target.chatId !== ownerId) {
                return { ok: false, errorCode: 'PERMISSION_DENIED', error: '钉钉仅可私信绑定的用户。' };
              }
              lane = ownerId;
            } else {
              lane = encodeDingTalkLaneUserId(target.chatId);
            }
            const assertDelivery = () => {
              assertCurrent();
              if (dingtalkIm.getStatus().kind !== 'connected' || dingtalkIm.getPublicState().appKey?.trim() !== target.scopeId) {
                throw new Error('BOT_NOT_CONNECTED');
              }
              if (target.kind === 'dm' && dingtalkIm.getOwnerUserId().trim() !== target.chatId) {
                throw new Error('PERMISSION_DENIED');
              }
            };
            const sent = await dingtalkIm.sendText(lane, params.text, { assertCurrent: assertDelivery });
            assertCurrent();
            return {
              ok: true,
              deliveryState: 'sent',
              messageId: sent.messageId,
              target_id: targetId,
              channel: 'dingtalk',
              transport: 'personal',
              renderedMode: 'plain_text',
            };
          }
          default:
            return { ok: false, errorCode: 'UNSUPPORTED', error: '当前通道不支持主动发送。' };
        }
      } catch (error) {
        const errorCode = personalSendErrorCode(error);
        return {
          ok: false,
          errorCode,
          error: safeErrorMessage(error, `Failed to send ${target.channel} message.`),
        };
      }
    });
  }

  async function sendPersonalFile(
    target: ParsedImTargetId,
    params: {
      bytes: Buffer;
      fileName: string;
      mimeType: string;
      caption?: string;
      threadId: string | null;
      replyToMessageId?: string;
      asDocument?: boolean;
      silent?: boolean;
      idempotencyKey: string;
    },
    assertCurrent: () => void,
  ): Promise<ImOutboundSendOutcome> {
    const targetId = encodeImTargetId(target);
    const cacheKey = `personal:${target.channel}:${target.scopeId}:send_file:${params.idempotencyKey}`;
    const bytesHash = createHash('sha256').update(params.bytes).digest('hex');
    const fingerprint = hashPayload({
      targetId,
      fileName: params.fileName,
      mimeType: params.mimeType,
      caption: params.caption ?? null,
      threadId: params.threadId,
      replyToMessageId: params.replyToMessageId ?? null,
      asDocument: params.asDocument ?? false,
      silent: params.silent ?? false,
      bytesHash,
    });
    return idempotency.run(cacheKey, fingerprint, async (): Promise<ImOutboundSendOutcome> => {
      try {
        if (target.kind !== 'dm' && target.kind !== (target.channel === 'discord' ? 'channel' : 'group')) {
          return { ok: false, errorCode: 'INVALID_TARGET_ID', error: '请使用已连接通道返回的收件人。' };
        }
        switch (target.channel) {
          case 'discord': {
            const resolved = resolvePersonalDiscordLane(target, params.threadId);
            if (!resolved.ok) return resolved;
            const tools = discordIm.captureTools(undefined, assertCurrent);
            const sent = await tools.sendFile(resolved.laneId, params.bytes, params.fileName, {
              ...(params.caption ? { content: params.caption.slice(0, 1900) } : {}),
              ...(params.replyToMessageId ? { replyTo: params.replyToMessageId } : {}),
              ...(params.silent !== undefined ? { silent: params.silent } : {}),
            });
            assertCurrent();
            return {
              ok: true,
              deliveryState: 'sent',
              messageId: sent.messageId,
              target_id: targetId,
              channel: 'discord',
              transport: 'personal',
              ...(params.caption ? { captionDelivered: true } : {}),
            };
          }
          case 'telegram': {
            const resolved = resolvePersonalTelegramLane(target, params.threadId, assertCurrent);
            if (!resolved.ok) return resolved;
            const kind = params.asDocument ? 'document'
              : params.mimeType === 'video/mp4' ? 'video'
              : isSendPhotoMime(params.mimeType) ? 'photo' : 'document';
            const sent = await withTempFile(
              params.bytes,
              params.fileName,
              resolved.assertTargetCurrent,
              (tempPath) => telegramIm.sendMedia(resolved.lane, {
                assertCurrent: resolved.assertTargetCurrent,
                kind,
                absPath: tempPath,
                ...(params.caption ? { caption: params.caption } : {}),
                ...(params.replyToMessageId ? { replyToMessageId: params.replyToMessageId } : {}),
                ...(params.silent !== undefined ? { disableNotification: params.silent } : {}),
              }),
            );
            assertCurrent();
            return {
              ok: true,
              deliveryState: 'sent',
              messageId: sent.messageId,
              target_id: targetId,
              channel: 'telegram',
              transport: 'personal',
              ...(params.caption ? { captionDelivered: true } : {}),
            };
          }
          case 'feishu': {
            const resolved = resolvePersonalFeishuLane(target, params.threadId);
            if (!resolved.ok) return resolved;
            const assertTargetCurrent = () => {
              assertCurrent();
              resolved.assertBot();
            };
            if (params.replyToMessageId) {
              const verified = await verifyPersonalFeishuMessageInTarget(target, params.replyToMessageId, false);
              assertTargetCurrent();
              if (!verified.ok) return verified;
            }
            const sent = await withTempFile(
              params.bytes,
              params.fileName,
              assertTargetCurrent,
              async (tempPath) => {
                const res = await feishuIm.sendFile(resolved.lane, tempPath, params.fileName, {
                  assertCurrent: assertTargetCurrent,
                  ...(params.replyToMessageId ? { replyToMessageId: params.replyToMessageId } : {}),
                  ...(params.asDocument !== undefined ? { asDocument: params.asDocument } : {}),
                });
                if (!res.ok) {
                  assertTargetCurrent();
                  throw new Error(res.reason ?? 'SEND_FAIL');
                }
                return res;
              },
            );
            let captionDelivered: boolean | undefined;
            let warning: string | undefined;
            if (params.caption) {
              try {
                await feishuIm.sendProactiveText(resolved.lane, params.caption, {
                  plain: false,
                  replyToMessageId: params.replyToMessageId,
                  assertCurrent: assertTargetCurrent,
                });
                captionDelivered = true;
              } catch {
                captionDelivered = false;
                warning = '文件已发送，说明文字发送失败。';
              }
            }
            assertCurrent();
            return {
              ok: true,
              deliveryState: 'sent',
              messageId: sent.messageId ?? 'sent',
              target_id: targetId,
              channel: 'feishu',
              transport: 'personal',
              ...(captionDelivered !== undefined ? { captionDelivered } : {}),
              ...(warning ? { warning } : {}),
            };
          }
          case 'wechat': {
            const assertDelivery = () => {
              assertCurrent();
              if (wechatIm.getStatus().kind !== 'connected') {
                throw new Error('BOT_NOT_CONNECTED');
              }
            };
            if (wechatIm.getStatus().kind !== 'connected') {
              return { ok: false, errorCode: 'BOT_NOT_CONNECTED', error: '微信连接已断开。' };
            }
            const recentPeer = (await wechatIm.getMostRecentPeerId())?.trim() || '';
            assertCurrent();
            if (target.kind !== 'dm' || !recentPeer || target.chatId !== recentPeer) {
              return { ok: false, errorCode: 'PERMISSION_DENIED', error: '微信仅可私信最近联系的用户。' };
            }
            const sent = await withTempFile(
              params.bytes,
              params.fileName,
              assertDelivery,
              async (tempPath) => {
                const currentPeer = (await wechatIm.getMostRecentPeerId())?.trim() || '';
                assertDelivery();
                if (!currentPeer || currentPeer !== target.chatId) {
                  throw new Error('PERMISSION_DENIED');
                }
                const res = await wechatIm.sendFile(target.chatId, tempPath, params.fileName, { assertCurrent: assertDelivery });
                if (!res.ok) {
                  assertDelivery();
                  throw new Error(res.reason ?? 'SEND_FAIL');
                }
                return res;
              },
            );
            let captionDelivered: boolean | undefined;
            let warning: string | undefined;
            if (params.caption) {
              try {
                await wechatIm.sendText(target.chatId, params.caption, { assertCurrent: assertDelivery });
                captionDelivered = true;
              } catch {
                captionDelivered = false;
                warning = '文件已发送，说明文字发送失败。';
              }
            }
            assertCurrent();
            return {
              ok: true,
              deliveryState: 'sent',
              messageId: sent.messageId ?? 'sent',
              target_id: targetId,
              channel: 'wechat',
              transport: 'personal',
              ...(captionDelivered !== undefined ? { captionDelivered } : {}),
              ...(warning ? { warning } : {}),
            };
          }
          case 'wecom': {
            const assertDelivery = () => {
              assertCurrent();
              assertPersonalWecomTarget(target);
            };
            if (wecomIm.getStatus().kind !== 'connected' || wecomIm.getConfigState().botId?.trim() !== target.scopeId) {
              return { ok: false, errorCode: 'BOT_NOT_CONNECTED', error: '企业微信连接已断开或绑定已变更。' };
            }
            const ownerId = wecomIm.getOwnerUserId().trim();
            let lane: string;
            if (target.kind === 'dm') {
              if (!ownerId || target.chatId !== ownerId) {
                return { ok: false, errorCode: 'PERMISSION_DENIED', error: '企业微信仅可私信绑定的用户。' };
              }
              lane = ownerId;
            } else {
              lane = encodeWecomGroupLane(target.chatId);
            }
            const sent = await withTempFile(
              params.bytes,
              params.fileName,
              assertDelivery,
              async (tempPath) => {
                const res = await wecomIm.sendFile(lane, tempPath, params.fileName, {
                  usePendingFrame: false,
                  deliveryCurrent: () => {
                    assertDelivery();
                    return true;
                  },
                });
                if (!res.ok) {
                  assertDelivery();
                  throw new Error(res.reason ?? 'SEND_FAIL');
                }
                return res;
              },
            );
            let captionDelivered: boolean | undefined;
            let warning: string | undefined;
            if (params.caption) {
              try {
                await wecomIm.sendMarkdownText(lane, params.caption, { assertCurrent: assertDelivery });
                captionDelivered = true;
              } catch {
                captionDelivered = false;
                warning = '文件已发送，说明文字发送失败。';
              }
            }
            assertCurrent();
            return {
              ok: true,
              deliveryState: 'sent',
              messageId: sent.messageId ?? 'sent',
              target_id: targetId,
              channel: 'wecom',
              transport: 'personal',
              ...(captionDelivered !== undefined ? { captionDelivered } : {}),
              ...(warning ? { warning } : {}),
            };
          }
          default:
            return { ok: false, errorCode: 'UNSUPPORTED', error: '当前通道不支持主动发送文件。' };
        }
      } catch (error) {
        const msg = safeErrorMessage(error, `Failed to send ${target.channel} file.`);
        const errorCode = personalSendErrorCode(error);
        return { ok: false, errorCode, error: msg };
      }
    });
  }

  async function editPersonalMessage(
    target: ParsedImTargetId,
    params: { messageId: string; text: string; format?: 'auto' | 'plain' },
    assertCurrent: () => void,
  ): Promise<ImOutboundEditOutcome> {
    const targetId = encodeImTargetId(target);
    try {
      switch (target.channel) {
        case 'discord': {
          const resolved = resolvePersonalDiscordLane(target, target.threadId);
          if (!resolved.ok) return resolved;
          const tools = discordIm.captureTools(undefined, assertCurrent);
          if (params.text.length > 2000) {
            return { ok: false, errorCode: 'MESSAGE_TOO_LONG', error: '编辑后的 Discord 消息不能超过 2,000 个字符。' };
          }
          await tools.changeOwnMessage(resolved.laneId, params.messageId, params.text);
          assertCurrent();
          return {
            ok: true,
            edited: true,
            messageId: params.messageId,
            target_id: targetId,
            channel: 'discord',
            transport: 'personal',
            renderedMode: 'markdown',
          };
        }
        case 'telegram': {
          const resolved = resolvePersonalTelegramLane(target, target.threadId, assertCurrent);
          if (!resolved.ok) return resolved;
          const res = await telegramIm.editOutboundMessage(target.chatId, params.messageId, params.text, {
            assertCurrent: resolved.assertTargetCurrent,
            ...(params.format ? { format: params.format } : {}),
          });
          assertCurrent();
          return {
            ok: true,
            edited: true,
            messageId: params.messageId,
            target_id: targetId,
            channel: 'telegram',
            transport: 'personal',
            renderedMode: res.renderedMode,
          };
        }
        case 'feishu': {
          const resolved = resolvePersonalFeishuLane(target, target.threadId);
          if (!resolved.ok) return resolved;
          const verified = await verifyPersonalFeishuMessageInTarget(target, params.messageId, true);
          assertCurrent();
          if (!verified.ok) return verified;
          if (verified.msg.msg_type !== 'interactive') {
            return {
              ok: false,
              errorCode: 'UNSUPPORTED',
              error: 'Feishu only supports editing interactive card messages; use delete_message + send_message for plain text messages.',
            };
          }
          resolved.assertBot();
          await feishuIm.patchMarkdownCard(params.messageId, params.text);
          assertCurrent();
          return {
            ok: true,
            edited: true,
            messageId: params.messageId,
            target_id: targetId,
            channel: 'feishu',
            transport: 'personal',
            renderedMode: 'card_v2',
          };
        }
        default:
          return {
            ok: false,
            errorCode: 'UNSUPPORTED',
            error: `Editing messages is not supported on personal ${target.channel}.`,
          };
      }
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      const errorCode =
        code === 'MESSAGE_TOO_LONG'
          ? 'MESSAGE_TOO_LONG'
          : error instanceof Error && error.message === 'INVALID_MESSAGE_ID'
            ? 'INVALID_MESSAGE_ID'
            : 'EDIT_FAILED';
      return { ok: false, errorCode, error: safeErrorMessage(error, `Failed to edit ${target.channel} message.`) };
    }
  }

  async function deletePersonalMessage(
    target: ParsedImTargetId,
    params: { messageIds: string[] },
    assertCurrent: () => void,
  ): Promise<ImOutboundDeleteOutcome> {
    const targetId = encodeImTargetId(target);
    try {
      switch (target.channel) {
        case 'discord': {
          const resolved = resolvePersonalDiscordLane(target, target.threadId);
          if (!resolved.ok) return resolved;
          const tools = discordIm.captureTools(undefined, assertCurrent);
          const deletedIds: string[] = [];
          const failed: Array<{ messageId: string; code: string; message: string }> = [];
          for (const msgId of params.messageIds) {
            assertCurrent();
            try {
              await tools.changeOwnMessage(resolved.laneId, msgId, undefined);
              deletedIds.push(msgId);
            } catch (err) {
              failed.push({
                messageId: msgId,
                code: 'DELETE_FAILED',
                message: safeErrorMessage(err, '未能删除 Discord 消息。'),
              });
            }
          }
          assertCurrent();
          if (deletedIds.length === 0) {
            const first = failed[0];
            return {
              ok: false,
              errorCode: first?.code ?? 'DELETE_FAILED',
              error: first?.message ?? '未能删除 Discord 消息。',
            };
          }
          return {
            ok: true,
            deleted: true,
            deletedIds,
            ...(failed.length > 0 ? { failed } : {}),
            target_id: targetId,
            channel: 'discord',
            transport: 'personal',
          };
        }
        case 'telegram': {
          const resolved = resolvePersonalTelegramLane(target, target.threadId, assertCurrent);
          if (!resolved.ok) return resolved;
          const deletedIds: string[] = [];
          const failed: Array<{ messageId: string; code: string; message: string }> = [];
          for (const msgId of params.messageIds) {
            resolved.assertTargetCurrent();
            const nativeId = extractTelegramNativeIdForChat(target.chatId, msgId);
            if (!nativeId) {
              failed.push({
                messageId: msgId,
                code: 'INVALID_MESSAGE_ID',
                message: 'Message id is invalid or belongs to a different Telegram chat.',
              });
              continue;
            }
            const knownOwn = telegramIm.isKnownOwnMessage(target.chatId, nativeId);
            if (!knownOwn) {
              failed.push({
                messageId: msgId,
                code: 'NOT_OWN_MESSAGE',
                message: 'Can only delete messages sent by this personal Telegram bot.',
              });
              continue;
            }
            try {
              await telegramIm.deleteOutboundMessage(target.chatId, msgId, resolved.assertTargetCurrent);
              deletedIds.push(msgId);
            } catch (err) {
              failed.push({
                messageId: msgId,
                code: 'DELETE_FAILED',
                message: safeErrorMessage(err, 'Failed to delete Telegram message.'),
              });
            }
          }
          assertCurrent();
          if (deletedIds.length === 0) {
            const first = failed[0];
            return {
              ok: false,
              errorCode: first?.code ?? 'DELETE_FAILED',
              error: first?.message ?? 'Failed to delete Telegram messages.',
            };
          }
          return {
            ok: true,
            deleted: true,
            deletedIds,
            ...(failed.length > 0 ? { failed } : {}),
            target_id: targetId,
            channel: 'telegram',
            transport: 'personal',
          };
        }
        case 'feishu': {
          const resolved = resolvePersonalFeishuLane(target, target.threadId);
          if (!resolved.ok) return resolved;
          const deletedIds: string[] = [];
          const failed: Array<{ messageId: string; code: string; message: string }> = [];
          for (const msgId of params.messageIds) {
            assertCurrent();
            resolved.assertBot();
            const verified = await verifyPersonalFeishuMessageInTarget(target, msgId, true);
            assertCurrent();
            resolved.assertBot();
            if (!verified.ok) {
              failed.push({ messageId: msgId, code: verified.errorCode, message: verified.error });
              continue;
            }
            try {
              await feishuIm.recallMessage(msgId);
              deletedIds.push(msgId);
            } catch (err) {
              failed.push({
                messageId: msgId,
                code: 'DELETE_FAILED',
                message: safeErrorMessage(err, 'Failed to recall Feishu message.'),
              });
            }
          }
          assertCurrent();
          if (deletedIds.length === 0) {
            const first = failed[0];
            return {
              ok: false,
              errorCode: first?.code ?? 'DELETE_FAILED',
              error: first?.message ?? 'Failed to recall Feishu messages.',
            };
          }
          return {
            ok: true,
            deleted: true,
            deletedIds,
            ...(failed.length > 0 ? { failed } : {}),
            target_id: targetId,
            channel: 'feishu',
            transport: 'personal',
          };
        }
        default:
          return {
            ok: false,
            errorCode: 'UNSUPPORTED',
            error: `Deleting/retracting messages is not supported on personal ${target.channel}.`,
          };
      }
    } catch (error) {
      return { ok: false, errorCode: 'DELETE_FAILED', error: safeErrorMessage(error, `Failed to delete ${target.channel} message.`) };
    }
  }

  async function setPersonalReaction(
    target: ParsedImTargetId,
    params: { messageId: string; emoji?: string; remove?: boolean; reactionId?: string },
    assertCurrent: () => void,
  ): Promise<ImOutboundReactionOutcome> {
    const targetId = encodeImTargetId(target);
    const remove = params.remove === true;
    try {
      switch (target.channel) {
        case 'discord': {
          const resolved = resolvePersonalDiscordLane(target, target.threadId);
          if (!resolved.ok) return resolved;
          if (!params.emoji) {
            return { ok: false, errorCode: 'INVALID_ARGS', error: '添加或移除 Discord 表态时，请指定表情。' };
          }
          const tools = discordIm.captureTools(undefined, assertCurrent);
          await tools.reaction(resolved.laneId, params.messageId, params.emoji, remove);
          assertCurrent();
          return {
            ok: true,
            messageId: params.messageId,
            emoji: params.emoji,
            removed: remove,
            target_id: targetId,
            channel: 'discord',
            transport: 'personal',
          };
        }
        case 'telegram': {
          const resolved = resolvePersonalTelegramLane(target, target.threadId, assertCurrent);
          if (!resolved.ok) return resolved;
          await telegramIm.setOutboundReaction(target.chatId, params.messageId, remove ? null : (params.emoji ?? null), resolved.assertTargetCurrent);
          assertCurrent();
          return {
            ok: true,
            messageId: params.messageId,
            emoji: remove ? null : (params.emoji ?? null),
            removed: remove,
            target_id: targetId,
            channel: 'telegram',
            transport: 'personal',
          };
        }
        case 'feishu': {
          const resolved = resolvePersonalFeishuLane(target, target.threadId);
          if (!resolved.ok) return resolved;
          const verified = await verifyPersonalFeishuMessageInTarget(target, params.messageId, false);
          assertCurrent();
          if (!verified.ok) return verified;
          resolved.assertBot();
          if (remove) {
            const resolvedReactionId =
              params.reactionId ??
              (params.emoji ? lookupFeishuReaction(target.scopeId, params.messageId, params.emoji) : null);
            if (!resolvedReactionId) {
              return {
                ok: false,
                errorCode: 'INVALID_ARGS',
                error: 'Feishu requires reaction_id (or an emoji added in this session) to remove a reaction.',
              };
            }
            await feishuIm.removeMessageReaction(params.messageId, resolvedReactionId);
            forgetFeishuReaction(target.scopeId, params.messageId, resolvedReactionId);
            assertCurrent();
            return {
              ok: true,
              messageId: params.messageId,
              emoji: params.emoji ?? null,
              removed: true,
              reactionId: resolvedReactionId,
              target_id: targetId,
              channel: 'feishu',
              transport: 'personal',
            };
          }
          const emoji = params.emoji!;
          const reactionId = await feishuIm.addReactionStrict(params.messageId, emoji);
          rememberFeishuReaction(target.scopeId, params.messageId, emoji, reactionId);
          assertCurrent();
          return {
            ok: true,
            messageId: params.messageId,
            emoji,
            removed: false,
            reactionId,
            target_id: targetId,
            channel: 'feishu',
            transport: 'personal',
          };
        }
        default:
          return {
            ok: false,
            errorCode: 'UNSUPPORTED',
            error: `Reactions are not supported on personal ${target.channel}.`,
          };
      }
    } catch (error) {
      return { ok: false, errorCode: 'REACTION_FAILED', error: safeErrorMessage(error, `Failed to update ${target.channel} reaction.`) };
    }
  }

  async function pinPersonalMessage(
    target: ParsedImTargetId,
    params: { messageId: string; unpin?: boolean; silent?: boolean },
    assertCurrent: () => void,
  ): Promise<ImOutboundPinOutcome> {
    const targetId = encodeImTargetId(target);
    const unpin = params.unpin === true;
    try {
      switch (target.channel) {
        case 'discord': {
          const resolved = resolvePersonalDiscordLane(target, target.threadId);
          if (!resolved.ok) return resolved;
          const tools = discordIm.captureTools(undefined, assertCurrent);
          await tools.pin(resolved.laneId, params.messageId, unpin);
          assertCurrent();
          return { ok: true, pinned: !unpin, messageId: params.messageId, target_id: targetId, channel: 'discord', transport: 'personal' };
        }
        case 'telegram': {
          const resolved = resolvePersonalTelegramLane(target, target.threadId, assertCurrent);
          if (!resolved.ok) return resolved;
          await telegramIm.pinOutboundMessage(target.chatId, params.messageId, unpin, params.silent === true, resolved.assertTargetCurrent);
          assertCurrent();
          return { ok: true, pinned: !unpin, messageId: params.messageId, target_id: targetId, channel: 'telegram', transport: 'personal' };
        }
        case 'feishu': {
          const resolved = resolvePersonalFeishuLane(target, target.threadId);
          if (!resolved.ok) return resolved;
          const verified = await verifyPersonalFeishuMessageInTarget(target, params.messageId, false);
          assertCurrent();
          if (!verified.ok) return verified;
          resolved.assertBot();
          if (unpin) await feishuIm.unpinMessage(params.messageId);
          else await feishuIm.pinMessage(params.messageId);
          assertCurrent();
          return { ok: true, pinned: !unpin, messageId: params.messageId, target_id: targetId, channel: 'feishu', transport: 'personal' };
        }
        default:
          return {
            ok: false,
            errorCode: 'UNSUPPORTED',
            error: `Pinning messages is not supported on personal ${target.channel}.`,
          };
      }
    } catch (error) {
      return { ok: false, errorCode: 'PIN_FAILED', error: safeErrorMessage(error, `Failed to ${unpin ? 'unpin' : 'pin'} ${target.channel} message.`) };
    }
  }

  async function readPersonalMessages(
    target: ParsedImTargetId,
    params: { threadId: string | null; limit: number; cursor?: string },
    assertCurrent: () => void,
  ): Promise<ImOutboundReadMessagesOutcome> {
    const targetId = encodeImTargetId(target);
    try {
      switch (target.channel) {
        case 'discord': {
          const resolved = resolvePersonalDiscordLane(target, params.threadId);
          if (!resolved.ok) return resolved;
          const tools = discordIm.captureTools(undefined, assertCurrent);
          const page = await tools.history(resolved.laneId, {
            ...(params.cursor ? { before: params.cursor } : {}),
            limit: params.limit,
          });
          assertCurrent();
          return {
            ok: true,
            messages: page.messages.map((m) => ({
              messageId: m.id,
              senderId: m.author.id || null,
              senderName: m.author.name || null,
              isBot: m.author.bot,
              text: m.text,
              createdAt: m.timestamp || null,
              ...(m.attachments.length > 0
                ? {
                    attachments: m.attachments.map((a) => ({
                      name: a.name,
                      ...(a.contentType ? { mimeType: a.contentType } : {}),
                    })),
                  }
                : {}),
            })),
            source: 'live_api',
            ...(page.incomplete && page.messages[0] ? { nextCursor: page.messages[0].id } : {}),
            target_id: targetId,
            channel: 'discord',
            transport: 'personal',
          };
        }
        case 'telegram': {
          const resolved = resolvePersonalTelegramLane(target, params.threadId, assertCurrent);
          if (!resolved.ok) return resolved;
          if (target.kind !== 'group') {
            return {
              ok: false,
              errorCode: 'UNSUPPORTED',
              error: 'Telegram Bot API does not expose chat history; local cache reads are available for groups only.',
            };
          }
          const rows = await readTelegramLocalMessages({
            botId: target.scopeId,
            chatId: target.chatId,
            threadId: params.threadId,
            limit: params.limit,
          });
          assertCurrent();
          return {
            ok: true,
            messages: mapLocalGroupMessages(rows),
            source: 'local_cache',
            note: 'Telegram Bot API does not expose chat history; showing messages observed in the local group window.',
            target_id: targetId,
            channel: 'telegram',
            transport: 'personal',
          };
        }
        case 'feishu': {
          const resolved = resolvePersonalFeishuLane(target, params.threadId);
          if (!resolved.ok) return resolved;
          if (target.kind !== 'group') {
            return {
              ok: false,
              errorCode: 'UNSUPPORTED',
              error: 'Personal Feishu read_messages requires a group chat_id (oc_...); DM open_id history is not directly listable.',
            };
          }
          const page = await feishuIm.fetchChatHistoryPage({
            chatId: target.chatId,
            ...(params.threadId ? { threadId: params.threadId } : {}),
            ...(params.cursor ? { pageToken: params.cursor } : {}),
            pageSize: params.limit,
          });
          assertCurrent();
          return {
            ok: true,
            messages: page.messages.map((m) => ({
              messageId: m.messageId,
              senderId: m.senderOpenId || null,
              senderName: m.senderName || null,
              isBot: m.senderIsBot,
              text: m.text,
              createdAt: m.createTimeMs || null,
              ...(m.threadId ? { threadId: m.threadId } : {}),
              ...(m.attachments.length > 0
                ? {
                    attachments: m.attachments.map((att) => ({
                      name: att.kind === 'file' ? att.fileName : 'image',
                    })),
                  }
                : {}),
            })),
            source: 'live_api',
            ...(page.nextPageToken ? { nextCursor: page.nextPageToken } : {}),
            target_id: targetId,
            channel: 'feishu',
            transport: 'personal',
          };
        }
        case 'wecom': {
          if (wecomIm.getStatus().kind !== 'connected' || wecomIm.getConfigState().botId?.trim() !== target.scopeId) {
            return { ok: false, errorCode: 'BOT_NOT_CONNECTED', error: '企业微信连接已断开或绑定已变更。' };
          }
          if (target.kind !== 'group') {
            return { ok: false, errorCode: 'UNSUPPORTED', error: '仅支持读取本地企业微信群消息。' };
          }
          const rows = await WECOM_PERSONAL_GROUP_WINDOW.readRecentMessages({
            botId: target.scopeId,
            chatId: target.chatId,
            limit: params.limit,
          });
          assertCurrent();
          return {
            ok: true,
            messages: mapLocalGroupMessages(rows),
            source: 'local_cache',
            note: '当前 BOT 在本机记录的企业微信群消息。',
            target_id: targetId,
            channel: 'wecom',
            transport: 'personal',
          };
        }
        case 'dingtalk': {
          if (dingtalkIm.getStatus().kind !== 'connected' || dingtalkIm.getPublicState().appKey?.trim() !== target.scopeId) {
            return { ok: false, errorCode: 'BOT_NOT_CONNECTED', error: '钉钉连接已断开或绑定已变更。' };
          }
          if (target.kind !== 'group') {
            return { ok: false, errorCode: 'UNSUPPORTED', error: '仅支持读取本地钉钉群消息。' };
          }
          const rows = await DINGTALK_PERSONAL_GROUP_WINDOW.readRecentMessages({
            botId: target.scopeId,
            chatId: target.chatId,
            limit: params.limit,
          });
          assertCurrent();
          return {
            ok: true,
            messages: mapLocalGroupMessages(rows),
            source: 'local_cache',
            note: '当前 BOT 在本机记录的钉钉群消息。',
            target_id: targetId,
            channel: 'dingtalk',
            transport: 'personal',
          };
        }
        default:
          return {
            ok: false,
            errorCode: 'UNSUPPORTED',
            error: `Reading messages is not supported on personal ${target.channel}.`,
          };
      }
    } catch (error) {
      return { ok: false, errorCode: 'READ_FAILED', error: safeErrorMessage(error, `Failed to read ${target.channel} messages.`) };
    }
  }

  async function sendPersonalPoll(
    target: ParsedImTargetId,
    params: {
      question: string;
      options: string[];
      allowsMultipleAnswers?: boolean;
      isAnonymous?: boolean;
      durationHours?: number;
      replyToMessageId?: string;
      silent?: boolean;
      threadId: string | null;
      idempotencyKey: string;
    },
    assertCurrent: () => void,
  ): Promise<ImOutboundPollOutcome> {
    const targetId = encodeImTargetId(target);
    const cacheKey = `personal:${target.channel}:${target.scopeId}:send_poll:${params.idempotencyKey}`;
    const fingerprint = hashPayload({
      targetId,
      question: params.question,
      options: params.options,
      allowsMultipleAnswers: params.allowsMultipleAnswers ?? false,
      isAnonymous: params.isAnonymous ?? true,
      durationHours: params.durationHours ?? 24,
      replyToMessageId: params.replyToMessageId ?? null,
      silent: params.silent ?? false,
      threadId: params.threadId,
    });
    return idempotency.run(cacheKey, fingerprint, async (): Promise<ImOutboundPollOutcome> => {
      try {
        switch (target.channel) {
          case 'discord': {
            const resolved = resolvePersonalDiscordLane(target, params.threadId);
            if (!resolved.ok) return resolved;
            const tools = discordIm.captureTools(undefined, assertCurrent);
            const sent = await tools.sendPoll(resolved.laneId, {
              question: params.question,
              options: params.options,
              ...(params.allowsMultipleAnswers !== undefined ? { allowsMultipleAnswers: params.allowsMultipleAnswers } : {}),
              ...(params.durationHours !== undefined ? { durationHours: params.durationHours } : {}),
              ...(params.replyToMessageId ? { replyTo: params.replyToMessageId } : {}),
              ...(params.silent !== undefined ? { silent: params.silent } : {}),
            });
            assertCurrent();
            return {
              ok: true,
              deliveryState: 'sent',
              messageId: sent.messageId,
              target_id: targetId,
              channel: 'discord',
              transport: 'personal',
            };
          }
          case 'telegram': {
            const resolved = resolvePersonalTelegramLane(target, params.threadId, assertCurrent);
            if (!resolved.ok) return resolved;
            const sent = await telegramIm.sendOutboundPoll(resolved.lane, {
              assertCurrent: resolved.assertTargetCurrent,
              question: params.question,
              options: params.options,
              ...(params.allowsMultipleAnswers !== undefined ? { allowsMultipleAnswers: params.allowsMultipleAnswers } : {}),
              ...(params.isAnonymous !== undefined ? { isAnonymous: params.isAnonymous } : {}),
              ...(params.silent !== undefined ? { disableNotification: params.silent } : {}),
              ...(params.replyToMessageId ? { replyToMessageId: params.replyToMessageId } : {}),
            });
            assertCurrent();
            return {
              ok: true,
              deliveryState: 'sent',
              messageId: sent.messageId,
              ...(sent.pollId ? { pollId: sent.pollId } : {}),
              target_id: targetId,
              channel: 'telegram',
              transport: 'personal',
            };
          }
          default:
            return {
              ok: false,
              errorCode: 'UNSUPPORTED',
              error: `Native polls are not supported on personal ${target.channel}.`,
            };
        }
      } catch (error) {
        return { ok: false, errorCode: personalSendErrorCode(error), error: safeErrorMessage(error, `Failed to send ${target.channel} poll.`) };
      }
    });
  }

  return {
    async listTargets(filter, assertCurrent) {
      const targets: ImOutboundTargetEntry[] = [];
      const channels: ImOutboundChannelStatus[] = [];
      const explicit = Boolean(filter.channel || filter.transport);
      await Promise.all([
        shouldInclude('discord', 'personal', filter) && listPersonalDiscord(targets, channels, assertCurrent, explicit),
        shouldInclude('telegram', 'personal', filter) && listPersonalTelegram(targets, channels, explicit),
        shouldInclude('feishu', 'personal', filter) && listPersonalFeishu(targets, channels, filter.refresh === true, explicit),
        shouldInclude('wechat', 'personal', filter) && listPersonalWechat(targets, channels, explicit),
        shouldInclude('wecom', 'personal', filter) && listPersonalWecom(targets, channels, explicit),
        shouldInclude('dingtalk', 'personal', filter) && listPersonalDingtalk(targets, channels, explicit),
      ]);
      assertCurrent();
      return { targets, channels };
    },
    sendMessage: sendPersonalMessage,
    sendFile: sendPersonalFile,
    readMessages: readPersonalMessages,
    editMessage: editPersonalMessage,
    deleteMessage: deletePersonalMessage,
    pinMessage: pinPersonalMessage,
    setReaction: setPersonalReaction,
    sendPoll: sendPersonalPoll,
  };
}

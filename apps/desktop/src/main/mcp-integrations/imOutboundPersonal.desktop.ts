import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { decodeDingTalkLaneUserId, decodeWecomLane, encodeDingTalkLaneUserId, encodeWecomGroupLane } from '@cindy/im';
import { and, eq, like, sql } from 'drizzle-orm';
import { dingtalkIm, wecomIm } from '../im/host.js';
import { DINGTALK_PERSONAL_GROUP_WINDOW, WECOM_PERSONAL_GROUP_WINDOW } from '../im/shared/channelGroupWindow.js';
import { getDbClient } from '../localDb/client/current.js';
import { sessions } from '../localDb/schema.js';
import {
  hashPayload, makeTargetEntry, mapLocalGroupMessages, PersonalIdempotencyCache, shouldInclude,
  type PersonalImAdapter,
} from './imOutboundAdapters.js';
import {
  encodeImTargetId, IM_CHANNEL_FORMATTING, type ImOutboundChannelStatus, type ImOutboundReadMessagesOutcome,
  type ImOutboundSendOutcome, type ImOutboundTargetCapabilities, type ImOutboundTargetEntry, type ParsedImTargetId,
} from './imOutboundMcpServer.js';

// v192 的 chatSources 按当前连接和会话来源定位群，避免将不同 BOT 的本地历史合并。
function nameFromTitle(title: string | null): string | null {
  const name = title?.replace(/^\[[^\]]*\]\s*/, '').replace(/^.{1,8}?群聊\s*·\s*/, '').trim();
  return name || null;
}

export async function locallyUsedImChats(channel: "wecom" | "dingtalk", botId: string) {
  const db = getDbClient().drizzle;
  const rows = await db.select({ lane: sessions.imUserId, title: channel === 'wecom' ? sql<null>`null` : sessions.title }).from(sessions)
      .where(and(eq(sessions.source, channel), eq(sessions.imBotContextId, botId),
        like(sessions.imUserId, channel === 'wecom' ? 'group/%' : 'g/%')));
  const byChat = new Map<string, string | null>();
  for (const row of rows) {
    if (!row.lane) continue;
    const lane = channel === 'wecom' ? decodeWecomLane(row.lane) : null;
    const chatId = channel === 'dingtalk' ? decodeDingTalkLaneUserId(row.lane)?.conversationId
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
  return wecomIm.getStatus().kind === 'connected' || dingtalkIm.getStatus().kind === 'connected';
}

export function createPersonalImOutbound(): PersonalImAdapter {
  const idempotency = new PersonalIdempotencyCache();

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
        if (target.kind !== 'dm' && target.kind !== 'group') {
          return { ok: false, errorCode: 'INVALID_TARGET_ID', error: '请使用已连接通道返回的收件人。' };
        }
        switch (target.channel) {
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
        if (target.kind !== 'dm' && target.kind !== 'group') {
          return { ok: false, errorCode: 'INVALID_TARGET_ID', error: '请使用已连接通道返回的收件人。' };
        }
        switch (target.channel) {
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

  async function readPersonalMessages(
    target: ParsedImTargetId,
    params: { threadId: string | null; limit: number; cursor?: string },
    assertCurrent: () => void,
  ): Promise<ImOutboundReadMessagesOutcome> {
    const targetId = encodeImTargetId(target);
    try {
      switch (target.channel) {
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


  return {
    async listTargets(filter, assertCurrent) {
      const targets: ImOutboundTargetEntry[] = [];
      const channels: ImOutboundChannelStatus[] = [];
      const explicit = Boolean(filter.channel || filter.transport);
      await Promise.all([
        shouldInclude('wecom', 'personal', filter) && listPersonalWecom(targets, channels, explicit),
        shouldInclude('dingtalk', 'personal', filter) && listPersonalDingtalk(targets, channels, explicit),
      ]);
      assertCurrent();
      return { targets, channels };
    },
    sendMessage: sendPersonalMessage,
    sendFile: sendPersonalFile,
    readMessages: readPersonalMessages,
  };
}

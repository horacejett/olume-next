import { DISCORD_CREATE_MESSAGE_MAX_BYTES, WECOM_MAX_MEDIA_BYTES } from '@cindy/im/outboundLimits';
import { ATTACHMENT_LIMITS } from '@cindy/slack-hook-protocol';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ListToolsRequestSchema, ToolSchema, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { toJsonSchemaCompat } from '@modelcontextprotocol/sdk/server/zod-json-schema-compat.js';
import { z } from 'zod';
import type { LiziMcpSessionContext } from '@cindy/mcps';

import { ImOutboundError } from './imOutboundCaller.js';
import { PEER_INBOX_TEXT_MAX } from '../../shared/peerInbox.js';
import { isPeerTargetId, PEER_OUTBOUND_CHANNEL, type PeerOutboundPort } from '../peer-inbox/peerInboxOutboundCore.js';

export const IM_OUTBOUND_CHANNELS = [
  'telegram',
  'feishu',
  'discord',
  'slack',
  'wecom',
  'dingtalk',
  'wechat',
] as const;
export type ImOutboundChannel = (typeof IM_OUTBOUND_CHANNELS)[number];

export const IM_OUTBOUND_TRANSPORTS = ['personal', 'official'] as const;
export type ImOutboundTransport = (typeof IM_OUTBOUND_TRANSPORTS)[number];

export const IM_OUTBOUND_TARGET_KINDS = ['dm', 'group', 'channel'] as const;
export type ImOutboundTargetKind = (typeof IM_OUTBOUND_TARGET_KINDS)[number];

export type ImOutboundRenderedMode =
  | 'rich_markdown'
  | 'html_fallback'
  | 'card_v2'
  | 'markdown'
  | 'plain_text';

export interface ImOutboundTargetCapabilities {
  sendText: boolean;
  sendFile: boolean;
  editMessage: boolean;
  deleteMessage: boolean;
  replyMessage: boolean;
  reactions: boolean;
  pinMessage: boolean;
  readMessages: boolean;
  sendPoll: boolean;
}

export interface ImOutboundChannelFormatting {
  format:
    | 'gfm_markdown'
    | 'feishu_card_markdown'
    | 'discord_markdown'
    | 'slack_mrkdwn'
    | 'wecom_markdown'
    | 'plain_text';
  supports_tables: boolean;
  max_chars_per_message: number;
  max_file_mb: number;
  guidance: string;
}

export const IM_CHANNEL_FORMATTING: Record<ImOutboundChannel, ImOutboundChannelFormatting> = {
  telegram: {
    format: 'gfm_markdown',
    supports_tables: true,
    max_chars_per_message: 4096,
    max_file_mb: ATTACHMENT_LIMITS.telegram / (1024 * 1024),
    guidance:
      'Use standard GFM Markdown directly, including native Markdown tables (| Col | ... |), headings, bold/italic, links, and fenced code blocks. Both personal and official Telegram bots render native tables via sendRichMessage (with aligned monospace fallback). Do NOT rewrite tables into bullet lists.',
  },
  feishu: {
    format: 'feishu_card_markdown',
    supports_tables: true,
    max_chars_per_message: 10000,
    max_file_mb: ATTACHMENT_LIMITS.feishu / (1024 * 1024),
    guidance:
      'Use standard GFM Markdown including tables, headings, lists, links, and fenced code blocks (rendered via Feishu Markdown Card v2). Prefer concise tables (< 6 columns).',
  },
  discord: {
    format: 'discord_markdown',
    supports_tables: false,
    max_chars_per_message: 2000,
    max_file_mb: DISCORD_CREATE_MESSAGE_MAX_BYTES / (1024 * 1024),
    guidance:
      'Discord supports Markdown (bold, italic, links, headings, fenced code blocks) but does NOT render Markdown tables. Wrap tabular data in a ```text code block or use concise bullet lists. Long messages are chunked around 2000 chars.',
  },
  slack: {
    format: 'slack_mrkdwn',
    supports_tables: false,
    max_chars_per_message: 4000,
    max_file_mb: ATTACHMENT_LIMITS.slack / (1024 * 1024),
    guidance:
      'Use Slack mrkdwn: *bold*, _italic_, ~strike~, <url|label>, `code`, ```code block```. Slack does NOT render Markdown tables; format tabular data inside a ``` code block or concise bullet points.',
  },
  wecom: {
    format: 'wecom_markdown',
    supports_tables: false,
    max_chars_per_message: 4096,
    max_file_mb: WECOM_MAX_MEDIA_BYTES / (1024 * 1024),
    guidance:
      'WeCom supports basic Markdown (bold, links, quotes, inline code, headings) but does not reliably render GFM tables. Use bullet lists or aligned code blocks for tabular data.',
  },
  dingtalk: {
    format: 'plain_text',
    supports_tables: false,
    max_chars_per_message: 4000,
    max_file_mb: 0,
    guidance:
      'Personal DingTalk sends plain text only (no Markdown rendering or file uploads). Write clean, readable plain text.',
  },
  wechat: {
    format: 'plain_text',
    supports_tables: false,
    max_chars_per_message: 4000,
    max_file_mb: 20,
    guidance:
      'WeChat sends plain text (raw Markdown symbols render literally). Avoid Markdown syntax and use clean line breaks and indentation.',
  },
};

export function officialChannelFormatting(channel: ImOutboundChannel, supportsUpload = false): ImOutboundChannelFormatting {
  const formatting = IM_CHANNEL_FORMATTING[channel];
  if (supportsUpload || (channel !== 'telegram' && channel !== 'feishu' && channel !== 'discord')) return formatting;
  return { ...formatting, max_file_mb: channel === 'discord' ? 8 : 20 };
}

const CHANNEL_SET: ReadonlySet<string> = new Set(IM_OUTBOUND_CHANNELS);
const TRANSPORT_SET: ReadonlySet<string> = new Set(IM_OUTBOUND_TRANSPORTS);
const KIND_SET: ReadonlySet<string> = new Set(IM_OUTBOUND_TARGET_KINDS);

const MAX_TEXT_CHARS = 32_000;
const MAX_CAPTION_CHARS = 1_024;
const MAX_DELETE_BATCH = 20;
const MAX_FILE_BYTES_DEFAULT = 20 * 1024 * 1024;

export interface ParsedImTargetId {
  transport: ImOutboundTransport;
  channel: ImOutboundChannel;
  scopeId: string;
  kind: ImOutboundTargetKind;
  chatId: string;
  threadId: string | null;
}

export function encodeImTargetId(target: ParsedImTargetId): string {
  const parts = [
    target.transport,
    target.channel,
    encodeURIComponent(target.scopeId),
    target.kind,
    encodeURIComponent(target.chatId),
  ];
  if (target.threadId !== null && target.threadId.length > 0) {
    parts.push(encodeURIComponent(target.threadId));
  }
  return parts.join(':');
}

export function parseImTargetId(raw: string): ParsedImTargetId | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  const parts = trimmed.split(':');
  if (parts.length !== 5 && parts.length !== 6) return null;
  const [transport, channel, encScope, kind, encChat, encThread] = parts;
  if (!transport || !TRANSPORT_SET.has(transport)) return null;
  if (!channel || !CHANNEL_SET.has(channel)) return null;
  if (!kind || !KIND_SET.has(kind)) return null;
  let scopeId: string;
  let chatId: string;
  let threadId: string | null = null;
  try {
    scopeId = decodeURIComponent(encScope ?? '');
    chatId = decodeURIComponent(encChat ?? '');
    if (encThread !== undefined) {
      threadId = decodeURIComponent(encThread);
      if (!threadId) return null;
    }
  } catch {
    return null;
  }
  if (!scopeId || !chatId) return null;
  return {
    transport: transport as ImOutboundTransport,
    channel: channel as ImOutboundChannel,
    scopeId,
    kind: kind as ImOutboundTargetKind,
    chatId,
    threadId,
  };
}

export interface ImOutboundTargetEntry {
  target_id: string;
  channel: ImOutboundChannel;
  transport: ImOutboundTransport;
  kind: ImOutboundTargetKind;
  name: string | null;
  chat_id: string;
  thread_id: string | null;
  scope_id: string;
  scope_name: string | null;
  can_send_text: boolean;
  can_send_file: boolean;
  capabilities?: ImOutboundTargetCapabilities;
}

export interface ImOutboundChannelStatus {
  channel: ImOutboundChannel;
  transport: ImOutboundTransport;
  available: boolean;
  reason?: string;
  incomplete?: boolean;
  note?: string;
  formatting?: ImOutboundChannelFormatting;
}

export interface ImOutboundListResult {
  targets: ImOutboundTargetEntry[];
  channels: ImOutboundChannelStatus[];
  note?: string;
}

export interface ImOutboundFailureOutcome {
  ok: false;
  errorCode: string;
  error: string;
  retryable?: boolean;
}

export type ImOutboundSendOutcome =
  | {
      ok: true;
      deliveryState: 'sent';
      messageId: string;
      messageIds?: string[];
      target_id: string;
      channel: ImOutboundChannel;
      transport: ImOutboundTransport;
      attributed?: boolean;
      renderedMode?: ImOutboundRenderedMode;
      captionDelivered?: boolean;
      warning?: string;
    }
  | ImOutboundFailureOutcome;

export type ImOutboundEditOutcome =
  | {
      ok: true;
      edited: true;
      messageId: string;
      target_id: string;
      channel: ImOutboundChannel;
      transport: ImOutboundTransport;
      renderedMode?: ImOutboundRenderedMode;
    }
  | ImOutboundFailureOutcome;

export type ImOutboundDeleteOutcome =
  | {
      ok: true;
      deleted: true;
      deletedIds: string[];
      failed?: Array<{ messageId: string; code: string; message: string }>;
      target_id: string;
      channel: ImOutboundChannel;
      transport: ImOutboundTransport;
    }
  | ImOutboundFailureOutcome;

export type ImOutboundReactionOutcome =
  | {
      ok: true;
      messageId: string;
      emoji: string | null;
      removed: boolean;
      reactionId?: string;
      target_id: string;
      channel: ImOutboundChannel;
      transport: ImOutboundTransport;
    }
  | ImOutboundFailureOutcome;

export type ImOutboundPinOutcome =
  | {
      ok: true;
      pinned: boolean;
      messageId: string;
      target_id: string;
      channel: ImOutboundChannel;
      transport: ImOutboundTransport;
    }
  | ImOutboundFailureOutcome;

export interface ImOutboundReadMessageItem {
  messageId: string;
  senderId: string | null;
  senderName: string | null;
  isBot: boolean;
  text: string;
  createdAt: number | null;
  replyToMessageId?: string | null;
  threadId?: string | null;
  attachments?: Array<{ name: string; mimeType?: string | null }>;
}

export type ImOutboundReadMessagesOutcome =
  | {
      ok: true;
      messages: ImOutboundReadMessageItem[];
      source: 'live_api' | 'local_cache';
      nextCursor?: string | null;
      note?: string;
      target_id: string;
      channel: ImOutboundChannel;
      transport: ImOutboundTransport;
    }
  | ImOutboundFailureOutcome;

export type ImOutboundPollOutcome =
  | {
      ok: true;
      deliveryState: 'sent';
      messageId: string;
      pollId?: string;
      target_id: string;
      channel: ImOutboundChannel;
      transport: ImOutboundTransport;
    }
  | ImOutboundFailureOutcome;

export interface ImOutboundAdapter {
  listTargets(
    filter: {
      channel?: ImOutboundChannel;
      transport?: ImOutboundTransport;
      query?: string;
      refresh?: boolean;
    },
    assertCurrent: () => void,
  ): Promise<ImOutboundListResult>;
  sendMessage(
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
  ): Promise<ImOutboundSendOutcome>;
  sendFile(
    target: ParsedImTargetId,
    params: {
      bytes: Buffer;
      slackStream?: SlackFileStream;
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
  ): Promise<ImOutboundSendOutcome>;
  editMessage(
    target: ParsedImTargetId,
    params: {
      messageId: string;
      text: string;
      format?: 'auto' | 'plain';
    },
    assertCurrent: () => void,
  ): Promise<ImOutboundEditOutcome>;
  deleteMessage(
    target: ParsedImTargetId,
    params: {
      messageIds: string[];
    },
    assertCurrent: () => void,
  ): Promise<ImOutboundDeleteOutcome>;
  setReaction(
    target: ParsedImTargetId,
    params: {
      messageId: string;
      emoji?: string;
      remove?: boolean;
      reactionId?: string;
    },
    assertCurrent: () => void,
  ): Promise<ImOutboundReactionOutcome>;
  pinMessage(
    target: ParsedImTargetId,
    params: {
      messageId: string;
      unpin?: boolean;
      silent?: boolean;
    },
    assertCurrent: () => void,
  ): Promise<ImOutboundPinOutcome>;
  readMessages(
    target: ParsedImTargetId,
    params: {
      threadId: string | null;
      limit: number;
      cursor?: string;
    },
    assertCurrent: () => void,
  ): Promise<ImOutboundReadMessagesOutcome>;
  sendPoll(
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
  ): Promise<ImOutboundPollOutcome>;
}

interface OutboundToolAccess {
  availability(): { peer: boolean; im: boolean };
  subscribe(listener: () => void): () => void;
}

export interface ImOutboundMcpDeps {
  tools?: OutboundToolAccess;
  getSessionContext(): LiziMcpSessionContext;
  authorizeCaller(context: LiziMcpSessionContext): Promise<{ assertCurrent(): void }>;
  authorizeFile(context: LiziMcpSessionContext, realFilePath: string): Promise<boolean>;
  adapter: ImOutboundAdapter;
  peer?: PeerOutboundPort;
}

const EXT_TO_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.xml': 'application/xml',
  '.zip': 'application/zip',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.wav': 'audio/wav',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export function inferMimeType(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  return EXT_TO_MIME[ext] ?? 'application/octet-stream';
}

function sanitizeDisplayName(raw: string): string {
  const base = path.posix.basename(raw.replace(/\\/g, '/')).replace(/[\r\n\0]/g, '').trim();
  return base.length > 0 ? base.slice(0, 200) : 'attachment';
}

function jsonResult(data: unknown, isError = false) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data) }],
    ...(isError ? { isError: true } : {}),
  };
}

export interface SlackFileStream {
  length: number;
  digest: string;
  open(): ReadableStream<Uint8Array>;
  verify(): void;
}

async function slackFileStream(handle: fs.FileHandle, length: number, check: () => void): Promise<SlackFileStream> {
  const read = async (offset: number) => {
    check();
    const chunk = Buffer.alloc(Math.min(length - offset, 1024 * 1024));
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset);
    if (!bytesRead) throw new ImOutboundError('FILE_READ_FAILED', 'Unexpected end of file.');
    return chunk.subarray(0, bytesRead);
  };
  const expected = createHash('sha256');
  for (let offset = 0; offset < length;) {
    const bytes = await read(offset);
    expected.update(bytes);
    offset += bytes.length;
  }
  const digest = expected.digest('hex');
  let actual: string | undefined;
  return {
    length, digest,
    open() {
      let offset = 0;
      const hash = createHash('sha256');
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          const chunk = await read(offset);
          offset += chunk.length;
          hash.update(chunk);
          controller.enqueue(chunk);
          if (offset === length) {
            actual = hash.digest('hex');
            controller.close();
          }
        },
      });
    },
    verify() {
      if (actual !== digest) throw new ImOutboundError('FILE_READ_FAILED', 'File changed while uploading. Please retry.');
    },
  };
}

function maxFileBytesFor(channel: ImOutboundChannel): number {
  if (channel === 'slack' || channel === 'wecom') return ATTACHMENT_LIMITS[channel];
  return channel === 'telegram' || channel === 'feishu' || channel === 'discord'
    ? ATTACHMENT_LIMITS[channel] : MAX_FILE_BYTES_DEFAULT;
}

function requireTarget(targetId: string): ParsedImTargetId {
  if (isPeerTargetId(targetId)) {
    throw new ImOutboundError('UNSUPPORTED_ON_CHANNEL', '收件箱仅支持使用 send_message 发送纯文本。');
  }
  const target = parseImTargetId(targetId);
  if (!target) {
    throw new ImOutboundError('INVALID_TARGET_ID', 'target_id is invalid; call list_targets first.');
  }
  return target;
}

const IM_LIST_TARGETS_SCHEMA = z.object({
  channel: z.enum([...IM_OUTBOUND_CHANNELS, PEER_OUTBOUND_CHANNEL]).optional().describe('Filter by IM platform, or "olume" for OLUME messages.'),
  transport: z.enum(IM_OUTBOUND_TRANSPORTS).optional().describe('Filter by personal or official bot.'),
  query: z.string().min(1).max(128).optional().describe('Case-insensitive substring match on chat name or id. For OLUME messages it searches colleagues by name or department.'),
  refresh: z.boolean().optional().describe('Bypass short-lived target/membership caches.'),
});
const IM_SEND_MESSAGE_SCHEMA = z.object({
  target_id: z.string().min(1).max(512).describe('Exact target_id returned by list_targets.'),
  text: z.string().min(1).max(MAX_TEXT_CHARS).describe('Message body formatted according to channels[].formatting from list_targets.'),
  thread_id: z.string().min(1).max(128).optional().describe('Optional topic/thread id override when sending into a thread.'),
  reply_to_message_id: z.string().min(1).max(128).optional().describe('Optional message_id to reply/quote directly (check capabilities.replyMessage).'),
  silent: z.boolean().optional().describe('Send silently without notification sound where supported (Telegram, Discord).'),
  format: z.enum(['auto', 'plain']).optional().describe('auto (default): render platform Markdown/tables; plain: send literal plain text.'),
  idempotency_key: z.string().min(1).max(128).optional().describe('Optional caller idempotency key for safe retries.'),
});
const IM_SEND_FILE_SCHEMA = z.object({
  target_id: z.string().min(1).max(512).describe('Exact target_id returned by list_targets.'),
  path: z.string().min(1).describe('Absolute local path to the file to send.'),
  display_name: z.string().min(1).max(255).optional().describe('Optional filename shown to recipients.'),
  caption: z.string().min(1).max(MAX_CAPTION_CHARS).optional().describe('Optional caption sent with the file.'),
  thread_id: z.string().min(1).max(128).optional().describe('Optional topic/thread id override.'),
  reply_to_message_id: z.string().min(1).max(128).optional().describe('Optional message_id to reply to where supported.'),
  as_document: z.boolean().optional().describe('Send images (Telegram, Feishu) or MP4 videos (Telegram) as document attachments.'),
  silent: z.boolean().optional().describe('Send silently without notification sound where supported (Telegram, Discord).'),
  idempotency_key: z.string().min(1).max(128).optional().describe('Optional caller idempotency key.'),
});
const IM_EDIT_MESSAGE_SCHEMA = z.object({
  target_id: z.string().min(1).max(512).describe('Exact target_id returned by list_targets.'),
  message_id: z.string().min(1).max(128).describe('Message id previously returned by send_message (or read_messages for own bot messages).'),
  text: z.string().min(1).max(MAX_TEXT_CHARS).describe('Updated message body.'),
  format: z.enum(['auto', 'plain']).optional().describe('auto (default): render platform formatting; plain: send literal plain text.'),
});
const IM_DELETE_MESSAGE_SCHEMA = z.object({
  target_id: z.string().min(1).max(512).describe('Exact target_id returned by list_targets.'),
  message_id: z.string().min(1).max(128).optional().describe('Single message_id to retract.'),
  message_ids: z.array(z.string().min(1).max(128)).min(1).max(MAX_DELETE_BATCH).optional().describe('Batch of up to 20 message_ids to retract (e.g. messageIds from a chunked send_message).'),
});
const IM_SET_REACTION_SCHEMA = z.object({
  target_id: z.string().min(1).max(512).describe('Exact target_id returned by list_targets.'),
  message_id: z.string().min(1).max(128).describe('Target message_id.'),
  emoji: z.string().min(1).max(64).optional().describe('Emoji to add (or remove). Required when remove is false/omitted.'),
  remove: z.boolean().optional().describe('Set true to remove the reaction instead of adding.'),
  reaction_id: z.string().min(1).max(128).optional().describe('Optional Feishu reaction_id returned when adding a reaction (used for remove=true).'),
});
const IM_PIN_MESSAGE_SCHEMA = z.object({
  target_id: z.string().min(1).max(512).describe('Exact target_id returned by list_targets.'),
  message_id: z.string().min(1).max(128).describe('Target message_id to pin or unpin.'),
  unpin: z.boolean().optional().describe('Set true to unpin instead of pin.'),
  silent: z.boolean().optional().describe('Pin silently without notifying members (Telegram).'),
});
const IM_READ_MESSAGES_SCHEMA = z.object({
  target_id: z.string().min(1).max(512).describe('Exact target_id returned by list_targets.'),
  thread_id: z.string().min(1).max(128).optional().describe('Optional topic/thread id override.'),
  limit: z.number().int().min(1).max(50).optional().describe('Maximum messages to return (1-50, default 20).'),
  cursor: z.string().min(1).max(256).optional().describe('Optional pagination cursor from a previous read_messages call.'),
});
const IM_SEND_POLL_SCHEMA = z.object({
  target_id: z.string().min(1).max(512).describe('Exact target_id returned by list_targets.'),
  question: z.string().min(1).max(300).describe('Poll question text (1-300 chars).'),
  options: z.array(z.string().min(1).max(100)).min(2).max(10).describe('2 to 10 poll option labels (each 1-100 chars).'),
  allows_multiple_answers: z.boolean().optional().describe('Allow voters to select multiple options (default false).'),
  is_anonymous: z.boolean().optional().describe('Telegram only: anonymous poll (default true).'),
  duration_hours: z.number().int().min(1).max(168).optional().describe('Discord only: poll duration in hours (1-168, default 24).'),
  thread_id: z.string().min(1).max(128).optional().describe('Optional topic/thread id override.'),
  reply_to_message_id: z.string().min(1).max(128).optional().describe('Optional message_id to reply to.'),
  silent: z.boolean().optional().describe('Send silently without notification sound.'),
  idempotency_key: z.string().min(1).max(128).optional().describe('Optional caller idempotency key for safe retries.'),
});

// 未接入外部 IM 适配器时，工具清单仅包含收件箱支持的个人文本操作。
type PeerOnlyDeps = Pick<ImOutboundMcpDeps, 'getSessionContext' | 'authorizeCaller' | 'tools'> & {
  peer: PeerOutboundPort;
  adapter?: never;
  authorizeFile?: never;
};

export const IM_OUTBOUND_SERVER = 'olume_im';

const PEER_LIST_SCHEMA = IM_LIST_TARGETS_SCHEMA.extend({
  channel: z.literal(PEER_OUTBOUND_CHANNEL).optional(),
  transport: z.literal('personal').optional(),
});
const IM_ONLY_LIST_SCHEMA = IM_LIST_TARGETS_SCHEMA.extend({
  channel: z.enum(IM_OUTBOUND_CHANNELS).optional().describe('按消息平台筛选。'),
  query: z.string().min(1).max(128).optional().describe('按名称或会话标识搜索。'),
});
const PEER_SEND_SCHEMA = IM_SEND_MESSAGE_SCHEMA.pick({ target_id: true, idempotency_key: true })
  .extend({ text: z.string().min(1).max(PEER_INBOX_TEXT_MAX) });
const PEER_LIST_DESCRIPTION = '查找可通过 OLUME 收件箱接收消息的好友或同事。遇到同名联系人时，请先确认收件人。';
const LIST_DESCRIPTION = '查询已连接通道和收件箱的收件人、可用操作及格式。先获取 target_id，OLUME 消息将发送至收件人的 BOT。';
const PEER_SEND_DESCRIPTION = '向 list_targets 返回的收件人发送纯文本。仅在用户授权后发送。';
const SEND_DESCRIPTION = '向 list_targets 返回的 target_id 发送消息。请遵循通道格式，支持表格时直接使用 Markdown 表格。外发需授权，遇到 DELIVERY_UNKNOWN 请先核对聊天记录。';

// 复用 MCP SDK 的注册结果及 Zod 转换。发现请求可以在首轮授权前到达，执行仍须单独取得调用方租约。
function liveToolCatalog(server: McpServer, access: OutboundToolAccess): McpServer['registerTool'] {
  const definitions: Tool[] = [];
  const describe = (name: string, description: string | undefined, schema: Parameters<typeof toJsonSchemaCompat>[0]) =>
    ToolSchema.parse({ name, description, inputSchema: toJsonSchemaCompat(schema, { strictUnions: true, pipeStrategy: 'input' }) });
  const peerOnly = [
    { ...describe('list_targets', PEER_LIST_DESCRIPTION, PEER_LIST_SCHEMA), annotations: { readOnlyHint: true, destructiveHint: false } },
    describe('send_message', PEER_SEND_DESCRIPTION, PEER_SEND_SCHEMA),
  ];
  const imOnly = describe('list_targets', '查询已连接通道的收件人、可用操作及格式。', IM_ONLY_LIST_SCHEMA);
  let previous: ReturnType<OutboundToolAccess['availability']> | undefined;
  let unsubscribe: (() => void) | undefined;
  server.server.oninitialized = () => {
    previous = access.availability();
    unsubscribe?.();
    unsubscribe = access.subscribe(() => {
      const current = access.availability();
      if (current.im === previous?.im && current.peer === previous.peer) return;
      previous = current;
      void server.server.sendToolListChanged().catch(() => {});
    });
  };
  server.server.onclose = () => { unsubscribe?.(); unsubscribe = undefined; };
  // registerTool 首次调用时 SDK 会安装默认处理器，因此在注册后再替换发现入口。
  const register: McpServer['registerTool'] = (name, config, callback) => {
    const tool = server.registerTool(name, config, callback);
    if (!tool.inputSchema) throw new Error('缺少消息工具入参');
    definitions.push({ ...describe(name, tool.description, tool.inputSchema), annotations: tool.annotations });
    if (definitions.length === 1) server.server.setRequestHandler(ListToolsRequestSchema, () => {
      const { peer, im } = access.availability();
      if (!im) return { tools: peer ? peerOnly : [] };
      if (peer) return { tools: definitions };
      return { tools: definitions.map(def => def.name === 'list_targets' ? { ...def, ...imOnly } : def) };
    });
    return tool;
  };
  return register;
}

export function createImOutboundMcpServer(deps: ImOutboundMcpDeps | PeerOnlyDeps): McpServer {
  const { adapter, authorizeFile } = deps;
  const server = new McpServer({ name: IM_OUTBOUND_SERVER, version: '2.0.0' });

  const registerTool = deps.tools ? liveToolCatalog(server, deps.tools) : server.registerTool.bind(server);
  const availability = () => deps.tools?.availability() ?? { im: !!adapter, peer: !!deps.peer };

  async function runAuthorized<T>(
    work: (ctx: LiziMcpSessionContext, assertCurrent: () => void) => Promise<T>,
    requiresIm = true,
  ) {
    let assertCurrent: (() => void) | null = null;
    try {
      const ctx = deps.getSessionContext();
      const lease = await deps.authorizeCaller(ctx);
      assertCurrent = lease.assertCurrent;
      assertCurrent();
      if (requiresIm && !availability().im) throw new ImOutboundError('CHANNEL_UNAVAILABLE', '消息通道暂不可用。');
      const data = await work(ctx, assertCurrent);
      assertCurrent();
      return jsonResult(data, (data as { ok?: boolean } | null)?.ok === false);
    } catch (error) {
      if (assertCurrent) {
        try {
          assertCurrent();
        } catch (invalidated) {
          const code = invalidated instanceof ImOutboundError ? invalidated.code : 'CALLER_CHANGED';
          const message = invalidated instanceof Error ? invalidated.message : 'Caller context changed.';
          return jsonResult({ ok: false, errorCode: code, error: message }, true);
        }
      }
      if (error instanceof ImOutboundError) {
        return jsonResult({ ok: false, errorCode: error.code, error: error.message }, true);
      }
      const message = adapter && !deps.tools && error instanceof Error ? error.message : '暂时无法处理消息，请稍后再试。';
      return jsonResult({ ok: false, errorCode: 'IM_OUTBOUND_FAILED', error: message }, true);
    }
  }

  registerTool(
    'list_targets',
    {
      description: adapter ? LIST_DESCRIPTION : PEER_LIST_DESCRIPTION,
      inputSchema: adapter ? IM_LIST_TARGETS_SCHEMA : PEER_LIST_SCHEMA,
      annotations: { readOnlyHint: true, destructiveHint: false },
    },
    ({ channel, transport, query, refresh }: z.infer<typeof IM_LIST_TARGETS_SCHEMA>) =>
      runAuthorized(async (_ctx, assertCurrent) => {
        const { im, peer: canUsePeer } = availability();
        const needsIm = transport === 'official' || (channel && channel !== PEER_OUTBOUND_CHANNEL);
        if (deps.tools && ((needsIm && !im) || (channel === PEER_OUTBOUND_CHANNEL && !canUsePeer))) {
          throw new ImOutboundError('CHANNEL_UNAVAILABLE', '消息通道暂不可用。');
        }
        const res: ImOutboundListResult = !adapter || !im || channel === PEER_OUTBOUND_CHANNEL
          ? { targets: [], channels: [] }
          : await adapter.listTargets(
            {
              ...(channel ? { channel } : {}),
              ...(transport ? { transport } : {}),
              ...(query ? { query } : {}),
              ...(refresh !== undefined ? { refresh } : {}),
            },
            assertCurrent,
          );
        const channels = res.channels.map((entry) => ({
          ...entry,
          formatting: entry.formatting ?? (
            entry.transport === 'official'
              ? officialChannelFormatting(entry.channel)
              : entry.channel === 'slack'
                ? { ...IM_CHANNEL_FORMATTING.slack, max_file_mb: MAX_FILE_BYTES_DEFAULT / (1024 * 1024) }
                : IM_CHANNEL_FORMATTING[entry.channel]
          ),
        }));
        const peer = deps.peer && canUsePeer && (!channel || channel === PEER_OUTBOUND_CHANNEL) && transport !== 'official'
          ? await deps.peer.list(query)
          : null;
        return {
          ok: true, ...res,
          targets: [...res.targets, ...(peer?.targets ?? [])],
          channels: [...channels, ...(peer ? [peer.channel] : [])],
        };
      }, false),
  );

  registerTool(
    'send_message',
    {
      description: adapter ? SEND_DESCRIPTION : PEER_SEND_DESCRIPTION,
      inputSchema: adapter ? IM_SEND_MESSAGE_SCHEMA : PEER_SEND_SCHEMA,
    },
    ({ target_id, text, thread_id, reply_to_message_id, silent, format, idempotency_key }: z.infer<typeof IM_SEND_MESSAGE_SCHEMA>) =>
      runAuthorized(async (ctx, assertCurrent) => {
        const trimmed = text.trim();
        if (!trimmed) {
          throw new ImOutboundError('INVALID_ARGS', '消息内容不能为空。');
        }
        if (isPeerTargetId(target_id)) {
          if (!deps.peer || !availability().peer || !ctx.sessionId) throw new ImOutboundError('CHANNEL_UNAVAILABLE', '当前任务无法使用收件箱。');
          return deps.peer.send({
            targetId: target_id, text: trimmed, sessionId: ctx.sessionId, idempotencyKey: idempotency_key?.trim(),
          }, assertCurrent);
        }
        if (!adapter || !availability().im) throw new ImOutboundError('INVALID_TARGET_ID', '请使用收件箱返回的收件人标识。');
        const target = requireTarget(target_id);
        const effectiveThreadId = thread_id?.trim() || target.threadId;
        return adapter.sendMessage(
          target,
          {
            text: format === 'plain' ? text : trimmed,
            threadId: effectiveThreadId,
            ...(reply_to_message_id?.trim() ? { replyToMessageId: reply_to_message_id.trim() } : {}),
            ...(silent !== undefined ? { silent } : {}),
            ...(format ? { format } : {}),
            idempotencyKey: idempotency_key?.trim() || randomUUID(),
          },
          assertCurrent,
        );
      }, false),
  );

  if (!adapter) return server;

  registerTool(
    'send_file',
    {
      description: '向指定会话发送已授权的本地文件，大小限制见 list_targets。不支持远程主机路径。',
      inputSchema: IM_SEND_FILE_SCHEMA,
    },
    ({ target_id, path: rawPath, display_name, caption, thread_id, reply_to_message_id, as_document, silent, idempotency_key }) =>
      runAuthorized(async (ctx, assertCurrent) => {
        const target = requireTarget(target_id);
        if (ctx.remoteHostId) {
          throw new ImOutboundError('FILE_HOST_UNAVAILABLE', 'Sending files from a remote SSH host is not supported.');
        }
        if (!path.isAbsolute(rawPath)) {
          throw new ImOutboundError('FILE_PATH_NOT_ABSOLUTE', 'File path must be absolute.');
        }

        const rejectFileError = (error: unknown): never => {
          assertCurrent();
          const code = (error as NodeJS.ErrnoException | null)?.code;
          if (code === 'ENOENT' || code === 'ENOTDIR') {
            throw new ImOutboundError('FILE_NOT_FOUND', 'Target file does not exist.');
          }
          if (code === 'EACCES' || code === 'EPERM') {
            throw new ImOutboundError('FILE_ACCESS_DENIED', 'Permission denied reading file.');
          }
          throw new ImOutboundError('FILE_READ_FAILED', 'Failed to read local file.');
        };

        const realFile = await fs.realpath(rawPath).catch(rejectFileError);
        assertCurrent();
        const root = ctx.workingDir ? await fs.realpath(ctx.workingDir).catch(rejectFileError) : null;
        assertCurrent();
        const relative = root ? path.relative(root, realFile) : '..';
        const outside = relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
        if (outside && !(await authorizeFile(ctx, realFile))) {
          throw new ImOutboundError('FILE_ACCESS_DENIED', 'File path is outside the authorized task directories.');
        }
        assertCurrent();

        const maxBytes = target.channel === 'slack' && target.transport !== 'official'
          ? MAX_FILE_BYTES_DEFAULT : maxFileBytesFor(target.channel);
        const displayLimit = maxBytes === ATTACHMENT_LIMITS.slack ? '1 GB' : (maxBytes / (1024 * 1024)) + ' MiB';
        const sizeError = target.channel === 'discord'
          ? 'Send a non-empty file below the destination limit. The whole Discord request must fit within 25 MiB.'
          : `File must be a non-empty regular file up to ${displayLimit}.`;
        const maxBytesBig = BigInt(maxBytes);
        const stat = await fs.stat(realFile, { bigint: true }).catch(rejectFileError);
        assertCurrent();
        if (!stat.isFile() || stat.size <= 0n || stat.size > maxBytesBig) {
          throw new ImOutboundError(
            'FILE_EMPTY_OR_TOO_LARGE',
            sizeError,
          );
        }

        const handle = await fs
          .open(realFile, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
          .catch(rejectFileError);
        const fileName = sanitizeDisplayName(display_name ?? path.basename(realFile));
        const mimeType = inferMimeType(fileName);
        const effectiveThreadId = thread_id?.trim() || target.threadId;

        const send = (bytes: Buffer, slackStream?: SlackFileStream) => adapter.sendFile(
          target,
          {
            bytes, ...(slackStream ? { slackStream } : {}),
            fileName,
            mimeType,
            ...(caption?.trim() ? { caption: caption.trim() } : {}),
            threadId: effectiveThreadId,
            ...(reply_to_message_id?.trim() ? { replyToMessageId: reply_to_message_id.trim() } : {}),
            ...(as_document !== undefined ? { asDocument: as_document } : {}),
            ...(silent !== undefined ? { silent } : {}),
            idempotencyKey: idempotency_key?.trim() || randomUUID(),
          },
          assertCurrent,
        );
        let bytes: Buffer;
        let sendingStream = false;
        try {
          const opened = await handle.stat({ bigint: true });
          assertCurrent();
          if (
            !opened.isFile() ||
            opened.dev !== stat.dev ||
            opened.ino !== stat.ino ||
            (await fs.realpath(realFile)) !== realFile
          ) {
            throw new ImOutboundError('FILE_ACCESS_DENIED', 'File changed during preflight verification.');
          }
          if (opened.size <= 0n || opened.size > maxBytesBig) {
            throw new ImOutboundError(
              'FILE_EMPTY_OR_TOO_LARGE',
              sizeError,
            );
          }
          if (target.channel === 'slack' && target.transport === 'official' && opened.size > BigInt(MAX_FILE_BYTES_DEFAULT)) {
            const stream = await slackFileStream(handle, Number(opened.size), assertCurrent);
            assertCurrent();
            sendingStream = true;
            return await send(Buffer.alloc(0), stream);
          }
          bytes = Buffer.alloc(Number(opened.size));
          let offset = 0;
          while (offset < bytes.length) {
            const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
            assertCurrent();
            if (!bytesRead) {
              throw new ImOutboundError('FILE_READ_FAILED', 'Unexpected EOF while reading file.');
            }
            offset += bytesRead;
          }
        } catch (error) {
          assertCurrent();
          if (error instanceof ImOutboundError) throw error;
          if (sendingStream) throw new ImOutboundError('DELIVERY_UNKNOWN', 'Check Slack before resending this file.');
          rejectFileError(error);
        } finally {
          await handle.close().catch(() => undefined);
        }
        assertCurrent();

        return send(bytes!);
      }),
  );

  registerTool(
    'edit_message',
    {
      description: '编辑 BOT 已发送的消息，需支持 capabilities.editMessage。',
      inputSchema: IM_EDIT_MESSAGE_SCHEMA,
    },
    ({ target_id, message_id, text, format }) =>
      runAuthorized(async (_ctx, assertCurrent) => {
        const target = requireTarget(target_id);
        const trimmedMsgId = message_id.trim();
        const trimmedText = text.trim();
        if (!trimmedMsgId || !trimmedText) {
          throw new ImOutboundError('INVALID_ARGS', 'message_id and 消息内容不能为空。');
        }
        return adapter.editMessage(
          target,
          {
            messageId: trimmedMsgId,
            text: format === 'plain' ? text : trimmedText,
            ...(format ? { format } : {}),
          },
          assertCurrent,
        );
      }),
  );

  registerTool(
    'delete_message',
    {
      description: '撤回或删除 BOT 发送的消息，每次最多 20 条，需支持 capabilities.deleteMessage。',
      inputSchema: IM_DELETE_MESSAGE_SCHEMA,
      annotations: { destructiveHint: true },
    },
    ({ target_id, message_id, message_ids }) =>
      runAuthorized(async (_ctx, assertCurrent) => {
        const target = requireTarget(target_id);
        const rawList = [
          ...(message_id ? [message_id] : []),
          ...(message_ids ?? []),
        ];
        const uniqueIds: string[] = [];
        const seen = new Set<string>();
        for (const item of rawList) {
          const trimmed = item.trim();
          if (!trimmed || seen.has(trimmed)) continue;
          seen.add(trimmed);
          uniqueIds.push(trimmed);
        }
        if (uniqueIds.length === 0) {
          throw new ImOutboundError('INVALID_ARGS', 'Provide message_id or non-empty message_ids.');
        }
        if (uniqueIds.length > MAX_DELETE_BATCH) {
          throw new ImOutboundError('INVALID_ARGS', `At most ${MAX_DELETE_BATCH} message_ids can be deleted per call.`);
        }
        return adapter.deleteMessage(target, { messageIds: uniqueIds }, assertCurrent);
      }),
  );

  registerTool(
    'set_reaction',
    {
      description: '添加或移除表情回应。飞书使用大写标识（如 THUMBSUP），Telegram 和 Discord 使用 Unicode 表情，Slack 使用不带冒号的短码。',
      inputSchema: IM_SET_REACTION_SCHEMA,
    },
    ({ target_id, message_id, emoji, remove, reaction_id }) =>
      runAuthorized(async (_ctx, assertCurrent) => {
        const target = requireTarget(target_id);
        const trimmedMsgId = message_id.trim();
        const trimmedEmoji = emoji?.trim();
        const trimmedReactionId = reaction_id?.trim();
        if (!trimmedMsgId) {
          throw new ImOutboundError('INVALID_ARGS', 'message_id must be non-empty.');
        }
        if (remove !== true && !trimmedEmoji) {
          throw new ImOutboundError('INVALID_ARGS', 'emoji is required when adding a reaction.');
        }
        return adapter.setReaction(
          target,
          {
            messageId: trimmedMsgId,
            ...(trimmedEmoji ? { emoji: trimmedEmoji } : {}),
            ...(remove !== undefined ? { remove } : {}),
            ...(trimmedReactionId ? { reactionId: trimmedReactionId } : {}),
          },
          assertCurrent,
        );
      }),
  );

  registerTool(
    'pin_message',
    {
      description: '置顶或取消置顶消息，群聊中可能需要管理员权限。',
      inputSchema: IM_PIN_MESSAGE_SCHEMA,
    },
    ({ target_id, message_id, unpin, silent }) =>
      runAuthorized(async (_ctx, assertCurrent) => {
        const target = requireTarget(target_id);
        const trimmedMsgId = message_id.trim();
        if (!trimmedMsgId) {
          throw new ImOutboundError('INVALID_ARGS', 'message_id must be non-empty.');
        }
        return adapter.pinMessage(
          target,
          {
            messageId: trimmedMsgId,
            ...(unpin !== undefined ? { unpin } : {}),
            ...(silent !== undefined ? { silent } : {}),
          },
          assertCurrent,
        );
      }),
  );

  registerTool(
    'read_messages',
    {
      description: '读取最近的消息，需支持 capabilities.readMessages。Telegram 仅读取本地记录的群消息。',
      inputSchema: IM_READ_MESSAGES_SCHEMA,
      annotations: { readOnlyHint: true, destructiveHint: false },
    },
    ({ target_id, thread_id, limit, cursor }) =>
      runAuthorized(async (_ctx, assertCurrent) => {
        const target = requireTarget(target_id);
        const effectiveThreadId = thread_id?.trim() || target.threadId;
        return adapter.readMessages(
          target,
          {
            threadId: effectiveThreadId,
            limit: limit ?? 20,
            ...(cursor?.trim() ? { cursor: cursor.trim() } : {}),
          },
          assertCurrent,
        );
      }),
  );

  registerTool(
    'send_poll',
    {
      description: '在支持 capabilities.sendPoll 的会话中发起投票。',
      inputSchema: IM_SEND_POLL_SCHEMA,
    },
    ({
      target_id,
      question,
      options,
      allows_multiple_answers,
      is_anonymous,
      duration_hours,
      thread_id,
      reply_to_message_id,
      silent,
      idempotency_key,
    }) =>
      runAuthorized(async (_ctx, assertCurrent) => {
        const target = requireTarget(target_id);
        const trimmedQuestion = question.trim();
        const cleanedOptions = options.map((opt) => opt.trim()).filter(Boolean);
        if (!trimmedQuestion || cleanedOptions.length < 2) {
          throw new ImOutboundError('INVALID_ARGS', 'Poll requires a non-empty question and at least 2 non-empty options.');
        }
        const effectiveThreadId = thread_id?.trim() || target.threadId;
        return adapter.sendPoll(
          target,
          {
            question: trimmedQuestion,
            options: cleanedOptions,
            ...(allows_multiple_answers !== undefined ? { allowsMultipleAnswers: allows_multiple_answers } : {}),
            ...(is_anonymous !== undefined ? { isAnonymous: is_anonymous } : {}),
            ...(duration_hours !== undefined ? { durationHours: duration_hours } : {}),
            ...(reply_to_message_id?.trim() ? { replyToMessageId: reply_to_message_id.trim() } : {}),
            ...(silent !== undefined ? { silent } : {}),
            threadId: effectiveThreadId,
            idempotencyKey: idempotency_key?.trim() || randomUUID(),
          },
          assertCurrent,
        );
      }),
  );

  return server;
}

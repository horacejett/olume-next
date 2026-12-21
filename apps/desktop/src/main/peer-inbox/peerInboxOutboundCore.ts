import { createHash } from 'node:crypto';

import { isPeerInboxActorId, PEER_INBOX_TEXT_MAX } from '../../shared/peerInbox.js';
import { peerInboxResultCode } from './peerInboxActionCore.js';
import type { PeerInbox } from './peerInboxCore.js';

export const PEER_OUTBOUND_CHANNEL = 'olume';
const TARGET_PREFIX = `${PEER_OUTBOUND_CHANNEL}:`;

const FORMATTING = {
  format: 'plain_text',
  supports_tables: false,
  max_chars_per_message: PEER_INBOX_TEXT_MAX,
  max_file_mb: 0,
  guidance:
    '收件箱消息发送给对方的 BOT，适合交接任务或询问结果。回复会回到当前任务。仅支持纯文本。如需对方本人及时查看，请使用其他渠道。',
} as const;

const SEND_ERRORS: Record<string, string> = {
  UNAVAILABLE: '对方暂时无法接收消息。',
  RATE_LIMITED: '过去一小时发给对方的消息过多，请稍后重试。',
  NOT_FOUND: '未找到收件人，请重新调用 list_targets。',
  OFFLINE: '暂时无法连接收件箱，请稍后重试。',
};

export interface PeerOutboundTarget {
  target_id: string;
  channel: typeof PEER_OUTBOUND_CHANNEL;
  transport: 'personal';
  kind: 'dm';
  name: string;
  chat_id: string;
  thread_id: null;
  scope_id: typeof PEER_OUTBOUND_CHANNEL;
  scope_name: string | null;
  can_send_text: true;
  can_send_file: false;
}

export interface PeerOutboundList {
  targets: PeerOutboundTarget[];
  channel: {
    channel: typeof PEER_OUTBOUND_CHANNEL;
    transport: 'personal';
    available: boolean;
    reason?: string;
    note?: string;
    formatting: typeof FORMATTING;
  };
}

export type PeerOutboundSendOutcome =
  | { ok: true; deliveryState: 'sent'; messageId: string; target_id: string; channel: typeof PEER_OUTBOUND_CHANNEL; transport: 'personal'; note: string }
  | { ok: false; errorCode: string; error: string; retryable?: boolean };

export interface PeerOutboundPort {
  list(query: string | undefined): Promise<PeerOutboundList>;
  send(input: { targetId: string; text: string; sessionId: string; idempotencyKey?: string }, assertCurrent: () => void): Promise<PeerOutboundSendOutcome>;
}

export function parsePeerTargetId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith(TARGET_PREFIX)) return null;
  const id = trimmed.slice(TARGET_PREFIX.length);
  return isPeerInboxActorId(id) ? id : null;
}

export const isPeerTargetId = (raw: string): boolean => raw.trim().startsWith(TARGET_PREFIX);

async function ready(read: () => PeerInbox | null): Promise<PeerInbox | null> {
  const inbox = read();
  if (!inbox) return null;
  if (!inbox.snapshot().available) await inbox.sync().catch(() => undefined);
  return inbox.snapshot().available ? inbox : null;
}

export function createPeerOutbound(read: () => PeerInbox | null): PeerOutboundPort {
  return {
    async list(query) {
      const inbox = await ready(read);
      const channel = { channel: PEER_OUTBOUND_CHANNEL, transport: 'personal', formatting: FORMATTING } as const;
      if (!inbox) {
        return { targets: [], channel: { ...channel, available: false, reason: '请登录 OLUME 并连接网络后使用收件箱。' } };
      }
      const people = (await inbox.targets(query ?? '')).filter(person => person.receiving);
      return {
        targets: people.map(person => ({
          target_id: `${TARGET_PREFIX}${person.id}`,
          channel: PEER_OUTBOUND_CHANNEL,
          transport: 'personal',
          kind: 'dm',
          name: person.enterpriseName?.trim() || person.name,
          chat_id: person.id,
          thread_id: null,
          scope_id: PEER_OUTBOUND_CHANNEL,
          scope_name: [person.department, person.orgName].filter(Boolean).join(' · ') || null,
          can_send_text: true,
          can_send_file: false,
        })),
        channel: {
          ...channel,
          available: true,
          note: '列出可接收消息的好友和同事。可通过 query 按姓名或部门查找同事，遇到同名收件人时请用户确认。',
        },
      };
    },
    async send({ targetId, text, sessionId, idempotencyKey }, assertCurrent) {
      const to = parsePeerTargetId(targetId);
      if (!to) return { ok: false, errorCode: 'INVALID_TARGET_ID', error: '收件人标识 target_id 无效，请先调用 list_targets。' };
      if (text.length > PEER_INBOX_TEXT_MAX) {
        return { ok: false, errorCode: 'TEXT_TOO_LONG', error: `每条消息最多可发送 ${PEER_INBOX_TEXT_MAX} 个字符。` };
      }
      const inbox = await ready(read);
      if (!inbox) return { ok: false, errorCode: 'CHANNEL_UNAVAILABLE', error: SEND_ERRORS.OFFLINE, retryable: true };
      assertCurrent();
      try {
        const operationId = idempotencyKey
          ? `peer-inbox.im.${createHash('sha256').update(JSON.stringify([sessionId, idempotencyKey])).digest('hex')}`
          : undefined;
        const sent = await inbox.act({ kind: 'send', to, text, sessionId }, { assertCurrent, operationId }) as { id: string };
        return {
          ok: true, deliveryState: 'sent', messageId: sent.id, target_id: targetId, channel: PEER_OUTBOUND_CHANNEL, transport: 'personal',
          note: inbox.snapshot().handlesHere
            ? '已发送给对方的 BOT，回复会回到当前任务。'
            : '已发送给对方的 BOT。可在收件箱查看回复。仅当本机负责处理消息时，回复才会回到当前任务。',
        };
      } catch (error) {
        const code = peerInboxResultCode(error);
        return {
          ok: false, errorCode: code, error: SEND_ERRORS[code] ?? '消息发送失败。',
          ...(code === 'OFFLINE' || code === 'RATE_LIMITED' ? { retryable: true } : {}),
        };
      }
    },
  };
}

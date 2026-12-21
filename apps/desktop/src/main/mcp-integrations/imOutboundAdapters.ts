import { createHash } from 'node:crypto';

import {
  IM_OUTBOUND_TOOL_DELETE_MESSAGE,
  IM_OUTBOUND_TOOL_EDIT_MESSAGE,
  IM_OUTBOUND_TOOL_LIST_TARGETS,
  IM_OUTBOUND_TOOL_PIN_MESSAGE,
  IM_OUTBOUND_TOOL_READ_MESSAGES,
  IM_OUTBOUND_TOOL_SEND_FILE,
  IM_OUTBOUND_TOOL_SEND_MESSAGE,
  IM_OUTBOUND_TOOL_SEND_POLL,
  IM_OUTBOUND_TOOL_SET_REACTION,
  type ImOutboundDeleteResult,
  type ImOutboundEditResult,
  type ImOutboundListTargetsResult,
  type ImOutboundPinResult,
  type ImOutboundPollResult,
  type ImOutboundReactionResult,
  type ImOutboundReadMessagesResult,
  type ImOutboundSendResult,
} from '@cindy/slack-hook-protocol';

import {
  getImOutboundBridge,
  type OfficialImProvider,
  type OfficialLocalGroupMessage,
} from '../hook-control/imOutboundBridge.js';
import { getSlackToolBridge } from '../hook-control/slackToolBridge.js';
import {
  encodeImTargetId,
  IM_CHANNEL_FORMATTING,
  officialChannelFormatting,
  type ImOutboundAdapter,
  type ImOutboundChannel,
  type ImOutboundChannelStatus,
  type ImOutboundDeleteOutcome,
  type ImOutboundEditOutcome,
  type ImOutboundListResult,
  type ImOutboundPinOutcome,
  type ImOutboundPollOutcome,
  type ImOutboundReactionOutcome,
  type ImOutboundReadMessageItem,
  type ImOutboundReadMessagesOutcome,
  type ImOutboundSendOutcome,
  type ImOutboundTargetCapabilities,
  type ImOutboundTargetEntry,
  type ImOutboundTransport,
  type ParsedImTargetId,
} from './imOutboundMcpServer.js';
import { createSlackImOutboundHelper } from './imOutboundSlackAdapter.js';

const OFFICIAL_PROVIDERS: readonly OfficialImProvider[] = ['telegram', 'feishu', 'discord'];

const PERSONAL_UNAVAILABLE = { ok: false, errorCode: 'UNSUPPORTED', error: '当前通道尚不支持主动发送。' } as const;

export function hasOfficialImOutbound(): boolean {
  const available = getImOutboundBridge()?.availability();
  const slack = getSlackToolBridge()?.availability();
  return OFFICIAL_PROVIDERS.some(provider => {
    const lane = available?.[provider];
    return lane?.connected && lane.bound && lane.serverSupportsOutbound;
  }) || Boolean(slack?.connected && slack.bound && slack.serverSupportsTools);
}

const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;
const IDEMPOTENCY_MAX_ENTRIES = 1024;

export function hashPayload(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export class PersonalIdempotencyCache {
  private readonly settled = new Map<string, { fingerprint: string; expiresAt: number; outcome: unknown }>();
  private readonly inflight = new Map<string, { fingerprint: string; promise: Promise<unknown> }>();

  constructor(
    private readonly ttlMs = IDEMPOTENCY_TTL_MS,
    private readonly maxEntries = IDEMPOTENCY_MAX_ENTRIES,
  ) {}

  private prune(now: number): void {
    for (const [key, entry] of this.settled) {
      if (entry.expiresAt <= now) this.settled.delete(key);
    }
    while (this.settled.size > this.maxEntries) {
      const oldest = this.settled.keys().next().value;
      if (oldest === undefined) break;
      this.settled.delete(oldest);
    }
  }

  async run<T extends { ok: boolean }>(
    key: string,
    fingerprint: string,
    work: () => Promise<T>,
  ): Promise<T | { ok: false; errorCode: 'IDEMPOTENCY_CONFLICT'; error: string }> {
    const now = Date.now();
    this.prune(now);

    const cached = this.settled.get(key);
    if (cached && cached.expiresAt > now) {
      if (cached.fingerprint !== fingerprint) {
        return {
          ok: false,
          errorCode: 'IDEMPOTENCY_CONFLICT',
          error: 'idempotency_key was already used with different request parameters.',
        };
      }
      return cached.outcome as T;
    }

    const pending = this.inflight.get(key);
    if (pending) {
      if (pending.fingerprint !== fingerprint) {
        return {
          ok: false,
          errorCode: 'IDEMPOTENCY_CONFLICT',
          error: 'idempotency_key is already in flight with different request parameters.',
        };
      }
      return (await pending.promise) as T;
    }

    const promise = work();
    this.inflight.set(key, { fingerprint, promise });
    try {
      const outcome = await promise;
      if (outcome.ok || ('errorCode' in outcome && ['DELIVERY_UNKNOWN', 'CALLER_CHANGED'].includes(String(outcome.errorCode)))) {
        this.settled.set(key, { fingerprint, expiresAt: Date.now() + this.ttlMs, outcome });
        this.prune(Date.now());
      }
      return outcome;
    } finally {
      if (this.inflight.get(key)?.promise === promise) {
        this.inflight.delete(key);
      }
    }
  }
}

function matchesQuery(entry: ImOutboundTargetEntry, query: string | undefined): boolean {
  const q = query?.trim().toLowerCase();
  if (!q) return true;
  const kindHints =
    entry.kind === 'dm'
      ? 'dm direct private 私聊'
      : entry.kind === 'channel'
        ? 'channel server 频道 群'
        : 'group 群';
  const transportHints = entry.transport === 'official' ? 'official 官方' : 'personal 个人';
  const hay = [
    entry.name ?? '',
    entry.chat_id,
    entry.thread_id ?? '',
    entry.channel,
    entry.scope_name ?? '',
    kindHints,
    transportHints,
  ]
    .join(' ')
    .toLowerCase();
  return hay.includes(q);
}

export function shouldInclude(
  channel: ImOutboundChannel,
  transport: ImOutboundTransport,
  filter: { channel?: ImOutboundChannel; transport?: ImOutboundTransport },
): boolean {
  if (filter.channel && filter.channel !== channel) return false;
  if (filter.transport && filter.transport !== transport) return false;
  return true;
}

export function makeTargetEntry(
  spec: ParsedImTargetId,
  meta: {
    name: string | null;
    scopeName: string | null;
    capabilities: ImOutboundTargetCapabilities;
  },
): ImOutboundTargetEntry {
  return {
    target_id: encodeImTargetId(spec),
    channel: spec.channel,
    transport: spec.transport,
    kind: spec.kind,
    name: meta.name,
    chat_id: spec.chatId,
    thread_id: spec.threadId,
    scope_id: spec.scopeId,
    scope_name: meta.scopeName,
    can_send_text: meta.capabilities.sendText,
    can_send_file: meta.capabilities.sendFile,
    capabilities: meta.capabilities,
  };
}

export function mapLocalGroupMessages(rows: readonly OfficialLocalGroupMessage[]): ImOutboundReadMessageItem[] {
  return rows.map((row) => ({
    messageId: row.messageId,
    senderId: null,
    senderName: row.author || null,
    isBot: row.isBot,
    text: row.text,
    createdAt: row.sentAt || null,
    ...(row.threadId ? { threadId: row.threadId } : {}),
    ...(row.fileNames.length > 0
      ? { attachments: row.fileNames.map((name) => ({ name })) }
      : {}),
  }));
}

function defaultOfficialCapabilities(
  provider: OfficialImProvider,
  kind: 'dm' | 'group' | 'channel',
  canSendText: boolean,
  canSendFile: boolean,
  serverSupportsV2: boolean,
): ImOutboundTargetCapabilities {
  if (!serverSupportsV2) {
    return {
      sendText: canSendText,
      sendFile: canSendFile,
      editMessage: false,
      deleteMessage: false,
      replyMessage: false,
      reactions: false,
      pinMessage: false,
      readMessages: provider === 'telegram' && kind === 'group',
      sendPoll: false,
    };
  }
  if (provider === 'telegram') {
    return {
      sendText: canSendText,
      sendFile: canSendFile,
      editMessage: true,
      deleteMessage: true,
      replyMessage: true,
      reactions: true,
      pinMessage: true,
      readMessages: kind === 'group',
      sendPoll: true,
    };
  }
  if (provider === 'feishu') {
    return {
      sendText: canSendText,
      sendFile: canSendFile,
      editMessage: true,
      deleteMessage: true,
      replyMessage: true,
      reactions: true,
      pinMessage: true,
      readMessages: true,
      sendPoll: false,
    };
  }
  return {
    sendText: canSendText,
    sendFile: canSendFile,
    editMessage: true,
    deleteMessage: true,
    replyMessage: true,
    reactions: true,
    pinMessage: true,
    readMessages: true,
    sendPoll: true,
  };
}

export type PersonalImAdapter = ImOutboundAdapter;

export function createDesktopImOutboundAdapter(
  outboundFetch: typeof fetch,
  personal?: PersonalImAdapter,
): ImOutboundAdapter {
  const idempotency = new PersonalIdempotencyCache();
  const slackHelper = createSlackImOutboundHelper({ getBridge: () => getSlackToolBridge(), outboundFetch });
  async function listOfficialProvider(
    provider: OfficialImProvider,
    targets: ImOutboundTargetEntry[],
    channels: ImOutboundChannelStatus[],
    filter: { query?: string; refresh?: boolean },
    explicitFilter: boolean,
  ): Promise<void> {
    const bridge = getImOutboundBridge();
    const avail = bridge?.availability()[provider];
    const formatting = officialChannelFormatting(provider, avail?.serverSupportsAttachmentUpload);
    if (!bridge || !avail) {
      if (explicitFilter) {
        channels.push({ channel: provider, transport: 'official', available: false, reason: 'not_initialized', formatting });
      }
      return;
    }

    if (!avail.enabled) {
      if (explicitFilter) {
        channels.push({ channel: provider, transport: 'official', available: false, reason: 'not_enabled', formatting });
      }
      return;
    }
    if (!avail.connected) {
      channels.push({ channel: provider, transport: 'official', available: false, reason: 'not_connected', formatting });
      return;
    }
    if (!avail.bound) {
      channels.push({ channel: provider, transport: 'official', available: false, reason: 'not_bound', formatting });
      return;
    }
    if (!avail.serverSupportsOutbound) {
      channels.push({
        channel: provider,
        transport: 'official',
        available: false,
        reason: 'server_too_old',
        formatting,
        note: `Official ${provider} server does not yet advertise im-outbound-v1.`,
      });
      return;
    }

    const bindingIds = provider === 'feishu' ? avail.bindings.map(binding => binding.bindingId) : [undefined];
    const rawTargets: ImOutboundListTargetsResult['targets'] = [];
    const notes = new Set<string>();
    let succeeded = false;
    let incomplete = false;
    let unavailableReason = 'not_bound';
    for (const bindingId of bindingIds) {
      const res = await bridge.callTool(provider, IM_OUTBOUND_TOOL_LIST_TARGETS, {
        ...(bindingId ? { bindingId } : {}),
        ...(filter.query ? { query: filter.query } : {}),
        ...(filter.refresh ? { refresh: true } : {}),
      });
      if (!res.ok) {
        incomplete = true;
        unavailableReason = res.error.code.toLowerCase();
        notes.add(res.error.message);
        continue;
      }
      succeeded = true;
      const page = (res.result ?? {}) as ImOutboundListTargetsResult;
      if (Array.isArray(page.targets)) rawTargets.push(...page.targets.filter(item => !bindingId || item.bindingId === bindingId));
      incomplete ||= Boolean(page.incomplete);
      if (page.note) notes.add(page.note);
    }
    const note = [...notes].join(' ');
    if (!succeeded) {
      channels.push({ channel: provider, transport: 'official', available: false, reason: unavailableReason,
        formatting, ...(note ? { note } : {}) });
      return;
    }

    const v2 = avail.serverSupportsOutboundV2;

    const localTgNames = new Map<string, string>();
    if (provider === 'telegram' && avail.bindings[0]) {
      try {
        const localGroups = await bridge.listOfficialTelegramLocalGroups(avail.bindings[0].principalId);
        for (const row of localGroups) {
          if (row.chatName?.trim()) localTgNames.set(row.chatId, row.chatName.trim());
        }
      } catch {
        // 本地群名称不可用时沿用服务端提供的收件人。
      }
    }

    const seen = new Set<string>();
    for (const item of rawTargets) {
      if (!avail.bindings.some(binding => binding.bindingId === item.bindingId)) continue;
      const spec: ParsedImTargetId = {
        transport: 'official',
        channel: provider,
        scopeId: item.bindingId,
        kind: item.kind,
        chatId: item.chatId,
        threadId: item.threadId ?? null,
      };
      const baseCaps =
        v2 && item.capabilities
          ? {
              ...item.capabilities,
              ...(provider === 'telegram' && item.kind === 'group' ? { readMessages: true } : {}),
            }
          : defaultOfficialCapabilities(provider, item.kind, item.canSendText, item.canSendFile, v2);
      const entry = makeTargetEntry(spec, {
        name: item.name ?? localTgNames.get(item.chatId) ?? null,
        scopeName: item.scopeName ?? null,
        capabilities: baseCaps,
      });
      if (!seen.has(entry.target_id)) {
        seen.add(entry.target_id);
        targets.push(entry);
      }
    }

    if (provider === 'telegram' && avail.bindings[0]) {
      const binding = avail.bindings[0];
      for (const [chatId, chatName] of localTgNames) {
        if (!chatId.startsWith('-')) continue;
        const spec: ParsedImTargetId = {
          transport: 'official',
          channel: 'telegram',
          scopeId: binding.bindingId,
          kind: 'group',
          chatId,
          threadId: null,
        };
        const entry = makeTargetEntry(spec, {
          name: chatName,
          scopeName: binding.scopeName,
          capabilities: defaultOfficialCapabilities('telegram', 'group', true, true, v2),
        });
        if (!seen.has(entry.target_id)) {
          seen.add(entry.target_id);
          targets.push(entry);
        }
      }
    }

    channels.push({
      channel: provider,
      transport: 'official',
      available: true,
      formatting,
      ...(incomplete ? { incomplete: true } : {}),
      ...(note
        ? { note }
        : !v2
          ? { note: `Official ${provider} server supports im-outbound-v1 only; edit/delete/react/pin/poll require server upgrade to im-outbound-v2.` }
          : {}),
    });
  }

  function listOfficialWecom(channels: ImOutboundChannelStatus[], explicitFilter: boolean): void {
    const avail = getImOutboundBridge()?.availability().wecom;
    if (!avail?.enabled && !explicitFilter) return;
    channels.push({
      channel: 'wecom',
      transport: 'official',
      available: false,
      reason: 'unsupported',
      formatting: IM_CHANNEL_FORMATTING.wecom,
      note: 'The official WeCom organization bot does not support proactive outbound messages yet; replies to the current WeCom conversation are delivered automatically.',
    });
  }

  async function callOfficialToolRaw(
    target: ParsedImTargetId,
    tool: string,
    args: Record<string, unknown>,
    assertCurrent: () => void,
    requireV2ForOptions = false,
  ): Promise<{ ok: true; result: unknown } | { ok: false; errorCode: string; error: string; retryable?: boolean }> {
    if (target.channel !== 'telegram' && target.channel !== 'feishu' && target.channel !== 'discord') {
      return {
        ok: false,
        errorCode: 'UNSUPPORTED',
        error: `Official outbound is not supported for channel: ${target.channel}.`,
      };
    }
    const bridge = getImOutboundBridge();
    if (!bridge) {
      return {
        ok: false,
        errorCode: 'HOOK_NOT_CONNECTED',
        error: 'Official IM bridge is not initialized.',
      };
    }
    const avail = bridge.availability()[target.channel];
    if (
      requireV2ForOptions &&
      avail.connected &&
      avail.bound &&
      avail.serverSupportsOutbound &&
      !avail.serverSupportsOutboundV2
    ) {
      return {
        ok: false,
        errorCode: 'SERVER_TOO_OLD',
        error: `Official ${target.channel} server does not yet support im-outbound-v2 options (reply/silent/format/as_document).`,
      };
    }
    assertCurrent();
    if (!avail.bindings.some(binding => binding.bindingId === target.scopeId)) {
      return { ok: false, errorCode: 'NOT_BOUND', error: '当前通道绑定已失效。' };
    }
    const res = await bridge.callTool(target.channel, tool, args);
    assertCurrent();
    if (!res.ok) {
      return {
        ok: false,
        errorCode: res.error.code,
        error: res.error.message,
        retryable: res.error.code === 'RATE_LIMITED',
      };
    }
    return { ok: true, result: res.result };
  }

  async function sendOfficial(
    target: ParsedImTargetId,
    tool: typeof IM_OUTBOUND_TOOL_SEND_MESSAGE | typeof IM_OUTBOUND_TOOL_SEND_FILE,
    args: Record<string, unknown>,
    assertCurrent: () => void,
    usesV2Options: boolean,
  ): Promise<ImOutboundSendOutcome> {
    const res = await callOfficialToolRaw(target, tool, args, assertCurrent, usesV2Options);
    if (!res.ok) return res;
    const sent = res.result as ImOutboundSendResult;
    return {
      ok: true,
      deliveryState: 'sent',
      messageId: sent.messageId,
      ...(sent.messageIds ? { messageIds: sent.messageIds } : {}),
      target_id: encodeImTargetId(target),
      channel: target.channel,
      transport: 'official',
      ...(sent.attributed !== undefined ? { attributed: sent.attributed } : {}),
      ...(sent.renderedMode ? { renderedMode: sent.renderedMode } : {}),
    };
  }

  return {
    async listTargets(filter, assertCurrent): Promise<ImOutboundListResult> {
      const targets: ImOutboundTargetEntry[] = [];
      const channels: ImOutboundChannelStatus[] = [];
      const explicitFilter = Boolean(filter.channel || filter.transport);

      const jobs: Array<Promise<void>> = [];
      if (personal && filter.transport !== 'official') {
        jobs.push(personal.listTargets(filter, assertCurrent).then(result => {
          targets.push(...result.targets);
          channels.push(...result.channels);
        }));
      }
      for (const provider of OFFICIAL_PROVIDERS) {
        if (!shouldInclude(provider, 'official', filter)) continue;
        jobs.push(listOfficialProvider(provider, targets, channels, filter, explicitFilter));
      }
      if (shouldInclude('wecom', 'official', filter)) listOfficialWecom(channels, explicitFilter);
      if (shouldInclude('slack', 'official', filter)) {
        jobs.push(slackHelper.listTargets(targets, channels, filter, explicitFilter, assertCurrent));
      }

      await Promise.all(jobs);
      assertCurrent();

      const filtered = targets.filter((entry) => matchesQuery(entry, filter.query));
      return { targets: filtered, channels };
    },

    async sendMessage(target, params, assertCurrent): Promise<ImOutboundSendOutcome> {
      if (target.transport === 'official') {
        if (target.channel === 'slack') {
          const targetId = encodeImTargetId(target);
          const cacheKey = `official:slack:${target.scopeId}:send_message:${params.idempotencyKey}`;
          const fingerprint = hashPayload({
            targetId,
            text: params.text,
            threadId: params.threadId,
            replyToMessageId: params.replyToMessageId ?? null,
          });
          return idempotency.run(cacheKey, fingerprint, () =>
            slackHelper.sendMessage(target, params, assertCurrent),
          );
        }
        const usesV2 = Boolean(params.replyToMessageId || params.silent || params.format === 'plain');
        return sendOfficial(
          target,
          IM_OUTBOUND_TOOL_SEND_MESSAGE,
          {
            bindingId: target.scopeId,
            chatId: target.chatId,
            kind: target.kind,
            ...(params.threadId ? { threadId: params.threadId } : {}),
            ...(params.replyToMessageId ? { replyToMessageId: params.replyToMessageId } : {}),
            ...(params.silent !== undefined ? { silent: params.silent } : {}),
            ...(params.format ? { format: params.format } : {}),
            text: params.text,
            idempotencyKey: params.idempotencyKey,
          },
          assertCurrent,
          usesV2,
        );
      }
      return personal?.sendMessage(target, params, assertCurrent) ?? PERSONAL_UNAVAILABLE;
    },

    async sendFile(target, params, assertCurrent): Promise<ImOutboundSendOutcome> {
      if (target.transport === 'official') {
        if (target.channel === 'slack') {
          const targetId = encodeImTargetId(target);
          const cacheKey = `official:slack:${target.scopeId}:send_file:${params.idempotencyKey}`;
          const bytesHash = params.slackStream?.digest ?? createHash('sha256').update(params.bytes).digest('hex');
          const fingerprint = hashPayload({
            targetId,
            fileName: params.fileName,
            mimeType: params.mimeType,
            caption: params.caption ?? null,
            threadId: params.threadId,
            replyToMessageId: params.replyToMessageId ?? null,
            bytesHash,
          });
          return idempotency.run(cacheKey, fingerprint, () =>
            slackHelper.sendFile(target, params, assertCurrent),
          );
        }
        const usesV2 = Boolean(params.replyToMessageId || params.asDocument || params.silent);
        return sendOfficial(
          target,
          IM_OUTBOUND_TOOL_SEND_FILE,
          {
            bindingId: target.scopeId,
            chatId: target.chatId,
            kind: target.kind,
            ...(params.threadId ? { threadId: params.threadId } : {}),
            ...(params.replyToMessageId ? { replyToMessageId: params.replyToMessageId } : {}),
            ...(params.asDocument !== undefined ? { asDocument: params.asDocument } : {}),
            ...(params.silent !== undefined ? { silent: params.silent } : {}),
            fileName: params.fileName,
            mimeType: params.mimeType,
            ...(target.channel === 'telegram' || target.channel === 'feishu' || target.channel === 'discord'
              ? { attachmentBytes: params.bytes, checkUpload: assertCurrent }
              : { dataBase64: params.bytes.toString('base64') }),
            ...(params.caption ? { caption: params.caption } : {}),
            idempotencyKey: params.idempotencyKey,
          },
          assertCurrent,
          usesV2,
        );
      }
      return personal?.sendFile(target, params, assertCurrent) ?? PERSONAL_UNAVAILABLE;
    },

    async editMessage(target, params, assertCurrent): Promise<ImOutboundEditOutcome> {
      if (target.transport === 'official') {
        if (target.channel === 'slack') {
          return slackHelper.editMessage(target, params, assertCurrent);
        }
        const res = await callOfficialToolRaw(
          target,
          IM_OUTBOUND_TOOL_EDIT_MESSAGE,
          {
            bindingId: target.scopeId,
            chatId: target.chatId,
            kind: target.kind,
            messageId: params.messageId,
            text: params.text,
            ...(params.format ? { format: params.format } : {}),
          },
          assertCurrent,
        );
        if (!res.ok) return res;
        const edited = res.result as ImOutboundEditResult;
        return {
          ok: true,
          edited: true,
          messageId: edited.messageId,
          target_id: encodeImTargetId(target),
          channel: target.channel,
          transport: 'official',
          ...(edited.renderedMode ? { renderedMode: edited.renderedMode } : {}),
        };
      }
      return personal?.editMessage(target, params, assertCurrent) ?? PERSONAL_UNAVAILABLE;
    },

    async deleteMessage(target, params, assertCurrent): Promise<ImOutboundDeleteOutcome> {
      if (target.transport === 'official') {
        if (target.channel === 'slack') {
          return slackHelper.deleteMessage(target, params, assertCurrent);
        }
        const res = await callOfficialToolRaw(
          target,
          IM_OUTBOUND_TOOL_DELETE_MESSAGE,
          {
            bindingId: target.scopeId,
            chatId: target.chatId,
            kind: target.kind,
            messageIds: params.messageIds,
          },
          assertCurrent,
        );
        if (!res.ok) return res;
        const deleted = res.result as ImOutboundDeleteResult;
        return {
          ok: true,
          deleted: true,
          deletedIds: deleted.deletedIds,
          ...(deleted.failed && deleted.failed.length > 0 ? { failed: deleted.failed } : {}),
          target_id: encodeImTargetId(target),
          channel: target.channel,
          transport: 'official',
        };
      }
      return personal?.deleteMessage(target, params, assertCurrent) ?? PERSONAL_UNAVAILABLE;
    },

    async setReaction(target, params, assertCurrent): Promise<ImOutboundReactionOutcome> {
      if (target.transport === 'official') {
        if (target.channel === 'slack') {
          return slackHelper.setReaction(target, params, assertCurrent);
        }
        const res = await callOfficialToolRaw(
          target,
          IM_OUTBOUND_TOOL_SET_REACTION,
          {
            bindingId: target.scopeId,
            chatId: target.chatId,
            kind: target.kind,
            messageId: params.messageId,
            ...(params.emoji ? { emoji: params.emoji } : {}),
            ...(params.remove !== undefined ? { remove: params.remove } : {}),
            ...(params.reactionId ? { reactionId: params.reactionId } : {}),
          },
          assertCurrent,
        );
        if (!res.ok) return res;
        const reacted = res.result as ImOutboundReactionResult;
        return {
          ok: true,
          messageId: reacted.messageId,
          emoji: reacted.emoji,
          removed: reacted.removed,
          ...(reacted.reactionId ? { reactionId: reacted.reactionId } : {}),
          target_id: encodeImTargetId(target),
          channel: target.channel,
          transport: 'official',
        };
      }
      return personal?.setReaction(target, params, assertCurrent) ?? PERSONAL_UNAVAILABLE;
    },

    async pinMessage(target, params, assertCurrent): Promise<ImOutboundPinOutcome> {
      if (target.transport === 'official') {
        if (target.channel === 'slack') {
          return slackHelper.pinMessage(target, params, assertCurrent);
        }
        const res = await callOfficialToolRaw(
          target,
          IM_OUTBOUND_TOOL_PIN_MESSAGE,
          {
            bindingId: target.scopeId,
            chatId: target.chatId,
            kind: target.kind,
            messageId: params.messageId,
            ...(params.unpin !== undefined ? { unpin: params.unpin } : {}),
            ...(params.silent !== undefined ? { silent: params.silent } : {}),
          },
          assertCurrent,
        );
        if (!res.ok) return res;
        const pinned = res.result as ImOutboundPinResult;
        return {
          ok: true,
          pinned: pinned.pinned,
          messageId: pinned.messageId,
          target_id: encodeImTargetId(target),
          channel: target.channel,
          transport: 'official',
        };
      }
      return personal?.pinMessage(target, params, assertCurrent) ?? PERSONAL_UNAVAILABLE;
    },

    async readMessages(target, params, assertCurrent): Promise<ImOutboundReadMessagesOutcome> {
      if (target.transport === 'official') {
        if (target.channel === 'slack') {
          return slackHelper.readMessages(target, params, assertCurrent);
        }
        if (target.channel === 'telegram') {
          const targetId = encodeImTargetId(target);
          if (target.kind !== 'group') {
            return {
              ok: false,
              errorCode: 'UNSUPPORTED',
              error: 'Telegram Bot API does not expose DM chat history; local cache reads are available for groups only.',
            };
          }
          const bridge = getImOutboundBridge();
          if (!bridge) {
            return { ok: false, errorCode: 'HOOK_NOT_CONNECTED', error: 'Official IM bridge is not initialized.' };
          }
          const binding = bridge
            .availability()
            .telegram.bindings.find((b) => b.bindingId === target.scopeId);
          if (!binding) {
            return { ok: false, errorCode: 'NOT_BOUND', error: 'Official Telegram binding is no longer active.' };
          }
          const rows = await bridge.readOfficialTelegramLocalMessages({
            principalId: binding.principalId,
            chatId: target.chatId,
            threadId: params.threadId,
            limit: params.limit,
          });
          assertCurrent();
          const stillBound = bridge
            .availability()
            .telegram.bindings.some(
              (b) => b.bindingId === binding.bindingId && b.principalId === binding.principalId,
            );
          if (!stillBound) {
            return { ok: false, errorCode: 'NOT_BOUND', error: 'Official Telegram binding changed while reading local history.' };
          }
          return {
            ok: true,
            messages: mapLocalGroupMessages(rows),
            source: 'local_cache',
            note: 'Telegram Bot API does not expose chat history; showing messages observed in the local group window.',
            target_id: targetId,
            channel: 'telegram',
            transport: 'official',
          };
        }
        const res = await callOfficialToolRaw(
          target,
          IM_OUTBOUND_TOOL_READ_MESSAGES,
          {
            bindingId: target.scopeId,
            chatId: target.chatId,
            kind: target.kind,
            ...(params.threadId ? { threadId: params.threadId } : {}),
            limit: params.limit,
            ...(params.cursor ? { cursor: params.cursor } : {}),
          },
          assertCurrent,
        );
        if (!res.ok) return res;
        const read = res.result as ImOutboundReadMessagesResult;
        return {
          ok: true,
          messages: read.messages,
          source: read.source,
          ...(read.nextCursor !== undefined ? { nextCursor: read.nextCursor } : {}),
          ...(read.note ? { note: read.note } : {}),
          target_id: encodeImTargetId(target),
          channel: target.channel,
          transport: 'official',
        };
      }
      return personal?.readMessages(target, params, assertCurrent) ?? PERSONAL_UNAVAILABLE;
    },

    async sendPoll(target, params, assertCurrent): Promise<ImOutboundPollOutcome> {
      if (target.transport === 'official') {
        if (target.channel === 'slack') {
          return { ok: false, errorCode: 'UNSUPPORTED', error: 'Slack does not have a native Bot poll API.' };
        }
        const res = await callOfficialToolRaw(
          target,
          IM_OUTBOUND_TOOL_SEND_POLL,
          {
            bindingId: target.scopeId,
            chatId: target.chatId,
            kind: target.kind,
            ...(params.threadId ? { threadId: params.threadId } : {}),
            question: params.question,
            options: params.options,
            ...(params.allowsMultipleAnswers !== undefined ? { allowsMultipleAnswers: params.allowsMultipleAnswers } : {}),
            ...(params.isAnonymous !== undefined ? { isAnonymous: params.isAnonymous } : {}),
            ...(params.durationHours !== undefined ? { durationHours: params.durationHours } : {}),
            ...(params.replyToMessageId ? { replyToMessageId: params.replyToMessageId } : {}),
            ...(params.silent !== undefined ? { silent: params.silent } : {}),
            idempotencyKey: params.idempotencyKey,
          },
          assertCurrent,
        );
        if (!res.ok) return res;
        const poll = res.result as ImOutboundPollResult;
        return {
          ok: true,
          deliveryState: 'sent',
          messageId: poll.messageId,
          ...(poll.pollId ? { pollId: poll.pollId } : {}),
          target_id: encodeImTargetId(target),
          channel: target.channel,
          transport: 'official',
        };
      }
      return personal?.sendPoll(target, params, assertCurrent) ?? PERSONAL_UNAVAILABLE;
    },
  };
}

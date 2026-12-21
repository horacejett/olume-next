import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PeerOutboundPort } from '../../peer-inbox/peerInboxOutboundCore.js';
import { ImOutboundError } from '../imOutboundCaller.js';
import {
  createImOutboundMcpServer,
  encodeImTargetId,
  IM_CHANNEL_FORMATTING,
  officialChannelFormatting,
  inferMimeType,
  parseImTargetId,
  type ImOutboundAdapter,
} from '../imOutboundMcpServer.js';

describe('olume_im target_id codec & MIME inference', () => {
  it('round-trips personal and official targets (including Slack) and rejects malformed ids', () => {
    const cases = [
      { transport: 'official' as const, channel: 'telegram' as const, scopeId: 'bind:1', kind: 'group' as const, chatId: '-100888', threadId: '42' },
      { transport: 'personal' as const, channel: 'discord' as const, scopeId: 'bot-1', kind: 'channel' as const, chatId: '100/200', threadId: null },
      { transport: 'official' as const, channel: 'feishu' as const, scopeId: 'b-2', kind: 'dm' as const, chatId: 'ou_dash', threadId: null },
      { transport: 'official' as const, channel: 'slack' as const, scopeId: 'T012345', kind: 'channel' as const, chatId: 'C09876543', threadId: null },
    ];
    for (const item of cases) {
      const encoded = encodeImTargetId(item);
      expect(parseImTargetId(encoded)).toEqual(item);
    }
    expect(parseImTargetId('')).toBeNull();
    expect(parseImTargetId('invalid:telegram:1:group:-100')).toBeNull();
    expect(parseImTargetId('official:unknown:1:group:-100')).toBeNull();
    expect(parseImTargetId('official:telegram:1:unknown:-100')).toBeNull();
    expect(parseImTargetId('official:telegram::group:-100')).toBeNull();
    expect(inferMimeType('report.pdf')).toBe('application/pdf');
    expect(inferMimeType('diagram.PNG')).toBe('image/png');
    expect(inferMimeType('archive.bin')).toBe('application/octet-stream');
  });
});

describe('olume_im MCP server (v2 full surface)', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) await fn();
  });

  async function createHarness(options: {
    workingDir?: string;
    remoteHostId?: string;
    authorizeFile?: (ctx: unknown, file: string) => Promise<boolean>;
    adapter?: Partial<ImOutboundAdapter>;
    peer?: PeerOutboundPort;
  } = {}) {
    let valid = true;
    const adapter: ImOutboundAdapter = {
      listTargets: vi.fn(async () => ({
        targets: [
          {
            target_id: 'official:telegram:bind-1:group:-100888',
            channel: 'telegram' as const,
            transport: 'official' as const,
            kind: 'group' as const,
            name: 'OLUME 产品群',
            chat_id: '-100888',
            thread_id: null,
            scope_id: 'bind-1',
            scope_name: 'olume_bot',
            can_send_text: true,
            can_send_file: true,
            capabilities: {
              sendText: true,
              sendFile: true,
              editMessage: true,
              deleteMessage: true,
              replyMessage: true,
              reactions: true,
              pinMessage: true,
              readMessages: true,
              sendPoll: true,
            },
          },
        ],
        channels: [{ channel: 'telegram' as const, transport: 'official' as const, available: true }],
      })),
      sendMessage: vi.fn(async (target) => ({
        ok: true as const,
        deliveryState: 'sent' as const,
        messageId: 'm-1',
        target_id: encodeImTargetId(target),
        channel: target.channel,
        transport: target.transport,
        attributed: target.transport === 'official',
        renderedMode: 'rich_markdown' as const,
      })),
      sendFile: vi.fn(async (target) => ({
        ok: true as const,
        deliveryState: 'sent' as const,
        messageId: 'f-1',
        target_id: encodeImTargetId(target),
        channel: target.channel,
        transport: target.transport,
      })),
      editMessage: vi.fn(async (target, params) => ({
        ok: true as const,
        edited: true as const,
        messageId: params.messageId,
        target_id: encodeImTargetId(target),
        channel: target.channel,
        transport: target.transport,
        renderedMode: 'html_fallback' as const,
      })),
      deleteMessage: vi.fn(async (target, params) => ({
        ok: true as const,
        deleted: true as const,
        deletedIds: params.messageIds,
        target_id: encodeImTargetId(target),
        channel: target.channel,
        transport: target.transport,
      })),
      setReaction: vi.fn(async (target, params) => ({
        ok: true as const,
        messageId: params.messageId,
        emoji: params.remove ? null : (params.emoji ?? null),
        removed: params.remove === true,
        target_id: encodeImTargetId(target),
        channel: target.channel,
        transport: target.transport,
      })),
      pinMessage: vi.fn(async (target, params) => ({
        ok: true as const,
        pinned: params.unpin !== true,
        messageId: params.messageId,
        target_id: encodeImTargetId(target),
        channel: target.channel,
        transport: target.transport,
      })),
      readMessages: vi.fn(async (target) => ({
        ok: true as const,
        messages: [
          { messageId: '100', senderId: 'u1', senderName: 'Dash', isBot: false, text: 'hello', createdAt: 1700000000000 },
        ],
        source: 'local_cache' as const,
        target_id: encodeImTargetId(target),
        channel: target.channel,
        transport: target.transport,
      })),
      sendPoll: vi.fn(async (target) => ({
        ok: true as const,
        deliveryState: 'sent' as const,
        messageId: 'p-1',
        pollId: 'poll-1',
        target_id: encodeImTargetId(target),
        channel: target.channel,
        transport: target.transport,
      })),
      ...options.adapter,
    };
    const authorizeFile = vi.fn(options.authorizeFile ?? (async () => false));
    const server = createImOutboundMcpServer({
      getSessionContext: () => ({
        agentKind: 'claude',
        sessionId: 'sess-1',
        sessionInstanceId: 'inst-1',
        workingDir: options.workingDir ?? os.tmpdir(),
        ...(options.remoteHostId ? { remoteHostId: options.remoteHostId } : {}),
      }),
      authorizeCaller: async () => ({
        assertCurrent: () => {
          if (!valid) throw new ImOutboundError('CALLER_CHANGED', 'Account changed');
        },
      }),
      authorizeFile,
      adapter,
      ...(options.peer ? { peer: options.peer } : {}),
    });
    const client = new Client({ name: 'olume-im-test', version: '2.0.0' });
    const [tx, sx] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(sx), client.connect(tx)]);
    cleanups.push(async () => {
      await client.close();
      await server.close();
    });
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const output = await client.callTool({ name, arguments: args });
      return {
        isError: output.isError === true,
        body: JSON.parse((output.content as Array<{ text: string }>)[0]!.text),
      };
    };
    return { call, client, adapter, authorizeFile, invalidate: () => { valid = false; } };
  }

  it('reports send_file limits in MiB for adapter and fallback formatting', async () => {
    const h = await createHarness({
      adapter: {
        listTargets: async () => ({
          targets: [],
          channels: [
            { channel: 'feishu', transport: 'personal', available: true, formatting: IM_CHANNEL_FORMATTING.feishu },
            { channel: 'feishu', transport: 'official', available: true },
            { channel: 'telegram', transport: 'official', available: true },
            { channel: 'discord', transport: 'official', available: true },
            { channel: 'feishu', transport: 'official', available: true, formatting: officialChannelFormatting('feishu', true) },
            { channel: 'telegram', transport: 'official', available: true, formatting: officialChannelFormatting('telegram', true) },
            { channel: 'discord', transport: 'official', available: true, formatting: officialChannelFormatting('discord', true) },
            { channel: 'discord', transport: 'personal', available: true },
            { channel: 'slack', transport: 'official', available: true },
            { channel: 'slack', transport: 'personal', available: true },
          ],
        }),
      },
    });
    const { body } = await h.call('list_targets');
    expect(body.channels.map((entry: { formatting: { max_file_mb: number } }) => entry.formatting.max_file_mb))
      .toEqual([30, 20, 20, 8, 30, 50, 20, 20, 1_000_000_000 / (1024 * 1024), 20]);
  });

  it('registers all 9 tools, attaches per-channel formatting guidance, and handles v2 operations', async () => {
    const h = await createHarness();
    const { tools } = await h.client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'delete_message',
      'edit_message',
      'list_targets',
      'pin_message',
      'read_messages',
      'send_file',
      'send_message',
      'send_poll',
      'set_reaction',
    ]);

    const listed = await h.call('list_targets', { channel: 'telegram', query: '产品' });
    expect(listed.isError).toBe(false);
    expect(listed.body.targets).toHaveLength(1);
    expect(listed.body.targets[0].capabilities.sendPoll).toBe(true);
    expect(listed.body.channels[0].formatting).toEqual({ ...IM_CHANNEL_FORMATTING.telegram, max_file_mb: 20 });
    expect(listed.body.channels[0].formatting.supports_tables).toBe(true);

    const targetId = 'official:telegram:bind-1:group:-100888';

    const sent = await h.call('send_message', {
      target_id: targetId,
      text: '| A | B |\n| --- | --- |\n| 1 | 2 |',
      reply_to_message_id: '50',
      silent: true,
      format: 'auto',
      idempotency_key: 'k-1',
    });
    expect(sent.isError).toBe(false);
    expect(sent.body).toMatchObject({ ok: true, deliveryState: 'sent', messageId: 'm-1', renderedMode: 'rich_markdown' });
    expect(h.adapter.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ transport: 'official', channel: 'telegram', scopeId: 'bind-1', chatId: '-100888' }),
      expect.objectContaining({ replyToMessageId: '50', silent: true, format: 'auto', idempotencyKey: 'k-1' }),
      expect.any(Function),
    );

    const plainSent = await h.call('send_message', {
      target_id: targetId,
      text: '  indented plain\n',
      format: 'plain',
    });
    expect(plainSent.isError).toBe(false);
    expect(h.adapter.sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ chatId: '-100888' }),
      expect.objectContaining({ text: '  indented plain\n', format: 'plain' }),
      expect.any(Function),
    );

    const edited = await h.call('edit_message', {
      target_id: targetId,
      message_id: 'm-1',
      text: '  updated  ',
      format: 'plain',
    });
    expect(edited.isError).toBe(false);
    expect(edited.body).toMatchObject({ ok: true, edited: true, messageId: 'm-1', renderedMode: 'html_fallback' });
    expect(h.adapter.editMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ chatId: '-100888' }),
      expect.objectContaining({ messageId: 'm-1', text: '  updated  ', format: 'plain' }),
      expect.any(Function),
    );

    const emptyDel = await h.call('delete_message', { target_id: targetId });
    expect(emptyDel.isError).toBe(true);
    expect(emptyDel.body.errorCode).toBe('INVALID_ARGS');

    const batchDel = await h.call('delete_message', {
      target_id: targetId,
      message_id: 'm-1',
      message_ids: ['m-1', 'm-2', 'm-3'],
    });
    expect(batchDel.isError).toBe(false);
    expect(batchDel.body.deletedIds).toEqual(['m-1', 'm-2', 'm-3']);

    const missingEmoji = await h.call('set_reaction', { target_id: targetId, message_id: 'm-1' });
    expect(missingEmoji.isError).toBe(true);
    expect(missingEmoji.body.errorCode).toBe('INVALID_ARGS');

    const reacted = await h.call('set_reaction', { target_id: targetId, message_id: 'm-1', emoji: '👍' });
    expect(reacted.isError).toBe(false);
    expect(reacted.body).toMatchObject({ ok: true, emoji: '👍', removed: false });

    const unReacted = await h.call('set_reaction', { target_id: targetId, message_id: 'm-1', remove: true });
    expect(unReacted.isError).toBe(false);
    expect(unReacted.body.removed).toBe(true);

    const pinned = await h.call('pin_message', { target_id: targetId, message_id: 'm-1', silent: true });
    expect(pinned.isError).toBe(false);
    expect(pinned.body).toMatchObject({ ok: true, pinned: true });

    const history = await h.call('read_messages', { target_id: targetId, limit: 15 });
    expect(history.isError).toBe(false);
    expect(history.body.source).toBe('local_cache');
    expect(history.body.messages).toHaveLength(1);

    const poll = await h.call('send_poll', {
      target_id: targetId,
      question: 'Ship today?',
      options: ['Yes', 'Tomorrow'],
      allows_multiple_answers: false,
      silent: true,
    });
    expect(poll.isError).toBe(false);
    expect(poll.body).toMatchObject({ ok: true, deliveryState: 'sent', messageId: 'p-1', pollId: 'poll-1' });

    h.invalidate();
    const revoked = await h.call('list_targets');
    expect(revoked.isError).toBe(true);
    expect(revoked.body.errorCode).toBe('CALLER_CHANGED');
  });

  it('streams large Slack files from the authorized handle and rejects changed content before sharing', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'im-stream-'));
    cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
    const file = path.join(root, 'large.bin');
    const length = 20 * 1024 * 1024 + 1;
    await fs.writeFile(file, 'start');
    await fs.truncate(file, length);
    let mutate = false;
    let lost = false;
    let received = 0;
    const h = await createHarness({ workingDir: root, adapter: {
      async sendFile(target, params) {
        if (lost) throw new Error('no acknowledgement');
        const stream = params.slackStream!;
        if (mutate) {
          const writable = await fs.open(file, 'r+');
          try { await writable.write('other', 0); } finally { await writable.close(); }
        }
        const reader = stream.open().getReader();
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          received += chunk.value.byteLength;
        }
        stream.verify();
        return { ok: true, deliveryState: 'sent', channel: target.channel, transport: target.transport,
          messageId: 'file', target_id: encodeImTargetId(target) };
      },
    } });
    const args = { path: file, target_id: 'official:slack:T01:channel:C01234567' };
    expect((await h.call('send_file', args)).isError).toBe(false);
    expect(received).toBe(length);
    mutate = true;
    expect((await h.call('send_file', args)).body.errorCode).toBe('FILE_READ_FAILED');
    lost = true;
    expect((await h.call('send_file', args)).body.errorCode).toBe('DELIVERY_UNKNOWN');
  });

  it('lists the OLUME channel next to IM targets and sends olume targets through it only', async () => {
    const peerTarget = 'olume:00000000-0000-4000-8000-000000000002';
    const peer: PeerOutboundPort = {
      list: vi.fn(async () => ({
        targets: [{
          target_id: peerTarget, channel: 'olume' as const, transport: 'personal' as const, kind: 'dm' as const, name: 'Lin',
          chat_id: '00000000-0000-4000-8000-000000000002', thread_id: null, scope_id: 'olume' as const, scope_name: null,
          can_send_text: true as const, can_send_file: false as const,
        }],
        channel: {
          channel: 'olume' as const, transport: 'personal' as const, available: true,
          formatting: { format: 'plain_text' as const, supports_tables: false as const, max_chars_per_message: 8000, max_file_mb: 0 as const, guidance: 'to their OLUME' },
        },
      })) as unknown as PeerOutboundPort['list'],
      send: vi.fn(async () => ({
        ok: true as const, deliveryState: 'sent' as const, messageId: 'm-1', target_id: peerTarget, channel: 'olume' as const, transport: 'personal' as const, note: 'reply comes back',
      })),
    };
    const h = await createHarness({ peer });

    const all = await h.call('list_targets', { query: 'lin' });
    expect(all.isError).toBe(false);
    expect(all.body.targets.map((target: { channel: string }) => target.channel)).toEqual(['telegram', 'olume']);
    expect(all.body.channels.map((channel: { channel: string }) => channel.channel)).toContain('olume');
    expect(peer.list).toHaveBeenCalledWith('lin');

    const only = await h.call('list_targets', { channel: 'olume' });
    expect(only.body.targets.map((target: { target_id: string }) => target.target_id)).toEqual([peerTarget]);
    expect(h.adapter.listTargets).toHaveBeenCalledTimes(1);

    const official = await h.call('list_targets', { transport: 'official' });
    expect(official.body.targets.map((target: { channel: string }) => target.channel)).toEqual(['telegram']);

    const sent = await h.call('send_message', { target_id: peerTarget, text: '  when is the release?  ', idempotency_key: 'release-check' });
    expect(sent.isError).toBe(false);
    expect(sent.body).toMatchObject({ ok: true, deliveryState: 'sent', messageId: 'm-1', channel: 'olume' });
    expect(peer.send).toHaveBeenCalledWith({ targetId: peerTarget, text: 'when is the release?', sessionId: 'sess-1', idempotencyKey: 'release-check' }, expect.any(Function));
    expect(h.adapter.sendMessage).not.toHaveBeenCalled();

    const read = await h.call('read_messages', { target_id: peerTarget });
    expect(read.isError).toBe(true);
    expect(read.body.errorCode).toBe('UNSUPPORTED_ON_CHANNEL');

    const bare = await createHarness();
    const missing = await bare.call('send_message', { target_id: peerTarget, text: 'hi' });
    expect(missing.isError).toBe(true);
    expect(missing.body.errorCode).toBe('CHANNEL_UNAVAILABLE');
  });

  it('enforces local path security and forwards v2 send_file options', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-im-files-'));
    cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
    const work = path.join(root, 'work');
    await fs.mkdir(work);
    const inside = path.join(work, 'report.md');
    const outside = path.join(root, 'secret.txt');
    await fs.writeFile(inside, '# Weekly Report');
    await fs.writeFile(outside, 'secret');

    const h = await createHarness({ workingDir: work, authorizeFile: async () => false });

    const rel = await h.call('send_file', {
      target_id: 'official:telegram:bind-1:group:-100888',
      path: 'report.md',
    });
    expect(rel.isError).toBe(true);
    expect(rel.body.errorCode).toBe('FILE_PATH_NOT_ABSOLUTE');

    const denied = await h.call('send_file', {
      target_id: 'official:telegram:bind-1:group:-100888',
      path: outside,
    });
    expect(denied.isError).toBe(true);
    expect(denied.body.errorCode).toBe('FILE_ACCESS_DENIED');

    const ok = await h.call('send_file', {
      target_id: 'official:telegram:bind-1:group:-100888',
      path: inside,
      caption: '请查收',
      reply_to_message_id: '42',
      as_document: true,
      silent: true,
    });
    expect(ok.isError).toBe(false);
    expect(h.adapter.sendFile).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'telegram', chatId: '-100888' }),
      expect.objectContaining({
        fileName: 'report.md',
        mimeType: 'text/markdown',
        caption: '请查收',
        replyToMessageId: '42',
        asDocument: true,
        silent: true,
        bytes: Buffer.from('# Weekly Report'),
      }),
      expect.any(Function),
    );

    const realStat = await fs.stat(inside, { bigint: true });
    const statSpy = vi.spyOn(fs, 'stat').mockResolvedValueOnce({
      ...realStat,
      isFile: () => true,
      dev: 1n,
      ino: 9007199254740993n,
      size: realStat.size,
    } as never);
    const origOpen = fs.open.bind(fs);
    const openSpy = vi.spyOn(fs, 'open').mockImplementationOnce(async (...openArgs) => {
      const fh = await origOpen(...openArgs);
      vi.spyOn(fh, 'stat').mockResolvedValueOnce({
        ...realStat,
        isFile: () => true,
        dev: 1n,
        ino: 9007199254740992n,
        size: realStat.size,
      } as never);
      return fh;
    });
    cleanups.push(() => {
      statSpy.mockRestore();
      openSpy.mockRestore();
    });
    const sendFileCallsBefore = (h.adapter.sendFile as ReturnType<typeof vi.fn>).mock.calls.length;
    const swapped = await h.call('send_file', {
      target_id: 'official:telegram:bind-1:group:-100888',
      path: inside,
    });
    expect(swapped.isError).toBe(true);
    expect(swapped.body.errorCode).toBe('FILE_ACCESS_DENIED');
    expect(statSpy).toHaveBeenCalledWith(expect.any(String), { bigint: true });
    expect((h.adapter.sendFile as ReturnType<typeof vi.fn>).mock.calls.length).toBe(sendFileCallsBefore);

    const remote = await createHarness({ workingDir: work, remoteHostId: 'ssh-box' });
    const remoteRes = await remote.call('send_file', {
      target_id: 'official:telegram:bind-1:group:-100888',
      path: inside,
    });
    expect(remoteRes.isError).toBe(true);
    expect(remoteRes.body.errorCode).toBe('FILE_HOST_UNAVAILABLE');
  });
});

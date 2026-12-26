import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { encodeWecomGroupLane, type IMMessageEvent } from '@cindy/im';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ root: '', owner: 'owner-1', pending: false }));

vi.mock('../../../appSessionState', () => ({
  activeOwnerScopeKey: () => h.owner,
  isAppSessionBoundaryPending: () => h.pending,
  ownerScopedUserDataPath: (...parts: string[]) => path.join(h.root, 'owners', h.owner, ...parts),
}));
vi.mock('../../../logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../chatSources', () => ({ imChatSource: () => null, locallyUsedImChats: async () => [] }));

const { createPersonalGuestGate, imChatMemberSettingsBotId, __testing } = await import('../guestGate');
const { readPersonalChannelChoice, writePersonalChannelChoice, clearPersonalChannelCompanion, personalFeishuCardGeneration } = await import('../personalChannelStore');
const { readImChatSettings, writeImChatSettings, __testing: storeTesting } = await import('../chatSettingsStore');

function event(speakerIsOwner: boolean, chatId = 'oc_g1'): IMMessageEvent {
  return {
    channelName: 'feishu',
    senderId: `g/${chatId}`,
    chatId,
    contextId: 'cli_bot',
    messageId: `om_${Math.random()}`,
    text: '问一下',
    speaker: { id: speakerIsOwner ? 'ou_owner' : 'ou_guest', name: '', isOwner: speakerIsOwner },
    attachments: [],
    unsupported: [],
  };
}

beforeEach(async () => {
  h.owner = 'owner-1';
  h.pending = false;
  h.root = await fs.mkdtemp(path.join(os.tmpdir(), 'im-guest-gate-'));
  __testing.reset();
  storeTesting.resetCache();
});

afterEach(async () => {
  await fs.rm(h.root, { recursive: true, force: true });
});

describe('personal guest gate', () => {
  it('没勾「群成员也能提问」的群不回答成员', async () => {
    const gate = createPersonalGuestGate('feishu', () => 'paused');
    expect(await gate.admit(event(false), vi.fn())).toBe(false);
  });

  it('连续 10 次仍回答, 第 10 次暂停并在群里说一次; 用户说话后清零', async () => {
    writeImChatSettings('feishu', 'cli_bot', 'oc_g1', { members: true }, '项目群');
    const gate = createPersonalGuestGate('feishu', () => 'paused-notice');
    const notify = vi.fn(async () => {});

    for (let i = 1; i <= 10; i += 1) expect(await gate.admit(event(false), notify)).toBe(true);
    expect(notify).toHaveBeenCalledExactlyOnceWith('paused-notice');
    expect(readImChatSettings('feishu', 'cli_bot', 'oc_g1')?.membersPaused).toBe(true);
    expect(await createPersonalGuestGate('feishu', () => 'x').admit(event(false), notify)).toBe(false);
    expect(await gate.admit(event(false, 'oc_other'), notify)).toBe(false);

    gate.ownerSpoke(event(true));
    expect(readImChatSettings('feishu', 'cli_bot', 'oc_g1')?.membersPaused).toBe(false);
    expect(await gate.admit(event(false), notify)).toBe(true);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('用户中途说话会清零连续计数', async () => {
    writeImChatSettings('feishu', 'cli_bot', 'oc_g1', { members: true }, null);
    const gate = createPersonalGuestGate('feishu', () => 'paused');
    const notify = vi.fn(async () => {});
    for (let i = 0; i < 9; i += 1) await gate.admit(event(false), notify);
    gate.ownerSpoke(event(true));
    for (let i = 0; i < 9; i += 1) expect(await gate.admit(event(false), notify)).toBe(true);
    expect(notify).not.toHaveBeenCalled();
  });

  it('按群调高上限: 问满该群的次数才暂停, 其他群仍是 10 次', async () => {
    writeImChatSettings('feishu', 'cli_bot', 'oc_g1', { members: true, memberLimit: 30 }, null);
    writeImChatSettings('feishu', 'cli_bot', 'oc_g2', { members: true }, null);
    const gate = createPersonalGuestGate('feishu', () => 'paused');
    const notify = vi.fn(async () => {});
    for (let i = 0; i < 29; i += 1) expect(await gate.admit(event(false), notify)).toBe(true);
    expect(notify).not.toHaveBeenCalled();
    expect(await gate.admit(event(false), notify)).toBe(true);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(await gate.admit(event(false), notify)).toBe(false);

    for (let i = 0; i < 10; i += 1) expect(await gate.admit(event(false, 'oc_g2'), notify)).toBe(true);
    expect(await gate.admit(event(false, 'oc_g2'), notify)).toBe(false);
  });

  it('设为不限的群不会自动暂停, 但没开放成员提问时仍不回答', async () => {
    writeImChatSettings('feishu', 'cli_bot', 'oc_g1', { members: true, memberLimit: 0 }, null);
    const gate = createPersonalGuestGate('feishu', () => 'paused');
    const notify = vi.fn(async () => {});
    for (let i = 0; i < 120; i += 1) expect(await gate.admit(event(false), notify)).toBe(true);
    expect(notify).not.toHaveBeenCalled();
    expect(readImChatSettings('feishu', 'cli_bot', 'oc_g1')?.membersPaused).toBe(false);

    writeImChatSettings('feishu', 'cli_bot', 'oc_g1', { members: false }, null);
    expect(await gate.admit(event(false), notify)).toBe(false);
  });
});

describe.each(['feishu', 'wecom'] as const)('%s personal group access', channel => {
  const connection = 'ci_bot';
  const chat = 'oc_g1';

  function memberEvent(): IMMessageEvent {
    const message = event(false, chat);
    return {
      ...message, channelName: channel, contextId: connection,
      senderId: channel === 'wecom' ? encodeWecomGroupLane(chat) : message.senderId,
    };
  }

  function saveAccess(members: boolean) {
    const key = imChatMemberSettingsBotId(channel, connection);
    writeImChatSettings(channel, key, chat, { members }, '项目群');
  }

  it('keeps personal and BOT grants separate across groups, accounts and revocation', async () => {
    const gate = createPersonalGuestGate(channel, () => 'paused');
    const notify = vi.fn(async () => {});
    const member = memberEvent();
    saveAccess(true);
    expect(await gate.admit(member, notify)).toBe(true);
    writePersonalChannelChoice(channel, { companionBotId: 'bot-a' });
    expect(await gate.admit(member, notify)).toBe(false);
    saveAccess(true);
    expect(await gate.admit(member, notify)).toBe(true);
    h.pending = true;
    expect(await gate.admit(member, notify)).toBe(false);
    h.pending = false;
    expect(await gate.admit({ ...member, contextId: 'other' }, notify)).toBe(false);
    expect(await gate.admit({ ...member, senderId: 'ou_guest' }, notify)).toBe(false);
    writePersonalChannelChoice(channel, { companionBotId: 'bot-b' });
    expect(await gate.admit(member, notify)).toBe(false);
    h.owner = 'owner-2';
    writePersonalChannelChoice(channel, { companionBotId: 'bot-a' });
    expect(await gate.admit(member, notify)).toBe(false);
    h.owner = 'owner-1';
    writePersonalChannelChoice(channel, { companionBotId: 'bot-a' });
    expect(await gate.admit(member, notify)).toBe(true);
    saveAccess(false);
    expect(await gate.admit(member, notify)).toBe(false);
    writePersonalChannelChoice(channel, { companionBotId: null });
    expect(await gate.admit(member, notify)).toBe(true);
  });

  it('does not inherit the previous account’s consecutive question count', async () => {
    const notify = vi.fn(async () => {});
    for (const owner of ['owner-1', 'owner-2']) {
      h.owner = owner;
      writePersonalChannelChoice(channel, { companionBotId: 'bot-a' });
      saveAccess(true);
      const gate = createPersonalGuestGate(channel, () => 'paused');
      for (let i = 0; i < 9; i++) expect(await gate.admit(memberEvent(), notify)).toBe(true);
    }
    expect(notify).not.toHaveBeenCalled();
  });

  it('never falls back to an approved personal group if the BOT choice is unreadable', async () => {
    saveAccess(true);
    writePersonalChannelChoice(channel, { companionBotId: 'bot-a' });
    await fs.writeFile(path.join(h.root, 'owners', h.owner, 'im-personal-channels.json'), '{');
    const gate = createPersonalGuestGate(channel, () => 'paused');
    expect(await gate.admit(memberEvent(), vi.fn())).toBe(false);
  });
});

it('serializes personal channel writers and preserves the selected BOT on a stale clear or revoked save', () => {
  writePersonalChannelChoice('feishu', { companionBotId: 'bot-a' });
  const db = new DatabaseSync(path.join(h.root, 'owners', h.owner, 'im-personal-channels.json.lock.sqlite'));
  try {
    db.exec('BEGIN IMMEDIATE');
    expect(() => writePersonalChannelChoice('wecom', { companionBotId: 'bot-b' })).toThrow('IM_PERSONAL_CHANNELS_BUSY');
  } finally {
    db.close();
  }
  expect(readPersonalChannelChoice('wecom').companionBotId).toBeNull();
  writePersonalChannelChoice('wecom', { companionBotId: 'bot-b' });
  const revoked = () => { throw new Error('OWNER_CHANGED'); };
  expect(() => writePersonalChannelChoice('feishu', { companionBotId: 'bot-c' }, undefined, revoked))
    .toThrow('OWNER_CHANGED');
  expect(personalFeishuCardGeneration()).toBe(1);
  expect(readPersonalChannelChoice('feishu').companionBotId).toBe('bot-a');
  writePersonalChannelChoice('feishu', { companionBotId: 'bot-c' });
  expect(clearPersonalChannelCompanion('feishu', 'bot-a')).toBe(false);
  expect(readPersonalChannelChoice('feishu').companionBotId).toBe('bot-c');
  expect(personalFeishuCardGeneration()).toBe(2);
  expect(readPersonalChannelChoice('wecom').companionBotId).toBe('bot-b');
});

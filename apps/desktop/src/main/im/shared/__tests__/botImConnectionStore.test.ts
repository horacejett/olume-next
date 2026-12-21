import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ root: '', owner: 'owner-a' }));

vi.mock('electron', () => ({ app: { getPath: () => h.root } }));
vi.mock('../../../maker-host/logger-adapter.js', () => ({
  desktopMakerLogger: { child: () => ({ info: vi.fn(), warn: vi.fn() }) },
}));
vi.mock('../../ownerScopedStorage.js', () => ({
  ownerScopedImUserDataPath: (...parts: string[]) => path.join(h.root, 'owners', h.owner, ...parts),
}));
vi.mock('../../../appSessionState.js', () => ({ activeOwnerScopeKey: () => h.owner }));

import {
  addBotImConnectionRecord,
  personalFeishuReply,
  setBotImConnectionFeishuReplySetting,
  listBotImConnections,
  listBotImConnectionsForBot,
  readBotImConnection,
  removeBotImConnectionRecord,
  secretKeyPrefixFor,
  setBotImConnectionGroupActivation,
  updateBotImConnectionRecord,
} from '../botImConnectionStore';

const file = () => path.join(h.root, 'owners', h.owner, 'bot-im-connections.json');

describe('bot im connection store', () => {
  beforeEach(() => {
    h.root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-im-connections-'));
    h.owner = 'owner-a';
  });

  afterEach(() => {
    fs.rmSync(h.root, { recursive: true, force: true });
  });

  it('isolates Feishu preferences by account and connection and merges simultaneous writes', async () => {
    const change = (id: string, setting: 'progressCard' | 'reactions', enabled: boolean) =>
      setBotImConnectionFeishuReplySetting({ id, setting, enabled });
    expect(personalFeishuReply()).toBeUndefined();
    await change('personal', 'progressCard', false);
    const { id } = await addBotImConnectionRecord({ botId: 'bot-a', channel: 'feishu' });
    expect(readBotImConnection(id)?.feishuReply).toBeUndefined();
    expect(personalFeishuReply()).toEqual({ progressCard: false });
    h.owner = 'owner-b';
    expect(personalFeishuReply()).toBeUndefined();
    h.owner = 'owner-a';
    expect(personalFeishuReply()).toEqual({ progressCard: false });
    for (const target of [id, 'personal']) {
      const read = () => target === id ? readBotImConnection(id)?.feishuReply : personalFeishuReply();
      await Promise.all([change(target, 'progressCard', false), change(target, 'reactions', false)]);
      expect(read()).toEqual({ progressCard: false, reactions: false });
      await change(target, 'progressCard', true);
      expect(read()).toEqual({ reactions: false });
      await change(target, 'reactions', true);
      expect(read()).toBeUndefined();
    }
    await change(id, 'reactions', false);
    expect(personalFeishuReply()).toBeUndefined();
    expect(readBotImConnection(id)?.feishuReply).toEqual({ reactions: false });
  });

  it('stores only explicit opt-outs for Feishu connections', async () => {
    const { id } = await addBotImConnectionRecord({ botId: 'bot-a', channel: 'feishu' });
    const other = await addBotImConnectionRecord({ botId: 'bot-a', channel: 'telegram' });
    const change = (id: string, enabled: boolean) =>
      setBotImConnectionFeishuReplySetting({ id, setting: 'progressCard', enabled });
    expect(await change(id, false)).toBe(true);
    expect(readBotImConnection(id)?.feishuReply).toEqual({ progressCard: false });
    expect(fs.readFileSync(file(), 'utf8')).toContain('"progressCard": false');
    await change(id, true);
    expect(readBotImConnection(id)).not.toHaveProperty('feishuReply');
    expect(fs.readFileSync(file(), 'utf8')).not.toContain('feishuReply');
    expect(await change(other.id, false)).toBe(false);
    expect(await change('nope', false)).toBe(false);
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8'));
    raw.connections[id].feishuReply = { progressCard: 'no', reactions: 0 };
    raw.connections[other.id].feishuReply = { progressCard: false };
    fs.writeFileSync(file(), JSON.stringify(raw));
    expect(readBotImConnection(id)).not.toHaveProperty('feishuReply');
    expect(readBotImConnection(other.id)).not.toHaveProperty('feishuReply');
  });

  it('does not save a Feishu setting if the writer loses access while acquiring the lock', async () => {
    const { id } = await addBotImConnectionRecord({ botId: 'bot-a', channel: 'feishu' });
    const before = fs.readFileSync(file(), 'utf8');
    const check = vi.fn<() => void>(() => { throw new Error('owner changed'); }).mockImplementationOnce(() => undefined);
    await expect(setBotImConnectionFeishuReplySetting({ id, setting: 'reactions', enabled: false }, check)).rejects.toThrow('owner changed');
    expect(fs.readFileSync(file(), 'utf8')).toBe(before);
  });

  it('starts empty and never exposes credentials in the record file', async () => {
    expect(listBotImConnections()).toEqual([]);
    const record = await addBotImConnectionRecord(
      { botId: 'bot-a', channel: 'telegram' },
      { now: () => 10, id: () => 'a1b2c3d4e5f6' },
    );
    expect(record).toEqual({
      id: 'a1b2c3d4e5f6',
      botId: 'bot-a',
      channel: 'telegram',
      createdAt: 10,
      botContextId: null,
    });
    const raw = fs.readFileSync(file(), 'utf8');
    expect(raw).not.toMatch(/token|secret/i);
    expect(secretKeyPrefixFor(record.id)).toBe('bot-im-a1b2c3d4e5f6-');
    expect(secretKeyPrefixFor(record.id)).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('keeps the Feishu service, records the platform id once connected, and lists per bot', async () => {
    await addBotImConnectionRecord(
      { botId: 'bot-a', channel: 'feishu', service: 'lark' },
      { now: () => 1, id: () => 'aaaaaaaaaaaa' },
    );
    await addBotImConnectionRecord(
      { botId: 'bot-b', channel: 'telegram' },
      { now: () => 2, id: () => 'bbbbbbbbbbbb' },
    );
    expect(readBotImConnection('aaaaaaaaaaaa')?.service).toBe('lark');
    const updated = await updateBotImConnectionRecord('aaaaaaaaaaaa', { botContextId: 'cli_x' });
    expect(updated?.botContextId).toBe('cli_x');
    expect(listBotImConnectionsForBot('bot-a').map((r) => r.id)).toEqual(['aaaaaaaaaaaa']);
    expect(listBotImConnections().map((r) => r.id)).toEqual(['aaaaaaaaaaaa', 'bbbbbbbbbbbb']);
  });

  it('等锁期间账号失效时不写入旧路由，也不删除记录', async () => {
    const { id } = await addBotImConnectionRecord({ botId: 'bot-a', channel: 'feishu' });
    const before = fs.readFileSync(file(), 'utf8');
    const check = () => vi.fn<() => void>(() => { throw new Error('owner changed'); })
      .mockImplementationOnce(() => undefined);
    await expect(updateBotImConnectionRecord(id, { botContextId: 'expired' }, check())).rejects.toThrow('owner changed');
    await expect(removeBotImConnectionRecord(id, check())).rejects.toThrow('owner changed');
    expect(fs.readFileSync(file(), 'utf8')).toBe(before);
  });

  it('removes a record and ignores ids that do not match the id shape', async () => {
    await addBotImConnectionRecord({ botId: 'bot-a', channel: 'telegram' }, { id: () => 'cccccccccccc' });
    expect(await removeBotImConnectionRecord('not-an-id')).toBeNull();
    expect(await removeBotImConnectionRecord('cccccccccccc')).toMatchObject({ id: 'cccccccccccc' });
    expect(listBotImConnections()).toEqual([]);
    expect(readBotImConnection('cccccccccccc')).toBeNull();
  });

  it('drops malformed entries written by hand', async () => {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(
      file(),
      JSON.stringify({
        connections: {
          dddddddddddd: { botId: 'bot-a', channel: 'telegram', createdAt: 5, botContextId: null },
          'bad id': { botId: 'bot-a', channel: 'telegram' },
          eeeeeeeeeeee: { botId: 'bot-a', channel: 'slack' },
        },
      }),
    );
    expect(listBotImConnections().map((r) => r.id)).toEqual(['dddddddddddd']);
  });

  it('keeps per-group activation on the record and drops anything but chatId → always', async () => {
    await addBotImConnectionRecord({ botId: 'bot-a', channel: 'telegram' }, { id: () => '111111111111' });
    expect((await setBotImConnectionGroupActivation('111111111111', '-1001', 'always'))?.groupActivation).toEqual({
      '-1001': 'always',
    });
    await setBotImConnectionGroupActivation('111111111111', '-1002', 'always');
    expect(readBotImConnection('111111111111')?.groupActivation).toEqual({ '-1001': 'always', '-1002': 'always' });
    // mention 是缺省: 清掉这一项, 全空时整个字段不落盘。
    await setBotImConnectionGroupActivation('111111111111', '-1001', 'mention');
    expect(readBotImConnection('111111111111')?.groupActivation).toEqual({ '-1002': 'always' });
    await setBotImConnectionGroupActivation('111111111111', '-1002', 'mention');
    expect(readBotImConnection('111111111111')?.groupActivation).toBeUndefined();
    expect(await setBotImConnectionGroupActivation('nope', '-1', 'always')).toBeNull();

    fs.writeFileSync(
      file(),
      JSON.stringify({
        connections: {
          '222222222222': {
            botId: 'bot-a',
            channel: 'telegram',
            createdAt: 5,
            botContextId: '9',
            groupActivation: { '-1': 'always', '-2': 'mention', abc: 'always', '-3': 'nope' },
          },
        },
      }),
    );
    expect(readBotImConnection('222222222222')?.groupActivation).toEqual({ '-1': 'always' });
  });

  it('is scoped per data owner', async () => {
    await addBotImConnectionRecord({ botId: 'bot-a', channel: 'telegram' }, { id: () => 'ffffffffffff' });
    h.owner = 'owner-b';
    expect(listBotImConnections()).toEqual([]);
  });
});

// 移植自 makecindy/cindy v0.1.206，Copyright 2026 XD Inc.，Apache-2.0。
import { describe, expect, it, vi } from 'vitest';

import { DiscordChannelAccessUnsupportedError } from '@/hooks/useDiscordChannelAccess';

import { discordChannelAccessSourceFor, type BotImConnectionApi } from '../botImConnectionClient';

const payload = (over: Record<string, unknown> = {}) => ({
  connectionId: 'conn',
  accessVersion: 2,
  online: true,
  guilds: [],
  access: { channels: [] },
  ...over,
});

describe('discordChannelAccessSourceFor', () => {
  it('reads and saves through the connection id only', async () => {
    const api = {
      listDiscordChannels: vi.fn(async () => payload()),
      setDiscordChannelAccess: vi.fn(async (input: { access: unknown }) => payload({ access: input.access })),
    } as unknown as BotImConnectionApi;
    const source = discordChannelAccessSourceFor(api, 'conn');
    expect(await source.load()).toMatchObject({ online: true, access: { channels: [] } });
    const next = { channels: [], guilds: [{ guildId: '1', enabled: true, mode: 'all' as const }] };
    expect(await source.save(next)).toEqual(next);
    expect(api.setDiscordChannelAccess).toHaveBeenCalledWith({ id: 'conn', access: next });
  });

  it('拒绝其他 Discord 连接返回的频道与保存结果', async () => {
    const api = {
      listDiscordChannels: async () => payload({ connectionId: 'other' }),
      setDiscordChannelAccess: async () => payload({ connectionId: 'other' }),
    } as unknown as BotImConnectionApi;
    const source = discordChannelAccessSourceFor(api, 'conn');
    await expect(source.load()).rejects.toBeInstanceOf(DiscordChannelAccessUnsupportedError);
    await expect(source.save({ channels: [] })).rejects.toBeInstanceOf(DiscordChannelAccessUnsupportedError);
  });

  it('refuses a computer that does not report the server-level access version, before anything can be written', async () => {
    const api = {
      listDiscordChannels: vi.fn(async () => payload({ accessVersion: undefined })),
      setDiscordChannelAccess: vi.fn(),
    } as unknown as BotImConnectionApi;
    await expect(discordChannelAccessSourceFor(api, 'conn').load()).rejects.toBeInstanceOf(
      DiscordChannelAccessUnsupportedError,
    );
    expect(api.setDiscordChannelAccess).not.toHaveBeenCalled();
  });
});

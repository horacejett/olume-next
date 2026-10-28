import { describe, expect, it } from 'vitest';

import {
  botDisplayName,
  botListSubtitle,
  botListTimestampAt,
  formatBotListTimestamp,
  formatBotUnreadBadge,
} from '../botListDisplay';

// 演示发现远端内置默认名字直接漏到侧栏；仅替换默认展示，不能改名或改协议身份。
// 现有时间/摘要用例不覆盖身份；默认内置、已改名、同名自建三类是 unit 的最小边界。
it('展示内置品牌，但保留自建同名伙伴和用户改名', () => {
  const original = { id: 'cindy-default', name: 'Cindy' };
  expect(botDisplayName(original)).toBe('OLUME');
  expect(original.name).toBe('Cindy');
  expect(botDisplayName({ id: 'custom', templateId: 'cindy', name: 'Cindy' })).toBe('OLUME');
  expect(botDisplayName({ ...original, name: '我的助理' })).toBe('我的助理');
  expect(botDisplayName({ id: 'custom', name: 'Cindy' })).toBe('Cindy');
});

describe('Bots list timestamp', () => {
  const now = new Date(2026, 7, 17, 14, 5, 0).getTime();

  it('shows the same relative units as the task list', () => {
    expect(formatBotListTimestamp(now, now)).toBe('now');
    expect(formatBotListTimestamp(now - 5 * 60_000, now)).toBe('5m');
    expect(formatBotListTimestamp(new Date(2026, 7, 17, 9, 7, 0).getTime(), now)).toBe('4h');
    expect(formatBotListTimestamp(new Date(2026, 7, 17, 23, 59, 0).getTime(), now)).toBe('now');
    expect(formatBotListTimestamp(now - 2 * 86_400_000, now)).toBe('2d');
    expect(formatBotListTimestamp(now - 21 * 86_400_000, now)).toBe('3w');
    expect(formatBotListTimestamp(new Date(2025, 11, 3, 8, 0, 0).getTime(), now)).toBe('8mo');
  });

  it('renders nothing when the Bot has no message yet', () => {
    expect(formatBotListTimestamp(null, now)).toBe('');
    expect(formatBotListTimestamp(undefined, now)).toBe('');
    expect(formatBotListTimestamp(0, now)).toBe('');
    expect(formatBotListTimestamp(Number.NaN, now)).toBe('');
    expect(formatBotListTimestamp(Number.MAX_VALUE, now)).toBe('');
  });
});

describe('Bots list unread badge', () => {
  it('prints the exact count up to 99 and truncates above it', () => {
    expect(formatBotUnreadBadge(1)).toBe('1');
    expect(formatBotUnreadBadge(99)).toBe('99');
    expect(formatBotUnreadBadge(100)).toBe('99+');
  });
});

describe('Bots list subtitle fallback chain', () => {
  it('prefers the latest message, collapsed to one line', () => {
    expect(
      botListSubtitle({
        lastMessagePreview: '  帮我看看  \n 这个 PR ',
        description: 'PR steward',
      }),
    ).toEqual({ kind: 'message', text: '帮我看看 这个 PR' });
  });

  it('falls back to the description, then to the start-chat prompt', () => {
    expect(botListSubtitle({ lastMessagePreview: '', description: 'PR steward' })).toEqual({
      kind: 'description',
      text: 'PR steward',
    });
    expect(botListSubtitle({ lastMessagePreview: null, description: '   ' })).toEqual({
      kind: 'placeholder',
      text: '',
    });
    expect(botListSubtitle({})).toEqual({ kind: 'placeholder', text: '' });
  });
});

/**
 * 行时间要包含「正在干活」这件事。
 *
 * 委派与定时任务跑起来不产生消息,只看 lastMessageAt 的话,一个接了 20 分钟活的
 * 伙伴在列表里显示成「20 分钟前」——看着像闲着,而第二行同时写着「正在输入…」,
 * 两者自相矛盾。判据同 Hermes 名单行的 rowAgeTs(#90268)。
 */
describe('botListTimestampAt', () => {
  const NOW = new Date('2026-08-24T14:30:00').getTime();
  const TWENTY_MIN_AGO = NOW - 20 * 60 * 1000;

  it('正在干活时取此刻,不是上一条消息的时刻', () => {
    expect(botListTimestampAt({ lastMessageAt: TWENTY_MIN_AGO, working: true }, NOW)).toBe(NOW);
  });

  it('活干完就落回最后一条消息的时刻,不留痕', () => {
    expect(botListTimestampAt({ lastMessageAt: TWENTY_MIN_AGO, working: false }, NOW)).toBe(
      TWENTY_MIN_AGO,
    );
  });

  it('从没说过话但正在干活的伙伴也有时间可显示', () => {
    expect(botListTimestampAt({ lastMessageAt: null, working: true }, NOW)).toBe(NOW);
  });

  it('既没说过话也没在干活时不编造时间', () => {
    expect(botListTimestampAt({ lastMessageAt: null, working: false }, NOW)).toBeNull();
    expect(botListTimestampAt({}, NOW)).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import type { BotGroupMemberView } from '../botGroupChat.js';
import { createBotGroupMentionSearch } from '../botGroupMemberSearch.js';
import { canMentionAllInBotGroup, botGroupMentionMemberRoleBadge, botGroupMentionOptions, collectBotGroupMentionContextIds, sortBotGroupMentionCandidates } from '../botGroupPresentation.js';

  it('defaults @everyone to owners and admins and allows all members when enabled', () => {
    const member = (role: 'owner' | 'admin' | 'member'): BotGroupMemberView => ({
      botId: 'me', actorId: 'me', actorKind: 'human', isSelf: true, isOwned: true, role,
      name: 'Me', avatar: '', avatarColor: '', status: 'active',
    });
    expect(canMentionAllInBotGroup({ serverBacked: false, members: [member('member')] })).toBe(true);
    expect(canMentionAllInBotGroup({ serverBacked: true, supportsMemberMentionAll: false, allowMemberMentionAll: false, members: [member('member')] })).toBe(true);
    expect(canMentionAllInBotGroup({ serverBacked: true, supportsMemberMentionAll: true, members: [member('member')] })).toBe(false);
    expect(canMentionAllInBotGroup({ serverBacked: true, supportsMemberMentionAll: true, allowMemberMentionAll: false, members: [member('member')] })).toBe(false);
    expect(canMentionAllInBotGroup({ serverBacked: true, supportsMemberMentionAll: true, allowMemberMentionAll: true, members: [member('member')] })).toBe(true);
    expect(canMentionAllInBotGroup({ serverBacked: true, supportsMemberMentionAll: true, allowMemberMentionAll: false, members: [member('admin')] })).toBe(true);
    expect(canMentionAllInBotGroup({ serverBacked: true, supportsMemberMentionAll: true, allowMemberMentionAll: false, members: [member('owner')] })).toBe(true);
  });
describe('group @ mention candidate sorting', () => {
  const mk = (overrides: Partial<BotGroupMemberView> & { botId: string; name: string }): BotGroupMemberView => ({
    avatar: '',
    avatarColor: '',
    status: 'active',
    ...overrides,
  });

  it('orders the group assistant, own and other buddies, managers including self, and other members', () => {
    const roster = [
      mk({ botId: 'h1', name: 'Alice', actorKind: 'human', role: 'member' }),
      mk({ botId: 'self-owner', name: 'Me', actorKind: 'human', role: 'owner', isSelf: true }),
      mk({ botId: 'other-bot', name: 'ss5 (whoissp)', actorKind: 'bot', isOwned: false }),
      mk({ botId: 'admin-2', name: 'Timon', actorKind: 'human', role: 'admin' }),
      mk({ botId: 'my-bot', name: '小满', actorKind: 'bot', isOwned: true }),
      mk({ botId: 'cindy', name: 'Cindy', actorKind: 'bot', assistant: true }),
      mk({ botId: 'owner', name: 'Chris', actorKind: 'human', role: 'owner' }),
      mk({ botId: 'admin-1', name: 'Bryan', actorKind: 'human', role: 'admin' }),
      mk({ botId: 'h2', name: 'Bob', actorKind: 'human', role: 'member' }),
    ];

    expect(sortBotGroupMentionCandidates(roster).map(member => member.botId)).toEqual([
      'cindy', 'my-bot', 'other-bot', 'owner', 'admin-2', 'admin-1', 'h1', 'h2', 'self-owner',
    ]);
    expect(roster.map(member => [member.botId, botGroupMentionMemberRoleBadge(member)])).toEqual([
      ['h1', null],
      ['self-owner', 'owner'],
      ['other-bot', 'buddy'],
      ['admin-2', 'admin'],
      ['my-bot', 'buddy'],
      ['cindy', 'assistant'],
      ['owner', 'owner'],
      ['admin-1', 'admin'],
      ['h2', null],
    ]);
    expect(botGroupMentionMemberRoleBadge(mk({ botId: 'legacy-bot', name: 'Bot', actorKind: 'bot', role: 'owner' }))).toBe('buddy');
    expect(botGroupMentionMemberRoleBadge(mk({ botId: 'cindy', name: 'Cindy', assistant: true, isOwned: true, role: 'admin' }))).toBe('assistant');
  });

  it('collects thread and main-group mention context including plain-text topic subjects without false namesake noise', () => {
    const roster = [
      mk({ botId: 'self', actorId: 'self', name: 'Chris', actorKind: 'human', isSelf: true, role: 'owner' }),
      mk({ botId: 'cindy', actorId: 'cindy', name: 'Cindy', actorKind: 'bot', assistant: true }),
      mk({ botId: 'my-cindy', actorId: 'my-cindy', name: 'Cindy (Chris)', displayName: 'Cindy', ownerName: 'Chris', actorKind: 'bot', isOwned: true }),
      mk({ botId: 'alice-cindy', actorId: 'alice-cindy', name: 'Cindy (Alice)', displayName: 'Cindy', ownerName: 'Alice', actorKind: 'bot', isOwned: false }),
      mk({ botId: 'bob-cindy', actorId: 'bob-cindy', name: 'Cindy (Bob)', displayName: 'Cindy', ownerName: 'Bob', actorKind: 'bot', isOwned: false }),
      mk({ botId: 'alice', actorId: 'alice', name: 'Alice', actorKind: 'human', role: 'member' }),
      mk({ botId: 'bob', actorId: 'bob', name: 'Bob', actorKind: 'human', role: 'member' }),
      mk({ botId: 'charlie', actorId: 'charlie', name: '王明', actorKind: 'human', role: 'member' }),
      mk({ botId: 'echo', actorId: 'echo', name: 'Echo', actorKind: 'bot', isOwned: false }),
    ];

    const threadIds = collectBotGroupMentionContextIds(roster, {
      mode: 'thread',
      quoteAuthorBotId: 'bob',
      activeSpeakerIds: ['echo'],
      rootMessage: {
        authorBotId: 'self',
        title: '和王明对齐 Cindy 发布计划',
        content: '先讨论核心方案',
        mentions: { all: false, botIds: [] },
      },
      messages: [
        { authorBotId: 'alice', content: '我先看下', mentions: { all: false, botIds: ['alice-cindy'] } },
      ],
    });
    expect(threadIds).toEqual(['bob', 'echo', 'alice', 'alice-cindy', 'charlie']);

    const groupIds = collectBotGroupMentionContextIds(roster, {
      mode: 'group',
      topicText: '关于王明的需求评审',
      messages: [
        { authorBotId: 'self', content: '大家看下 Cindy 的回复', mentions: { all: false, botIds: [] } },
      ],
    });
    expect(groupIds).toEqual(['charlie']);
  });

  it('ranks group Cindy and own Cindy ahead of other peers Cindys across prefix, inner, and displayName queries', () => {
    const roster = sortBotGroupMentionCandidates([
      mk({ botId: 'alice-cindy', name: 'Cindy (Alice)', displayName: 'Cindy', ownerName: 'Alice', actorKind: 'bot', isOwned: false }),
      mk({ botId: 'bob-cindy', name: 'Cindy (Bob)', displayName: 'Cindy', ownerName: 'Bob', actorKind: 'bot', isOwned: false }),
      mk({ botId: 'chris-custom', name: 'Chris的Cindy', displayName: 'Cindy', ownerName: 'Chris', actorKind: 'bot', isOwned: true }),
      mk({ botId: 'chris-nick', name: '小满', displayName: 'Cindy', nickname: '小满', ownerName: 'Chris', actorKind: 'bot', isOwned: true }),
      mk({ botId: 'cindy', name: 'Cindy', actorKind: 'bot', assistant: true }),
      mk({ botId: 'chris', name: 'Chris', actorKind: 'human', role: 'member' }),
    ]);

    const search = createBotGroupMentionSearch(roster, { contextIds: ['bob-cindy'] });
    expect(search('cin').map(member => member.botId)).toEqual([
      'cindy',
      'chris-custom',
      'chris-nick',
      'bob-cindy',
      'alice-cindy',
    ]);
    const ownerVsHuman = createBotGroupMentionSearch(sortBotGroupMentionCandidates([
      mk({ botId: 'chris-cindy', name: 'Cindy (Chris)', displayName: 'Cindy', ownerName: 'Chris', actorKind: 'bot', isOwned: true }),
      mk({ botId: 'chris', name: 'Chris', actorKind: 'human', role: 'member' }),
    ]));
    expect(ownerVsHuman('chr').map(member => member.botId)).toEqual(['chris', 'chris-cindy']);
  });

  it('places recommended context members first on empty @ and keeps own/group Cindy ahead of @allBots', () => {
    const roster = sortBotGroupMentionCandidates([
      mk({ botId: 'h1', name: 'Alice', actorKind: 'human', role: 'member' }),
      mk({ botId: 'h2', name: 'Bob', actorKind: 'human', role: 'member' }),
      mk({ botId: 'my-bot', name: 'Cindy (Chris)', actorKind: 'bot', isOwned: true }),
      mk({ botId: 'other-bot', name: 'Cindy (Alice)', actorKind: 'bot', isOwned: false }),
      mk({ botId: 'cindy', name: 'Cindy', actorKind: 'bot', assistant: true }),
    ]);
    const options = botGroupMentionOptions(
      roster,
      '',
      { all: '所有人', allBots: '所有伙伴' },
      { mode: 'thread', contextIds: ['h2'] },
    );
    expect(options.map(option => option.kind === 'member' ? option.member.botId : option.kind)).toEqual([
      'h2',
      'cindy',
      'my-bot',
      'allBots',
      'other-bot',
      'all',
      'h1',
    ]);
    expect(options[0]?.recommended).toBe('thread');
    expect(options[1]?.dividerBefore).toBe(true);
    expect(options[2]?.kind === 'member' && options[2].ownBuddy).toBe(true);
    expect(options[5]?.dividerBefore).toBe(true);
  });

  it('keeps legacy local-group member order', () => {
    const localBots = [
      mk({ botId: 'mimi', name: '咪咪' }),
      mk({ botId: 'abu', name: '阿布' }),
      mk({ botId: 'xiaoman', name: '小满' }),
    ];
    expect(sortBotGroupMentionCandidates(localBots).map(member => member.botId)).toEqual(['mimi', 'abu', 'xiaoman']);
  });
});

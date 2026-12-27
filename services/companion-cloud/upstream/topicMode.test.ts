/** 同源 packages/maker-shared/src/__tests__/botGroupPresentation.test.ts，Apache-2.0。
 * 取 v0.1.206 的独立规则断言，不引入渲染器及展示层合并测试。 */
import { describe, expect, it } from 'vitest';
import {
  BOT_GROUP_TOPIC_TITLE_MAX_CHARS, buildBotGroupChatModeChangeCard,
  canLockBotGroupTopic, canPostNewBotGroupTopic, isBotGroupThreadShareAllowed,
  normalizeBotGroupTopicTitle, readBotGroupChatModeChangeEvent, resolveBotGroupEffectiveThreadRootId,
} from './topicMode.ts';

describe('topic mode pure rules and permissions', () => {
  it.each([
    [null, null],
    ['   \n\t  ', null],
    ['  Q4\n\nLaunch   Plan  ', 'Q4 Launch Plan'],
    ['🚀'.repeat(BOT_GROUP_TOPIC_TITLE_MAX_CHARS + 5), '🚀'.repeat(BOT_GROUP_TOPIC_TITLE_MAX_CHARS)],
  ] as const)('normalizes topic title %j to %j', (raw, expected) => {
    expect(normalizeBotGroupTopicTitle(raw)).toBe(expected);
  });

  it.each([
    [{ chatMode: 'standard', sourceMessageId: 'm1', sourceThreadRootId: null }, null],
    [{ chatMode: 'standard', sourceMessageId: 'm2', sourceThreadRootId: 'm1' }, 'm1'],
    [{ chatMode: 'topic', sourceMessageId: 'm1', sourceThreadRootId: null }, 'm1'],
    [{ chatMode: 'topic', sourceMessageId: 'm2', sourceThreadRootId: 'm1' }, 'm1'],
    [{ chatMode: 'standard', sourceMessageId: 'm1', sourceThreadRootId: null, targetThreadRootId: 'm1' }, 'm1'],
    [{ chatMode: 'topic', sourceMessageId: 'm1', sourceThreadRootId: null, targetThreadRootId: null }, null],
  ] as const)('resolves effective thread root for %j', (input, expected) => {
    expect(resolveBotGroupEffectiveThreadRootId(input)).toBe(expected);
  });

  it.each([
    [{ chatMode: 'standard', topicPostPermission: 'managers', viewerRole: 'member' }, true],
    [{ chatMode: 'topic', topicPostPermission: 'all', viewerRole: 'member' }, true],
    [{ chatMode: 'topic', topicPostPermission: 'managers', viewerRole: 'member' }, false],
    [{ chatMode: 'topic', topicPostPermission: 'managers', viewerRole: 'admin' }, true],
    [{ chatMode: 'topic', topicPostPermission: 'managers', viewerRole: 'owner' }, true],
  ] as const)('enforces new topic post permission %j', (input, expected) => {
    expect(canPostNewBotGroupTopic(input)).toBe(expected);
  });

  it('disables thread-share in topic mode', () => {
    expect(isBotGroupThreadShareAllowed('standard')).toBe(true);
    expect(isBotGroupThreadShareAllowed('topic')).toBe(false);
  });

  it('enforces topic lock permissions across modes', () => {
    expect(canLockBotGroupTopic({ supportsTopicLock: false, chatMode: 'topic', viewerRole: 'owner', threadRootId: null })).toBe(false);
    expect(canLockBotGroupTopic({ supportsTopicLock: true, chatMode: 'topic', viewerRole: 'member', threadRootId: null })).toBe(false);
    expect(canLockBotGroupTopic({ supportsTopicLock: true, chatMode: 'topic', viewerRole: 'admin', threadRootId: 'root-1' })).toBe(false);
    expect(canLockBotGroupTopic({ supportsTopicLock: true, chatMode: 'topic', viewerRole: 'admin', threadRootId: null, deleted: true })).toBe(false);
    expect(canLockBotGroupTopic({ supportsTopicLock: true, chatMode: 'topic', viewerRole: 'admin', threadRootId: null, messageOrigin: 'system' })).toBe(false);
    expect(canLockBotGroupTopic({ supportsTopicLock: true, chatMode: 'topic', viewerRole: 'admin', threadRootId: null, messageAuthorKind: 'human' })).toBe(true);
    expect(canLockBotGroupTopic({ supportsTopicLock: true, chatMode: 'standard', viewerRole: 'owner', threadRootId: null, messageAuthorKind: 'human', locked: false })).toBe(false);
    expect(canLockBotGroupTopic({ supportsTopicLock: true, chatMode: 'standard', viewerRole: 'owner', threadRootId: null, messageAuthorKind: 'bot', locked: true })).toBe(true);
  });

  it('reads the chat-mode change card', () => {
    const card = buildBotGroupChatModeChangeCard('topic', 'Topic mode starts here', 'Ada');
    expect(readBotGroupChatModeChangeEvent({ content: [card], deleted: false })).toEqual({ chatMode: 'topic', actorName: 'Ada' });
  });
});

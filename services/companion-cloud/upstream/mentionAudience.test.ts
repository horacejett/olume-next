/**
 * 摘自 makecindy/cindy v0.1.206 (ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)
 * packages/maker-shared/src/__tests__/botGroupPresentation.test.ts，Apache-2.0。
 */
import { expect, it } from "vitest";
import { canMentionAllInBotGroup } from "./mentionAudience.ts";

it('defaults @everyone to owners and admins and allows all members when enabled', () => {
  const member = (role: 'owner' | 'admin' | 'member') => ({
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

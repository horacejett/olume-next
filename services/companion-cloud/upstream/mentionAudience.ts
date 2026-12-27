/**
 * 摘自 makecindy/cindy v0.1.206 (ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)
 * packages/maker-shared/src/botGroupPresentation.ts，Apache-2.0。
 * 保留原权限函数。云端只投影与本次发言有关的成员角色。
 */
import type { BotGroupMemberRole } from "./topicMode.ts";

interface BotGroupSummary {
  conversationKind?: "group" | "direct";
  serverBacked?: boolean;
  supportsMemberMentionAll?: boolean;
  allowMemberMentionAll?: boolean;
  members: Array<{ isSelf: boolean; role: BotGroupMemberRole }>;
}

export function canMentionAllInBotGroup(
  group: Pick<BotGroupSummary, 'conversationKind' | 'serverBacked' | 'supportsMemberMentionAll' | 'allowMemberMentionAll' | 'members'>,
): boolean {
  if (group.conversationKind === 'direct' || group.serverBacked !== true || group.supportsMemberMentionAll !== true) return true;
  if (group.allowMemberMentionAll === true) return true;
  const self = group.members.find(member => member.isSelf === true);
  return self?.role === 'owner' || self?.role === 'admin';
}

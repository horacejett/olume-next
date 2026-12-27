/**
 * 摘自 makecindy/cindy v0.1.206 (ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)
 * packages/maker-shared/src/teammateStatus.ts，Apache-2.0。
 * 保留原判定，群广播和个人点名由云端先按发言时的显式范围区分。
 */
export function isUnreadGroupMentionForSelf(
  message: { id: string; mentions?: readonly string[] },
  selfId: string,
  mentionReadIds?: readonly string[],
): boolean {
  return Boolean(selfId)
    && message.mentions?.includes(selfId) === true
    && !mentionReadIds?.includes(message.id);
}

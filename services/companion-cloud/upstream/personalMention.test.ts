// makecindy/cindy v0.1.206 packages/maker-shared/src/__tests__/teammateStatus.test.ts，Apache-2.0。
// 提取未读判定原测，仅调整模块路径。
import { expect, it } from "vitest";
import { isUnreadGroupMentionForSelf } from "./personalMention.ts";

  it('matches only unread mentions directed to selfId', () => {
    expect(isUnreadGroupMentionForSelf({ id: 'm1', mentions: ['self'] }, 'self')).toBe(true);
    expect(isUnreadGroupMentionForSelf({ id: 'm1', mentions: ['peer'] }, 'self')).toBe(false);
    expect(isUnreadGroupMentionForSelf({ id: 'm1', mentions: ['self'] }, 'self', ['m1'])).toBe(false);
    expect(isUnreadGroupMentionForSelf({ id: 'm1', mentions: ['self'] }, '')).toBe(false);
  });

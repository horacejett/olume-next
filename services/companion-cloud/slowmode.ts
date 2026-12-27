import { groupMember } from "./groups.ts";
import type { Actor, GroupRoom } from "./state.ts";
import { CloudError, requireValue } from "./store.ts";
import {
  BOT_GROUP_SLOWMODE_MAX_SECONDS, activeBotGroupSlowmodeSeconds, computeBotGroupSlowmodeCooldownMs,
  resolveBotGroupSlowmodeScope,
} from "./upstream/slowmode.ts";

/** 沿用群设置的角色、版本和幂等校验。兼容阶段可解除已有间隔，不可新增或改长。 */
export function changeSlowmode(
  room: GroupRoom, actor: Actor, enabled: boolean, messageSeconds: unknown, topicSeconds: unknown,
) {
  requireValue(actor.kind === "human", 403, "ADMIN_REQUIRED");
  for (const [value, key, clock] of [
    [messageSeconds, "slowmode_seconds", "lastSlowMessageAt"],
    [topicSeconds, "topic_post_slowmode_seconds", "lastSlowTopicAt"],
  ] as const) {
    if (value === undefined) continue;
    requireValue(enabled || (value === 0 && room[key]), 501, "UNSUPPORTED_CAPABILITY");
    requireValue(typeof value === "number" && Number.isInteger(value) && value >= 0 &&
      value <= BOT_GROUP_SLOWMODE_MAX_SECONDS);
    if (value === 0 && room[key]) {
      for (const member of room.members) delete member[clock];
    }
    room[key] = value;
  }
}

/** 计时与消息同事务落在成员行，设备切换共享，失败或幂等重放不延长间隔。 */
export function recordSlowmodePost(room: GroupRoom, actor: Actor, threadRootId: string | null, now: number) {
  if (!room.slowmode_seconds && !room.topic_post_slowmode_seconds) return;
  const member = groupMember(room, actor.id);
  const target = { chatMode: room.chat_mode, threadRootId };
  const intervalSeconds = activeBotGroupSlowmodeSeconds({
    ...target, supportsSlowmode: true, viewerRole: member.role, viewerActorKind: actor.kind,
    slowmodeSeconds: room.slowmode_seconds, topicPostSlowmodeSeconds: room.topic_post_slowmode_seconds,
  });
  if (!intervalSeconds) return;
  const scope = resolveBotGroupSlowmodeScope(target);
  const key = scope === "topic_post" ? "lastSlowTopicAt" : "lastSlowMessageAt";
  const retryAfterMs = computeBotGroupSlowmodeCooldownMs({ intervalSeconds, lastSentAt: member[key], now });
  // 仅返回本群冷却信息，不附账号级重试头。
  if (retryAfterMs > 0)
    throw new CloudError(429, "SLOWMODE_LIMITED", { scope, retryAfterMs, retryAt: now + retryAfterMs });
  member[key] = now;
}

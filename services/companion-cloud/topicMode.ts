import { groupMember } from "./groups.ts";
import type { Actor, Block, GroupRoom, Message } from "./state.ts";
import { requireValue } from "./store.ts";
import { isThreadRoot, threadRoot } from "./threads.ts";
import {
  BOT_GROUP_CHAT_MODE_CHANGE_NAMESPACE, buildBotGroupChatModeChangeCard, canLockBotGroupTopic, canPostNewBotGroupTopic,
  isBotGroupThreadShareAllowed, normalizeBotGroupTopicTitle,
} from "./upstream/topicMode.ts";

/** 在群管理原有角色、revision 和幂等检查内执行。兼容版可切回普通群，不能放宽发帖权限。 */
export function changeTopicMode(
  room: GroupRoom, actor: Actor, enabled: boolean, mode: unknown, permission: unknown,
): Block | undefined {
  if (mode === undefined && permission === undefined) return;
  requireValue(actor.kind === "human", 403, "ADMIN_REQUIRED");
  requireValue(enabled || (room.chat_mode === "topic" && mode === "standard" && permission === undefined),
    501, "UNSUPPORTED_CAPABILITY");
  if (permission !== undefined) {
    requireValue(permission === "all" || permission === "managers");
    room.topic_post_permission = permission;
  }
  if (mode === undefined || mode === (room.chat_mode ?? "standard")) return;
  requireValue(mode === "standard" || mode === "topic");
  // 首次启用时，旧服务已排队的执行没有目标字段。只补仍在途的目标，历史消息不迁移。
  if (room.chat_mode === undefined) {
    const pending = room.executions.filter(e => !e.plan_id && e.target_thread_root_id === undefined &&
      (e.status === "queued" || e.status === "running"));
    if (pending.length) {
      const roots = new Map(room.messages.map(message => [message.id, message.threadRootId]));
      for (const e of pending) e.target_thread_root_id = roots.get(e.source_message_id) ?? null;
    }
  }
  room.chat_mode = mode;
  const name = groupMember(room, actor.id).nickname || actor.name;
  const fallback = name + (mode === "topic" ? " 将群切换为话题模式" : " 将群切换为普通模式");
  return { ...buildBotGroupChatModeChangeCard(mode, fallback, name), namespace: BOT_GROUP_CHAT_MODE_CHANGE_NAMESPACE, schemaRevision: 1 };
}

export function topicTitle(raw: unknown, permitted: boolean) {
  requireValue(raw === null || typeof raw === "string");
  const title = normalizeBotGroupTopicTitle(raw);
  requireValue(title === null || permitted);
  return title;
}

export function allowTopicPost(room: GroupRoom, actor: Actor, rootId: string | null, blocks: Block[]) {
  if (!isBotGroupThreadShareAllowed(room.chat_mode))
    requireValue(!blocks.some(block => block.namespace === "cindy.thread-share"), 403, "THREAD_SHARE_FORBIDDEN");
  if (rootId) return;
  requireValue(canPostNewBotGroupTopic({
    chatMode: room.chat_mode, topicPostPermission: room.topic_post_permission,
    viewerRole: groupMember(room, actor.id).role,
  }), 403, "TOPIC_POST_FORBIDDEN");
}

export function replyRoot(room: GroupRoom, id: unknown) {
  const message = threadRoot(room, id);
  requireValue(!message.locked, 409, "TOPIC_LOCKED");
  return message;
}

/** 角色在幂等回放前重新检查，主题当前状态在命令实际执行时检查。 */
export function authorizeTopicLock(room: GroupRoom, actor: Actor) {
  const role = groupMember(room, actor.id).role;
  requireValue(actor.kind === "human" && (role === "owner" || role === "admin"), 403, "TOPIC_LOCK_FORBIDDEN");
  return role;
}

export function setTopicLock(
  room: GroupRoom, actor: Actor, target: Message, enabled: boolean,
  body: Record<string, unknown>, now: number,
) {
  const role = groupMember(room, actor.id).role;
  requireValue(Object.keys(body).every(key => key === "operationId" || key === "locked") &&
    typeof body.locked === "boolean");
  requireValue(enabled || (!body.locked && target.locked), 501, "UNSUPPORTED_CAPABILITY");
  requireValue(isThreadRoot(target) && canLockBotGroupTopic({
    supportsTopicLock: true, chatMode: room.chat_mode, viewerRole: role,
    threadRootId: target.threadRootId, messageOrigin: target.origin, deleted: target.deleted,
    locked: target.locked,
  }), 403, "TOPIC_LOCK_FORBIDDEN");
  if (body.locked === (target.locked === true)) return false;
  if (body.locked) {
    target.locked = true;
    target.lockedAt = new Date(now).toISOString();
    target.lockedBy = actor.id;
  } else {
    delete target.locked;
    delete target.lockedAt;
    delete target.lockedBy;
  }
  return true;
}

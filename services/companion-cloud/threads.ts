import type { Execution, GroupRoom, Message, Room } from "./state.ts";
import { requireValue, text } from "./store.ts";
import { hasControlCard } from "./quotes.ts";

export function isThreadRoot(message: Message) {
  return !message.deleted &&
    message.threadRootId === null &&
    message.origin !== "system" &&
    !hasControlCard(message.content);
}

/** 话题只能挂在当前群的普通主时间线消息上。 */
export function threadRoot(room: Room, value: unknown): Message {
  requireValue(room.kind === "group", 400, "NOT_A_GROUP");
  const root = room.messages.find((message) => message.id === text(value));
  requireValue(root, 404, "MESSAGE_NOT_FOUND");
  requireValue(isThreadRoot(root), 400, "INVALID_THREAD_ROOT");
  return root;
}

export function executionTarget(room: Room, execution: Execution): string | null {
  if (execution.target_thread_root_id !== undefined) return execution.target_thread_root_id;
  return room.messages.find(message => message.id === execution.source_message_id)?.threadRootId ?? null;
}

export function executionLane(room: Room, execution: Execution): string {
  if (execution.plan_id) return `plan:${execution.plan_id}`;
  const rootId = executionTarget(room, execution);
  return rootId ? `thread:${rootId}` : "main";
}

export function threadReadStates(room: GroupRoom, actorId: string) {
  // 只向请求者返回本人的偏好。未设置时省略两字段，沿用群默认值。
  const mode = room.members.find((member) => member.actorId === actorId)?.notificationMode;
  return [
    {
      thread_key: "main", read_seq: room.reads[actorId] ?? "0",
      ...(mode ? { muted: mode === "none", notification_scope: mode === "none" ? null : mode } : {}),
    },
    ...Object.entries(room.threadReads?.[actorId] ?? {}).map(
      ([rootId, read]) => ({
        thread_key: rootId,
        read_seq: read.readSeq,
        following: read.following,
      }),
    ),
  ];
}

export function writeThreadRead(
  room: GroupRoom,
  actorId: string,
  body: Record<string, unknown>,
) {
  const root = threadRoot(room, body.threadRootId);
  const latest =
    room.messages
      .filter((message) => message.threadRootId === root.id)
      .at(-1) ?? root;
  requireValue(
    typeof body.readSeq === "string" &&
      /^\d{1,16}$/.test(body.readSeq) &&
      BigInt(body.readSeq) <= BigInt(latest.seq),
  );
  requireValue(
    body.following === undefined || typeof body.following === "boolean",
  );
  const reads = (room.threadReads ??= {});
  const own = (reads[actorId] ??= {});
  const current = (own[root.id] ??= { readSeq: "0", following: false });
  if (BigInt(body.readSeq) > BigInt(current.readSeq))
    current.readSeq = body.readSeq;
  if (typeof body.following === "boolean") current.following = body.following;
  return { readSeq: current.readSeq, following: current.following };
}

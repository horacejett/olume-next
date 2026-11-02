import type { Execution, GroupRoom } from "./state.ts";

/** 水位证明一次成功执行，不保证那次执行的每个文件都已下载。 */
export function attachmentWatermark(
  room: GroupRoom,
  current: Execution,
): string {
  let after = 0n;
  for (const previous of room.executions) {
    if (
      previous.status !== "completed" ||
      previous.attachment_after_seq === undefined ||
      previous.bot_id !== current.bot_id ||
      previous.access_revision !== current.access_revision ||
      previous.plan_id !== current.plan_id ||
      previous.plan_step !== current.plan_step
    )
      continue;
    const completedThrough = BigInt(previous.context_seq);
    if (completedThrough > after) after = completedThrough;
  }
  // 领取旧上下文时不返回超出该快照的游标。
  const contextEnd = BigInt(current.context_seq);
  return (after > contextEnd ? contextEnd : after).toString();
}

/** 仅为原引用纯函数缩窄桌面/移动UI类型依赖，不引入React或本地数据库。 */
export interface BotGroupAttachment {
  name: string;
  [field: string]: unknown;
}
export interface BotGroupMessageView {
  id: string;
  sequence: number;
  kind: string;
  authorKind: string;
  authorName: string;
  content: string;
  deleted?: boolean;
  threadRootId: string | null;
  threadShare?: unknown;
  attachments: BotGroupAttachment[];
  task?: { title: string; [field: string]: unknown };
  [field: string]: unknown;
}

/** 原 botGroupTask.botGroupMessageSummaryText，仅适配类型和格式。 */
export function botGroupMessageSummaryText(
  message: Pick<BotGroupMessageView, "content" | "task" | "deleted">,
): string {
  return (
    message.content.trim() ||
    (message.deleted ? "" : (message.task?.title.trim() ?? ""))
  );
}

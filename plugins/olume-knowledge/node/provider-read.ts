// 各服务的字段和分页协议留在适配器，仅共享外部响应的类型检查和目录收集。
import type { KnowledgeNode, KnowledgeTreePage } from './types.js';

export type Row = Record<string, unknown>;

export function row(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('知识库响应格式异常');
  return value as Row;
}

export function rows(value: unknown): Row[] {
  if (!Array.isArray(value)) throw new Error('知识库未返回列表');
  return value.map(row);
}

// 旧版一次性目录调用和需要列举知识库的检索共用此路径。工作台仍使用按页读取接口。
export async function collectPages(read: (cursor?: string) => Promise<KnowledgeTreePage>): Promise<KnowledgeNode[]> {
  const nodes = new Map<string, KnowledgeNode>();
  const visited = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    const before = nodes.size;
    for (const item of page.items) nodes.set(item.id, item);
    cursor = page.nextCursor;
    if (cursor && (visited.has(cursor) || (page.items.length && before === nodes.size))) {
      throw new Error('知识库重复返回同一页');
    }
    if (cursor) visited.add(cursor);
  } while (cursor);
  return [...nodes.values()];
}

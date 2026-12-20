import { createHash } from 'node:crypto';
import type { KnowledgeNode, KnowledgeTreePage } from './types.js';

// 预留 JSON-RPC 外层空间，工作进程的单行硬限制是 1 MiB。
const FRAME_BYTES = 900 * 1024;
const SNAPSHOT_MS = 45_000;
const MAX_SNAPSHOTS = 4;

interface Cursor {
  provider?: string;
  after?: string;
  previousPage?: string;
}

const snapshots = new Map<string, { tree: KnowledgeTreePage; timer: ReturnType<typeof setTimeout> }>();

function hash(data: string): string {
  return createHash('sha256').update(data).digest('base64url');
}

export function directoryScope(source: string, generation: string, epoch: unknown, parentId?: string): string {
  return hash(JSON.stringify([source, generation, epoch ?? null, parentId ?? null]));
}

function safePart(value: unknown, maximum: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maximum
    && !/[\u0000-\u001f\u007f]/u.test(value);
}

export function readDirectoryCursor(value: unknown, scope: string): Cursor | undefined {
  if (value === undefined) return {};
  // 两段最长各 512 字符的提供方游标和文档标识，按 UTF-8 和 base64 编码后仍受请求帧约束。
  if (!safePart(value, 4500) || !/^[a-zA-Z0-9_-]+$/u.test(value)) return;
  try {
    const [tag, scopeId, provider, after, previousPage] = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (tag !== 1 || scopeId !== scope || (provider !== null && !safePart(provider, 512))
      || (after !== null && !safePart(after, 512)) || (previousPage !== null && !safePart(previousPage, 43))) return;
    return { provider: provider ?? undefined, after: after ?? undefined, previousPage: previousPage ?? undefined };
  } catch {
    return;
  }
}

function encodeCursor(scope: string, { provider, after, previousPage }: Cursor): string {
  return Buffer.from(JSON.stringify([1, scope, provider ?? null, after ?? null, previousPage ?? null])).toString('base64url');
}

function clearSnapshot(scope: string) {
  const snapshot = snapshots.get(scope);
  if (snapshot) clearTimeout(snapshot.timer);
  snapshots.delete(scope);
}

function saveSnapshot(scope: string, tree: KnowledgeTreePage) {
  clearSnapshot(scope);
  if (snapshots.size >= MAX_SNAPSHOTS) clearSnapshot(snapshots.keys().next().value!);
  const timer = setTimeout(() => clearSnapshot(scope), SNAPSHOT_MS);
  timer.unref();
  snapshots.set(scope, { tree, timer });
}

function projectNodes(nodes: KnowledgeNode[], start: number) {
  const items = [];
  let remaining = FRAME_BYTES;
  let incomplete = false;
  for (let index = start; index < nodes.length; index++) {
    const node = nodes[index];
    if (node.id.length > 512 || (node.parentId?.length ?? 0) > 512) {
      incomplete = true;
      continue;
    }
    const item = { id: node.id, title: node.title.slice(0, 240), kind: node.kind,
      hasChildren: node.hasChildren, parentId: node.parentId, ...(node.noteTarget ? { noteTarget: true } : {}),
      ...(node.wikiTarget ? { wikiTarget: true } : {}),
      ...(node.meta?.statusText ? { status: String(node.meta.statusText).slice(0, 64) } : {}) };
    remaining -= Buffer.byteLength(JSON.stringify(item), 'utf8') + 1;
    if (remaining < 0) return { items, after: items.at(-1)?.id, incomplete };
    items.push(item);
  }
  return { items, incomplete };
}

export function legacyDirectory(nodes: KnowledgeNode[]) {
  return projectNodes(nodes.slice(0, 2000), 0).items;
}

export async function pageDirectory({
  scope, cursor, nativePages, fetchPage,
}: {
  scope: string;
  cursor: Cursor;
  nativePages: boolean;
  fetchPage(providerCursor?: string): Promise<KnowledgeTreePage>;
}) {
  if (!cursor.after) clearSnapshot(scope);
  const cached = !nativePages && cursor.after ? snapshots.get(scope)?.tree : undefined;
  const tree = cached ?? await fetchPage(cursor.provider);
  const stamp = nativePages ? hash(JSON.stringify(tree.items.map(item => item.id))) : undefined;
  if (stamp && cursor.previousPage === stamp && !cursor.after) return { items: [], incomplete: true };
  const start = cursor.after ? tree.items.findIndex(node => node.id === cursor.after) + 1 : 0;
  if (cursor.after && start === 0) return;
  const { items, after, incomplete } = projectNodes(tree.items, start);
  if (after && !nativePages && !cached) saveSnapshot(scope, tree);
  if (!after) clearSnapshot(scope);
  let nextCursor;
  if (after) {
    nextCursor = encodeCursor(scope, { provider: cursor.provider, after, previousPage: cursor.previousPage });
  } else if (tree.nextCursor) {
    nextCursor = encodeCursor(scope, { provider: tree.nextCursor, previousPage: stamp });
  }
  return { items, nextCursor, incomplete: tree.incomplete === true || incomplete };
}

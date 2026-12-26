import { parseMessageToolUse } from '@cindy/maker-shared/message-normalize';
import { isSubagentParentToolUseId } from '@cindy/maker-shared/message-render';
import { extractTurnFiles, isDeliveryTool } from '@cindy/maker-shared/payload-summary';
import { and, asc, like, eq, gt, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { messages } from '../localDb/schema.js';
import type * as schema from '../localDb/schema.js';
type Db = BetterSQLite3Database<typeof schema>;
function parse(raw: string | null) {
  try { return raw ? JSON.parse(raw) : null; } catch { return null; }
}

export async function readTurnDeliveries(db: Db, sessionId: string, start: number, end: number) {
  const scope = and(eq(messages.sessionId, sessionId), isNull(messages.rewindAt),
    gt(messages.createdAt, start), lte(messages.createdAt, end));
  const columns = { content: messages.content, toolUseId: messages.toolUseId, meta: messages.agentMeta, at: messages.createdAt };
  const receipts: Array<{ content: string; toolUseId: string | null; meta: string | null; at: number }> = [];
  const calls: typeof receipts = [];
  for (let page = 0; page < 40; page += 1) {
    const rows = await db.select(columns).from(messages).where(and(scope, eq(messages.role, 'tool_result'),
      like(messages.content, '%xdt_delivered_files%'))).orderBy(asc(messages.createdAt), sql`rowid`).limit(50).offset(page * 50);
    receipts.push(...rows);
    if (rows.length < 50) break;
  }
  const ids = [...new Set(receipts.flatMap(r => r.toolUseId ? [r.toolUseId] : []))];
  if (!ids.length) return [];
  for (let i = 0; i < ids.length; i += 100) {
    calls.push(...await db.select(columns).from(messages).where(and(scope, eq(messages.role, 'tool_use'),
      inArray(messages.toolUseId, ids.slice(i, i + 100)))));
  }
  const files = new Map<string, string>();
  for (const receipt of receipts) {
    const matches = calls.filter(c => c.toolUseId === receipt.toolUseId && c.at <= receipt.at);
    if (matches.length !== 1) continue;
    const call = matches[0]!;
    if ([call, receipt].some(entry => {
      const meta = parse(entry.meta);
      return meta?.parentToolUseId || meta?.parent_tool_use_id || meta?.failedSamplingAttempt || meta?.botPrivateReply
        || (typeof meta?.parentUuid === 'string' && isSubagentParentToolUseId(meta.parentUuid));
    })) continue;
    const content = parse(call.content);
    const tool = parseMessageToolUse({ role: 'tool_use', content });
    const name = typeof content?.mcpToolName === 'string' && content.mcpToolName.trim() ? content.mcpToolName : tool.toolName;
    if (!isDeliveryTool(name)) continue;
    const value = parse(receipt.content);
    for (const file of extractTurnFiles(name, typeof value === 'string' ? value : receipt.content)) {
      if (!new URL(file.url).searchParams.has('remoteHostId')) files.set(file.path, file.url);
    }
  }
  return [...files.values()];
}

import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { APPLICATION_ID, FORMAT_VERSION } from "./sqlite-store.ts";
import { BOT_SQLITE_FILENAME, requirePrivateDirectory, requirePrivateFile } from "./storage-migration.ts";
import { requireValue } from "./store.ts";

// 先在覆盖索引筛选行种类，仅执行与轮次需要读取状态。即使房间引用损坏也不漏算孤立的执行。
// 不把标识、正文、回执、时间或原始行带出 SQLite。
const countsSql = `
  WITH work_rooms AS (
    SELECT DISTINCT owner_key, room_id FROM room_rows INDEXED BY room_rows_order
    WHERE kind IN ('executions', 'rounds')
  ), work AS (
    SELECT r.kind, r.parent, r.number,
      json_extract(r.payload, '$.status') AS status,
      json_type(r.payload, '$.stopRequested') AS stop,
      json_extract(r.payload, '$.leaseUntil') AS lease,
      json_type(r.payload, '$.leaseUntil') AS leaseType,
      json_type(r.payload, '$.cancelled') AS cancelled,
      json_extract(r.payload, '$.deferredUntil') AS deadline,
      json_type(r.payload, '$.deferredUntil') AS deadlineType
    FROM work_rooms AS room CROSS JOIN room_rows AS r
    WHERE r.owner_key = room.owner_key AND r.room_id = room.room_id
      AND r.kind IN ('executions', 'rounds')
  ), classified AS (
    SELECT CASE
      WHEN parent <> '' THEN 'invalid'
      WHEN kind = 'rounds' THEN CASE
        WHEN cancelled IS NULL OR cancelled NOT IN ('true', 'false') THEN 'invalid'
        WHEN cancelled = 'true' OR deadlineType IS NULL THEN 'ignored'
        WHEN deadlineType <> 'integer' OR deadline NOT BETWEEN 0 AND 9007199254740991 THEN 'invalid'
        WHEN deadline <= $now THEN 'due' ELSE 'deferred' END
      WHEN leaseType IS NOT 'integer' OR lease NOT BETWEEN 0 AND 9007199254740991 OR number IS NOT lease THEN 'invalid'
      WHEN stop IS NOT NULL AND (stop <> 'true' OR status IS NOT 'running') THEN 'invalid'
      WHEN status = 'queued' THEN 'queued'
      WHEN status = 'running' AND stop = 'true' THEN
        CASE WHEN lease <= $now THEN 'expiredStopping' ELSE 'stopping' END
      WHEN status = 'running' THEN CASE WHEN lease <= $now THEN 'expired' ELSE 'running' END
      WHEN status IN ('completed', 'cancelled', 'failed') THEN 'ignored'
      ELSE 'invalid' END AS bucket
    FROM work
  )
  SELECT bucket, count(*) AS total FROM classified GROUP BY bucket`;

// SQLite 即使只读打开 WAL 也可能创建共享内存文件。现有 BOT 只接受 DELETE 日志格式。
function checkRollbackJournalHeader(filename: string) {
  requirePrivateFile(filename);
  const fd = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    // SQLite 文件头第 18、19 字节为写入与读取格式，1 表示回滚日志，2 表示 WAL。
    const format = Buffer.alloc(2);
    requireValue(readSync(fd, format, 0, 2, 18) === 2 && format[0] === 1 && format[1] === 1,
      500, "INVALID_STORE");
    return fstatSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** 本机一次性观察已提交的执行，不获取或移除写锁，也不为切换预留空闲期。 */
export function readBotWorkCounts(directory: string, now?: number) {
  requirePrivateDirectory(directory);
  const filename = path.join(directory, BOT_SQLITE_FILENAME);
  const initial = checkRollbackJournalHeader(filename);
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  const db = new DatabaseSync(filename, { readOnly: true, timeout: 0 });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY; BEGIN");
    requireValue(
      db.prepare("PRAGMA application_id").get()?.application_id === APPLICATION_ID &&
      db.prepare("PRAGMA user_version").get()?.user_version === FORMAT_VERSION &&
      db.prepare("PRAGMA journal_mode").get()?.journal_mode === "delete" &&
      db.prepare(`SELECT count(*) AS n FROM sqlite_schema
        WHERE type='table' AND name IN ('metadata', 'owners', 'rooms', 'room_rows')`).get()?.n === 4 &&
      db.prepare(`SELECT 1 FROM metadata WHERE id = 1 AND json_extract(payload, '$.version') = 1
        AND (imported = 1 OR EXISTS (SELECT 1 FROM owners))`).get(),
      500, "INVALID_STORE",
    );
    const totals = { queued: 0, running: 0, stopping: 0, expired: 0, expiredStopping: 0, deferred: 0, due: 0 };
    for (const { bucket, total } of db.prepare(countsSql).all({ $now: now ?? Date.now() })) {
      if (bucket === "ignored") continue;
      requireValue(typeof bucket === "string" && Object.hasOwn(totals, bucket) &&
        typeof total === "number" && Number.isSafeInteger(total), 500, "INVALID_STORE");
      totals[bucket as keyof typeof totals] = total;
    }
    db.exec("ROLLBACK");
    requirePrivateDirectory(directory);
    requirePrivateFile(filename);
    const current = lstatSync(filename);
    requireValue(current.ino === initial.ino && current.dev === initial.dev, 500, "INVALID_STORE");
    return totals;
  } finally {
    db.close();
  }
}

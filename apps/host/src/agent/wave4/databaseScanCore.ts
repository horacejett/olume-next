// Copyright 2026 XD Inc. Apache-2.0. makecindy/cindy v0.1.198 @ 23943ceee2a77fbf81c8e54632be8f6198dde623
// OLUME 适配自 apps/host/src/agent/wave4/databaseScanCore.ts。保留隔离库硬链接检查和驻留交接。
import { spawn } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { projectToolResultPresentation } from '../../../../../packages/maker-shared/src/toolResultCompaction.js';
import { createIpcError } from '../../../../desktop/src/shared/ipc-errors.js';
import { DB_SLIMMING_SCAN_SQL, type DbSlimmingScanRequest, type ScanAggregateRow as BaseScanAggregateRow } from '../../../../desktop/src/main/localDb/dbSlimmingScanCore.js';
import { isSqliteCorruption } from '../../../../desktop/src/main/localDb/client/sqliteCorruption.js';
import { extractToolResultDiagnostics, sanitizeToolResultDiagnostics } from './toolResultDiagnostics.js';
import {
  ACTIVE_BOT_TOOL_RESULT_COMPACT_MIN_BYTES, BOT_CONTEXT_BOUNDARIES_CTE_SQL,
  compactStoredToolResult, compactToolCardResultWithProjection,
} from './toolResultProjection.js';

// apps/desktop/src/main/localDb/dbSlimmingProcessProtocol.ts 和 dbSlimmingScan.ts。
// 旧库无可回收项时沿用已有结果形状。
interface ScanAggregateRow extends BaseScanAggregateRow {
  auxReclaimableCount?: number;
  auxReclaimableBytes?: number;
}

const DB_SLIMMING_TOOL_RESULT_MIN_BYTES = 8 * 1024;
const phase = channel('cindy.host.database-scan');
const driver = createRequire(import.meta.url);
const program = `
const fs = require('node:fs');
const __name = (fn, name) => Object.defineProperty(fn, "name", { configurable: true, value: name });
const sanitizeToolResultDiagnostics = ${sanitizeToolResultDiagnostics.toString()};
const extractToolResultDiagnostics = ${extractToolResultDiagnostics.toString()};
const projectToolResultPresentation = ${projectToolResultPresentation.toString()};
const compactToolCardResultWithProjection = ${compactToolCardResultWithProjection.toString()};
const compactToolCardResult = (text, limit, diagnostics, preservePresentation) =>
  compactToolCardResultWithProjection(text, limit, diagnostics, projectToolResultPresentation, preservePresentation);
const ACTIVE_BOT_TOOL_RESULT_COMPACT_MIN_BYTES = ${ACTIVE_BOT_TOOL_RESULT_COMPACT_MIN_BYTES};
const compactStoredToolResult = ${compactStoredToolResult.toString()};
// 驻留子进程失去 Host 后立即退出，交接方须等内核释放只读锁。
process.once('message', async ({ driver, file, identity, sql, boundariesCte, minBytes, cutoff, active, observer }) => {
  function check(path = file, expected = identity) {
    const stat = fs.lstatSync(path, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || fs.realpathSync.native(path) !== path ||
        [stat.dev, stat.ino, stat.birthtimeNs].join('/') !== expected) throw Error();
  }
  try {
    const Database = require(driver);
    let lease;
    if (observer) {
      // 先取得共享观察锁，再打开合成库。关闭数据库后才允许下一实例通过排他检查。
      process.once('disconnect', () => process.exit(1));
      check(observer.file, observer.identity);
      lease = new Database(observer.file, { readonly: true, fileMustExist: true, timeout: 0 });
      lease.exec('BEGIN; SELECT name FROM sqlite_schema');
      check(observer.file, observer.identity);
      if (!process.connected) process.exit(1);
      // 暂停在加锁前的旧子进程即便恢复，也须在持锁后收到原 Host 的授权才能读库。
      const approved = new Promise(resolve => process.once('message', resolve));
      process.send('observing', error => { if (error) process.exit(1); });
      if (await approved !== 'observe') process.exit(1);
    }
    check();
    const db = new Database(file, { readonly: true, fileMustExist: true });
    let row;
    try {
      check();
      db.pragma('trusted_schema = OFF');
      db.pragma('query_only = ON');
      const prep = (query) => {
        const statement = db.prepare(query);
        if (!statement.readonly || !db.readonly) throw Error();
        return statement;
      };
      const statement = prep(sql);
      // 每轮读取固定在同一份快照内，领取前重新扫描，不跨轮次持有读锁。
      const scan = db.transaction(() => {
        const base = statement.get(cutoff, cutoff, active, cutoff);
        const hasTable = (name) => prep("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
        const hasCol = (table, col) => hasTable(table) && prep("PRAGMA table_info('" + table + "')").all().some(c => c.name === col);
        const readPair = (query, ...params) => {
          const pair = prep(query).get(...params);
          return { count: Number(pair.count ?? 0), bytes: Number(pair.bytes ?? 0) };
        };
        const chatCache = hasTable('chat_cache_messages')
          ? readPair('SELECT COUNT(*) AS count, COALESCE(SUM(length(CAST(payload AS BLOB))), 0) AS bytes FROM chat_cache_messages')
          : { count: 0, bytes: 0 };
        const hasBotBoundaryCols = hasCol('sessions', 'source') && hasCol('messages', 'created_at');
        const toolResults = { count: 0, bytes: 0 };
        if (hasBotBoundaryCols) {
          const excludeTargetTasks = active === 1 && hasCol('sessions', 'updated_at');
          const rows = prep(
            boundariesCte +
            " SELECT m.content, length(CAST(m.content AS BLOB)) AS bytes FROM bot_boundaries b CROSS JOIN messages m ON m.session_id = b.session_id " +
            (excludeTargetTasks ? 'JOIN sessions s ON s.id = b.session_id ' : '') +
            "WHERE m.role = 'tool_result' AND m.created_at < b.boundary_at AND length(CAST(m.content AS BLOB)) >= ? AND m.content NOT GLOB '{\\"type\\":\\"tool_result_compacted\\",\\"version\\":1,*'" +
            (excludeTargetTasks ? ' AND s.updated_at > ?' : ''),
          ).iterate(...(excludeTargetTasks ? [minBytes, cutoff] : [minBytes]));
          const compactedAt = Date.now();
          for (const item of rows) {
            const projected = compactStoredToolResult(
              item.content, item.bytes, compactedAt, extractToolResultDiagnostics, true, compactToolCardResult,
            );
            if (projected === null) continue;
            const bytes = item.bytes - Buffer.byteLength(projected, 'utf8');
            if (bytes <= 0) continue;
            toolResults.count += 1;
            toolResults.bytes += bytes;
          }
        }
        const transcripts = hasBotBoundaryCols && hasTable('subagent_runs') && hasTable('subagent_transcript_entries')
          ? readPair(
            boundariesCte +
            " SELECT COUNT(*) AS count, COALESCE(SUM(length(CAST(e.entry AS BLOB))), 0) AS bytes FROM subagent_transcript_entries e JOIN subagent_runs r ON r.id = e.run_id JOIN bot_boundaries b ON b.session_id = r.session_id WHERE r.status IN ('completed', 'failed', 'stopped') AND COALESCE(r.ended_at, r.updated_at) < b.boundary_at",
          )
          : { count: 0, bytes: 0 };
        const auxReclaimableCount = chatCache.count + toolResults.count + transcripts.count;
        const auxReclaimableBytes = chatCache.bytes + toolResults.bytes + transcripts.bytes;
        return auxReclaimableCount > 0 || auxReclaimableBytes > 0
          ? { ...base, auxReclaimableCount, auxReclaimableBytes }
          : base;
      });
      if (observer) {
        // 仅监测本次合成库。先扫描一次，领取时复读，文件被替换则作废。
        function refresh() {
          try {
            check();
            row = scan();
            check();
          } catch { process.exit(1); }
        }
        const watcher = fs.watch(file, refresh);
        watcher.on('error', () => process.exit(1));
        refresh();
        process.once('message', message => {
          if (message !== 'collect') process.exit(1);
          watcher.close();
          refresh();
          db.close();
          lease.close();
          process.send({ row }, error => process.exit(error ? 1 : 0));
        });
        process.send('reading');
        return;
      }
      process.send('reading');
      row = scan();
    } finally { if (!observer) db.close(); }
    check();
    process.send({ row });
  } catch (error) {
    process.send({ code: error?.code ?? 'FAILED' });
  }
});
process.send('ready');
`;

function valid(row: ScanAggregateRow | undefined): row is ScanAggregateRow {
  const validCount = (n: unknown): boolean => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  const validOptionalCount = (n: unknown): boolean => n === undefined || validCount(n);
  return !!row && [row.activeTaskCount, row.archivedTaskCount, row.deletedTaskCount,
    row.messageCount, row.estimatedMessageBytes].every(validCount)
    && validOptionalCount(row.auxReclaimableCount)
    && validOptionalCount(row.auxReclaimableBytes);
}

export interface ResidentScan {
  observer: { file: string; identity: string };
  ready(pid: number, collect: () => void): void;
}

let busy = false;

export async function runHostDatabaseScan(
  input: DbSlimmingScanRequest, identity: string, signal: AbortSignal, check: () => void,
  reportCorruption: () => void, resident?: ResidentScan,
): Promise<ScanAggregateRow> {
  check();
  signal.throwIfAborted();
  if (!resident && busy) throw createIpcError('PRECONDITION_FAILED', 'Database scan already in progress');
  const sqlite = driver.resolve('better-sqlite3');
  const cwd = tmpdir();
  if (!resident) busy = true;
  try {
    return await new Promise<ScanAggregateRow>((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=commonjs', '-e', program], {
        cwd, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        env: { SystemRoot: process.env.SystemRoot, TMPDIR: cwd, TMP: cwd, TEMP: cwd },
      });
      let sent = false;
      let approved = !resident;
      let reading = false;
      let row: ScanAggregateRow | undefined;
      let failure: Error | undefined;
      const failed = createIpcError('INTERNAL', 'Database scan failed');
      const stop = (error: Error) => {
        if (failure) return;
        failure = error;
        if (child.pid && child.exitCode === null && child.signalCode === null) {
          try { child.kill('SIGKILL'); } catch { failure = failed; }
        }
      };
      const abort = () => stop(createIpcError('PRECONDITION_FAILED', 'Database scan retired'));
      const current = () => {
        if (failure) return false;
        try { check(); return !failure; } catch { abort(); return false; }
      };
      const poll = setInterval(current, 500);
      const armTimeout = () => setTimeout(() => stop(createIpcError('DB_SCAN_TIMEOUT', 'Database scan timed out')), 5 * 60_000);
      let timeout = armTimeout();
      child.on('error', () => stop(failed));
      child.on('message', (message: 'ready' | 'observing' | 'reading' | { row?: ScanAggregateRow; code?: string }) => {
        if (!current()) return;
        if (message === 'ready' && !sent) {
          sent = true;
          try {
            child.send({
              observer: resident?.observer, driver: sqlite, file: input.dbFilePath, identity, sql: DB_SLIMMING_SCAN_SQL,
              boundariesCte: BOT_CONTEXT_BOUNDARIES_CTE_SQL, minBytes: DB_SLIMMING_TOOL_RESULT_MIN_BYTES,
              cutoff: input.archivedBeforeMs, active: input.includeActiveTasks ? 1 : 0,
            }, error => { if (error) stop(failed); });
          } catch { stop(failed); }
        } else if (message === 'observing' && sent && !approved) {
          approved = true;
          try { child.send('observe', error => { if (error) stop(failed); }); }
          catch { stop(failed); }
        } else if (message === 'reading' && sent && approved && !reading) {
          reading = true;
          phase.publish({ phase: 'reading', pid: child.pid });
          if (resident && child.pid) {
            clearTimeout(timeout);
            resident.ready(child.pid, () => {
              if (!current() || !child.connected) return stop(failed);
              timeout = armTimeout();
              try { child.send('collect', error => { if (error) stop(failed); }); }
              catch { stop(failed); }
            });
          }
        } else if (sent && message && typeof message === 'object' && !row) {
          if (isSqliteCorruption(message)) {
            try { reportCorruption(); } catch { return stop(failed); }
            stop(failed);
          } else if (reading && valid(message.row)) row = message.row;
          else stop(failed);
        } else stop(failed);
      });
      child.once('close', code => {
        clearTimeout(timeout);
        clearInterval(poll);
        signal.removeEventListener('abort', abort);
        phase.publish({ phase: 'closed', pid: child.pid });
        if (code === 0 && !failure && row && current()) resolve(row);
        else reject(failure ?? failed);
      });
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    });
  } finally { if (!resident) busy = false; }
}

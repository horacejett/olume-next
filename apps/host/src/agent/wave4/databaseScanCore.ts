// OLUME 修改自 Cindy v0.1.192（Apache-2.0），复用无 Electron 依赖的扫描核心，增加硬链接校验。
import { spawn } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { createIpcError } from '../../../../desktop/src/shared/ipc-errors.js';
import { DB_SLIMMING_SCAN_SQL, type DbSlimmingScanRequest, type ScanAggregateRow } from '../../../../desktop/src/main/localDb/dbSlimmingScanCore.js';
import { isSqliteCorruption } from '../../../../desktop/src/main/localDb/client/sqliteCorruption.js';

const phase = channel('cindy.host.database-scan');
const driver = createRequire(import.meta.url);
const program = String.raw`
const fs = require('node:fs');
// 驻留子进程失去 Host 后立即退出，交接方须等内核释放只读锁。
process.once('message', async ({ driver, file, identity, sql, cutoff, active, observer }) => {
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
      const statement = db.prepare(sql);
      if (!statement.readonly || !db.readonly) throw Error();
      if (observer) {
        // 仅监测本次合成库。先扫描一次，领取时复读，文件被替换则作废。
        function refresh() {
          try {
            check();
            row = statement.get(cutoff, cutoff, active, cutoff);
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
      row = statement.get(cutoff, cutoff, active, cutoff);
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
  return !!row && [row.activeTaskCount, row.archivedTaskCount, row.deletedTaskCount,
    row.messageCount, row.estimatedMessageBytes].every(n => Number.isSafeInteger(n) && n >= 0);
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

import { copyFile, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { MeetingService } from '../service.js';
import { fixture, wav } from './fixture';

const dbPath = 'meetings.sqlite';
// 正式会议 0.1.1 包 service.js 的原始建表语句及版本。
const v1 = { op: 'db.migrate', dbPath, targetVersion: 1, steps: [{
  toVersion: 1, sql: [`CREATE TABLE meetings (
  hash TEXT PRIMARY KEY, title TEXT NOT NULL, originalName TEXT NOT NULL,
  bytes INTEGER NOT NULL, duration REAL NOT NULL, createdAt INTEGER NOT NULL,
  ext TEXT NOT NULL DEFAULT '', state TEXT NOT NULL
)`],
}] };

// db 回归：旧桌面接受新清单却不识别会议请求。已有恢复演练只从支持迁移的宿主开始。
it('旧宿主首次列出历史时保留原库，切换到支持会议但未授权录音的宿主后可重试', async () => {
  const live = await fixture();
  try {
    await live.host.library({ op: 'open' });
    await live.host.library({ op: 'db.open', dbPath });
    expect(await live.host.library(v1)).toMatchObject({ ok: true });
    const version = () => live.host.library({ op: 'db.userVersion', dbPath });
    live.host.send = async () => ({ ok: false, message: '未知的代办类型' });
    const service = new MeetingService(live.host);
    await expect(service.list()).rejects.toThrow('desktopUpdateRequired');
    expect(await version()).toMatchObject({ version: 1 });
    live.host.send = async () => ({ ok: false, errorCode: 'UNSUPPORTED' });
    await expect(service.list()).rejects.toThrow('desktopUpdateRequired');
    expect(await version()).toMatchObject({ version: 1 });
    live.host.send = async (request) => {
      expect(request).toMatchObject({ kind: 'meeting_recording', action: 'status' });
      return { ok: false, errorCode: 'PERMISSION_DENIED' };
    };
    await expect(service.list()).resolves.toEqual([]);
    expect(await version()).toMatchObject({ version: 5 });
  } finally {
    await live.close();
  }
});

it('可在隔离目录恢复升级前的归档，并完整保留升级后记录和共享录音', async () => {
  const live = await fixture();
  const rollback = await fixture();
  const upgraded = await fixture();
  const audio = { name: '交接.wav', bytes: wav(2), duration: 2 };
  const signal = new AbortController().signal;
  const backupDir = path.join(live.libraryRoot, '.cindy-library', 'backups');
  try {
    await live.host.library({ op: 'open' });
    await live.host.library({ op: 'db.open', dbPath });
    expect(await live.host.library(v1)).toMatchObject({ ok: true });
    const deposited = await live.host.send({ kind: 'deposit_media', data: Buffer.from(audio.bytes).toString('base64') });
    const hash = String(deposited.hash);
    const oldSql = (host: typeof live.host) => host.library({ op: 'db.exec', dbPath, sql: 'SELECT title, bytes, ext FROM meetings' });
    expect(await live.host.library({
      op: 'db.exec', dbPath,
      sql: 'INSERT INTO meetings VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      params: [hash, '升级前会议', audio.name, audio.bytes.byteLength, 2, 1700000000000, '.wav', 'ready'],
    })).toMatchObject({ ok: true });

    const previousBackups = new Set(await readdir(backupDir));
    const current = new MeetingService(live.host);
    await expect(current.list()).resolves.toMatchObject([{ hash, title: '升级前会议' }]);
    const migrationBackups = (await readdir(backupDir)).filter(name => !previousBackups.has(name));
    expect(migrationBackups).toHaveLength(1);

    const imported = (await current.importLegacy({
      id: 'after-upgrade', title: '升级后新增会议', createdAt: 1720000000000, durationMs: 2000,
      transcript: { text: '交接录音', segments: [{ text: '交接录音', startMs: 0, endMs: 1300, speaker: '1' }] },
      speakers: { '1': '原称呼' },
    }, audio, signal)).meeting;
    await current.rename(hash, '升级后改名');
    await current.summaries.renameSpeaker(imported.hash, '1', '复核人');
    expect(await live.host.library(v1)).toMatchObject({ ok: false, errorCode: 'DB_MIGRATION_CONFLICT' });

    expect(await live.host.library({ op: 'db.backup', dbPath, label: 'post-upgrade' })).toMatchObject({ ok: true });
    const currentBackup = (await readdir(backupDir)).find(name => name.startsWith('post-upgrade-'));
    expect(currentBackup).toBeDefined();
    for (const [target, backup] of [[rollback, migrationBackups[0]], [upgraded, currentBackup!]] as const) {
      expect(await target.host.library({ op: 'open' })).toMatchObject({ ok: true });
      await copyFile(path.join(backupDir, backup), path.join(target.libraryRoot, dbPath));
      await copyFile(live.mediaPath(hash + '.wav'), target.mediaPath(hash + '.wav'));
      target.owned.add(hash);
    }

    expect(await rollback.host.library({ op: 'db.open', dbPath })).toMatchObject({ ok: true });
    expect(await rollback.host.library(v1)).toMatchObject({ ok: true });
    expect(await oldSql(rollback.host)).toMatchObject({
      ok: true, rows: [{ title: '升级前会议', bytes: audio.bytes.byteLength, ext: '.wav' }],
    });
    expect(await readFile(rollback.mediaPath(hash + '.wav'))).toEqual(Buffer.from(audio.bytes));

    const restored = new MeetingService(upgraded.host);
    await expect(restored.detail(hash)).resolves.toMatchObject({ title: '升级后改名' });
    await expect(restored.detail(imported.hash)).resolves.toMatchObject({
      title: '升级后新增会议', mediaHash: hash, speakers: { '1': '复核人' },
      transcription: { transcript: { text: '交接录音' } },
    });
    await restored.delete(hash);
    expect(upgraded.owned.has(hash)).toBe(true);
    expect(await readFile(upgraded.mediaPath(hash + '.wav'))).toEqual(Buffer.from(audio.bytes));
  } finally {
    await Promise.all([live.close(), rollback.close(), upgraded.close()]);
  }
});

import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MeetingService } from '../service.js';
import { asrFixture, asrConfig, fakeToken } from './asr-fixture';
import { gate, wav } from './fixture';

type Fixture = Awaited<ReturnType<typeof asrFixture>>;
const fixtures: Fixture[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const f of fixtures.splice(0)) await f.close();
});
async function setup() {
  const f = await asrFixture();
  fixtures.push(f);
  const service = new MeetingService(f.host);
  const { meeting } = await service.importAudio(
    { name: 'synthetic.wav', bytes: wav(), duration: 1 },
    new AbortController().signal,
  );
  return { f, service, hash: meeting.hash };
}
async function settled(service: MeetingService, hash: string) {
  await service.transcriptions.jobs.get(hash)?.done;
  return (await service.detail(hash))?.transcription;
}

describe('会议转写完整候选：真实 Library 和统一槽，合成音频 / fake HTTP', () => {
  it('完成稿先落盘时，排队中的取消不能把完成状态覆盖为中断', async () => {
    const { f, service, hash } = await setup();
    const held = gate();
    const original = f.host.library;
    f.host.library = async request => {
      const result = await original(request);
      if (String(request.sql).includes("state = 'completed'")) await held.block();
      return result;
    };
    await service.transcriptions.start(hash, asrConfig);
    await held.entered;
    const cancelling = service.transcriptions.cancel(hash);
    held.release();
    await cancelling;
    expect(await settled(service, hash)).toMatchObject({state: 'completed', transcript: {text: '合成转写结果'}});
    expect(f.asr.aborted).toBe(0);
  });
  it('备份 schema 1 后原样升级；旧插件直接降级会被拒绝', async () => {
    const f = await asrFixture();
    fixtures.push(f);
    await f.host.library({ op: 'open' });
    await f.host.library({ op: 'db.open', dbPath: 'meetings.sqlite' });
    const step = {
      toVersion: 1,
      sql: [
        `CREATE TABLE meetings (hash TEXT PRIMARY KEY, title TEXT NOT NULL, originalName TEXT NOT NULL, bytes INTEGER NOT NULL, duration REAL NOT NULL, createdAt INTEGER NOT NULL, ext TEXT NOT NULL DEFAULT '', state TEXT NOT NULL)`,
      ],
    };
    expect(
      await f.host.library({
        op: 'db.migrate',
        dbPath: 'meetings.sqlite',
        targetVersion: 1,
        steps: [step],
      }),
    ).toMatchObject({ ok: true });
    await f.host.library({
      op: 'db.exec',
      dbPath: 'meetings.sqlite',
      sql: 'INSERT INTO meetings VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      params: ['a'.repeat(64), '原归档', 'old.wav', 100, 1, 1, '.wav', 'ready'],
    });
    const backupRoot = join(f.root, 'libraries', 'olume-meetings', '.cindy-library', 'backups');
    const oldBackups = await readdir(backupRoot);
    const service = new MeetingService(f.host);
    expect((await service.list())[0]).toMatchObject({ title: '原归档', state: 'ready' });
    const newBackups = await readdir(backupRoot);
    expect(newBackups.filter(name => !oldBackups.includes(name))).toEqual([
      expect.stringMatching(/^pre-migrate-\d+-\d+\.db$/),
    ]);
    expect((await new MeetingService(f.host).list())[0]).toMatchObject({ title: '原归档' });
    expect((await readdir(backupRoot)).sort()).toEqual(newBackups.sort());
    expect(f.fetchImpl).not.toHaveBeenCalled();
    expect(
      await f.host.library({
        op: 'db.migrate',
        dbPath: 'meetings.sqlite',
        targetVersion: 1,
        steps: [step],
      }),
    ).toMatchObject({ ok: false });
  });
  it('显式提交后后台上传，列表不阻塞；保存真实分段，重启仍可读且不再次请求', async () => {
    const { f, service, hash } = await setup();
    f.asr.hold = true;
    await service.transcriptions.start(hash, asrConfig);
    await vi.waitFor(() => expect(f.fetchImpl).toHaveBeenCalledTimes(1));
    expect((await service.list())[0].transcriptionState).toBe('running');
    const [url, init] = f.fetchImpl.mock.calls[0];
    expect(url).toBe('https://asr.example.invalid/prefix/v1/audio/transcriptions');
    expect(init.headers.Authorization).toBe(`Bearer ${fakeToken}`);
    f.release();
    expect(await settled(service, hash)).toMatchObject({
      state: 'completed',
      transcriptModel: 'synthetic-asr',
      transcript: { segments: [{ startMs: 125, endMs: 875, speaker: 'A' }] },
    });
    const restored = new MeetingService(f.host);
    expect((await restored.detail(hash))?.transcription?.state).toBe('completed');
    expect(f.fetchImpl).toHaveBeenCalledTimes(1);
    expect(f.owned.has(hash)).toBe(true);
  });
  it('HTTP 401 保留旧稿与原模型来源，用户重试才再次提交；纯文本不伪造分段', async () => {
    const { f, service, hash } = await setup();
    await service.transcriptions.start(hash, asrConfig);
    const old = await settled(service, hash);
    f.asr.status = 401;
    await service.transcriptions.start(hash, { ...asrConfig, model: 'changed-model' });
    expect(await settled(service, hash)).toMatchObject({
      state: 'error',
      errorCode: 'AUTH_REJECTED',
      transcript: old?.transcript,
      transcriptModel: 'synthetic-asr',
    });
    expect(f.fetchImpl).toHaveBeenCalledTimes(2);
    f.asr.status = 200;
    f.asr.body = { text: '只有全文' };
    await service.transcriptions.start(hash, { ...asrConfig, format: 'json' });
    expect(await settled(service, hash)).toMatchObject({
      state: 'completed',
      transcript: { text: '只有全文', segments: [] },
    });
  });
  it('真实取消穿过统一槽和网络槽到 HTTP AbortSignal，音频保留；允许显式重试', async () => {
    const { f, service, hash } = await setup();
    f.asr.hold = true;
    await service.transcriptions.start(hash, asrConfig);
    await vi.waitFor(() => expect(f.fetchImpl).toHaveBeenCalledTimes(1));
    await service.transcriptions.cancel(hash);
    expect(f.asr.aborted).toBe(1);
    expect(await settled(service, hash)).toMatchObject({
      state: 'cancelled',
      errorCode: 'CANCELLED',
    });
    expect(f.owned.has(hash)).toBe(true);
    f.asr.hold = false;
    await service.transcriptions.start(hash, asrConfig);
    expect((await settled(service, hash))?.state).toBe('completed');
  });
  it('删除先持久化墓碑，取消后晚到结果不能重建逐字稿', async () => {
    const { f, service, hash } = await setup();
    f.asr.hold = true;
    f.asr.late = true;
    await service.transcriptions.start(hash, asrConfig);
    await vi.waitFor(() => expect(f.fetchImpl).toHaveBeenCalledTimes(1));
    const deletion = service.delete(hash);
    await vi.waitFor(() => expect(f.asr.aborted).toBe(1));
    expect((await service.detail(hash))?.state).toBe('deleting');
    f.release();
    await deletion;
    expect(await service.detail(hash)).toBeUndefined();
    expect((await service.sql('SELECT * FROM transcriptions')).rows).toEqual([]);
  });
  it('重启将未知结果标为中断，不自动重发；写入失败时旧稿可读', async () => {
    const { f, service, hash } = await setup();
    await service.transcriptions.start(hash, asrConfig);
    const old = await settled(service, hash);
    f.control.failWrite = (request) => String(request.sql).includes("state = 'completed'");
    await service.transcriptions.start(hash, asrConfig);
    expect(await settled(service, hash)).toMatchObject({
      state: 'interrupted',
      transcript: old?.transcript,
    });
    f.control.failWrite = () => false;
    expect((await new MeetingService(f.host).detail(hash))?.transcription?.state).toBe(
      'interrupted',
    );
    expect(f.fetchImpl).toHaveBeenCalledTimes(2);
  });
  it.each(['token', 'media', 'connection', 'mime'] as const)(
    '已有授权边界 %s 不满足时没有 HTTP 出站',
    async (kind) => {
      const { f, service, hash } = await setup();
      if (kind === 'token') f.asr.token = false;
      if (kind === 'media') f.owned.delete(hash);
      if (kind === 'mime') f.asr.mime = 'image/png';
      await service.transcriptions.start(
        hash,
        kind === 'connection'
          ? { ...asrConfig, endpoint: 'https://other.example.invalid/v1' }
          : asrConfig,
      );
      expect((await settled(service, hash))?.state).toBe('error');
      expect(f.fetchImpl).not.toHaveBeenCalled();
    },
  );
});

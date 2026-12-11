import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AUDIO_TRANSCRIPTION_TIMEOUT_MS,
  GhostAudioTranscription,
  parseAudioTranscript,
  type AudioTranscriptionDeps,
} from '../audioTranscription';
import type { InstalledGhost } from '../../../shared/ghost';

function setup() {
  let owner = 'owner-a';
  let boundary = false;
  const ghost: InstalledGhost = {
    manifest: {
      schemaVersion: 3,
      id: 'meetings',
      name: '会议',
      version: '1.0.0',
      entry: 'main.js',
      kind: 'chip',
      cindy: { media: ['deposit'] },
      network: {
        hosts: [],
        secrets: [],
        connections: [
          {
            key: 'asr',
            label: '文件转写',
            inject: { header: 'Authorization', format: 'Bearer {value}' },
          },
        ],
      },
    },
    dir: '/synthetic/meetings',
    enabled: true,
    approval: { state: 'approved', revision: '00000000-0000-4000-8000-000000000001' },
  };
  const fetch = vi.fn<NonNullable<AudioTranscriptionDeps['fetch']>>(async () => ({
    ok: true as const,
    status: 200,
    headers: {},
    body: '{"text":"合成结果","segments":[{"start":0.2,"end":0.8,"text":"合成结果"}]}',
  }));
  const service = new GhostAudioTranscription({
    getGhost: () => ghost,
    getOwnerScopeKey: () => owner,
    isOwnerBoundaryPending: () => boundary,
    fetch,
  });
  const request = {
    connectionKey: 'asr',
    kind: 'transcribe_audio',
    runId: 'run-1',
    hash: 'a'.repeat(64),
    endpoint: 'https://asr.example.invalid/v1',
    model: 'synthetic',
    format: 'verbose_json',
  };
  return {
    service,
    ghost,
    request,
    fetch,
    setOwner: (value: string) => {
      owner = value;
    },
    setBoundary: (value: boolean) => {
      boundary = value;
    },
  };
}

afterEach(() => vi.useRealTimers());
describe('统一文件转写候选', () => {
  it.each(['timeout', 'stop'] as const)(
    '虚拟时间超时或生命周期停止 %s 实际中止传输',
    async (mode) => {
      vi.useFakeTimers();
      const f = setup();
      f.fetch.mockImplementation(async (_id, _request, signal) => {
        await new Promise<void>((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new Error('已中断')), { once: true }),
        );
        throw new Error('不会完成');
      });
      const pending = f.service.handle('meetings', f.request);
      await Promise.resolve();
      expect(f.service.hasInflightWork('meetings')).toBe(true);
      if (mode === 'timeout') await vi.advanceTimersByTimeAsync(AUDIO_TRANSCRIPTION_TIMEOUT_MS);
      else f.service.abort('meetings');
      expect(await pending).toMatchObject({
        ok: false,
        errorCode: mode === 'timeout' ? 'TIMEOUT' : 'CANCELLED',
      });
      expect(f.fetch.mock.calls[0][2].aborted).toBe(true);
      expect(f.service.hasInflightWork()).toBe(false);
    },
  );
  it('已完成运行的取消不宣称撤回成功，安装批准版本变化隔离回执', async () => {
    const f = setup();
    await f.service.handle('meetings', f.request);
    expect(
      await f.service.handle('meetings', { kind: 'cancel_audio_transcription', runId: 'run-1' }),
    ).toMatchObject({ ok: true, cancelled: false });
    f.ghost.approval = { state: 'approved', revision: '00000000-0000-4000-8000-000000000002' };
    expect(
      await f.service.handle('meetings', { kind: 'cancel_audio_transcription', runId: 'run-1' }),
    ).toMatchObject({ ok: false, errorCode: 'NOT_FOUND' });
    await f.service.handle('meetings', f.request);
    expect(f.fetch).toHaveBeenCalledTimes(2);
  });
  it('同插件在途单飞，换批准版本后迟到结果拒绝', async () => {
    const f = setup();
    let release!: () => void;
    f.fetch.mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { ok: true, status: 200, headers: {}, body: '{"text":"迟到"}' };
    });
    const pending = f.service.handle('meetings', f.request);
    await Promise.resolve();
    expect(await f.service.handle('meetings', { ...f.request, runId: 'run-2' })).toMatchObject({
      ok: false,
      errorCode: 'BUSY',
    });
    f.ghost.approval = { state: 'approved', revision: '00000000-0000-4000-8000-000000000002' };
    release();
    expect(await pending).toMatchObject({ ok: false, errorCode: 'PERMISSION_DENIED' });
  });
  it('超出回执 TTL 后明确允许新提交，不承诺永久或跨重启幂等', async () => {
    vi.useFakeTimers();
    const f = setup();
    await f.service.handle('meetings', f.request);
    await vi.advanceTimersByTimeAsync(15 * 60_000 + 1);
    await f.service.handle('meetings', f.request);
    expect(f.fetch).toHaveBeenCalledTimes(2);
  });
  it('回执缓存满时重复查询仍复用原结果，只有新运行才淘汰旧结果', async () => {
    const f = setup();
    for (let i = 0; i < 64; i++)
      await f.service.handle('meetings', { ...f.request, runId: `run-${i}` });
    await f.service.handle('meetings', { ...f.request, runId: 'run-0' });
    expect(f.fetch).toHaveBeenCalledTimes(64);
    await f.service.handle('meetings', { ...f.request, runId: 'run-64' });
    expect(f.fetch).toHaveBeenCalledTimes(65);
  });
  it('只上传归属 hash、显式模型和规范化端点，保留真实时间戳', async () => {
    const f = setup();
    expect(await f.service.handle('meetings', f.request)).toMatchObject({
      ok: true,
      kind: 'audio_transcription',
      runId: 'run-1',
      transcript: { text: '合成结果', segments: [{ startMs: 200, endMs: 800, text: '合成结果' }] },
    });
    expect(f.fetch.mock.calls[0][1]).toMatchObject({
      url: 'https://asr.example.invalid/v1/audio/transcriptions',
      method: 'POST',
      upload: {
        hashes: ['a'.repeat(64)],
        field: 'file',
        fields: { model: 'synthetic', response_format: 'verbose_json' },
      },
    });
  });
  it('未声明媒体寄存时不读取音频或调用服务', async () => {
    const f = setup();
    delete f.ghost.manifest.cindy;
    expect(await f.service.handle('meetings', f.request)).toMatchObject({
      ok: false,
      errorCode: 'PERMISSION_DENIED',
    });
    expect(f.fetch).not.toHaveBeenCalled();
  });
  it.each([
    'http://localhost/v1',
    'https://asr.example.invalid:8443',
    'https://secret@asr.example.invalid',
    'https://asr.example.invalid/v1?key=x',
  ])('拒绝不合法端点 %s', async (endpoint) => {
    const f = setup();
    expect(await f.service.handle('meetings', { ...f.request, endpoint })).toMatchObject({
      ok: false,
      errorCode: 'INVALID_PARAMS',
    });
    expect(f.fetch).not.toHaveBeenCalled();
  });
  it('同 owner/插件/运行 id 重复请求不重复计费，改变相同 id 的参数拒绝', async () => {
    const f = setup();
    const first = await f.service.handle('meetings', f.request);
    expect(await f.service.handle('meetings', f.request)).toEqual(first);
    expect(f.fetch).toHaveBeenCalledTimes(1);
    expect(await f.service.handle('meetings', { ...f.request, model: 'other' })).toMatchObject({
      ok: false,
      errorCode: 'INVALID_PARAMS',
    });
  });
  it('取消实际触发传输 AbortSignal，另一插件或 owner 不能取消该运行', async () => {
    const f = setup();
    let started!: (signal: AbortSignal) => void;
    const ready = new Promise<AbortSignal>((resolve) => {
      started = resolve;
    });
    f.fetch.mockImplementation(async (_id, _request, signal) => {
      started(signal);
      await new Promise<void>((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(new Error('已中断')), { once: true }),
      );
      throw new Error('不会完成');
    });
    const pending = f.service.handle('meetings', f.request);
    const signal = await ready;
    const cancel = { kind: 'cancel_audio_transcription', runId: 'run-1' };
    await f.service.handle('another-plugin', cancel);
    expect(signal.aborted).toBe(false);
    f.setOwner('owner-b');
    await f.service.handle('meetings', cancel);
    expect(signal.aborted).toBe(false);
    f.setOwner('owner-a');
    expect(await f.service.handle('meetings', cancel)).toMatchObject({ ok: true, cancelled: true });
    expect(signal.aborted).toBe(true);
    expect(await pending).toMatchObject({ ok: false, errorCode: 'CANCELLED' });
  });
  it('账号或安装边界变化后不发布迟到结果，生命周期停止中断真实信号', async () => {
    const f = setup();
    f.fetch.mockImplementation(async () => {
      f.setBoundary(true);
      return { ok: true, status: 200, headers: {}, body: '{"text":"迟到"}' };
    });
    expect(await f.service.handle('meetings', f.request)).toMatchObject({
      ok: false,
      errorCode: 'PERMISSION_DENIED',
    });
  });
  it('纯文本和合法静音不伪造时间轴，畸形响应与时间戳拒绝', () => {
    expect(parseAudioTranscript('{"text":"只有全文"}')).toEqual({ text: '只有全文', segments: [] });
    expect(parseAudioTranscript('{"text":""}')).toEqual({ text: '', segments: [] });
    for (const text of [
      '{}',
      'not json',
      '{"text":"x","segments":[{"start":-1,"text":"x"}]}',
      '{"text":"x","segments":[{"start":2,"end":1,"text":"x"}]}',
    ]) {
      expect(() => parseAudioTranscript(text)).toThrow();
    }
  });
});

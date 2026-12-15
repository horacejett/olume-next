import { EventEmitter } from 'node:events';
import { appendFile, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { BrowserWindow } from 'electron';
import type { AsrSegment } from '@cindy/voice-input-core';
import { describe, expect, it, vi } from 'vitest';
import { MeetingRecordingController } from '../../../apps/desktop/src/main/meeting-recording/controller';
import { MeetingService } from '../service.js';
import { MAX_BYTES } from '../audio.js';
import { asrConfig, asrFixture } from './asr-fixture';
import { gate } from './fixture';

class RecorderWindow extends EventEmitter {
  webContents = { id: 123, send: vi.fn() };
  visible = false;
  destroyed = false;
  focus = vi.fn();
  isDestroyed = () => this.destroyed;
  isFocused = () => this.visible;
  isMinimized = () => false;
  isVisible = () => this.visible;
  show = () => { this.visible = true; };
  destroy = () => {
    this.destroyed = true;
    this.emit('closed');
  };
}

function setup(
  microphoneAllowed = async () => true,
  live?: ConstructorParameters<typeof MeetingRecordingController>[2],
  root?: string,
) {
  const window = new RecorderWindow();
  const recorder = new MeetingRecordingController(() => window as unknown as BrowserWindow, microphoneAllowed, live, root ? () => root : undefined);
  let current = true;
  return {
    recorder, window,
    request: (action: unknown, id?: unknown, range?: { offset?: unknown; length?: unknown }) =>
      recorder.request('owner-a:meetings', () => current, action, id, range),
    revoke: () => { current = false; },
  };
}

// 合成容器头，仅验证主进程分块、归档 MIME、ASR 文件和结果的字节合同。
const webm = Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d, 1, 2, 3, 4);

describe('桌面会议录音宿主', () => {
  it('从受信窗口分块保存，同一音频实际入归档和 ASR 文件，再生成并重开纪要', async () => {
    const f = await asrFixture();
    const { recorder, window, request } = setup();
    try {
      const opened = await request('open');
      if (!opened.ok || !opened.id) throw new Error('Recording did not open');
      const id = opened.id;
      expect(opened.state).toBe('waiting');
      expect(window.visible).toBe(false);
      expect(() => recorder.ready(999)).toThrow('MEETING_CAPTURE_NOT_AUTHORIZED');
      recorder.ready(123);
      await expect(recorder.start(123)).rejects.toThrow('MEETING_CAPTURE_MICROPHONE_DENIED');
      await recorder.prepare(123);
      await recorder.start(123);
      const first = recorder.chunk(123, webm.slice(0, 8).buffer);
      const second = recorder.chunk(123, webm.slice(8).buffer);
      expect(await request('status')).toMatchObject({ state: 'recording', id });
      await expect(recorder.request('owner-b:meetings', () => true, 'open', undefined)).resolves.toMatchObject({
        ok: false, errorCode: 'BUSY',
      });
      const finishing = recorder.finish(123, 0.875, 'webm');
      await expect(recorder.chunk(123, webm.buffer)).rejects.toThrow('MEETING_CAPTURE_LIMIT');
      await Promise.all([first, second, finishing]);
      expect(window.destroyed).toBe(true);
      expect(await request('take', 'another-recording')).toMatchObject({ ok: false });
      const send = f.host.send;
      const model = vi.fn(async () => ({
        ok: true, model: 'synthetic-oneshot', text: JSON.stringify({ overview: '会议已归档' }),
      }));
      f.host.send = async (message) => {
        if (message.kind === 'meeting_recording') return request(message.action, message.id);
        if (message.kind === 'oneshot_text') return model();
        return send(message);
      };
      f.asr.mime = 'video/webm';
      f.asr.ext = '.webm';
      const service = new MeetingService(f.host);
      f.control.failDeposit = true;
      await expect(service.collectRecording(id)).rejects.toThrow();
      expect(await request('status')).toMatchObject({ state: 'ready', id });
      f.control.failDeposit = false;
      const { meeting } = await service.collectRecording(id);
      const { hash } = meeting;
      expect(await request('status')).toMatchObject({ state: 'idle' });
      expect(meeting).toMatchObject({ ext: '.webm', duration: 0.875, state: 'ready' });
      expect(await f.readMedia(hash + '.webm')).toEqual(Buffer.from(webm));
      await service.transcriptions.start(hash, asrConfig);
      await service.transcriptions.jobs.get(hash)?.done;
      await service.summaries.start(hash, { template: 'project-sync', language: 'zh-CN', instruction: '' });
      await service.summaries.jobs.get(hash)?.done;
      expect(f.fetchImpl).toHaveBeenCalledTimes(1);
      const formBody = f.fetchImpl.mock.calls[0][1].body as Uint8Array;
      expect(Buffer.from(formBody).includes(webm)).toBe(true);
      expect(model).toHaveBeenCalledTimes(1);
      await expect(new MeetingService(f.host).detail(hash)).resolves.toMatchObject({
        transcription: { state: 'completed', transcript: { text: '合成转写结果' } },
        summary: { overview: '会议已归档' },
      });
    } finally {
      recorder.cancel();
      await f.close();
    }
  });

  it('WAV 模式用旧版文件头封装 PCM，录音直接进入火山文件转写', async () => {
    const f = await asrFixture();
    const { recorder, request } = setup();
    try {
      const opened = await request('open');
      if (!opened.ok || !opened.id) throw new Error('Recording did not open');
      recorder.ready(123);
      await recorder.prepare(123);
      await recorder.start(123, 'wav');
      await expect(recorder.chunk(123, new ArrayBuffer(3))).rejects.toThrow('MEETING_CAPTURE_LIMIT');
      const samples = new Int16Array(16_000);
      samples[0] = 123;
      await recorder.chunk(123, samples.buffer);
      await recorder.finish(123, 1.2, 'wav');
      const send = f.host.send;
      f.host.send = (message) => message.kind === 'meeting_recording'
        ? request(message.action, message.id) : send(message);
      const service = new MeetingService(f.host);
      const { meeting } = await service.collectRecording(opened.id);
      expect(meeting).toMatchObject({ ext: '.wav', duration: 1, bytes: 32_044 });
      const archive = await f.readMedia(meeting.hash + '.wav');
      expect(archive.toString('ascii', 0, 4)).toBe('RIFF');
      expect(archive.readUInt32LE(40)).toBe(32_000);
      expect(archive.readInt16LE(44)).toBe(123);
      f.volcSecrets.set('volc_api_key', 'synthetic-volc-api-key');
      await service.transcriptions.start(meeting.hash, {
        provider: 'doubao', authMode: 'api-key', language: 'zh-CN', hotwords: '', diarization: true,
        model: '', endpoint: '', format: 'verbose_json',
      });
      await service.transcriptions.jobs.get(meeting.hash)?.done;
      expect(JSON.parse(f.volcBodies[0]).audio.data)
        .toBe(archive.toString('base64'));
      await expect(service.detail(meeting.hash)).resolves.toMatchObject({
        transcription: { state: 'completed', transcript: { text: '合成火山转写结果' } },
      });
    } finally {
      recorder.cancel();
      await f.close();
    }
  });

  it('录音中的确定分句随本地 WAV 持久化，不触发任何二次文件转写', async () => {
    const f = await asrFixture();
    const providerReady = gate();
    let segment: ((part: AsrSegment) => void) | undefined;
    const sendPcm = vi.fn();
    const create = vi.fn(async () => ({
      start: async () => { void providerReady.block(); },
      stop: async () => {},
      appendAudio: sendPcm,
      onSegment: (receive: (part: AsrSegment) => void) => { segment = receive; },
      onEvent: () => {},
      receivedFinalResponse: true,
      flushAudio: async () => {},
    }));
    const { recorder, request } = setup(undefined, create);
    try {
      const opened = await request('open');
      if (!opened.ok || !opened.id) throw new Error('Recording did not open');
      recorder.ready(123);
      await recorder.prepare(123);
      expect(create).not.toHaveBeenCalled();
      await recorder.start(123, 'wav', {
        resource: 'volc.seedasr.sauc.duration', authMode: 'api-key', language: '', hotwords: '', diarization: true,
      });
      await providerReady.entered;
      providerReady.release();
      await recorder.chunk(123, new Int16Array(8000).buffer);
      expect(sendPcm).toHaveBeenCalledTimes(1);
      segment?.({ id: '1', order: 0, final: false, text: '实时草稿' });
      segment?.({ id: '1', order: 40, audioEndMs: 310, final: true, text: '实时确定分句', speaker: '3' });
      await recorder.finish(123, 0.5, 'wav');
      const send = f.host.send;
      f.host.send = (message) => message.kind === 'meeting_recording'
        ? request(message.action, message.id) : send(message);
      const service = new MeetingService(f.host);
      const { meeting } = await service.collectRecording(opened.id);
      expect(meeting).toMatchObject({ ext: '.wav', duration: 0.5 });
      expect(await request('status')).toMatchObject({ state: 'idle' });
      expect(f.volcFetch).not.toHaveBeenCalled();
      expect(f.fetchImpl).not.toHaveBeenCalled();
      await expect(new MeetingService(f.host).detail(meeting.hash)).resolves.toMatchObject({
        transcription: {
          state: 'completed', transcriptModel: 'volc.seedasr.sauc.duration',
          transcript: { text: '实时确定分句', segments: [{ startMs: 40, endMs: 310, speaker: '3' }] },
        },
      });
    } finally {
      recorder.cancel();
      await f.close();
    }
  });

  it('同账号重启修复未收尾的 PCM WAV，其他账号取不到，恢复时不重启 ASR', async () => {
    const f = await asrFixture();
    const folder = join(f.root, 'old-owner-capture');
    const neverStart = vi.fn(async () => { throw new Error('Recovered audio must not open live ASR'); });
    const recording = setup(undefined, neverStart, folder);
    const reopened = setup(undefined, neverStart, folder);
    const other = setup(undefined, neverStart, join(f.root, 'different-owner-capture'));
    try {
      const started = await recording.request('open');
      if (!started.ok || !started.id) throw new Error('Recording did not open');
      recording.recorder.ready(123);
      await recording.recorder.prepare(123);
      await recording.recorder.start(123, 'wav');
      const samples = new Int16Array(4000);
      samples[0] = 777;
      await recording.recorder.chunk(123, samples.buffer);
      const staged = join(folder, started.id, 'recording');
      expect((await readFile(staged)).readUInt32LE(40)).toBe(0);
      // Simulate a write torn in the middle of its last 16-bit PCM sample.
      await appendFile(staged, Buffer.from([7]));
      recording.revoke();
      recording.recorder.cancel();
      expect(await other.request('status')).toMatchObject({ ok: true, state: 'idle' });
      const states = await Promise.all([
        reopened.request('status'),
        reopened.request('open'),
        reopened.request('status'),
      ]);
      expect(states).toEqual(Array(3).fill(expect.objectContaining({ ok: true, state: 'ready', id: started.id })));
      const changedOwner = setup(undefined, neverStart, folder);
      const expired = changedOwner.request('status');
      changedOwner.revoke();
      await expect(expired).resolves.toMatchObject({ ok: false, errorCode: 'PERMISSION_DENIED' });
      changedOwner.recorder.cancel();
      const raw = await reopened.request('take', started.id);
      expect(raw).toMatchObject({ interrupted: true, duration: 0.25 });
      const send = f.host.send;
      f.host.send = (message) => message.kind === 'meeting_recording'
        ? reopened.request(message.action, message.id) : send(message);
      const meetingService = new MeetingService(f.host);
      const { meeting } = await meetingService.collectRecording(started.id);
      const wav = await f.readMedia(meeting.hash + '.wav');
      expect(wav.length).toBe(8044);
      expect(wav.readUInt32LE(40)).toBe(8000);
      expect(wav.readInt16LE(44)).toBe(777);
      await expect(meetingService.detail(meeting.hash)).resolves.toMatchObject({
        transcription: { state: 'interrupted', errorCode: 'RECORDING_RECOVERED' },
      });
      expect(neverStart).not.toHaveBeenCalled();
      expect(f.volcFetch).not.toHaveBeenCalled();
      await vi.waitFor(async () => expect(await readdir(folder)).toEqual([]));
    } finally {
      recording.recorder.cancel();
      reopened.recorder.cancel();
      other.recorder.cancel();
      await f.close();
    }
  });

  it('跨过 50 MiB 的原生录音用有界分片归档，即使取得内联数据也不能越过限额', async () => {
    const f = await asrFixture();
    const { recorder, request } = setup(undefined, undefined, join(f.root, 'large-capture'));
    try {
      const opened = await request('open');
      if (!opened.ok || !opened.id) throw new Error('Recording did not open');
      recorder.ready(123);
      await recorder.prepare(123);
      const capacity = await recorder.start(123, 'wav');
      expect(capacity).toBeGreaterThan(MAX_BYTES);
      const fragment = new Uint8Array(1024 * 1024).buffer;
      for (let index = 0; index < 51; index++) await recorder.chunk(123, fragment);
      await recorder.finish(123, 1, 'wav');
      const descriptor = await request('describe', opened.id);
      expect(descriptor).toMatchObject({ ok: true, bytes: fragment.byteLength * 51 + 44 });
      expect(await request('take', opened.id)).toMatchObject({ ok: false, errorCode: 'INVALID_PARAMS' });
      expect(await request('read-chunk', opened.id, { offset: 0, length: fragment.byteLength + 1 }))
        .toMatchObject({ ok: false, errorCode: 'INVALID_PARAMS' });
      const recordedCalls: Record<string, unknown>[] = [];
      const send = f.host.send;
      f.host.send = async (message) => {
        if (message.kind !== 'meeting_recording') return send(message);
        recordedCalls.push(message);
        return request(message.action, message.id, { offset: message.offset, length: message.length });
      };
      const service = new MeetingService(f.host);
      const { meeting } = await service.collectRecording(opened.id);
      expect(meeting).toMatchObject({ bytes: fragment.byteLength * 51 + 44, ext: '.wav', state: 'ready',
        libraryPath: expect.stringMatching(/^meeting-audio\//) });
      expect(f.control.deposits).toBe(0);
      expect(recordedCalls.filter(message => message.action !== 'status')).toHaveLength(54);
      expect(recordedCalls.filter(message => message.action === 'status')).toHaveLength(1);
      expect(recordedCalls.some((message) => message.action === 'take')).toBe(false);
      expect(await request('status')).toMatchObject({ state: 'idle' });
    } finally {
      recorder.cancel();
      await f.close();
    }
  });

  it('账号切换后系统授权迟到，不能开麦或读取旧录音', async () => {
    const permission = gate();
    const { recorder, window, request, revoke } = setup(async () => {
      await permission.block();
      return true;
    });
    await request('open');
    recorder.ready(123);
    const preparing = recorder.prepare(123);
    await permission.entered;
    revoke();
    recorder.cancel();
    permission.release();
    await expect(preparing).rejects.toThrow('MEETING_CAPTURE_NOT_AUTHORIZED');
    await expect(recorder.start(123)).rejects.toThrow('MEETING_CAPTURE_NOT_AUTHORIZED');
    expect(await request('status')).toMatchObject({ ok: false, errorCode: 'PERMISSION_DENIED' });
    expect(await recorder.request('owner-b:meetings', () => true, 'status', undefined)).toMatchObject({
      state: 'idle',
    });
    expect(window.destroyed).toBe(true);
  });
});

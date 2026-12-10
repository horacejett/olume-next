import { EventEmitter } from 'node:events';
import type { BrowserWindow } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { MeetingRecordingController } from '../../../apps/desktop/src/main/meeting-recording/controller';
import { MeetingService } from '../service.js';
import { asrConfig, asrFixture } from './asr-fixture';
import { gate } from './fixture';

class RecorderWindow extends EventEmitter {
  webContents = { id: 123 };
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

function setup(microphoneAllowed = async () => true) {
  const window = new RecorderWindow();
  const recorder = new MeetingRecordingController(() => window as unknown as BrowserWindow, microphoneAllowed);
  let current = true;
  return {
    recorder, window,
    request: (action: unknown, id?: unknown) => recorder.request('owner-a:meetings', () => current, action, id),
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

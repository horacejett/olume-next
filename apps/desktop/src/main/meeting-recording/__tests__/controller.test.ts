import { EventEmitter } from 'node:events';
import type { BrowserWindow } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MeetingRecordingController } from '../controller.js';

class TestWindow extends EventEmitter {
  readonly webContents = { id: 32 };
  private destroyed = false;
  focused = true;

  isDestroyed() { return this.destroyed; }
  isFocused() { return this.focused; }
  isVisible() { return true; }
  isMinimized() { return false; }
  show() {}
  focus() {}
  restore() {}
  destroy() {
    this.destroyed = true;
    this.emit('closed');
  }
}

const owner = 'test-owner/meetings';
const anotherOwner = 'test-another-owner/meetings';
const audio = Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3);
let recording: MeetingRecordingController | undefined;

function makeRecording(microphoneAllowed = async () => true) {
  const window = new TestWindow();
  recording = new MeetingRecordingController(() => window as unknown as BrowserWindow, microphoneAllowed);
  return { recorder: recording, window };
}

afterEach(() => {
  recording?.cancel();
  recording = undefined;
});

describe('desktop meeting capture', () => {
  it('allows only the focused recorder to request the microphone', async () => {
    const permission = vi.fn(async () => true);
    const { recorder, window } = makeRecording(permission);
    const current = () => true;
    await expect(recorder.request(owner, current, 'open', undefined)).resolves.toMatchObject({
      ok: true, state: 'waiting',
    });
    await expect(recorder.prepare(77)).rejects.toThrow('MEETING_CAPTURE_NOT_AUTHORIZED');
    window.focused = false;
    await expect(recorder.prepare(window.webContents.id)).rejects.toThrow('MEETING_CAPTURE_MICROPHONE_DENIED');
    expect(permission).not.toHaveBeenCalled();
    window.focused = true;
    await expect(recorder.start(window.webContents.id)).rejects.toThrow('MEETING_CAPTURE_MICROPHONE_DENIED');
    await recorder.prepare(window.webContents.id);
    expect(permission).toHaveBeenCalledTimes(1);
  });

  it('retains completed audio after its window closes until the same owner acknowledges it', async () => {
    const { recorder, window } = makeRecording();
    const current = () => true;
    const opened = await recorder.request(owner, current, 'open', undefined);
    if (!opened.ok) throw new Error('Failed to open recorder');
    const { id } = opened;
    await recorder.prepare(window.webContents.id);
    await recorder.start(window.webContents.id);
    await recorder.chunk(window.webContents.id, audio.buffer);
    await recorder.finish(window.webContents.id, 2.25, 'webm');
    expect(window.isDestroyed()).toBe(true);

    await expect(recorder.request(anotherOwner, current, 'take', id)).resolves.toMatchObject({
      ok: false, errorCode: 'BUSY',
    });
    await expect(recorder.request(owner, current, 'take', id)).resolves.toMatchObject({
      ok: true, state: 'ready', data: Buffer.from(audio).toString('base64'), duration: 2.25,
    });
    await expect(recorder.request(owner, current, 'take', id)).resolves.toMatchObject({
      ok: true, state: 'ready',
    });
    await expect(recorder.request(owner, current, 'ack', id)).resolves.toMatchObject({
      ok: true, state: 'idle',
    });
    expect(recorder.hasWork(owner)).toBe(false);
  });

  it('rejects the pending permission response if the active account changed', async () => {
    let allow!: (allowed: boolean) => void;
    const pending = new Promise<boolean>((resolve) => { allow = resolve; });
    const { recorder, window } = makeRecording(() => pending);
    let active = true;
    const current = () => active;
    await recorder.request(owner, current, 'open', undefined);
    const preparing = recorder.prepare(window.webContents.id);
    active = false;
    allow(true);
    await expect(preparing).rejects.toThrow('MEETING_CAPTURE_NOT_AUTHORIZED');
    expect(recorder.hasWork(owner)).toBe(false);
  });
});

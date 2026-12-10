import { randomUUID } from 'node:crypto';
import { mkdtemp, open, readFile, rm, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserWindow } from 'electron';
import { createPcmWavHeader, PCM_BYTES_PER_SECOND, WAV_HEADER_BYTES } from './wav.js';
import type { MeetingCaptureReply, MeetingCaptureState, MeetingRecordingEncoding } from '../../shared/meetingRecording';

const MAX_AUDIO_BYTES = 50 * 1024 * 1024;
const MAX_CHUNK_BYTES = 1024 * 1024;
const RETENTION_INTERVAL_MS = 1000;
const COMPLETED_LEASE_MS = 30 * 60_000;

interface Capture {
  key: string;
  id: string;
  current: () => boolean;
  window: BrowserWindow;
  state: MeetingCaptureState;
  dir?: string;
  fd?: FileHandle;
  queue: Promise<void>;
  bytes: number;
  duration?: number;
  name?: string;
  expiresAt?: number;
  encoding?: MeetingRecordingEncoding;
  prepared?: boolean;
  starting?: boolean;
  finishing?: boolean;
  taking?: boolean;
}

export class MeetingRecordingController {
  private capture: Capture | undefined;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly createWindow: () => BrowserWindow,
    private readonly microphoneAllowed: () => Promise<boolean>,
  ) {}

  async request(key: string, current: () => boolean, action: unknown, id: unknown): Promise<MeetingCaptureReply> {
    if (!current()) return { ok: false, errorCode: 'PERMISSION_DENIED' };
    const existing = this.capture;
    if (action === 'open') {
      if (existing) {
        if (existing.key !== key || !existing.current()) return { ok: false, errorCode: 'BUSY' };
        if (!existing.window.isDestroyed()) {
          if (existing.window.isMinimized()) existing.window.restore();
          if (existing.window.isVisible()) existing.window.focus();
        }
        return this.reply(existing);
      }
      const window = this.createWindow();
      const capture: Capture = {
        key, id: randomUUID(), current, window, state: 'waiting', bytes: 0, queue: Promise.resolve(),
      };
      this.capture = capture;
      window.on('close', (event) => {
        if (capture.state === 'recording') event.preventDefault();
      });
      window.once('closed', () => {
        if (this.capture === capture && capture.state !== 'ready') this.dispose(capture);
      });
      this.timer = setInterval(() => {
        if (!capture.current() || (capture.expiresAt !== undefined && capture.expiresAt <= Date.now()))
          this.dispose(capture);
      }, RETENTION_INTERVAL_MS);
      this.timer.unref();
      return this.reply(capture);
    }
    if (action !== 'status' && action !== 'take' && action !== 'ack') return { ok: false, errorCode: 'INVALID_PARAMS' };
    if (!existing) return { ok: true, kind: 'meeting_recording', state: 'idle' };
    if (existing.key !== key || !existing.current()) return { ok: false, errorCode: 'BUSY' };
    if (action === 'status') return this.reply(existing);
    if (id !== existing.id || existing.state !== 'ready' || !existing.dir) return { ok: false, errorCode: 'INVALID_PARAMS' };
    if (action === 'ack') {
      this.dispose(existing);
      return { ok: true, kind: 'meeting_recording', state: 'idle' };
    }
    if (existing.taking) return { ok: false, errorCode: 'BUSY' };
    existing.taking = true;
    try {
      const bytes = await readFile(join(existing.dir, 'recording'));
      if (this.capture !== existing || !existing.current() || bytes.length !== existing.bytes)
        return { ok: false, errorCode: 'PERMISSION_DENIED' };
      return { ...this.reply(existing), data: bytes.toString('base64'), name: existing.name, duration: existing.duration };
    } finally {
      existing.taking = false;
    }
  }

  private reply(capture: Capture) {
    return { ok: true as const, kind: 'meeting_recording' as const, state: capture.state, id: capture.id };
  }

  private assertWindow(senderId: number): Capture {
    const capture = this.capture;
    if (!capture || !capture.current() || capture.window.isDestroyed() || capture.window.webContents.id !== senderId)
      throw new Error('MEETING_CAPTURE_NOT_AUTHORIZED');
    return capture;
  }

  ready(senderId: number): void {
    const capture = this.assertWindow(senderId);
    capture.window.show();
  }

  async prepare(senderId: number): Promise<void> {
    const capture = this.assertWindow(senderId);
    if (capture.state !== 'waiting' || !capture.window.isFocused() || !await this.microphoneAllowed())
      throw new Error('MEETING_CAPTURE_MICROPHONE_DENIED');
    if (this.assertWindow(senderId) !== capture) throw new Error('MEETING_CAPTURE_NOT_AUTHORIZED');
    capture.prepared = true;
  }

  async start(senderId: number, encoding: unknown = 'compressed'): Promise<void> {
    const capture = this.assertWindow(senderId);
    if (!capture.prepared) throw new Error('MEETING_CAPTURE_MICROPHONE_DENIED');
    if (encoding !== 'compressed' && encoding !== 'wav') throw new Error('MEETING_CAPTURE_INVALID');
    if (capture.state !== 'waiting' || capture.starting) throw new Error('MEETING_CAPTURE_ALREADY_STARTED');
    capture.starting = true;
    let dir: string | undefined;
    try {
      dir = await mkdtemp(join(tmpdir(), 'olume-meeting-recording-'));
      const fd = await open(join(dir, 'recording'), 'wx', 0o600);
      if (this.capture !== capture || !capture.current()) {
        await fd.close();
        throw new Error('MEETING_CAPTURE_NOT_AUTHORIZED');
      }
      if (encoding === 'wav') {
        try {
          await fd.writeFile(createPcmWavHeader(0));
        } catch (error) {
          await fd.close();
          throw error;
        }
      }
      if (this.capture !== capture || !capture.current()) {
        await fd.close();
        throw new Error('MEETING_CAPTURE_NOT_AUTHORIZED');
      }
      capture.dir = dir;
      capture.fd = fd;
      capture.encoding = encoding;
      capture.state = 'recording';
    } catch (error) {
      if (dir) await rm(dir, { recursive: true, force: true });
      throw error;
    } finally {
      capture.starting = false;
    }
  }

  async chunk(senderId: number, value: unknown): Promise<void> {
    const capture = this.assertWindow(senderId);
    const headerBytes = capture.encoding === 'wav' ? WAV_HEADER_BYTES : 0;
    if (capture.state !== 'recording' || capture.finishing || !capture.fd || !(value instanceof ArrayBuffer)
      || value.byteLength === 0 || value.byteLength > MAX_CHUNK_BYTES
      || (capture.encoding === 'wav' && value.byteLength % 2 !== 0)
      || capture.bytes + value.byteLength + headerBytes > MAX_AUDIO_BYTES) throw new Error('MEETING_CAPTURE_LIMIT');
    capture.bytes += value.byteLength;
    const fd = capture.fd;
    const data = Buffer.from(value);
    const operation = capture.queue.then(async () => {
      if (this.capture !== capture || !capture.current()) throw new Error('MEETING_CAPTURE_NOT_AUTHORIZED');
      await fd.writeFile(data);
    });
    capture.queue = operation;
    await operation;
  }

  async finish(senderId: number, duration: unknown, ext: unknown): Promise<void> {
    const capture = this.assertWindow(senderId);
    if (capture.state !== 'recording' || capture.finishing || !capture.fd || capture.bytes === 0
      || typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0
      || (capture.encoding === 'wav' ? ext !== 'wav' : ext !== 'webm' && ext !== 'm4a'))
      throw new Error('MEETING_CAPTURE_INVALID');
    capture.finishing = true;
    await capture.queue;
    if (this.capture !== capture || !capture.current() || !capture.fd) throw new Error('MEETING_CAPTURE_NOT_AUTHORIZED');
    const fd = capture.fd;
    const wav = capture.encoding === 'wav';
    try {
      if (wav) await fd.write(createPcmWavHeader(capture.bytes), 0, WAV_HEADER_BYTES, 0);
    } finally {
      capture.fd = undefined;
      await fd.close();
    }
    if (this.capture !== capture || !capture.current()) throw new Error('MEETING_CAPTURE_NOT_AUTHORIZED');
    capture.state = 'ready';
    capture.name = `Meeting ${new Date().toISOString().replace(/[:.]/g, '-')}.${ext}`;
    capture.duration = wav ? capture.bytes / PCM_BYTES_PER_SECOND : duration;
    if (wav) capture.bytes += WAV_HEADER_BYTES;
    capture.expiresAt = Date.now() + COMPLETED_LEASE_MS;
    capture.window.destroy();
  }

  close(senderId: number): void {
    this.dispose(this.assertWindow(senderId));
  }

  hasWork(key: string): boolean {
    return this.capture?.key === key && this.capture.current();
  }

  cancel(key?: string): void {
    if (this.capture && (key === undefined || key === this.capture.key)) this.dispose(this.capture);
  }

  private dispose(capture: Capture): void {
    if (this.capture !== capture) return;
    this.capture = undefined;
    clearInterval(this.timer);
    if (!capture.window.isDestroyed()) capture.window.destroy();
    void capture.queue.catch(() => {}).then(async () => {
      await capture.fd?.close().catch(() => {});
      if (capture.dir) await rm(capture.dir, { recursive: true, force: true });
    }).catch(() => {});
  }
}

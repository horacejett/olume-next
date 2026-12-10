import { createRecordingSpool, findRecoverableRecording, writeRecordingSpoolState, type RecordingSpoolState } from './recordingSpool.js';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdtemp, open, rm, statfs, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserWindow } from 'electron';
import { createPcmWavHeader, PCM_BYTES_PER_SECOND, WAV_HEADER_BYTES } from './wav.js';
import { LiveMeetingTranscription, parseMeetingLiveOptions, type MeetingLiveProvider } from './live-meeting.js';
import { MEETING_CAPTURE_IPC, type MeetingLiveArchive, type MeetingLiveOptions } from '../../shared/meetingRecording.js';
import type { MeetingCaptureReply, MeetingCaptureState, MeetingRecordingEncoding } from '../../shared/meetingRecording';

const MAX_AUDIO_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_INLINE_BYTES = 50 * 1024 * 1024;
const DISK_RESERVE_BYTES = 1024 * 1024 * 1024;
const MAX_CHUNK_BYTES = 1024 * 1024;
const RETENTION_INTERVAL_MS = 1000;
const COMPLETED_LEASE_MS = 30 * 60_000;

interface Capture {
  key: string;
  id: string;
  current: () => boolean;
  window?: BrowserWindow;
  startedAt: number;
  persists: boolean;
  lastSync?: number;
  interrupted?: boolean;
  state: MeetingCaptureState;
  dir?: string;
  fd?: FileHandle;
  queue: Promise<void>;
  bytes: number;
  capacity?: number;
  duration?: number;
  name?: string;
  expiresAt?: number;
  encoding?: MeetingRecordingEncoding;
  prepared?: boolean;
  starting?: boolean;
  finishing?: boolean;
  taking?: boolean;
  live?: LiveMeetingTranscription;
  liveArchive?: MeetingLiveArchive;
  livePaused?: boolean;
  liveTransition?: Promise<void>;
}

export class MeetingRecordingController {
  private capture: Capture | undefined;
  private timer: NodeJS.Timeout | undefined;
  private readonly restoreInflight = new Map<string, Promise<void>>();

  constructor(
    private readonly createWindow: () => BrowserWindow,
    private readonly microphoneAllowed: () => Promise<boolean>,
    private readonly createLiveProvider?: (key: string, options: MeetingLiveOptions) => Promise<MeetingLiveProvider>,
    private readonly getSpoolRoot?: (key: string) => string,
  ) {}

  async request(key: string, current: () => boolean, action: unknown, id: unknown, range?: { offset?: unknown; length?: unknown }): Promise<MeetingCaptureReply> {
    if (!current()) return { ok: false, errorCode: 'PERMISSION_DENIED' };
    if (!this.capture && (action === 'open' || action === 'status') && this.getSpoolRoot) {
      await this.restore(key, current);
      if (!current()) return { ok: false, errorCode: 'PERMISSION_DENIED' };
    }
    const existing = this.capture;
    if (action === 'open') {
      if (existing) {
        if (existing.key !== key || !existing.current()) return { ok: false, errorCode: 'BUSY' };
        if (existing.window && !existing.window.isDestroyed()) {
          if (existing.window.isMinimized()) existing.window.restore();
          if (existing.window.isVisible()) existing.window.focus();
        }
        return this.reply(existing);
      }
      const window = this.createWindow();
      const capture: Capture = {
        key, id: randomUUID(), current, window, state: 'waiting', bytes: 0, queue: Promise.resolve(),
        startedAt: Date.now(), persists: Boolean(this.getSpoolRoot),
      };
      this.capture = capture;
      window.on('close', (event) => {
        if (capture.state === 'recording') event.preventDefault();
      });
      window.once('closed', () => {
        if (this.capture === capture && capture.state !== 'ready') this.dispose(capture, true);
      });
      this.watch(capture);
      return this.reply(capture);
    }
    if (action !== 'status' && action !== 'take' && action !== 'ack' && action !== 'describe' && action !== 'read-chunk') return { ok: false, errorCode: 'INVALID_PARAMS' };
    if (!existing) return { ok: true, kind: 'meeting_recording', state: 'idle' };
    if (existing.key !== key || !existing.current()) return { ok: false, errorCode: 'BUSY' };
    if (action === 'status') return this.reply(existing);
    if (id !== existing.id || existing.state !== 'ready' || !existing.dir) return { ok: false, errorCode: 'INVALID_PARAMS' };
    if (action === 'ack') {
      this.dispose(existing);
      return { ok: true, kind: 'meeting_recording', state: 'idle' };
    }
    if (action === 'describe') {
      return { ...this.reply(existing), name: existing.name, duration: existing.duration, bytes: existing.bytes,
        live: existing.liveArchive, interrupted: existing.interrupted };
    }
    if (action === 'take' && existing.bytes > MAX_INLINE_BYTES) return { ok: false, errorCode: 'INVALID_PARAMS' };
    const offset = action === 'take' ? 0 : range?.offset;
    const count = action === 'take' ? existing.bytes : range?.length;
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0
      || typeof count !== 'number' || !Number.isSafeInteger(count) || count <= 0
      || (action === 'read-chunk' && count > MAX_CHUNK_BYTES) || offset + count > existing.bytes) {
      return { ok: false, errorCode: 'INVALID_PARAMS' };
    }
    if (existing.taking) return { ok: false, errorCode: 'BUSY' };
    existing.taking = true;
    try {
      const fd = await open(join(existing.dir, 'recording'), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const info = await fd.stat();
        if (!info.isFile() || info.size !== existing.bytes || this.capture !== existing || !existing.current())
          return { ok: false, errorCode: 'PERMISSION_DENIED' };
        const payload = Buffer.alloc(count);
        let read = 0;
        while (read < count && existing.current() && this.capture === existing) {
          const { bytesRead } = await fd.read(payload, read, count - read, offset + read);
          if (!bytesRead) break;
          read += bytesRead;
        }
        if (this.capture !== existing || !existing.current() || read !== count)
          return { ok: false, errorCode: 'PERMISSION_DENIED' };
        return { ...this.reply(existing), data: payload.toString('base64'),
          ...(action === 'take' ? { name: existing.name, duration: existing.duration,
            live: existing.liveArchive, interrupted: existing.interrupted } : {}) };
      } finally {
        await fd.close();
      }
    } finally {
      existing.taking = false;
    }
  }

  private watch(capture: Capture): void {
    this.timer = setInterval(() => {
      if (!capture.current()) this.dispose(capture, true);
      else if (capture.expiresAt !== undefined && capture.expiresAt <= Date.now()) this.dispose(capture);
    }, RETENTION_INTERVAL_MS);
    this.timer.unref();
  }

  private async restore(key: string, current: () => boolean): Promise<void> {
    if (!this.getSpoolRoot || !current()) return;
    const root = this.getSpoolRoot(key);
    const pending = this.restoreInflight.get(root);
    if (pending) {
      await pending;
      return;
    }
    const restore = this.restoreFromRoot(root, key, current);
    this.restoreInflight.set(root, restore);
    try {
      await restore;
    } finally {
      if (this.restoreInflight.get(root) === restore) this.restoreInflight.delete(root);
    }
  }

  private async restoreFromRoot(root: string, key: string, current: () => boolean): Promise<void> {
    const recovered = await findRecoverableRecording(root, MAX_AUDIO_BYTES, current);
    if (!recovered || this.capture || !current()) return;
    const { meta, dir } = recovered;
    const capture: Capture = {
      key, current, dir, state: 'ready', id: meta.id, startedAt: meta.startedAt, queue: Promise.resolve(),
      persists: true, bytes: meta.bytes!, duration: meta.duration, interrupted: meta.interrupted,
      name: this.captureName(meta.startedAt, meta.extension), liveArchive: meta.live,
    };
    this.capture = capture;
    this.watch(capture);
  }

  private captureName(startedAt: number, extension: string): string {
    return `Meeting ${new Date(startedAt).toISOString().replace(/[:.]/g, '-')}.${extension}`;
  }

  private reply(capture: Capture) {
    return { ok: true as const, kind: 'meeting_recording' as const, state: capture.state, id: capture.id };
  }

  private assertWindow(senderId: number): Capture {
    const capture = this.capture;
    if (!capture || !capture.current() || !capture.window || capture.window.isDestroyed() || capture.window.webContents.id !== senderId)
      throw new Error('MEETING_CAPTURE_NOT_AUTHORIZED');
    return capture;
  }

  ready(senderId: number): void {
    const capture = this.assertWindow(senderId);
    capture.window!.show();
  }

  async prepare(senderId: number): Promise<void> {
    const capture = this.assertWindow(senderId);
    if (capture.state !== 'waiting' || !capture.window!.isFocused() || !await this.microphoneAllowed())
      throw new Error('MEETING_CAPTURE_MICROPHONE_DENIED');
    if (this.assertWindow(senderId) !== capture) throw new Error('MEETING_CAPTURE_NOT_AUTHORIZED');
    capture.prepared = true;
  }

  async start(senderId: number, encoding: unknown = 'compressed', liveInput?: unknown): Promise<number> {
    const capture = this.assertWindow(senderId);
    if (!capture.prepared) throw new Error('MEETING_CAPTURE_MICROPHONE_DENIED');
    if (encoding !== 'compressed' && encoding !== 'wav') throw new Error('MEETING_CAPTURE_INVALID');
    if (capture.state !== 'waiting' || capture.starting) throw new Error('MEETING_CAPTURE_ALREADY_STARTED');
    const live = parseMeetingLiveOptions(liveInput);
    if (liveInput !== undefined && (!live || encoding !== 'wav' || !this.createLiveProvider))
      throw new Error('MEETING_CAPTURE_INVALID');
    capture.starting = true;
    let dir: string | undefined;
    try {
      dir = this.getSpoolRoot ? await createRecordingSpool(this.getSpoolRoot(capture.key), capture.id)
        : await mkdtemp(join(tmpdir(), 'olume-meeting-recording-'));
      const space = await statfs(dir);
      // Reserve room for atomic Library placement while the source stays available for retry.
      const available = Math.floor((space.bsize * space.bavail - DISK_RESERVE_BYTES) / 2);
      const capacity = Math.min(MAX_AUDIO_BYTES, available);
      if (capacity < 4 * 1024 * 1024) throw new Error('MEETING_CAPTURE_DISK_FULL');
      const fd = await open(join(dir, 'recording'), 'wx', 0o600);
      if (this.capture !== capture || !capture.current()) {
        await fd.close();
        throw new Error('MEETING_CAPTURE_NOT_AUTHORIZED');
      }
      if (encoding === 'wav') {
        try {
          await fd.writeFile(createPcmWavHeader(0));
          if (capture.persists) {
            await fd.sync();
            await writeRecordingSpoolState(dir, { id: capture.id, startedAt: capture.startedAt, extension: 'wav', phase: 'recording' });
          }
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
      capture.capacity = capacity;
      capture.state = 'recording';
      if (live && this.createLiveProvider) {
        const create = this.createLiveProvider;
        capture.live = new LiveMeetingTranscription(live.resource,
          () => this.capture === capture && capture.current(),
          () => create(capture.key, live),
          (update) => { if (capture.window && !capture.window.isDestroyed()) capture.window.webContents.send(MEETING_CAPTURE_IPC.liveUpdate, update); },
        );
        void capture.live.start(0);
      }
      return capacity;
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
      || capture.bytes + value.byteLength + headerBytes > (capture.capacity ?? MAX_INLINE_BYTES)) throw new Error('MEETING_CAPTURE_LIMIT');
    capture.bytes += value.byteLength;
    const fd = capture.fd;
    const data = Buffer.from(value);
    const operation = capture.queue.then(async () => {
      if (this.capture !== capture || !capture.current()) throw new Error('MEETING_CAPTURE_NOT_AUTHORIZED');
      await fd.writeFile(data);
      if (capture.persists && Date.now() - (capture.lastSync ?? 0) >= 2_000) {
        await fd.sync();
        capture.lastSync = Date.now();
      }
      if (!capture.livePaused) capture.live?.append(value);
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
      if (capture.persists) await fd.sync();
    } finally {
      capture.fd = undefined;
      await fd.close();
    }
    if (this.capture !== capture || !capture.current()) throw new Error('MEETING_CAPTURE_NOT_AUTHORIZED');
    await capture.liveTransition;
    capture.liveArchive = await capture.live?.finish();
    if (this.capture !== capture || !capture.current()) throw new Error('MEETING_CAPTURE_NOT_AUTHORIZED');
    const extension = ext as RecordingSpoolState['extension'];
    capture.name = this.captureName(capture.startedAt, extension);
    capture.duration = wav ? capture.bytes / PCM_BYTES_PER_SECOND : duration;
    if (wav) capture.bytes += WAV_HEADER_BYTES;
    if (capture.persists && capture.dir) {
      await writeRecordingSpoolState(capture.dir, {
        id: capture.id, startedAt: capture.startedAt, extension, phase: 'ready', bytes: capture.bytes,
        duration: capture.duration, live: capture.liveArchive,
      });
    } else {
      capture.expiresAt = Date.now() + COMPLETED_LEASE_MS;
    }
    if (this.capture !== capture || !capture.current()) throw new Error('MEETING_CAPTURE_NOT_AUTHORIZED');
    capture.state = 'ready';
    capture.window?.destroy();
  }

  async setLivePaused(senderId: number, paused: unknown): Promise<void> {
    const capture = this.assertWindow(senderId);
    if (!capture.live || typeof paused !== 'boolean' || capture.state !== 'recording' || capture.finishing) return;
    const live = capture.live;
    const transition = (capture.liveTransition ?? Promise.resolve()).then(async () => {
      if (Boolean(capture.livePaused) === paused) return;
      await capture.queue;
      if (this.capture !== capture || !capture.current() || capture.finishing) return;
      capture.livePaused = paused;
      if (paused) await live.pause();
      else void live.start(Math.round(capture.bytes / PCM_BYTES_PER_SECOND * 1000));
    });
    capture.liveTransition = transition;
    await transition;
  }

  close(senderId: number): void {
    this.dispose(this.assertWindow(senderId));
  }

  hasWork(key: string): boolean {
    return this.capture?.key === key && this.capture.current();
  }

  cancel(key?: string): void {
    if (this.capture && (key === undefined || key === this.capture.key)) this.dispose(this.capture, true);
  }

  private dispose(capture: Capture, preserve = false): void {
    if (this.capture !== capture) return;
    this.capture = undefined;
    capture.live?.cancel();
    clearInterval(this.timer);
    if (capture.window && !capture.window.isDestroyed()) capture.window.destroy();
    const keep = preserve && capture.persists && (capture.state === 'ready' || capture.encoding === 'wav');
    void capture.queue.catch(() => {}).then(async () => {
      if (keep) await capture.fd?.sync().catch(() => {});
      await capture.fd?.close().catch(() => {});
      if (capture.dir && !keep) await rm(capture.dir, { recursive: true, force: true });
    }).catch(() => {});
  }
}

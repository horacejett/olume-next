import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { MeetingLiveArchive, MeetingRecordingExtension } from '../../shared/meetingRecording.js';
import { createPcmWavHeader, PCM_BYTES_PER_SECOND, WAV_HEADER_BYTES } from './wav.js';

const CAPTURE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_METADATA_BYTES = 2 * 1024 * 1024;
const COMPRESSED_EXTENSIONS = new Set(['webm', 'm4a']);

export interface RecordingSpoolState {
  id: string;
  startedAt: number;
  extension: MeetingRecordingExtension;
  phase: 'recording' | 'ready';
  bytes?: number;
  duration?: number;
  interrupted?: boolean;
  live?: MeetingLiveArchive;
}

async function realDirectory(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export async function createRecordingSpool(root: string, id: string): Promise<string> {
  if (!CAPTURE_ID.test(id)) throw new Error('MEETING_CAPTURE_INVALID');
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (!await realDirectory(root)) throw new Error('MEETING_CAPTURE_STORAGE_INVALID');
  const dir = join(root, id);
  await mkdir(dir, { mode: 0o700 });
  return dir;
}

export async function writeRecordingSpoolState(dir: string, value: RecordingSpoolState): Promise<void> {
  const data = JSON.stringify(value);
  if (Buffer.byteLength(data) > MAX_METADATA_BYTES) throw new Error('MEETING_CAPTURE_STORAGE_INVALID');
  const pending = join(dir, 'metadata.next');
  const fd = await open(pending, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await fd.writeFile(data);
    await fd.sync();
  } finally {
    await fd.close();
  }
  await rename(pending, join(dir, 'metadata.json'));
}

async function readRecordingSpoolState(dir: string): Promise<RecordingSpoolState | null> {
  const file = await open(join(dir, 'metadata.json'), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const st = await file.stat();
    if (!st.isFile() || st.size > MAX_METADATA_BYTES) return null;
    const value = JSON.parse(await file.readFile('utf8')) as RecordingSpoolState;
    if (!value || !CAPTURE_ID.test(value.id) || !Number.isSafeInteger(value.startedAt) ||
        value.startedAt < 0 || value.startedAt > 8_640_000_000_000_000 ||
        (value.extension !== 'wav' && !COMPRESSED_EXTENSIONS.has(value.extension)) ||
        (value.phase !== 'recording' && value.phase !== 'ready')) return null;
    return value;
  } finally {
    await file.close();
  }
}

async function recoverRecording(dir: string, meta: RecordingSpoolState, maxBytes: number): Promise<RecordingSpoolState | null> {
  const interrupted = meta.phase === 'recording';
  if (interrupted && meta.extension !== 'wav') return null;
  const flags = (interrupted ? constants.O_RDWR : constants.O_RDONLY) | constants.O_NOFOLLOW;
  const fd = await open(join(dir, 'recording'), flags);
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.size <= 0 || stat.size > maxBytes) return null;
    if (!interrupted) {
      return stat.size === meta.bytes && typeof meta.duration === 'number' && Number.isFinite(meta.duration) && meta.duration > 0 ? meta : null;
    }
    const prefix = Buffer.alloc(WAV_HEADER_BYTES);
    if ((await fd.read(prefix, 0, prefix.length, 0)).bytesRead !== prefix.length ||
        prefix.toString('ascii', 0, 4) !== 'RIFF' || prefix.toString('ascii', 8, 12) !== 'WAVE') return null;
    const bytes = stat.size - (stat.size - WAV_HEADER_BYTES) % 2;
    const pcmBytes = bytes - WAV_HEADER_BYTES;
    if (pcmBytes <= 0) return null;
    if (stat.size !== bytes) await fd.truncate(bytes);
    // Same reconstruction as legacy OLUME. Recover only written PCM, never estimate from wall time.
    await fd.write(createPcmWavHeader(pcmBytes), 0, WAV_HEADER_BYTES, 0);
    await fd.sync();
    return { ...meta, phase: 'ready', bytes, duration: pcmBytes / PCM_BYTES_PER_SECOND, interrupted: true };
  } finally {
    await fd.close();
  }
}

export async function findRecoverableRecording(root: string, maxBytes: number, current: () => boolean) {
  if (!current() || !await realDirectory(root)) return undefined;
  const entries = await readdir(root, { withFileTypes: true });
  const candidates: Array<{ dir: string; meta: RecordingSpoolState }> = [];
  for (const entry of entries) {
    if (!current()) return undefined;
    if (!entry.isDirectory() || !CAPTURE_ID.test(entry.name)) continue;
    const dir = join(root, entry.name);
    const meta = await readRecordingSpoolState(dir).catch(() => null);
    if (meta?.id === entry.name) candidates.push({ dir, meta });
  }
  candidates.sort((left, right) => left.meta.startedAt - right.meta.startedAt);
  for (const { dir, meta } of candidates) {
    if (!current()) return undefined;
    const recovered = await recoverRecording(dir, meta, maxBytes).catch(() => null);
    if (!current()) return undefined;
    if (!recovered) continue;
    if (meta.phase === 'recording') {
      // A previous crash may have left a partially written replacement journal.
      await rm(join(dir, 'metadata.next'), { force: true });
      await writeRecordingSpoolState(dir, recovered);
    }
    return { dir, meta: recovered };
  }
  return undefined;
}

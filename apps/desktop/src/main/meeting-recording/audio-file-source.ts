import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import type { StreamingPostInit } from '../maker-host/outbound-fetch.js';
import type { GhostAudioTranscript } from '../../shared/ghost.js';

const READ_BLOCK = 256 * 1024;
export const MEETING_LIBRARY_AUDIO_PATH = /^meeting-audio\/[a-f0-9]{8}\/[a-f0-9]{56}\.(wav|mp3|m4a|ogg|webm|mp4)$/;
export const MEETING_AUDIO_STORAGE_LIMIT = 2 * 1024 * 1024 * 1024;

export interface AudioMediaSource {
  bytes: number;
  mimeType: string;
  ext: string;
  read(offset: number, length: number, signal: AbortSignal): Promise<Buffer>;
  close(): Promise<void>;
}

export interface AudioRequestPart {
  offsetMs: number;
  segmentNumber?: number;
  bytes: number;
  ext: string;
  mimeType: string;
  stream(signal: AbortSignal): AsyncIterable<Buffer>;
}

export class MeetingAudioFileError extends Error {
  constructor(readonly code: 'AUDIO_PROVIDER_LIMIT' | 'AUDIO_FORMAT' | 'MEDIA_CHANGED') {
    super(code);
  }
}

export async function openMeetingAudioFile(
  path: string, mimeType: string, ext: string, current: () => boolean, signal: AbortSignal, archiveRoot?: string,
): Promise<AudioMediaSource | null> {
  if (!current() || signal.aborted) return null;
  if (archiveRoot) {
    const insideArchive = await Promise.all([realpath(archiveRoot), realpath(path)])
      .then(([root, fullPath]) => {
        const child = relative(root, fullPath);
        return child !== '' && child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child);
      }).catch(() => false);
    if (!insideArchive) return null;
  }
  const expected = await lstat(path, { bigint: true }).catch(() => undefined);
  if (!expected?.isFile() || expected.ino === 0n || expected.size <= 0n || expected.size > MEETING_AUDIO_STORAGE_LIMIT) return null;
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => undefined);
  if (!file) return null;
  try {
    const assertCurrent = async () => {
      signal.throwIfAborted();
      if (!current()) throw new MeetingAudioFileError('MEDIA_CHANGED');
      const actual = await file.stat({ bigint: true });
      if (!actual.isFile() || actual.ino !== expected.ino || actual.dev !== expected.dev ||
        actual.size !== expected.size || actual.mtimeNs !== expected.mtimeNs || actual.ctimeNs !== expected.ctimeNs || !current())
        throw new MeetingAudioFileError('MEDIA_CHANGED');
    };
    await assertCurrent();
    return {
      bytes: Number(expected.size), mimeType, ext,
      async read(offset, length, abort) {
        abort.throwIfAborted();
        await assertCurrent();
        const block = Buffer.alloc(length);
        let used = 0;
        while (used < length) {
          abort.throwIfAborted();
          if (!current()) throw new MeetingAudioFileError('MEDIA_CHANGED');
          const { bytesRead } = await file.read(block, used, length - used, offset + used);
          if (!bytesRead) throw new MeetingAudioFileError('MEDIA_CHANGED');
          used += bytesRead;
        }
        await assertCurrent();
        abort.throwIfAborted();
        return block;
      },
      close: () => file.close(),
    };
  } catch (error) {
    await file.close();
    throw error;
  }
}

const MEETING_ARCHIVE_MIME: Readonly<Record<string, string>> = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.webm': 'audio/webm',
};

export async function openLibraryMeetingAudioFile(
  libraryPath: string,
  resolveLibraryFile: (relativePath: string) => Promise<string | null>,
  current: () => boolean,
  signal: AbortSignal,
): Promise<AudioMediaSource | null> {
  if (!MEETING_LIBRARY_AUDIO_PATH.test(libraryPath) || !current() || signal.aborted) return null;
  const path = await resolveLibraryFile(libraryPath);
  if (!path) return null;
  const ext = extname(libraryPath);
  // Meeting imports group MP4 and WebM with audio. Keep the original container and
  // the legacy transcription MIME instead of the generic desktop video defaults.
  return openMeetingAudioFile(path, MEETING_ARCHIVE_MIME[ext], ext, current, signal, resolve(path, '..', '..', '..'));
}

async function* blocks(
  source: AudioMediaSource, offset: number, length: number, signal: AbortSignal,
): AsyncIterable<Buffer> {
  for (let sent = 0; sent < length; sent += READ_BLOCK) {
    signal.throwIfAborted();
    const count = Math.min(READ_BLOCK, length - sent);
    const block = await source.read(offset + sent, count, signal);
    if (block.length !== count) throw new MeetingAudioFileError('MEDIA_CHANGED');
    yield block;
  }
}

interface PcmLayout {
  format: Buffer;
  align: number;
  bytesPerSecond: number;
  dataOffset: number;
  dataBytes: number;
}

async function readPcmLayout(source: AudioMediaSource, signal: AbortSignal): Promise<PcmLayout> {
  const invalid = () => new MeetingAudioFileError('AUDIO_FORMAT');
  if (source.bytes < 44) throw invalid();
  const initial = await source.read(0, 12, signal);
  if (initial.toString('ascii', 0, 4) !== 'RIFF' || initial.toString('ascii', 8, 12) !== 'WAVE') throw invalid();
  const end = initial.readUInt32LE(4) + 8;
  if (end > source.bytes) throw invalid();
  let format: Buffer | undefined;
  let align = 0;
  let bytesPerSecond = 0;
  let data: Pick<PcmLayout, 'dataOffset' | 'dataBytes'> | undefined;
  for (let at = 12, chunkCount = 0; at + 8 <= end; chunkCount++) {
    if (chunkCount >= 65_536) throw invalid();
    const header = await source.read(at, 8, signal);
    const length = header.readUInt32LE(4);
    const payload = at + 8;
    if (payload + length > end) throw invalid();
    const kind = header.toString('ascii', 0, 4);
    if (kind === 'fmt ') {
      if (format || length < 16 || length > 1024) throw invalid();
      format = await source.read(payload, length, signal);
      const encoding = format.readUInt16LE(0);
      const channels = format.readUInt16LE(2);
      const sampleRate = format.readUInt32LE(4);
      bytesPerSecond = format.readUInt32LE(8);
      align = format.readUInt16LE(12);
      const bits = format.readUInt16LE(14);
      const extensible = encoding === 0xfffe && length >= 40 && format.readUInt16LE(16) >= 22;
      const subFormat = extensible ? format.readUInt16LE(24) : encoding;
      if (![1, 3].includes(subFormat) || !channels || !sampleRate || !bits || bits % 8 ||
        align !== channels * bits / 8 || bytesPerSecond !== align * sampleRate) throw invalid();
    }
    if (kind === 'data') {
      if (data || !format || !length || length % align) throw invalid();
      data = { dataOffset: payload, dataBytes: length };
    }
    if (kind === 'LIST' && length >= 4 && (await source.read(payload, 4, signal)).toString('ascii') === 'wavl') {
      throw invalid();
    }
    at = payload + length + (length % 2);
  }
  if (!format || !data) throw invalid();
  return { format, align, bytesPerSecond, ...data };
}

function wavHeader(format: Buffer, dataBytes: number): Buffer {
  const formatPad = format.length % 2;
  const head = Buffer.alloc(28 + format.length + formatPad);
  head.write('RIFF', 0);
  head.writeUInt32LE(head.length + dataBytes + dataBytes % 2 - 8, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(format.length, 16);
  format.copy(head, 20);
  head.write('data', 20 + format.length + formatPad);
  head.writeUInt32LE(dataBytes, 24 + format.length + formatPad);
  return head;
}

/** Files below the selected supplier's request limit keep their exact original container. */
export async function* meetingAudioParts(
  source: AudioMediaSource,
  limits: { bytes?: number; durationMs?: number },
  signal: AbortSignal,
): AsyncIterable<AudioRequestPart> {
  const wav = source.ext === '.wav' || source.mimeType === 'audio/wav';
  const maxBytes = limits.bytes ?? source.bytes;
  const fitsBytes = source.bytes <= maxBytes;
  let layout: PcmLayout | undefined;
  if (wav && (!fitsBytes || limits.durationMs !== undefined)) {
    try {
      layout = await readPcmLayout(source, signal);
    } catch (error) {
      // Keep short compressed WAV files eligible for providers that support them.
      if (!(error instanceof MeetingAudioFileError) || error.code !== 'AUDIO_FORMAT') throw error;
    }
  }
  const fitsDuration = !layout || limits.durationMs === undefined ||
    layout.dataBytes * 1000 <= limits.durationMs * layout.bytesPerSecond;
  if (fitsBytes && fitsDuration) {
    yield { offsetMs: 0, bytes: source.bytes, ext: source.ext, mimeType: source.mimeType,
      stream: (abort) => blocks(source, 0, source.bytes, abort) };
    return;
  }
  if (!layout) throw new MeetingAudioFileError('AUDIO_PROVIDER_LIMIT');
  const headerBytes = wavHeader(layout.format, 0).length;
  const budget = Math.min(maxBytes - headerBytes - 1,
    limits.durationMs === undefined ? maxBytes : Math.floor(limits.durationMs * layout.bytesPerSecond / 1000));
  const step = Math.floor(budget / layout.align) * layout.align;
  if (step <= 0) throw new MeetingAudioFileError('AUDIO_PROVIDER_LIMIT');
  const { dataBytes, dataOffset, bytesPerSecond, format } = layout;
  for (let start = 0, segmentNumber = 1; start < dataBytes; start += step, segmentNumber++) {
    signal.throwIfAborted();
    const size = Math.min(step, dataBytes - start);
    const header = wavHeader(format, size);
    yield {
      offsetMs: Math.round(start * 1000 / bytesPerSecond), segmentNumber,
      bytes: header.length + size + size % 2, ext: '.wav', mimeType: 'audio/wav',
      async *stream(abort) {
        yield header;
        yield* blocks(source, dataOffset + start, size, abort);
        if (size % 2) yield Buffer.alloc(1);
      },
    };
  }
}

export function accumulateAudioTranscript(
  target: GhostAudioTranscript, part: GhostAudioTranscript, { offsetMs, segmentNumber }: AudioRequestPart,
): void {
  if (part.text) target.text += `${target.text ? '\n' : ''}${part.text}`;
  for (const segment of part.segments) {
    target.segments.push({
      ...segment,
      // Speaker labels are local to the provider request; do not merge independent identities.
      ...(segmentNumber !== undefined && segment.speaker ? { speaker: `${segmentNumber}.${segment.speaker}` } : {}),
      startMs: segment.startMs + offsetMs,
      ...(segment.endMs !== undefined ? { endMs: segment.endMs + offsetMs } : {}),
    });
  }
}

export function streamingBody(blocks: AsyncIterable<Buffer>): ReadableStream<Uint8Array> {
  return Readable.toWeb(Readable.from(blocks, { objectMode: false, highWaterMark: READ_BLOCK }), {
    strategy: { highWaterMark: READ_BLOCK, size: (block: Uint8Array) => block.byteLength },
  }) as ReadableStream<Uint8Array>;
}

export function meetingMultipartUpload(
  part: AudioRequestPart,
  fields: Record<string, string>,
  timeoutMs: number,
  fetch: (url: string, init: StreamingPostInit) => Promise<Response>,
  validateHeaders: (headers: Readonly<Record<string, string>>) => void,
) {
  const boundary = `olume-meeting-${randomUUID()}`;
  const prefix = Buffer.from(
    Object.entries(fields).map(([name, value]) =>
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
    ).join('') +
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="recording${part.ext}"\r\n` +
    `Content-Type: ${part.mimeType}\r\n\r\n`,
  );
  const suffix = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    timeoutMs,
    post(url: string, headers: Record<string, string>, signal: AbortSignal) {
      validateHeaders(headers);
      const init: StreamingPostInit = {
        method: 'POST', signal, redirect: 'error', duplex: 'half',
        headers: {
          ...headers, 'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': String(prefix.length + part.bytes + suffix.length),
        },
        body: streamingBody((async function* () {
          yield prefix;
          yield* part.stream(signal);
          yield suffix;
        })()),
      };
      return fetch(url, init);
    },
  };
}

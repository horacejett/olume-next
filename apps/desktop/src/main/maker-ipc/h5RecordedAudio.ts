import { sniffMediaMime } from '../cindy-media/sniffMediaMime.js';

export const H5_RECORDING_MAX_BYTES = 8 * 1024 * 1024;
export const H5_RECORDING_NAME =
  /^voice-([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.(m4a|webm|ogg|wav)$/i;
const mimeByExtension = new Map([
  ['m4a', 'audio/mp4'],
  ['webm', 'audio/webm'],
  ['ogg', 'audio/ogg'],
  ['wav', 'audio/wav'],
]);
const maxContainerElements = 4096;

export function mimeForRecordingExtension(extension: string): string | undefined {
  return mimeByExtension.get(extension.toLowerCase());
}

interface MediaElement {
  kind: number;
  start: number;
  end: number;
}

function mp4Elements(bytes: Buffer, start = 0, end = bytes.length): MediaElement[] {
  const items: MediaElement[] = [];
  for (let at = start; at < end;) {
    if (at + 8 > end || items.length >= maxContainerElements) return [];
    let header = 8;
    let length = bytes.readUInt32BE(at);
    if (length === 1) {
      if (at + 16 > end || bytes.readUInt32BE(at + 8) !== 0) return [];
      header = 16;
      length = bytes.readUInt32BE(at + 12);
    } else if (length === 0) {
      length = end - at;
    }
    if (length < header || at + length > end) return [];
    items.push({ kind: bytes.readUInt32BE(at + 4), start: at + header, end: at + length });
    at += length;
  }
  return items;
}

function isAudioMp4(bytes: Buffer): boolean {
  const movie = mp4Elements(bytes).find(({ kind }) => kind === 0x6d6f6f76); // moov
  if (!movie) return false;
  const tracks = mp4Elements(bytes, movie.start, movie.end).filter(
    ({ kind }) => kind === 0x7472616b,
  ); // trak
  return (
    tracks.length > 0 &&
    tracks.every((track) => {
      const media = mp4Elements(bytes, track.start, track.end).find(
        ({ kind }) => kind === 0x6d646961,
      ); // mdia
      const handler =
        media && mp4Elements(bytes, media.start, media.end).find(({ kind }) => kind === 0x68646c72); // hdlr
      return (
        !!handler &&
        handler.start + 12 <= handler.end &&
        bytes.readUInt32BE(handler.start + 8) === 0x736f756e
      ); // soun
    })
  );
}

function readVint(bytes: Buffer, start: number, end: number, keepMarker: boolean) {
  const first = bytes[start];
  if (!first) return null;
  const width = Math.clz32(first) - 23;
  if (start + width > end || (keepMarker && width > 4)) return null;
  const marker = 1 << (8 - width);
  let value = keepMarker ? first : first & (marker - 1);
  let unknown = !keepMarker && value === marker - 1;
  for (let i = 1; i < width; i++) {
    const byte = bytes[start + i];
    unknown &&= byte === 0xff;
    value = value * 256 + byte;
  }
  return { value, unknown, next: start + width };
}

function ebmlElements(bytes: Buffer, start = 0, end = bytes.length): MediaElement[] {
  const items: MediaElement[] = [];
  for (let at = start; at < end;) {
    if (items.length >= maxContainerElements) return [];
    const id = readVint(bytes, at, end, true);
    const length = id && readVint(bytes, id.next, end, false);
    if (!id || !length) return [];
    if (length.unknown && id.value === 0x1f43b675) break; // Track metadata precedes an open Cluster.
    if (length.unknown && id.value !== 0x18538067) return [];
    const limit = length.unknown && id.value === 0x18538067 ? end : length.next + length.value;
    if (limit > end || !Number.isSafeInteger(limit) || limit <= at) return [];
    items.push({ kind: id.value, start: length.next, end: limit });
    at = limit;
  }
  return items;
}

function isAudioWebm(bytes: Buffer): boolean {
  const segment = ebmlElements(bytes).find(({ kind }) => kind === 0x18538067);
  const tracks =
    segment &&
    ebmlElements(bytes, segment.start, segment.end).find(({ kind }) => kind === 0x1654ae6b);
  if (!tracks) return false;
  const entries = ebmlElements(bytes, tracks.start, tracks.end).filter(({ kind }) => kind === 0xae);
  return (
    entries.length > 0 &&
    entries.every((entry) => {
      const type = ebmlElements(bytes, entry.start, entry.end).find(({ kind }) => kind === 0x83);
      return !!type && type.end - type.start === 1 && bytes[type.start] === 2;
    })
  );
}

export function matchesH5Recording(bytes: Buffer, mimeType: string): boolean {
  const sniffed = sniffMediaMime(bytes);
  if (mimeType === 'audio/mp4')
    return (sniffed === 'audio/mp4' || sniffed === 'video/mp4') && isAudioMp4(bytes);
  if (mimeType === 'audio/webm') return sniffed === 'video/webm' && isAudioWebm(bytes);
  if (mimeType === 'audio/wav') return sniffed === mimeType;
  if (mimeType !== 'audio/ogg' || sniffed !== mimeType || bytes.length < 28 || bytes[5] & 1)
    return false;
  const body = 27 + bytes[26];
  return (
    bytes.toString('ascii', body, body + 8) === 'OpusHead' ||
    (bytes[body] === 1 && bytes.toString('ascii', body + 1, body + 7) === 'vorbis')
  );
}

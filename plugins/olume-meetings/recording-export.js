import { base64, fail, MAX_BYTES } from './audio.js';

const EXPORT_CHUNK_BYTES = 256 * 1024;

/**
 * The existing media route checks record ownership. Library saveAs uses the
 * native dialog, validates the current account again and never returns a local path.
 * @param {import('./service.js').MeetingService} service
 * @param {string} id
 */
export async function saveRecordingAs(service, id) {
  const meeting = await service.detail(id);
  if (!meeting || meeting.state !== 'ready' || !meeting.bytes) return fail('invalidRequest');
  // eslint-disable-next-line no-control-regex -- 音频文件名需要移除控制字符。
  const title = meeting.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 180).trim();
  const name = `${title || 'Meeting'}${meeting.ext}`;
  if (meeting.libraryPath) {
    const saved = await service.library({ op: 'saveAs', path: meeting.libraryPath, name });
    return { cancelled: saved.cancelled === true };
  }
  if (meeting.bytes > MAX_BYTES) return fail('invalidRequest');
  const hash = meeting.mediaHash ?? meeting.hash;
  const path = `export-${crypto.randomUUID()}${meeting.ext}`;
  const response = await fetch(`/media/${hash}${meeting.ext}`, { redirect: 'error' });
  if (!response.ok || !response.body) return fail('audioUnavailable');
  const reader = response.body.getReader();
  /** @type {string | undefined} */
  let streamId;
  let staged = false;
  try {
    const started = await service.library({
      op: 'writeBegin', path, totalBytes: meeting.bytes, sha256: hash,
    });
    if (typeof started.streamId !== 'string') return fail('storageError');
    streamId = started.streamId;
    let seq = 0;
    let bytes = 0;
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > meeting.bytes) return fail('audioUnavailable');
      for (let offset = 0; offset < next.value.byteLength; offset += EXPORT_CHUNK_BYTES) {
        const chunk = next.value.slice(offset, offset + EXPORT_CHUNK_BYTES);
        await service.library({
          op: 'writeChunk', streamId, seq: ++seq, content: base64(chunk.buffer), encoding: 'base64',
        });
      }
    }
    if (bytes !== meeting.bytes) return fail('audioUnavailable');
    staged = true;
    await service.library({ op: 'writeCommit', streamId });
    streamId = undefined;
    const saved = await service.library({ op: 'saveAs', path, name });
    return { cancelled: saved.cancelled === true };
  } finally {
    await reader.cancel().catch(() => {});
    if (streamId) await service.library({ op: 'writeAbort', streamId }).catch(() => {});
    if (staged) await service.library({ op: 'delete', path }).catch(() => {});
  }
}

export const MAX_BYTES = 50 * 1024 * 1024;
export const MAX_LIBRARY_AUDIO_BYTES = 2 * 1024 * 1024 * 1024;
export const ACCEPT = '.wav,.mp3,.m4a,.ogg,.webm,.mp4,.mpeg,.mpga';

/** @param {string} code @returns {never} */
export function fail(code) {
  throw new Error(code);
}

/** @param {string} name @param {number} size @param {number} [limit] */
export function checkSelection(name, size, limit = MAX_BYTES) {
  if (!/\.(wav|mp3|m4a|ogg|webm|mp4|mpeg|mpga)$/i.test(name)) fail('unsupported');
  if (!Number.isSafeInteger(size) || size <= 0) fail('invalidAudio');
  if (size > limit) fail('tooLarge');
}

/** 验证完整 WAV 容器边界；其他格式继续由浏览器解码和宿主魔数共同核验。
 * @param {ArrayBuffer} buffer @param {string} name
 */
export function checkAudioBytes(buffer, name) {
  checkSelection(name, buffer.byteLength);
  if (!/\.wav$/i.test(name)) return;
  const view = new DataView(buffer);
  const tag = (/** @type {number} */ at) => String.fromCharCode(...new Uint8Array(buffer, at, 4));
  if (buffer.byteLength < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') fail('invalidAudio');
  const end = view.getUint32(4, true) + 8;
  if (end > buffer.byteLength || end < 44) fail('invalidAudio');
  let format = false;
  let data = false;
  let offset = 12;
  while (offset + 8 <= end) {
    const size = view.getUint32(offset + 4, true);
    if (offset + 8 + size > end) fail('invalidAudio');
    if (tag(offset) === 'fmt ') {
      if (
        size < 16 ||
        view.getUint16(offset + 10, true) === 0 ||
        view.getUint32(offset + 12, true) === 0
      )
        fail('invalidAudio');
      format = true;
    }
    if (tag(offset) === 'data' && size > 0) data = true;
    offset += 8 + size + (size & 1);
  }
  if (!format || !data || offset !== end) fail('invalidAudio');
}

/** @param {ArrayBuffer} buffer */
export async function fingerprint(buffer) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/** 分块转字符串，避免大文件展开参数造成栈溢出。 @param {ArrayBuffer} buffer */
export function base64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunks = [];
  for (let at = 0; at < bytes.length; at += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(at, at + 0x8000)));
  }
  return btoa(chunks.join(''));
}

/** @param {File} file @param {AbortSignal} signal */
export async function readAudio(file, signal) {
  checkSelection(file.name, file.size);
  const bytes = await file.arrayBuffer();
  signal.throwIfAborted();
  checkAudioBytes(bytes, file.name);
  return { name: file.name, bytes, duration: await readAudioDuration(file, signal) };
}

/** Load only browser metadata. Deliberately never materialize a large file. @param {File} file @param {AbortSignal} signal */
export async function readAudioDuration(file, signal) {
  checkSelection(file.name, file.size, MAX_LIBRARY_AUDIO_BYTES);
  const url = URL.createObjectURL(file);
  const audio = new Audio();
  try {
    return await new Promise((resolve, reject) => {
      const stop = () => finish(new Error('cancelled'));
      const timer = setTimeout(() => finish(new Error('invalidAudio')), 15_000);
      const finish = (/** @type {number | Error} */ value) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', stop);
        if (value instanceof Error) reject(value);
        else resolve(value);
      };
      signal.addEventListener('abort', stop, { once: true });
      if (signal.aborted) return stop();
      audio.onloadedmetadata = () =>
        finish(
          Number.isFinite(audio.duration) && audio.duration > 0
            ? audio.duration
            : new Error('invalidAudio'),
        );
      audio.onerror = () => finish(new Error('invalidAudio'));
      audio.preload = 'metadata';
      audio.src = url;
    });
  } finally {
    audio.removeAttribute('src');
    audio.load();
    URL.revokeObjectURL(url);
  }
}

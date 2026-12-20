import { recordingOwner } from './meeting-config.js';
import { base64, fail } from './audio.js';

/** @typedef {Record<string, unknown>} Payload */
/** @typedef {import('./.types/contracts').Meeting} Meeting */

/** @param {Meeting} meeting */
export function recordingUrl(meeting) {
  if (meeting.libraryPath && /^meeting-audio\/[a-f0-9]{8}\/[a-f0-9]{56}\.(wav|mp3|m4a|ogg|webm|mp4)$/.test(meeting.libraryPath))
    return '/library/' + meeting.libraryPath;
  const hash = meeting.mediaHash ?? meeting.hash;
  if (!/^[a-f0-9]{64}$/.test(hash) || !/^\.(wav|mp3|m4a|ogg|webm|mp4)$/.test(meeting.ext)) return fail('invalidAudio');
  return '/media/' + hash + meeting.ext;
}

// 原候选插件与服务之间的内部消息仍由同一个控制器管理。只向桌面发送已发行的通用请求。
/** @param {typeof cindy} host @param {() => Promise<string>} [loadOwner] */
export function createPluginHost(host, loadOwner = recordingOwner) {
  /** @type {Promise<string> | undefined} */
  let scope;
  /** @type {Map<string, AbortController>} */
  const requests = new Map();

  /** @param {string} method @param {Payload} params @returns {Promise<Payload>} */
  async function invoke(method, params) {
    scope ??= loadOwner().catch((error) => { scope = undefined; throw error; });
    const owner = await scope;
    const reply = await host.node.request({ method, params: { ...params, owner }, timeoutMs: 30_000 });
    if (!reply.ok || !reply.result) return fail(reply.errorCode || 'TRANSPORT_ERROR');
    if (!reply.result.ok) return fail(String(reply.result.errorCode ?? 'TRANSPORT_ERROR'));
    return reply.result;
  }

  /** @param {string} runId @param {Meeting} meeting @param {AbortSignal} signal */
  async function stage(runId, meeting, signal) {
    // 只接受 Service 从本插件数据库读取的媒体标识，绝不把路径或端口交给面板指定。
    await invoke('asr/begin', { runId, size: meeting.bytes, name: 'audio' + meeting.ext });
    const response = await fetch(recordingUrl(meeting), { signal, redirect: 'error' });
    if (!response.ok || !response.body) return fail('MEDIA_CHANGED');
    const input = response.body.getReader();
    let offset = 0;
    try {
      for (;;) {
        const { value, done } = await input.read();
        if (done) break;
        for (let start = 0; start < value.length; start += 128 * 1024) {
          signal.throwIfAborted();
          const bytes = value.slice(start, start + 128 * 1024);
          await invoke('asr/append', { runId, offset, data: base64(bytes.buffer) });
          offset += bytes.byteLength;
        }
      }
      if (meeting.bytes !== offset) return fail('MEDIA_CHANGED');
    } finally {
      await input.cancel().catch(() => {});
    }
  }

  /** @param {string} runId @param {AbortSignal} signal */
  async function readResult(runId, signal) {
    let offset = 0;
    const parts = [];
    const decoder = new TextDecoder();
    while (true) {
      signal.throwIfAborted();
      const result = await invoke('asr/result', { runId, offset });
      if (result.waiting) {
        await new Promise((resolve) => setTimeout(resolve, 700));
        continue;
      }
      if (typeof result.data !== 'string' || !result.data || typeof result.size !== 'number') return fail('RESPONSE_INVALID');
      const bytes = Uint8Array.from(atob(result.data), (char) => char.charCodeAt(0));
      offset += bytes.length;
      parts.push(decoder.decode(bytes, { stream: offset < result.size }));
      if (offset === result.size) return JSON.parse(parts.join(''));
    }
  }

  /** @param {string} runId @param {Meeting} meeting @param {import('./.types/contracts').TranscriptionConfig} config */
  async function recognize(runId, meeting, config) {
    const control = new AbortController();
    const { signal } = control;
    requests.set(runId, control);
    try {
      await stage(runId, meeting, signal);
      signal.throwIfAborted();
      const method = config.provider !== 'doubao' ? 'asr/compatible'
        : config.authMode === 'legacy' ? 'asr/legacy' : 'asr/doubao';
      await invoke(method, { runId, config });
      const transcript = await readResult(runId, signal);
      signal.throwIfAborted();
      return { ok: true, kind: 'audio_transcription', runId, transcript,
        model: config.provider === 'doubao' ? (config.resourceId ?? 'volc.bigasr.auc_turbo') : config.model };
    } catch (error) {
      const code = error instanceof Error && /^[A-Z_]{1,50}$/.test(error.message) ? error.message : 'TRANSPORT_ERROR';
      return { ok: false, errorCode: signal.aborted ? 'CANCELLED' : code };
    } finally {
      requests.delete(runId);
      await invoke('asr/forget', { runId }).catch(() => {});
    }
  }
  /** @param {string} runId */
  async function cancel(runId) {
    requests.get(runId)?.abort();
    return invoke('asr/forget', { runId });
  }
  return {
    library: (/** @type {Payload} */ request) => host.library(request),
    recognize,
    cancel,
    testDoubao: (/** @type {import('./.types/contracts').TranscriptionConfig} */ config) =>
      invoke(config.authMode === 'legacy' ? 'asr/legacy' : 'asr/doubao', { config, verify: true }),
    stopTest: () => invoke('asr/stopTest', {}),
    capture: (/** @type {Payload} */ request) => invoke('recording', request),
    send: (/** @type {Payload} */ request) => {
      if (!['oneshot_text', 'deposit_media', 'release_media'].includes(String(request.kind))) return fail('invalidRequest');
      return host.send(request);
    },
  };
}

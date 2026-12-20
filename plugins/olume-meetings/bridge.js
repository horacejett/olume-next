import { fail } from './audio.js';
import { saveRecordingAs } from './recording-export.js';
// 沿用言出法随的本机 Web Locks 发现协议，阻止远程中继猜出频道名。
export const CHANNEL = 'olume-meetings-v2:';
/** @returns {Promise<string | undefined>} */
export async function activeChannel() {
  if (!navigator.locks) return fail('hostUnavailable');
  const { held } = await navigator.locks.query();
  const channels = held?.filter(({ name }) => name?.startsWith(CHANNEL));
  return channels?.length === 1 ? channels[0].name : undefined;
}
export async function connect() {
  const signal = AbortSignal.timeout(10_000);
  while (!signal.aborted) {
    const response = await fetch('/wake', { method: 'POST', signal });
    if (!response.ok) break;
    const { state } = await response.json();
    if (state === 'running') {
      const name = await activeChannel();
      if (name) return new BroadcastChannel(name);
    } else if (state !== 'starting') break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return fail('hostUnavailable');
}


/** @param {import('./service.js').MeetingService} service @param {BroadcastChannel} channel */
export function serve(service, channel) {
  /** @type {Map<string, Promise<unknown>>} */
  const requests = new Map();
  /** @type {Map<string, AbortController>} */
  const imports = new Map();
  /** @type {string[]} */
  const completed = [];
  service.onChanged = () => channel.postMessage({ type: 'changed' });
  channel.onmessage = async ({ data }) => {
    if (!data || data.type !== 'request' || typeof data.id !== 'string' || data.id.length > 80)
      return;
    const { id, op, payload } = data;
    channel.postMessage({ type: 'ack', id });
    if (!requests.has(id)) {
      const operation = async () => {
        if (op === 'cancel') {
          imports.get(payload)?.abort();
          return null;
        }
        if (op === 'transcribe' && typeof payload?.hash === 'string') {
          const result = await service.transcriptions.start(payload.hash, payload.config);
          service.delivery.afterManualTranscription(payload.hash, result.runId);
          return result;
        }
        if (op === 'cancel-transcription' && typeof payload === 'string')
          return service.transcriptions.cancel(payload);
        if (op === 'generate-summary' && typeof payload?.hash === 'string')
          return service.summaries.start(payload.hash, payload.options);
        if (op === 'cancel-summary' && typeof payload === 'string')
          return service.summaries.cancel(payload);
        if (op === 'rename-speaker' && typeof payload?.hash === 'string'
          && typeof payload.speaker === 'string' && typeof payload.name === 'string')
          return service.summaries.renameSpeaker(payload.hash, payload.speaker, payload.name);
        if (op === 'toggle-summary-action' && typeof payload?.hash === 'string'
          && typeof payload.id === 'string' && typeof payload.completed === 'boolean')
          return service.summaries.setAction(payload.hash, payload.id, payload.completed);
        if (op === 'recording-status') {
          const current = await service.capture('status');
          if (current.state !== 'idle') service.watchRecording();
          return current;
        }
        if (op === 'open-recording') return service.openRecording(typeof payload === 'string' ? payload : '');
        if (op === 'control-recording' && typeof payload?.id === 'string'
            && ['pause', 'resume', 'stop', 'interrupt'].includes(payload.action))
          return service.capture(payload.action, payload.id);
        if (op === 'test-doubao') {
          const { readTranscriptionConfig } = await import('./meeting-config.js');
          const config = await readTranscriptionConfig();
          if (config.provider !== 'doubao' || !service.host.testDoubao) return fail('asrConfigure');
          return service.host.testDoubao(config);
        }
        if (op === 'credentials-changing') {
          await service.host.stopTest?.();
          service.delivery.revoke();
          await Promise.all([...service.transcriptions.jobs.keys()].map((hash) => service.transcriptions.cancel(hash)));
          return null;
        }
        if (op === 'collect-recording' && typeof payload === 'string')
          return service.collectRecording(payload);
        if (op === 'list') return service.list(
          typeof payload === 'number' ? payload : typeof payload?.offset === 'number' ? payload.offset : 0,
          typeof payload?.search === 'string' ? payload.search : '',
        );
        if (op === 'detail' && typeof payload === 'string') return service.detail(payload);
        if (op === 'save-recording' && typeof payload === 'string') return saveRecordingAs(service, payload);
        if (op === 'delete' && typeof payload === 'string') return service.delete(payload);
        if (op === 'rename' && typeof payload?.hash === 'string' && typeof payload.title === 'string')
          return service.rename(payload.hash, payload.title);
        const isAudio = (/** @type {Partial<import('./.types/contracts').AudioInput> | undefined} */ audio) =>
          audio?.bytes instanceof ArrayBuffer && typeof audio.name === 'string' && typeof audio.duration === 'number';
        const singleAudio = op === 'import' && isAudio(payload);
        const libraryAudio = op === 'import-library' && payload?.file instanceof File && typeof payload.duration === 'number';
        const legacyMeeting = op === 'import-legacy' && payload?.meeting &&
          (payload.audio === undefined || isAudio(payload.audio));
        const legacyLarge = legacyMeeting && payload.largeFile instanceof File && typeof payload.duration === 'number';
        if (singleAudio || libraryAudio || legacyMeeting) {
          const controller = new AbortController();
          imports.set(id, controller);
          try {
            if (singleAudio || libraryAudio) {
              const result = singleAudio ? await service.importAudio(payload, controller.signal)
                : await service.importLargeFile(payload.file, payload.duration, controller.signal);
              if (!result.duplicate && !controller.signal.aborted && payload.autoProcess === true)
                service.delivery.enqueue(result.meeting.hash, id, payload.diarization);
              return result;
            }
            if (legacyLarge) return await service.importLargeFile(payload.largeFile, payload.duration, controller.signal, payload.meeting);
            return await service.importLegacy(payload.meeting, payload.audio, controller.signal);
          } finally {
            imports.delete(id);
          }
        }
        return fail('invalidRequest');
      };
      requests.set(id, operation());
    }
    try {
      channel.postMessage({ type: 'result', id, ok: true, value: await requests.get(id) });
    } catch (error) {
      channel.postMessage({
        type: 'result',
        id,
        ok: false,
        error: error instanceof Error ? error.message : 'storageError',
      });
    } finally {
      if (!completed.includes(id)) completed.push(id);
      while (completed.length > 128) requests.delete(/** @type {string} */ (completed.shift()));
    }
  };
}

/** @param {BroadcastChannel} channel */
export function client(channel) {
  /** @param {string} op @param {unknown} [payload] @param {string} [id] @param {AbortSignal} [signal] @returns {Promise<unknown>} */
  return async (op, payload, id = crypto.randomUUID(), signal) => {
    const wake = await fetch('/wake', { method: 'POST' });
    if (!wake.ok) return fail('hostUnavailable');
    const state = (await wake.json()).state;
    if (state === 'off' || state === 'fused' || state === 'crashed') return fail('hostUnavailable');
    if (signal?.aborted) return fail('cancelled');
    return new Promise((resolve, reject) => {
      let acknowledged = false;
      // 导入尚未送达时不发送孤立取消；收到 ACK 后再补发，避免唤醒顺序竞态。
      const cancel = () => {
        if (acknowledged)
          channel.postMessage({ type: 'request', id: `${id}-cancel`, op: 'cancel', payload: id });
      };
      const send = () => channel.postMessage({ type: 'request', id, op, payload });
      const retry = setInterval(send, 500);
      const cleanup = () => {
        clearInterval(retry);
        clearTimeout(timeout);
        channel.removeEventListener('message', receive);
        signal?.removeEventListener('abort', cancel);
      };
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error('hostUnavailable'));
      }, op === 'import-library' || op === 'collect-recording' || op === 'import-legacy' ? 30 * 60_000 : 120_000);
      const receive = (
        /** @type {MessageEvent<import('./.types/contracts').PanelReply>} */ event,
      ) => {
        const message = event.data;
        if (message.id !== id) return;
        if (message.type === 'ack') {
          acknowledged = true;
          clearInterval(retry);
          if (signal?.aborted) cancel();
          return;
        }
        if (message.type !== 'result') return;
        cleanup();
        if (message.ok) resolve(message.value);
        else reject(new Error(message.error || 'storageError'));
      };
      channel.addEventListener('message', receive);
      signal?.addEventListener('abort', cancel, { once: true });
      send();
    });
  };
}

import { speakerLabel } from './summary.js';

/** @typedef {import('./.types/contracts').TranscriptionRecord} TranscriptionRecord */
/** @typedef {typeof import('./locale.js').translations.en} Texts */

/** @param {TranscriptionRecord['state'] | undefined} state @param {Texts} t */
export function transcriptionLabel(state, t) {
  return state
    ? {
        running: t.asrRunning,
        cancelling: t.asrCancelling,
        completed: t.asrCompleted,
        error: t.asrError,
        cancelled: t.asrCancelled,
        interrupted: t.asrInterrupted,
      }[state] || t.asrError
    : t.notTranscribed;
}

/** @param {string | undefined} code @param {Texts} t */
export function transcriptionError(code, t) {
  if (!code) return '';
  const errors = /** @type {Texts & {asrProviderLimit?: string, asrMediaChanged?: string, asrCredentialsChanged?: string}} */ (t);
  /** @type {Record<string, string>} */
  const labels = {
    PERMISSION_DENIED: t.asrConfigure,
    UPSTREAM_UNAVAILABLE: '暂时无法连接转写服务，请检查服务地址和网络后重试。',
    TRANSPORT_ERROR: '本机转写服务暂时不可用，请重新打开会议插件后重试。',
    AUTH_REJECTED: t.asrAuthRejected,
    AUDIO_FORMAT: t.asrDoubaoFormat,
    AUDIO_TOO_LARGE: errors.asrProviderLimit ?? t.asrError,
    AUDIO_PROVIDER_LIMIT: errors.asrProviderLimit ?? t.asrError,
    MEDIA_CHANGED: errors.asrMediaChanged ?? t.asrError,
    CREDENTIALS_CHANGED: errors.asrCredentialsChanged ?? t.asrInterrupted,
    TIMEOUT: t.asrTimeout,
    RESPONSE_INVALID: t.asrInvalidResponse,
    UNSUPPORTED: t.asrUnsupported,
    INVALID_PARAMS: t.asrConfigure,
    BUSY: t.asrBusy,
    CANCELLED: t.asrCancelled,
    INTERRUPTED: t.asrInterrupted,
    LIVE_INTERRUPTED: t.asrLiveInterrupted,
    RECORDING_RECOVERED: t.asrRecordingRecovered,
  };
  return labels[code] || t.asrError;
}

/** @param {import('./.types/contracts').Transcript} transcript
 * @param {Record<string, string>} speakers */
export function formatTranscriptForClipboard(transcript, speakers) {
  if (transcript.segments.length === 0) return transcript.text;
  return transcript.segments.map((segment) => {
    const seconds = Math.floor(segment.startMs / 1000);
    const hours = Math.floor(seconds / 3600);
    const minute = String(Math.floor(seconds / 60) % 60).padStart(2, '0');
    const second = String(seconds % 60).padStart(2, '0');
    const timestamp = hours ? `${hours}:${minute}:${second}` : `${minute}:${second}`;
    const speaker = segment.speaker ? `${speakerLabel(speakers, segment.speaker)}: ` : '';
    return `[${timestamp}] ${speaker}${segment.text}`;
  }).join('\n');
}

/** @param {HTMLElement} container @param {TranscriptionRecord | undefined} record
 * @param {Texts} t @param {HTMLAudioElement} audio
 * @param {Record<string,string>} speakers @param {(id: string, name: string) => void} rename */
export function renderTranscript(container, record, t, audio, speakers, rename) {
  container.replaceChildren();
  const body = record?.transcript;
  if (!body || (!body.text && body.segments.length === 0)) {
    const empty = document.createElement('p');
    empty.textContent = record?.state === 'completed' ? t.asrNoSpeech : t.transcriptEmpty;
    container.append(empty);
    return;
  }
  if (record?.state !== 'completed') {
    const retained = document.createElement('p');
    retained.textContent = t.asrRetryHint;
    container.append(retained);
  }
  if (body.segments.length === 0) {
    const hint = document.createElement('p');
    hint.textContent = t.asrNoTimestamps;
    const text = document.createElement('p');
    text.className = 'transcript-text';
    text.textContent = body.text;
    container.append(hint, text);
    return;
  }
  for (const segment of body.segments) {
    const row = document.createElement('article');
    row.className = 'transcript-segment';
    const seek = document.createElement('button');
    const seconds = Math.floor(segment.startMs / 1000);
    const milliseconds = segment.startMs % 1000;
    seek.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}${milliseconds ? '.' + String(milliseconds).padStart(3, '0') : ''}`;
    seek.title = `${segment.startMs / 1000} s`;
    seek.disabled = !audio.getAttribute('src');
    seek.onclick = () => {
      audio.currentTime = segment.startMs / 1000;
    };
    const text = document.createElement('p');
    text.className = 'transcript-text';
    text.textContent = segment.text;
    row.append(seek);
    const speaker = segment.speaker;
    if (speaker) {
      const name = speakerLabel(speakers, speaker);
      const label = document.createElement('button');
      label.textContent = name;
      label.title = t.renameSpeaker;
      label.onclick = () => rename(speaker, name);
      row.append(label);
    }
    row.append(text);
    container.append(row);
  }
}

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
  /** @type {Record<string, string>} */
  const labels = {
    AUTH_REJECTED: t.asrAuthRejected,
    TIMEOUT: t.asrTimeout,
    RESPONSE_INVALID: t.asrInvalidResponse,
    UNSUPPORTED: t.asrUnsupported,
    INVALID_PARAMS: t.asrConfigure,
    BUSY: t.asrBusy,
    CANCELLED: t.asrCancelled,
    INTERRUPTED: t.asrInterrupted,
  };
  return labels[code] || t.asrError;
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

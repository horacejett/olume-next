import { openLegacyArchive } from './legacy-archive.js';
import { ACCEPT, MAX_BYTES, readAudio, readAudioDuration } from './audio.js';
import { CHANNEL, client } from './bridge.js';
import { meetingLocale, translations } from './locale.js';
import { mountSettings, readTranscriptionConfig } from './settings-form.js';
import { formatTranscriptForClipboard, renderTranscript, transcriptionLabel, transcriptionError } from './transcript-view.js';
import { renderSummary } from './summary-view.js';

/** @typedef {import('./.types/contracts').Meeting} Meeting */
/** @template {HTMLElement} T @param {string} id @returns {T} */
function element(id) {
  return /** @type {T} */ (document.getElementById(id));
}
/** @type {HTMLInputElement} */ const file = element('file');
/** @type {HTMLInputElement} */ const search = element('search');
/** @type {HTMLInputElement} */ const folder = element('legacy-folder');
/** @type {HTMLAudioElement} */ const audio = element('audio');
/** @type {HTMLDialogElement} */ const confirmation = element('confirmation');
/** @type {HTMLDialogElement} */ const speakerDialog = element('speaker-dialog');
/** @type {HTMLInputElement} */ const speakerName = element('speaker-name');
/** @type {{hash: string, speaker: string} | undefined} */ let speakerTarget;
/** @type {HTMLDialogElement} */ const renameDialog = element('rename-dialog');
/** @type {HTMLInputElement} */ const meetingTitle = element('meeting-title');
/** @type {HTMLDialogElement} */ const transcriptCopyDialog = element('transcript-copy-dialog');
/** @type {HTMLTextAreaElement} */ const transcriptCopyText = element('transcript-copy-text');
transcriptCopyDialog.onclose = () => { transcriptCopyText.value = ''; };
const channel = new BroadcastChannel(CHANNEL);
const request = client(channel);
let locale = meetingLocale(undefined, navigator.language);
let t = translations[locale];
/** @type {Meeting[]} */ let meetings = [];
/** @type {Meeting | undefined} */ let selected;
/** @type {{ id: string; controller: AbortController; dispatched: boolean } | undefined} */ let job;
let busy = false;
let loaded = false;
let hasMore = false;
let listRevision = 0;
let searchTimer = 0;
let noticeKey = '';
/** @type {Record<string, number>} */ let noticeValues = {};
let captureChecking = false;
let captureActive = false;
/** @type {string | undefined} */ let failedCapture;
const settings = mountSettings(element('asr-settings'), () => t);

/** @param {string} key */
function translate(key) {
  return t[/** @type {keyof typeof t} */ (key)] || t.storageError;
}
/** @param {string} key */
function noticeText(key) {
  return translate(key).replace(/\{(\w+)\}/g, (_, field) => String(noticeValues[field] ?? ''));
}
/** @param {string} key @param {boolean} [error] @param {Record<string,number>} [values] */
function notice(key, error = false, values = {}) {
  noticeKey = key;
  noticeValues = values;
  element('notice').hidden = !key;
  element('notice').textContent = key ? noticeText(key) : '';
  element('notice').dataset.error = String(error);
}
/** @param {unknown} error */
function showError(error) {
  notice(error instanceof Error ? error.message : 'storageError', true);
}
/** @param {number} seconds */
function duration(seconds) {
  const total = Math.floor(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
/** @param {number} time */
function date(time) {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(time);
}

function renderList() {
  element('empty').hidden = !loaded || meetings.length > 0;
  element('empty').textContent = search.value.trim() ? t.historyNoMatch : t.empty;
  element('loading').hidden = loaded;
  element('more').hidden = !hasMore;
  element('list').replaceChildren(
    ...meetings.map((meeting) => {
      const li = document.createElement('li');
      const button = document.createElement('button');
      button.className = 'record';
      button.setAttribute('aria-current', String(meeting.hash === selected?.hash));
      const title = document.createElement('span');
      title.textContent = meeting.title;
      const meta = document.createElement('span');
      meta.className = 'meta';
      meta.textContent = `${date(meeting.createdAt)} · ${duration(meeting.duration)} · ${transcriptionLabel(meeting.transcriptionState, t)}`;
      button.append(title, meta);
      button.onclick = async () => {
        try {
          selected = /** @type {Meeting | undefined} */ (await request('detail', meeting.hash));
          renderList();
          renderDetail();
        } catch (error) {
          showError(error);
        }
      };
      li.append(button);
      return li;
    }),
  );
}

function renderDetail() {
  const meeting = selected;
  element('placeholder').hidden = Boolean(meeting);
  element('detail').hidden = !meeting;
  const source = meeting?.state === 'ready' && meeting.bytes > 0
    ? meeting.libraryPath ? `/library/${meeting.libraryPath}` : `/media/${meeting.mediaHash ?? meeting.hash}${meeting.ext}`
    : null;
  if (audio.getAttribute('src') !== source || (source && audio.error)) {
    audio.pause();
    if (source) audio.src = source;
    else audio.removeAttribute('src');
    audio.load();
    element('audio-error').hidden = true;
  }
  /** @type {HTMLButtonElement} */ (element('rename')).disabled =
    busy || meeting?.state !== 'ready';
  if (!meeting) return;
  element('detail-title').textContent = meeting.title;
  const fields = [
    [t.originalName, meeting.originalName],
    [t.duration, duration(meeting.duration)],
    [t.size, `${(meeting.bytes / 1024 / 1024).toFixed(2)} MiB`],
    [t.importedAt, date(meeting.createdAt)],
  ];
  element('metadata').replaceChildren(
    ...fields.flatMap(([label, value]) => {
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = value;
      return [dt, dd];
    }),
  );
  element('record-state').textContent = meeting.state === 'ready' && !meeting.bytes
    ? t.legacyNoAudio : translate(meeting.state);
  audio.hidden = !source;
  element('save-recording').hidden = !source;
  audio.setAttribute('aria-label', meeting.title);
  renderTranscription();
}

function renderTranscription() {
  const record = selected?.transcription;
  const active = record?.state === 'running' || record?.state === 'cancelling';
  element('transcription-state').textContent = transcriptionLabel(record?.state, t);
  const start = /** @type {HTMLButtonElement} */ (element('transcribe'));
  start.textContent = record ? t.asrRestart : t.asrStart;
  start.hidden = selected?.bytes === 0;
  element('asr-hint').hidden = start.hidden;
  start.disabled = busy || active || selected?.state !== 'ready' || Boolean(selected?.libraryPath);
  element('asr-hint').textContent = selected?.libraryPath ? t.asrLargeLocal : t.asrSendHint;
  const copy = /** @type {HTMLButtonElement} */ (element('copy-transcript'));
  copy.hidden = !record?.transcript.text && !record?.transcript.segments.length;
  const cancel = /** @type {HTMLButtonElement} */ (element('cancel-transcription'));
  cancel.hidden = !active;
  cancel.disabled = busy || record?.state === 'cancelling';
  const error = element('transcription-error');
  error.hidden = !record?.errorCode;
  error.textContent = transcriptionError(record?.errorCode, t);
  renderTranscript(element('transcript-content'), record, t, audio, selected?.speakers ?? {}, (speaker, name) => {
    if (!selected || busy) return;
    speakerTarget = { hash: selected.hash, speaker };
    speakerName.value = name;
    speakerDialog.returnValue = '';
    speakerDialog.showModal();
    speakerName.select();
  });
  renderSummary(
    element('summary-content'), selected?.summary, t,
    (id, completed) => void runDetailAction('toggle-summary-action', { hash: selected?.hash, id, completed }),
  );
  const generate = /** @type {HTMLButtonElement} */ (element('generate-summary'));
  generate.disabled = busy || Boolean(selected?.summaryRunning) || record?.state !== 'completed';
  element('cancel-summary').hidden = !selected?.summaryRunning;
  const status = element('summary-state');
  status.hidden = !selected?.summaryRunning && !selected?.summaryError;
  status.textContent = selected?.summaryRunning ? t.summaryRunning
    : selected?.summaryError ? translate(selected.summaryError) : '';
}

/** @param {boolean} value */
function setBusy(value) {
  busy = value;
  for (const id of ['choose', 'record', 'legacy', 'refresh', 'delete', 'more', 'save-recording']) {
    /** @type {HTMLButtonElement} */ (element(id)).disabled = value;
  }
  /** @type {HTMLButtonElement} */ (element('rename')).disabled =
    value || selected?.state !== 'ready';
  element('progress').hidden = !job;
  /** @type {HTMLButtonElement} */ (element('cancel')).disabled = Boolean(
    job?.controller.signal.aborted,
  );
  renderTranscription();
}

/** @param {boolean} [append] */
async function reload(append = false) {
  const revision = ++listRevision;
  const result = /** @type {Meeting[]} */ (await request('list', {
    offset: append ? meetings.length : 0,
    search: search.value.trim(),
  }));
  if (revision !== listRevision) return;
  meetings = append ? [...meetings, ...result] : result;
  hasMore = result.length === 50;
  loaded = true;
  if (selected) {
    const hash = selected.hash;
    const detail = /** @type {Meeting | undefined} */ (await request('detail', hash));
    if (revision !== listRevision) return;
    if (selected?.hash === hash) selected = detail;
  }
  renderList();
  renderDetail();
}

function renderLocale() {
  document.documentElement.lang = locale;
  document.title = t.title;
  element('choose').title = t.limit;
  element('legacy').title = t.legacyFolder;
  search.placeholder = t.historySearch;
  search.setAttribute('aria-label', t.historySearch);
  document.querySelectorAll('[data-text]').forEach((node) => {
    node.textContent = translate(/** @type {HTMLElement} */ (node).dataset.text || '');
  });
  if (noticeKey) element('notice').textContent = noticeText(noticeKey);
  settings.translate();
  renderList();
  renderDetail();
}

async function loadLocale() {
  const response = await fetch('/app-context');
  if (!response.ok) throw new Error('hostUnavailable');
  const data = await response.json();
  locale = meetingLocale(data.context?.locale, navigator.language);
  t = translations[locale];
  renderLocale();
}

/** @param {boolean} [open] */
async function checkRecording(open = false) {
  if (captureChecking) return;
  captureChecking = true;
  try {
    const status = /** @type {{ok: boolean, state?: string, id?: string}} */ (
      await request(open ? 'open-recording' : 'recording-status')
    );
    if (!status.ok) {
      captureActive = false;
      if (open) notice('recordingError', true);
      return;
    }
    captureActive = status.state !== 'idle';
    element('record').hidden = false;
    const current = element('recording-status');
    current.hidden = status.state === 'idle';
    current.textContent = status.state === 'ready' ? t.recordingSaving
      : status.state === 'recording' ? t.recordingRunning : t.recordingWindow;
    if (status.state === 'ready' && status.id && !busy && (open || failedCapture !== status.id)) {
      failedCapture = undefined;
      setBusy(true);
      try {
        const imported = /** @type {{meeting: Meeting}} */ (await request('collect-recording', status.id));
        captureActive = false;
        current.hidden = true;
        selected = imported.meeting;
        await reload();
        notice('saved');
      } catch (error) {
        failedCapture = status.id;
        captureActive = false;
        current.hidden = true;
        showError(error);
      } finally {
        setBusy(false);
      }
    }
  } catch (error) {
    if (open) showError(error);
  } finally {
    captureChecking = false;
  }
}
element('record').onclick = () => { if (!busy) void checkRecording(true); };
const captureTimer = window.setInterval(() => {
  if (captureActive && !document.hidden) void checkRecording();
}, 1500);
window.addEventListener('pagehide', () => clearInterval(captureTimer), { once: true });
void checkRecording();
search.oninput = () => {
  listRevision++;
  element('more').hidden = true;
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => { void reload().catch(showError); }, 160);
};
element('copy-transcript').onclick = async () => {
  const current = selected;
  if (!current?.transcription) return;
  const text = formatTranscriptForClipboard(current.transcription.transcript, current.speakers ?? {});
  try {
    await navigator.clipboard.writeText(text);
    notice('transcriptCopied');
  } catch {
    if (selected !== current || transcriptCopyDialog.open) return;
    transcriptCopyText.value = text;
    transcriptCopyDialog.showModal();
    transcriptCopyText.select();
  }
};
element('save-recording').onclick = async () => {
  if (busy || !selected?.bytes || selected.state !== 'ready') return;
  setBusy(true);
  try {
    const result = /** @type {{ cancelled: boolean }} */ (await request('save-recording', selected.hash));
    if (!result.cancelled) notice('recordingExported');
  } catch (error) {
    showError(error);
  } finally {
    setBusy(false);
  }
};
file.accept = ACCEPT;
element('choose').onclick = () => {
  if (!busy) file.click();
};
file.onchange = () => {
  const chosen = file.files?.[0];
  file.value = '';
  if (chosen) void importFile(chosen);
};
// Same import path as the picker. The host can reject unsupported payloads even
// when the browser drag target has already accepted a file.
document.addEventListener('dragover', (event) => {
  if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
});
document.addEventListener('drop', (event) => {
  const files = event.dataTransfer?.files;
  if (!files?.length) return;
  event.preventDefault();
  if (busy) return;
  if (files.length !== 1) {
    notice('chooseSingleAudio', true);
    return;
  }
  void importFile(files[0]);
});
/** @param {File} chosen */
async function importFile(chosen) {
  if (busy) return;
  job = { id: crypto.randomUUID(), controller: new AbortController(), dispatched: false };
  const current = job;
  notice('');
  setBusy(true);
  try {
    const signal = current.controller.signal;
    const large = chosen.size > MAX_BYTES;
    const input = large ? { file: chosen, duration: await readAudioDuration(chosen, signal) }
      : await readAudio(chosen, signal);
    current.dispatched = true;
    const result = /** @type {{ meeting: Meeting; duplicate: boolean }} */ (
      await request(large ? 'import-library' : 'import', input, current.id, signal)
    );
    selected = result.meeting;
    notice(result.duplicate ? 'duplicate' : 'saved');
  } catch (error) {
    // 只有宿主明确清理完成才显示已取消；写入或释放失败必须保留可恢复错误。
    if (!current.dispatched && current.controller.signal.aborted) notice('cancelled');
    else if (error instanceof Error && error.message === 'cancelled') notice('cancelled');
    else showError(error);
  } finally {
    job = undefined;
    try {
      await reload();
    } catch (error) {
      showError(error);
    }
    setBusy(false);
  }
}
element('legacy').onclick = () => {
  if (!busy) folder.click();
};
folder.onchange = () => {
  const files = Array.from(folder.files ?? []);
  folder.value = '';
  if (files.length && !busy) void importLegacyFolder(files);
};

/** @param {File[]} files */
async function importLegacyFolder(files) {
  const controller = new AbortController();
  job = { id: crypto.randomUUID(), controller, dispatched: false };
  const current = job;
  const counts = { imported: 0, skipped: 0, audioUnavailable: 0, failed: 0 };
  notice('');
  setBusy(true);
  try {
    const archive = await openLegacyArchive(files);
    for (const id of archive.ids) {
      controller.signal.throwIfAborted();
      try {
        const { meeting, recording } = await archive.read(id, true);
        let media = {};
        if (recording) {
          try {
            media = recording.size > MAX_BYTES
              ? { largeFile: recording, duration: await readAudioDuration(recording, controller.signal) }
              : { audio: await readAudio(recording, controller.signal) };
          } catch {
            controller.signal.throwIfAborted();
          }
        }
        current.id = crypto.randomUUID();
        const result = /** @type {{meeting: Meeting, duplicate: boolean}} */ (
          await request('import-legacy', { meeting, ...media }, current.id, controller.signal)
        );
        selected = result.meeting;
        if (result.duplicate) counts.skipped++;
        else counts.imported++;
        if (meeting.recordingName && !result.meeting.bytes) counts.audioUnavailable++;
      } catch {
        controller.signal.throwIfAborted();
        counts.failed++;
      }
    }
    notice('legacyReport', counts.failed > 0, counts);
  } catch {
    notice(controller.signal.aborted ? 'legacyStopped' : 'legacyArchiveInvalid', !controller.signal.aborted, counts);
  } finally {
    job = undefined;
    try {
      await reload();
    } catch (error) {
      showError(error);
    }
    setBusy(false);
  }
}
element('cancel').onclick = () => {
  if (!job) return;
  job.controller.abort();
  setBusy(true);
};
element('refresh').onclick = async () => {
  notice('');
  setBusy(true);
  try {
    await loadLocale();
    await reload();
  } catch (error) {
    showError(error);
  } finally {
    setBusy(false);
  }
};
element('more').onclick = async () => {
  setBusy(true);
  try {
    await reload(true);
  } catch (error) {
    showError(error);
  } finally {
    setBusy(false);
  }
};
element('delete').onclick = () => {
  if (!selected || busy) return;
  element('delete-name').textContent = selected.title;
  confirmation.returnValue = '';
  confirmation.showModal();
};
element('rename').onclick = () => {
  if (busy || selected?.state !== 'ready') return;
  meetingTitle.value = selected.title;
  renameDialog.returnValue = '';
  renameDialog.showModal();
  meetingTitle.select();
};
renameDialog.onclose = async () => {
  if (renameDialog.returnValue !== 'save' || selected?.state !== 'ready') return;
  const { hash } = selected;
  setBusy(true);
  try {
    await request('rename', { hash, title: meetingTitle.value });
    await reload();
    notice('renamed');
  } catch (error) {
    showError(error);
  } finally {
    setBusy(false);
  }
};
/** @param {string} op @param {unknown} payload */
async function runDetailAction(op, payload) {
  if (busy) return;
  setBusy(true);
  notice('');
  try {
    await request(op, payload);
    await reload();
  } catch (error) {
    showError(error);
  } finally {
    setBusy(false);
  }
}
speakerDialog.onclose = () => {
  const target = speakerTarget;
  speakerTarget = undefined;
  if (speakerDialog.returnValue === 'save' && target)
    void runDetailAction('rename-speaker', { ...target, name: speakerName.value });
};
element('generate-summary').onclick = () => {
  if (!selected) return;
  const template = /** @type {HTMLSelectElement} */ (element('summary-template')).value;
  const language = /** @type {HTMLSelectElement} */ (element('summary-language')).value;
  const instruction = /** @type {HTMLTextAreaElement} */ (element('summary-instruction')).value;
  void runDetailAction('generate-summary', { hash: selected.hash, options: { template, language, instruction } });
};
element('cancel-summary').onclick = () => {
  if (selected) void runDetailAction('cancel-summary', selected.hash);
};
element('transcribe').onclick = async () => {
  if (!selected || busy) return;
  const hash = selected.hash;
  setBusy(true);
  notice('');
  try {
    const config = await readTranscriptionConfig();
    await request('transcribe', { hash, config });
    await reload();
  } catch (error) {
    showError(error);
  } finally {
    setBusy(false);
  }
};
element('cancel-transcription').onclick = async () => {
  if (!selected || busy) return;
  const hash = selected.hash;
  setBusy(true);
  try {
    await request('cancel-transcription', hash);
    await reload();
  } catch (error) {
    showError(error);
  } finally {
    setBusy(false);
  }
};
confirmation.onclose = async () => {
  if (confirmation.returnValue !== 'delete' || !selected) return;
  const hash = selected.hash;
  setBusy(true);
  try {
    await request('delete', hash);
    selected = undefined;
    notice('deleted');
  } catch (error) {
    showError(error);
  } finally {
    try {
      await reload();
    } catch (error) {
      showError(error);
    }
    setBusy(false);
  }
};
audio.onerror = () => {
  if (!audio.hasAttribute('src')) return;
  element('audio-error').hidden = false;
  element('audio-error').textContent = t.playbackError;
};
channel.addEventListener('message', (event) => {
  if (event.data?.type === 'locale-changed') void loadLocale().catch(showError);
  if (event.data?.type === 'changed') void reload().catch(showError);
});
renderLocale();
void loadLocale()
  .then(() => reload())
  .catch(showError);

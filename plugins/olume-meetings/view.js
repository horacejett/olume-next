import { ACCEPT, readAudio } from './audio.js';
import { CHANNEL, client } from './bridge.js';
import { words } from './locale.js';
import { mountSettings, readTranscriptionConfig } from './settings-form.js';
import { renderTranscript, transcriptionLabel, transcriptionError } from './transcript-view.js';

/** @typedef {import('./.types/contracts').Meeting} Meeting */
/** @template {HTMLElement} T @param {string} id @returns {T} */
function element(id) {
  return /** @type {T} */ (document.getElementById(id));
}
/** @type {HTMLInputElement} */ const file = element('file');
/** @type {HTMLAudioElement} */ const audio = element('audio');
/** @type {HTMLDialogElement} */ const confirmation = element('confirmation');
/** @type {HTMLDialogElement} */ const renameDialog = element('rename-dialog');
/** @type {HTMLInputElement} */ const meetingTitle = element('meeting-title');
const channel = new BroadcastChannel(CHANNEL);
const request = client(channel);
let locale = 'en';
let t = words(locale);
/** @type {Meeting[]} */ let meetings = [];
/** @type {Meeting | undefined} */ let selected;
/** @type {{ id: string; controller: AbortController; dispatched: boolean } | undefined} */ let job;
let busy = false;
let loaded = false;
let hasMore = false;
let noticeKey = '';
const settings = mountSettings(element('asr-settings'), () => t);

/** @param {string} key */
function translate(key) {
  return t[/** @type {keyof typeof t} */ (key)] || t.storageError;
}
/** @param {string} key @param {boolean} [error] */
function notice(key, error = false) {
  noticeKey = key;
  element('notice').hidden = !key;
  element('notice').textContent = key ? translate(key) : '';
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
  const source = meeting?.state === 'ready' ? `/media/${meeting.hash}${meeting.ext}` : null;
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
  element('record-state').textContent = translate(meeting.state);
  audio.hidden = meeting.state !== 'ready';
  audio.setAttribute('aria-label', meeting.title);
  renderTranscription();
}

function renderTranscription() {
  const record = selected?.transcription;
  const active = record?.state === 'running' || record?.state === 'cancelling';
  element('transcription-state').textContent = transcriptionLabel(record?.state, t);
  const start = /** @type {HTMLButtonElement} */ (element('transcribe'));
  start.textContent = record ? t.asrRestart : t.asrStart;
  start.disabled = busy || active || selected?.state !== 'ready';
  const cancel = /** @type {HTMLButtonElement} */ (element('cancel-transcription'));
  cancel.hidden = !active;
  cancel.disabled = busy || record?.state === 'cancelling';
  const error = element('transcription-error');
  error.hidden = !record?.errorCode;
  error.textContent = transcriptionError(record?.errorCode, t);
  renderTranscript(element('transcript-content'), record, t, audio);
}

/** @param {boolean} value */
function setBusy(value) {
  busy = value;
  for (const id of ['choose', 'refresh', 'delete', 'more']) {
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
  const result = /** @type {Meeting[]} */ (await request('list', append ? meetings.length : 0));
  meetings = append ? [...meetings, ...result] : result;
  hasMore = result.length === 50;
  loaded = true;
  if (selected) {
    const hash = selected.hash;
    const detail = /** @type {Meeting | undefined} */ (await request('detail', hash));
    if (selected?.hash === hash) selected = detail;
  }
  renderList();
  renderDetail();
}

function renderLocale() {
  document.documentElement.lang = locale;
  document.title = t.title;
  element('choose').title = t.limit;
  document.querySelectorAll('[data-text]').forEach((node) => {
    node.textContent = translate(/** @type {HTMLElement} */ (node).dataset.text || '');
  });
  if (noticeKey) element('notice').textContent = translate(noticeKey);
  settings.translate();
  renderList();
  renderDetail();
}

async function loadLocale() {
  const response = await fetch('/app-context');
  if (!response.ok) throw new Error('hostUnavailable');
  const data = await response.json();
  const next = data.context?.locale;
  locale = ['en', 'zh-CN', 'zh-TW', 'ja', 'ko'].includes(next) ? next : 'en';
  t = words(locale);
  renderLocale();
}

file.accept = ACCEPT;
element('choose').onclick = () => {
  if (!busy) file.click();
};
file.onchange = async () => {
  const chosen = file.files?.[0];
  file.value = '';
  if (!chosen || busy) return;
  job = { id: crypto.randomUUID(), controller: new AbortController(), dispatched: false };
  const current = job;
  notice('');
  setBusy(true);
  try {
    const input = await readAudio(chosen, current.controller.signal);
    current.dispatched = true;
    const result = /** @type {{ meeting: Meeting; duplicate: boolean }} */ (
      await request('import', input, current.id, current.controller.signal)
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
};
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

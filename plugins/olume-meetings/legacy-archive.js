const MAX_JSON_BYTES = 8 * 1024 * 1024;
const MEETING_ID = /^[a-zA-Z0-9_-]{1,128}$/;
const RECORDING_NAME = /^recording\.[a-z0-9]{2,8}$/;
const TEMPLATES = /** @type {const} */ (['standard', 'decision', 'project-sync', 'interview']);

/** @typedef {File & { webkitRelativePath: string }} ArchiveFile */

/** @param {unknown} data @returns {Record<string, unknown>} */
function record(data) {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('legacyArchiveInvalid');
  }
  return /** @type {Record<string, unknown>} */ (data);
}

/** @param {unknown} value */
function string(value) {
  if (typeof value !== 'string') throw new Error('legacyArchiveInvalid');
  return value;
}

/** @param {unknown} value */
function sequence(value) {
  if (!Array.isArray(value)) throw new Error('legacyArchiveInvalid');
  return /** @type {unknown[]} */ (value);
}

/** @param {unknown} value */
function timestamp(value) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('legacyArchiveInvalid');
  }
  return value;
}

/** @param {unknown} value */
function normalizeSummary(value) {
  const raw = record(value);
  const template = TEMPLATES.find((entry) => entry === raw.templateId);
  if (!template) throw new Error('legacyArchiveInvalid');
  return {
    overview: string(raw.overview),
    keyPoints: sequence(raw.keyPoints).map(string),
    decisions: sequence(raw.decisions).map(string),
    topics: sequence(raw.topics).map(string),
    actionItems: sequence(raw.actionItems).map((value) => {
      const item = record(value);
      if (typeof item.completed !== 'boolean') throw new Error('legacyArchiveInvalid');
      return {
        id: string(item.id),
        text: string(item.text),
        completed: item.completed,
        assignee: item.assignee === undefined ? undefined : string(item.assignee),
        dueDate: item.dueDate === undefined ? undefined : string(item.dueDate),
      };
    }),
    model: string(raw.modelId),
    template,
    language: string(raw.language),
    generatedAt: timestamp(raw.generatedAt),
  };
}

/** @param {string} id @param {unknown} value */
function normalizeMeeting(id, value) {
  const raw = record(value);
  if (raw.id !== id || !MEETING_ID.test(id)) throw new Error('legacyArchiveInvalid');
  const recordingName = raw.recordingFileName === undefined ? undefined : string(raw.recordingFileName);
  if (recordingName !== undefined && !RECORDING_NAME.test(recordingName)) {
    throw new Error('legacyArchiveInvalid');
  }

  /** @type {Map<string, string>} */
  const speakers = new Map();
  const segments = sequence(raw.transcript ?? []).map((entry) => {
    const segment = record(entry);
    const startMs = timestamp(segment.startMs);
    const endMs = segment.endMs === undefined ? undefined : timestamp(segment.endMs);
    if (endMs !== undefined && endMs < startMs) throw new Error('legacyArchiveInvalid');
    const speaker = segment.speakerId === undefined ? undefined : string(segment.speakerId);
    if (speaker && typeof segment.speakerName === 'string' && segment.speakerName) {
      speakers.set(speaker, segment.speakerName);
    }
    return { text: string(segment.text), startMs, endMs, speaker };
  });
  if (raw.speakerNames !== undefined) {
    // Users' saved aliases take precedence over provider labels.
    for (const [id, name] of Object.entries(record(raw.speakerNames))) speakers.set(id, string(name));
  }
  return {
    id,
    title: string(raw.title),
    createdAt: timestamp(raw.createdAt),
    durationMs: raw.durationMs === undefined ? 0 : timestamp(raw.durationMs),
    recordingName,
    speakers: Object.fromEntries(speakers),
    transcript: { text: segments.map((segment) => segment.text).join('\n'), segments },
    summary: raw.summary === undefined ? undefined : normalizeSummary(raw.summary),
  };
}

/** @param {ArchiveFile | undefined} file */
async function readJson(file) {
  if (!file || file.size > MAX_JSON_BYTES) throw new Error('legacyArchiveInvalid');
  return /** @type {unknown} */ (JSON.parse(await file.text()));
}

/**
 * Accepts only files selected through a folder picker. No path from the archive is
 * resolved against a disk or sent to the host. Media stays lazy, one file per record.
 * @param {Iterable<ArchiveFile>} files
 */
export async function openLegacyArchive(files) {
  /** @type {Map<string, ArchiveFile>} */
  const byPath = new Map();
  let root;
  for (const file of files) {
    const parts = file.webkitRelativePath.split('/');
    if (parts.some((part) => !part || part === '.' || part === '..' || part.includes('\\'))) {
      throw new Error('legacyArchiveInvalid');
    }
    root ??= parts[0];
    if (parts.length < 2 || parts[0] !== root) throw new Error('legacyArchiveInvalid');
    const [, id, name] = parts;
    const isIndex = parts.length === 2 && id === 'index.json';
    const isMeetingFile = parts.length === 3 && MEETING_ID.test(id)
      && (name === 'meeting.json' || RECORDING_NAME.test(name));
    if (!isIndex && !isMeetingFile) continue;
    const path = parts.slice(1).join('/');
    if (byPath.has(path)) throw new Error('legacyArchiveInvalid');
    byPath.set(path, file);
  }

  const index = record(await readJson(byPath.get('index.json')));
  if (index.version !== 1) throw new Error('legacyArchiveInvalid');
  const items = sequence(index.meetings);
  const ids = items.map((entry) => string(record(entry).id));
  const indexIds = new Set(ids);
  if (indexIds.size !== ids.length || ids.some((id) => !MEETING_ID.test(id))) {
    throw new Error('legacyArchiveInvalid');
  }

  return {
    ids,
    /** @param {string} id @param {boolean} [allowMissingRecording] */
    async read(id, allowMissingRecording = false) {
      if (!indexIds.has(id)) throw new Error('legacyArchiveInvalid');
      const meeting = normalizeMeeting(id, await readJson(byPath.get(`${id}/meeting.json`)));
      const recording = meeting.recordingName ? byPath.get(`${id}/${meeting.recordingName}`) : undefined;
      if (meeting.recordingName && !recording && !allowMissingRecording) throw new Error('legacyRecordingMissing');
      return { meeting, recording };
    },
  };
}

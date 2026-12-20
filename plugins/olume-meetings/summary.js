import { parseMeetingSummaryResponse, renameSummarySpeaker, summaryInstructions, TEMPLATE_INSTRUCTIONS as TEMPLATES } from './ui/summary-core.js';
import { fail } from './audio.js';

const CHUNK = 24_000;
export const SUMMARY_SCHEMA = 'CREATE TABLE summaries (hash TEXT PRIMARY KEY, body TEXT NOT NULL)';
export const SPEAKER_SCHEMA = 'CREATE TABLE speakers (hash TEXT NOT NULL, speaker TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (hash, speaker))';

/**
 * @param {string} content @param {import('./.types/contracts').SummaryOptions} options
 * @param {string} model @returns {import('./.types/contracts').MeetingSummary} */
export function parseSummary(content, options, model) {
  return parseMeetingSummaryResponse(content, {
    model, template: options.template, language: options.language, generatedAt: Date.now(),
  });
}

/** @param {string} source */
function chunks(source) {
  const parts = [];
  let start = 0;
  while (start < source.length) {
    let end = Math.min(source.length, start + CHUNK);
    if (end < source.length) {
      const newline = source.lastIndexOf('\n', end - 1);
      if (newline > start) end = newline + 1;
      else if (/[\uD800-\uDBFF]/u.test(source.charAt(end - 1))) end--;
    }
    parts.push(source.slice(start, end));
    start = end;
  }
  return parts;
}

/** @param {Record<string,string> | undefined} speakers @param {string} id */
export function speakerLabel(speakers, id) {
  return speakers && Object.hasOwn(speakers, id) ? speakers[id] : id;
}

/** @param {import('./.types/contracts').Meeting} meeting */
export function transcriptText(meeting) {
  const transcript = meeting.transcription?.transcript;
  if (!transcript) return '';
  if (!transcript.segments.length) return transcript.text.trim();
  return transcript.segments.map((segment) => {
    const seconds = Math.floor(segment.startMs / 1000);
    const timestamp = `[${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}]`;
    const label = segment.speaker && speakerLabel(meeting.speakers, segment.speaker);
    return `${timestamp} ${label ? label + '：' : ''}${segment.text}`;
  }).join('\n');
}

/** @param {unknown} value @returns {import('./.types/contracts').SummaryOptions} */
function optionsFrom(value) {
  const options = /** @type {import('./.types/contracts').SummaryOptions} */ (value);
  if (!options || !Object.hasOwn(TEMPLATES, options.template)
    || !['auto', 'zh-CN', 'en', 'ja', 'ko', 'zh-TW'].includes(options.language)
    || typeof options.instruction !== 'string' || options.instruction.length > 4000) fail('invalidRequest');
  return options;
}

export class SummaryController {
  /** @param {import('./service.js').MeetingService} store */
  constructor(store) {
    this.store = store;
    /** @type {Map<string, {done: Promise<void>, cancelled: boolean, saved: boolean}>} */
    this.jobs = new Map();
    /** @type {Map<string, string>} */ this.errors = new Map();
  }

  /** @param {string} hash @returns {Promise<import('./.types/contracts').MeetingSummary | undefined>} */
  async get(hash) {
    const result = await this.store.sql('SELECT body FROM summaries WHERE hash = ?', [hash]);
    if (!Array.isArray(result.rows)) return fail('storageError');
    return result.rows[0] ? JSON.parse(result.rows[0].body) : undefined;
  }

  /** @param {string} hash @returns {Promise<Record<string,string>>} */
  async speakers(hash) {
    const result = await this.store.sql('SELECT speaker, name FROM speakers WHERE hash = ?', [hash]);
    if (!Array.isArray(result.rows)) return fail('storageError');
    return Object.fromEntries(result.rows.map((row) => [row.speaker, row.name]));
  }

  /** @param {string} hash @param {string} speaker @param {string} value */
  renameSpeaker(hash, speaker, value) {
    return this.store.run(async () => {
      const name = value.trim();
      // eslint-disable-next-line no-control-regex -- 拒绝说话人名称中的控制字符。
      if (!name || name.length > 60 || /[\x00-\x1F\x7F]/u.test(name)) fail('invalidSpeaker');
      const meeting = await this.store.get(hash);
      const segments = meeting?.transcription?.transcript.segments;
      if (meeting?.state !== 'ready' || !segments?.some((item) => item.speaker === speaker)) fail('invalidRequest');
      const previous = speakerLabel(meeting.speakers, speaker);
      const ambiguous = segments?.some((item) => item.speaker && item.speaker !== speaker
        && speakerLabel(meeting.speakers, item.speaker) === previous);
      await this.store.sql('INSERT INTO speakers (hash, speaker, name) VALUES (?, ?, ?) ON CONFLICT(hash, speaker) DO UPDATE SET name = excluded.name',
        [hash, speaker, name]);
      if (meeting.summary && !ambiguous && previous !== name) {
        await this.store.sql('UPDATE summaries SET body = ? WHERE hash = ?',
          [JSON.stringify(renameSummarySpeaker(meeting.summary, previous, name)), hash]);
      }
      this.store.onChanged();
    });
  }

  /** @param {string} hash @param {string} actionId @param {boolean} completed */
  setAction(hash, actionId, completed) {
    return this.store.run(async () => {
      const meeting = await this.store.get(hash);
      if (meeting?.state !== 'ready' || !meeting.summary?.actionItems.some((item) => item.id === actionId))
        return fail('invalidRequest');
      const summary = { ...meeting.summary, actionItems: meeting.summary.actionItems.map((item) =>
        item.id === actionId ? { ...item, completed } : item) };
      await this.store.sql('UPDATE summaries SET body = ? WHERE hash = ?', [JSON.stringify(summary), hash]);
      this.store.onChanged();
    });
  }

  /** @param {string} hash @param {unknown} input @param {string} [expectedTranscriptId] */
  start(hash, input, expectedTranscriptId) {
    return this.store.run(async () => {
      const options = optionsFrom(input);
      if (this.jobs.has(hash)) fail('summaryRunning');
      const meeting = await this.store.get(hash);
      if (meeting?.state !== 'ready' || meeting.transcription?.state !== 'completed' || !transcriptText(meeting) ||
        (expectedTranscriptId !== undefined && meeting.transcription.runId !== expectedTranscriptId))
        return fail('summaryNeedsTranscript');
      const job = { cancelled: false, saved: false, done: Promise.resolve() };
      this.errors.delete(hash);
      this.jobs.set(hash, job);
      job.done = this.generate(meeting, options, job);
      this.store.onChanged();
    });
  }

  /** @param {string} hash */
  cancel(hash) {
    const job = this.jobs.get(hash);
    if (job) job.cancelled = true;
  }

  /**
   * @param {import('./.types/contracts').Meeting} original
   * @param {import('./.types/contracts').SummaryOptions} options
   * @param {{cancelled: boolean, saved: boolean, done: Promise<void>}} job
   */
  async generate(original, options, job) {
    const { hash } = original;
    try {
      const instructions = [
        summaryInstructions(options.template, options.language),
        options.instruction.trim() && `补充要求：${options.instruction.trim()}`,
      ].filter(Boolean).join('\n');
      /** @param {string} text @param {string} label @param {number} maxTokens */
      const request = async (text, label, maxTokens) => {
        if (job.cancelled) fail('summaryCancelled');
        const result = await this.store.host.send({
          type: 'cindy-request', kind: 'oneshot_text', prompt: `${instructions}\n\n${label}\n${text}`, maxTokens,
        });
        if (!result.ok || typeof result.text !== 'string' || !result.text.trim()) {
          fail(result.errorCode === 'NO_CANDIDATE' ? 'summaryNeedsModel' : 'summaryError');
        }
        return { text: result.text, model: typeof result.model === 'string' ? result.model : '' };
      };
      // Long transcripts use the same model slot in consecutive bounded chunks. Never
      // truncate the source to fit a request, and never start another chunk after cancel.
      let source = transcriptText(original);
      let label = '逐字稿：';
      while (source.length > CHUNK) {
        const notes = [];
        for (const part of chunks(source)) {
          const note = await request(part, label + '仅整理当前片段。', 1000);
          notes.push(note.text);
        }
        const combined = notes.join('\n');
        if (combined.length >= source.length) fail('summaryError');
        source = combined;
        label = '分段纪要：';
      }
      const response = await request(source, label, 4000);
      await this.store.run(async () => {
        const current = await this.store.get(hash);
        if (job.cancelled || current?.state !== 'ready'
          || current.transcription?.runId !== original.transcription?.runId) return;
        let summary = parseSummary(response.text, options, response.model);
        const ids = new Set(original.transcription?.transcript.segments.flatMap((part) => part.speaker ?? []));
        for (const id of ids) {
          const prior = speakerLabel(original.speakers, id);
          const next = speakerLabel(current.speakers, id);
          if (prior !== next && ![...ids].some((other) => other !== id && speakerLabel(original.speakers, other) === prior)) {
            summary = renameSummarySpeaker(summary, prior, next);
          }
        }
        await this.store.sql('INSERT INTO summaries (hash, body) VALUES (?, ?) ON CONFLICT(hash) DO UPDATE SET body = excluded.body',
          [hash, JSON.stringify(summary)]);
        job.saved = true;
      });
    } catch (error) {
      if (!job.cancelled)
        this.errors.set(hash, error instanceof Error && error.message === 'summaryNeedsModel' ? 'summaryNeedsModel' : 'summaryError');
    } finally {
      if (this.jobs.get(hash) === job) this.jobs.delete(hash);
      this.store.onChanged();
    }
  }
}

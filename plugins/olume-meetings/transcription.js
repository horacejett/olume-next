import { fail } from './audio.js';

export const TRANSCRIPT_SCHEMA = `CREATE TABLE transcriptions (
  hash TEXT PRIMARY KEY, runId TEXT NOT NULL, state TEXT NOT NULL,
  errorCode TEXT NOT NULL DEFAULT '', model TEXT NOT NULL,
  transcript TEXT NOT NULL DEFAULT '{"text":"","segments":[]}',
  transcriptModel TEXT NOT NULL DEFAULT ''
)`;

/** @param {unknown} value @returns {import('./.types/contracts').Transcript} */
export function transcript(value) {
  if (!value || typeof value !== 'object') return fail('storageError');
  const data = /** @type {import('./.types/contracts').Transcript} */ (value);
  if (
    typeof data.text !== 'string' ||
    !Array.isArray(data.segments) ||
    data.segments.some(
      (segment) =>
        !segment ||
        typeof segment.text !== 'string' ||
        !Number.isSafeInteger(segment.startMs) ||
        segment.startMs < 0 ||
        (segment.endMs !== undefined &&
          (!Number.isSafeInteger(segment.endMs) || segment.endMs < segment.startMs)) ||
        (segment.speaker !== undefined && typeof segment.speaker !== 'string'),
    )
  )
    return fail('storageError');
  return data;
}

export class TranscriptionController {
  /** @param {import('./service.js').MeetingService} store */
  constructor(store) {
    this.store = store;
    /** @type {Map<string, {runId: string, done: Promise<void>}>} */
    this.jobs = new Map();
  }

  /** 在 store.run 内使用，避免嵌套排队。
   * @param {string} hash @returns {Promise<import('./.types/contracts').TranscriptionRecord | undefined>}
   */
  async get(hash) {
    const result = await this.store.sql('SELECT * FROM transcriptions WHERE hash = ?', [hash]);
    if (!Array.isArray(result.rows)) return fail('storageError');
    const row = result.rows[0];
    if (!row) return undefined;
    if (
      typeof row.runId !== 'string' ||
      typeof row.model !== 'string' ||
      typeof row.errorCode !== 'string' ||
      !['running', 'cancelling', 'completed', 'error', 'cancelled', 'interrupted'].includes(
        row.state,
      )
    )
      return fail('storageError');
    let body;
    try {
      body = transcript(JSON.parse(row.transcript));
    } catch {
      return fail('storageError');
    }
    const interrupted = ['running', 'cancelling'].includes(row.state) && !this.jobs.has(hash);
    return {
      runId: row.runId,
      model: row.model,
      state: interrupted ? 'interrupted' : row.state,
      errorCode: interrupted ? 'INTERRUPTED' : row.errorCode,
      transcript: body,
      transcriptModel: typeof row.transcriptModel === 'string' ? row.transcriptModel : '',
    };
  }

  /** @param {string} hash @param {import('./.types/contracts').TranscriptionConfig} config */
  start(hash, config) {
    return this.store.run(async () => {
      if (this.jobs.has(hash)) fail('asrBusy');
      const meeting = await this.store.get(hash);
      if (meeting?.state !== 'ready' || !meeting.bytes) fail('invalidRequest');
      if (
        !config ||
        (config.provider !== 'doubao' && (!config.model || !config.endpoint || !['json', 'verbose_json'].includes(config.format)))
      )
        fail('asrConfigure');
      const runId = crypto.randomUUID();
      // INSERT/UPDATE 同一事务，重试时保留旧逐字稿，失败不会清空。
      await this.store.sql(
        `INSERT INTO transcriptions (hash, runId, state, model)
        VALUES (?, ?, 'running', ?) ON CONFLICT(hash) DO UPDATE SET
        runId = excluded.runId, state = 'running', model = excluded.model, errorCode = ''`,
        [hash, runId, config.provider === 'doubao' ? 'volc.bigasr.auc_turbo' : config.model],
      );
      const job = { runId, done: Promise.resolve() };
      this.jobs.set(hash, job);
      job.done = this.finish(hash, meeting.mediaHash ?? hash, runId, config, meeting.libraryPath);
      this.store.onChanged();
      return { runId };
    });
  }

  /** @param {string} hash @param {string} mediaHash @param {string} runId @param {import('./.types/contracts').TranscriptionConfig} config @param {string} [libraryPath] */
  async finish(hash, mediaHash, runId, config, libraryPath) {
    try {
      let result;
      try {
        const common = {
          type: 'cindy-request', runId, hash: mediaHash, language: config.language || '',
          ...(libraryPath ? { libraryPath } : {}),
        };
        result = await this.store.host.send(config.provider === 'doubao' ? {
          ...common, kind: 'transcribe_doubao_audio', authMode: config.authMode,
          hotwords: config.hotwords, diarization: config.diarization,
        } : {
          ...common, kind: 'transcribe_audio', connectionKey: 'asr', endpoint: config.endpoint,
          model: config.model, format: config.format,
        });
      } catch {
        result = { ok: false, errorCode: 'TRANSPORT_ERROR' };
      }
      await this.store.run(async () => {
        const meeting = await this.store.get(hash);
        if (meeting?.state !== 'ready' || meeting.transcription?.runId !== runId) return;
        if (result.ok && result.kind === 'audio_transcription' && result.runId === runId) {
          const body = transcript(result.transcript);
          await this.store.sql(
            `UPDATE transcriptions SET state = 'completed', errorCode = '', transcript = ?, transcriptModel = ? WHERE hash = ? AND runId = ?`,
            [JSON.stringify(body), typeof result.model === 'string' ? result.model : config.model, hash, runId],
          );
        } else {
          const code = typeof result.errorCode === 'string' ? result.errorCode : 'UNSUPPORTED';
          await this.store.sql(
            'UPDATE transcriptions SET state = ?, errorCode = ? WHERE hash = ? AND runId = ?',
            [code === 'CANCELLED' ? 'cancelled' : 'error', code, hash, runId],
          );
        }
      });
    } catch {
      // 写入失败保留原稿；下一次读取将无活跃 job 的 running 显示为 interrupted。
    } finally {
      if (this.jobs.get(hash)?.runId === runId) this.jobs.delete(hash);
      this.store.onChanged();
    }
  }

  /** @param {string} hash */
  async cancel(hash) {
    const job = this.jobs.get(hash);
    if (!job) return;
    await this.store.run(() =>
      this.store.sql(
        `UPDATE transcriptions SET state = 'cancelling' WHERE hash = ? AND runId = ? AND state = 'running'`,
        [hash, job.runId],
      ),
    );
    this.store.onChanged();
    const result = await this.store.host.send({
      type: 'cindy-request',
      kind: 'cancel_audio_transcription',
      runId: job.runId,
    });
    if (!result.ok) fail('asrCancelFailed');
    await job.done;
  }
}

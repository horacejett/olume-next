import { base64, checkAudioBytes, fail, fingerprint } from './audio.js';
import { TRANSCRIPT_SCHEMA, TranscriptionController } from './transcription.js';
import { SPEAKER_SCHEMA, SUMMARY_SCHEMA, SummaryController } from './summary.js';

/** @typedef {import('./.types/contracts').Meeting} Meeting */
const DB = 'meetings.sqlite';
const SCHEMA = `CREATE TABLE meetings (
  hash TEXT PRIMARY KEY, title TEXT NOT NULL, originalName TEXT NOT NULL,
  bytes INTEGER NOT NULL, duration REAL NOT NULL, createdAt INTEGER NOT NULL,
  ext TEXT NOT NULL DEFAULT '', state TEXT NOT NULL
)`;

/** 单一逻辑页串行处理写入；Library 和媒体仓分别提交，用持久状态表达中断。
 * 不自动把不可用的库当成空库，也不在恢复时猜测寄存是否成功。
 */
export class MeetingService {
  /** @param {import('./.types/contracts').Host} host */
  constructor(host) {
    this.host = host;
    this.initialized = false;
    this.queue = Promise.resolve();
    this.transcriptions = new TranscriptionController(this);
    this.summaries = new SummaryController(this);
    /** @type {Promise<{meeting: Meeting, duplicate: boolean}> | undefined} */ this.captureImport = undefined;
    this.onChanged = () => {};
  }

  /** @template T @param {() => Promise<T>} operation @returns {Promise<T>} */
  run(operation) {
    const result = this.queue.then(async () => {
      if (!this.initialized) {
        await this.library({ op: 'open' });
        await this.library({ op: 'db.open', dbPath: DB });
        await this.library({
          op: 'db.migrate',
          dbPath: DB,
          targetVersion: 3,
          steps: [
            { toVersion: 1, sql: [SCHEMA] },
            { toVersion: 2, sql: [TRANSCRIPT_SCHEMA] },
            { toVersion: 3, sql: [SUMMARY_SCHEMA, SPEAKER_SCHEMA] },
          ],
        });
        await this.sql(
          "UPDATE transcriptions SET state = 'interrupted', errorCode = 'INTERRUPTED' WHERE state IN ('running', 'cancelling')",
        );
        this.initialized = true;
      }
      return operation();
    });
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /** @param {Record<string, unknown>} request */
  async library(request) {
    const result = await this.host.library(request);
    if (!result.ok) fail('storageError');
    return result;
  }

  /** @param {string} sql @param {(string | number)[]} [params] */
  sql(sql, params = []) {
    return this.library({ op: 'db.exec', dbPath: DB, sql, params });
  }

  /** @param {unknown} value @returns {Meeting[]} */
  rows(value) {
    if (!Array.isArray(value)) return fail('storageError');
    return /** @type {unknown[]} */ (value).map((item) => {
      if (typeof item !== 'object' || !item || Array.isArray(item)) return fail('storageError');
      const row = /** @type {Record<string, unknown>} */ (item);
      if (
        typeof row.hash !== 'string' ||
        !/^[a-f0-9]{64}$/.test(row.hash) ||
        typeof row.title !== 'string' ||
        typeof row.originalName !== 'string' ||
        typeof row.duration !== 'number' ||
        !Number.isFinite(row.duration) ||
        row.duration <= 0 ||
        typeof row.bytes !== 'number' ||
        !Number.isSafeInteger(row.bytes) ||
        row.bytes <= 0 ||
        typeof row.createdAt !== 'number' ||
        !Number.isSafeInteger(row.createdAt) ||
        typeof row.ext !== 'string' ||
        typeof row.state !== 'string' ||
        !['pending', 'ready', 'deleting'].includes(row.state) ||
        (row.state === 'ready' && !/^\.(wav|mp3|m4a|ogg|webm|mp4)$/.test(row.ext))
      )
        fail('storageError');
      return {
        hash: row.hash,
        title: row.title,
        originalName: row.originalName,
        bytes: row.bytes,
        duration: row.duration,
        createdAt: row.createdAt,
        ext: row.ext,
        state: /** @type {Meeting['state']} */ (row.state),
        transcriptionState: /** @type {Meeting['transcriptionState']} */ (
          ['running', 'cancelling'].includes(String(row.transcriptionState)) &&
          !this.transcriptions.jobs.has(row.hash)
            ? 'interrupted'
            : typeof row.transcriptionState === 'string'
              ? row.transcriptionState
              : undefined
        ),
      };
    });
  }

  /** @param {string} hash */
  async get(hash) {
    const meeting = this.rows(
      (await this.sql('SELECT * FROM meetings WHERE hash = ?', [hash])).rows,
    )[0];
    if (meeting) {
      meeting.transcription = await this.transcriptions.get(hash);
      const summary = await this.summaries.get(hash);
      const speakers = await this.summaries.speakers(hash);
      const summaryError = this.summaries.errors.get(hash);
      if (summary) meeting.summary = summary;
      if (Object.keys(speakers).length) meeting.speakers = speakers;
      if (this.summaries.jobs.has(hash)) meeting.summaryRunning = true;
      if (summaryError) meeting.summaryError = summaryError;
    }
    return meeting;
  }

  /** @param {string} hash */
  detail(hash) {
    return this.run(() => this.get(hash));
  }

  /** @param {number} [offset] */
  list(offset = 0) {
    return this.run(async () =>
      this.rows(
        (
          await this.sql(
            'SELECT meetings.*, transcriptions.state AS transcriptionState FROM meetings LEFT JOIN transcriptions ON meetings.hash = transcriptions.hash ORDER BY meetings.createdAt DESC, meetings.hash LIMIT 50 OFFSET ?',
            [Number.isSafeInteger(offset) && offset >= 0 ? offset : 0],
          )
        ).rows,
      ),
    );
  }

  /** @param {string} hash @param {string} title */
  rename(hash, title) {
    return this.run(async () => {
      const name = title.trim();
      if (!/^[a-f0-9]{64}$/.test(hash)) fail('invalidRequest');
      if (!name || name.length > 200) fail('invalidTitle');
      if ((await this.get(hash))?.state !== 'ready') fail('invalidRequest');
      await this.sql('UPDATE meetings SET title = ? WHERE hash = ?', [name, hash]);
    });
  }

  /** @param {import('./.types/contracts').AudioInput} input @param {AbortSignal} signal */
  importAudio(input, signal) {
    return this.run(async () => {
      checkAudioBytes(input.bytes, input.name);
      if (!Number.isFinite(input.duration) || input.duration <= 0) fail('invalidAudio');
      const hash = await fingerprint(input.bytes);
      if (signal.aborted) fail('cancelled');
      const existing = await this.get(hash);
      if (existing?.state === 'ready') return { meeting: existing, duplicate: true };
      if (existing?.state === 'deleting') fail('deletePending');
      if (!existing)
        await this.sql(
          'INSERT INTO meetings (hash, title, originalName, bytes, duration, createdAt, ext, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [
            hash,
            input.name.replace(/\.[^.]+$/, '').slice(0, 200),
            input.name.slice(0, 255),
            input.bytes.byteLength,
            input.duration,
            Date.now(),
            '',
            'pending',
          ],
        );
      // 取消必须等寄存返回后释放引用；不能假装宿主在途操作已经被中止。
      if (signal.aborted) {
        await this.remove(hash);
        return fail('cancelled');
      }
      let result;
      try {
        result = await this.host.send({
          type: 'cindy-request',
          kind: 'deposit_media',
          data: base64(input.bytes),
          label: input.name.slice(0, 255),
        });
      } catch {
        return fail('importInterrupted');
      }
      if (signal.aborted) {
        await this.remove(hash);
        return fail('cancelled');
      }
      if (!result.ok) fail('depositError');
      if (
        result.hash !== hash ||
        result.bytes !== input.bytes.byteLength ||
        typeof result.ext !== 'string' ||
        !/^\.(wav|mp3|m4a|ogg|webm|mp4)$/.test(result.ext)
      )
        fail('depositError');
      await this.sql('UPDATE meetings SET ext = ?, state = ? WHERE hash = ?', [
        result.ext,
        'ready',
        hash,
      ]);
      if (signal.aborted) {
        await this.remove(hash);
        return fail('cancelled');
      }
      const meeting = await this.get(hash);
      if (!meeting) return fail('storageError');
      return { meeting, duplicate: false };
    });
  }

  /** @param {'open' | 'status' | 'take' | 'ack'} action @param {string} [id] */
  capture(action, id) {
    return this.host.send({ type: 'cindy-request', kind: 'meeting_recording', action, id });
  }

  /** @param {string} id */
  collectRecording(id) {
    if (this.captureImport) return this.captureImport;
    this.captureImport = (async () => {
      const recording = await this.capture('take', id);
      if (!recording.ok || recording.id !== id || typeof recording.name !== 'string'
        || typeof recording.data !== 'string' || recording.data.length > 70_000_000
        || typeof recording.duration !== 'number' || !Number.isFinite(recording.duration)
        || recording.duration <= 0) return fail('recordingError');
      const raw = atob(recording.data);
      const data = new Uint8Array(raw.length);
      for (let index = 0; index < raw.length; index++) data[index] = raw.charCodeAt(index);
      const result = await this.importAudio(
        { bytes: data.buffer, name: recording.name, duration: recording.duration }, new AbortController().signal,
      );
      // Keep the temporary file while the archive is pending. A lost acknowledgement
      // may be retried and the content-addressed archive will deduplicate it.
      await this.capture('ack', id);
      return result;
    })();
    void this.captureImport.finally(() => { this.captureImport = undefined; }).catch(() => {});
    return this.captureImport;
  }

  /** @param {string} hash */
  async delete(hash) {
    // 先留下删除墓碑，晚到的转写结果不得重建记录；不持有 SQL 队列等待网络。
    await this.run(() => this.sql("UPDATE meetings SET state = 'deleting' WHERE hash = ?", [hash]));
    this.summaries.cancel(hash);
    await this.transcriptions.cancel(hash);
    return this.run(() => this.remove(hash));
  }

  /** 删除墓碑先落盘，任何失败都允许重启后重试。仅释放本插件引用。
   * @param {string} hash
   */
  async remove(hash) {
    if (!/^[a-f0-9]{64}$/.test(hash)) fail('invalidRequest');
    if (!(await this.get(hash))) return;
    await this.sql('UPDATE meetings SET state = ? WHERE hash = ?', ['deleting', hash]);
    const result = await this.host.send({ type: 'cindy-request', kind: 'release_media', hash });
    if (!result.ok) fail('deletePending');
    await this.sql('DELETE FROM transcriptions WHERE hash = ?', [hash]);
    await this.sql('DELETE FROM summaries WHERE hash = ?', [hash]);
    await this.sql('DELETE FROM speakers WHERE hash = ?', [hash]);
    this.summaries.errors.delete(hash);
    await this.sql('DELETE FROM meetings WHERE hash = ?', [hash]);
  }
}

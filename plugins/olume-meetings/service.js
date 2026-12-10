import { base64, checkAudioBytes, fail, fingerprint } from './audio.js';
import { TRANSCRIPT_SCHEMA, transcript, TranscriptionController } from './transcription.js';
import { SPEAKER_SCHEMA, SUMMARY_SCHEMA, SummaryController } from './summary.js';

/** @typedef {import('./.types/contracts').Meeting} Meeting */
const DB = 'meetings.sqlite';
const SCHEMA_VERSION = 4;
const MEDIA_EXT = /^\.(wav|mp3|m4a|ogg|webm|mp4)$/;
const MEETING_HASH = /^[a-f0-9]{64}$/;
const LEGACY_ID = /^[a-zA-Z0-9_-]{1,128}$/;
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
        const { version } = await this.library({ op: 'db.userVersion', dbPath: DB });
        if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) fail('storageError');
        if (version > SCHEMA_VERSION) fail('archiveRequiresUpdate');
        // The Library host takes an online SQLite backup before db.migrate.
        if (version < SCHEMA_VERSION) await this.library({
          op: 'db.migrate',
          dbPath: DB,
          targetVersion: SCHEMA_VERSION,
          steps: [
            { toVersion: 1, sql: [SCHEMA] },
            { toVersion: 2, sql: [TRANSCRIPT_SCHEMA] },
            { toVersion: 3, sql: [SUMMARY_SCHEMA, SPEAKER_SCHEMA] },
            { toVersion: 4, sql: [
              "ALTER TABLE meetings ADD COLUMN legacyId TEXT NOT NULL DEFAULT ''",
              "ALTER TABLE meetings ADD COLUMN mediaHash TEXT NOT NULL DEFAULT ''",
              'CREATE INDEX meeting_media_hash ON meetings(mediaHash)',
            ] },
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
      const legacyId = typeof row.legacyId === 'string' && LEGACY_ID.test(row.legacyId) ? row.legacyId : undefined;
      const audioLess = Boolean(legacyId) && row.bytes === 0 && row.ext === '' && row.mediaHash === '';
      if (
        typeof row.hash !== 'string' ||
        !/^[a-f0-9]{64}$/.test(row.hash) ||
        typeof row.title !== 'string' ||
        typeof row.originalName !== 'string' ||
        typeof row.duration !== 'number' ||
        !Number.isFinite(row.duration) ||
        row.duration < 0 ||
        (!audioLess && row.duration === 0) ||
        typeof row.bytes !== 'number' ||
        !Number.isSafeInteger(row.bytes) ||
        row.bytes < 0 ||
        (!audioLess && row.bytes === 0) ||
        (Boolean(row.mediaHash) && (typeof row.mediaHash !== 'string' || !MEETING_HASH.test(row.mediaHash))) ||
        typeof row.createdAt !== 'number' ||
        !Number.isSafeInteger(row.createdAt) ||
        typeof row.ext !== 'string' ||
        typeof row.state !== 'string' ||
        !['pending', 'ready', 'deleting'].includes(row.state) ||
        (row.state === 'ready' && !audioLess && !MEDIA_EXT.test(row.ext))
      )
        fail('storageError');
      return {
        hash: row.hash,
        title: row.title,
        ...(legacyId ? { legacyId } : {}),
        ...(typeof row.mediaHash === 'string' && row.mediaHash ? { mediaHash: row.mediaHash } : {}),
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

  /** @param {number} [offset] @param {string} [search] */
  list(offset = 0, search = '') {
    return this.run(async () => {
      const start = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
      const size = 50;
      const query = search.trim().slice(0, 200).toLowerCase();
      const sql =
        'SELECT meetings.*, transcriptions.state AS transcriptionState FROM meetings LEFT JOIN transcriptions ON meetings.hash = transcriptions.hash ORDER BY meetings.createdAt DESC, meetings.hash LIMIT ? OFFSET ?';
      if (!query) return this.rows((await this.sql(sql, [size, start])).rows);

      // Match the old JavaScript title search across locales; SQLite lower() folds ASCII only.
      let skipped = 0;
      const batchSize = 128;
      const matches = [];
      for (let cursor = 0; matches.length < size; cursor += batchSize) {
        const batch = this.rows((await this.sql(sql, [batchSize, cursor])).rows);
        for (const meeting of batch) {
          if (!meeting.title.toLowerCase().includes(query)) continue;
          if (skipped < start) {
            skipped++;
          } else {
            matches.push(meeting);
            if (matches.length === size) break;
          }
        }
        if (batch.length < batchSize) break;
      }
      return matches;
    });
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
      const deposit = this.depositAudio(input, hash);
      const ext = await deposit.catch(async (error) => {
        if (!signal.aborted) throw error;
        await this.remove(hash);
        return fail('cancelled');
      });
      if (signal.aborted) {
        await this.remove(hash);
        return fail('cancelled');
      }
      await this.sql('UPDATE meetings SET ext = ?, state = ? WHERE hash = ?', [ext, 'ready', hash]);
      if (signal.aborted) {
        await this.remove(hash);
        return fail('cancelled');
      }
      const meeting = await this.get(hash);
      if (!meeting) return fail('storageError');
      return { meeting, duplicate: false };
    });
  }

  /** @param {import('./.types/contracts').AudioInput} input @param {string} hash */
  async depositAudio(input, hash) {
    let result;
    try {
      result = await this.host.send({
        type: 'cindy-request', kind: 'deposit_media', data: base64(input.bytes), label: input.name.slice(0, 255),
      });
    } catch {
      return fail('importInterrupted');
    }
    if (!result.ok || result.hash !== hash || result.bytes !== input.bytes.byteLength ||
      typeof result.ext !== 'string' || !MEDIA_EXT.test(result.ext)) fail('depositError');
    return result.ext;
  }

  /** @param {import('./.types/contracts').LegacyMeeting} entry
   * @param {import('./.types/contracts').AudioInput | undefined} audio @param {AbortSignal} signal */
  importLegacy(entry, audio, signal) {
    return this.run(async () => {
      if (!entry || !LEGACY_ID.test(entry.id) || typeof entry.title !== 'string'
        || !Number.isSafeInteger(entry.createdAt) || !Number.isSafeInteger(entry.durationMs)) fail('legacyArchiveInvalid');
      const hash = await fingerprint(new TextEncoder().encode('olume-legacy-meeting-v1:' + entry.id).buffer);
      const existing = await this.get(hash);
      if (existing?.state === 'deleting') fail('deletePending');
      if (existing?.state === 'ready' && (!audio || existing.bytes > 0)) return { meeting: existing, duplicate: true };
      let mediaHash = '';
      if (audio) {
        checkAudioBytes(audio.bytes, audio.name);
        if (!Number.isFinite(audio.duration) || audio.duration <= 0) fail('invalidAudio');
        mediaHash = await fingerprint(audio.bytes);
      }
      if (existing?.mediaHash && existing.mediaHash !== mediaHash) fail('legacyArchiveChanged');
      signal.throwIfAborted();
      if (!existing) {
        const statements = [{
          sql: 'INSERT INTO meetings (hash, title, originalName, bytes, duration, createdAt, ext, state, legacyId, mediaHash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          params: [
            hash, entry.title, entry.recordingName ?? '', audio?.bytes.byteLength ?? 0,
            audio?.duration ?? entry.durationMs / 1000, entry.createdAt, '', audio ? 'pending' : 'ready', entry.id, mediaHash,
          ],
        }];
        if (entry.transcript.text || entry.transcript.segments.length) {
          statements.push({
            sql: "INSERT INTO transcriptions (hash, runId, state, model, transcript, transcriptModel) VALUES (?, ?, 'completed', ?, ?, ?)",
            params: [hash, crypto.randomUUID(), '', JSON.stringify(entry.transcript), ''],
          });
        }
        if (Object.keys(entry.speakers).length) {
          statements.push({
            sql: 'INSERT INTO speakers (hash, speaker, name) SELECT ?, key, value FROM json_each(?)',
            params: [hash, JSON.stringify(entry.speakers)],
          });
        }
        if (entry.summary) statements.push({
          sql: 'INSERT INTO summaries (hash, body) VALUES (?, ?)',
          params: [hash, JSON.stringify(entry.summary)],
        });
        await this.library({ op: 'db.batch', dbPath: DB, statements });
      } else if (audio && !existing.mediaHash) {
        await this.sql("UPDATE meetings SET ext = '', state = 'pending', bytes = ?, duration = ?, mediaHash = ? WHERE hash = ?",
          [audio.bytes.byteLength, audio.duration, mediaHash, hash]);
      }
      if (audio) {
        signal.throwIfAborted();
        const ext = await this.depositAudio(audio, mediaHash);
        // The original metadata is already archived; keep it even after a late cancel.
        await this.sql("UPDATE meetings SET ext = ?, state = 'ready' WHERE hash = ?", [ext, hash]);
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
      if (recording.live || recording.interrupted === true) {
        const live = /** @type {{model?: unknown; complete?: unknown; transcript?: unknown}} */ (recording.live ||
          { model: '', complete: false, transcript: { text: '', segments: [] } });
        const { model, complete } = live;
        if (typeof model !== 'string' || typeof complete !== 'boolean') return fail('recordingError');
        const body = transcript(live.transcript);
        await this.run(() => this.sql(
          'INSERT INTO transcriptions (hash, runId, state, errorCode, model, transcript, transcriptModel) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(hash) DO NOTHING',
          [result.meeting.hash, crypto.randomUUID(), complete ? 'completed' : 'interrupted',
            complete ? '' : recording.interrupted === true ? 'RECORDING_RECOVERED' : 'LIVE_INTERRUPTED',
            model, JSON.stringify(body), model],
        ));
      }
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
    const meeting = await this.get(hash);
    if (!meeting) return;
    await this.sql('UPDATE meetings SET state = ? WHERE hash = ?', ['deleting', hash]);
    if (meeting.bytes) {
      const mediaHash = meeting.mediaHash ?? hash;
      const refs = await this.sql(
        "SELECT 1 FROM meetings WHERE (mediaHash = ? OR (mediaHash = '' AND hash = ?)) AND hash != ? AND state != 'deleting' LIMIT 1",
        [mediaHash, mediaHash, hash],
      );
      if (!Array.isArray(refs.rows)) fail('storageError');
      if (!refs.rows.length) {
        const result = await this.host.send({ type: 'cindy-request', kind: 'release_media', hash: mediaHash });
        if (!result.ok) fail('deletePending');
      }
    }
    await this.sql('DELETE FROM transcriptions WHERE hash = ?', [hash]);
    await this.sql('DELETE FROM summaries WHERE hash = ?', [hash]);
    await this.sql('DELETE FROM speakers WHERE hash = ?', [hash]);
    this.summaries.errors.delete(hash);
    await this.sql('DELETE FROM meetings WHERE hash = ?', [hash]);
  }
}

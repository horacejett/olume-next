import { fail } from './audio.js';
import { readMeetingSettings, transcriptionConfigFrom } from './meeting-config.js';
import { readMeetingDeliverySettings, runMeetingDelivery } from './meeting-delivery-settings.js';

/** @param {import('./.types/contracts').TranscriptionRecord | undefined} record */
function deliveryTranscript(record) {
  return {
    state: record?.state ?? 'interrupted',
    runId: record?.runId ?? '',
    hasText: Boolean(record?.transcript.text.trim() || record?.transcript.segments.some((segment) => segment.text.trim())),
  };
}

/** @param {Record<string, unknown>} data */
function discardSince(data) {
  const recording = /** @type {{saveAudio?: boolean, discardSince?: number} | undefined} */ (data.recording);
  return recording?.saveAudio === false && Number.isSafeInteger(recording.discardSince) ? recording.discardSince : undefined;
}

/** Session-only ownership of explicit, newly opened recordings and their optional post-recording work. */
export class MeetingDeliveryController {
  /** @param {import('./service.js').MeetingService} service */
  constructor(service) {
    this.service = service;
    /** @type {string | undefined} */ this.recordingId = undefined;
    /** @type {Set<AbortController>} */ this.pending = new Set();
    this.context = 0;
  }

  /** @param {Record<string, unknown>} opened @param {number} context */
  noteOpening(opened, context) {
    if (context === this.context && opened.ok && opened.state === 'waiting' && typeof opened.id === 'string')
      this.recordingId = opened.id;
  }

  revoke() {
    this.context++;
    this.recordingId = undefined;
    for (const pending of this.pending) pending.abort();
  }

  /** 手动转写只衔接新一轮总结，禁止自动删除或重新转写。
   * @param {string} hash @param {string} runId */
  afterManualTranscription(hash, runId) {
    const job = this.service.transcriptions.jobs.get(hash);
    if (!job || job.runId !== runId) return;
    const previous = this.context;
    void job.done.then(async () => {
      if (this.context !== previous) return;
      const current = await this.service.detail(hash);
      const record = current?.transcription;
      if (record?.runId !== runId || record.state !== 'completed' || !deliveryTranscript(record).hasText) return;
      if (this.context === previous) this.enqueue(hash, runId, undefined, true);
    }).catch(() => {});
  }

  /** @param {string} id @param {string} hash @param {boolean} recovered */
  complete(id, hash, recovered) {
    if (this.recordingId !== id) return;
    this.recordingId = undefined;
    if (recovered) return;
    this.enqueue(hash, id);
  }

  /** @param {string} hash @param {string} id @param {boolean} [diarization] @param {boolean} [summaryOnly] */
  enqueue(hash, id, diarization, summaryOnly = false) {
    const pending = new AbortController();
    this.pending.add(pending);
    void this.deliver(hash, id, pending.signal, diarization, summaryOnly)
      .catch(() => {})
      .finally(() => this.pending.delete(pending));
  }

  /** @param {string} hash @param {string} id @param {AbortSignal} signal @param {boolean} [diarization] @param {boolean} [summaryOnly] */
  async deliver(hash, id, signal, diarization, summaryOnly = false) {
    const current = await readMeetingSettings();
    const settings = readMeetingDeliverySettings(current);
    if (signal.aborted || (!settings.autoTranscribe && !settings.summary.autoGenerate)) return;
    const config = transcriptionConfigFrom(current);
    if (config.provider === 'doubao' && typeof diarization === 'boolean') config.diarization = diarization;
    const existing = await this.service.detail(hash);
    if (existing?.state !== 'ready') return;
    if (summaryOnly) {
      if (existing.transcription?.runId !== id) return;
      settings.autoTranscribe = false;
    }
    await runMeetingDelivery({
      recordingId: id, meetingHash: hash,
      transcript: deliveryTranscript(existing.transcription), settings, signal,
      isCurrent: () => !signal.aborted,
      claimCompletion: (recordingId, meetingHash) => recordingId === id && meetingHash === hash,
      transcribe: async (meetingHash, provider, active) => {
        if (active.aborted || (provider && provider !== (config.provider ?? 'compatible'))) return fail('asrConfigure');
        const { runId } = await this.service.transcriptions.start(meetingHash, config);
        const job = this.service.transcriptions.jobs.get(meetingHash);
        const cancel = () => {
          if (this.service.transcriptions.jobs.get(meetingHash)?.runId === runId) {
            void this.service.transcriptions.cancel(meetingHash).catch(() => {});
          }
        };
        active.addEventListener('abort', cancel, { once: true });
        try {
          if (active.aborted) cancel();
          if (job?.runId === runId) await job.done;
          const result = await this.service.detail(meetingHash);
          const transcript = deliveryTranscript(result?.transcription?.runId === runId ? result.transcription : undefined);
          const since = discardSince(current);
          if (since && transcript.state === 'completed' && transcript.hasText && !active.aborted) {
            // 清理失败不影响已完成的逐字稿和后续纪要。用户在等待期间重新启用保留时不清理。
            try {
              if (discardSince(await readMeetingSettings()) === since)
                await this.service.discardTranscribedAudio(meetingHash, runId, since, active);
            } catch { /* 保留录音 */ }
          }
          return transcript;
        } finally {
          active.removeEventListener('abort', cancel);
        }
      },
      summarize: async (meetingHash, runId, options, active) => {
        if (active.aborted || options.channelId || options.modelId) return false;
        await this.service.summaries.start(meetingHash,
          { template: options.templateId, language: options.language, instruction: '' }, runId);
        const job = this.service.summaries.jobs.get(meetingHash);
        if (!job) return false;
        const cancel = () => { job.cancelled = true; };
        active.addEventListener('abort', cancel, { once: true });
        try {
          if (active.aborted) cancel();
          await job.done;
          return job.saved === true;
        } finally {
          active.removeEventListener('abort', cancel);
        }
      },
    });
  }
}

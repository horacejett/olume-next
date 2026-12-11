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

  /** @param {string} id @param {string} hash @param {boolean} recovered */
  complete(id, hash, recovered) {
    if (this.recordingId !== id) return;
    this.recordingId = undefined;
    if (recovered) return;
    const pending = new AbortController();
    this.pending.add(pending);
    void this.deliver(hash, id, pending.signal)
      .catch(() => {})
      .finally(() => this.pending.delete(pending));
  }

  /** @param {string} hash @param {string} id @param {AbortSignal} signal */
  async deliver(hash, id, signal) {
    const current = await readMeetingSettings();
    const settings = readMeetingDeliverySettings(current);
    if (signal.aborted || (!settings.autoTranscribe && !settings.summary.autoGenerate)) return;
    const config = transcriptionConfigFrom(current);
    const existing = await this.service.detail(hash);
    if (existing?.state !== 'ready') return;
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
          return deliveryTranscript(result?.transcription?.runId === runId ? result.transcription : undefined);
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

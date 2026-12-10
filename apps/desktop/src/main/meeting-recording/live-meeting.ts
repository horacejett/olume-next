import type { AsrEvent, AsrSegment } from '@cindy/voice-input-core';
import type { GhostAudioTranscript } from '../../shared/ghost.js';
import { MEETING_LIVE_RESOURCES, type MeetingLiveArchive, type MeetingLiveOptions, type MeetingLiveUpdate } from '../../shared/meetingRecording.js';
import type { DoubaoSecretKey } from './doubao-file-transcription.js';
import { readDoubaoCredential } from './doubao-file-transcription.js';
import { PCM_BYTES_PER_SECOND } from './wav.js';

const BUFFER_BYTES = PCM_BYTES_PER_SECOND * 3;
const MAX_CHUNK_BYTES = PCM_BYTES_PER_SECOND;
const UPDATE_INTERVAL_MS = 250;
const MAX_TEXT_CHARS = 200_000;
const MAX_SEGMENTS = 10_000;

export interface MeetingLiveProvider {
  start(): Promise<void>;
  stop(): Promise<void>;
  flushAudio(): Promise<void>;
  readonly receivedFinalResponse: boolean;
  appendAudio(bytes: ArrayBuffer): void;
  onSegment(callback: (segment: AsrSegment) => void): void;
  onEvent(callback: (event: AsrEvent) => void): void;
}

type LiveEpoch = {
  provider: MeetingLiveProvider;
  offsetMs: number;
  queued: ArrayBuffer[];
  queuedBytes: number;
  sentBytes: number;
  ready: boolean;
  started: Promise<void>;
  partial: Map<string, AsrSegment>;
};

export function parseMeetingLiveOptions(input: unknown): MeetingLiveOptions | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const { resource, authMode, language, hotwords, diarization } = input as Record<string, unknown>;
  const resourceId = MEETING_LIVE_RESOURCES.find(value => value === resource);
  if (!resourceId || (authMode !== 'api-key' && authMode !== 'legacy')
    || typeof language !== 'string' || !/^[a-zA-Z-]{0,32}$/.test(language)
    || typeof hotwords !== 'string' || hotwords.length > 4000
    || typeof diarization !== 'boolean') return undefined;
  return { resource: resourceId, authMode, language, hotwords, diarization };
}

export function resolveMeetingLiveCredentials(read: (key: DoubaoSecretKey) => string | null, authMode: MeetingLiveOptions['authMode']) {
  if (authMode === 'api-key') {
    const apiKey = readDoubaoCredential(read('volc_api_key'));
    return apiKey ? { apiKey } : null;
  }
  const appId = readDoubaoCredential(read('volc_app_id'));
  const token = readDoubaoCredential(read('volc_access_token'));
  return appId && token ? { appId, accessToken: token } : null;
}

export class LiveMeetingTranscription {
  private epoch: LiveEpoch | undefined;
  private confirmed: GhostAudioTranscript['segments'] = [];
  private textChars = 0;
  private timer: NodeJS.Timeout | undefined;
  private interrupted = false;
  private closed = false;
  private state: MeetingLiveUpdate['state'] = 'connecting';
  private sentBudget = BUFFER_BYTES;
  private lastAppend = performance.now();

  constructor(
    private readonly model: MeetingLiveOptions['resource'],
    private readonly current: () => boolean,
    private readonly createProvider: () => Promise<MeetingLiveProvider>,
    private readonly emit: (update: MeetingLiveUpdate) => void,
  ) {}

  async start(offsetMs: number): Promise<void> {
    if (this.closed || !this.current() || this.epoch) return;
    this.state = 'connecting';
    this.publish();
    let provider: MeetingLiveProvider;
    try {
      provider = await this.createProvider();
    } catch {
      if (!this.closed) this.fail();
      return;
    }
    if (this.closed || !this.current() || this.epoch || this.state !== 'connecting') {
      await provider.stop().catch(() => {});
      return;
    }
    const epoch: LiveEpoch = {
      provider, offsetMs, queued: [], queuedBytes: 0, sentBytes: 0, ready: false,
      started: Promise.resolve(), partial: new Map(),
    };
    this.epoch = epoch;
    provider.onSegment((part) => this.receive(epoch, part));
    provider.onEvent((event) => {
      if (this.isCurrent(epoch) && (event.type === 'error' || event.type === 'disconnected')) this.fail();
    });
    epoch.started = provider.start().then(() => {
      if (!this.isCurrent(epoch)) return;
      epoch.ready = true;
      this.state = 'live';
      for (const chunk of epoch.queued) {
        if (!this.isCurrent(epoch)) break;
        this.send(epoch, chunk);
      }
      epoch.queued = [];
      epoch.queuedBytes = 0;
      this.publish();
    }).catch(() => {
      if (this.isCurrent(epoch)) this.fail();
    });
    await epoch.started;
  }

  append(bytes: ArrayBuffer): void {
    const epoch = this.epoch;
    if (!epoch || !this.isCurrent(epoch)) return;
    const now = performance.now();
    this.sentBudget = Math.min(BUFFER_BYTES, this.sentBudget + (now - this.lastAppend) * (PCM_BYTES_PER_SECOND / 1000));
    this.lastAppend = now;
    if (!bytes.byteLength || bytes.byteLength > MAX_CHUNK_BYTES || bytes.byteLength > this.sentBudget) {
      this.fail();
      return;
    }
    this.sentBudget -= bytes.byteLength;
    if (epoch.ready) this.send(epoch, bytes);
    else {
      epoch.queuedBytes += bytes.byteLength;
      if (epoch.queuedBytes > BUFFER_BYTES) this.fail();
      else epoch.queued.push(bytes);
    }
  }

  async pause(): Promise<void> {
    await this.endEpoch();
    if (this.closed || !this.current()) return;
    this.state = this.interrupted ? 'incomplete' : 'paused';
    this.publish();
  }

  async finish(): Promise<MeetingLiveArchive> {
    await this.endEpoch();
    this.closed = true;
    clearTimeout(this.timer);
    this.state = this.interrupted ? 'incomplete' : 'complete';
    if (this.current()) this.emit(this.projection());
    this.confirmed.sort((left, right) => left.startMs - right.startMs);
    return {
      transcript: { text: this.confirmed.map(part => part.text).join('\n'), segments: this.confirmed },
      complete: !this.interrupted, model: this.model,
    };
  }

  cancel(): void {
    this.closed = true;
    clearTimeout(this.timer);
    const epoch = this.epoch;
    this.epoch = undefined;
    if (epoch) void epoch.provider.stop().catch(() => {});
    this.confirmed = [];
  }

  private async endEpoch(): Promise<void> {
    const epoch = this.epoch;
    if (!epoch) {
      // A stop during dependency loading must revoke the pending new connection.
      if (this.state === 'connecting') {
        this.interrupted = true;
        this.state = 'incomplete';
      }
      return;
    }
    await epoch.started;
    if (!this.isCurrent(epoch)) return;
    try {
      if (epoch.sentBytes) await epoch.provider.flushAudio();
      if (epoch.sentBytes && !epoch.provider.receivedFinalResponse) this.interrupted = true;
    } catch {
      this.interrupted = true;
    }
    if (this.epoch === epoch) this.epoch = undefined;
    await epoch.provider.stop().catch(() => {});
  }

  private send(epoch: LiveEpoch, chunk: ArrayBuffer): void {
    try {
      epoch.sentBytes += chunk.byteLength;
      epoch.provider.appendAudio(chunk);
    } catch {
      this.fail();
    }
  }

  private isCurrent(epoch: LiveEpoch): boolean {
    return !this.closed && this.epoch === epoch && this.current();
  }

  private fail(): void {
    this.interrupted = true;
    this.state = 'incomplete';
    const epoch = this.epoch;
    this.epoch = undefined;
    if (epoch) void epoch.provider.stop().catch(() => {});
    this.publish();
  }

  private receive(epoch: LiveEpoch, part: AsrSegment): void {
    if (!this.isCurrent(epoch)) return;
    if (epoch.partial.size >= 64 && !epoch.partial.has(part.id)) {
      this.fail();
      return;
    }
    const text = part.text.trim();
    if (!part.final) {
      if (text) epoch.partial.set(part.id, { ...part, text: text.slice(0, 4_000) });
    } else {
      epoch.partial.delete(part.id);
      // SAUC's order is the provider's raw start_time in milliseconds.
      if (text && typeof part.order === 'number' && Number.isFinite(part.order)) {
        const startMs = Math.max(0, Math.round(part.order)) + epoch.offsetMs;
        const endMs = typeof part.audioEndMs === 'number' ? Math.round(part.audioEndMs) + epoch.offsetMs : undefined;
        if (!Number.isSafeInteger(startMs) || (endMs !== undefined && (!Number.isSafeInteger(endMs) || endMs < startMs))) return;
        if (this.confirmed.length >= MAX_SEGMENTS || this.textChars + text.length > MAX_TEXT_CHARS) {
          this.fail();
          return;
        }
        this.textChars += text.length;
        this.confirmed.push({ startMs, endMs, text, speaker: part.speaker });
      } else if (text) {
        // No provider timestamp was available, so this run cannot provide a complete timeline.
        this.interrupted = true;
      }
    }
    this.publish();
  }

  private projection(): MeetingLiveUpdate {
    return {
      state: this.state,
      recent: [
        ...this.confirmed.slice(-12).map(part => ({ text: part.text.slice(0, 4_000), speaker: part.speaker, final: true })),
        ...[...(this.epoch?.partial.values() ?? [])].slice(-4).map(part => ({ text: part.text, speaker: part.speaker, final: false })),
      ].slice(-12),
    };
  }

  private publish(): void {
    if (this.timer || this.closed) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!this.closed && this.current()) this.emit(this.projection());
    }, UPDATE_INTERVAL_MS);
    this.timer.unref();
  }
}

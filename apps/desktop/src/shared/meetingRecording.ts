import type { GhostAudioTranscript } from './ghost.js';

export const MEETING_CAPTURE_IPC = {
  ready: 'meeting-capture:ready',
  prepare: 'meeting-capture:prepare',
  start: 'meeting-capture:start',
  chunk: 'meeting-capture:chunk',
  finish: 'meeting-capture:finish',
  close: 'meeting-capture:close',
  livePaused: 'meeting-capture:live-paused',
  liveUpdate: 'meeting-capture:live-update',
} as const;

export type MeetingCaptureAction = 'open' | 'status' | 'describe' | 'read-chunk' | 'take' | 'ack';
export type MeetingCaptureState = 'waiting' | 'recording' | 'ready';
export type MeetingCaptureReply =
  | { ok: false; errorCode: 'UNSUPPORTED' | 'BUSY' | 'INVALID_PARAMS' | 'PERMISSION_DENIED' }
  | {
      ok: true;
      kind: 'meeting_recording';
      state: 'idle' | MeetingCaptureState;
      id?: string;
      data?: string;
      name?: string;
      duration?: number;
      bytes?: number;
      live?: MeetingLiveArchive;
      interrupted?: boolean;
    };

export type MeetingRecordingEncoding = 'compressed' | 'wav';
export type MeetingRecordingExtension = 'webm' | 'm4a' | 'wav';

export interface MeetingCaptureApi {
  ready(): Promise<void>;
  prepare(): Promise<void>;
  start(encoding?: MeetingRecordingEncoding, live?: MeetingLiveOptions): Promise<number>;
  setLivePaused(paused: boolean): Promise<void>;
  onLiveUpdate(callback: (value: MeetingLiveUpdate) => void): () => void;
  chunk(bytes: ArrayBuffer): Promise<void>;
  finish(duration: number, ext: MeetingRecordingExtension): Promise<void>;
  close(): Promise<void>;
}

export const MEETING_LIVE_RESOURCES = [
  'volc.seedasr.sauc.duration',
  'volc.seedasr.sauc.concurrent',
  'volc.bigasr.sauc.duration',
  'volc.bigasr.sauc.concurrent',
] as const;

export interface MeetingLiveOptions {
  resource: (typeof MEETING_LIVE_RESOURCES)[number];
  authMode: 'api-key' | 'legacy';
  language: string;
  hotwords: string;
  diarization: boolean;
}

export interface MeetingLiveArchive {
  transcript: GhostAudioTranscript;
  complete: boolean;
  model: MeetingLiveOptions['resource'];
}

export interface MeetingLiveUpdate {
  state: 'connecting' | 'live' | 'paused' | 'incomplete' | 'complete';
  recent: Array<{ text: string; speaker?: string; final: boolean }>;
}

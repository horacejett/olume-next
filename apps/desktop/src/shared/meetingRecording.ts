export const MEETING_CAPTURE_IPC = {
  ready: 'meeting-capture:ready',
  prepare: 'meeting-capture:prepare',
  start: 'meeting-capture:start',
  chunk: 'meeting-capture:chunk',
  finish: 'meeting-capture:finish',
  close: 'meeting-capture:close',
} as const;

export type MeetingCaptureAction = 'open' | 'status' | 'take' | 'ack';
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
    };

export type MeetingRecordingEncoding = 'compressed' | 'wav';
export type MeetingRecordingExtension = 'webm' | 'm4a' | 'wav';

export interface MeetingCaptureApi {
  ready(): Promise<void>;
  prepare(): Promise<void>;
  start(encoding?: MeetingRecordingEncoding): Promise<void>;
  chunk(bytes: ArrayBuffer): Promise<void>;
  finish(duration: number, ext: MeetingRecordingExtension): Promise<void>;
  close(): Promise<void>;
}

export interface Meeting {
  hash: string;
  title: string;
  mediaHash?: string;
  libraryPath?: string;
  legacyId?: string;
  originalName: string;
  bytes: number;
  duration: number;
  createdAt: number;
  ext: string;
  state: 'pending' | 'ready' | 'deleting';
  transcription?: TranscriptionRecord;
  transcriptionState?: TranscriptionRecord['state'];
  summary?: MeetingSummary;
  speakers?: Record<string, string>;
  summaryRunning?: boolean;
  summaryError?: string;
}
export interface AudioInput {
  name: string;
  bytes: ArrayBuffer;
  duration: number;
}
export interface Host extends Desktop {
  stopTest?(): Promise<Record<string, unknown>>;
  testDoubao?(config: TranscriptionConfig): Promise<Record<string, unknown>>;
  capture(request: Record<string, unknown>): Promise<Record<string, unknown>>;
  recognize(id: string, meeting: Meeting, config: TranscriptionConfig): Promise<Record<string, unknown>>;
  cancel(id: string): Promise<Record<string, unknown>>;
}
export interface Desktop {
  library(request: Record<string, unknown>): Promise<Record<string, unknown>>;
  send(request: Record<string, unknown>): Promise<Record<string, unknown>>;
}
export interface PanelRequest {
  id: string;
  op: string;
  payload?: unknown;
}
export interface PanelReply {
  id: string;
  type: 'ack' | 'result';
  ok?: boolean;
  value?: unknown;
  error?: string;
}

export interface Transcript {
  text: string;
  segments: Array<{ text: string; startMs: number; endMs?: number; speaker?: string }>;
}
export interface TranscriptionRecord {
  runId: string;
  state: 'running' | 'cancelling' | 'completed' | 'error' | 'cancelled' | 'interrupted';
  errorCode: string;
  model: string;
  transcript: Transcript;
  transcriptModel: string;
}
export interface TranscriptionConfig {
  provider?: 'doubao';
  resourceId?: 'volc.bigasr.auc_turbo' | 'volc.seedasr.auc' | 'volc.bigasr.auc';
  authMode?: 'api-key' | 'legacy';
  hotwords?: string;
  diarization?: boolean;
  endpoint: string;
  model: string;
  format: 'json' | 'verbose_json';
  language?: string;
}

export interface SummaryOptions {
  template: 'standard' | 'decision' | 'project-sync' | 'interview';
  language: string;
  instruction: string;
}
export interface MeetingSummary {
  overview: string;
  keyPoints: string[];
  decisions: string[];
  topics: string[];
  actionItems: Array<{id: string; text: string; completed: boolean; assignee?: string; dueDate?: string}>;
  model: string;
  template: SummaryOptions['template'];
  language: string;
  generatedAt: number;
}

export type LegacyMeeting = Awaited<ReturnType<Awaited<ReturnType<typeof import('../legacy-archive.js').openLegacyArchive>>['read']>>['meeting'];

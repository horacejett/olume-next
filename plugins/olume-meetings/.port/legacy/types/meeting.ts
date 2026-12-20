/**
 * 会议模块跨进程类型。
 *
 * 会议能力与 Chat / Agent 解耦，只复用已有的语音识别能力路由和模型渠道。
 */

export type MeetingStatus =
  | 'recording'
  | 'paused'
  | 'processing'
  | 'completed'
  | 'error'

export type MeetingTranscriptStatus = 'idle' | 'processing' | 'completed' | 'error'
export type MeetingSummaryStatus = 'idle' | 'processing' | 'completed' | 'error'

export interface MeetingTranscriptSegment {
  id: string
  startMs: number
  endMs?: number
  text: string
  speakerId?: string
  speakerName?: string
  confidence?: number
  isFinal: boolean
}

export interface MeetingActionItem {
  id: string
  text: string
  assignee?: string
  dueDate?: string
  completed: boolean
}

export interface MeetingSummary {
  overview: string
  keyPoints: string[]
  decisions: string[]
  actionItems: MeetingActionItem[]
  topics: string[]
  generatedAt: number
  channelId: string
  modelId: string
  templateId: MeetingSummaryTemplateId
  language: string
}

export interface MeetingRecord {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  startedAt: number
  endedAt?: number
  durationMs: number
  status: MeetingStatus
  transcriptStatus: MeetingTranscriptStatus
  summaryStatus: MeetingSummaryStatus
  transcript: MeetingTranscriptSegment[]
  /** 用户为本场会议的稳定 speaker ID 指定的显示名称。 */
  speakerNames?: Record<string, string>
  summary?: MeetingSummary
  source?: 'recording' | 'import'
  /** 文件导入时对这次转写明确选择的说话人分离选项。 */
  speakerDiarization?: boolean
  recordingFileName?: string
  errorMessage?: string
}

export interface MeetingListItem {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  startedAt: number
  endedAt?: number
  durationMs: number
  status: MeetingStatus
  transcriptStatus: MeetingTranscriptStatus
  summaryStatus: MeetingSummaryStatus
  transcriptSegmentCount: number
  recordingFileName?: string
}

export type MeetingSummaryTemplateId = 'standard' | 'decision' | 'project-sync' | 'interview'

export type MeetingDoubaoAuthMode = 'api-key' | 'legacy'

export const MEETING_DOUBAO_RESOURCES = [
  {
    id: 'volc.bigasr.auc_turbo',
    name: '大模型录音文件极速版识别',
    mode: 'flash',
    description: '单次请求返回结果，适合不超过 2 小时、100 MB 的录音。',
  },
  {
    id: 'volc.seedasr.auc',
    name: '豆包录音文件识别模型 2.0（标准版）',
    mode: 'standard',
    description: '提交后轮询识别结果，对应模型 2.0 资源权限。',
  },
  {
    id: 'volc.bigasr.auc',
    name: '豆包录音文件识别模型 1.0（标准版）',
    mode: 'standard',
    description: '提交后轮询识别结果，兼容已开通模型 1.0 的应用。',
  },
] as const

export type MeetingDoubaoResourceId = typeof MEETING_DOUBAO_RESOURCES[number]['id']

/** 会议文件转写专用的火山鉴权配置，与流式语音输入完全分离。 */
export interface MeetingDoubaoSettings {
  version: 1
  authMode: MeetingDoubaoAuthMode
  /** 会议录音文件使用的官方资源。 */
  resourceId: MeetingDoubaoResourceId
  /** 新版控制台生成的 APP Key，对应 X-Api-Key。 */
  apiKey: string
  /** 旧版控制台应用 ID，对应 X-Api-App-Key。 */
  appId: string
  /** 旧版控制台访问令牌，对应 X-Api-Access-Key。 */
  accessToken: string
}

export type MeetingDoubaoSettingsUpdate = Partial<Omit<MeetingDoubaoSettings, 'version'>>

export interface MeetingDoubaoTestResult {
  success: boolean
  message: string
}

export interface MeetingSettings {
  version: 3
  general: {
    defaultTitle: string
    notificationsEnabled: boolean
  }
  recording: {
    saveAudio: boolean
    microphoneDeviceId: string
    echoCancellation: boolean
    noiseSuppression: boolean
    autoGainControl: boolean
  }
  transcription: {
    providerId: string
    language: string
    customHotwords: string
    speakerDiarization: boolean
  }
  summary: {
    autoGenerate: boolean
    channelId: string
    modelId: string
    templateId: MeetingSummaryTemplateId
    language: string
  }
}

export interface MeetingTranscriptionProviderOption {
  id: string
  name: string
  description: string
  status: 'ready' | 'unavailable'
  statusMessage?: string
  modelId?: string
  supportsFileTranscription: boolean
  supportsDiarization: boolean
}

export interface MeetingProviderCatalog {
  transcriptionProviders: MeetingTranscriptionProviderOption[]
}

export interface MeetingCreateInput {
  title?: string
}

export interface MeetingUpdateInput {
  meetingId: string
  title?: string
  transcript?: MeetingTranscriptSegment[]
  transcriptStatus?: MeetingTranscriptStatus
  summary?: MeetingSummary
  summaryStatus?: MeetingSummaryStatus
  status?: MeetingStatus
  durationMs?: number
  speakerDiarization?: boolean
  endedAt?: number
  errorMessage?: string
}

export interface MeetingSessionInput {
  meetingId: string
}

export interface MeetingRecordingSource {
  url: string
}

export interface MeetingAudioChunkInput extends MeetingSessionInput {
  data: ArrayBuffer
}

export interface MeetingCompleteInput extends MeetingSessionInput {
  durationMs: number
}

export interface MeetingAudioSelection {
  id: string
  fileName: string
  title: string
  format: string
  durationMs: number
  sizeBytes: number
}

export interface MeetingImportAudioInput {
  selectionId: string
  title: string
  speakerDiarization?: boolean
}

export interface MeetingRenameSpeakerInput extends MeetingSessionInput {
  speakerId: string
  name: string
}

export interface MeetingGenerateSummaryInput extends MeetingSessionInput {
  customPrompt?: string
}

export interface MeetingGenerateSummaryResult {
  meeting: MeetingRecord
}

export const MEETING_IPC_CHANNELS = {
  GET_SETTINGS: 'meeting:get-settings',
  UPDATE_SETTINGS: 'meeting:update-settings',
  GET_DOUBAO_SETTINGS: 'meeting:get-doubao-settings',
  UPDATE_DOUBAO_SETTINGS: 'meeting:update-doubao-settings',
  TEST_DOUBAO_SETTINGS: 'meeting:test-doubao-settings',
  GET_PROVIDER_CATALOG: 'meeting:get-provider-catalog',
  LIST: 'meeting:list',
  GET: 'meeting:get',
  CREATE: 'meeting:create',
  UPDATE: 'meeting:update',
  RENAME_SPEAKER: 'meeting:rename-speaker',
  CHANGED: 'meeting:changed',
  DELETE: 'meeting:delete',
  START_RECORDING: 'meeting:start-recording',
  SEND_AUDIO: 'meeting:send-audio',
  STOP_RECORDING: 'meeting:stop-recording',
  CANCEL_RECORDING: 'meeting:cancel-recording',
  COMPLETE: 'meeting:complete',
  RETRANSCRIBE: 'meeting:retranscribe',
  RETRY_PROCESSING: 'meeting:retry-processing',
  GENERATE_SUMMARY: 'meeting:generate-summary',
  GET_RECORDING_SOURCE: 'meeting:get-recording-source',
  OPEN_RECORDING: 'meeting:open-recording',
  OPEN_FOLDER: 'meeting:open-folder',
  OPEN_STORAGE: 'meeting:open-storage',
  SELECT_AUDIO: 'meeting:select-audio',
  SELECT_DROPPED_AUDIO: 'meeting:select-dropped-audio',
  IMPORT_AUDIO: 'meeting:import-audio',
  CANCEL_IMPORT: 'meeting:cancel-import',
  CANCEL_PROCESSING: 'meeting:cancel-processing',
} as const

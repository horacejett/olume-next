const HOTWORD_SEPARATOR_PATTERN = /[\n,，、;；]+/u
const MAX_INLINE_HOTWORDS = 100

interface DoubaoHotword {
  word: string
}

interface DoubaoFileTranscriptionRequestInput {
  userId: string
  audioBase64: string
  audioFormat: string
  language: string
  customHotwords: string
  diarization: boolean
}

export interface DoubaoFileTranscriptionRequest {
  user: { uid: string }
  audio: {
    data: string
    format: string
    language?: string
  }
  request: {
    model_name: 'bigmodel'
    enable_itn: true
    enable_punc: true
    enable_ddc: true
    show_utterances: true
    enable_speaker_info: boolean
    corpus?: { context: string }
  }
}

export interface DoubaoFileTranscriptionSegment {
  startMs: number
  endMs?: number
  text: string
  speaker?: string
}

export interface DoubaoFileTranscription {
  text: string
  segments: DoubaoFileTranscriptionSegment[]
}

export function isDoubaoFileTranscriptionSuccess(
  statusCode: string | null,
  acceptSilentAudio = false,
): boolean {
  return statusCode === '20000000'
    || (acceptSilentAudio && statusCode === '20000003')
}

export function isDoubaoFileTranscriptionPending(statusCode: string | null): boolean {
  return statusCode === '20000001' || statusCode === '20000002'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseHotwords(value: string): DoubaoHotword[] {
  const seen = new Set<string>()
  const hotwords: DoubaoHotword[] = []
  for (const rawWord of value.split(HOTWORD_SEPARATOR_PATTERN)) {
    const word = rawWord.trim()
    if (!word || seen.has(word)) continue
    seen.add(word)
    hotwords.push({ word })
    if (hotwords.length >= MAX_INLINE_HOTWORDS) break
  }
  return hotwords
}

export function buildDoubaoFileTranscriptionRequest(
  input: DoubaoFileTranscriptionRequestInput,
): DoubaoFileTranscriptionRequest {
  const language = input.language.trim()
  const hotwords = parseHotwords(input.customHotwords)
  return {
    user: { uid: input.userId },
    audio: {
      data: input.audioBase64,
      format: input.audioFormat,
      ...(language ? { language } : {}),
    },
    request: {
      model_name: 'bigmodel',
      enable_itn: true,
      enable_punc: true,
      enable_ddc: true,
      show_utterances: true,
      enable_speaker_info: input.diarization,
      ...(hotwords.length > 0
        ? { corpus: { context: JSON.stringify({ hotwords }) } }
        : {}),
    },
  }
}

export function parseDoubaoFileTranscriptionResponse(value: unknown): DoubaoFileTranscription {
  const root = isRecord(value) ? value : {}
  const result = isRecord(root.result) ? root.result : {}
  const text = typeof result.text === 'string' ? result.text.trim() : ''
  const utterances = Array.isArray(result.utterances) ? result.utterances : []
  const segments = utterances.flatMap((utterance): DoubaoFileTranscriptionSegment[] => {
    if (!isRecord(utterance)) return []
    const utteranceText = typeof utterance.text === 'string' ? utterance.text.trim() : ''
    if (!utteranceText || typeof utterance.start_time !== 'number') return []
    const additions = isRecord(utterance.additions) ? utterance.additions : {}
    const rawSpeaker = additions.speaker
    const speaker = typeof rawSpeaker === 'string' || typeof rawSpeaker === 'number'
      ? String(rawSpeaker).trim()
      : ''
    return [{
      text: utteranceText,
      startMs: Math.max(0, Math.round(utterance.start_time)),
      endMs: typeof utterance.end_time === 'number'
        ? Math.max(0, Math.round(utterance.end_time))
        : undefined,
      speaker: speaker || undefined,
    }]
  })
  return { text, segments }
}

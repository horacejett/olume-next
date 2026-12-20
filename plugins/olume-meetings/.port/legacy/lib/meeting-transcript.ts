import type { MeetingTranscriptSegment } from '../types'

const SENTENCE_BOUNDARY_PATTERN = /(?<=[。！？!?；;.])\s*/u

function splitTranscript(text: string): string[] {
  return text
    .trim()
    .split(SENTENCE_BOUNDARY_PATTERN)
    .map((sentence) => sentence.trim())
    .filter(Boolean)
}

/**
 * 当文件转写来源只返回全文时，按句子长度比例补充可导航的近似时间戳。
 * 如果来源返回真实分段，会议服务会优先保留真实时间戳，不会调用这里。
 */
export function buildTranscriptSegments(
  text: string,
  elapsedMs: number,
  sessionFinal: boolean,
  idPrefix = 'segment',
): MeetingTranscriptSegment[] {
  const sentences = splitTranscript(text)
  if (sentences.length === 0) return []

  const totalCharacters = sentences.reduce((sum, sentence) => sum + sentence.length, 0)
  let consumedCharacters = 0

  return sentences.map((sentence, index) => {
    const startMs = Math.floor((consumedCharacters / totalCharacters) * Math.max(0, elapsedMs))
    consumedCharacters += sentence.length
    const endMs = Math.floor((consumedCharacters / totalCharacters) * Math.max(0, elapsedMs))
    const isLast = index === sentences.length - 1

    return {
      id: `${idPrefix}-${index}`,
      startMs,
      endMs,
      text: sentence,
      isFinal: sessionFinal || !isLast,
    }
  })
}

export function formatMeetingTimestamp(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

export function formatMeetingTranscriptForClipboard(segments: MeetingTranscriptSegment[]): string {
  return segments
    .map((segment) => {
      const timestamp = `[${formatMeetingTimestamp(segment.startMs)}]`
      const speaker = segment.speakerName ? ` ${segment.speakerName}：` : ' '
      return `${timestamp}${speaker}${segment.text}`
    })
    .join('\n')
}

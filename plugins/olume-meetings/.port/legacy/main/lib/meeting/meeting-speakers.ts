import type { MeetingRecord, MeetingSummary, MeetingTranscriptSegment } from '../../../types'

function replaceLabel(value: string, previousName: string, nextName: string): string {
  const escaped = previousName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return value.replace(new RegExp(`${escaped}(?![\\p{L}\\p{N}])`, 'gu'), () => nextName)
}

export function renameSummarySpeaker(
  summary: MeetingSummary,
  previousName: string,
  nextName: string,
): MeetingSummary {
  const replace = (value: string): string => replaceLabel(value, previousName, nextName)
  return {
    ...summary,
    overview: replace(summary.overview),
    keyPoints: summary.keyPoints.map(replace),
    decisions: summary.decisions.map(replace),
    actionItems: summary.actionItems.map((item) => ({
      ...item,
      text: replace(item.text),
      assignee: item.assignee ? replace(item.assignee) : undefined,
    })),
    topics: summary.topics.map(replace),
  }
}

/** 总结生成期间发生改名时，在写入前把模型看到的旧代号同步到最新名称。 */
export function syncSummarySpeakerNames(
  summary: MeetingSummary,
  sourceTranscript: MeetingTranscriptSegment[],
  currentTranscript: MeetingTranscriptSegment[],
): MeetingSummary {
  let synchronized = summary
  const sourceNames = new Map<string, string>()
  const currentNames = new Map<string, string>()
  for (const segment of sourceTranscript) {
    if (segment.speakerId && segment.speakerName) sourceNames.set(segment.speakerId, segment.speakerName)
  }
  for (const segment of currentTranscript) {
    if (segment.speakerId && segment.speakerName) currentNames.set(segment.speakerId, segment.speakerName)
  }
  for (const [speakerId, previousName] of sourceNames) {
    const nextName = currentNames.get(speakerId)
    if (!nextName || nextName === previousName) continue
    const ambiguous = [...sourceNames].some(([otherId, name]) => otherId !== speakerId && name === previousName)
    if (!ambiguous) synchronized = renameSummarySpeaker(synchronized, previousName, nextName)
  }
  return synchronized
}

export function applyMeetingSpeakerNames(
  transcript: MeetingTranscriptSegment[],
  speakerNames: MeetingRecord['speakerNames'],
): MeetingTranscriptSegment[] {
  if (!speakerNames) return transcript
  return transcript.map((segment) => {
    const speakerId = segment.speakerId
    const name = speakerId && Object.hasOwn(speakerNames, speakerId)
      ? speakerNames[speakerId]
      : undefined
    return typeof name === 'string' && name
      ? { ...segment, speakerName: name }
      : segment
  })
}

export function renameMeetingSpeakerInRecord(
  meeting: MeetingRecord,
  speakerId: string,
  requestedName: string,
): MeetingRecord {
  const normalizedName = requestedName.trim()
  if (!normalizedName) throw new Error('说话人名称不能为空')
  if (normalizedName.length > 60) throw new Error('说话人名称不能超过 60 个字')
  if (/[\x00-\x1F\x7F]/.test(normalizedName)) throw new Error('说话人名称不能包含控制字符')

  const firstSegment = meeting.transcript.find((segment) => segment.speakerId === speakerId)
  if (!firstSegment) throw new Error('说话人不存在，请刷新逐字稿后重试')
  const previousName = firstSegment.speakerName ?? `说话人 ${speakerId}`
  const transcript = meeting.transcript.map((segment) => (
    segment.speakerId === speakerId ? { ...segment, speakerName: normalizedName } : segment
  ))
  const nameIsShared = meeting.transcript.some((segment) => (
    segment.speakerId !== speakerId && segment.speakerName === previousName
  ))

  return {
    ...meeting,
    transcript,
    speakerNames: { ...meeting.speakerNames, [speakerId]: normalizedName },
    // 已生成总结是普通文本；仅替换能唯一归属该 speaker 的显式名称。
    summary: meeting.summary && !nameIsShared
      ? renameSummarySpeaker(meeting.summary, previousName, normalizedName)
      : meeting.summary,
  }
}

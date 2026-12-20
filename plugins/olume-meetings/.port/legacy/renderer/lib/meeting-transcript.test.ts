import { describe, expect, test } from 'bun:test'
import {
  buildTranscriptSegments,
  formatMeetingTimestamp,
  formatMeetingTranscriptForClipboard,
} from '../../lib/meeting-transcript'

describe('buildTranscriptSegments', () => {
  test('按自然句切分，并为长会话生成单调递增时间戳', () => {
    const segments = buildTranscriptSegments(
      '我们先确认需求。然后安排开发计划！最后同步上线时间？',
      90_000,
      false,
    )

    expect(segments).toHaveLength(3)
    expect(segments.map((segment) => segment.text)).toEqual([
      '我们先确认需求。',
      '然后安排开发计划！',
      '最后同步上线时间？',
    ])
    expect(segments[0]!.startMs).toBe(0)
    expect(segments[1]!.startMs).toBeGreaterThan(segments[0]!.startMs)
    expect(segments[2]!.startMs).toBeGreaterThan(segments[1]!.startMs)
    expect(segments[2]!.isFinal).toBe(false)
  })

  test('文件转写完成后把所有分段标记为最终稿', () => {
    const segments = buildTranscriptSegments('First point. Second point', 30_000, true)
    expect(segments.every((segment) => segment.isFinal)).toBe(true)
  })

  test('空白文本不生成占位分段', () => {
    expect(buildTranscriptSegments('   ', 10_000, false)).toEqual([])
  })
})

describe('formatMeetingTimestamp', () => {
  test('同时支持小时级会议', () => {
    expect(formatMeetingTimestamp(65_000)).toBe('01:05')
    expect(formatMeetingTimestamp(3_665_000)).toBe('1:01:05')
  })
})

describe('formatMeetingTranscriptForClipboard', () => {
  test('复制逐字稿时保留时间戳和说话人', () => {
    expect(formatMeetingTranscriptForClipboard([
      {
        id: 'segment-1',
        startMs: 65_000,
        endMs: 70_000,
        speakerName: '说话人 A',
        text: '确认本周五交付。',
        isFinal: true,
      },
    ])).toBe('[01:05] 说话人 A：确认本周五交付。')
  })
})

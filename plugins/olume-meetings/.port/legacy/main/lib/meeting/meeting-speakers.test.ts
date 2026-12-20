import { describe, expect, test } from 'bun:test'
import type { MeetingRecord } from '../../../types'
import { applyMeetingSpeakerNames, renameMeetingSpeakerInRecord, syncSummarySpeakerNames } from './meeting-speakers'

function createMeeting(): MeetingRecord {
  return {
    id: 'meeting-1',
    title: '评审会',
    createdAt: 1,
    updatedAt: 1,
    startedAt: 1,
    durationMs: 10_000,
    status: 'completed',
    transcriptStatus: 'completed',
    summaryStatus: 'completed',
    transcript: [
      { id: '1', startMs: 0, text: '先讨论方案。', speakerId: '1', speakerName: '说话人 1', isFinal: true },
      { id: '2', startMs: 1_000, text: '我同意。', speakerId: '2', speakerName: '说话人 2', isFinal: true },
      { id: '3', startMs: 2_000, text: '下一步实施。', speakerId: '1', speakerName: '说话人 1', isFinal: true },
    ],
    summary: {
      overview: '说话人 1 提出了方案，说话人 2 同意。',
      keyPoints: ['说话人 1 负责实施', '说话人 10 不应被误改'],
      decisions: [],
      actionItems: [{ id: 'todo', text: '说话人 1 整理文档', assignee: '说话人 1', completed: false }],
      topics: [],
      generatedAt: 1,
      channelId: 'channel',
      modelId: 'model',
      templateId: 'standard',
      language: 'auto',
    },
  }
}

describe('会议说话人改名', () => {
  test('Given 同一说话人在多处出现，When 修改一处名称，Then 逐字稿和总结中的代号同步', () => {
    const updated = renameMeetingSpeakerInRecord(createMeeting(), '1', '张三')
    expect(updated.transcript.filter((segment) => segment.speakerId === '1').map((segment) => segment.speakerName))
      .toEqual(['张三', '张三'])
    expect(updated.transcript[1]?.speakerName).toBe('说话人 2')
    expect(updated.speakerNames).toEqual({ '1': '张三' })
    expect(updated.summary?.overview).toBe('张三 提出了方案，说话人 2 同意。')
    expect(updated.summary?.actionItems[0]?.assignee).toBe('张三')
    expect(updated.summary?.keyPoints[1]).toBe('说话人 10 不应被误改')
  })

  test('Given 用户已改名，When 重新转写，Then 同一 speaker ID 继续显示用户名称', () => {
    const meeting = renameMeetingSpeakerInRecord(createMeeting(), '1', '张三')
    const newTranscript = applyMeetingSpeakerNames([
      { id: 'new-1', startMs: 0, text: '新逐字稿', speakerId: '1', speakerName: '说话人 1', isFinal: true },
      { id: 'new-2', startMs: 100, text: '其他人', speakerId: '2', speakerName: '说话人 2', isFinal: true },
    ], meeting.speakerNames)
    expect(newTranscript.map((segment) => segment.speakerName)).toEqual(['张三', '说话人 2'])
  })

  test('Given 总结生成过程中说话人被改名，When 模型返回旧代号，Then 保存前使用最新名称', () => {
    const before = createMeeting()
    const after = renameMeetingSpeakerInRecord(before, '1', '张三')
    const synchronized = syncSummarySpeakerNames(before.summary!, before.transcript, after.transcript)
    expect(synchronized.overview).toContain('张三')
    expect(synchronized.overview).not.toContain('说话人 1')
  })

  test('Given 未识别的 speaker ID 或空名称，When 请求改名，Then 不覆盖现有数据', () => {
    expect(() => renameMeetingSpeakerInRecord(createMeeting(), 'unknown', '张三')).toThrow('说话人不存在')
    expect(() => renameMeetingSpeakerInRecord(createMeeting(), '1', '  ')).toThrow('说话人名称不能为空')
  })

  test('Given 名称包含替换符号，When 同步总结，Then 逐字稿与总结都保留用户输入的原字面值', () => {
    const updated = renameMeetingSpeakerInRecord(createMeeting(), '1', '张$&三')
    expect(updated.transcript[0]?.speakerName).toBe('张$&三')
    expect(updated.summary?.overview).toContain('张$&三')
  })
})

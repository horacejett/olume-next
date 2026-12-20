import { describe, expect, test } from 'bun:test'
import { parseMeetingSummaryResponse } from './meeting-summary-parser'

describe('parseMeetingSummaryResponse', () => {
  test('解析模型常见的 Markdown JSON 代码块', () => {
    const summary = parseMeetingSummaryResponse(
      '```json\n{"overview":"确认一期范围","keyPoints":["先做录音"],"decisions":["九月上线"],"actionItems":[{"text":"完成接口","assignee":"小王"}],"topics":["会议模块"]}\n```',
      {
        channelId: 'channel-1',
        modelId: 'model-1',
        templateId: 'standard',
        language: 'zh-CN',
        generatedAt: 100,
      },
    )

    expect(summary.overview).toBe('确认一期范围')
    expect(summary.actionItems[0]).toMatchObject({
      text: '完成接口',
      assignee: '小王',
      completed: false,
    })
    expect(summary.keyPoints).toEqual(['先做录音'])
  })

  test('非 JSON 响应降级保留为概览，不丢失模型结果', () => {
    const summary = parseMeetingSummaryResponse('这是一段可读的会议总结。', {
      channelId: 'channel-1',
      modelId: 'model-1',
      templateId: 'standard',
      language: 'auto',
      generatedAt: 100,
    })
    expect(summary.overview).toBe('这是一段可读的会议总结。')
    expect(summary.actionItems).toEqual([])
  })
})

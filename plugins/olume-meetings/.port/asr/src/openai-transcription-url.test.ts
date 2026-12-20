import { describe, expect, test } from 'bun:test'
import { resolveOpenAiTranscriptionsUrl } from './openai-transcription-url'

describe('OpenAI 兼容文件转写地址', () => {
  test.each([
    ['https://api.openai.com/v1', 'https://api.openai.com/v1/audio/transcriptions'],
    ['https://api.openai.com/v1/', 'https://api.openai.com/v1/audio/transcriptions'],
    ['https://example.com/v1/chat/completions', 'https://example.com/v1/audio/transcriptions'],
    ['https://example.com/proxy/v1/responses', 'https://example.com/proxy/v1/audio/transcriptions'],
    ['https://example.com/v1/audio/transcriptions', 'https://example.com/v1/audio/transcriptions'],
  ])('Given 渠道地址 %s，When 归一化，Then 得到 %s', (input, expected) => {
    expect(resolveOpenAiTranscriptionsUrl(input)).toBe(expected)
  })

  test('Given 空地址，When 归一化，Then 明确拒绝', () => {
    expect(() => resolveOpenAiTranscriptionsUrl('  ')).toThrow('未配置 API 地址')
  })
})

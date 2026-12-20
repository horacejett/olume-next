import { describe, expect, test } from 'bun:test'
import {
  buildDoubaoFileTranscriptionRequest,
  isDoubaoFileTranscriptionPending,
  isDoubaoFileTranscriptionSuccess,
  parseDoubaoFileTranscriptionResponse,
} from './doubao-file-transcription-wire'

describe('豆包录音文件转写协议', () => {
  test('Given 启用说话人分离，When 构建请求，Then 显式打开 speaker info', () => {
    expect(buildDoubaoFileTranscriptionRequest({
      userId: 'request-user',
      audioBase64: 'YWJj',
      audioFormat: 'wav',
      language: 'zh-CN',
      customHotwords: 'OLume,Meetily',
      diarization: true,
    })).toEqual({
      user: { uid: 'request-user' },
      audio: { data: 'YWJj', format: 'wav', language: 'zh-CN' },
      request: {
        model_name: 'bigmodel',
        enable_itn: true,
        enable_punc: true,
        enable_ddc: true,
        show_utterances: true,
        enable_speaker_info: true,
        corpus: {
          context: JSON.stringify({ hotwords: [{ word: 'OLume' }, { word: 'Meetily' }] }),
        },
      },
    })
  })

  test('Given 豆包返回 speaker 分句，When 解析，Then 保留毫秒时间戳与说话人', () => {
    expect(parseDoubaoFileTranscriptionResponse({
      result: {
        text: '你好。开会吧。',
        utterances: [
          { text: '你好。', start_time: 120, end_time: 980, additions: { speaker: '1' } },
          { text: '开会吧。', start_time: 1_100, end_time: 2_000, additions: { speaker: '2' } },
        ],
      },
    })).toEqual({
      text: '你好。开会吧。',
      segments: [
        { text: '你好。', startMs: 120, endMs: 980, speaker: '1' },
        { text: '开会吧。', startMs: 1_100, endMs: 2_000, speaker: '2' },
      ],
    })
  })

  test('Given 缺少有效分句，When 解析，Then 保留全文并返回空分段', () => {
    expect(parseDoubaoFileTranscriptionResponse({ result: { text: '只有全文' } }))
      .toEqual({ text: '只有全文', segments: [] })
  })

  test('Given 连接测试使用静音，When 火山返回静音码，Then 视为鉴权与权限验证成功', () => {
    expect(isDoubaoFileTranscriptionSuccess('20000003', true)).toBe(true)
    expect(isDoubaoFileTranscriptionSuccess('20000003')).toBe(false)
    expect(isDoubaoFileTranscriptionSuccess('20000000')).toBe(true)
  })

  test('Given 标准版任务尚未完成 When 解析状态码 Then 排队和处理中都继续轮询', () => {
    expect(isDoubaoFileTranscriptionPending('20000001')).toBe(true)
    expect(isDoubaoFileTranscriptionPending('20000002')).toBe(true)
    expect(isDoubaoFileTranscriptionPending('20000000')).toBe(false)
    expect(isDoubaoFileTranscriptionPending(null)).toBe(false)
  })
})

import { describe, expect, test } from 'bun:test'
import { buildMeetingMicrophoneOptions } from './meeting-microphone-options'

describe('Given 系统返回麦克风列表', () => {
  test('When 包含 default 与重复设备 Then 设置选项保持唯一', () => {
    expect(buildMeetingMicrophoneOptions([
      { deviceId: 'default', label: 'MacBook 麦克风（默认）' },
      { deviceId: 'mic-1', label: 'MacBook 麦克风' },
      { deviceId: 'mic-1', label: 'MacBook 麦克风' },
      { deviceId: 'mic-2', label: '' },
    ])).toEqual([
      { value: 'default', label: '系统默认麦克风' },
      { value: 'mic-1', label: 'MacBook 麦克风' },
      { value: 'mic-2', label: '麦克风 2' },
    ])
  })
})

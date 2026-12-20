import { describe, expect, test } from 'bun:test'
import type { MeetingSettings } from '../../types'
import { getMeetingAudioConstraints } from './meeting-audio-constraints'

function recordingSettings(
  updates: Partial<MeetingSettings['recording']> = {},
): MeetingSettings['recording'] {
  return {
    saveAudio: true,
    microphoneDeviceId: 'default',
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    ...updates,
  }
}

describe('会议麦克风采集参数', () => {
  test('Given 指定麦克风和音频增强开关，When 构建采集参数，Then 原样传给浏览器', () => {
    expect(getMeetingAudioConstraints(recordingSettings({
      microphoneDeviceId: 'external-mic',
      echoCancellation: false,
      noiseSuppression: true,
      autoGainControl: false,
    }))).toEqual({
      deviceId: { exact: 'external-mic' },
      channelCount: { ideal: 1 },
      echoCancellation: { ideal: false },
      noiseSuppression: { ideal: true },
      autoGainControl: { ideal: false },
    })
  })

  test('Given 使用系统默认麦克风，When 构建采集参数，Then 不锁定设备 ID', () => {
    expect(getMeetingAudioConstraints(recordingSettings())).not.toHaveProperty('deviceId')
  })
})

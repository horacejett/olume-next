import type { MeetingSettings } from '../../types'

/** 将会议录音设置转换为浏览器麦克风采集约束。 */
export function getMeetingAudioConstraints(
  settings: MeetingSettings['recording'],
): MediaTrackConstraints {
  return {
    ...(settings.microphoneDeviceId !== 'default'
      ? { deviceId: { exact: settings.microphoneDeviceId } }
      : {}),
    channelCount: { ideal: 1 },
    echoCancellation: { ideal: settings.echoCancellation },
    noiseSuppression: { ideal: settings.noiseSuppression },
    autoGainControl: { ideal: settings.autoGainControl },
  }
}

interface MicrophoneDevice {
  deviceId: string
  label: string
}

export interface MeetingMicrophoneOption {
  value: string
  label: string
}

export function buildMeetingMicrophoneOptions(
  devices: ReadonlyArray<MicrophoneDevice>,
): MeetingMicrophoneOption[] {
  const options: MeetingMicrophoneOption[] = [
    { value: 'default', label: '系统默认麦克风' },
  ]
  const seenDeviceIds = new Set(['default'])

  for (const device of devices) {
    if (!device.deviceId || seenDeviceIds.has(device.deviceId)) continue
    seenDeviceIds.add(device.deviceId)
    options.push({
      value: device.deviceId,
      label: device.label || `麦克风 ${options.length}`,
    })
  }

  return options
}

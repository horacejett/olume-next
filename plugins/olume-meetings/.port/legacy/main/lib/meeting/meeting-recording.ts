import { closeSync, createWriteStream, openSync, rmSync, statSync, writeSync } from 'node:fs'
import { once } from 'node:events'
import type { WriteStream } from 'node:fs'

const WAV_HEADER_BYTES = 44
const SAMPLE_RATE = 16_000
const CHANNEL_COUNT = 1
const BITS_PER_SAMPLE = 16

interface ActiveRecording {
  filePath: string
  stream: WriteStream
  pcmBytes: number
}

/** 生成与语音输入链路一致的 16kHz / 16bit / mono WAV 文件头。 */
export function createPcmWavHeader(pcmBytes: number): Buffer {
  const header = Buffer.alloc(WAV_HEADER_BYTES)
  const bytesPerSample = BITS_PER_SAMPLE / 8
  const byteRate = SAMPLE_RATE * CHANNEL_COUNT * bytesPerSample

  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(pcmBytes + WAV_HEADER_BYTES - 8, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(CHANNEL_COUNT, 22)
  header.writeUInt32LE(SAMPLE_RATE, 24)
  header.writeUInt32LE(byteRate, 28)
  header.writeUInt16LE(CHANNEL_COUNT * bytesPerSample, 32)
  header.writeUInt16LE(BITS_PER_SAMPLE, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(pcmBytes, 40)
  return header
}

/** 根据文件实际长度修复未正常收尾的 WAV，并返回可恢复的录音时长。 */
export function repairPcmWavFile(filePath: string): { pcmBytes: number; durationMs: number } {
  const pcmBytes = Math.max(0, statSync(filePath).size - WAV_HEADER_BYTES)
  const descriptor = openSync(filePath, 'r+')
  try {
    writeSync(descriptor, createPcmWavHeader(pcmBytes), 0, WAV_HEADER_BYTES, 0)
  } finally {
    closeSync(descriptor)
  }
  const bytesPerSecond = SAMPLE_RATE * CHANNEL_COUNT * (BITS_PER_SAMPLE / 8)
  return { pcmBytes, durationMs: Math.floor((pcmBytes / bytesPerSecond) * 1_000) }
}

/** 长会议音频直接流式落盘，避免把数小时 PCM 常驻内存。 */
export class MeetingRecordingManager {
  private readonly activeRecordings = new Map<string, ActiveRecording>()

  isActive(meetingId: string): boolean {
    return this.activeRecordings.has(meetingId)
  }

  start(meetingId: string, filePath: string): void {
    this.cancel(meetingId)
    const stream = createWriteStream(filePath, { flags: 'w' })
    stream.write(createPcmWavHeader(0))
    this.activeRecordings.set(meetingId, { filePath, stream, pcmBytes: 0 })
  }

  async write(meetingId: string, data: ArrayBuffer): Promise<void> {
    const recording = this.activeRecordings.get(meetingId)
    if (!recording || data.byteLength === 0) return
    const chunk = Buffer.from(data)
    recording.pcmBytes += chunk.length
    if (!recording.stream.write(chunk)) {
      await once(recording.stream, 'drain')
    }
  }

  async stop(meetingId: string): Promise<{ filePath: string; pcmBytes: number } | null> {
    const recording = this.activeRecordings.get(meetingId)
    if (!recording) return null
    this.activeRecordings.delete(meetingId)
    recording.stream.end()
    await once(recording.stream, 'finish')

    repairPcmWavFile(recording.filePath)
    return { filePath: recording.filePath, pcmBytes: recording.pcmBytes }
  }

  cancel(meetingId: string): void {
    const recording = this.activeRecordings.get(meetingId)
    if (!recording) return
    this.activeRecordings.delete(meetingId)
    recording.stream.destroy()
    rmSync(recording.filePath, { force: true })
  }
}

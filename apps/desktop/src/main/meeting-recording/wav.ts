export const WAV_HEADER_BYTES = 44
const SAMPLE_RATE = 16_000
const CHANNEL_COUNT = 1
const BITS_PER_SAMPLE = 16
export const PCM_BYTES_PER_SECOND = SAMPLE_RATE * CHANNEL_COUNT * (BITS_PER_SAMPLE / 8)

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

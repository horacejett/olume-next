import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPcmWavHeader, repairPcmWavFile } from './meeting-recording'

const temporaryDirectories: string[] = []

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('createPcmWavHeader', () => {
  test('为 16kHz/16bit/mono PCM 写出标准 WAV 头', () => {
    const header = createPcmWavHeader(32_000)

    expect(header.toString('ascii', 0, 4)).toBe('RIFF')
    expect(header.readUInt32LE(4)).toBe(32_036)
    expect(header.toString('ascii', 8, 12)).toBe('WAVE')
    expect(header.readUInt32LE(24)).toBe(16_000)
    expect(header.readUInt16LE(34)).toBe(16)
    expect(header.toString('ascii', 36, 40)).toBe('data')
    expect(header.readUInt32LE(40)).toBe(32_000)
  })
})

describe('repairPcmWavFile', () => {
  test('应用异常退出后按实际 PCM 长度修复 WAV 头并恢复时长', () => {
    const directory = mkdtempSync(join(tmpdir(), 'olume-meeting-wav-'))
    temporaryDirectories.push(directory)
    const path = join(directory, 'recording.wav')
    writeFileSync(path, Buffer.concat([createPcmWavHeader(0), Buffer.alloc(64_000)]))

    const recovered = repairPcmWavFile(path)
    const repaired = readFileSync(path)

    expect(recovered).toEqual({ pcmBytes: 64_000, durationMs: 2_000 })
    expect(repaired.readUInt32LE(40)).toBe(64_000)
  })
})

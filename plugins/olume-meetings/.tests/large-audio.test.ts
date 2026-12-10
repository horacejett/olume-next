import { describe, expect, it, vi } from 'vitest';
import { MeetingService } from '../service.js';
import { MAX_BYTES } from '../audio.js';
import { createPcmWavHeader, PCM_BYTES_PER_SECOND } from '../../../apps/desktop/src/main/meeting-recording/wav';
import { fixture } from './fixture';

function longFile() {
  const bytes = MAX_BYTES + 1024;
  const name = '长会议.wav';
  const header = createPcmWavHeader(bytes - 44);
  const file = new File([], name, { lastModified: 123, type: 'audio/wav' });
  Object.defineProperty(file, 'size', { value: bytes });
  const wholeFile = vi.spyOn(file, 'arrayBuffer').mockRejectedValue(new Error('Large file materialized'));
  const slices = vi.spyOn(file, 'slice').mockImplementation((start = 0, end = bytes) => {
    const block = Buffer.alloc(end - start);
    if (start < header.length) header.copy(block, 0, start);
    return new Blob([new Uint8Array(block)], { type: file.type });
  });
  return { file, slices, wholeFile, duration: (bytes - 44) / PCM_BYTES_PER_SECOND };
}

describe('大会议音频归档', () => {
  it('以有限分片导入、校验摘要、读取首尾、重复导入去重、删除', async () => {
    const f = await fixture();
    try {
      const service = new MeetingService(f.host);
      const { file, slices, wholeFile, duration } = longFile();
      const signal = new AbortController().signal;
      const { meeting } = await service.importLargeFile(file, duration, signal);
      expect(meeting).toMatchObject({ title: '长会议', bytes: file.size, ext: '.wav', state: 'ready', libraryPath: expect.stringMatching(/^meeting-audio\//) });
      expect(wholeFile).not.toHaveBeenCalled();
      expect(slices.mock.calls.every(([start = 0, end = 0]) => end - start <= 1024 * 1024)).toBe(true);
      expect(f.control.deposits).toBe(0);
      const header = await f.host.library({ op: 'read', dbPath: '', path: meeting.libraryPath, encoding: 'base64', offset: 0, length: 44 });
      expect(Buffer.from(String(header.content), 'base64').readUInt32LE(40)).toBe(file.size - 44);
      const tail = await f.host.library({ op: 'read', path: meeting.libraryPath, encoding: 'base64', offset: file.size - 12, length: 12 });
      expect(Buffer.from(String(tail.content), 'base64')).toEqual(Buffer.alloc(12));
      const repeated = await service.importLargeFile(file, duration, signal);
      expect(repeated).toMatchObject({ duplicate: true, meeting: { hash: meeting.hash, libraryPath: meeting.libraryPath } });
      const reloaded = new MeetingService(f.host);
      expect((await reloaded.list()).map((entry) => entry.hash)).toEqual([meeting.hash]);
      await reloaded.delete(meeting.hash);
      expect(await f.host.library({ op: 'stat', path: meeting.libraryPath })).toMatchObject({ ok: false });
    } finally {
      await f.close();
    }
  });

  it('旧备份的大附件与原 ID、时间和要点关联，重复导入保留新版修改', async () => {
    const f = await fixture();
    try {
      const service = new MeetingService(f.host);
      const { file, duration } = longFile();
      const signal = new AbortController().signal;
      const entry = {
        id: 'legacy-with-large-audio', title: '旧版长会议', createdAt: 1234,
        durationMs: Math.floor(duration * 1000), recordingName: 'recording.wav',
        transcript: { text: '原始会议内容', segments: [{ text: '原始会议内容', startMs: 1000, endMs: 2000, speaker: '1' }] },
        speakers: { '1': '王工' }, summary: undefined,
      };
      const restored = await service.importLargeFile(file, duration, signal, entry);
      expect(restored).toMatchObject({ duplicate: false, meeting: {
        legacyId: entry.id, createdAt: 1234, title: entry.title,
        libraryPath: expect.stringMatching(/^meeting-audio\//), bytes: file.size,
        transcription: { transcript: { text: '原始会议内容' } },
      } });
      await service.rename(restored.meeting.hash, '保留新版名字');
      await expect(service.importLargeFile(file, duration, signal, entry)).resolves.toMatchObject({
        duplicate: true, meeting: { hash: restored.meeting.hash, title: '保留新版名字' },
      });
      expect((await service.list())).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  it('取消中途导入后不保留已提交记录或转用媒体仓', async () => {
    const f = await fixture();
    try {
      const service = new MeetingService(f.host);
      const { file, duration } = longFile();
      const stop = new AbortController();
      const library = f.host.library;
      f.host.library = async (request) => {
        const response = await library(request);
        if (request.op === 'writeChunk' && request.seq === 2) stop.abort();
        return response;
      };
      await expect(service.importLargeFile(file, duration, stop.signal)).rejects.toThrow('cancelled');
      expect(await service.list()).toEqual([]);
      expect(f.control.deposits).toBe(0);
    } finally {
      await f.close();
    }
  });
});

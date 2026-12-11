import { describe, expect, it, vi } from 'vitest';
import { MeetingService } from '../service.js';
import { MAX_BYTES } from '../audio.js';
import { createPcmWavHeader, PCM_BYTES_PER_SECOND } from '../../../apps/desktop/src/main/meeting-recording/wav';
import { fixture } from './fixture';
import { asrConfig, asrFixture, fakeToken } from './asr-fixture';

// Synthetic AAC silence in an ISO-BMFF audio-only MP4. The fixture appends a sparse free box.
const audioMp4 = Buffer.from([
  'AAAAHGZ0eXBpc29tAAACAGlzb21pc28ybXA0MQAAAxttb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAAPoAAAAeAABAAABAAAA',
  'AAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAC',
  'AAACRXRyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAEAAAAAAAAAeAAAAAAAAAAAAAAAAQEAAAAAAQAAAAAAAAAAAAAAAAAA',
  'AAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAACRlZHRzAAAAHGVsc3QAAAAAAAAAAQAAAHgAAAQAAAEAAAAAAb1tZGlh',
  'AAAAIG1kaGQAAAAAAAAAAAAAAAAAAD6AAAALgFXEAAAAAAAtaGRscgAAAAAAAAAAc291bgAAAAAAAAAAAAAAAFNvdW5kSGFu',
  'ZGxlcgAAAAFobWluZgAAABBzbWhkAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAAEsc3Ri',
  'bAAAAH5zdHNkAAAAAAAAAAEAAABubXA0YQAAAAAAAAABAAAAAAAAAAAAAQAQAAAAAD6AAAAAAAA2ZXNkcwAAAAADgICAJQAB',
  'AASAgIAXQBUAAAAAAD6AAAAE7AWAgIAFFAhW5QAGgICAAQIAAAAUYnRydAAAAAAAAD6AAAAE7AAAACBzdHRzAAAAAAAAAAIA',
  'AAACAAAEAAAAAAEAAAOAAAAAHHN0c2MAAAAAAAAAAQAAAAEAAAADAAAAAQAAACBzdHN6AAAAAAAAAAAAAAADAAAAFQAAAAQA',
  'AAAEAAAAFHN0Y28AAAAAAAAAAQAAA0cAAAAac2dwZAEAAAByb2xsAAAAAgAAAAH//wAAABxzYmdwAAAAAHJvbGwAAAABAAAA',
  'AwAAAAEAAABidWR0YQAAAFptZXRhAAAAAAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAAAAAAAAAAAC1pbHN0AAAAJal0',
  'b28AAAAdZGF0YQAAAAEAAAAATGF2ZjYyLjEyLjEwMgAAAAhmcmVlAAAAJW1kYXTeAgBMYXZjNjIuMjguMTAyAAIwQA4BGCAH',
  'ARggBw==',
].join(''), 'base64');

function longFile(bytes = MAX_BYTES + 1024, ext = 'wav', mimeType = 'audio/wav') {
  const name = `长会议.${ext}`;
  const free = Buffer.alloc(8);
  free.writeUInt32BE(bytes - audioMp4.length);
  free.write('free', 4);
  const header = ext === 'mp4' ? Buffer.concat([audioMp4, free])
    : ext === 'webm' ? Buffer.from([0x1a, 0x45, 0xdf, 0xa3]) : createPcmWavHeader(bytes - 44);
  const file = new File([], name, { lastModified: 123, type: mimeType });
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

// Unit integration: plugin import/transcription -> actual Library and Host/Network handlers.
// A meeting above the removed 50 MiB gate previously never reached the configured ASR.
// Read each synthetic HTTP body incrementally to catch buffering or incomplete segments.
async function consumeBody(init: RequestInit, map = (part: Uint8Array) => part) {
  const reader = (init.body as ReadableStream<Uint8Array>).getReader();
  let bytes = 0;
  const first: Buffer[] = [];
  let headerBytes = 0;
  let last = Buffer.alloc(0);
  while (true) {
    const block = await reader.read();
    if (block.done) break;
    const chunk = map(block.value);
    bytes += block.value.byteLength;
    expect(block.value.byteLength).toBeLessThan(400_000);
    if (headerBytes < 2048) {
      const header = Buffer.from(chunk.subarray(0, 2048 - headerBytes));
      first.push(header);
      headerBytes += header.length;
    }
    last = Buffer.from(chunk.subarray(-1024));
  }
  expect(bytes).toBe(Number(new Headers(init.headers).get('content-length')));
  return { bytes, first: Buffer.concat(first), last };
}

// Integration regression: for a real MP4 audio stream, the desktop MIME lookup previously
// declared video/mp4 after Library import, which strict ASR gateways can reject.
it.each([
  { ext: 'webm', mimeType: 'audio/webm', signature: Buffer.from([0x1a, 0x45, 0xdf, 0xa3]) },
  { ext: 'mp4', mimeType: 'audio/mp4', signature: audioMp4 },
])('自建兼容服务流式接收超过 50 MiB 的 $ext，保留原字节和会议语音 MIME', async ({ ext, mimeType, signature }) => {
  const f = await asrFixture();
  try {
    const service = new MeetingService(f.host);
    const { file, duration } = longFile(51 * 1024 * 1024, ext, mimeType);
    const signal = new AbortController().signal;
    const { meeting } = await service.importLargeFile(file, duration, signal);
    f.streamFetch.mockImplementationOnce(async (_url, init) => {
      const body = await consumeBody(init);
      expect(body.bytes).toBeGreaterThan(file.size);
      expect(body.first.indexOf(signature)).toBeGreaterThan(0);
      expect(body.first.toString('utf8')).toContain('filename="recording' + '.' + ext + '"');
      expect(body.first.toString('utf8')).toContain('Content-Type: ' + mimeType);
      expect(body.last.toString('utf8')).toMatch(/--olume-meeting-[a-f0-9-]+--\r\n$/);
      return Response.json(f.asr.body);
    });
    await service.transcriptions.start(meeting.hash, asrConfig);
    await service.transcriptions.jobs.get(meeting.hash)?.done;
    expect(f.streamFetch).toHaveBeenCalledExactlyOnceWith(
      'https://asr.example.invalid/prefix/v1/audio/transcriptions',
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: `Bearer ${fakeToken}` }), redirect: 'error' }),
    );
    expect(f.fetchImpl).not.toHaveBeenCalled();
    expect(await new MeetingService(f.host).detail(meeting.hash)).toMatchObject({
      libraryPath: meeting.libraryPath, bytes: file.size, transcription: { state: 'completed' },
    });
  } finally {
    await f.close();
  }
}, 25_000);

it('官方 OpenAI 分段上传长 WAV，保留原时间轴且不把独立说话人误认成同一人', async () => {
  const f = await asrFixture();
  try {
    f.allowedHost.add('api.openai.com');
    const service = new MeetingService(f.host);
    const { file, duration } = longFile();
    const { meeting } = await service.importLargeFile(file, duration, new AbortController().signal);
    const audioBytes: number[] = [];
    f.streamFetch.mockImplementation(async (_url, init) => {
      const body = await consumeBody(init);
      const at = body.first.indexOf('RIFF');
      expect(at).toBeGreaterThan(0);
      const dataBytes = body.first.readUInt32LE(at + 40);
      expect(dataBytes + 44).toBeLessThanOrEqual(25_000_000);
      audioBytes.push(dataBytes);
      f.changes.emit('olume-meetings', { source: 'connection', ref: 'other' });
      expect(init.signal?.aborted).toBe(false);
      return Response.json(f.asr.body);
    });
    await service.transcriptions.start(meeting.hash, { ...asrConfig, endpoint: 'https://api.openai.com/v1' });
    await service.transcriptions.jobs.get(meeting.hash)?.done;
    expect(audioBytes).toHaveLength(3);
    expect(audioBytes.reduce((sum, part) => sum + part, 0)).toBe(file.size - 44);
    const offset = (index: number) => Math.round(audioBytes.slice(0, index).reduce((sum, bytes) => sum + bytes, 0) * 1000 / PCM_BYTES_PER_SECOND);
    const detail = await service.detail(meeting.hash);
    expect(detail?.transcription?.transcript.segments).toMatchObject([
      { startMs: 125, endMs: 875, speaker: '1.A' },
      { startMs: 125 + offset(1), endMs: 875 + offset(1), speaker: '2.A' },
      { startMs: 125 + offset(2), endMs: 875 + offset(2), speaker: '3.A' },
    ]);

    // A provider rejection must not overwrite the prior complete transcript, or submit more parts.
    f.streamFetch.mockClear().mockImplementationOnce(async (_url, init) => {
      await (init.body as ReadableStream).cancel();
      return new Response(null, { status: 413 });
    });
    await service.transcriptions.start(meeting.hash, { ...asrConfig, endpoint: 'https://api.openai.com/v1' });
    await service.transcriptions.jobs.get(meeting.hash)?.done;
    expect(f.streamFetch).toHaveBeenCalledTimes(1);
    expect((await service.detail(meeting.hash))?.transcription).toMatchObject({
      state: 'error', errorCode: 'AUDIO_PROVIDER_LIMIT', transcript: detail?.transcription?.transcript,
    });

    // Same hostname and declaration are insufficient: one committed settings write
    // must abort the actual fetch. A vault change without a notification is also
    // detected from the next injected header before the second request opens.
    for (const notify of [true, false]) {
      f.asr.tokenValue = fakeToken;
      f.streamFetch.mockClear().mockImplementationOnce(async (_url, init) => {
        await consumeBody(init);
        f.asr.tokenValue = 'replaced-synthetic-token';
        if (notify) f.changes.emit('olume-meetings', { source: 'connection', ref: 'asr' });
        expect(init.signal?.aborted).toBe(notify);
        return Response.json(f.asr.body);
      });
      await service.transcriptions.start(meeting.hash, { ...asrConfig, endpoint: 'https://api.openai.com/v1' });
      await service.transcriptions.jobs.get(meeting.hash)?.done;
      expect(f.streamFetch).toHaveBeenCalledTimes(1);
      expect((await service.detail(meeting.hash))?.transcription).toMatchObject({
        state: 'error', errorCode: 'CREDENTIALS_CHANGED', transcript: detail?.transcription?.transcript,
      });
    }
  } finally {
    await f.close();
  }
}, 25_000);

it('火山极速版超过官方单文件上限时流送多个独立请求，合成逐字稿完整归档', async () => {
  const f = await asrFixture();
  try {
    f.volcSecrets.set('volc_api_key', 'synthetic-key');
    const service = new MeetingService(f.host);
    const { file, duration } = longFile(100_000_044);
    const { meeting } = await service.importLargeFile(file, duration, new AbortController().signal);
    const dataSizes: number[] = [];
    const requestIds = new Set<string>();
    f.volcFetch.mockImplementation(async (_url, init) => {
      requestIds.add(String(new Headers(init.headers).get('X-Api-Request-Id')));
      // The first data chunk starts after the JSON template prefix. The WAV header
      // may span adjacent base64 chunks; the end's padding is checked by Content-Length.
      let index = 0;
      const body = await consumeBody(init, (block) => {
        if (index++ === 0 || block[0] === 34) return new Uint8Array();
        return Buffer.from(Buffer.from(block).toString('ascii'), 'base64');
      });
      expect(body.first.toString('ascii', 0, 4)).toBe('RIFF');
      const bytes = body.first.readUInt32LE(40);
      expect(bytes + 44).toBeLessThanOrEqual(100_000_000);
      dataSizes.push(bytes);
      f.changes.emit('olume-meetings', { source: 'secret', ref: 'volc_app_id' });
      expect(init.signal?.aborted).toBe(false);
      return Response.json({ result: {
        text: '合成整段', utterances: [{ text: '合成整段', start_time: 0, additions: { speaker: 1 } }],
      } }, { headers: { 'x-api-status-code': '20000000' } });
    });
    await service.transcriptions.start(meeting.hash, {
      ...asrConfig, provider: 'doubao', authMode: 'api-key', hotwords: '', diarization: true,
    });
    await service.transcriptions.jobs.get(meeting.hash)?.done;
    expect(requestIds.size).toBe(2);
    expect(dataSizes.reduce((sum, part) => sum + part, 0)).toBe(file.size - 44);
    expect((await service.detail(meeting.hash))?.transcription).toMatchObject({
      state: 'completed',
      transcript: { segments: [
        { startMs: 0, speaker: '1.1' },
        { startMs: Math.round(dataSizes[0] * 1000 / PCM_BYTES_PER_SECOND), speaker: '2.1' },
      ] },
    });

    const previous = (await service.detail(meeting.hash))?.transcription?.transcript;
    f.volcFetch.mockClear().mockImplementationOnce(async (_url, init) => {
      await (init.body as ReadableStream).cancel();
      f.volcSecrets.delete('volc_api_key');
      return Response.json({ result: { text: '当前片段' } }, { headers: { 'x-api-status-code': '20000000' } });
    });
    await service.transcriptions.start(meeting.hash, {
      ...asrConfig, provider: 'doubao', authMode: 'api-key', hotwords: '', diarization: true,
    });
    await service.transcriptions.jobs.get(meeting.hash)?.done;
    expect(f.volcFetch).toHaveBeenCalledTimes(1);
    expect((await service.detail(meeting.hash))?.transcription).toMatchObject({
      state: 'error', errorCode: 'CREDENTIALS_CHANGED', transcript: previous,
    });
  } finally {
    await f.close();
  }
}, 30_000);

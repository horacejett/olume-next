import { expect, it } from 'vitest';
import { MeetingService } from '../service.js';
import { asrConfig, asrFixture } from './asr-fixture';
import { gate, wav } from './fixture';
import {
  DOUBAO_FLASH_RESOURCE, DOUBAO_FLASH_URL,
} from '../../../apps/desktop/src/main/meeting-recording/doubao-file-transcription';

const doubao = {
  authMode: 'api-key' as const, hotwords: 'OLume，消防', diarization: true, language: 'zh-CN',
};
const fakeKey = 'synthetic-volc-api-key';
const speech = '合成火山转写结果';

it('选用火山后走本账户保险库、固定端点及真实媒体归属，保存说话人和时间轴', async () => {
  const f = await asrFixture();
  try {
    const service = new MeetingService(f.host);
    const audio = wav();
    const { meeting } = await service.importAudio({
      bytes: audio, name: 'Fire.wav', duration: 1,
    }, new AbortController().signal);
    f.volcSecrets.set('volc_api_key', fakeKey);
    const config = { ...asrConfig, provider: 'doubao' as const, ...doubao };
    await service.transcriptions.start(meeting.hash, config);
    await service.transcriptions.jobs.get(meeting.hash)?.done;
    expect(f.fetchImpl).not.toHaveBeenCalled();
    expect(f.volcFetch).toHaveBeenCalledTimes(1);
    const [url, init] = f.volcFetch.mock.calls[0];
    expect(url).toBe(DOUBAO_FLASH_URL);
    expect(init).toMatchObject({
      method: 'POST', redirect: 'error',
      headers: { 'X-Api-Key': fakeKey, 'X-Api-Resource-Id': DOUBAO_FLASH_RESOURCE, 'X-Api-Sequence': '-1' },
    });
    expect(f.volcBodies[0]).not.toContain(fakeKey);
    expect(JSON.parse(f.volcBodies[0])).toMatchObject({
      audio: { data: Buffer.from(audio).toString('base64'), format: 'wav', language: 'zh-CN' },
      request: { enable_speaker_info: true, corpus: { context: expect.stringContaining('消防') } },
    });
    expect((await service.detail(meeting.hash))?.transcription).toMatchObject({
      state: 'completed', transcriptModel: DOUBAO_FLASH_RESOURCE,
      transcript: { text: speech, segments: [{ startMs: 125, endMs: 875, speaker: '2' }] },
    });
  } finally {
    await f.close();
  }
});

it('旧火山凭据只有一半或录音不归当前插件时无出站；旧认证只送旧头', async () => {
  const f = await asrFixture();
  try {
    const service = new MeetingService(f.host);
    const { meeting } = await service.importAudio({
      bytes: wav(), name: 'Audio.wav', duration: 1,
    }, new AbortController().signal);
    const request = {
      ...doubao, kind: 'transcribe_doubao_audio', hash: meeting.hash, runId: 'legacy-1', authMode: 'legacy',
      endpoint: 'https://synthetic.invalid/unused',
    };
    f.volcSecrets.set('volc_app_id', 'old-app');
    await expect(f.audio.handle('olume-meetings', request)).resolves.toMatchObject({ ok: false, errorCode: 'AUTH_REJECTED' });
    f.volcSecrets.set('volc_access_token', 'old-token');
    await expect(f.audio.handle('olume-meetings', { ...request, runId: 'legacy-2', hash: 'e'.repeat(64) }))
      .resolves.toMatchObject({ ok: false, errorCode: 'PERMISSION_DENIED' });
    expect(f.volcFetch).not.toHaveBeenCalled();
    await expect(f.audio.handle('olume-meetings', { ...request, runId: 'legacy-3' })).resolves.toMatchObject({ ok: true });
    expect(f.volcFetch.mock.calls[0][0]).toBe(DOUBAO_FLASH_URL);
    expect(f.volcFetch.mock.calls[0][1].headers).toMatchObject({
      'X-Api-App-Key': 'old-app', 'X-Api-Access-Key': 'old-token',
    });
    expect(f.volcFetch.mock.calls[0][1].headers).not.toHaveProperty('X-Api-Key');
  } finally {
    await f.close();
  }
});

it('取消或切换账户会丢弃火山迟到响应', async () => {
  const f = await asrFixture();
  try {
    const service = new MeetingService(f.host);
    const { meeting } = await service.importAudio({
      bytes: wav(), name: 'Audio.wav', duration: 1,
    }, new AbortController().signal);
    f.volcSecrets.set('volc_api_key', fakeKey);
    const held = gate();
    const request = { ...doubao, kind: 'transcribe_doubao_audio', hash: meeting.hash, runId: 'cancel-1' };
    f.volcFetch.mockImplementationOnce(async () => {
      await held.block();
      return new Response(JSON.stringify({ result: { text: speech } }), {
        headers: { 'x-api-status-code': '20000000' },
      });
    });
    const running = f.audio.handle('olume-meetings', request);
    await held.entered;
    const cancel = f.audio.handle('olume-meetings', { kind: 'cancel_audio_transcription', runId: 'cancel-1' });
    expect(f.volcFetch.mock.calls[0][1].signal?.aborted).toBe(true);
    held.release();
    await expect(running).resolves.toMatchObject({ ok: false, errorCode: 'CANCELLED' });
    await expect(cancel).resolves.toMatchObject({ ok: true, cancelled: true });
    f.volcFetch.mockImplementationOnce(async () => {
      f.asr.owner = 'local:new-user:2';
      return new Response(JSON.stringify({ result: { text: speech } }), {
        headers: { 'x-api-status-code': '20000000' },
      });
    });
    await expect(f.audio.handle('olume-meetings', { ...request, runId: 'switch-1' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'PERMISSION_DENIED' });
  } finally {
    await f.close();
  }
});


// Unit integration: the provider supplies limits in the protocol header even when its
// HTTP status represents a valid reply. The UI must surface a limit, not a generic failure.
it.each(['45000130', '45000132'])('火山协议状态 %s 指明供应商音频限制', async (providerStatus) => {
  const f = await asrFixture();
  try {
    const service = new MeetingService(f.host);
    const { meeting } = await service.importAudio({
      bytes: wav(), name: 'Audio.wav', duration: 1,
    }, new AbortController().signal);
    f.volcSecrets.set('volc_api_key', fakeKey);
    f.volcFetch.mockImplementationOnce(async (_url, init) => {
      await new Response(init.body).arrayBuffer();
      return new Response(null, { status: 200, headers: { 'x-api-status-code': providerStatus } });
    });
    await service.transcriptions.start(meeting.hash, { ...asrConfig, ...doubao, provider: 'doubao' });
    await service.transcriptions.jobs.get(meeting.hash)?.done;
    expect((await service.detail(meeting.hash))?.transcription).toMatchObject({
      state: 'error', errorCode: 'AUDIO_PROVIDER_LIMIT',
    });
    expect(f.volcFetch).toHaveBeenCalledTimes(1);
  } finally {
    await f.close();
  }
});

import { mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPcmWavHeader } from '../node/wav.cjs';
import { testDoubao, transcribe } from '../.port/asr/src/index.js';
import type { StreamingPostInit } from '../.port/asr/src/contracts.js';

const post = vi.hoisted(() => vi.fn<(url: string, init: StreamingPostInit) => Promise<Response>>());
vi.mock('../.port/asr/src/transport.js', () => ({ post }));
let dir: string;
const endpoint = 'https://api.openai.com/v1';
function request() {
  return {
    path: join(dir, 'audio.wav'), name: '内部文件名.wav',
    config: { endpoint, model: 'whisper-1', format: 'verbose_json' as const, language: 'zh-CN' },
    secrets: { asr_api_key: JSON.stringify({ endpoint, key: 'fixture' }) },
    signal: new AbortController().signal,
  };
}
async function audio(length: number) {
  await writeFile(request().path, createPcmWavHeader(length));
  await truncate(request().path, length + 44);
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'meeting-node-'));
  await audio(32000);
  post.mockReset();
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

it('超过服务上限时以完整 WAV 分片，保留秒级识别结果在原录音上的时间点', async () => {
  await audio(25_000_000);
  const frames: number[] = [];
  post.mockImplementation(async (url, init) => {
    expect(url).toBe(endpoint + '/audio/transcriptions');
    const headers = new Headers(init.headers);
    expect(headers.get('authorization')).toBe('Bearer fixture');
    const data = Buffer.from(await new Response(init.body).arrayBuffer());
    expect(Number(headers.get('content-length'))).toBe(data.length);
    const offset = data.indexOf('RIFF');
    const prefix = data.subarray(0, offset).toString();
    expect(prefix).toContain('filename="recording.wav"');
    expect(prefix).toContain('name="language"\r\n\r\nzh\r\n');
    const bytes = data.readUInt32LE(offset + 40);
    expect(bytes + 44).toBeLessThanOrEqual(25_000_000);
    frames.push(bytes);
    return Response.json({ text: '测试', segments: [{ text: '测试', start: 0.2, end: 0.4 }] });
  });
  const transcript = await transcribe(request());
  expect(frames).toHaveLength(2);
  expect(frames[0] + frames[1]).toBe(25_000_000);
  expect(transcript.text).toBe('测试\n测试');
  expect(transcript.segments.map(item => item.startMs)).toEqual([200, Math.round(frames[0] / 32) + 200]);
});
it.each(['api-key', 'legacy'] as const)('火山 %s 接口复用上游说话人和时间轴协议，忽略自定义地址', async authMode => {
  const input = request();
  post.mockImplementation(async (url, init) => {
    expect(new URL(url).hostname).toBe('openspeech.bytedance.com');
    const headers = new Headers(init.headers);
    expect(headers.get('x-api-key')).toBe(authMode === 'legacy' ? null : 'new');
    expect(headers.get('x-api-access-key')).toBe(authMode === 'legacy' ? 'token' : null);
    const body = await new Response(init.body).json();
    expect(body.request.enable_speaker_info).toBe(true);
    expect(Buffer.from(body.audio.data, 'base64')).toHaveLength(32044);
    return Response.json({ result: { text: '开会', utterances: [
      { text: '开会', start_time: 120, end_time: 980, additions: { speaker: '1' } },
    ] } }, { headers: { 'x-api-status-code': '20000000' } });
  });
  const result = await transcribe({
    ...input, config: { ...input.config, provider: 'doubao', authMode, diarization: true },
    secrets: { volc_app_id: 'app', volc_access_token: 'token', volc_api_key: 'new' },
  });
  expect(result.segments).toEqual([{ text: '开会', speaker: '1', startMs: 120, endMs: 980 }]);
});
it('地址变更、文件软链接和已取消请求不会上传文件', async () => {
  const input = request();
  const link = join(dir, 'link.wav');
  await symlink(input.path, link);
  await expect(transcribe({ ...input, path: link })).rejects.toThrow('MEDIA_CHANGED');
  await expect(transcribe({ ...input, signal: AbortSignal.abort() })).rejects.toThrow('CANCELLED');
  input.config.endpoint += '/other';
  await expect(transcribe(input)).rejects.toThrow('CREDENTIALS_CHANGED');
  expect(post).not.toHaveBeenCalled();
});
it('长录音处理时更换凭据即中止，不使用旧密钥发送下一段', async () => {
  await audio(25_000_000);
  const input = request();
  post.mockImplementation(async (_, init) => {
    await new Response(init.body).arrayBuffer();
    input.secrets.asr_api_key = JSON.stringify({ endpoint, key: 'rotated' });
    return Response.json({ text: '测试' });
  });
  await expect(transcribe(input)).rejects.toThrow('CREDENTIALS_CHANGED');
  expect(post).toHaveBeenCalledTimes(1);
});
it.each([[401, 'AUTH_REJECTED'], [413, 'AUDIO_PROVIDER_LIMIT'], [503, 'UPSTREAM_UNAVAILABLE']] as const)(
  '服务端返回 %i 时仅回传规范错误码', async (status, message) => {
    post.mockImplementation(async (_, init) => {
      await new Response(init.body).arrayBuffer();
      return new Response('不应向用户展示的原始响应', { status });
    });
    await expect(transcribe(request())).rejects.toEqual(new Error(message));
  },
);

function configured(resourceId: 'volc.bigasr.auc' | 'volc.seedasr.auc' | 'volc.bigasr.auc_turbo') {
  const input = request();
  return { ...input, secrets: { volc_api_key: 'fixture' }, config: { ...input.config, provider: 'doubao' as const,
    resourceId, authMode: 'api-key' as const, hotwords: '不发送这条热词', diarization: true } };
}
it.each(['volc.bigasr.auc', 'volc.seedasr.auc', 'volc.bigasr.auc_turbo'] as const)(
  '火山 %s 连接验证只发送一秒静音，不读取文件，不轮询', async resource => {
    const flash = resource.endsWith('_turbo');
    post.mockImplementation(async (url, init) => {
      expect(new URL(url).pathname.endsWith(flash ? 'recognize/flash' : '/submit')).toBe(true);
      expect(new Headers(init.headers).get('x-api-resource-id')).toBe(resource);
      const body = await new Response(init.body).json();
      const wav = Buffer.from(body.audio.data, 'base64');
      expect(wav.subarray(0, 44)).toEqual(createPcmWavHeader(32000));
      expect(wav.subarray(44).equals(Buffer.alloc(32000))).toBe(true);
      expect(JSON.stringify(body)).not.toContain('不发送这条热词');
      return Response.json({}, { headers: { 'x-api-status-code': flash ? '20000003' : '20000000' } });
    });
    const {signal, secrets, config} = configured(resource);
    await testDoubao({ signal, secrets, config });
    expect(post).toHaveBeenCalledTimes(1);
  });
it('标准版提交后只轮询原请求，保留请求 ID、日志 ID 和供应商时间轴', async () => {
  const status = (code: string) => ({ headers: { 'x-api-status-code': code, 'x-tt-logid': 'sample' } });
  let id: string | null;
  post.mockImplementation(async (url, init) => {
    const headers = new Headers(init.headers);
    if (url.endsWith('/submit')) {
      id = headers.get('x-api-request-id');
      expect(id).toBeTruthy();
      await new Response(init.body).arrayBuffer();
      return Response.json({}, status('20000000'));
    }
    expect(url.endsWith('/query')).toBe(true);
    expect(init.body).toBe('{}');
    expect(headers.get('x-api-request-id')).toBe(id);
    expect(headers.get('x-tt-logid')).toBe('sample');
    expect(headers.has('x-api-sequence')).toBe(false);
    if (post.mock.calls.length === 2) return Response.json({}, status('20000002'));
    return Response.json({ result: { text: '发言', utterances: [{ text: '发言', start_time: 5, end_time: 900 }] } },
      status('20000000'));
  });
  const result = await transcribe(configured('volc.seedasr.auc'));
  expect(result.segments[0]).toMatchObject({ text: '发言', startMs: 5, endMs: 900 });
  expect(post).toHaveBeenCalledTimes(3);
}, 9000);
it('标准版等待期间取消，停止轮询并关闭文件', async () => {
  const controller = new AbortController();
  post.mockImplementation(async (_, init) => {
    await new Response(init.body).arrayBuffer();
    setTimeout(() => controller.abort(), 10);
    return Response.json({}, { headers: { 'x-api-status-code': '20000000' } });
  });
  await expect(transcribe({ ...configured('volc.bigasr.auc'), signal: controller.signal })).rejects.toThrow('CANCELLED');
  expect(post).toHaveBeenCalledTimes(1);
});

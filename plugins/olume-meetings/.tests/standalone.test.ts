import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createService } from '../node/service.cjs';
import { MeetingService } from '../service.js';
import { createPluginHost } from '../plugin-host.js';
import { fixture, wav } from './fixture';
import { asrConfig } from './asr-fixture';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const remove of cleanup.splice(0).reverse()) await remove();
});

async function isolated() {
  const f = await fixture();
  cleanup.push(f.close);
  let url = '';
  const recognize = vi.fn(async ({ path: audioPath }: { path: string }) => {
    expect(await readFile(audioPath)).toEqual(Buffer.from(wav(12)));
    return { text: '隔离验收', segments: [{startMs: 0, endMs: 2, text: '隔离验收'}] };
  });
  const create = () => createService({ temp: f.root, launch: async (target: string) => { url = target; }, recognize });
  let worker = create();
  cleanup.push(() => worker.close());
  const owner = randomUUID();
  const calls: string[] = [];
  const desktop = { library: f.host.library, send: f.host.send,
    node: { request: async ({method, params}: {method: string, params: Record<string, unknown>}) => {
      expect(Buffer.byteLength(JSON.stringify(params))).toBeLessThan(256 * 1024);
      calls.push(method);
      const result = await worker.request(method, params, {asr_api_key:'fixture'});
      expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(1024 * 1024);
      return { ok: true, result };
    } } };
  const host = createPluginHost(desktop, async () => owner);
  const service = new MeetingService(host);
  const restart = async () => {
    await worker.close();
    worker = create();
  };
  const open = async () => {
    const { id } = await service.openRecording('会话');
    const { origin, hash } = new URL(url);
    const nonce = hash.slice(1);
    let token = nonce;
    const post = (route: string, body = Buffer.alloc(0), key = token, referer = origin) =>
      fetch(origin + '/' + route, { method:'POST', headers: { Origin: referer, 'X-Meeting': key }, body });
    expect((await fetch(origin + '/recording.wav')).status).toBe(403);
    expect((await post('claim', undefined, nonce, 'https://example.invalid')).status).toBe(403);
    expect((await post('claim', undefined, randomUUID())).status).toBe(403);
    const claim = await (await post('claim')).json();
    expect(claim).toMatchObject({ id, title: '会话' });
    token = claim.token;
    expect((await post('claim', undefined, nonce)).status).toBe(403);
    expect((await post('claim')).status).toBe(403);
    expect((await post('start')).status).toBe(403);
    const stream = await post('watch');
    expect(stream.ok).toBe(true);
    expect((await post('start', Buffer.from(JSON.stringify({title:'本地测试'})))).ok).toBe(true);
    expect((await post('pcm', Buffer.alloc(3))).status).toBe(409);
    return { post, stream, id };
  };
  return { f, owner, open, recognize, calls, host, service, restart, worker };
}

describe('只用 0.0.64 通用接口的独立会议插件', () => {
  it('一次性会话拒绝跨站和重放，原版 WAV 分片跨越 stdio 限额，归档确认丢失会保留成品', async () => {
    const { service, f, open, host, worker } = await isolated();
    const { id, post } = await open();
    for (let i = 0; i < 7; i++) expect((await post('pcm', Buffer.alloc(100_000))).ok).toBe(true);
    expect((await post('stop')).ok).toBe(true);
    const capture = host.capture;
    host.capture = async (params) => params.action === 'ack' ? {ok:false} : capture(params);
    const result = await service.collectRecording(id);
    expect(result.meeting.bytes).toBe(700_044);
    host.capture = capture;
    expect((await service.collectRecording(id)).duplicate).toBe(true);
    const pathName = path.join(f.libraryRoot, result.meeting.libraryPath!);
    expect((await readFile(pathName)).readUInt32LE(40)).toBe(700_000);
    expect(await service.capture('status')).toMatchObject({state:'idle'});
    await expect(worker.request('recording', { owner: randomUUID(), action:'status' })).rejects.toThrow();
  });
  it('关页后即使重启也能修复未完成录音，只有归档提交后清理临时文件', async () => {
    const { service, open, restart, f } = await isolated();
    const { id, post, stream } = await open();
    await post('pcm', Buffer.alloc(32_000));
    await stream.body!.cancel();
    await vi.waitFor(async () => expect(await service.capture('status')).toMatchObject({state:'ready', interrupted:true}));
    await restart();
    expect(await service.capture('status')).toMatchObject({state:'ready', interrupted:true, duration:1});
    f.control.failWrite = ({op}) => op === 'writeCommit';
    await expect(service.collectRecording(id)).rejects.toThrow('storageError');
    expect(await service.capture('status')).toMatchObject({state:'ready'});
    f.control.failWrite = () => false;
    const { meeting } = await service.collectRecording(id);
    expect((await service.detail(meeting.hash))?.transcription?.errorCode).toBe('RECORDING_RECOVERED');
    expect(await service.capture('status')).toMatchObject({state:'idle'});
  });
  it('归档标识控制音频来源，密钥方法按提供方区分，转写取消会清理中转副本', async () => {
    const { service, f, calls, recognize } = await isolated();
    const { meeting } = await service.importAudio({ name: '测试.wav', bytes: wav(12), duration: 12 }, new AbortController().signal);
    vi.stubGlobal('fetch', async (url: string) => {
      expect(url).toBe('/media/' + meeting.hash + '.wav');
      return new Response(await f.readMedia(meeting.hash + '.wav'));
    });
    await service.transcriptions.start(meeting.hash, asrConfig);
    await service.transcriptions.jobs.get(meeting.hash)?.done;
    expect(calls.filter((x) => x === 'asr/append').length).toBeGreaterThan(1);
    expect(recognize).toHaveBeenCalledOnce();
    expect(calls).toContain('asr/compatible');
    expect(calls.at(-1)).toEqual('asr/forget');
    expect((await service.detail(meeting.hash))?.transcription?.transcript.text).toEqual('隔离验收');
    await service.transcriptions.start(meeting.hash, asrConfig);
    await service.transcriptions.cancel(meeting.hash);
    expect((await service.detail(meeting.hash))?.transcription).toMatchObject({
      state:'cancelled', transcript:{text:'隔离验收'},
    });
  });
  it('新会议只有成功保存有效逐字稿且用户明确关闭保留时，才释放本插件的音频副本', async () => {
    const { service, f } = await isolated();
    const source = { name:'测试.wav', bytes:wav(12), duration:12 };
    const { meeting } = await service.importAudio(source, new AbortController().signal);
    const since = Date.now() - 3000;
    let keep = true;
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === '/kv') return Response.json({
        ...asrConfig,
        recording:{ saveAudio: keep, discardSince: since },
        meetingDelivery: { autoTranscribe:true, transcription:{ providerId:'compatible' } },
      });
      return new Response(await f.readMedia(meeting.hash + '.wav'));
    });
    const signal = new AbortController().signal;
    await service.delivery.deliver(meeting.hash, '本次录音', signal);
    const current = await service.detail(meeting.hash);
    expect(current?.bytes).toBe(source.bytes.byteLength);
    expect(current?.transcription?.state).toBe('completed');
    const runId = current!.transcription!.runId;
    await service.discardTranscribedAudio(meeting.hash, 'other', since, signal);
    await service.discardTranscribedAudio(meeting.hash, runId, Date.now() + 1000, signal);
    await service.discardTranscribedAudio(meeting.hash, runId, since, AbortSignal.abort());
    expect(f.owned.has(meeting.hash)).toBe(true);
    f.control.failRelease = true;
    await service.discardTranscribedAudio(meeting.hash, runId, since, signal);
    expect((await service.detail(meeting.hash))?.bytes).toBe(source.bytes.byteLength);
    f.control.failRelease = false;
    await service.delete(meeting.hash);
    await service.importAudio(source, signal);
    keep = false;
    await service.delivery.deliver(meeting.hash, '新录音', signal);
    expect(f.owned.has(meeting.hash)).toBe(false);
    expect(await new MeetingService(service.host).detail(meeting.hash)).toMatchObject({
      bytes:0, ext:'', transcription:{ state:'completed', transcript:{ text:'隔离验收' } },
    });
    expect(source.bytes.byteLength).toBe(wav(12).byteLength);
  });

  it('火山连接测试只使用明确选择的资源和鉴权模式，不接收历史音频路径', async () => {
    const f = await fixture();
    cleanup.push(f.close);
    const testOwner = randomUUID();
    const verify = vi.fn(async () => {});
    const worker = createService({ temp:f.root, verify });
    cleanup.push(() => worker.close());
    for (const authMode of ['api-key', 'legacy']) {
      const method = authMode === 'legacy' ? 'asr/legacy' : 'asr/doubao';
      for (const resourceId of ['volc.bigasr.auc_turbo', 'volc.seedasr.auc', 'volc.bigasr.auc']) {
        const config = { provider:'doubao', authMode, resourceId };
        expect(await worker.request(method, {owner: testOwner, config, verify:true, path:'ignored'})).toEqual({ok:true});
        expect(verify).toHaveBeenLastCalledWith({ config, secrets:{}, signal:expect.any(AbortSignal) });
      }
    }
    expect(verify).toHaveBeenCalledTimes(6);
  });

  it('临时目录不能复用其他目录的符号链接', async () => {
    if (process.platform === 'win32') return;
    const temp = await mkdtemp(path.join(tmpdir(), 'meeting-link-test-'));
    cleanup.push(() => rm(temp, { recursive: true, force: true }));
    const owner = randomUUID();
    await symlink(temp, path.join(temp, 'olume-meetings-' + owner));
    await expect(createService({temp}).request('recording', {owner, action:'status'})).rejects.toThrow();
  });
});

/**
 * 会后转写候选的宿主合同探针，不是产品 ASR 实现。
 * 使用真实网络槽、合成 WAV 和 fake HTTP；域名/token 均不可用于真实服务。
 */
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GhostNetworkSlot,
  type NetworkSlotDeps,
} from '../../../apps/desktop/src/main/cindy-brain/networkSlot';
import {
  GHOST_FETCH_BODY_MAX_BYTES,
  GHOST_FETCH_MEDIA_TIMEOUT_MAX_MS,
  type GhostPipeFetchRequest,
  type InstalledGhost,
} from '../../../apps/desktop/src/shared/ghost';
import { MeetingService } from '../service.js';
import { fixture, wav } from './fixture';

const PLUGIN = 'olume-meetings';
const HOST = 'asr.example.invalid';
const TOKEN = 'invalid-synthetic-asr-token';
const AUDIO = new Uint8Array(wav());
const HASH = createHash('sha256').update(AUDIO).digest('hex');
const RESPONSE = {
  text: '合成协议返回值，不是真实识别。',
  segments: [{ start: 0.125, end: 0.875, text: '合成协议返回值，不是真实识别。' }],
};

function jsonResponse(status = 200, body: unknown = RESPONSE) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function candidateGhost(): InstalledGhost {
  return {
    manifest: {
      schemaVersion: 3,
      id: PLUGIN,
      name: '会议合同探针',
      version: '0.1.0',
      kind: 'chip',
      entry: 'main.js',
      settingsHtml: 'settings.html',
      network: {
        hosts: [],
        secrets: [],
        connections: [
          {
            key: 'asr',
            label: '合成文件转写服务',
            inject: { header: 'Authorization', format: 'Bearer {value}' },
            maxConnections: 1,
          },
        ],
      },
    },
    dir: '/synthetic/olume-meetings',
    enabled: true,
    approval: {
      state: 'approved',
      revision: '00000000-0000-4000-8000-000000000001',
    },
  };
}

function request(): GhostPipeFetchRequest {
  return {
    type: 'fetch-request',
    url: `https://${HOST}/prefix/v1/audio/transcriptions`,
    method: 'POST',
    upload: {
      hashes: [HASH],
      field: 'file',
      fields: {
        model: 'synthetic-asr',
        response_format: 'verbose_json',
        language: 'zh',
      },
    },
    timeoutMs: 30 * 60_000,
  };
}

function network(overrides: Partial<NetworkSlotDeps> = {}) {
  const fetchImpl = vi.fn<NetworkSlotDeps['fetchImpl']>(async () => jsonResponse());
  const deps: NetworkSlotDeps = {
    getGhost: () => candidateGhost(),
    readSecret: () => null,
    getLoginEmail: () => null,
    connections: {
      hostsFor: () => [HOST],
      tokenFor: () => ({
        value: TOKEN,
        header: 'Authorization',
        format: 'Bearer {value}',
      }),
    },
    fetchImpl,
    fetchPublicImpl: async () => {
      throw new Error('探针禁止公网出站');
    },
    readGhostMedia: async (id, hash) =>
      id === PLUGIN && hash === HASH ? { buffer: AUDIO, mimeType: 'audio/wav', ext: '.wav' } : null,
    takeDirDeposit: () => null,
    writeSaveDeposit: async () => null,
    saveGhostMedia: async () => {
      throw new Error('探针不下载媒体');
    },
    isSupportedMediaMime: () => false,
    ...overrides,
  };
  return { slot: new GhostNetworkSlot(deps), fetchImpl };
}

afterEach(() => vi.useRealTimers());

describe('会议文件转写候选：现有网络合同', () => {
  it('Given 已归档音频，When 重建插件服务并上传 hash，Then Host 组装 multipart、注入凭据且原音频保留', async () => {
    const f = await fixture();
    try {
      await new MeetingService(f.host).importAudio(
        { name: 'synthetic.wav', bytes: wav(), duration: 1 },
        new AbortController().signal,
      );
      const meeting = await new MeetingService(f.host).detail(HASH);
      expect(meeting?.state).toBe('ready');
      const { slot, fetchImpl } = network({
        readGhostMedia: async (id, hash) =>
          id === PLUGIN && f.owned.has(hash)
            ? {
                buffer: await f.readMedia(`${hash}.wav`),
                mimeType: 'audio/wav',
                ext: '.wav',
              }
            : null,
      });
      const result = await slot.handleFetchRequest(PLUGIN, request());
      expect(result).toMatchObject({
        ok: true,
        status: 200,
        body: JSON.stringify(RESPONSE),
      });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      const [url, init] = fetchImpl.mock.calls[0];
      expect(url).toBe(request().url);
      expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
      expect(init.headers['Content-Type']).toMatch(/^multipart\/form-data; boundary=/);
      const body = init.body instanceof Uint8Array ? new Uint8Array(init.body).buffer : init.body;
      const form = await new Response(body, {
        headers: init.headers,
      }).formData();
      const file = form.get('file');
      expect(file).toBeInstanceOf(Blob);
      if (!(file instanceof Blob)) throw new Error('缺少音频文件');
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(AUDIO);
      expect(form.get('model')).toBe('synthetic-asr');
      expect(form.get('response_format')).toBe('verbose_json');
      expect(form.get('language')).toBe('zh');
      expect(JSON.stringify(result)).not.toContain(TOKEN);
      expect(await f.readMedia(`${HASH}.wav`)).toEqual(Buffer.from(AUDIO));
      expect(f.owned.has(HASH)).toBe(true);
    } finally {
      await f.close();
    }
  });

  it('Given 其他插件的音频，When 请求上传，Then 不发 HTTP', async () => {
    const { slot, fetchImpl } = network({ readGhostMedia: async () => null });
    expect(await slot.handleFetchRequest(PLUGIN, request())).toMatchObject({
      ok: false,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('Given 用户尚未保存 token，When 请求上传，Then 不发 HTTP', async () => {
    const { slot, fetchImpl } = network({
      connections: { hostsFor: () => [HOST], tokenFor: () => null },
    });
    expect(await slot.handleFetchRequest(PLUGIN, request())).toMatchObject({
      ok: false,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('Given 未经确认的域名，When 面板请求上传，Then 不读取媒体或发 HTTP', async () => {
    const readGhostMedia = vi.fn(async () => null);
    const { slot, fetchImpl } = network({ readGhostMedia });
    const result = await slot.handleFetchRequest(PLUGIN, {
      ...request(),
      url: 'https://unapproved.example.invalid/audio/transcriptions',
    });
    expect(result).toMatchObject({ ok: false });
    expect(readGhostMedia).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('Given 当前归档插件没有 network 能力，When 直接请求转写，Then 不会因音频已寄存而自动获得联网能力', async () => {
    const ghost = candidateGhost();
    delete ghost.manifest.network;
    const { slot, fetchImpl } = network({ getGhost: () => ghost });
    expect(await slot.handleFetchRequest(PLUGIN, request())).toMatchObject({
      ok: false,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('Given 上游 HTTP 401，When 代发成功，Then ok 仍为 true，调用方必须另查 status', async () => {
    const { slot } = network({
      fetchImpl: async () => jsonResponse(401, { error: 'synthetic' }),
    });
    expect(await slot.handleFetchRequest(PLUGIN, request())).toMatchObject({
      ok: true,
      status: 401,
      body: '{"error":"synthetic"}',
    });
  });

  it('Given 豆包式内联长音频 JSON，When 超过现有文本体限制，Then 不能假定 multipart 能代替它', async () => {
    const { slot, fetchImpl } = network();
    const result = await slot.handleFetchRequest(PLUGIN, {
      type: 'fetch-request',
      url: request().url,
      method: 'POST',
      body: JSON.stringify({
        audio: { data: 'A'.repeat(GHOST_FETCH_BODY_MAX_BYTES) },
      }),
    });
    expect(result).toMatchObject({ ok: false });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('Given 30 分钟预算和插件 AbortSignal，When 插件取消，Then 当前合同忽略 signal，仅在 5 分钟 Host 超时中断', async () => {
    vi.useFakeTimers();
    let started!: (signal: AbortSignal) => void;
    const ready = new Promise<AbortSignal>((resolve) => {
      started = resolve;
    });
    const { slot } = network({
      fetchImpl: async (_url, init) => {
        started(init.signal);
        return new Promise<Response>((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new Error('合成超时')), {
            once: true,
          });
        });
      },
    });
    const caller = new AbortController();
    // signal 不属于 GhostPipeFetchRequest；直接给未知字段只用于核验“不能假装可取消”。
    const pending = slot.handleFetchRequest(PLUGIN, {
      ...request(),
      signal: caller.signal,
    });
    const hostSignal = await ready;
    caller.abort();
    expect(hostSignal.aborted).toBe(false);
    expect(slot.hasInFlightRequests(PLUGIN)).toBe(true);
    await vi.advanceTimersByTimeAsync(GHOST_FETCH_MEDIA_TIMEOUT_MAX_MS - 1);
    expect(hostSignal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(hostSignal.aborted).toBe(true);
    expect(await pending).toMatchObject({ ok: false });
    expect(slot.hasInFlightRequests(PLUGIN)).toBe(false);
  });
});

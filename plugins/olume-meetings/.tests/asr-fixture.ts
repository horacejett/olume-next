import { vi } from 'vitest';
import { fixture } from './fixture';
import { GhostAudioTranscription } from '../../../apps/desktop/src/main/cindy-brain/audioTranscription';
import {
  GhostNetworkSlot,
  type NetworkSlotDeps,
} from '../../../apps/desktop/src/main/cindy-brain/networkSlot';
import {
  transcribeMeetingFileWithDoubao, type DoubaoSecretKey,
} from '../../../apps/desktop/src/main/meeting-recording/doubao-file-transcription';
import packageManifest from '../ghost.json';
import type { InstalledGhost } from '../../../apps/desktop/src/shared/ghost';

export const asrConfig = {
  endpoint: 'https://asr.example.invalid/prefix/v1',
  model: 'synthetic-asr',
  format: 'verbose_json' as const,
  language: 'zh',
};
export const fakeToken = 'invalid-synthetic-asr-token';
export async function asrFixture() {
  const f = await fixture();
  const ghost: InstalledGhost = {
    manifest: {
      schemaVersion: 3,
      id: 'olume-meetings',
      name: '会议',
      version: '0.1.1',
      kind: 'chip',
      entry: 'main.js',
      cindy: { media: ['deposit'] },
      network: {
        hosts: packageManifest.network.hosts,
        secrets: packageManifest.network.secrets,
        connections: [
          {
            key: 'asr',
            label: '合成服务',
            inject: { header: 'Authorization', format: 'Bearer {value}' },
          },
          {
            key: 'other',
            label: '其他连接',
            inject: { header: 'Authorization', format: 'Bearer {value}' },
          },
        ],
      },
    },
    dir: f.root,
    enabled: true,
    approval: { state: 'approved', revision: '00000000-0000-4000-8000-000000000001' },
  };
  const control = {
    hold: false,
    late: false,
    status: 200,
    body: {
      text: '合成转写结果',
      segments: [{ start: 0.125, end: 0.875, text: '合成转写结果', speaker: 'A' }],
    } as unknown,
    token: true,
    mime: 'audio/wav',
    ext: '.wav',
    aborted: 0,
    owner: 'local:synthetic:1',
    boundary: false,
  };
  let finish: (() => void) | undefined;
  const fetchImpl = vi.fn<NetworkSlotDeps['fetchImpl']>(async (_url, init) => {
    if (control.hold)
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          control.aborted++;
          if (!control.late) reject(new Error('合成请求已取消'));
        };
        init.signal.addEventListener('abort', abort, { once: true });
        finish = () => {
          init.signal.removeEventListener('abort', abort);
          resolve();
        };
        if (init.signal.aborted) abort();
      });
    return new Response(JSON.stringify(control.body), {
      status: control.status,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  const network = new GhostNetworkSlot({
    getGhost: () => ghost,
    readSecret: () => null,
    getLoginEmail: () => null,
    connections: {
      hostsFor: (_id, key) => (key === 'asr' ? ['asr.example.invalid'] : ['other.example.invalid']),
      tokenFor: (_id, host, key) =>
        control.token && key === 'asr' && host === 'asr.example.invalid'
          ? { value: fakeToken, header: 'Authorization', format: 'Bearer {value}' }
          : null,
    },
    fetchImpl,
    fetchPublicImpl: async () => {
      throw new Error('禁止公网出站');
    },
    readGhostMedia: async (id, hash) =>
      id === 'olume-meetings' && f.owned.has(hash)
        ? { buffer: await f.readMedia(hash + control.ext), mimeType: control.mime, ext: control.ext }
        : null,
    takeDirDeposit: () => null,
    writeSaveDeposit: async () => null,
    saveGhostMedia: async () => {
      throw new Error('不下载媒体');
    },
    isSupportedMediaMime: () => false,
  });
  const volcSecrets = new Map<DoubaoSecretKey, string>();
  const volcFetch = vi.fn(async (_url: string, _init: RequestInit): Promise<Response> =>
    new Response(JSON.stringify({ result: {
      text: '合成火山转写结果',
      utterances: [{ text: '合成火山转写结果', start_time: 125, end_time: 875, additions: { speaker: 2 } }],
    }}), { headers: { 'x-api-status-code': '20000000' } }));
  const audio = new GhostAudioTranscription({
    getGhost: () => ghost,
    doubao: (id, hash, options, signal, isCurrent) => transcribeMeetingFileWithDoubao({
      readSecret: (key) => volcSecrets.get(key) ?? null,
      readMedia: async (mediaHash) => id === 'olume-meetings' && f.owned.has(mediaHash)
        ? { buffer: await f.readMedia(mediaHash + control.ext), mimeType: control.mime } : null,
      fetch: volcFetch,
    }, hash, options, signal, isCurrent),
    getOwnerScopeKey: () => control.owner,
    isOwnerBoundaryPending: () => control.boundary,
    fetch: (id, request, signal, connectionKey) =>
      network.handleFetchRequest(id, request, { signal, connectionKey }),
  });
  const archivedSend = f.host.send;
  f.host.send = async (request) =>
    request.kind === 'transcribe_audio' || request.kind === 'transcribe_doubao_audio' || request.kind === 'cancel_audio_transcription'
      ? ((await audio.handle('olume-meetings', request)) as unknown as Record<string, unknown>)
      : archivedSend(request);
  return {
    ...f,
    ghost,
    audio,
    network,
    asr: control,
    fetchImpl,
    volcSecrets,
    volcFetch,
    release: () => finish?.(),
    close: async () => {
      audio.abort();
      finish?.();
      await f.close();
    },
  };
}

import { vi } from 'vitest';
import { extname } from 'node:path';
import { fixture } from './fixture';
import { GhostAudioTranscription, type AudioTranscriptionDeps } from '../../../apps/desktop/src/main/cindy-brain/audioTranscription';
import { GhostSetupChangeBus } from '../../../apps/desktop/src/main/cindy-brain/ghostSetupChangeBus';
import {
  GhostNetworkSlot,
  type NetworkSlotDeps,
} from '../../../apps/desktop/src/main/cindy-brain/networkSlot';
import {
  transcribeMeetingFileWithDoubao, type DoubaoSecretKey,
} from '../../../apps/desktop/src/main/meeting-recording/doubao-file-transcription';
import {
  meetingMultipartUpload, openLibraryMeetingAudioFile, openMeetingAudioFile,
} from '../../../apps/desktop/src/main/meeting-recording/audio-file-source';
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
  const changes = new GhostSetupChangeBus();
  const ghost: InstalledGhost = {
    manifest: {
      schemaVersion: 3,
      id: 'olume-meetings',
      name: '会议',
      version: '0.1.1',
      kind: 'chip',
      entry: 'main.js',
      cindy: { media: ['deposit'] },
      library: true,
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
  const allowedHost = new Set(['asr.example.invalid']);
  const control = {
    hold: false,
    late: false,
    status: 200,
    body: {
      text: '合成转写结果',
      segments: [{ start: 0.125, end: 0.875, text: '合成转写结果', speaker: 'A' }],
    } as unknown,
    token: true,
    tokenValue: fakeToken,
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
      hostsFor: (_id, key) => (key === 'asr' ? [...allowedHost] : ['other.example.invalid']),
      tokenFor: (_id, host, key) =>
        control.token && key === 'asr' && allowedHost.has(host)
          ? { value: control.tokenValue, header: 'Authorization', format: 'Bearer {value}' }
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
  const volcBodies: string[] = [];
  const volcFetch = vi.fn(async (_url: string, init: RequestInit): Promise<Response> => {
    volcBodies.push(await new Response(init.body).text());
    return new Response(JSON.stringify({ result: {
      text: '合成火山转写结果',
      utterances: [{ text: '合成火山转写结果', start_time: 125, end_time: 875, additions: { speaker: 2 } }],
    }}), { headers: { 'x-api-status-code': '20000000' } });
  });
  const streamFetch = vi.fn(async (_url: string, init: RequestInit): Promise<Response> => {
    await new Response(init.body).arrayBuffer();
    return new Response(JSON.stringify(control.body), { status: control.status });
  });
  const openMeetingAudio: NonNullable<AudioTranscriptionDeps['openMeetingAudio']> = async (id, hash, signal, current, libraryPath) => {
    if (id !== 'olume-meetings') return null;
    if (libraryPath !== undefined) {
      return openLibraryMeetingAudioFile(
        libraryPath, (relativePath) => f.slot.resolvePanelFilePath(id, relativePath), current, signal,
      );
    }
    if (!f.owned.has(hash)) return null;
    const filename = f.mediaPath(hash + control.ext);
    return openMeetingAudioFile(filename, control.mime, extname(filename), current, signal);
  };
  const audio = new GhostAudioTranscription({
    getGhost: () => ghost,
    openMeetingAudio,
    subscribeSetupChange: (id, listener) => changes.subscribe(id, listener),
    fetchMeetingAudio: (id, request, connectionKey, part, fields, timeoutMs, signal, validateHeaders) =>
      network.handleFetchRequest(id, request, {
        signal, connectionKey, meetingUpload: meetingMultipartUpload(part, fields, timeoutMs, streamFetch, validateHeaders),
      }),
    doubao: (id, hash, options, signal, isCurrent, libraryPath) => transcribeMeetingFileWithDoubao({
      readSecret: (key) => volcSecrets.get(key) ?? null,
      openMedia: () => openMeetingAudio(id, hash, signal, isCurrent, libraryPath),
      fetch: volcFetch,
    }, options, signal, isCurrent),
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
    changes,
    audio,
    network,
    asr: control,
    fetchImpl,
    volcSecrets,
    volcFetch,
    volcBodies,
    streamFetch,
    allowedHost,
    release: () => finish?.(),
    close: async () => {
      audio.abort();
      finish?.();
      await f.close();
    },
  };
}

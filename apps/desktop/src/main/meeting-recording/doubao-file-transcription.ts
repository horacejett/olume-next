import { randomUUID } from 'node:crypto';
import type { GhostAudioTranscript } from '../../shared/ghost.js';
import {
  buildDoubaoFileTranscriptionRequest,
  isDoubaoFileTranscriptionSuccess,
  parseDoubaoFileTranscriptionResponse,
} from './doubao-file-transcription-wire.js';

export const DOUBAO_FLASH_URL = 'https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash';
export const DOUBAO_FLASH_RESOURCE = 'volc.bigasr.auc_turbo';
export const DOUBAO_FLASH_TIMEOUT_MS = 30 * 60_000;
export const DOUBAO_SECRET_KEYS = ['volc_api_key', 'volc_app_id', 'volc_access_token'] as const;
export type DoubaoSecretKey = (typeof DOUBAO_SECRET_KEYS)[number];
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_RESULT_BYTES = 2 * 1024 * 1024;
const FORMATS: Readonly<Record<string, string>> = {
  'audio/wav': 'wav',
  'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg',
};

export interface DoubaoFileOptions {
  authMode: 'api-key' | 'legacy';
  language: string;
  hotwords: string;
  diarization: boolean;
}

export interface DoubaoFileDependencies {
  readSecret(key: DoubaoSecretKey): string | null;
  readMedia(hash: string): Promise<{ buffer: Buffer; mimeType: string } | null>;
  fetch(url: string, init: RequestInit): Promise<Response>;
}

export type DoubaoFileResult =
  | { ok: true; transcript: GhostAudioTranscript }
  | { ok: false; errorCode: 'AUTH_REJECTED' | 'AUDIO_FORMAT' | 'AUDIO_TOO_LARGE' |
      'PERMISSION_DENIED' | 'RESPONSE_INVALID' | 'UPSTREAM_UNAVAILABLE' };

export function doubaoFileOptions(input: Record<string, unknown>): DoubaoFileOptions | null {
  const { authMode, language, hotwords, diarization } = input;
  if ((authMode !== 'api-key' && authMode !== 'legacy')
    || typeof language !== 'string' || !/^[a-zA-Z-]{0,32}$/.test(language)
    || typeof hotwords !== 'string' || hotwords.length > 4000
    || typeof diarization !== 'boolean') return null;
  return { authMode, language, hotwords, diarization };
}

export function readDoubaoCredential(value: string | null): string | undefined {
  const clean = value?.trim();
  return clean && /^[!-~]{1,1024}$/.test(clean) ? clean : undefined;
}

async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('RESPONSE_INVALID');
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const item = await reader.read();
      if (item.done) break;
      bytes += item.value.byteLength;
      if (bytes > MAX_RESULT_BYTES) throw new Error('RESPONSE_INVALID');
      chunks.push(item.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/**
 * Reuses legacy OLUME's request/utterance format. No URL input, redirect, cloud
 * relay, inferred credentials or fallback to the desktop voice service.
 */
export async function transcribeMeetingFileWithDoubao(
  deps: DoubaoFileDependencies,
  hash: string,
  options: DoubaoFileOptions,
  signal: AbortSignal,
  isCurrent: () => boolean,
): Promise<DoubaoFileResult> {
  if (!isCurrent()) return { ok: false, errorCode: 'PERMISSION_DENIED' };
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Api-Resource-Id': DOUBAO_FLASH_RESOURCE,
    'X-Api-Request-Id': randomUUID(),
    'X-Api-Sequence': '-1',
  };
  let userId = headers['X-Api-Request-Id'];
  if (options.authMode === 'legacy') {
    const appId = readDoubaoCredential(deps.readSecret('volc_app_id'));
    const token = readDoubaoCredential(deps.readSecret('volc_access_token'));
    if (!appId || !token) return { ok: false, errorCode: 'AUTH_REJECTED' };
    headers['X-Api-App-Key'] = appId;
    headers['X-Api-Access-Key'] = token;
    userId = appId;
  } else {
    const apiKey = readDoubaoCredential(deps.readSecret('volc_api_key'));
    if (!apiKey) return { ok: false, errorCode: 'AUTH_REJECTED' };
    headers['X-Api-Key'] = apiKey;
  }
  const media = await deps.readMedia(hash);
  if (!isCurrent()) return { ok: false, errorCode: 'PERMISSION_DENIED' };
  signal.throwIfAborted();
  if (!media) return { ok: false, errorCode: 'PERMISSION_DENIED' };
  if (media.buffer.length > MAX_FILE_BYTES) return { ok: false, errorCode: 'AUDIO_TOO_LARGE' };
  const audioFormat = FORMATS[media.mimeType];
  if (!audioFormat || !media.buffer.length) return { ok: false, errorCode: 'AUDIO_FORMAT' };
  const body = buildDoubaoFileTranscriptionRequest({
    userId, audioBase64: media.buffer.toString('base64'), audioFormat, language: options.language,
    customHotwords: options.hotwords, diarization: options.diarization,
  });
  const response = await deps.fetch(DOUBAO_FLASH_URL, {
    method: 'POST', headers, body: JSON.stringify(body), signal, redirect: 'error',
  });
  if (!isCurrent() || signal.aborted) {
    void response.body?.cancel().catch(() => {});
    signal.throwIfAborted();
    return { ok: false, errorCode: 'PERMISSION_DENIED' };
  }
  const status = response.headers.get('x-api-status-code');
  if (!response.ok || !isDoubaoFileTranscriptionSuccess(status, true)) {
    void response.body?.cancel().catch(() => {});
    return {
      ok: false,
      errorCode: response.status === 401 || response.status === 403 ? 'AUTH_REJECTED' : 'UPSTREAM_UNAVAILABLE',
    };
  }
  if (status === '20000003') {
    void response.body?.cancel().catch(() => {});
    return { ok: true, transcript: { text: '', segments: [] } };
  }
  try {
    const data = await readJson(response, signal);
    if (!data || typeof data !== 'object' || !('result' in data) || !data.result || typeof data.result !== 'object')
      return { ok: false, errorCode: 'RESPONSE_INVALID' };
    const transcript = parseDoubaoFileTranscriptionResponse(data);
    if (transcript.text.length > 200_000 || transcript.segments.length > 10_000
      || transcript.segments.some((segment) => !Number.isSafeInteger(segment.startMs)
        || (segment.endMs !== undefined && (!Number.isSafeInteger(segment.endMs) || segment.endMs < segment.startMs)))) {
      return { ok: false, errorCode: 'RESPONSE_INVALID' };
    }
    return { ok: true, transcript };
  } catch {
    signal.throwIfAborted();
    return { ok: false, errorCode: 'RESPONSE_INVALID' };
  }
}

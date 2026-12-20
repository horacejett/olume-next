import { setTimeout as wait } from 'node:timers/promises';
import { MEETING_DOUBAO_RESOURCES, type MeetingDoubaoResourceId } from '../../legacy/types/meeting.js';
import { randomUUID } from 'node:crypto';
import type { StreamingPostInit } from './contracts.js';
import type { GhostAudioTranscript } from './contracts.js';
import {
  buildDoubaoFileTranscriptionRequest,
  isDoubaoFileTranscriptionPending, isDoubaoFileTranscriptionSuccess,
  parseDoubaoFileTranscriptionResponse,
} from './doubao-file-transcription-wire.js';
import {
  accumulateAudioTranscript, meetingAudioParts, streamingBody,
  type AudioMediaSource, type AudioRequestPart,
} from './audio-file-source.js';

// 标准版接口、轮询与静音鉴权取自旧版 02ff675e08 的 doubao-file-transcription-service.ts。
const DOUBAO_API_BASE_URL = 'https://openspeech.bytedance.com/api/v3/auc/bigmodel'
const DOUBAO_SUBMIT_URL = `${DOUBAO_API_BASE_URL}/submit`
const DOUBAO_QUERY_URL = `${DOUBAO_API_BASE_URL}/query`
const DOUBAO_STANDARD_TIMEOUT_MS = 3 * 60 * 60_000
const DOUBAO_POLL_INTERVAL_MS = 2_000

export const DOUBAO_FLASH_URL = 'https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash';
export const DOUBAO_FLASH_RESOURCE = 'volc.bigasr.auc_turbo';
export const DOUBAO_FLASH_TIMEOUT_MS = 30 * 60_000;
export const DOUBAO_SECRET_KEYS = ['volc_api_key', 'volc_app_id', 'volc_access_token'] as const;
export type DoubaoSecretKey = (typeof DOUBAO_SECRET_KEYS)[number];
// 官方极速版单次文件合同。归档大小独立；超限 PCM 在本机切片。
const FLASH_REQUEST_LIMIT = { bytes: 100_000_000, durationMs: 2 * 60 * 60_000 };
const MAX_RESULT_BYTES = 2 * 1024 * 1024;
const FORMATS: Readonly<Record<string, string>> = {
  'audio/wav': 'wav',
  'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg',
};

export interface DoubaoFileOptions {
  resourceId: MeetingDoubaoResourceId;
  authMode: 'api-key' | 'legacy';
  language: string;
  hotwords: string;
  diarization: boolean;
}

export interface DoubaoFileDependencies {
  readSecret(key: DoubaoSecretKey): string | null;
  openMedia(): Promise<AudioMediaSource | null>;
  fetch(url: string, init: StreamingPostInit): Promise<Response>;
}

export type DoubaoFileResult =
  | { ok: true; transcript: GhostAudioTranscript }
  | { ok: false; errorCode: 'AUTH_REJECTED' | 'AUDIO_FORMAT' | 'AUDIO_PROVIDER_LIMIT' | 'TIMEOUT' |
      'PERMISSION_DENIED' | 'RESPONSE_INVALID' | 'UPSTREAM_UNAVAILABLE' | 'CREDENTIALS_CHANGED' };

export function doubaoFileOptions(input: Record<string, unknown>): DoubaoFileOptions | null {
  const { authMode, language, hotwords, diarization } = input;
  if ((authMode !== 'api-key' && authMode !== 'legacy')
    || typeof language !== 'string' || !/^[a-zA-Z-]{0,32}$/.test(language)
    || typeof hotwords !== 'string' || hotwords.length > 4000
    || typeof diarization !== 'boolean') return null;
  const resource = MEETING_DOUBAO_RESOURCES.find(item => item.id === (input.resourceId ?? DOUBAO_FLASH_RESOURCE));
  return resource ? { authMode, language, hotwords, diarization, resourceId: resource.id } : null;
}

export function doubaoSecretKeys(options: DoubaoFileOptions): readonly DoubaoSecretKey[] {
  return options.authMode === 'legacy' ? ['volc_app_id', 'volc_access_token'] : ['volc_api_key'];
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
  options: DoubaoFileOptions,
  signal: AbortSignal,
  isCurrent: () => boolean,
  verificationOnly = false,
): Promise<DoubaoFileResult> {
  if (!isCurrent()) return { ok: false, errorCode: 'PERMISSION_DENIED' };
  const credentialKeys = doubaoSecretKeys(options);
  const [first, second] = credentialKeys.map((key) => readDoubaoCredential(deps.readSecret(key)));
  if (!first || (options.authMode === 'legacy' && !second)) return { ok: false, errorCode: 'AUTH_REJECTED' };
  const usesSameCredentials = () => credentialKeys.every(
    (key, index) => readDoubaoCredential(deps.readSecret(key)) === (index === 0 ? first : second),
  );
  const flash = options.resourceId === DOUBAO_FLASH_RESOURCE;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Api-Resource-Id': options.resourceId,
    ...(options.authMode === 'legacy'
      ? { 'X-Api-App-Key': first, 'X-Api-Access-Key': second! }
      : { 'X-Api-Key': first }),
  };
  const userId = options.authMode === 'legacy' ? first : randomUUID();
  const media = await deps.openMedia();
  if (!media) return { ok: false, errorCode: 'PERMISSION_DENIED' };
  try {
    if (!isCurrent()) return { ok: false, errorCode: 'PERMISSION_DENIED' };
    signal.throwIfAborted();
    const audioFormat = FORMATS[media.mimeType];
    if (!audioFormat || !media.bytes) return { ok: false, errorCode: 'AUDIO_FORMAT' };
    const template = buildDoubaoFileTranscriptionRequest({
      userId, audioBase64: '', audioFormat, language: options.language,
      customHotwords: options.hotwords, diarization: options.diarization,
    });
    const transcript: GhostAudioTranscript = { text: '', segments: [] };
    const limits = flash ? FLASH_REQUEST_LIMIT : { bytes: 100 * 1024 * 1024 };
    for await (const part of meetingAudioParts(media, limits, signal)) {
      if (!isCurrent()) return { ok: false, errorCode: 'PERMISSION_DENIED' };
      if (!usesSameCredentials()) return { ok: false, errorCode: 'CREDENTIALS_CHANGED' };
      const timeout = AbortSignal.timeout(flash ? DOUBAO_FLASH_TIMEOUT_MS : DOUBAO_STANDARD_TIMEOUT_MS);
      const partSignal = AbortSignal.any([signal, timeout]);
      try {
        const requestHeaders = { ...headers, 'X-Api-Request-Id': randomUUID() };
        const response = await deps.fetch(flash ? DOUBAO_FLASH_URL : DOUBAO_SUBMIT_URL, doubaoStreamingRequest(
          part, template, { ...requestHeaders, 'X-Api-Sequence': '-1' }, partSignal,
        ));
        const result = flash
          ? await readDoubaoResult(response, partSignal, isCurrent)
          : await pollDoubao(deps, response, requestHeaders, partSignal, isCurrent, usesSameCredentials, verificationOnly);
        if (!result.ok) return result;
        if (!usesSameCredentials()) return { ok: false, errorCode: 'CREDENTIALS_CHANGED' };
        accumulateAudioTranscript(transcript, result.transcript, part);
      } catch (error) {
        if (timeout.aborted && !signal.aborted) return { ok: false, errorCode: 'TIMEOUT' };
        throw error;
      }
    }
    return { ok: true, transcript };
  } finally {
    await media.close();
  }
}

// 沿用旧版 submit → query。每次轮询都重新确认会话和凭据，查询不重复发送录音。
async function pollDoubao(
  deps: DoubaoFileDependencies, submitted: Response, headers: Record<string, string>, signal: AbortSignal,
  isCurrent: () => boolean, usesSameCredentials: () => boolean, verificationOnly: boolean,
): Promise<DoubaoFileResult> {
  const status = submitted.headers.get('x-api-status-code');
  if (!submitted.ok || status !== '20000000') {
    if (status === '20000003') return { ok: false, errorCode: 'UPSTREAM_UNAVAILABLE' };
    return readDoubaoResult(submitted, signal, isCurrent);
  }
  await submitted.body?.cancel();
  if (verificationOnly) return { ok: true, transcript: { text: '', segments: [] } };
  const submitLogId = submitted.headers.get('x-tt-logid');
  const queryHeaders = submitLogId ? { ...headers, 'X-Tt-Logid': submitLogId } : headers;
  while (true) {
    await wait(DOUBAO_POLL_INTERVAL_MS, undefined, { signal });
    if (!isCurrent()) return { ok: false, errorCode: 'PERMISSION_DENIED' };
    if (!usesSameCredentials()) return { ok: false, errorCode: 'CREDENTIALS_CHANGED' };
    const result = await deps.fetch(DOUBAO_QUERY_URL, {
      method: 'POST', signal, redirect: 'error', duplex: 'half', headers: queryHeaders, body: '{}',
    });
    if (!result.ok || !isDoubaoFileTranscriptionPending(result.headers.get('x-api-status-code')))
      return readDoubaoResult(result, signal, isCurrent);
    await result.body?.cancel();
  }
}

function doubaoStreamingRequest(
  part: AudioRequestPart,
  template: ReturnType<typeof buildDoubaoFileTranscriptionRequest>,
  headers: Record<string, string>,
  signal: AbortSignal,
): StreamingPostInit {
  const json = JSON.stringify(template);
  const insertAt = json.indexOf('"data":""') + '"data":"'.length;
  const prefix = Buffer.from(json.slice(0, insertAt));
  const suffix = Buffer.from(json.slice(insertAt));
  return {
    method: 'POST', signal, redirect: 'error', duplex: 'half',
    headers: {
      ...headers, 'Content-Length': String(prefix.length + Math.ceil(part.bytes / 3) * 4 + suffix.length),
    },
    body: streamingBody((async function* () {
      yield prefix;
      let carry = Buffer.alloc(0);
      for await (const block of part.stream(signal)) {
        const combined = carry.length ? Buffer.concat([carry, block]) : block;
        const end = combined.length - combined.length % 3;
        if (end) yield Buffer.from(combined.subarray(0, end).toString('base64'));
        carry = Buffer.from(combined.subarray(end));
      }
      if (carry.length) yield Buffer.from(carry.toString('base64'));
      yield suffix;
    })()),
  };
}

async function readDoubaoResult(
  response: Response, signal: AbortSignal, isCurrent: () => boolean,
): Promise<DoubaoFileResult> {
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
      errorCode: response.status === 413 || status === '45000130' || status === '45000132' ? 'AUDIO_PROVIDER_LIMIT'
        : response.status === 401 || response.status === 403 ? 'AUTH_REJECTED' : 'UPSTREAM_UNAVAILABLE',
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

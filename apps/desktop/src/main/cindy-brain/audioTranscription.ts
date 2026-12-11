import { createHmac, randomBytes } from 'node:crypto';
import {
  ghostInstallApprovalToken,
  type GhostAudioTranscript,
  type GhostPipeFetchRequest,
  type GhostPipeFetchResult,
  type GhostPipeModelResult,
  type InstalledGhost,
} from '../../shared/ghost.js';
import {
  doubaoFileOptions, doubaoSecretKeys, DOUBAO_FLASH_RESOURCE,
  type DoubaoFileOptions, type DoubaoFileResult,
} from '../meeting-recording/doubao-file-transcription.js';
import {
  accumulateAudioTranscript, MEETING_LIBRARY_AUDIO_PATH, MeetingAudioFileError, meetingAudioParts,
  type AudioMediaSource, type AudioRequestPart,
} from '../meeting-recording/audio-file-source.js';

import type { GhostSetupChangeListener } from './ghostSetupChangeBus.js';

const OPENAI_UPLOAD_BYTES = 25_000_000;

export const AUDIO_TRANSCRIPTION_TIMEOUT_MS = 300_000;
const MAX_RESULT_CHARS = 1_000_000;
const MAX_RETAINED_RUNS = 64;
const RESULT_TTL_MS = 15 * 60_000;

export interface AudioTranscriptionDeps {
  getGhost(id: string): InstalledGhost | null;
  getOwnerScopeKey(): string;
  isOwnerBoundaryPending(): boolean;
  subscribeSetupChange?(ghostId: string, listener: GhostSetupChangeListener): () => void;
  /** 仅 Host 内部可传入 signal；复用受控上传、凭据注入和现有归属检查。 */
  doubao?(
    ghostId: string, hash: string, options: DoubaoFileOptions, signal: AbortSignal, isCurrent: () => boolean,
    libraryPath?: string,
  ): Promise<DoubaoFileResult>;
  fetch?(
    ghostId: string,
    request: GhostPipeFetchRequest,
    signal: AbortSignal,
    connectionKey: string,
  ): Promise<GhostPipeFetchResult>;
  openMeetingAudio?(
    ghostId: string, hash: string, signal: AbortSignal, isCurrent: () => boolean, libraryPath?: string,
  ): Promise<AudioMediaSource | null>;
  fetchMeetingAudio?(
    ghostId: string, request: GhostPipeFetchRequest, connectionKey: string, part: AudioRequestPart,
    fields: Record<string, string>, timeoutMs: number, signal: AbortSignal,
    validateHeaders: (headers: Readonly<Record<string, string>>) => void,
  ): Promise<GhostPipeFetchResult>;
}

interface AudioRun {
  ghostId: string;
  signature: string;
  controller: AbortController;
  promise: Promise<GhostPipeModelResult>;
  finishedAt?: number;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function failure(errorCode: string): GhostPipeModelResult {
  // 不把供应商原响应、URL 或凭证相关异常带回插件或日志。
  return { ok: false, errorCode, message: `音频转写未完成：${errorCode}` };
}

/** 改造旧 OLume 的真实分段解析；没有分段时只保留全文，绝不按时长估算时间轴。 */
export function parseAudioTranscript(body: string): GhostAudioTranscript {
  if (body.length > MAX_RESULT_CHARS) throw new Error('RESPONSE_INVALID');
  const data = record(JSON.parse(body));
  if (!data || data.error || typeof data.text !== 'string') throw new Error('RESPONSE_INVALID');
  if (data.segments !== undefined && !Array.isArray(data.segments))
    throw new Error('RESPONSE_INVALID');
  const values: unknown[] = Array.isArray(data.segments) ? data.segments : [];
  if (values.length > 10_000 || data.text.length > 200_000) throw new Error('RESPONSE_INVALID');
  const segments: GhostAudioTranscript['segments'] = [];
  for (const value of values) {
    const segment = record(value);
    if (
      !segment ||
      typeof segment.text !== 'string' ||
      typeof segment.start !== 'number' ||
      !Number.isFinite(segment.start) ||
      segment.start < 0 ||
      (segment.end !== undefined &&
        (typeof segment.end !== 'number' ||
          !Number.isFinite(segment.end) ||
          segment.end < segment.start))
    )
      throw new Error('RESPONSE_INVALID');
    const text = segment.text.trim();
    if (!text) continue;
    const startMs = Math.round(segment.start * 1000);
    const endMs = typeof segment.end === 'number' ? Math.round(segment.end * 1000) : undefined;
    if (!Number.isSafeInteger(startMs) || (endMs !== undefined && !Number.isSafeInteger(endMs)))
      throw new Error('RESPONSE_INVALID');
    segments.push({
      text,
      startMs,
      ...(endMs !== undefined ? { endMs } : {}),
      ...(typeof segment.speaker === 'string' && segment.speaker.trim()
        ? { speaker: segment.speaker.trim().slice(0, 80) }
        : {}),
    });
  }
  return { text: data.text.trim(), segments };
}

/** 沿用旧版端点后缀归一化；只接受用户明确配置的 HTTPS 地址。 */
function endpoint(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('INVALID_PARAMS');
  const url = new URL(value.trim());
  if (
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error('INVALID_PARAMS');
  const base = url.href.replace(/\/+$/, '');
  return /\/audio\/transcriptions$/i.test(base)
    ? base
    : `${base.replace(/\/(?:chat\/completions|responses)$/i, '')}/audio/transcriptions`;
}

function transcriptFromResponse(response: GhostPipeFetchResult): GhostAudioTranscript {
  if (!response.ok) throw new Error('TRANSPORT_ERROR');
  if (response.status === 401 || response.status === 403) throw new Error('AUTH_REJECTED');
  if (response.status === 413) throw new MeetingAudioFileError('AUDIO_PROVIDER_LIMIT');
  if (response.status < 200 || response.status >= 300) throw new Error('UPSTREAM_UNAVAILABLE');
  if (!('body' in response) || response.truncated) throw new Error('RESPONSE_INVALID');
  try {
    return parseAudioTranscript(response.body);
  } catch {
    throw new Error('RESPONSE_INVALID');
  }
}

const KNOWN_TRANSCRIPTION_ERRORS = new Set([
  'PERMISSION_DENIED', 'RESPONSE_INVALID', 'UPSTREAM_UNAVAILABLE', 'AUTH_REJECTED', 'TIMEOUT',
]);

function canTranscribeDoubao(ghost: InstalledGhost, options: DoubaoFileOptions): boolean {
  if (ghost.manifest.id !== 'olume-meetings') return false;
  return doubaoSecretKeys(options).every(key => ghost.manifest.network?.secrets?.some(secret => secret.key === key));
}

function abortedFailure(signal: AbortSignal): GhostPipeModelResult {
  return failure(signal.reason === 'CREDENTIALS_CHANGED' || signal.reason === 'TIMEOUT' ? signal.reason : 'CANCELLED');
}

export class GhostAudioTranscription {
  private readonly runs = new Map<string, AudioRun>();
  constructor(private readonly deps: AudioTranscriptionDeps) {}

  hasInflightWork(ghostId?: string): boolean {
    return [...this.runs.values()].some(
      (run) => run.finishedAt === undefined && (!ghostId || run.ghostId === ghostId),
    );
  }

  /** 熄灯、卸载、崩溃、退出和账号切换复用同一取消入口。 */
  abort(ghostId?: string): void {
    for (const run of this.runs.values()) {
      if (run.finishedAt === undefined && (!ghostId || run.ghostId === ghostId))
        run.controller.abort('CANCELLED');
    }
  }

  async handle(ghostId: string, payload: unknown): Promise<GhostPipeModelResult> {
    const input = record(payload);
    const ghost = this.deps.getGhost(ghostId);
    if (
      !ghost?.enabled ||
      ghost.approval?.state !== 'approved' ||
      !ghost.manifest.cindy?.media?.includes('deposit') ||
      this.deps.isOwnerBoundaryPending()
    )
      return failure('PERMISSION_DENIED');
    if (!input || typeof input.runId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(input.runId))
      return failure('INVALID_PARAMS');
    const owner = this.deps.getOwnerScopeKey();
    const approval = ghostInstallApprovalToken(ghost.approval);
    const key = JSON.stringify([owner, ghostId, approval, input.runId]);
    if (input.kind === 'cancel_audio_transcription') {
      const run = this.runs.get(key);
      if (!run) return failure('NOT_FOUND');
      if (run.finishedAt === undefined) run.controller.abort('CANCELLED');
      const result = await run.promise;
      return {
        ok: true,
        kind: 'audio_transcription_cancel',
        runId: input.runId,
        cancelled: !result.ok && result.errorCode === 'CANCELLED',
      };
    }
    if (typeof input.hash !== 'string' || !/^[a-f0-9]{64}$/.test(input.hash))
      return failure('INVALID_PARAMS');
    const hash = input.hash;
    let libraryPath: string | undefined;
    if (input.libraryPath !== undefined) {
      if (ghost.manifest.id !== 'olume-meetings' || !ghost.manifest.library)
        return failure('PERMISSION_DENIED');
      if (typeof input.libraryPath !== 'string' || !MEETING_LIBRARY_AUDIO_PATH.test(input.libraryPath))
        return failure('INVALID_PARAMS');
      libraryPath = input.libraryPath;
    }
    const isDoubao = input.kind === 'transcribe_doubao_audio';
    const doubao = isDoubao ? doubaoFileOptions(input) : null;
    let connectionKey = '';
    let request: GhostPipeFetchRequest | undefined;
    if (isDoubao) {
      if (!doubao) return failure('INVALID_PARAMS');
      if (!canTranscribeDoubao(ghost, doubao)) return failure('PERMISSION_DENIED');
      if (!this.deps.doubao) return failure('UNSUPPORTED');
    } else {
      if (
        input.kind !== 'transcribe_audio' ||
        typeof input.connectionKey !== 'string' ||
        !ghost.manifest.network?.connections?.some((connection) => connection.key === input.connectionKey) ||
        typeof input.model !== 'string' || !input.model.trim() || input.model.length > 200 ||
        typeof input.format !== 'string' || !['json', 'verbose_json'].includes(input.format) ||
        (input.language !== undefined && (typeof input.language !== 'string' || !/^[a-zA-Z-]{0,32}$/.test(input.language)))
      ) return failure('INVALID_PARAMS');
      let url: string;
      try {
        url = endpoint(input.endpoint);
      } catch {
        return failure('INVALID_PARAMS');
      }
      if (!this.deps.fetch) return failure('UNSUPPORTED');
      connectionKey = input.connectionKey;
      request = {
        type: 'fetch-request', url, method: 'POST', timeoutMs: AUDIO_TRANSCRIPTION_TIMEOUT_MS,
        upload: {
          hashes: [hash], field: 'file',
          fields: {
            model: input.model.trim(),
            response_format: input.format,
            ...(input.language ? { language: input.language.split('-')[0] } : {}),
          },
        },
      };
    }
    const officialOpenAI = request !== undefined && new URL(request.url).hostname === 'api.openai.com';
    const shouldStream = request !== undefined && (libraryPath !== undefined || officialOpenAI)
      && ghost.manifest.id === 'olume-meetings';
    if (shouldStream && (!this.deps.openMeetingAudio || !this.deps.fetchMeetingAudio)) return failure('UNSUPPORTED');
    const signature = JSON.stringify(doubao ? [hash, libraryPath, doubao] : [libraryPath, connectionKey, request]);
    this.sweep();
    const previous = this.runs.get(key);
    if (previous)
      return previous.signature === signature ? previous.promise : failure('INVALID_PARAMS');
    if (this.hasInflightWork(ghostId)) return failure('BUSY');
    if (this.runs.size >= MAX_RETAINED_RUNS) {
      const oldest = [...this.runs].find(([, run]) => run.finishedAt !== undefined);
      if (oldest) this.runs.delete(oldest[0]);
    }
    if (this.runs.size >= MAX_RETAINED_RUNS) return failure('BUSY');
    const controller = new AbortController();
    const stopObservingCredentials = ghost.manifest.id === 'olume-meetings' ? this.deps.subscribeSetupChange?.(
      ghostId, ({ source, ref }) => {
        const changed = doubao
          ? source === 'secret' && doubaoSecretKeys(doubao).some((key) => key === ref)
          : source === 'connection' && ref === connectionKey;
        if (changed) controller.abort('CREDENTIALS_CHANGED');
      },
    ) : undefined;
    const isCurrent = () => {
      const current = this.deps.getGhost(ghostId);
      return (
        !this.deps.isOwnerBoundaryPending() &&
        this.deps.getOwnerScopeKey() === owner &&
        current?.enabled === true &&
        ghostInstallApprovalToken(current.approval) === approval &&
        current.manifest.cindy?.media?.includes('deposit') === true &&
        (!libraryPath || (current.manifest.id === 'olume-meetings' && Boolean(current.manifest.library))) &&
        (doubao ? canTranscribeDoubao(current, doubao)
          : current.manifest.network?.connections?.some((connection) => connection.key === connectionKey) === true)
      );
    };
    const promise = Promise.resolve().then(async (): Promise<GhostPipeModelResult> => {
      const timer = !doubao && !shouldStream
        ? setTimeout(() => controller.abort('TIMEOUT'), AUDIO_TRANSCRIPTION_TIMEOUT_MS)
        : undefined;
      timer?.unref?.();
      try {
        if (!isCurrent()) return failure('PERMISSION_DENIED');
        if (controller.signal.aborted) return abortedFailure(controller.signal);
        if (doubao) {
          const result = await this.deps.doubao!(ghostId, hash, doubao, controller.signal, isCurrent, libraryPath);
          if (!isCurrent()) return failure('PERMISSION_DENIED');
          if (controller.signal.aborted)
            return abortedFailure(controller.signal);
          if (!result.ok) return failure(result.errorCode);
          return { ok: true, kind: 'audio_transcription', runId: String(input.runId),
            transcript: result.transcript, model: DOUBAO_FLASH_RESOURCE };
        }
        const transcript = shouldStream
          ? await this.transcribeStream(ghostId, hash, libraryPath, request!, connectionKey, officialOpenAI, controller, isCurrent)
          : transcriptFromResponse(await this.deps.fetch!(ghostId, request!, controller.signal, connectionKey));
        if (!isCurrent()) return failure('PERMISSION_DENIED');
        if (controller.signal.aborted)
          return abortedFailure(controller.signal);
        return {
          ok: true,
          kind: 'audio_transcription',
          runId: String(input.runId),
          transcript,
          model: String(input.model).trim(),
        };
      } catch (error) {
        if (!isCurrent()) return failure('PERMISSION_DENIED');
        if (controller.signal.aborted)
          return abortedFailure(controller.signal);
        if (error instanceof MeetingAudioFileError) return failure(error.code);
        return failure(error instanceof Error && KNOWN_TRANSCRIPTION_ERRORS.has(error.message)
          ? error.message : 'TRANSPORT_ERROR');
      } finally {
        clearTimeout(timer);
        stopObservingCredentials?.();
        const run = this.runs.get(key);
        if (run) run.finishedAt = Date.now();
      }
    });
    this.runs.set(key, { ghostId, signature, controller, promise });
    return promise;
  }

  private async transcribeStream(
    ghostId: string, hash: string, libraryPath: string | undefined, request: GhostPipeFetchRequest,
    connectionKey: string, officialOpenAI: boolean, controller: AbortController, isCurrent: () => boolean,
  ): Promise<GhostAudioTranscript> {
    const { signal } = controller;
    const authHeader = this.deps.getGhost(ghostId)?.manifest.network?.connections
      ?.find(({ key }) => key === connectionKey)?.inject.header.toLowerCase();
    if (!authHeader) throw new Error('PERMISSION_DENIED');
    const fingerprintKey = randomBytes(32);
    let boundAuthorization: string | undefined;
    // Pin only a per-run digest of the actual outbound header, including any
    // formatting performed by the connection slot. A silent vault change never travels.
    const validateHeaders = (headers: Readonly<Record<string, string>>) => {
      const authorization = Object.entries(headers).find(([name]) => name.toLowerCase() === authHeader)?.[1];
      const fingerprint = authorization && createHmac('sha256', fingerprintKey).update(authorization).digest('hex');
      if (!fingerprint || (boundAuthorization && fingerprint !== boundAuthorization)) {
        controller.abort('CREDENTIALS_CHANGED');
        signal.throwIfAborted();
      }
      boundAuthorization = fingerprint;
    };
    const source = await this.deps.openMeetingAudio!(ghostId, hash, signal, isCurrent, libraryPath);
    if (!source) throw new Error('PERMISSION_DENIED');
    try {
      const { upload, ...networkRequest } = request;
      const transcript: GhostAudioTranscript = { text: '', segments: [] };
      for await (const part of meetingAudioParts(source, officialOpenAI ? { bytes: OPENAI_UPLOAD_BYTES } : {}, signal)) {
        if (!isCurrent()) throw new Error('PERMISSION_DENIED');
        // Independent connection/request budget: allow upload progress at 64 KiB/s plus the
        // existing recognition response wait. The user's whole recording has no ASR job timer.
        const timeoutMs = AUDIO_TRANSCRIPTION_TIMEOUT_MS + Math.ceil(part.bytes / 65_536) * 1_000;
        const timeout = AbortSignal.timeout(timeoutMs);
        const response = await this.deps.fetchMeetingAudio!(ghostId, networkRequest, connectionKey,
          part, upload!.fields!, timeoutMs + 1_000, AbortSignal.any([signal, timeout]), validateHeaders);
        signal.throwIfAborted();
        if (!isCurrent()) throw new Error('PERMISSION_DENIED');
        if (timeout.aborted) throw new Error('TIMEOUT');
        accumulateAudioTranscript(transcript, transcriptFromResponse(response), part);
      }
      return transcript;
    } finally {
      await source.close();
    }
  }

  private sweep(): void {
    for (const [key, run] of this.runs) {
      if (run.finishedAt !== undefined && Date.now() - run.finishedAt > RESULT_TTL_MS)
        this.runs.delete(key);
    }
    // 回执只在进程内保留，不承诺跨重启幂等；插件必须持久化中断而非自动重发。
  }
}

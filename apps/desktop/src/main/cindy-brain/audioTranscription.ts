import {
  ghostInstallApprovalToken,
  type GhostAudioTranscript,
  type GhostPipeFetchRequest,
  type GhostPipeFetchResult,
  type GhostPipeModelResult,
  type InstalledGhost,
} from '../../shared/ghost.js';
import {
  doubaoFileOptions, DOUBAO_FLASH_RESOURCE, DOUBAO_FLASH_TIMEOUT_MS,
  type DoubaoFileOptions, type DoubaoFileResult,
} from '../meeting-recording/doubao-file-transcription.js';

export const AUDIO_TRANSCRIPTION_TIMEOUT_MS = 300_000;
const MAX_RESULT_CHARS = 1_000_000;
const MAX_RETAINED_RUNS = 64;
const RESULT_TTL_MS = 15 * 60_000;

export interface AudioTranscriptionDeps {
  getGhost(id: string): InstalledGhost | null;
  getOwnerScopeKey(): string;
  isOwnerBoundaryPending(): boolean;
  /** 仅 Host 内部可传入 signal；复用受控上传、凭据注入和现有归属检查。 */
  doubao?(
    ghostId: string, hash: string, options: DoubaoFileOptions, signal: AbortSignal, isCurrent: () => boolean,
  ): Promise<DoubaoFileResult>;
  fetch?(
    ghostId: string,
    request: GhostPipeFetchRequest,
    signal: AbortSignal,
    connectionKey: string,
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

function canTranscribeDoubao(ghost: InstalledGhost, options: DoubaoFileOptions): boolean {
  if (ghost.manifest.id !== 'olume-meetings') return false;
  const required = options.authMode === 'legacy' ? ['volc_app_id', 'volc_access_token'] : ['volc_api_key'];
  return required.every(key => ghost.manifest.network?.secrets?.some(secret => secret.key === key));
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
    const signature = JSON.stringify(doubao ? [hash, doubao] : [connectionKey, request]);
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
    const isCurrent = () => {
      const current = this.deps.getGhost(ghostId);
      return (
        !this.deps.isOwnerBoundaryPending() &&
        this.deps.getOwnerScopeKey() === owner &&
        current?.enabled === true &&
        ghostInstallApprovalToken(current.approval) === approval &&
        current.manifest.cindy?.media?.includes('deposit') === true &&
        (doubao ? canTranscribeDoubao(current, doubao)
          : current.manifest.network?.connections?.some((connection) => connection.key === connectionKey) === true)
      );
    };
    const promise = Promise.resolve().then(async (): Promise<GhostPipeModelResult> => {
      const timer = setTimeout(() => controller.abort('TIMEOUT'),
        doubao ? DOUBAO_FLASH_TIMEOUT_MS : AUDIO_TRANSCRIPTION_TIMEOUT_MS);
      timer.unref?.();
      try {
        if (!isCurrent()) return failure('PERMISSION_DENIED');
        if (controller.signal.aborted) return failure('CANCELLED');
        if (doubao) {
          const result = await this.deps.doubao!(ghostId, hash, doubao, controller.signal, isCurrent);
          if (!isCurrent()) return failure('PERMISSION_DENIED');
          if (controller.signal.aborted)
            return failure(controller.signal.reason === 'TIMEOUT' ? 'TIMEOUT' : 'CANCELLED');
          if (!result.ok) return failure(result.errorCode);
          return { ok: true, kind: 'audio_transcription', runId: String(input.runId),
            transcript: result.transcript, model: DOUBAO_FLASH_RESOURCE };
        }
        const response = await this.deps.fetch!(ghostId, request!, controller.signal, connectionKey);
        if (!isCurrent()) return failure('PERMISSION_DENIED');
        if (controller.signal.aborted)
          return failure(controller.signal.reason === 'TIMEOUT' ? 'TIMEOUT' : 'CANCELLED');
        if (!response.ok) return failure('TRANSPORT_ERROR');
        if (response.status < 200 || response.status >= 300)
          return failure(
            response.status === 401 || response.status === 403
              ? 'AUTH_REJECTED'
              : 'UPSTREAM_UNAVAILABLE',
          );
        if (!('body' in response) || response.truncated) return failure('RESPONSE_INVALID');
        let transcript: GhostAudioTranscript;
        try {
          transcript = parseAudioTranscript(response.body);
        } catch {
          return failure('RESPONSE_INVALID');
        }
        return {
          ok: true,
          kind: 'audio_transcription',
          runId: String(input.runId),
          transcript,
          model: String(input.model).trim(),
        };
      } catch {
        if (!isCurrent()) return failure('PERMISSION_DENIED');
        return failure(
          controller.signal.aborted
            ? controller.signal.reason === 'TIMEOUT'
              ? 'TIMEOUT'
              : 'CANCELLED'
            : 'TRANSPORT_ERROR',
        );
      } finally {
        clearTimeout(timer);
        const run = this.runs.get(key);
        if (run) run.finishedAt = Date.now();
      }
    });
    this.runs.set(key, { ghostId, signature, controller, promise });
    return promise;
  }

  private sweep(): void {
    for (const [key, run] of this.runs) {
      if (run.finishedAt !== undefined && Date.now() - run.finishedAt > RESULT_TTL_MS)
        this.runs.delete(key);
    }
    // 回执只在进程内保留，不承诺跨重启幂等；插件必须持久化中断而非自动重发。
  }
}

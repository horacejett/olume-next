import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { AttachmentIntegrity } from '@cindy/device-link';
import { isAgentNetMediaReference, type openThroughAgentNet } from './agentNetMediaRouting.js';
import { captureDestination, openTransferStage, type DestinationGuard } from './remoteAttachmentCore.js';

const DOWNLOAD_PRESIGN_TIMEOUT_MS = 8_000;
const DOWNLOAD_START_TIMEOUT_MS = 12_000;
const DOWNLOAD_STALL_TIMEOUT_MS = 15_000;

export class AttachmentIntegrityError extends Error {
  constructor(
    public readonly reason: 'size' | 'sha256',
    message: string,
  ) {
    super(message);
    this.name = 'AttachmentIntegrityError';
  }
}

// 桌面保留现有的接入点选择和私有图片验证，仅抽取上游的受控下载实现。
export function createMediaDownload(ports: {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  presignGet: (key: string, timeoutMs?: number) => Promise<{ getUrl: string }>;
  openThroughAgentNet: typeof openThroughAgentNet;
}) {
  const { presignGet, openThroughAgentNet } = ports;
  async function downloadToFile(
    key: string,
    destPath: string,
    expected?: AttachmentIntegrity,
    onProgress?: (downloadedBytes: number) => void,
    signal?: AbortSignal,
    guard?: DestinationGuard,
  ): Promise<void> {
    const scope = guard && captureDestination(destPath, guard);
    const controller = new AbortController();
    const forwardAbort = () => controller.abort(signal?.reason);
    if (signal?.aborted) forwardAbort();
    else signal?.addEventListener('abort', forwardAbort, { once: true });
    let stalled = false;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let startWatchdog: ReturnType<typeof setTimeout> | undefined;
    const abortStalled = () => {
      stalled = true;
      controller.abort();
    };
    const expectProgressWithin = (ms: number) => {
      clearTimeout(watchdog);
      watchdog = setTimeout(abortStalled, ms);
    };
    const noteByteProgress = (bytes: number) => {
      if (!Number.isFinite(bytes) || bytes <= 0 || controller.signal.aborted) return;
      clearTimeout(startWatchdog);
      startWatchdog = undefined;
      expectProgressWithin(DOWNLOAD_STALL_TIMEOUT_MS);
    };
    const untilAborted = <T>(promise: Promise<T>) =>
      new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(controller.signal.reason);
        if (controller.signal.aborted) onAbort();
        else controller.signal.addEventListener('abort', onAbort, { once: true });
        promise
          .then(resolve, reject)
          .finally(() => controller.signal.removeEventListener('abort', onAbort));
      });
    try {
      startWatchdog = setTimeout(abortStalled, DOWNLOAD_START_TIMEOUT_MS);
      expectProgressWithin(DOWNLOAD_PRESIGN_TIMEOUT_MS);
      const signed = isAgentNetMediaReference(key) ? null : await untilAborted(presignGet(key, DOWNLOAD_PRESIGN_TIMEOUT_MS + 1_000));
      expectProgressWithin(DOWNLOAD_STALL_TIMEOUT_MS);
      const resp = await untilAborted(signed ? ports.fetch(signed.getUrl, { method: 'GET', signal: controller.signal })
        : openThroughAgentNet(key, undefined, controller.signal, noteByteProgress));
      if (!resp.ok) throw Object.assign(new Error(`OSS GET 失败 (${resp.status})`), { code: 'OSS_DOWNLOAD_FAILED', status: resp.status });
      if (!resp.body) throw Object.assign(new Error('OSS GET 响应无 body'), { code: 'OSS_DOWNLOAD_EMPTY', status: resp.status });
      expectProgressWithin(DOWNLOAD_STALL_TIMEOUT_MS);
      const partPath = `${destPath}.${randomUUID()}.part`;
      const hasher = createHash('sha256');
      let size = 0;
      const counter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          noteByteProgress(chunk.length);
          size += chunk.length;
          if (expected && size > expected.size) {
            cb(new AttachmentIntegrityError('size', '附件下载超出声明大小。'));
            return;
          }
          hasher.update(chunk);
          try {
            onProgress?.(size);
            scope?.write();
          } catch (error) {
            cb(error as Error);
            return;
          }
          cb(null, chunk);
        },
      });
      let stage: Awaited<ReturnType<typeof openTransferStage>> | undefined;
      try {
        if (scope) {
          scope.write();
          stage = await openTransferStage(partPath, scope.directory);
          scope.write();
        }
        await pipeline(
          Readable.fromWeb(resp.body as Parameters<typeof Readable.fromWeb>[0]),
          counter,
          stage ? stage.handle.createWriteStream() : createWriteStream(partPath, { flags: 'wx' }),
          { signal: controller.signal },
        );
        clearTimeout(watchdog);
        clearTimeout(startWatchdog);
        const sha256 = hasher.digest('hex');
        if (expected && size !== expected.size) {
          throw new AttachmentIntegrityError(
            'size',
            `附件下载不完整:预期 ${expected.size} 字节,实际 ${size} 字节,请重新上传。`,
          );
        }
        if (expected && sha256 !== expected.sha256) {
          throw new AttachmentIntegrityError(
            'sha256',
            '附件完整性校验失败:下载内容与发送端不一致,请重新上传。',
          );
        }
        if (scope) {
          controller.signal.throwIfAborted();
          scope.write();
        }
        if (stage) await stage.publish(destPath);
        else await rename(partPath, destPath);
        if (scope) {
          signal?.throwIfAborted();
          scope.deliver();
          stage?.verify(destPath);
        }
      } catch (error) {
        clearTimeout(watchdog);
        clearTimeout(startWatchdog);
        if (!controller.signal.aborted) controller.abort();
        await resp.body.cancel().catch(() => undefined);
        if (scope) await stage?.discard();
        else await rm(partPath, { force: true }).catch(() => undefined);
        throw error;
      }
    } catch (error) {
      if (!stalled) throw error;
      throw Object.assign(new Error('附件下载超时:网络长时间没有响应。'), {
        code: 'OSS_DOWNLOAD_STALLED',
      });
    } finally {
      clearTimeout(watchdog);
      clearTimeout(startWatchdog);
      signal?.removeEventListener('abort', forwardAbort);
    }
  }

  return { downloadToFile };
}

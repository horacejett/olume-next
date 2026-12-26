import { chatErrorDiagnostic, chatRetryDeadline, isPermanentAttachmentUploadError, rememberUploadRetryDeadline } from './chatServerErrors.js';
import { retryAfterDeadline } from '@cindy/auth-client';
import { net } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { readFile as readMedia, supportedMime } from '../cindy-media/blobStore.js';
import { sniffMediaMime } from '../cindy-media/sniffMediaMime.js';
import { ingestMedia } from '../cindy-media/ingest.js';
import { getDbClient } from '../localDb/client/current.js';
import { ownerScopedUserDataPath } from '../appSessionState.js';
import { botGroupAttachmentsPath } from './botGroupWorkDir.js';
import { safeAttachmentFileName } from './botGroupAttachments.js';
import type { BotGroupAttachment } from '../../shared/botGroupChat.js';
import type { ChatApi, ChatContentBlock } from './chatServerMigration.js';

export type ChatUploadAttachment = BotGroupAttachment & {
  sourceOffset?: number;
  sourcePaths?: string[];
  sourceUrl?: string;
  readBytes?: () => Promise<Buffer>;
  assertCurrent?: () => void;
};

const MAX_SIZE = 100 * 1024 * 1024;
/** Files of one send uploaded at once; each holds its bytes in memory until sealed. */
const UPLOAD_CONCURRENCY = 3;
export function createChatMedia(api: ChatApi, current: () => boolean, log?: { warn(message: string, meta?: Record<string, unknown>): void }, options: { allowLoopback?: boolean; endpoint?: string } = {}) {
  const cache = new Map<string, Promise<BotGroupAttachment>>();
  const check = () => { if (!current()) throw new Error('OWNER_CHANGED'); };
  const signedUrl = (value: string) => {
    const url = new URL(value);
    if ((url.protocol !== 'https:' && !(options.allowLoopback && url.origin === 'http://127.0.0.1:3018')) || url.username || url.password) throw new Error('INVALID_MEDIA_URL');
    return url.href;
  };
  return {
    /**
     * Uploads a send's files a few at a time (prepare → PUT → complete each), keeping the
     * blocks in the files' order. Every file settles before a failure is reported, so no
     * upload keeps running after the send has given up; the first failure in order wins.
     */
    async upload(roomId: string, source: string, attachments: ChatUploadAttachment[], actorId: string, assertCurrent?: () => void | Promise<void>, onFileOmitted?: () => void): Promise<ChatContentBlock[]> {
      const checkUpload = async () => { check(); await assertCurrent?.(); check(); };
      const results: Array<PromiseSettledResult<ChatContentBlock | null>> = new Array(attachments.length);
      let next = 0;
      const worker = async () => {
        while (next < attachments.length) {
          const index = next++;
          results[index] = await uploadOne(attachments[index]!).then(
            value => ({ status: 'fulfilled' as const, value }), reason => ({ status: 'rejected' as const, reason }));
        }
      };
      await Promise.all(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, attachments.length) }, worker));
      const failed = results.find(result => result.status === 'rejected');
      if (failed) {
        if (failed.reason instanceof Error) {
          let deadline = 0;
          for (const result of results) {
            if (result.status === 'rejected') deadline = Math.max(deadline, chatRetryDeadline(result.reason));
          }
          if (deadline) rememberUploadRetryDeadline(failed.reason, deadline);
        }
        throw failed.reason;
      }
      const blocks: ChatContentBlock[] = [];
      for (let index = 0; index < results.length; index += 1) {
        const result = results[index]!;
        if (result.status === 'fulfilled' && result.value) {
          blocks.push(result.value);
        }
      }
      return blocks;

      async function uploadOne(attachment: ChatUploadAttachment): Promise<ChatContentBlock | null> {
        let stage = 'read';
        const started = Date.now();
        const checkFile = async () => { await checkUpload(); attachment.assertCurrent?.(); };
        try {
          await checkFile();
          if (attachment.size > MAX_SIZE) throw new Error('ATTACHMENT_TOO_LARGE');
          if (attachment.path && !attachment.readBytes) {
            const stat = await fs.stat(attachment.path); await checkFile();
            if (!stat.isFile() || stat.size > MAX_SIZE) throw new Error('ATTACHMENT_TOO_LARGE');
          }
          const bytes = attachment.readBytes ? await attachment.readBytes() : attachment.url?.startsWith('cindy-media://') ? (await readMedia(attachment.url)).buffer
            : attachment.path ? await fs.readFile(attachment.path) : null;
          await checkFile();
          if (!bytes || !bytes.length || bytes.length > MAX_SIZE) throw new Error('ATTACHMENT_UNAVAILABLE');
          const key = createHash('sha256').update(source).update(attachment.id).update(bytes).digest('hex');
          const isReplyMp4 = attachment.sourceUrl && attachment.readBytes
            && path.extname(attachment.name).toLowerCase() === '.mp4' && sniffMediaMime(bytes) === 'video/mp4';
          const metadata = { name: attachment.name, type: isReplyMp4 ? 'video/mp4' : attachment.mimeType, size: bytes.length };
          let upload: { id: string; uploadUrl: string };
          let replacedExpired = false;
          const prepare = async (operationId: string): Promise<typeof upload> => {
            try {
              return await api(`/conversations/${roomId}/media`, 'POST', { operationId, ...metadata }, actorId);
            } catch (error) {
              if (replacedExpired || !(error instanceof Error) || error.message !== 'UPLOAD_EXPIRED') throw error;
              await checkFile();
              replacedExpired = true;
              return api(`/conversations/${roomId}/media`, 'POST', { operationId: `${operationId}:${randomUUID()}`, ...metadata }, actorId);
            }
          };
          stage = 'prepare';
          try {
            upload = await prepare(`media:${key}`);
          } catch (error) {
            const conflict = error instanceof Error && error.message === 'OPERATION_CONFLICT'
              && (error as { status?: unknown }).status === 409;
            if (!conflict) throw error;
            await checkFile();
            const retryId = `media:${createHash('sha256')
              .update(JSON.stringify(['prepare-v2', options.endpoint, roomId, actorId, source, attachment.id, metadata]))
              .update(bytes).digest('hex')}`;
            upload = await prepare(retryId);
          }
          await checkFile();
          stage = 'upload';
          const response = await net.fetch(signedUrl(upload.uploadUrl), { method: 'PUT', redirect: 'error',
            headers: { 'Content-Type': metadata.type }, body: new Uint8Array(bytes), signal: AbortSignal.timeout(60000) });
          if (!response.ok) throw Object.assign(new Error('MEDIA_UPLOAD_FAILED'), { status: response.status,
            ...(response.status === 429 || response.status === 503 ? { retryAt: retryAfterDeadline(response) } : {}) });
          await checkFile();
          stage = 'complete';
          await api(`/conversations/${roomId}/media/${upload.id}/complete`, 'POST', { operationId: `seal:${upload.id}` }, actorId);
          check(); attachment.assertCurrent?.();
          return { type: 'media', mediaId: upload.id, caption: metadata.name };
        } catch (error) {
          if (onFileOmitted && isPermanentAttachmentUploadError(error)) {
            await checkFile();
            log?.warn('Chat media attachment omitted', { stage, groupId: roomId,
              trace: createHash('sha256').update(source).digest('hex').slice(0, 16), durationMs: Date.now() - started, ...chatErrorDiagnostic(error) });
            onFileOmitted();
            return null;
          }
          log?.warn('Chat media upload failed', { stage, groupId: roomId,
            trace: createHash('sha256').update(source).digest('hex').slice(0, 16), durationMs: Date.now() - started, ...chatErrorDiagnostic(error) });
          throw error;
        }
      }
    },
    async download(roomId: string, mediaId: string): Promise<BotGroupAttachment> {
      check();
      // Authorization is checked for each projection, even when bytes are cached.
      const media = await api<{ name: string; type: string; size: string | number; url: string }>(`/conversations/${roomId}/media/${mediaId}`);
      check();
      const key = `${roomId}:${mediaId}`;
      if (!cache.has(key)) cache.set(key, (async () => {
        const size = Number(media.size);
        if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_SIZE) throw new Error('INVALID_MEDIA_SIZE');
        const root = ownerScopedUserDataPath();
        const db = getDbClient().drizzle;
        const response = await net.fetch(signedUrl(media.url), { redirect: 'error', signal: AbortSignal.timeout(60000) });
        // The status tells a file that is gone (4xx: never comes) from a failing server (retried).
        if (!response.ok || !response.body) throw Object.assign(new Error('MEDIA_DOWNLOAD_FAILED'), response.ok ? {} : { status: response.status });
        const chunks: Uint8Array[] = []; let received = 0;
        const reader = response.body.getReader();
        try {
          for (;;) {
            const next = await reader.read(); check();
            if (next.done) break;
            received += next.value.byteLength;
            if (received > size) throw new Error('INVALID_MEDIA_SIZE');
            chunks.push(next.value);
          }
        } finally { await reader.cancel(); }
        if (received !== size) throw new Error('INVALID_MEDIA_SIZE');
        const buffer = Buffer.concat(chunks);
        const base = { id: mediaId, name: media.name, mimeType: media.type, size };
        check();
        if (media.type.startsWith('image/') && supportedMime(media.type)) {
          const stored = await ingestMedia({ buffer, mimeType: media.type, isCache: true, refs: [], assertStillValid: check }, db);
          return { ...base, category: 'image' as const, url: stored.url, path: null };
        }
        // Non-media files use the existing account/group attachment directory.
        const dir = path.join(botGroupAttachmentsPath(root, roomId), mediaId);
        await fs.mkdir(dir, { recursive: true }); check();
        const file = path.join(dir, safeAttachmentFileName(media.name));
        await fs.writeFile(file, buffer); check();
        return { ...base, category: 'file' as const, url: null, path: file };
      })().catch(error => { cache.delete(key); throw error; }));
      return cache.get(key)!;
    },
  };
}

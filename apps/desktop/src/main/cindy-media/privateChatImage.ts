// 来源：makecindy/cindy v0.1.184 privateChatContext.ts，Apache-2.0，版权归 XD Inc.。
import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { app } from 'electron';
import { isAppSessionBoundaryPending } from '../appSessionState.js';
import * as imageCacheStore from '../imageCacheStore.js';
import { getCurrentDbClientSnapshot, type CurrentDbClientSnapshot } from '../localDb/client/current.js';
import { readBoundedFileNoFollowWithStat } from '../utils/readBoundedFile.js';
import * as blobStore from './blobStore.js';
import { sessionCanRead } from './ledger.js';
import { sniffMediaMime } from './sniffMediaMime.js';
import { taskImageReferences } from './taskImageMarkdown.js';

export const MAX_PRIVATE_CHAT_IMAGES = 6;

export function privateMessageParts(raw: string, role: string) {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { value = raw; }
  let text = typeof value === 'string' ? value : '';
  const names: string[] = [];
  const urls: string[] = [];
  if (role === 'user' && value && typeof value === 'object') {
    const row = value as { text?: unknown; images?: unknown; files?: unknown };
    if (typeof row.text === 'string') text = row.text;
    for (const image of Array.isArray(row.images) ? row.images : []) {
      names.push(typeof image?.originalName === 'string' && image.originalName || '图片');
      if (typeof image?.url === 'string') urls.push(image.url);
    }
    for (const file of Array.isArray(row.files) ? row.files : []) {
      names.push(typeof file?.name === 'string' && file.name || '文件');
    }
  } else if (role === 'assistant') {
    // 兼容本地旧的 { text } 正文。附件和摘要字段均不能声明 BOT 原图。
    if (value && typeof value === 'object' && 'text' in value && typeof value.text === 'string') text = value.text;
    urls.push(...taskImageReferences(text).map(ref => ref.url).filter(url => /^(?:cindy-media|xdt-image):\/\//.test(url)));
  }
  return { text: text.trim() || null, attachments: names, imageUrls: [...new Set(urls)] };
}

export function assertPrivateChatOwner(owner: CurrentDbClientSnapshot): void {
  if (isAppSessionBoundaryPending() || getCurrentDbClientSnapshot() !== owner) throw new Error('OWNER_CHANGED');
}

function unavailable(): never {
  throw new Error('PRIVATE_CHAT_IMAGE_UNAVAILABLE');
}

const blobImageUrl = /^cindy-media:\/\/blobs\/[a-f0-9]{64}\.(?:png|jpe?g|gif|webp)$/;
const cachedImageUrl = /^xdt-image:\/\/([a-z0-9_-]{1,128})\/[a-z0-9_.-]+\.(?:png|jpe?g|gif|webp)$/i;

function isSessionImage(url: string, sessionId: string): boolean {
  return blobImageUrl.test(url) || cachedImageUrl.exec(url)?.[1] === sessionId;
}

function resolveImage(url: string, sessionId: string): { absPath: string; mimeType: string; hash?: string } {
  if (!isSessionImage(url, sessionId)) return unavailable();
  if (url.startsWith('cindy-media:')) return blobStore.resolveSafe(url);
  // 旧版图片没有账本，只认来源会话的缓存目录，排除集成保留目录。
  const image = imageCacheStore.resolveSafe(url);
  if (path.dirname(image.absPath) !== imageCacheStore.getSessionDir(sessionId)) return unavailable();
  return image;
}

/** 只接收主机从已授权消息中还原的 URL。调用方另行复核消息与 BOT 的可见性。 */
export async function openPrivateChatImage(
  url: string, sessionId: string, owner: CurrentDbClientSnapshot, maxBytes: number,
) {
  assertPrivateChatOwner(owner);
  const { absPath, mimeType, hash } = resolveImage(url, sessionId);
  // 首次没有授权可按缺图降级，已获授权后失效必须中止当前发送。
  async function checkGrant(initial = false): Promise<void> {
    assertPrivateChatOwner(owner);
    if (hash && !await sessionCanRead(hash, sessionId, owner.client.drizzle)) {
      if (initial) unavailable();
      throw new Error('PRIVATE_CHAT_CONTEXT_CHANGED');
    }
    assertPrivateChatOwner(owner);
  }

  await checkGrant(true);
  const profile = app.getPath('userData');
  const directory = path.dirname(absPath);
  const expectedDir = path.join(await realpath(profile), path.relative(profile, directory));
  if (await realpath(directory) !== expectedDir) return unavailable();
  const file = await readBoundedFileNoFollowWithStat(absPath, maxBytes, {
    containWithin: expectedDir, rejectHardLinks: true, nonBlocking: true, verifyContentStability: true,
  });
  await checkGrant();
  if (!file || sniffMediaMime(file.bytes) !== mimeType) return unavailable();
  if (hash && createHash('sha256').update(file.bytes).digest('hex') !== hash) return unavailable();

  // 发送前只复核授权与文件身份，无需保留或重新加载整张图片。
  const { stat } = file;
  async function assertCurrent(): Promise<void> {
    const current = await lstat(absPath, { bigint: true });
    if (current.dev !== stat.dev || current.ino !== stat.ino || current.size !== stat.size ||
        current.mtimeNs !== stat.mtimeNs || current.ctimeNs !== stat.ctimeNs ||
        current.nlink !== 1n || await realpath(directory) !== expectedDir) unavailable();
    await checkGrant();
  }
  return { bytes: file.bytes, absPath, mimeType, assertCurrent };
}

interface PrivateChatImageRequest {
  sessionId: string;
  role: string;
  content: string;
  index: number;
  assertCurrent: () => Promise<void>;
}

export async function readPrivateChatImage(request: PrivateChatImageRequest) {
  const { sessionId, role, content, index, assertCurrent } = request;
  const owner = getCurrentDbClientSnapshot();
  if (!owner || !Number.isInteger(index) || index < 0 || index >= MAX_PRIVATE_CHAT_IMAGES) return unavailable();
  await assertCurrent();
  // 与 H5 的 dm-root 投影一致，剔除非受管地址后才按去重顺序定位。
  const url = privateMessageParts(content, role).imageUrls.filter(item => isSessionImage(item, sessionId))[index];
  if (!url) return unavailable();
  const image = await openPrivateChatImage(url, sessionId, owner, 8 * 1024 * 1024);
  await assertCurrent();
  await image.assertCurrent();
  const extension = path.extname(image.absPath).slice(1).toLowerCase();
  return { bytes: image.bytes, mimeType: image.mimeType, extension, assertCurrent: image.assertCurrent };
}

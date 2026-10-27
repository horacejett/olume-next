import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { app } from 'electron';
import { writeBlob } from '../../cindy-media/blobStore.js';
import { recordBlob, type LedgerDb } from '../../cindy-media/ledger.js';
import { sniffImageMime } from '../../lightboxMediaActions.js';
import { toSdrAvatarImage } from '../../hdrAvatarToSdr.js';
import { throwIpcError } from '../../utils/ipcValidate.js';

import { BOT_AVATAR_MAX_BYTES } from '../../../shared/botAvatarValue.js';
import { PRESET_AVATAR_IDS } from '../../../shared/presetAvatarIds.js';
export { BOT_AVATAR_MAX_BYTES };
const BOT_AVATAR_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

/** Validates host-read avatar bytes instead of trusting the selected extension. */
export function validateBotAvatarBuffer(buffer: Buffer): string {
  if (buffer.byteLength === 0 || buffer.byteLength > BOT_AVATAR_MAX_BYTES) {
    throwIpcError('INVALID_PARAMS', '头像图片必须小于 5 MB');
  }
  const mimeType = sniffImageMime(buffer);
  if (!mimeType || !BOT_AVATAR_MIME_TYPES.has(mimeType)) {
    throwIpcError('INVALID_PARAMS', '头像只支持 PNG、JPEG 或 WebP 图片');
  }
  return mimeType;
}

/** Creation accepts bounded image bytes, never a caller-provided file path or media URL. */
export function decodeBotAvatarImage(value: unknown): { buffer: Buffer; mimeType: string } | null {
  if (value === undefined) return null;
  if (
    typeof value !== 'string' ||
    !value.length ||
    value.length > Math.ceil(BOT_AVATAR_MAX_BYTES / 3) * 4 ||
    value.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(value)
  ) {
    throwIpcError('INVALID_PARAMS', '头像图片格式无效，请重新选择 PNG、JPEG 或 WebP 图片');
  }
  const buffer = Buffer.from(value, 'base64');
  return { buffer, mimeType: validateBotAvatarBuffer(buffer) };
}

/**
 * Shared upload/migration ingress; the caller atomically attaches the returned blob to the profile.
 * HDR uploads (local picker, phone, import) are stored as real SDR bytes; SDR bytes are unchanged.
 */
export async function storeTeammateAvatarImage(
  image: { buffer: Buffer; mimeType: string },
  db: LedgerDb,
  assertCurrent: () => void,
) {
  assertCurrent();
  validateBotAvatarBuffer(image.buffer);
  const sdr = await toSdrAvatarImage(image);
  assertCurrent();
  const written = await writeBlob({ buffer: sdr.buffer, mimeType: validateBotAvatarBuffer(sdr.buffer) });
  assertCurrent();
  await recordBlob({ hash: written.hash, ext: written.ext, mimeType: written.mimeType, bytes: written.bytes, isCache: false }, db);
  assertCurrent();
  return written;
}

/** 与选择器读取同一套随包头像，无需模型或渲染进程。 */
export async function readDefaultTeammatePortrait(index: number): Promise<{ buffer: Buffer; mimeType: string }> {
  const root = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources');
  const choice = Number.isFinite(index) ? Math.abs(Math.trunc(index)) % PRESET_AVATAR_IDS.length : 0;
  const buffer = await readFile(path.join(root, 'olume-avatars', `${PRESET_AVATAR_IDS[choice]}.png`));
  return { buffer, mimeType: validateBotAvatarBuffer(buffer) };
}

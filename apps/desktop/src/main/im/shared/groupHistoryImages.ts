import { readFile, stat } from 'node:fs/promises';
import type { IMAttachment } from '@cindy/im';
import { parseBlobUrl, resolveSafe } from '../../cindy-media/blobStore';
import { getBlobInfo } from '../../cindy-media/ledger';
import { getCurrentDbClientSnapshot } from '../../localDb/client/current';
import { verifiedInboundMediaMime } from './inboundMediaVerify';
import type { GroupHistorySearchLane } from './groupHistorySearch';
import type { GroupHistoryAccessScope } from './groupHistoryAccess';

export function receivedImageRefs(attachments: readonly IMAttachment[]) {
  return attachments
    .flatMap((attachment) =>
      attachment.url &&
      parseBlobUrl(attachment.url) &&
      /^image\/(png|jpeg|gif|webp)$/.test(attachment.mimeType)
        ? [
            {
              fileId: attachment.url,
              name: attachment.originalName.slice(0, 256),
              mimeType: attachment.mimeType,
            },
          ]
        : [],
    )
    .slice(0, 4);
}

export interface GroupHistoryImageReadArgs {
  lane: GroupHistorySearchLane;
  messageId: string;
  ref: ReturnType<typeof receivedImageRefs>[number];
  scope: GroupHistoryAccessScope;
  isCurrent: () => boolean;
}

const MAX_HISTORY_IMAGE_BYTES = 20 * 1024 * 1024;

/** 只读取本轮 SDK 返回且在当前账号媒体账本中的图片。 */
export async function readGroupHistoryImage(
  args: GroupHistoryImageReadArgs,
): Promise<{ data: string; mimeType: string } | null> {
  const snapshot = getCurrentDbClientSnapshot();
  if (!snapshot) return null;
  const assertCurrent = () => {
    if (!args.isCurrent() || getCurrentDbClientSnapshot() !== snapshot)
      throw new Error('HISTORY_SCOPE_EXPIRED');
  };
  assertCurrent();
  const resolved = resolveSafe(args.ref.fileId);
  const info = await getBlobInfo(resolved.hash, snapshot.client.drizzle);
  assertCurrent();
  if (!info || info.mimeType !== resolved.mimeType || !/^image\/(png|jpeg|gif|webp)$/.test(resolved.mimeType)) return null;
  try {
    const fileSize = (await stat(resolved.absPath)).size;
    if (fileSize <= 0 || fileSize !== info.bytes || fileSize > MAX_HISTORY_IMAGE_BYTES) return null;
    assertCurrent();
    const bytes = await readFile(resolved.absPath);
    assertCurrent();
    if (bytes.length !== fileSize) return null;
    return {
      data: bytes.toString('base64'),
      mimeType: verifiedInboundMediaMime(bytes, resolved.mimeType, 'image'),
    };
  } catch (error) {
    assertCurrent();
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

// 适配自 makecindy/cindy v0.1.184 privateChatContext.ts（Apache-2.0，XD Inc.）。
import { assertPrivateChatOwner, MAX_PRIVATE_CHAT_IMAGES, openPrivateChatImage } from '../cindy-media/privateChatImage.js';
import type { CurrentDbClientSnapshot } from '../localDb/client/current.js';
import { prependNoteToWireUserMessage, type HandoffWireMessage } from './agentHandoff.js';

export { privateMessageParts } from '../cindy-media/privateChatImage.js';

// 历史读取失败沿用原有无背景降级，切号与授权变化必须阻断本轮发送和插话。
export function handlePrivateChatReadError(error: unknown): null {
  if (error instanceof Error && (error.message === 'OWNER_CHANGED' || error.message === 'PRIVATE_CHAT_CONTEXT_CHANGED')) {
    throw error;
  }
  return null;
}

type PrepareMessage = (sessionId: string, message: HandoffWireMessage) => Promise<HandoffWireMessage>;
export interface PrivateChatContext {
  text: string;
  imageUrls: string[];
  sourceSessionId: string;
  owner: CurrentDbClientSnapshot;
  assertCurrent?: () => Promise<void>;
  imageChecks?: Array<() => Promise<void>>;
}

export async function assertPrivateChatContextCurrent(context?: PrivateChatContext | null): Promise<void> {
  if (!context) return;
  assertPrivateChatOwner(context.owner);
  try {
    for (const check of context.imageChecks ?? []) await check();
    await context.assertCurrent?.();
  } catch {
    assertPrivateChatOwner(context.owner);
    throw new Error('PRIVATE_CHAT_CONTEXT_CHANGED');
  }
  assertPrivateChatOwner(context.owner);
}

export async function prependPrivateChatContext(message: HandoffWireMessage, context: PrivateChatContext,
  targetSessionId: string, prepare: PrepareMessage): Promise<HandoffWireMessage> {
  const current = typeof message === 'string' ? message : message.content;
  const blocks: Array<{ type: string; [key: string]: unknown }> = typeof current === 'string' ? [{ type: 'text', text: current }] : current;
  const images = blocks.filter(block => block.type === 'image');
  await assertPrivateChatContextCurrent(context);
  const seen = new Set(images.flatMap(block => [block.managedUrl, block.path]));
  const extra: typeof images = [];
  let missing = false;
  for (const url of context.imageUrls) {
    if (seen.has(url)) continue;
    if (extra.length + images.length >= MAX_PRIVATE_CHAT_IMAGES) { missing = true; break; }
    assertPrivateChatOwner(context.owner);
    try {
      const source = await openPrivateChatImage(url, context.sourceSessionId, context.owner, 20 * 1024 * 1024);
      if (seen.has(source.absPath)) continue;
      const normalized = await prepare(targetSessionId, { type: 'user', content: [{ type: 'image', path: url }] });
      const image = typeof normalized !== 'string' && Array.isArray(normalized.content) ? normalized.content[0] : undefined;
      if (image?.type !== 'image' || image.path !== source.absPath || image.mimeType !== source.mimeType ||
          (image.managedUrl !== undefined && image.managedUrl !== url)) {
        missing = true;
        continue;
      }
      extra.push(image);
      seen.add(image.path);
      seen.add(url);
      (context.imageChecks ??= []).push(source.assertCurrent);
    } catch (error) {
      handlePrivateChatReadError(error);
      missing = true;
    }
  }
  await assertPrivateChatContextCurrent(context);
  const note = context.text + (missing ? '\n部分背景图片未随本轮送达。' : '');
  const withImages: HandoffWireMessage = extra.length ? { type: 'user', content: [...blocks, ...extra] } : message;
  return prependNoteToWireUserMessage(withImages, note);
}

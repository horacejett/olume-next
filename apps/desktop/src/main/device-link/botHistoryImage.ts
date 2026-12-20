// BOT 私聊图片只能凭可见的消息身份读取。URL 是定位信息，不能用作权限凭据。
import { createHash } from 'node:crypto';
import { getActiveAppSession, isAppSessionBoundaryPending } from '../appSessionState.js';
import { MAX_PRIVATE_CHAT_IMAGES, readPrivateChatImage } from '../cindy-media/privateChatImage.js';
import { getCurrentDbClientSnapshot } from '../localDb/client/current.js';
import { readBotHistoryImageSource } from '../maker-ipc/privateChatSource.js';
import { uploadBuffer } from './mediaTransfer.js';
import type { MediaFetchResult } from './mediaFetch.js';

export const BOT_IMAGE_UNAVAILABLE = '[NOT_FOUND] BOT image is unavailable';
const scheme = 'olume-bot-image:';
const requestKeys = new Set(['url', 'prepareOnly', 'metadataOnly', 'thumbnail', 'skipCache']);

function deny(): never { throw new Error(BOT_IMAGE_UNAVAILABLE); }

export function isBotHistoryImage(input: unknown): boolean {
  const url = (input as { url?: unknown } | null)?.url;
  return typeof url === 'string' && url.startsWith(scheme);
}

function parseRequest(arg: unknown) {
  if (!arg || typeof arg !== 'object' || Array.isArray(arg)) deny();
  const raw = arg as Record<string, unknown>;
  if (Object.keys(raw).some(key => !requestKeys.has(key) || (key !== 'url' && typeof raw[key] !== 'boolean')) ||
      raw.thumbnail || (raw.metadataOnly && !raw.prepareOnly) ||
      typeof raw.url !== 'string' || raw.url.length > 8192 || !raw.url.startsWith(scheme + '//history?')) deny();
  const url = URL.parse(raw.url);
  if (!url || url.hash || url.searchParams.size !== 7) deny();
  const { botId, sessionId, sourceSessionId, messageId, clientId, role, index } = Object.fromEntries(url.searchParams);
  if (!botId || !/^[^/\\%\s\0]{1,128}$/.test(botId) ||
      !sessionId || !sourceSessionId || ![sessionId, sourceSessionId].every(id => /^[a-z0-9_-]{1,128}$/i.test(id)) ||
      !messageId || !/^[a-z0-9_.:-]{1,256}$/i.test(messageId) || !clientId || !/^[^/\\%\s\0]{1,256}$/.test(clientId) ||
      (role !== 'user' && role !== 'assistant') || !index || !/^\d$/.test(index) || Number(index) >= MAX_PRIVATE_CHAT_IMAGES) deny();
  return { botId, sessionId, sourceSessionId, messageId, clientId, role, index: Number(index), prepareOnly: raw.prepareOnly === true } as const;
}

// 本机复核函数只与本次返回对象绑定，不序列化到设备链路。
interface ImageAccess {
  assertCurrent: () => void;
  verify: () => Promise<void>;
}

const checks = new WeakMap<object, ImageAccess>();

export function botImageAccess(result: unknown): ImageAccess {
  if (!result || typeof result !== 'object') deny();
  const access = checks.get(result);
  if (!access) deny();
  return access;
}

export async function fetchBotHistoryImage(arg: unknown, assertDevice: () => void): Promise<MediaFetchResult> {
  const { botId, sessionId, sourceSessionId, clientId, messageId, role, index, prepareOnly } = parseRequest(arg);
  assertDevice();
  if (isAppSessionBoundaryPending()) deny();
  const db = getCurrentDbClientSnapshot();
  const account = getActiveAppSession();
  if (!db || account.mode !== 'cloud' || !account.dataOwnerId || db.userId !== account.dataOwnerId) deny();
  const ownerCurrent = () => {
    if (isAppSessionBoundaryPending()) return false;
    const current = getActiveAppSession();
    return current.mode === 'cloud' && current.dataOwnerId === db.userId &&
      current.generation === account.generation && getCurrentDbClientSnapshot() === db;
  };
  const assertCurrent = () => {
    assertDevice();
    if (!ownerCurrent()) deny();
  };
  const source = await readBotHistoryImageSource(db, {
    targetSessionId: sessionId, sourceSessionId, clientId, messageId, role, botId,
  });
  if (!source) deny();
  const { content, assertCurrent: assertSource } = source;
  const assertMessage = async () => {
    assertCurrent();
    await assertSource();
    assertCurrent();
  };
  const { bytes, mimeType, extension, assertCurrent: assertImage } = await readPrivateChatImage({
    sessionId: sourceSessionId, role, content, index, assertCurrent: assertMessage,
  });
  const verify = async () => {
    assertCurrent();
    await assertImage();
    await assertMessage();
  };
  await verify();
  const result: MediaFetchResult = {
    ossKey: '', mimeType, size: bytes.length, version: createHash('sha256').update(bytes).digest('hex'),
  };
  if (prepareOnly) {
    result.transferRequired = true;
  } else if (bytes.length <= 256 * 1024) {
    result.inlineBase64 = bytes.toString('base64');
  } else {
    const uploaded = await uploadBuffer(bytes, {
      ext: extension, contentType: mimeType, assertCurrent, privateImage: { verify, ownerCurrent },
    });
    if (uploaded.sha256 !== result.version || uploaded.size !== result.size || uploaded.contentType !== mimeType) deny();
    result.ossKey = uploaded.key;
  }
  assertCurrent();
  checks.set(result, { assertCurrent, verify });
  return result;
}

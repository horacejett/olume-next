import { app } from 'electron';
import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import { visit } from 'unist-util-visit';
import { getActiveAppSession, ownerScopedUserDataPath } from '../appSessionState.js';
import { sniffMediaMime } from '../cindy-media/sniffMediaMime.js';
import { getSensitiveMediaBlocklist, isPathAllowedAgainst } from '../filePathPolicy.js';
import { getCurrentDbClientSnapshot } from '../localDb/client/current.js';
import { isBotVisibleRemotely } from '../localDb/ipc/botRemoteVisibility.js';
import { botProfileDir } from '../maker-ipc/botProfileFolder.js';
import { captureDataOwnerBroadcastScope, isDataOwnerBroadcastScopeCurrent } from './broadcast-tap.js';
import { uploadBuffer } from './mediaTransfer.js';
import type { MediaFetchResult } from './mediaFetch.js';

const schemes = { audio: 'olume-bot-audio:', html: 'olume-bot-html:' } as const;
const maxAudioBytes = 12 * 1024 * 1024;
const maxHtmlBytes = 256 * 1024;
const maxHistoryChars = 512 * 1024;
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const audioMimeTypes = new Map([
  ['mp3', 'audio/mpeg'], ['wav', 'audio/wav'], ['m4a', 'audio/mp4'], ['ogg', 'audio/ogg'],
]);
const markdown = unified().use(remarkParse);

type BotHistoryFileKind = keyof typeof schemes;

export function botHistoryFileUnavailable(kind?: BotHistoryFileKind): string {
  return `[NOT_FOUND] BOT ${kind === 'html' ? 'HTML' : 'audio'} is unavailable`;
}

function deny(kind: BotHistoryFileKind | undefined): never {
  throw new Error(botHistoryFileUnavailable(kind));
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function getBotHistoryFileKind(arg: unknown): BotHistoryFileKind | undefined {
  const url = record(arg)?.url;
  if (typeof url !== 'string') return undefined;
  if (url.startsWith(schemes.audio)) return 'audio';
  if (url.startsWith(schemes.html)) return 'html';
  return undefined;
}

function audioPath(href: string): string | null {
  if (!href.startsWith('xdt-audio://')) return null;
  const link = URL.parse(href);
  if (!link || link.hostname !== 'local' || link.username || link.password || link.port || link.hash ||
      (link.pathname !== '/' && link.pathname !== '') || link.searchParams.size !== 1) return null;
  return link.searchParams.get('path');
}

function localHtmlPath(href: string): string | null {
  let decoded: string;
  try { decoded = decodeURIComponent(href); } catch { return null; }
  if (/[\u0000-\u001f\u007f]/u.test(decoded)) return null;
  if (process.platform === 'win32' && !/^[A-Za-z]:[\\/][^:]+$/u.test(decoded)) return null;
  return decoded;
}

function extension(filePath: string): string {
  return path.extname(filePath).slice(1).toLowerCase();
}

function isHtmlExtension(ext: string): boolean {
  return ext === 'html' || ext === 'htm';
}

function request(arg: unknown) {
  const kind = getBotHistoryFileKind(arg);
  const raw = record(arg);
  const value = typeof raw?.url === 'string' && raw.url.length <= 8192 ? URL.parse(raw.url) : null;
  if (!kind || !raw || !value || value.protocol !== schemes[kind] || value.hostname !== 'history' || value.username ||
      value.password || value.port || value.hash || value.pathname || value.searchParams.size !== 3 ||
      (raw.prepareOnly !== undefined && typeof raw.prepareOnly !== 'boolean') ||
      (raw.metadataOnly !== undefined && typeof raw.metadataOnly !== 'boolean') ||
      (raw.metadataOnly === true && raw.prepareOnly !== true) || raw.thumbnail === true) deny(kind);
  const sessionId = value.searchParams.get('sessionId') ?? '';
  const messageId = value.searchParams.get('messageId') ?? '';
  const href = value.searchParams.get('href') ?? '';
  if (!idPattern.test(sessionId) || !idPattern.test(messageId) || !href || href.length > 4096) deny(kind);
  const filePath = kind === 'html' ? localHtmlPath(href) : audioPath(href);
  if (!filePath || filePath.includes('\0') || /^[\\/]{2}|^[\\/]\?\?[\\/]/.test(filePath) || !path.isAbsolute(filePath)) deny(kind);
  const ext = extension(filePath);
  const mimeType = kind === 'html' ? (isHtmlExtension(ext) ? 'text/html' : undefined) : audioMimeTypes.get(ext);
  if (!mimeType) deny(kind);
  return { kind, sessionId, messageId, href, filePath: path.resolve(filePath), ext, mimeType, metadataOnly: raw.prepareOnly === true };
}

function hasMarkdownLink(content: string, href: string): boolean {
  let value: unknown = content;
  try { value = JSON.parse(content); } catch { /* 旧版纯文本行 */ }
  const text = typeof value === 'string' ? value : record(value)?.text;
  if (typeof text !== 'string' || text.length > maxHistoryChars) return false;
  const tree = markdown.parse(text);
  const definitions = new Map<string, string>();
  visit(tree, 'definition', (node) => {
    if (!definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
  });
  let found = false;
  visit(tree, (node) => {
    if ((node.type === 'link' && node.url === href) ||
        (node.type === 'linkReference' && definitions.get(node.identifier) === href)) found = true;
  });
  return found;
}

function isInside(base: string, candidate: string): boolean {
  const relative = path.relative(base, candidate);
  return !!relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** Re-read persisted personal BOT history and retain the account boundary across async work. */
async function authorize(arg: unknown, assertDevice: () => void) {
  const input = request(arg);
  const { kind } = input;
  const owner = captureDataOwnerBroadcastScope();
  const db = getCurrentDbClientSnapshot();
  const account = getActiveAppSession();
  if (!db || account.mode !== 'cloud' || !account.dataOwnerId || db.userId !== account.dataOwnerId) deny(kind);
  const assertCurrent = () => {
    assertDevice();
    if (!isDataOwnerBroadcastScopeCurrent(owner) || getCurrentDbClientSnapshot() !== db) deny(kind);
  };
  assertCurrent();
  const userDataRoot = path.resolve(app.getPath('userData'));
  const ownerRoot = ownerScopedUserDataPath();
  const readWorkspace = async () => {
    assertCurrent();
    const [row] = await db.client.query<{
      workingDir: string | null; content: string; botId: string; hiddenAt: number | null; status: string;
    }>(`SELECT s.working_dir AS workingDir, m.content, b.id AS botId, b.hidden_at AS hiddenAt, b.status
        FROM messages m JOIN sessions s ON s.id = m.session_id
        JOIN bot_session_links l ON l.session_id = s.id JOIN bot_profiles b ON b.id = l.bot_id
        WHERE s.id = ? AND m.id = ? AND s.source = 'bot' AND l.role IN ('canonical', 'history')
          AND s.status IN ('active', 'archived') AND s.hidden_at IS NULL
          AND s.remote_host_id IS NULL AND s.agent_device_id IS NULL AND s.orca_role IS NULL
          AND m.role = 'assistant' AND m.rewind_at IS NULL AND length(m.content) <= ?
          AND (s.cleared_at IS NULL OR m.created_at > s.cleared_at) LIMIT 1`,
      [input.sessionId, input.messageId, maxHistoryChars]);
    assertCurrent();
    if (!row?.workingDir || !row.status || !isBotVisibleRemotely(row) || !hasMarkdownLink(row.content, input.href)) deny(kind);
    const workspace = path.join(botProfileDir(ownerRoot, row.botId), 'workspace');
    if (!path.isAbsolute(row.workingDir) || path.relative(workspace, row.workingDir) ||
        !isInside(userDataRoot, workspace) || !isInside(workspace, input.filePath)) deny(kind);
    return workspace;
  };
  return { input, userDataRoot, assertCurrent, readWorkspace };
}

/** Device-link retries and queued replies must not disclose bytes or an object key after history is cleared. */
export async function assertBotHistoryFileAvailable(arg: unknown): Promise<void> {
  const access = await authorize(arg, () => {});
  await access.readWorkspace();
}

export async function fetchBotHistoryFile(arg: unknown, assertDevice: () => void): Promise<MediaFetchResult> {
  const { input, userDataRoot, assertCurrent, readWorkspace } = await authorize(arg, assertDevice);
  const { kind } = input;
  const workspace = await readWorkspace();
  const blocklist = getSensitiveMediaBlocklist();
  if (!isPathAllowedAgainst(input.filePath, blocklist)) deny(kind);
  const canonicalRoot = await realpath(userDataRoot);
  const expectedWorkspace = path.join(canonicalRoot, path.relative(userDataRoot, workspace));
  const [realWorkspace, source] = await Promise.all([realpath(workspace), realpath(input.filePath)]);
  if (path.relative(expectedWorkspace, realWorkspace) || !isInside(realWorkspace, source) ||
      !isPathAllowedAgainst(source, blocklist) || (kind === 'html' && !isHtmlExtension(extension(source)))) deny(kind);
  assertCurrent();
  const handle = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const before = await handle.stat();
    const checked = await realpath(input.filePath);
    const named = await stat(checked);
    const maxBytes = kind === 'html' ? maxHtmlBytes : maxAudioBytes;
    if (!before.isFile() || before.nlink !== 1 || before.size <= 0 || before.size > maxBytes ||
        path.relative(source, checked) || named.ino !== before.ino || named.dev !== before.dev) deny(kind);
    assertCurrent();
    const metadata = { ossKey: '', mimeType: input.mimeType, size: before.size };
    if (input.metadataOnly) {
      if (await readWorkspace() !== workspace) deny(kind);
      return kind === 'html' ? metadata : { ...metadata, transferRequired: true };
    }
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) deny(kind);
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs ||
        (kind === 'audio' && sniffMediaMime(bytes) !== input.mimeType) || await readWorkspace() !== workspace) deny(kind);
    // HTML is for the paired controller's isolated preview. Never publish a cloud object for it.
    if (kind === 'html') return { ...metadata, inlineBase64: bytes.toString('base64') };
    const uploaded = await uploadBuffer(bytes, { ext: input.ext, contentType: input.mimeType, assertCurrent });
    if (await readWorkspace() !== workspace) deny(kind);
    return { ossKey: uploaded.key, mimeType: uploaded.contentType, size: uploaded.size };
  } finally {
    await handle.close();
  }
}

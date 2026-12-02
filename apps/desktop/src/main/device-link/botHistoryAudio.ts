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

const scheme = 'olume-bot-audio:';
const maxAudioBytes = 12 * 1024 * 1024;
const maxHistoryChars = 512 * 1024;
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const audioMimeTypes = new Map([
  ['mp3', 'audio/mpeg'], ['wav', 'audio/wav'], ['m4a', 'audio/mp4'], ['ogg', 'audio/ogg'],
]);
const markdown = unified().use(remarkParse);

function deny(): never {
  throw new Error('[NOT_FOUND] BOT audio is unavailable');
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function isBotHistoryAudioRequest(arg: unknown): boolean {
  const url = record(arg)?.url;
  return typeof url === 'string' && url.startsWith(scheme);
}

function request(arg: unknown) {
  const raw = record(arg);
  const value = typeof raw?.url === 'string' && raw.url.length <= 8192 ? URL.parse(raw.url) : null;
  if (!raw || !value || value.protocol !== scheme || value.hostname !== 'history' || value.username ||
      value.password || value.port || value.hash || value.pathname || value.searchParams.size !== 3 ||
      (raw.prepareOnly !== undefined && typeof raw.prepareOnly !== 'boolean') ||
      (raw.metadataOnly !== undefined && typeof raw.metadataOnly !== 'boolean') ||
      (raw.metadataOnly === true && raw.prepareOnly !== true) || raw.thumbnail === true) deny();
  const sessionId = value.searchParams.get('sessionId') ?? '';
  const messageId = value.searchParams.get('messageId') ?? '';
  const href = value.searchParams.get('href') ?? '';
  if (!idPattern.test(sessionId) || !idPattern.test(messageId) || href.length > 4096 ||
      !href.startsWith('xdt-audio://')) deny();
  const link = URL.parse(href);
  if (!link || link.hostname !== 'local' || link.username || link.password || link.port || link.hash ||
      (link.pathname !== '/' && link.pathname !== '') || link.searchParams.size !== 1) deny();
  const filePath = link.searchParams.get('path');
  if (!filePath || filePath.includes('\0') || /^[\\/]{2}|^[\\/]\?\?[\\/]/.test(filePath) || !path.isAbsolute(filePath)) deny();
  const ext = path.extname(filePath).slice(1).toLowerCase();
  const mimeType = audioMimeTypes.get(ext);
  if (!mimeType) deny();
  return { sessionId, messageId, href, filePath: path.resolve(filePath), ext, mimeType, metadataOnly: raw.prepareOnly === true };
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
  const owner = captureDataOwnerBroadcastScope();
  const db = getCurrentDbClientSnapshot();
  const account = getActiveAppSession();
  if (!db || account.mode !== 'cloud' || !account.dataOwnerId || db.userId !== account.dataOwnerId) deny();
  const assertCurrent = () => {
    assertDevice();
    if (!isDataOwnerBroadcastScopeCurrent(owner) || getCurrentDbClientSnapshot() !== db) deny();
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
    if (!row?.workingDir || !row.status || !isBotVisibleRemotely(row) || !hasMarkdownLink(row.content, input.href)) deny();
    const workspace = path.join(botProfileDir(ownerRoot, row.botId), 'workspace');
    if (!path.isAbsolute(row.workingDir) || path.relative(workspace, row.workingDir) ||
        !isInside(userDataRoot, workspace) || !isInside(workspace, input.filePath)) deny();
    return workspace;
  };
  return { input, userDataRoot, assertCurrent, readWorkspace };
}

/** Device-link retries and queued replies must not disclose a now-cleared message's object key. */
export async function assertBotHistoryAudioAvailable(arg: unknown): Promise<void> {
  const access = await authorize(arg, () => {});
  await access.readWorkspace();
}

export async function fetchBotHistoryAudio(arg: unknown, assertDevice: () => void): Promise<MediaFetchResult> {
  const { input, userDataRoot, assertCurrent, readWorkspace } = await authorize(arg, assertDevice);
  const workspace = await readWorkspace();
  const blocklist = getSensitiveMediaBlocklist();
  if (!isPathAllowedAgainst(input.filePath, blocklist)) deny();
  const canonicalRoot = await realpath(userDataRoot);
  const expectedWorkspace = path.join(canonicalRoot, path.relative(userDataRoot, workspace));
  const [realWorkspace, source] = await Promise.all([realpath(workspace), realpath(input.filePath)]);
  if (path.relative(expectedWorkspace, realWorkspace) || !isInside(realWorkspace, source) ||
      !isPathAllowedAgainst(source, blocklist)) deny();
  assertCurrent();
  const handle = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const before = await handle.stat();
    const checked = await realpath(input.filePath);
    const named = await stat(checked);
    if (!before.isFile() || before.nlink !== 1 || before.size <= 0 || before.size > maxAudioBytes ||
        path.relative(source, checked) || named.ino !== before.ino || named.dev !== before.dev) deny();
    assertCurrent();
    if (input.metadataOnly) {
      if (await readWorkspace() !== workspace) deny();
      return { ossKey: '', mimeType: input.mimeType, size: before.size, transferRequired: true };
    }
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) deny();
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs ||
        sniffMediaMime(bytes) !== input.mimeType || await readWorkspace() !== workspace) deny();
    const uploaded = await uploadBuffer(bytes, { ext: input.ext, contentType: input.mimeType, assertCurrent });
    if (await readWorkspace() !== workspace) deny();
    return { ossKey: uploaded.key, mimeType: uploaded.contentType, size: uploaded.size };
  } finally {
    await handle.close();
  }
}

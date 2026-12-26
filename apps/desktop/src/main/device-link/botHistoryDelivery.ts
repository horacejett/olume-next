// 复用 v0.1.206 的显式交付、文件版本和导出协议（Apache-2.0，Copyright 2026 XD Inc.）。
// 定位参数只指向持久化记录。路径和大小始终从桌面查询的成功回执中取得。
import { app } from 'electron';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath, stat, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { FILE_INLINE_MAX_BYTES, isScopedPeer, validFileVersion, type MediaFileExportRequest } from '@cindy/device-link';
import { parseMessageToolUse } from '@cindy/maker-shared/message-normalize';
import { extractTurnFiles, isDeliveryTool, toolFileUrl } from '@cindy/maker-shared/payload-summary';
import { isSessionDeviceId } from '../../shared/deepLinkSchemes.js';
import { getActiveAppSession, isAppSessionBoundaryPending, onAppSessionInvalidated, ownerScopedUserDataPath } from '../appSessionState.js';
import { getCurrentDbClientSnapshot } from '../localDb/client/current.js';
import { botProfileDir } from '../maker-ipc/botProfileFolder.js';
import { MAX_DELIVERY_BYTES, allowedDeliveryPath } from '../mcp-integrations/deliverFilesCore.js';
import { agentNetMediaCacheScope, captureAgentNetMediaGuard, withAgentNetMediaTarget } from './agentNetMediaRouting.js';
import { readFileVersion } from './fileVersion.js';
import { getDeviceLinkInvokeContext } from './invoke-context.js';
import type { MediaFetchResult } from './mediaFetch.js';
import { mediaFileExport, startMediaFileExport } from './mediaFileExportCore.js';
import { mimeOf, removeRemote, uploadLocalFile } from './mediaTransfer.js';
import { onRemoteControlAccessChanged } from './remoteControlAccess.js';
import { isSessionSharedTaskActive } from './sharedTaskDispatch.js';
import { toolResultFailed } from './sharedTaskFileReferences.js';
import { sharedTaskMediaId } from './sharedTaskMediaContext.js';

const scheme = 'olume-bot-delivery:';
const extensions = new Set(['pdf', 'txt', 'md', 'png', 'jpg', 'jpeg', 'docx', 'xlsx', 'pptx', 'zip']);
export const DELIVERY_UNAVAILABLE = '[NOT_FOUND] BOT file is unavailable';
function deny(): never { throw new Error(DELIVERY_UNAVAILABLE); }
function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function isBotDelivery(input: unknown): boolean {
  const url = record(input)?.url;
  return typeof url === 'string' && url.startsWith(scheme);
}

function parseRequest(input: unknown) {
  const arg = record(input);
  if (!arg || typeof arg.url !== 'string' || arg.url.length > 8192 || !arg.url.startsWith(scheme + '//history?') ||
      /[#\p{Cc}]/u.test(arg.url)) deny();
  const url = URL.parse(arg.url);
  if (!url || url.searchParams.size !== 6) deny();
  const { botId, sessionId, toolUseMessageId, messageId, deliveryIndex, name } = Object.fromEntries(url.searchParams);
  const ext = name && path.extname(name).slice(1).toLowerCase();
  if (!botId || !/^[\w-][\w.-]{0,127}$/.test(botId) || !sessionId || !toolUseMessageId || !messageId ||
      [sessionId, toolUseMessageId, messageId].some(id => !/^[\w.:-]{1,256}$/.test(id)) || messageId === toolUseMessageId ||
      !deliveryIndex || !/^(?:[0-9]|1\d)$/.test(deliveryIndex) || !name || name.trim() !== name || name.startsWith('.') ||
      /[\\/:*?"<>|\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name) || !ext || !extensions.has(ext)) deny();
  const request = record(arg.fileExport);
  if (arg.fileExport !== undefined) {
    if (!request || Object.keys(request).length !== 2 || Object.keys(arg).length !== 2) deny();
    if (request.action === 'start') {
      if (!validFileVersion(request.version)) deny();
    } else if (typeof request.action !== 'string' || !['status', 'accept', 'cancel'].includes(request.action) ||
        typeof request.transferId !== 'string' || !request.transferId) deny();
  } else if (arg.prepareOnly !== true || Object.keys(arg).some(k => !['url', 'prepareOnly', 'metadataOnly'].includes(k)) ||
      (arg.metadataOnly !== undefined && typeof arg.metadataOnly !== 'boolean')) deny();
  return { botId, sessionId, toolUseMessageId, messageId, index: Number(deliveryIndex), name, ext,
    metadataOnly: arg.metadataOnly === true, request: request as MediaFileExportRequest | undefined };
}

interface DeliveryRow {
  workingDir: string;
  linkId: string;
  mainSessionId: string;
  clearedAt: number | null;
  toolUseId: string;
  invocation: string;
  callMeta: string | null;
  receipt: string;
  resultMeta: string | null;
  calledAt: number;
  createdAt: number;
}

function validateMessage(content: unknown, rawMeta: string | null, id: string) {
  const value = record(content);
  const meta = rawMeta === null ? {} : record(JSON.parse(rawMeta));
  if (!value || (value.toolUseId != null && value.toolUseId !== id) || value.hookSource || value.isRedacted ||
      value.isStreaming || value.streaming || !meta || meta.toolResultIsError || meta.parentUuid || meta.parentToolUseId ||
      meta.parent_tool_use_id || meta.failedSamplingAttempt || meta.isStreaming || meta.streaming || meta.hookSource ||
      meta.imSource || meta.sourcePlugin || record(meta.origin)?.kind === 'scheduler' || meta.hidden || meta.isPrivate ||
      meta.remoteContentTruncated || meta.botPrivateReply || meta.sharedTaskAuthor) deny();
  return value;
}

type Snapshot = NonNullable<ReturnType<typeof getCurrentDbClientSnapshot>>;
async function readReceipt(db: Snapshot, input: ReturnType<typeof parseRequest>) {
  // 归档会把群、委派等链接也转为 history。只认原主对话，排除带路由或委派归属的旧会话。
  const row = await db.client.queryOne<DeliveryRow>(`
    SELECT s.working_dir AS workingDir, s.cleared_at AS clearedAt, l.id AS linkId, b.canonical_session_id AS mainSessionId,
      u.tool_use_id AS toolUseId, u.content AS invocation, u.agent_meta AS callMeta, u.created_at AS calledAt,
      r.content AS receipt, r.agent_meta AS resultMeta, r.created_at AS createdAt
    FROM sessions s JOIN bot_session_links l ON l.session_id = s.id JOIN bot_profiles b ON b.id = l.bot_id
    JOIN messages u ON u.session_id = s.id JOIN messages r ON r.session_id = s.id
    WHERE b.id = ? AND s.id = ? AND u.id = ? AND r.id = ?
      AND b.status = 'active' AND (b.hidden_at IS NULL OR b.hidden_at = 0)
      AND s.source = 'bot' AND s.hidden_at IS NULL AND s.remote_host_id IS NULL
      AND s.agent_device_id IS NULL AND s.orca_role IS NULL AND s.im_user_id IS NULL
      AND s.im_bot_context_id IS NULL AND s.feishu_open_id IS NULL AND s.feishu_bot_app_id IS NULL
      AND l.route_key IS NULL AND (
        (l.role='canonical' AND s.status='active' AND b.canonical_session_id=s.id AND l.archived_at IS NULL)
        OR (l.role='history' AND s.status='archived' AND b.canonical_session_id<>s.id AND EXISTS (
          SELECT 1 FROM bot_session_links c JOIN sessions main ON main.id=c.session_id
          WHERE c.session_id=b.canonical_session_id AND c.bot_id=b.id AND c.role='canonical' AND c.archived_at IS NULL
            AND main.source='bot' AND main.status='active' AND main.hidden_at IS NULL
            AND main.remote_host_id IS NULL AND main.agent_device_id IS NULL AND main.orca_role IS NULL)))
      AND NOT EXISTS (SELECT 1 FROM bot_delegations d WHERE d.child_session_id = s.id)
      AND u.role='tool_use' AND r.role='tool_result' AND r.tool_use_id=u.tool_use_id AND u.rowid < r.rowid
      AND u.rewind_at IS NULL AND r.rewind_at IS NULL AND u.created_at <= r.created_at
      AND (s.cleared_at IS NULL OR u.created_at > s.cleared_at)
      AND NOT EXISTS (SELECT 1 FROM messages m NOT INDEXED WHERE m.rowid>u.rowid AND m.rowid<r.rowid
        AND m.session_id=s.id AND m.tool_use_id=u.tool_use_id AND m.role IN ('tool_use','tool_result') AND m.rewind_at IS NULL)
      AND length(r.content) <= 16386`,
    [input.botId, input.sessionId, input.toolUseMessageId, input.messageId]);
  if (!row?.toolUseId?.trim() || !row.workingDir || !Number.isSafeInteger(row.createdAt)) deny();
  const invocation = validateMessage(JSON.parse(row.invocation), row.callMeta, row.toolUseId);
  const tool = parseMessageToolUse({ role: 'tool_use', content: invocation });
  const name = typeof invocation.mcpToolName === 'string' ? invocation.mcpToolName : tool.toolName;
  if (!isDeliveryTool(name)) deny();
  const stored = JSON.parse(row.receipt);
  const receipt = validateMessage(typeof stored === 'string' ? JSON.parse(stored) : stored, row.resultMeta, row.toolUseId);
  const records = receipt.xdt_delivered_files;
  if (receipt.ok !== true || receipt.errorCode || receipt.xdt_saved_files || toolResultFailed(receipt) ||
      !Array.isArray(records) || records.length > 20) deny();
  const files = extractTurnFiles(name, JSON.stringify(receipt));
  const file = files[input.index];
  if (files.length !== records.length || !file?.size || file.size > MAX_DELIVERY_BYTES || file.name !== input.name ||
      !path.isAbsolute(file.path) || file.url !== toolFileUrl(file.path) || !allowedDeliveryPath(file.path)) deny();
  return { file, workingDir: row.workingDir, createdAt: row.createdAt,
    identity: createHash('sha256').update(JSON.stringify([input.toolUseMessageId, input.messageId, input.index, row])).digest('hex') };
}

const checks = new WeakMap<object, { verify(): Promise<void>; assertCurrent(): void }>();
export function deliveryAccess(result: unknown) {
  if (!result || typeof result !== 'object') deny();
  return checks.get(result) ?? deny();
}

export async function fetchBotDelivery(arg: unknown, peer: string, assertDevice: () => void): Promise<MediaFetchResult> {
  const input = parseRequest(arg);
  const { botId, sessionId, toolUseMessageId, messageId, index, name, request, ext } = input;
  const db = getCurrentDbClientSnapshot();
  const account = getActiveAppSession();
  if (!db?.userId || account.mode !== 'cloud' || db.userId !== account.dataOwnerId ||
      !isSessionDeviceId(peer) || isScopedPeer(peer) || sharedTaskMediaId() || getDeviceLinkInvokeContext()?.sharedTask) deny();
  // 排队重发时已经离开入站请求的异步上下文，仍按原控制设备检查传输路由。
  const route = () => withAgentNetMediaTarget(peer, agentNetMediaCacheScope);
  const scope = route();
  const assertOwner = captureAgentNetMediaGuard(() => {
    const current = getActiveAppSession();
    if (isAppSessionBoundaryPending() || current.mode !== 'cloud' || current.dataOwnerId !== account.dataOwnerId ||
        current.generation !== account.generation || getCurrentDbClientSnapshot() !== db || scope !== route()) deny();
  });
  const assertCurrent = () => {
    assertDevice();
    assertOwner();
    if (isSessionSharedTaskActive(sessionId)) deny();
  };
  assertCurrent();
  // 后续动作只允许原授权设备和同一回执。即使已撤回，仍能取消正在传输的临时副本。
  const jobPeer = '::delivery::' + JSON.stringify([peer, botId, sessionId, toolUseMessageId, messageId, index, name]);
  const job = request && request.action !== 'start' ? mediaFileExport(jobPeer, request.transferId) : undefined;
  const empty = { ossKey: '', size: 0, mimeType: '' };
  if (request?.action === 'cancel' && job) {
    job.cancel();
    checks.set(empty, { assertCurrent, verify: async () => assertCurrent() });
    return empty;
  }
  try {
    return await serve();
  } catch (error) {
    job?.cancel();
    throw error;
  }

  async function serve(): Promise<MediaFetchResult> {
    if (!db) deny();
    const userData = path.resolve(app.getPath('userData'));
    const workspace = path.join(botProfileDir(ownerScopedUserDataPath(), botId), 'workspace');
    const expected = await readReceipt(db, input);
    assertCurrent();
    if (!path.isAbsolute(expected.workingDir) || path.relative(workspace, expected.workingDir)) deny();
    const source = expected.file.path;
    const checkFile = async <T>(consume: (handle: FileHandle, metadata: MediaFetchResult) => Promise<T>) => {
      assertCurrent();
      const root = path.join(await realpath(userData), path.relative(userData, workspace));
      const relative = path.relative(root, source);
      if (!relative || path.isAbsolute(relative) || relative.split(path.sep).some(part => part.startsWith('.') || /[\\:]|[. ]$/.test(part)) ||
          await realpath(workspace) !== root || await realpath(source) !== source) deny();
      const handle = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      try {
        const before = await handle.stat();
        if (!before.isFile() || before.nlink !== 1 || before.size !== expected.file.size ||
            Math.floor(Math.max(before.mtimeMs, before.ctimeMs)) > expected.createdAt) deny();
        const named = await stat(source);
        if (named.ino !== before.ino || named.dev !== before.dev || await realpath(source) !== source) deny();
        const identity = await readFileVersion(handle, source, before);
        const version = createHash('sha256').update(expected.identity).update(identity.version).digest('hex');
        if ((await readReceipt(db, input)).identity !== expected.identity) deny();
        assertCurrent();
        return await consume(handle, { ossKey: '', size: before.size, mimeType: mimeOf(ext), version,
          ...(identity.bytes ? { inlineBase64: identity.bytes.toString('base64') } : { supportsFileExport: true as const }) });
      } finally {
        await handle.close();
      }
    };
    const prepared = await checkFile(async (_handle, metadata) => metadata);
    const { inlineBase64, ...metadata } = prepared;
    const verify = async () => {
      await checkFile(async (_handle, current) => { if (current.version !== metadata.version) deny(); });
      assertCurrent();
    };
    const finish = (result: MediaFetchResult, transferId?: string) => {
      const assertActive = () => {
        assertCurrent();
        if (transferId) mediaFileExport(jobPeer, transferId);
      };
      assertActive();
      checks.set(result, { assertCurrent: assertActive, verify: async () => { await verify(); assertActive(); } });
      return result;
    };
    if (!request) {
      if (input.metadataOnly) return finish({ ...metadata, transferRequired: true });
      if (!inlineBase64 || metadata.size > FILE_INLINE_MAX_BYTES) deny();
      return finish(prepared);
    }
    if (request.action !== 'start') {
      if (!job) deny();
      if (request.action === 'status') return finish({ ...empty, ...await job.poll() }, request.transferId);
      await job.accept();
      return finish(empty);
    }
    if (!metadata.supportsFileExport || request.version !== metadata.version) deny();
    const transfer = startMediaFileExport({
      peer: jobPeer, metadata, assertCurrent, verify,
      onRevoke: cancel => {
        const session = onAppSessionInvalidated(cancel);
        const access = onRemoteControlAccessChanged(change => {
          if (change === 'all' || change.deviceId === peer) cancel();
        });
        return () => { access(); session(); };
      },
      upload: (signal, onProgress) => checkFile(async (handle, current) => {
        if (current.version !== metadata.version) deny();
        return uploadLocalFile(source, { pinnedFile: handle, assertCurrent, signal, onProgress, maxBytes: metadata.size });
      }),
      discard: key => { void removeRemote(key, assertOwner); },
    });
    return finish({ ...metadata, ...transfer }, transfer.transferId);
  }
}

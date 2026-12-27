import type { BotGroupErrorCode, BotGroupFailure, BotGroupSlowmodeScope } from '../../shared/botGroupChat.js';

/** Keep diagnostic codes and HTTP status, never exception text, URLs, paths or response bodies. */
export function chatErrorDiagnostic(error: unknown): { code: string; status?: number } {
  const value = error as { code?: unknown; message?: unknown; status?: unknown; name?: unknown } | null;
  const candidate = typeof value?.code === 'string' ? value.code : value?.message;
  const code = typeof candidate === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(candidate)
    ? candidate : value?.name === 'TimeoutError' || value?.name === 'AbortError' ? 'REQUEST_TIMEOUT' : 'UNKNOWN';
  return { code, ...(typeof value?.status === 'number' && Number.isInteger(value.status) ? { status: value.status } : {}) };
}

/**
 * A room reached through a bot-group entry point that is not a group (a 1:1 companion chat,
 * a channel) answers exactly like a missing room. The internal code stays in diagnostics only.
 */
export function missingGroupCode(code: string): string {
  return code === 'NOT_A_GROUP' ? 'CONVERSATION_NOT_FOUND' : code;
}

/** Stable localized categories for desktop and remote controllers; raw errors stay private. */
export function chatGroupFailure(error: unknown): BotGroupFailure {
  const { code: raw, status } = chatErrorDiagnostic(error);
  const code = missingGroupCode(raw);
  let errorCode: BotGroupErrorCode;
  if (['PLAN_OPEN', 'PLAN_CLOSED', 'MENTION_UNAVAILABLE', 'MEMBER_LIMIT', 'MEMBER_UNAVAILABLE', 'HOST_NOT_READY',
    'INVALID_ATTACHMENT', 'ATTACHMENT_UNAVAILABLE', 'ATTACHMENT_TOO_LARGE', 'MEDIA_UPLOAD_FAILED',
    'LIFECYCLE_UNAVAILABLE', 'LAST_OWNER', 'AUTH_REQUIRED', 'IMPORT_PENDING', 'REQUEST_TIMEOUT', 'REVISION_CONFLICT', 'QUOTE_UNAVAILABLE',
    'BOT_INVITE_FORBIDDEN', 'ALL_BOTS_MENTION_DISABLED', 'ALL_HUMANS_MENTION_FORBIDDEN', 'TOPIC_POST_FORBIDDEN', 'THREAD_SHARE_FORBIDDEN', 'SLOWMODE_LIMITED', 'TOPIC_LOCKED', 'TOPIC_LOCK_FORBIDDEN'].includes(code)) errorCode = code as BotGroupErrorCode;
  else if (code === 'CONVERSATION_NOT_FOUND' || code === 'OWNER_CHANGED') errorCode = 'NOT_FOUND';
  else if (['ROLE_REQUIRED', 'ACTOR_NOT_OWNED', 'OWNER_REQUIRED'].includes(code) || status === 403) errorCode = 'PERMISSION_DENIED';
  else if (status === 401) errorCode = 'AUTH_REQUIRED';
  else if (code === 'CHAT_UNAVAILABLE' || code === 'CHAT_ENDPOINT_UNAVAILABLE' || code === 'INVALID_CHAT_ENDPOINT' || ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(code)) errorCode = 'CHAT_UNAVAILABLE';
  else if (code === 'ETIMEDOUT' || code === 'ECONNRESET') errorCode = 'REQUEST_TIMEOUT';
  else if (code.startsWith('FILE_PEER_') || code.startsWith('DEVICE_LINK_')) errorCode = 'ATTACHMENT_UNAVAILABLE';
  else if (['INVALID_MEDIA_URL', 'MEDIA_STORAGE_UNAVAILABLE', 'UPLOAD_QUOTA', 'UPLOAD_MISMATCH', 'MEDIA_NOT_FOUND', 'UPLOAD_EXPIRED'].includes(code)) errorCode = 'MEDIA_UPLOAD_FAILED';
  else if (code === 'ENOENT' || code === 'EACCES') errorCode = 'INVALID_ATTACHMENT';
  else if (code === 'CONVERSATION_DISSOLVED') errorCode = 'GROUP_DISSOLVED';
  else if (code === 'CONVERSATION_ARCHIVED') errorCode = 'GROUP_ARCHIVED';
  else if (code === 'INVALID_INPUT' || code === 'INVALID_PARAMS') errorCode = 'INVALID_PARAMS';
  else errorCode = 'SERVICE_ERROR';
  const slowmode = errorCode === 'SLOWMODE_LIMITED' ? readSlowmodeRetryInfo(error) : {};
  return { ok: false, errorCode, message: errorCode, ...slowmode };
}

export class ChatResponseError extends Error {
  constructor(code: string, readonly status: number, readonly retryAt?: number, readonly details?: unknown,
    readonly serviceRetryAt?: number) { super(code); }
}

export function isSlowmodeLimitedError(error: unknown): boolean {
  return error instanceof ChatResponseError && error.message === 'SLOWMODE_LIMITED';
}

export function readSlowmodeRetryInfo(error: unknown, now = Date.now()): {
  retryAfterMs?: number;
  retryAt?: number;
  slowmodeScope?: BotGroupSlowmodeScope;
} {
  if (!(error instanceof ChatResponseError) || error.message !== 'SLOWMODE_LIMITED') return {};
  const details = error.details && typeof error.details === 'object' && !Array.isArray(error.details)
    ? error.details as Record<string, unknown>
    : undefined;
  const rawScope = details?.scope;
  const slowmodeScope: BotGroupSlowmodeScope | undefined = rawScope === 'topic_post' || rawScope === 'message'
    ? rawScope
    : undefined;
  let retryAt = typeof error.retryAt === 'number' && Number.isFinite(error.retryAt) ? error.retryAt : undefined;
  if (typeof details?.retryAt === 'number' && Number.isFinite(details.retryAt)) {
    retryAt = details.retryAt;
  } else if (typeof details?.retryAt === 'string') {
    const parsed = Date.parse(details.retryAt);
    if (Number.isFinite(parsed)) retryAt = parsed;
  }
  let retryAfterMs = typeof details?.retryAfterMs === 'number' && Number.isFinite(details.retryAfterMs) && details.retryAfterMs > 0
    ? Math.ceil(details.retryAfterMs)
    : undefined;
  if (retryAfterMs === undefined && retryAt !== undefined && retryAt > now) {
    retryAfterMs = Math.ceil(retryAt - now);
  }
  if (retryAt === undefined && retryAfterMs !== undefined) {
    retryAt = now + retryAfterMs;
  }
  return {
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    ...(retryAt !== undefined ? { retryAt } : {}),
    ...(slowmodeScope ? { slowmodeScope } : {}),
  };
}

export function rateLimitDeadline(error: unknown, fallbackMs: number, now = Date.now()): number | undefined {
  if (!(error instanceof ChatResponseError) || error.status !== 429 || isSlowmodeLimitedError(error)) return undefined;
  return Math.max(now + 1_000, error.retryAt ?? now + fallbackMs);
}

export const CHAT_REFRESHABLE_ERROR_CODES = new Set(['TOKEN_EXPIRED', 'INVALID_TOKEN', 'AUTH_REQUIRED']);
export const recoverableAuth = (error: ChatResponseError) => error.status === 401
  && (CHAT_REFRESHABLE_ERROR_CODES.has(error.message) || error.message === 'INVALID_CHAT_RESPONSE');
export const retryableResponse = (error: ChatResponseError) => !isSlowmodeLimitedError(error) && (recoverableAuth(error)
  || error.status >= 500 || [408, 429].includes(error.status));
/** A file this computer will never be able to send (chatServerMedia): retrying cannot help. */
const LOCAL_FILE_REFUSALS = new Set(['ATTACHMENT_TOO_LARGE', 'ATTACHMENT_UNAVAILABLE']);
/** Filesystem failures that may clear on their own; any other local read failure is permanent for this delivery. */
const TRANSIENT_FS_CODES = new Set(['EAGAIN', 'EBUSY', 'EINTR', 'EMFILE', 'ENFILE', 'ENOMEM', 'EIO']);
/** A delivery file this computer cannot read or send: refused once, never retried. */
export function fileRefusedHere(error: unknown): boolean {
  if (!(error instanceof Error) || error instanceof ChatResponseError) return false;
  if (LOCAL_FILE_REFUSALS.has(error.message)) return true;
  const { code, syscall } = error as { code?: unknown; syscall?: unknown };
  return typeof syscall === 'string' && typeof code === 'string' && !TRANSIENT_FS_CODES.has(code);
}

export function isPermanentAttachmentUploadError(error: unknown): boolean {
  if (fileRefusedHere(error)) return true;
  const { code, status } = chatErrorDiagnostic(error);
  if (['INVALID_MEDIA_URL', 'ERR_INVALID_URL'].includes(code)) return true;
  if (error instanceof ChatResponseError) {
    if (retryableResponse(error)) return false;
    if (['AUTH_REQUIRED', 'PERMISSION_DENIED', 'NOT_FOUND', 'GROUP_DISSOLVED', 'GROUP_ARCHIVED']
      .includes(chatGroupFailure(error).errorCode)) return false;
    return !['STALE_EXECUTOR', 'STALE_EXECUTION', 'EXECUTION_EXPIRED', 'OPERATION_CONFLICT'].includes(code);
  }
  return code === 'MEDIA_UPLOAD_FAILED' && status !== undefined
    && status >= 400 && status < 500 && ![408, 429].includes(status);
}

const uploadRetryDeadlines = new WeakMap<Error, number>();
export function rememberUploadRetryDeadline(error: Error, deadline: number): void {
  uploadRetryDeadlines.set(error, deadline);
}
export function chatRetryDeadline(error: unknown): number {
  if (!(error instanceof Error)) return 0;
  const deadline = ('serviceRetryAt' in error ? error.serviceRetryAt : undefined)
    ?? ('retryAt' in error ? error.retryAt : undefined);
  return Math.max(uploadRetryDeadlines.get(error) ?? 0,
    typeof deadline === 'number' && Number.isFinite(deadline) ? deadline : 0);
}

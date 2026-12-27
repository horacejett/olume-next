import { isIpcError, isIpcErrorCode, type IpcError } from './ipc-errors';

const IPC_ERROR_MESSAGE_RE = /(?:^|: Error: )\[([A-Z0-9_]+)\]\s*([\s\S]*)$/;

export function extractIpcError(err: unknown): IpcError | null {
  if (isIpcError(err)) {
    return { code: err.code, message: err.message };
  }
  if (!(err instanceof Error)) return null;
  const match = IPC_ERROR_MESSAGE_RE.exec(err.message);
  if (!match) return null;
  const code = match[1];
  if (!isIpcErrorCode(code)) return null;
  return { code, message: match[2] };
}

export function extractRemoteOptionalReadMiss(
  err: unknown,
  channel: string,
  options?: { allowMissingHandler?: boolean },
): string | null {
  const ipc = extractIpcError(err);
  let code: string | undefined = ipc?.code;
  let rawMessage: string | undefined = ipc?.message;
  if (!code && err instanceof Error) {
    const match = IPC_ERROR_MESSAGE_RE.exec(err.message);
    if (match) {
      code = match[1];
      rawMessage = match[2];
    }
  }
  if (!code || rawMessage === undefined) return null;
  const stripped = IPC_ERROR_MESSAGE_RE.exec(rawMessage);
  const message = (stripped && stripped[1] === code ? stripped[2] : rawMessage).trim();
  if (
    options?.allowMissingHandler !== false &&
    code === 'NOT_FOUND' &&
    message === `no local IPC handler for channel '${channel}'`
  ) {
    return `[NOT_FOUND] ${message}`;
  }
  if (
    (code === 'DEVICE_LINK_CHANNEL_NOT_ALLOWED' || code === 'CHANNEL_NOT_ALLOWED') &&
    message === `channel '${channel}' not allowed remotely`
  ) {
    return `[${code}] ${message}`;
  }
  return null;
}

const HOST_PROFILE_IN_USE_RE = /^(?:\[PRECONDITION_FAILED\]\s*)?HOST_PROFILE_IN_USE_BY_DESKTOP(_AT_START)?(?::|$)/;

export function hostProfileHoldI18nKey(err: unknown, use: 'send' | 'other' = 'other'): string | null {
  const ipcError = extractIpcError(typeof err === 'string' ? new Error(err) : err);
  if (ipcError?.code !== 'PRECONDITION_FAILED') return null;
  const match = HOST_PROFILE_IN_USE_RE.exec(ipcError.message);
  if (!match) return null;
  if (match[1]) return 'logic.errors.hostProfileInUseByDesktopAtStart';
  return use === 'send' ? 'logic.errors.hostProfileInUseByDesktop' : 'logic.errors.hostProfileInUseByDesktopRetry';
}

export const hostProfileInUseI18nKey = hostProfileHoldI18nKey;

export function mapIpcErrorToI18nKey(
  err: unknown,
  options?: { namespace?: string; fallback?: string },
): string {
  const held = hostProfileHoldI18nKey(err);
  if (held) return held;
  const ipcError = extractIpcError(err);
  if (!ipcError) return options?.fallback ?? 'ipcError.unknown';
  return `${options?.namespace ?? 'ipcError'}.${ipcError.code}`;
}

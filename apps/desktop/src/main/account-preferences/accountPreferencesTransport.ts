import { AccountPreferenceError, type AccountPreferenceRequest } from './accountPreferencesCore.js';

const REQUEST_TIMEOUT_MS = 10_000;
const refreshable = new Set(['TOKEN_EXPIRED', 'INVALID_TOKEN', 'AUTH_REQUIRED']);
const accountErrors = new Set([
  ...refreshable, 'ACCOUNT_UNAVAILABLE', 'REVISION_CONFLICT', 'OPERATION_CONFLICT',
  'INVALID_INPUT', 'PERMISSION_DENIED', 'NOT_FOUND', 'RATE_LIMITED', 'STORAGE_LIMIT',
]);
const inboxErrors = new Set([
  'INBOX_UNAVAILABLE', 'ORGANIZATION_REQUIRED', 'HUMAN_REQUIRED', 'NOT_HANDLING_DEVICE', 'DEVICE_REQUIRED',
  'CLAIM_LOST', 'INBOX_MESSAGE_NOT_FOUND', 'REPLY_TARGET_NOT_FOUND', 'INBOX_MESSAGE_SETTLED',
  'CARD_NOT_FOUND', 'CONTACT_CONFLICT', 'CONTACT_NOT_FOUND', 'CONTACT_REQUIRED',
]);

interface ChatAccountPorts {
  endpoint(): string | null;
  ownerScope(): string | null;
  getAccessToken(): string | null;
  refresh(): Promise<boolean>;
  outboundFetch(url: string, init: RequestInit, beforeDispatch: () => void): Promise<Response>;
}

// v192 accountPreferences.desktop。偏好与收件箱都以当前真人身份访问，不传 BOT 身份头。
export function createChatAccountRequest(ports: ChatAccountPorts): AccountPreferenceRequest {
  return async (path, init) => {
    const base = ports.endpoint()?.replace(/\/+$/, '');
    if (!base) throw new AccountPreferenceError('UNAVAILABLE');
    const owner = ports.ownerScope();
    if (!owner) throw new AccountPreferenceError('AUTH_REQUIRED');
    const assertCurrent = () => {
      init.assertCurrent?.();
      if (owner !== ports.ownerScope() || base !== ports.endpoint()?.replace(/\/+$/, '')) {
        throw new AccountPreferenceError('OWNER_CHANGED');
      }
    };

    const request = async (retried: boolean): Promise<unknown> => {
      assertCurrent();
      const token = ports.getAccessToken();
      if (!token) throw new AccountPreferenceError('AUTH_REQUIRED');
      const res = await ports.outboundFetch(`${base}/v1${path}`, {
        method: init.method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        redirect: 'error',
        cache: 'no-store',
      }, assertCurrent);
      const body = (await res.json().catch(() => null)) as { error?: { code?: unknown } } | null;
      assertCurrent();
      if (!res.ok) {
        const code = typeof body?.error?.code === 'string' ? body.error.code : 'FAILED';
        if (res.status === 401 && !retried && refreshable.has(code)) {
          const renewed = token !== ports.getAccessToken() || await ports.refresh().catch(() => false);
          assertCurrent();
          if (renewed) return request(true);
        }
        // 日志和上层状态机只需要已知错误码。拒绝将服务端回显的私有值带到本地。
        const known = accountErrors.has(code) || (path.startsWith('/inbox/') && inboxErrors.has(code));
        throw new AccountPreferenceError(known ? code : 'FAILED', res.status);
      }
      if (body === null) throw new AccountPreferenceError('INVALID_RESPONSE', res.status);
      return body;
    };

    return request(false);
  };
}

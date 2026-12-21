import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  endpoint: 'https://chat.example/' as string | null,
  token: 'token-1' as string | null,
  owner: 'one:1',
  cloud: true,
  switching: false,
  refresh: vi.fn(async () => true),
  fetch: vi.fn<(url: string, init: RequestInit, beforeDispatch?: () => void) => Promise<Response>>(),
}));

vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => h.owner,
  getActiveAppSession: () => ({ mode: h.cloud ? 'cloud' : 'local' }),
  isAppSessionBoundaryPending: () => h.switching,
}));
vi.mock('../../authManager.js', () => ({ getAccessToken: () => h.token, refresh: h.refresh }));
vi.mock('../../clientEndpointsService.js', () => ({ getClientEndpoint: () => h.endpoint }));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('../../maker-host/outbound-fetch.js', () => ({ outboundFetch: h.fetch }));

import { createDesktopAccountPreferences, requestDesktopChatAccount } from '../accountPreferences.desktop.js';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe('desktop account preferences', () => {
  beforeEach(() => {
    h.endpoint = 'https://chat.example/';
    h.token = 'token-1';
    h.owner = 'one:1';
    h.cloud = true;
    h.switching = false;
    h.refresh.mockReset().mockResolvedValue(true);
    h.fetch.mockReset();
  });

  it('asks the chat server as the signed-in account', async () => {
    h.fetch.mockResolvedValueOnce(json(200, [{ key: 'k', value: 7, revision: 2 }])).mockResolvedValueOnce(json(200, { revision: 3 }));
    const preferences = createDesktopAccountPreferences('test');
    await expect(preferences.read('k')).resolves.toEqual({ value: 7, revision: 2 });
    await expect(preferences.write('k', 8, 2)).resolves.toBe(3);
    const [readUrl, readInit] = h.fetch.mock.calls[0]!;
    expect(readUrl).toBe('https://chat.example/v1/preferences?key=k');
    expect(readInit.headers).toEqual({ authorization: 'Bearer token-1' });
    const [writeUrl, writeInit] = h.fetch.mock.calls[1]!;
    expect(writeUrl).toBe('https://chat.example/v1/preferences');
    expect(writeInit.headers).toEqual({ authorization: 'Bearer token-1', 'content-type': 'application/json' });
    expect(JSON.parse(String(writeInit.body))).toMatchObject({ key: 'k', expectedRevision: 2, value: 8 });
  });

  it('renews an expired token once and repeats the request with the new one', async () => {
    h.refresh.mockImplementation(async () => { h.token = 'token-2'; return true; });
    h.fetch.mockResolvedValueOnce(json(401, { error: { code: 'TOKEN_EXPIRED' } })).mockResolvedValueOnce(json(200, []));
    await expect(createDesktopAccountPreferences('test').read('k')).resolves.toEqual({ value: null, revision: 0 });
    expect(h.fetch.mock.calls.map(([, init]) => (init.headers as Record<string, string>).authorization))
      .toEqual(['Bearer token-1', 'Bearer token-2']);

    h.fetch.mockReset().mockImplementation(async () => json(401, { error: { code: 'INVALID_TOKEN' } }));
    await expect(createDesktopAccountPreferences('test').read('k')).rejects.toMatchObject({ code: 'INVALID_TOKEN', status: 401 });
    expect(h.fetch).toHaveBeenCalledTimes(2);
  });

  it('checks the guard after the transport prepares the request', async () => {
    let current = true;
    h.fetch.mockImplementationOnce(async (_url, _init, beforeDispatch) => {
      await Promise.resolve();
      current = false;
      beforeDispatch?.();
      return json(200, { revision: 1 });
    });
    const assertCurrent = () => { if (!current) throw new Error('CALLER_CHANGED'); };
    await expect(createDesktopAccountPreferences('test').write('k', 1, 0, assertCurrent)).rejects.toThrow('CALLER_CHANGED');
  });

  it('reports why a request could not be made or was refused', async () => {
    const preferences = createDesktopAccountPreferences('test');
    h.fetch.mockResolvedValueOnce(json(409, { error: { code: 'REVISION_CONFLICT' } })).mockResolvedValueOnce(new Response('oops', { status: 502 }));
    await expect(preferences.write('k', 1, 0)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });
    await expect(preferences.read('k')).rejects.toMatchObject({ code: 'FAILED', status: 502 });

    h.token = null;
    await expect(preferences.read('k')).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    h.endpoint = null;
    await expect(preferences.read('k')).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    expect(h.fetch).toHaveBeenCalledTimes(2);
  });

  it('rejects local mode, owner transitions and non-TLS desktop endpoints', async () => {
    const prefs = createDesktopAccountPreferences('test');
    h.cloud = false;
    await expect(prefs.read('k')).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    h.cloud = true;
    h.switching = true;
    await expect(prefs.read('k')).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    h.switching = false;
    h.endpoint = 'http://chat.example';
    await expect(prefs.read('k')).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it.each(['account', 'generation', 'endpoint'])('does not retry after a change to %s during refresh', async kind => {
    h.fetch.mockResolvedValueOnce(json(401, { error: { code: 'TOKEN_EXPIRED' } }));
    h.refresh.mockImplementationOnce(async () => {
      if (kind === 'endpoint') h.endpoint = 'https://other.example';
      else h.owner = kind === 'account' ? 'two:2' : 'one:2';
      return true;
    });
    await expect(createDesktopAccountPreferences('test').write('k', 9, 2)).rejects.toMatchObject({ code: 'OWNER_CHANGED' });
    expect(h.fetch).toHaveBeenCalledOnce();
  });

  it('discards stale replies even when the response is successful', async () => {
    h.fetch.mockImplementationOnce(async () => {
      h.owner = 'two:2';
      return json(200, [{ key: 'k', value: 'private' }]);
    });
    await expect(createDesktopAccountPreferences('test').read('k')).rejects.toMatchObject({ code: 'OWNER_CHANGED' });
  });

  it('keeps server codes only on their intended routes', async () => {
    const inboxCodes = ['INBOX_UNAVAILABLE', 'ORGANIZATION_REQUIRED', 'HUMAN_REQUIRED', 'NOT_HANDLING_DEVICE', 'DEVICE_REQUIRED',
      'CLAIM_LOST', 'INBOX_MESSAGE_NOT_FOUND', 'REPLY_TARGET_NOT_FOUND'];
    for (const code of inboxCodes) {
      h.fetch.mockImplementation(async () => json(409, { error: { code } }));
      await expect(requestDesktopChatAccount('/inbox/messages/1/claim', { method: 'POST', body: {} }))
        .rejects.toMatchObject({ code, status: 409 });
      await expect(createDesktopAccountPreferences('test').read('k')).rejects.toMatchObject({ code: 'FAILED' });
    }
    h.fetch.mockResolvedValueOnce(json(401, { error: { code: 'ACCOUNT_UNAVAILABLE' } }))
      .mockResolvedValueOnce(json(400, { error: { code: 'private', message: 'secret' } }));
    await expect(requestDesktopChatAccount('/inbox/settings', { method: 'GET' })).rejects.toMatchObject({ code: 'ACCOUNT_UNAVAILABLE' });
    expect(h.refresh).not.toHaveBeenCalled();
    await expect(requestDesktopChatAccount('/inbox/settings', { method: 'GET' })).rejects.toMatchObject({ code: 'FAILED' });
  });
});

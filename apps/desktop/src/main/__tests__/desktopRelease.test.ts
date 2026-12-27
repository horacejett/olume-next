import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

import { createDesktopChannel } from '../desktopRelease';

const request = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ net: { request } }));
vi.mock('../manifestService', () => ({}));
vi.mock('../logger', () => ({ createLogger: () => ({ info: vi.fn(), error: vi.fn() }) }));

const input = { packaged: true, personal: false, region: 'cn', currentVersion: '0.0.67', platformKey: 'darwin-arm64' };
function manifest(platformKey: string, version: string) {
  const stem = `${version}-${platformKey}`;
  const ext = platformKey.startsWith('darwin-') ? 'dmg' : 'exe';
  return { platformKey, app: { version, installer: {
    file: `desktop/${stem}/olume-next-${stem}.${ext}`, sha256: 'a'.repeat(64), size: 456,
  } } };
}
function respond(data: unknown, statusCode = 200) {
  request.mockImplementationOnce(() => {
    const req = Object.assign(new EventEmitter(), { end: () => {
      const res = Object.assign(new EventEmitter(), { statusCode });
      req.emit('response', res);
      res.emit('data', Buffer.from(JSON.stringify(data)));
      res.emit('end');
    }, abort: vi.fn() });
    return req;
  });
}

describe('independent desktop releases', () => {
  it.each(['darwin-arm64', 'darwin-x64', 'win32-x64', 'win32-arm64'])('checks only %s and offers a user-controlled download page', async (platformKey) => {
    const channel = createDesktopChannel({ ...input, platformKey })!;
    respond(manifest(platformKey, '0.0.100'));
    const check = channel.check();
    expect(channel.check()).toBe(check);
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({
      url: expect.stringMatching(new RegExp('^https://c[.]olume[.]cn/desktop-updates/manifest-' + platformKey + '[.]json[?]t=')),
      useSessionCookies: false, redirect: 'error',
    }));
    await expect(check).resolves.toEqual({
      status: 'available', version: '0.0.100', pageUrl: `https://c.olume.cn/desktop-updates/${platformKey}.html`,
    });
    respond(manifest(platformKey, '0.0.67'));
    expect((await channel.check()).status).toBe('current');
    respond(manifest(platformKey, '0.0.66'));
    expect((await channel.check()).status).toBe('empty');
  });
  it('never falls back to another platform or a wrong installer, and distinguishes no release from an outage', async () => {
    const channel = createDesktopChannel(input)!;
    respond(null, 404);
    expect(await channel.check()).toEqual({ status: 'empty' });
    respond(null, 503);
    expect(await channel.check()).toEqual({ status: 'unavailable' });
    const win = manifest('win32-x64', '0.0.68');
    const mac = manifest(input.platformKey, '0.0.68');
    for (const data of [win, { ...win, platformKey: input.platformKey },
      { ...mac, app: { ...mac.app, installer: { ...mac.app.installer, sha256: '' } } },
      manifest(input.platformKey, '0.0.67-beta'), null]) {
      respond(data);
      expect(await channel.check()).toEqual({ status: 'unavailable' });
    }
  });
  it('leaves other runtimes on their existing path', () => {
    for (const change of [{ personal: true }, { packaged: false }, { region: 'global' },
      { currentVersion: '0.0.0' }, { platformKey: 'linux-x64' }]) {
      expect(createDesktopChannel({ ...input, ...change })).toBeUndefined();
    }
  });
});

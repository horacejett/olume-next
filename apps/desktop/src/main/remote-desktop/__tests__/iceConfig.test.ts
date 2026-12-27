import { afterEach, expect, it, vi } from 'vitest';
import { desktopStunServers } from '@cindy/device-link';

const h = vi.hoisted(() => ({ relay: '', fetch: vi.fn() }));
vi.mock('../../device-link/deviceLinkApi.js', () => ({ deviceLinkApiFetch: h.fetch }));
vi.mock('../../device-link/selfHostedRelayRouting.js', () => ({
  activeSelfHostedRelay: () => h.relay ? { baseUrl: h.relay } : null,
}));
import { loadDesktopIceServers, loadDesktopVideoIceConfig } from '../iceConfig';

afterEach(() => {
  h.relay = '';
  h.fetch.mockReset();
  vi.useRealTimers();
});

it('keeps a missing TURN endpoint local to its relay and retries when the cache expires', async () => {
  vi.useFakeTimers();
  h.relay = 'https://a.example.test';
  h.fetch.mockRejectedValue({ status: 404 });
  await expect(loadDesktopVideoIceConfig('peer')).resolves.toEqual({ kind: 'stun' });
  await expect(loadDesktopIceServers()).resolves.toEqual(desktopStunServers());
  expect(h.fetch).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(600_000);
  await loadDesktopIceServers();
  expect(h.fetch).toHaveBeenCalledTimes(2);
  h.relay = 'https://b.example.test';
  await loadDesktopVideoIceConfig('peer');
  expect(h.fetch).toHaveBeenCalledTimes(3);
});

it('does not mark a replacement relay as missing after a late response from the previous route', async () => {
  h.relay = 'https://old.example.test';
  let reject!: (err: unknown) => void;
  h.fetch.mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }));
  const result = loadDesktopVideoIceConfig('peer');
  h.relay = 'https://new.example.test';
  reject({ status: 404 });
  await expect(result).resolves.toEqual({ kind: 'stun' });
  h.fetch.mockRejectedValueOnce({ status: 503 }).mockRejectedValueOnce({ status: 503 });
  await loadDesktopVideoIceConfig('peer');
  await loadDesktopVideoIceConfig('peer');
  expect(h.fetch).toHaveBeenCalledTimes(3);
});

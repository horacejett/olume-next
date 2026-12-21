import { expect, it, vi } from 'vitest';
import { createFeishuScope, runInScope } from '../moduleScope.js';
import * as wsClient from '../wsClient.js';

const { controller, construct } = vi.hoisted(() => ({
  controller: new AbortController(),
  construct: vi.fn(),
}));

vi.mock('@larksuiteoapi/node-sdk', () => {
  controller.abort(new Error('owner changed'));
  return { WSClient: construct };
});

it('revalidates the owner after loading the SDK and before opening a socket', async () => {
  const signal = controller.signal;
  const scope = createFeishuScope({
    host: null,
    requestGuard: { signal, assertCurrent: () => signal.throwIfAborted() },
  });
  expect(signal.aborted).toBe(false);
  await runInScope(scope, async () => {
    const starting = wsClient.start({ appId: 'cli_test', appSecret: 'test', service: 'feishu' });
    await expect(starting).rejects.toThrow('owner changed');
    expect(construct).not.toHaveBeenCalled();
    expect(wsClient.getCurrentStatus()).toBe('idle');
  });
});

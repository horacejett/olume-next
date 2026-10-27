import { describe, expect, it, vi } from 'vitest';
import { createGatewayBindingBridge } from '../gatewayBinding';

describe('绑定 preload 最小接口', () => {
  it('仅固定频道转发一次；拒绝后不自动重发密码', async () => {
    const invoke = vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>(async () => ({
      ok: false,
      code: 'RESULT_UNKNOWN',
    }));
    const bridge = createGatewayBindingBridge(invoke);
    await bridge.read();
    await bridge.submit({
      viewId: 'fixture',
      intent: 'replace',
      username: 'fixture',
      password: 'SYNTHETIC',
    });
    await bridge.cancel();
    expect(invoke.mock.calls.map(([channel]) => channel)).toEqual([
      'gateway-binding:read',
      'gateway-binding:submit',
      'gateway-binding:cancel',
    ]);
    expect(Object.keys(bridge)).toEqual(['read', 'submit', 'cancel']);
    invoke.mockRejectedValueOnce(new Error('IPC 已断开'));
    await expect(
      bridge.submit({
        viewId: 'fixture',
        intent: 'reauthorize',
        username: 'fixture',
        password: 'SYNTHETIC',
      }),
    ).rejects.toThrow('IPC 已断开');
    expect(invoke).toHaveBeenCalledTimes(4);
  });
});

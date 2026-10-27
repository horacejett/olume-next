import { describe, expect, it, vi } from 'vitest';
import { createDesktopAuthClient } from '../authServiceClient';
import { mapLoginProvidersLoadFailure } from '../authStartupGate';

describe('桌面登录服务入口', () => {
  it.each(['', '   '])('缺失地址返回可识别的不可用状态且不发请求 (%j)', (baseUrl) => {
    const fetch = vi.fn();
    let failure: unknown;
    try {
      createDesktopAuthClient({ baseUrl, fetch, region: 'cn', deviceId: 'fixture', clientType: 'desktop' });
    } catch (error) {
      failure = error;
    }
    expect(mapLoginProvidersLoadFailure(failure)).toMatchObject({
      success: false, code: 'UNSUPPORTED_CAPABILITY',
      state: { step: 'error', code: 'UNSUPPORTED_CAPABILITY' },
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('已配置服务仍走原 auth-client 的真实解析与网络错误语义', async () => {
    const fetch = vi.fn().mockRejectedValue(new TypeError('offline'));
    const client = createDesktopAuthClient({
      baseUrl: 'https://account.test.invalid', fetch, region: 'cn', deviceId: 'fixture', clientType: 'desktop',
    });
    await expect(client.getProviders()).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    expect(fetch).toHaveBeenCalledOnce();
  });
});

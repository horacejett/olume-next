import {
  CINDY_CLI_PROXY_BRIDGE_ENV_KEY,
  hasProxyEnvConfig,
  stripInheritedCliProxyBridgeEnv,
} from '@cindy/anthropic-compat-proxy';
import { ensureCliProxyBridge } from '../maker-host/cli-proxy-bridge.js';
import { resolveDesktopOutboundProxy } from '../maker-host/outbound-proxy-resolver.js';

// 只为已批准的本机 ACP 入口补全代理，普通插件保持既有环境白名单。
export function applyHarnessProxy(
  env: NodeJS.ProcessEnv,
  harnessProxy?: string,
): void {
  const hostEnv: NodeJS.ProcessEnv = { ...process.env };
  stripInheritedCliProxyBridgeEnv(hostEnv);
  const endpoints: NodeJS.ProcessEnv = {};
  const exclusions: NodeJS.ProcessEnv = {};
  const loopback = ['localhost', '127.0.0.1', '::1'];
  for (const key of ['no_proxy', 'NO_PROXY']) {
    const value = hostEnv[key];
    if (!value) continue;
    const entries = value.split(/[,\t ]+/).filter(Boolean);
    if (!entries.every(entry => /^[a-z0-9_.*:[\]-]+(?:\/\d{1,3})?$/i.test(entry))) return;
    exclusions[key] = [...new Set([...entries, ...loopback])].join(',');
  }
  for (const name of ['http_proxy', 'https_proxy']) {
    const keys = [name, name.toUpperCase()];
    if (keys.every(key => {
      const value = hostEnv[key];
      return !value || (/^https?:\/\/(?:[a-z0-9.-]+|\[[a-f0-9:.]+\])(?::\d+)?\/?$/i.test(value)
        && URL.canParse(value));
    })) {
      for (const key of keys) if (hostEnv[key]) endpoints[key] = hostEnv[key];
    }
  }
  if (harnessProxy && !hasProxyEnvConfig(hostEnv)) {
    endpoints.HTTPS_PROXY = harnessProxy;
    endpoints.https_proxy = harnessProxy;
    endpoints[CINDY_CLI_PROXY_BRIDGE_ENV_KEY] = harnessProxy;
  }
  if (!Object.keys(endpoints).length) return;
  const fallback = exclusions.no_proxy ?? exclusions.NO_PROXY ?? loopback.join(',');
  Object.assign(env, endpoints, {
    no_proxy: exclusions.no_proxy ?? fallback,
    NO_PROXY: exclusions.NO_PROXY ?? fallback,
  });
}

export function prepareLocalHarnessProxy(): Promise<string | undefined> | undefined {
  if (hasProxyEnvConfig()) return undefined;
  return ensureCliProxyBridge(resolveDesktopOutboundProxy).catch(() => undefined);
}

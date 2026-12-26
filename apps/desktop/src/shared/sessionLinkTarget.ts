import { isScopedPeer } from '@cindy/device-link';
import { isSessionDeviceId } from './deepLinkSchemes.js';

// 改编自 Cindy v0.1.206（Apache-2.0，Copyright 2026 XD Inc.）。
// 未携带参数返回 undefined，带有错误值返回 null。错误的消息锚点可忽略，歧义设备不能忽略。
export function parseSessionQueryParam(rawValue: string, key: 'message' | 'device'): string | null | undefined {
  const noHash = rawValue.split('#', 1)[0];
  const queryIdx = noHash.indexOf('?');
  if (queryIdx < 0) return undefined;
  let value: string | undefined;
  for (const pair of noHash.slice(queryIdx + 1).split('&')) {
    const eqIdx = pair.indexOf('=');
    const rawKey = eqIdx < 0 ? pair : pair.slice(0, eqIdx);
    if (rawKey !== key) {
      // An encoded device key must not hide a second origin or silently route locally.
      if (key === 'device' && rawKey.includes('%')) {
        try {
          if (decodeURIComponent(rawKey) === key) return null;
        } catch {
          continue;
        }
      }
      continue;
    }
    if (eqIdx < 0 || value !== undefined) return null;
    try {
      value = decodeURIComponent(pair.slice(eqIdx + 1));
      if (!value) return null;
      if (key === 'message') return value;
    } catch {
      return null;
    }
  }
  return value;
}

export function validDeviceSession(sessionId: string, deviceId: string): boolean {
  // 固定页面优先于动态路由，点段会在地址解析时被折叠。
  return isSessionDeviceId(deviceId) && !isScopedPeer(deviceId) && !!sessionId &&
    !['.', '..', 'boot', 'new', 'new-dialogue', 'scheduled'].includes(sessionId.toLowerCase());
}

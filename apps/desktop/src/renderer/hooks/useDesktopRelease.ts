import { useEffect, useSyncExternalStore } from 'react';

import { toast } from '@/lib/toast';
import type { DesktopRelease } from '../../shared/desktopRelease';

type Translate = (key: string, options?: { version: string }) => string;

// 启动、菜单和关于页共用本窗口的一次查询。复查时先撤掉旧下载入口，失败不沿用旧版本。
const listeners = new Set<() => void>();
let release: DesktopRelease | null = null;
let pending: Promise<DesktopRelease> | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function publish(value: DesktopRelease | null) {
  release = value;
  listeners.forEach((listener) => listener());
}

export function checkDesktopRelease(): Promise<DesktopRelease> {
  if (pending) return pending;
  pending = window.electronAPI.getDesktopRelease()
    .catch(() => ({ status: 'unavailable' } as const))
    .then((result) => {
      pending = undefined;
      publish(result);
      return result;
    });
  publish(null);
  return pending;
}

export function useDesktopRelease() {
  const result = useSyncExternalStore(subscribe, () => release);
  useEffect(() => {
    if (window.electronAPI.desktopReleaseEnabled) void checkDesktopRelease();
  }, []);
  return result;
}

export function desktopReleaseMessage(t: Translate, result: DesktopRelease | null) {
  switch (result?.status) {
    case undefined: return t('settings.about.harnessChecking');
    case 'available': return t('settings.about.desktopRelease.available', { version: result.version });
    case 'current': return t('titleBar.updateCheckToast.alreadyLatest');
    case 'empty': return t('settings.about.desktopRelease.empty');
    default: return t('titleBar.updateCheckToast.manifestFailed');
  }
}

/** pageUrl 只来自主进程按平台选定的发布页。下载和安装均由用户自行决定。 */
export async function openDesktopReleasePage(t: Translate, pageUrl: string) {
  try {
    if ((await window.electronAPI.openExternal(pageUrl)).success) return;
  } catch {
    // 与系统浏览器拒绝打开同样处理。
  }
  toast.error(t('settings.about.harnessUpstreamOpenFailed'));
}

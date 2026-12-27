import { checkDesktopRelease, desktopReleaseMessage, openDesktopReleasePage } from '@/hooks/useDesktopRelease';
import { isSecondaryWindow } from '@/lib/secondaryWindow';
import { isSidebarWindow } from '@/lib/sidebarWindow';
import { toast } from '@/lib/toast';
import type { DesktopRelease } from '../../shared/desktopRelease';

type Translate = (key: string, options?: { version: string }) => string;

const NOTIFIED_VERSION_KEY = 'olume:desktop-release-notified';
let checkedAtStartup = false;
let manualCheck: Promise<void> | undefined;

function announceRelease(t: Translate, result: DesktopRelease) {
  const message = desktopReleaseMessage(t, result);
  switch (result.status) {
    case 'available':
      toast.info(message, {
        duration: 10000,
        action: {
          label: t('settings.about.desktopRelease.download'),
          onClick: () => void openDesktopReleasePage(t, result.pageUrl),
        },
      });
      break;
    case 'current':
      toast.success(message, { duration: 3000 });
      break;
    case 'empty':
      toast.info(message, { duration: 4500 });
      break;
    default:
      toast.error(message);
  }
}

/** 只在主窗口首次进入工作台时后台检查。手动检查始终反馈，启动提醒按版本去重。 */
export async function checkDesktopReleaseOnStartup(t: Translate): Promise<void> {
  if (!window.electronAPI.desktopReleaseEnabled || isSecondaryWindow() || isSidebarWindow() || checkedAtStartup) return;
  checkedAtStartup = true;
  const result = await checkDesktopRelease();
  if (manualCheck || result.status !== 'available') return;
  try {
    if (localStorage.getItem(NOTIFIED_VERSION_KEY) === result.version) return;
    localStorage.setItem(NOTIFIED_VERSION_KEY, result.version);
  } catch {
    // 本地存储不可用时仍保证本窗口只提醒一次。
  }
  announceRelease(t, result);
}

export function checkForUpdateWithToast(t: Translate): Promise<void> {
  if (!window.electronAPI.desktopReleaseEnabled) return checkLegacyUpdate(t);
  manualCheck ??= checkDesktopRelease()
    .then((result) => announceRelease(t, result))
    .finally(() => { manualCheck = undefined; });
  return manualCheck;
}

async function checkLegacyUpdate(t: Translate): Promise<void> {
  const { result } = await window.electronAPI.checkForUpdate();
  switch (result) {
    case 'idle':
      toast.success(t('titleBar.updateCheckToast.alreadyLatest'));
      break;
    case 'downloading':
      toast.warning(t('titleBar.updateCheckToast.downloading'));
      break;
    case 'ready':
      toast.success(t('titleBar.updateCheckToast.ready'));
      break;
    case 'manifest_failed':
      toast.error(t('titleBar.updateCheckToast.manifestFailed'));
      break;
    case 'download_failed':
      toast.error(t('titleBar.updateCheckToast.downloadFailed'));
      break;
    case 'manual_download':
      toast.warning(t('titleBar.updateCheckToast.manualDownload'));
      break;
  }
}

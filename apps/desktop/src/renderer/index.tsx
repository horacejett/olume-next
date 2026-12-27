/**
 * Renderer 模块图分发入口。
 *
 * 资源用量窗口、右侧栏独立子窗口与主应用共用同一个受信任 HTML/origin，
 * 但从这里开始加载不同的模块图。判断必须发生在任何主应用静态依赖之前，
 * 否则 ESM 会先执行语音、诊断和设置初始化。
 */

import { restoreStoredLocale } from './lib/localePreference';

const urlParams = new URLSearchParams(window.location.search);
const isRemoteDesktopViewer = urlParams.get('remoteDesktopViewer') === '1';
const isRecordingPreview = urlParams.get('recordingPreview') === '1';
const isRegionScreenshot = urlParams.get('regionScreenshot') === '1';
const isRegionScreenshotEditor = urlParams.get('regionScreenshotEditor') === '1';
const isRegionScreenshotPin = urlParams.get('regionScreenshotPin') === '1';
const isResourceUsageWindow = urlParams.get('resourceUsageWindow') === '1';
const isSidebarWindow = urlParams.get('sidebarWindow') === '1';

// 只有专用 preload 暴露此接口，URL 参数不能选择 Host 身份。
const hostClient = window.olumeHostClient;
void (hostClient
  ? import('./host-client-entry').then(({ mountHostClient }) => mountHostClient(hostClient))
  : isRemoteDesktopViewer
  ? import('./remote-desktop-viewer-entry')
  : Promise.resolve(restoreStoredLocale()).then(() =>
      isResourceUsageWindow
        ? import('./resource-usage-entry')
        : isSidebarWindow
          ? import('./sidebar-window-entry')
          : isRecordingPreview
            ? import('./recording-preview-entry')
            : isRegionScreenshot || isRegionScreenshotEditor
              ? import('./region-screenshot-entry')
              : isRegionScreenshotPin
                ? import('./region-screenshot-pin-entry')
                : import('./main-entry'),
    )
).catch((error: unknown) => {
  if (hostClient) {
    document.body.textContent = '独立窗口加载失败，请关闭窗口后重新接入。';
    hostClient.presented(false);
    return;
  }
  // 入口加载失败发生在 React boundary 之前，仍通过统一 renderer logger 落盘。
  window.electronAPI?.logToMain?.(
    'error',
    'renderer/entry',
    `renderer entry load failed: ${error instanceof Error ? error.message : String(error)}`,
  );
});

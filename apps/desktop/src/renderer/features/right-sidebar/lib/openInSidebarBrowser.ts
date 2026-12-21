/** 默认新建浏览器标签。插件可按会话、身份和槽位或 URL 复用已有预览。 */
import { isDataOwnerPushStampCurrent } from '@/contexts/dataOwnerGeneration';
import { ensureSidebarTabWindowsStateReady, getSidebarTabWindowsState } from '@/lib/sidebarTabWindowState';
import type { RsbPluginPreview, RsbWindowCommandRouteResult } from '../../../../shared/rightSidebarWindow';
import { addTab, ensureHydrated, getBucket, patchTabState, setActiveTab, settleTabStateWrites } from '../store';
import type { SidebarTabPluginPreviewNavigation } from '../../../../shared/sidebarTabWindow';
import { peekBrowserTabNavigation, queueBrowserTabNavigation, settleBrowserTabNavigation } from './browserTabNavigation';
import { requestRightSidebarVisibility } from './sidebarCommands';
import { routeSidebarCommand } from './detachedSidebarRouting';
import { getPendingTabHandoff, isTabHostedHere } from './tabHosting';
import { isBrowserOpenablePath } from '../../../../shared/browserOpenableExts';

/**
 * 绝对路径 → file:// URL。macOS/Linux POSIX 路径与 Windows 盘符路径都支持:
 *   /Users/a b/x.html  → file:///Users/a%20b/x.html
 *   E:\out\页 面.html  → file:///E:/out/%E9%A1%B5%20%E9%9D%A2.html
 *
 * 逐段 encodeURIComponent 保证空格 / 中文 / `#` / `?` 都不会被 URL 解析器
 * 吃成 fragment / query;盘符的 `:` 被还原(URL path 段里的 `:` 合法)。
 */
export function pathToFileUrl(absPath: string): string {
  const normalized = absPath.replace(/\\/g, '/');
  const withLeadingSlash = normalized.startsWith('/') ? normalized : `/${normalized}`;
  const encoded = withLeadingSlash
    .split('/')
    .map((seg) => encodeURIComponent(seg).replace(/%3A/gi, ':'))
    .join('/');
  return `file://${encoded}`;
}

/**
 * file:// URL → 本机绝对路径。与 pathToFileUrl 互逆:
 *   file:///Users/a%20b/x.html  → /Users/a b/x.html
 *   file:///E:/out/index.html   → E:\out\index.html (win32 风格分隔)
 *
 * 仅接受无凭证、无端口且 authority 为空或 localhost 的本地 file URL；只取
 * pathname(忽略 hash / query)，非 file:、远端 authority 或解析失败 → null。
 */
export function fileUrlToAbsPath(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'file:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.hostname && parsed.hostname !== 'localhost') return null;
  if (parsed.port) return null;
  let pathname: string;
  try {
    pathname = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  // Windows: URL pathname 形如 `/E:/out/x.html`,剥掉前导 `/` 并还原 `\`。
  if (/^\/[A-Za-z]:[\\/]/.test(pathname)) {
    pathname = pathname.slice(1).replace(/\//g, '\\');
  }
  return pathname || null;
}

/** 当前页是否为本地 HTML 文件预览(file:// + html/htm)。 */
export function isLocalHtmlFileUrl(url: string): boolean {
  const abs = fileUrlToAbsPath(url);
  return abs !== null && isBrowserOpenablePath(abs);
}

export interface OpenUrlInSidebarBrowserOptions {
  /** 预览由插件触发，即便复用弹出的窗口也不请求原生焦点。 */
  userInitiated?: boolean;
  pluginPreview?: RsbPluginPreview;
  /** 目标窗口接收 main 已路由的命令后直接执行。 */
  forwarded?: true;
}

type SidebarBrowserOpenResult = Exclude<RsbWindowCommandRouteResult, 'attached'> | 'opened';

function previewUrlKey(url: string): string | undefined {
  try {
    return new URL(url).href;
  } catch {
    return undefined;
  }
}

interface PluginPreviewTabState {
  url?: string;
  pluginPreview?: { instanceId: string; dataOwnerId: string | null; slot?: string };
}

function matchesPluginPreview(
  tab: ReturnType<typeof getBucket>['tabs'][number],
  pluginPreview: RsbPluginPreview,
): boolean {
  if (tab.kind !== 'web-browser' || !tab.state || typeof tab.state !== 'object') return false;
  const { pluginPreview: identity } = tab.state as PluginPreviewTabState;
  return identity?.instanceId === pluginPreview.instanceId &&
    identity.dataOwnerId === pluginPreview.ownerStamp.dataOwnerId;
}

export async function updatePluginPreviewBrowserTab(
  tabId: string,
  { sessionId, url, pluginPreview }: SidebarTabPluginPreviewNavigation,
  isCurrent: () => boolean,
): Promise<void> {
  const canNavigate = () => isCurrent() && isDataOwnerPushStampCurrent(pluginPreview.ownerStamp) && isTabHostedHere(tabId);
  if (!canNavigate()) return;
  const tab = getBucket(sessionId).tabs.find((item) => item.id === tabId);
  if (!tab || !matchesPluginPreview(tab, pluginPreview)) return;
  const state = tab.state as PluginPreviewTabState;
  const currentSlot = state.pluginPreview?.slot;
  if (typeof currentSlot === 'string' && currentSlot !== pluginPreview.slot) return;
  const previousUrl = state.url ?? '';
  const urlChanged = (previewUrlKey(previousUrl) ?? previousUrl) !== (previewUrlKey(url) ?? url);
  if (!pluginPreview.slot && urlChanged) return;
  const needsIdentityUpdate = Boolean(pluginPreview.slot && currentSlot !== pluginPreview.slot);
  const needsWrite = urlChanged || needsIdentityUpdate;
  const navigation = urlChanged || pluginPreview.reload
    ? queueBrowserTabNavigation(tabId, urlChanged ? url : previousUrl, { reloadIfSame: pluginPreview.reload, deferred: needsWrite })
    : undefined;
  if (!needsWrite) return;
  try {
    await patchTabState(sessionId, tabId, (current) => ({
      ...(current as PluginPreviewTabState),
      ...(urlChanged ? { url, title: '', favicon: null, isAudible: false } : {}),
      pluginPreview: {
        instanceId: pluginPreview.instanceId,
        dataOwnerId: pluginPreview.ownerStamp.dataOwnerId,
        slot: pluginPreview.slot,
      },
    }));
  } catch (error) {
    if (navigation && peekBrowserTabNavigation(tabId) === navigation) {
      await settleTabStateWrites(sessionId, tabId);
      const restored = getBucket(sessionId).tabs.find((item) => item.id === tabId);
      const rollbackUrl = canNavigate() ? (restored?.state as PluginPreviewTabState | undefined)?.url : undefined;
      settleBrowserTabNavigation(tabId, navigation, false, rollbackUrl);
    }
    throw error;
  }
  if (navigation) settleBrowserTabNavigation(tabId, navigation, canNavigate());
}

export async function openUrlInSidebarBrowser(
  sessionId: string,
  url: string,
  options: OpenUrlInSidebarBrowserOptions = {},
): Promise<SidebarBrowserOpenResult> {
  const { pluginPreview } = options;
  const isCurrent = () => !pluginPreview || isDataOwnerPushStampCurrent(pluginPreview.ownerStamp);
  if (!isCurrent()) return 'stale-context';
  const userInitiated = !pluginPreview && options.userInitiated !== false;
  const routeResult = options.forwarded ? 'attached' : await routeSidebarCommand(
    {
      type: 'open-web-browser',
      sessionId,
      url,
      ...(pluginPreview ? { pluginPreview } : {}),
    },
    { userInitiated },
  );
  if (!isCurrent()) return 'stale-context';
  if (routeResult !== 'attached') {
    if (routeResult === 'routed') requestRightSidebarVisibility('open', { sessionId, userInitiated });
    return routeResult;
  }
  await ensureHydrated(sessionId);
  if (!isCurrent()) return 'stale-context';
  const pluginIdentity = pluginPreview && {
    instanceId: pluginPreview.instanceId,
    dataOwnerId: pluginPreview.ownerStamp.dataOwnerId,
    ...(pluginPreview.slot ? { slot: pluginPreview.slot } : {}),
  };
  const slotKey = pluginPreview?.slot;
  const urlKey = !slotKey && pluginPreview?.reuseExisting ? previewUrlKey(url) : undefined;
  if (pluginPreview && (slotKey || urlKey)) {
    await ensureSidebarTabWindowsStateReady();
    if (!isCurrent()) return 'stale-context';
    const conflictingTabIds = new Set<string>();
    while (true) {
      const bucket = getBucket(sessionId);
      const windows = getSidebarTabWindowsState();
      const previews = bucket.tabs.filter((tab) => !conflictingTabIds.has(tab.id) && matchesPluginPreview(tab, pluginPreview));
      const getPreviewState = (tab: (typeof previews)[number]) => tab.state as PluginPreviewTabState;
      const getSlot = (tab: (typeof previews)[number]) => {
        const window = windows[tab.id];
        const claim = window?.previewSlot;
        if (window?.sessionId === sessionId && claim?.instanceId === pluginPreview.instanceId &&
            isDataOwnerPushStampCurrent(claim.ownerStamp)) return claim.slot;
        return getPreviewState(tab).pluginPreview?.slot;
      };
      const legacy = previews.filter((tab) => typeof getSlot(tab) !== 'string');
      const match = slotKey
        ? previews.find((tab) => getSlot(tab) === slotKey) ?? legacy.at(-1)
        : legacy.find((tab) => {
          const candidateUrl = getPreviewState(tab).url;
          return typeof candidateUrl === 'string' && previewUrlKey(candidateUrl) === urlKey;
        });
      if (!match) break;

      const handoff = getPendingTabHandoff(match.id);
      if (handoff) {
        await Promise.allSettled([handoff]);
        if (!isCurrent()) return 'stale-context';
        continue;
      }
      if (!isTabHostedHere(match.id) && (slotKey || pluginPreview.reload)) {
        const routed = await window.electronAPI.sidebarTabWindow.focus(match.id, {
          userInitiated: false,
          statePatch: { pluginPreviewNavigation: { sessionId, url, pluginPreview } },
        });
        if (!isCurrent()) return 'stale-context';
        if (routed === 'preview-slot-conflict') {
          conflictingTabIds.add(match.id);
          continue;
        }
        return routed === true ? 'routed' : 'stale-context';
      }
      await updatePluginPreviewBrowserTab(match.id, { sessionId, url, pluginPreview }, isCurrent);
      if (!isCurrent()) return 'stale-context';
      await setActiveTab(sessionId, match.id, { userInitiated: false });
      if (!isCurrent()) return 'stale-context';
      requestRightSidebarVisibility('open', { sessionId, userInitiated });
      return 'opened';
    }
  }
  await addTab(sessionId, 'web-browser', {
    url,
    title: '',
    favicon: null,
    isAudible: false,
    ...(pluginIdentity ? { pluginPreview: pluginIdentity } : {}),
  });
  if (!isCurrent()) return 'stale-context';
  requestRightSidebarVisibility('open', { sessionId, userInitiated });
  return 'opened';
}

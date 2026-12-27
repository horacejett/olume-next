// @vitest-environment jsdom
/**
 * v0.1.206 AboutSection.appUpdateCheck + checkForUpdateWithToast 用例适配。
 * 旧用例只验证热更和重启。独立通道只要返回一次 available，进入关于、菜单或
 * 数据库恢复页均不得自动下载或重启。unit 用真实组件和内存 IPC，不接触安装包。
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LocalDbFatalScreen } from '@/components/error/LocalDbFatalScreen';
import { checkDesktopReleaseOnStartup, checkForUpdateWithToast } from '@/lib/checkForUpdateWithToast';
import { AboutSection } from '../AboutSection';

const toast = vi.hoisted(() => ({
  info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn(),
}));
const t = (key: string, values?: { version?: string }) =>
  values?.version ? `${key}:${values.version}` : key;

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'zh-CN' }, t }) }));
vi.mock('../../../../shared/brandRegion', () => ({ CURRENT_CINDY_REGION: 'cn' }));
vi.mock('@/lib/toast', () => ({ toast }));
vi.mock('@/hooks/useAnalyticsSettings', () => ({ useAnalyticsSettings: () => ({ state: { loading: false } }) }));
vi.mock('@/hooks/useLogUploadSettings', () => ({ useLogUploadSettings: () => ({ state: { loading: false } }) }));
vi.mock('@/hooks/useExperimentalFeatures', () => ({ useExperimentalFlag: () => ({ enabled: false, setEnabled: vi.fn() }) }));
vi.mock('@/components/ui/confirm-dialog-provider', () => ({ useConfirmDialog: () => ({ confirm: vi.fn() }) }));
vi.mock('@/components/log-support/LogSupportActions', () => ({ OpenLogsRow: () => null, UploadLogsRow: () => null }));
vi.mock('../PiKernelVersionRow', () => ({ PiKernelVersionRow: () => null }));

const available = {
  status: 'available', version: '0.0.68', pageUrl: 'https://c.olume.cn/desktop-updates/darwin-arm64.html',
};
const download = 'settings.about.desktopRelease.download';
const check = 'titleBar.menuItems.checkForUpdates';
const getDesktopRelease = vi.fn();
const openExternal = vi.fn();
const checkForUpdate = vi.fn();
const relaunchToUpdate = vi.fn();

describe('桌面安装包更新', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getDesktopRelease.mockResolvedValue(available);
    openExternal.mockResolvedValue({ success: true });
    window.electronAPI = {
      desktopReleaseEnabled: true,
      appDisplayVersion: '0.0.67',
      appDisplayVersionDetail: '0.0.67 (arm64)',
      getDesktopRelease, openExternal, checkForUpdate, relaunchToUpdate,
      maker: { agent: { getBinaryVersion: async () => ({ version: '1.0.0' }) } },
    } as unknown as ElectronAPI;
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    window.history.replaceState(null, '', '/');
    Reflect.deleteProperty(window, 'electronAPI');
  });

  it('显示当前版本与可用版本，只有点击下载入口时才打开本平台发布页', async () => {
    render(<AboutSection />);
    expect(screen.getByText('0.0.67')).toBeTruthy();
    expect(screen.queryByRole('switch', { name: 'settings.about.autoUpdateLabel' })).toBeNull();
    const button = await screen.findByRole('button', { name: download });
    expect(screen.getByText('settings.about.desktopRelease.available:0.0.68')).toBeTruthy();
    expect(openExternal).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(available.pageUrl);
    expect(checkForUpdate).not.toHaveBeenCalled();
    expect(relaunchToUpdate).not.toHaveBeenCalled();
  });

  it('复查撤掉过期入口，区分未发布和离线，恢复后可查看当前版本日志', async () => {
    render(<AboutSection />);
    await screen.findByRole('button', { name: download });
    const button = screen.getByRole('button', { name: check });
    getDesktopRelease.mockResolvedValueOnce({ status: 'empty' }).mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(button);
    expect(screen.queryByRole('button', { name: download })).toBeNull();
    expect((button as HTMLButtonElement).disabled).toBe(true);
    await screen.findByText('settings.about.desktopRelease.empty');
    fireEvent.click(button);
    await screen.findByText('titleBar.updateCheckToast.manifestFailed');
    const pageUrl = 'https://c.olume.cn/desktop-updates/win32-x64.html';
    getDesktopRelease.mockResolvedValueOnce({ status: 'current', version: '0.0.67', pageUrl });
    fireEvent.click(button);
    const notes = await screen.findByRole('button', { name: 'sidebar.user.viewReleaseNotes' });
    openExternal.mockResolvedValueOnce({ success: false });
    await act(async () => fireEvent.click(notes));
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(pageUrl);
    expect(toast.error).toHaveBeenCalledWith('settings.about.harnessUpstreamOpenFailed');
    expect(checkForUpdate).not.toHaveBeenCalled();
  });

  it('主窗口独立通道启动只提醒一次，手动检查仍可打开更新页', async () => {
    window.electronAPI.desktopReleaseEnabled = false;
    await checkDesktopReleaseOnStartup(t);
    window.electronAPI.desktopReleaseEnabled = true;
    for (const url of ['?secondaryWindow=1', '?sidebarWindow=1']) {
      window.history.replaceState(null, '', url);
      await checkDesktopReleaseOnStartup(t);
    }
    expect(getDesktopRelease).not.toHaveBeenCalled();
    window.history.replaceState(null, '', '/');
    await Promise.all([checkDesktopReleaseOnStartup(t), checkDesktopReleaseOnStartup(t)]);
    expect(getDesktopRelease).toHaveBeenCalledOnce();
    expect(localStorage.getItem('olume:desktop-release-notified')).toBe(available.version);
    expect(toast.info).toHaveBeenCalledOnce();
    const first = checkForUpdateWithToast(t);
    expect(checkForUpdateWithToast(t)).toBe(first);
    await first;
    expect(toast.info).toHaveBeenCalledTimes(2);
    expect(openExternal).not.toHaveBeenCalled();
    toast.info.mock.calls[1][1].action.onClick();
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(available.pageUrl);
    expect(checkForUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ['empty', 'info', 'settings.about.desktopRelease.empty'],
    ['unavailable', 'error', 'titleBar.updateCheckToast.manifestFailed'],
    ['current', 'success', 'titleBar.updateCheckToast.alreadyLatest'],
  ] as const)('菜单给出 %s 的准确结果，无下载操作', async (status, variant, key) => {
    getDesktopRelease.mockResolvedValueOnce({ ...available, status });
    await checkForUpdateWithToast(t);
    expect(toast[variant].mock.calls[0][0]).toBe(key);
    expect(toast[variant].mock.calls[0][1]?.action).toBeUndefined();
    expect(checkForUpdate).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('数据库恢复页忽略旧热更状态，保留用户主动打开发布页的入口', async () => {
    window.electronAPI.getUpdateStatus = vi.fn().mockResolvedValue({ status: 'ready' });
    window.electronAPI.onUpdateStatus = vi.fn(() => () => {});
    render(<LocalDbFatalScreen />);
    const button = await screen.findByRole('button', { name: download });
    expect(openExternal).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(available.pageUrl);
    expect(window.electronAPI.getUpdateStatus).not.toHaveBeenCalled();
    expect(relaunchToUpdate).not.toHaveBeenCalled();
  });
});

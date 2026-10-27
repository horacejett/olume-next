// OLUME 修改：独立产品的区域目录及显式隔离覆写（2026-10-28）。
import { describe, expect, it } from 'vitest';
import { resolveRegionUserDataDirName } from '../regionUserData';

describe('resolveRegionUserDataDirName', () => {
  const argv = ['OLUMENext.exe'];

  it.each([true, false])('packaged=%s 时使用独立区域目录', (isPackaged) => {
    // global 与 productName 同名，保留 Electron 默认目录；其余地区显式覆写。
    expect(resolveRegionUserDataDirName({ isPackaged, region: 'global', argv })).toBeNull();
    expect(resolveRegionUserDataDirName({ isPackaged, region: 'cn', argv })).toBe('OLUMENextCN');
    expect(resolveRegionUserDataDirName({ isPackaged, region: 'dev', argv })).toBe('OLUMENextDev');
  });

  it.each([
    ['OLUMENext.exe', '--user-data-dir=C:\\tmp\\olume-smoke'],
    ['OLUMENext.exe', '--user-data-dir', 'C:\\tmp\\olume-smoke'],
  ])('尊重显式 Chromium profile: %j', (...args) => {
    expect(resolveRegionUserDataDirName({ isPackaged: true, region: 'cn', argv: args })).toBeNull();
  });

  it('环境覆写由 devCliFlags 处理，此处仍提供区域基线', () => {
    expect(resolveRegionUserDataDirName({
      isPackaged: false, region: 'cn', argv, envUserDataDir: '/tmp/custom-profile',
    })).toBe('OLUMENextCN');
  });
});

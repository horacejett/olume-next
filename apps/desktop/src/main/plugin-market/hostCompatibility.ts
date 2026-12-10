import { supportsCindyVersion } from '@cindy/plugin-protocol';

// 社区市场已用固定上游 727afb1ad6902176e2ec55254154b900c489a998 验证 v0.1.121
// 清单、下载和安装链路。仅在更高版本的 Host 能力经同等验证后提高此级别。
export const OLUME_PLUGIN_VERSION_HEADER = 'x-olume-version';

export const OLUME_PLUGIN_HOST_COMPATIBILITY_VERSION = '0.1.121';

export const OLUME_PLUGIN_HOST_FEATURES_HEADER = 'x-olume-host-features';
export const OLUME_LEGACY_DESKTOP_PLUGINS = 'legacy-desktop-plugins-v1';

export function olumePluginHostFeatures(
  versions: { node: string; electron?: string } = process.versions,
): string | undefined {
  if (!versions.electron) return undefined;
  // Use the embedded runtime, not a separately installed Node on the workstation.
  const major = Number(versions.node.split('.')[0]);
  const minimum = ({ 22: '22.23.4', 24: '24.22.1' } as Partial<Record<number, string>>)[major]
    ?? (major >= 26 ? '26.12.1' : undefined);
  if (minimum && supportsCindyVersion(versions.node, minimum)) return OLUME_LEGACY_DESKTOP_PLUGINS;
  return undefined;
}

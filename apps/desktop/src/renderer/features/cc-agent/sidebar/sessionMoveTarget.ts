import type { FolderPickerOption } from '@/components/new-chat/FolderPickerPopover';
import type { Session } from '@/lib/ccAgent.types';
import type { HostProjectAliasesSnapshot } from '@cindy/maker-shared/project-alias-sync';
import { normalizeProjectAliases, projectIdentityKey, projectKeyComparisonKey } from '../lib/projectGrouping';
import { buildProjectKeyComparisonSet } from '../lib/sidebarProjectVisibility';

export type SessionMoveTarget =
  | { kind: 'project'; workingDir: string }
  | { kind: 'browseProject' }
  | { kind: 'newProject'; returnFocus?: () => void }
  | { kind: 'dialogue' };

export function localTaskForMove(rows: readonly Session[], sessionId: string) {
  return rows.find(row => row.id === sessionId && !row.deviceLinkDeviceId && !row.remoteHostId);
}

// 沿用上游 useProjectPickerOptions 的别名规则，仅过滤本机移动候选，不影响草稿和自动化。
export function taskProjectOptions(
  options: readonly FolderPickerOption[],
  hiddenKeys: ReadonlySet<string>,
  aliases: HostProjectAliasesSnapshot['aliases'] | undefined,
  platform: string,
): FolderPickerOption[] {
  const hidden = buildProjectKeyComparisonSet(hiddenKeys, platform);
  const names = normalizeProjectAliases(new Map(aliases?.map(row => [row.projectKey, row.alias])), platform);
  const visible: FolderPickerOption[] = [];
  for (const option of options) {
    if (option.remoteDevice) continue;
    const key = projectIdentityKey('local', option.path, null);
    const comparison = projectKeyComparisonKey(key, platform) ?? key;
    if (hidden.has(comparison)) continue;
    const name = names.get(comparison);
    visible.push(name ? { ...option, name } : option);
  }
  return visible;
}

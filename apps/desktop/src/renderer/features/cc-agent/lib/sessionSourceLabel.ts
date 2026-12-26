import { isCindyMakeFamilySource } from '../../../../shared/cindyMakeMerge';
import { sessionProjectDirectory } from '@cindy/maker-shared/worktree-paths';
import type { Session } from '@/lib/ccAgent.types';

import {
  normalizeWorkingDir,
  projectIdentityKeyForSession,
  type ProjectNode,
} from './projectGrouping';

/**
 * 构建 session → "项目来源"标签映射,供文字模式 SessionItem hover 时右侧浮层展示。
 *
 * 口径(时间排序视图与置顶视图共用,保持一致):
 * - dialogue → 传入的 `dialogueLabel`(已 i18n 解析,保持本函数 i18n-agnostic / 纯函数);
 * - project → 命中 ProjectNode 就用其 displayName(消歧后可能带父目录段);
 * - orca-lead / 罕见来源找不到 ProjectNode 时 → 回退 workingDir basename;
 * - 都拿不到 → 不注入(map 里无该 session key),SessionTooltip 直接透传行。
 *
 * 纯函数、无 React 依赖:调用方各自用 useMemo 包裹并传入自己的 session 数组
 * (时间视图传全量 sessions,置顶视图传 slicedSessions),memo 依赖各自维护。
 */
export function buildSessionSourceLabelMap(
  sessions: readonly Session[],
  allKnownProjects: readonly ProjectNode[],
  dialogueLabel = '',
  cindyMakeLabel?: string,
  sessionKey?: (session: Session) => string,
): Map<string, string> {
  const nameByKey = new Map(allKnownProjects.map((p) => [p.projectKey, p.displayName]));
  const nameBySession = new Map<Session, string>();
  if (sessionKey) {
    for (const project of allKnownProjects) {
      for (const session of project.sessions) nameBySession.set(session, project.displayName);
    }
  }
  const map = new Map<string, string>();
  for (const s of sessions) {
    const rowKey = sessionKey?.(s) ?? s.id;
    if (isCindyMakeFamilySource(s.source) && cindyMakeLabel) {
      map.set(rowKey, cindyMakeLabel);
      continue;
    }
    if (s.workspaceKind === 'dialogue' && dialogueLabel) {
      map.set(rowKey, dialogueLabel);
      continue;
    }
    if (s.workspaceKind === 'dialogue') continue;
    const key = projectIdentityKeyForSession(s);
    const name = nameBySession.get(s) ?? (key ? nameByKey.get(key) : undefined);
    if (name) {
      map.set(rowKey, name);
      continue;
    }
    const wd = normalizeWorkingDir(sessionProjectDirectory(s));
    if (!wd) continue;
    const slash = Math.max(wd.lastIndexOf('/'), wd.lastIndexOf('\\'));
    const base = slash < 0 ? wd : wd.slice(slash + 1);
    if (base) map.set(rowKey, base);
  }
  return map;
}

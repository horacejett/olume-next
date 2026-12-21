// OLUME 修改自 makecindy/cindy v0.1.198（Apache-2.0），保留同账号任务复制所需的接口。
import type { PortableWorkspace } from './workspace.js';

export type TaskGit = NonNullable<PortableWorkspace['git']>;

function invalid(): never { throw new Error('MIGRATION_INVALID_MANIFEST'); }

export function checkGitDescription(git: TaskGit, id: string) {
  if (!/^[a-f0-9-]{36}$/.test(id) || git.ref !== 'refs/cindy/migration/' + id ||
      ![git.head, git.indexTree].every(value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value)) ||
      (git.headRef !== null && (typeof git.headRef !== 'string' || !/^refs\/heads\/[\w./-]{1,180}$/.test(git.headRef) ||
        git.headRef.includes('..') || git.headRef.includes('//')))) invalid();
}

export function reservedTaskPath(name: string) {
  return /^(?:\.git|\.ssh|\.gnupg|\.aws|\.env(?:\..*)?|\.olume-worktrees|\.cindy-worktrees|\.worktrees|__proto__)$/i.test(name);
}

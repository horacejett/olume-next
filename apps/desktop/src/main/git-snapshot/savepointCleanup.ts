/**
 * shadow savepoint 链的生命周期清理。
 *
 * 仅在窗口、运行时和账号数据库就绪后启动一次。会话状态变化不会触发删除。
 * 仅清理当前账号库明确标为 deleted 的保存点引用，保留归档、未知会话和扫描中
 * 发生状态切换的会话。切号或引用头部变化也会中止相应清理。
 *
 * v1 不主动跑 git gc:删 ref 后保存点对象不可达,由用户仓库自身的 gc 策略
 * 回收;后续增强再考虑对空闲 repo 触发 git gc --auto。
 */

import path from 'node:path';
import { setImmediate } from 'node:timers/promises';

import { inArray, isNotNull } from 'drizzle-orm';

import { getDbClient } from '../localDb/client/current';
import { sessions } from '../localDb/schema';
import { createLogger } from '../logger';
import { isExistingDirectory } from '../worktree/existingDirectory';
import { createGitUnavailableCheck } from '../worktree/gitAvailability';
import { gitExec } from '../worktree/gitExec';
import { createConsecutiveTimeoutBreaker, isGitTimeoutError } from '../worktree/gitProbeBreaker';
import { gitPathOutput } from '../worktree/gitPathOutput';
import { deleteSavepointRef, listSavepointRefs } from './savepointRefs';

const log = createLogger('git-snapshot');

const RECONCILE_MAX_WORKDIRS = 200;
const RECONCILE_MAX_DISTINCT_SCAN = 1_000;
const RECONCILE_GIT_OPTS = {
  timeoutMs: 5_000,
  lowPriority: true,
  repairSafeDirectory: false,
  extraEnv: { LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' },
};

export interface SavepointCleanupDeps {
  /** Captured owner, database and main window must remain current across awaits. */
  isCurrent?: () => boolean;
  isDirectory?: (dirPath: string) => Promise<boolean>;
}

type ResolveRepoRootResult =
  | { kind: 'repo'; repoRoot: string }
  | { kind: 'skip' }
  | { kind: 'git-missing' };

async function resolveSavepointRepoRoot(
  workingDir: string,
  isGitUnavailable: (err: unknown) => Promise<boolean>,
): Promise<ResolveRepoRootResult> {
  const probeOpts = RECONCILE_GIT_OPTS;
  try {
    let repoRoot = '';
    let gitDirRaw = '';
    let commonDirRaw = '';
    const combined = await gitExec(
      ['rev-parse', '--show-toplevel', '--git-dir', '--git-common-dir'],
      workingDir,
      probeOpts,
    );
    const recordSeparator = process.platform === 'win32' ? /\r?\n/ : '\n';
    const lines = gitPathOutput(combined.stdout).split(recordSeparator);
    if (lines.length === 3) {
      [repoRoot, gitDirRaw, commonDirRaw] = lines;
    } else {
      repoRoot = gitPathOutput((await gitExec(['rev-parse', '--show-toplevel'], workingDir, probeOpts)).stdout);
      if (!repoRoot) return { kind: 'skip' };
      const [gitDir, commonDir] = await Promise.all([
        gitExec(['rev-parse', '--git-dir'], workingDir, probeOpts),
        gitExec(['rev-parse', '--git-common-dir'], workingDir, probeOpts),
      ]);
      gitDirRaw = gitPathOutput(gitDir.stdout);
      commonDirRaw = gitPathOutput(commonDir.stdout);
    }
    if (!repoRoot || !gitDirRaw || !commonDirRaw) return { kind: 'skip' };
    const isInsideWorktree =
      path.resolve(workingDir, gitDirRaw) !==
      path.resolve(workingDir, commonDirRaw);
    if (isInsideWorktree) return { kind: 'skip' };
    return { kind: 'repo', repoRoot };
  } catch (err) {
    if (isGitTimeoutError(err)) throw err;
    if (await isGitUnavailable(err)) return { kind: 'git-missing' };
    return { kind: 'skip' };
  }
}

export async function reconcileSavepointRefsForDeletedSessions(
  deps?: SavepointCleanupDeps,
): Promise<void> {
  const isCurrent = deps?.isCurrent ?? (() => true);
  if (!isCurrent()) return;
  const isDirectory = deps?.isDirectory ?? isExistingDirectory;
  let db: ReturnType<typeof getDbClient>['drizzle'];
  let rows: Array<{ id: string; status: string | null; workingDir: string | null }>;
  try {
    db = getDbClient().drizzle;
    rows = await db
      .select({ id: sessions.id, status: sessions.status, workingDir: sessions.workingDir })
      .from(sessions)
      .where(isNotNull(sessions.workingDir));
  } catch (err) {
    log.warn('[savepoint-cleanup] reconcile skipped: session query failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    return;
  }

  if (!isCurrent()) return;
  const protectedIds = new Set(rows.filter((row) => row.status !== 'deleted').map((row) => row.id));
  const workDirs: string[] = [];
  const seenDirs = new Set<string>();
  for (const row of rows) {
    if (!row.workingDir || seenDirs.has(row.workingDir)) continue;
    seenDirs.add(row.workingDir);
    workDirs.push(row.workingDir);
    if (workDirs.length >= RECONCILE_MAX_DISTINCT_SCAN) break;
  }

  const seenRepoRoots = new Set<string>();
  const isGitUnavailable = createGitUnavailableCheck(gitExec, RECONCILE_GIT_OPTS);
  const probes = createConsecutiveTimeoutBreaker();
  let probedExistingDirs = 0;
  let checkedDirs = 0;
  for (const workingDir of workDirs) {
    if (!isCurrent()) return;
    if (probes.tripped) {
      log.info('[savepoint-cleanup] stopping background scan after repeated Git timeouts', { probedExistingDirs });
      break;
    }
    if (probedExistingDirs >= RECONCILE_MAX_WORKDIRS) break;
    if (++checkedDirs % 128 === 0) await setImmediate();
    try {
      if (!(await isDirectory(workingDir))) continue;
      if (!isCurrent()) return;
      probedExistingDirs += 1;
      const probe = await probes.run(() => resolveSavepointRepoRoot(workingDir, isGitUnavailable));
      if (probe.skipped || !isCurrent()) break;
      const resolved = probe.value;
      if (resolved.kind === 'git-missing') break;
      if (resolved.kind !== 'repo') continue;
      const { repoRoot } = resolved;
      if (seenRepoRoots.has(repoRoot)) continue;
      seenRepoRoots.add(repoRoot);

      const refs = await listSavepointRefs(repoRoot);
      if (refs.length === 0) continue;

      if (!isCurrent()) return;
      const owners = await db
        .select({ id: sessions.id, status: sessions.status })
        .from(sessions)
        .where(inArray(sessions.id, refs.map((ref) => ref.sessionId)));
      const deletableIds = new Set(
        owners.filter((owner) => owner.status === 'deleted').map((owner) => owner.id),
      );

      for (const ref of refs) {
        if (protectedIds.has(ref.sessionId) || !deletableIds.has(ref.sessionId)) continue;
        if (!isCurrent()) return;
        await deleteSavepointRef(repoRoot, ref.sessionId, { expectedSha: ref.sha, isCurrent });
      }
    } catch (err) {
      log.debug('[savepoint-cleanup] reconcile for workdir failed (continuing)', {
        workingDir,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

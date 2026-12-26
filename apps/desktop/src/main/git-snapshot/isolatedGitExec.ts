/**
 * Snapshot Git invocations must not honor repository-local executable config.
 *
 * Turn-start snapshots now run by default on existing Git directories. A
 * complete attacker-supplied `.git/config` can set hooks, fsmonitor, filter
 * drivers, or diff textconv. Every snapshot `git` call overrides those keys.
 * Config enumeration is fail-closed: if drivers cannot be listed, the
 * snapshot is aborted instead of running unisolated Git.
 */

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  gitExec,
  type GitExecOpts,
  type GitExecResult,
} from '../worktree/gitExec';

import { gitDriverIsolationArgs, snapshotGitIsolationArgs, SnapshotGitIsolationError } from './gitIsolationArgs.js';
export { gitDriverIsolationArgs, snapshotGitIsolationArgs, SnapshotGitIsolationError };

let emptyHooksDir: Promise<string> | null = null;

async function getEmptyHooksDir(): Promise<string> {
  if (!emptyHooksDir) {
    emptyHooksDir = fs.mkdtemp(path.join(os.tmpdir(), 'cindy-snapshot-hooks-'));
  }
  return emptyHooksDir;
}

function withDisabledExternalDiffHelpers(args: readonly string[]): string[] {
  const idx = args.indexOf('diff');
  if (idx === -1) return [...args];
  const extra: string[] = [];
  if (!args.includes('--no-textconv')) extra.push('--no-textconv');
  if (!args.includes('--no-ext-diff')) extra.push('--no-ext-diff');
  if (extra.length === 0) return [...args];
  return [...args.slice(0, idx + 1), ...extra, ...args.slice(idx + 1)];
}

async function discoveredDriverIsolationArgs(
  isolation: readonly string[],
  cwd: string,
  opts?: GitExecOpts,
): Promise<string[]> {
  let stdout: string;
  try {
    ({ stdout } = await gitExec(
      [...isolation, 'config', '--null', '--name-only', '--list'],
      cwd,
      opts,
    ));
  } catch (cause) {
    throw new SnapshotGitIsolationError(
      'snapshot git isolation could not read repository config; aborting automatic snapshot',
      { cause },
    );
  }
  return gitDriverIsolationArgs(stdout);
}

export async function snapshotNoHooksArgs(): Promise<string[]> {
  const hooksPath = await getEmptyHooksDir();
  return ['-c', `core.hooksPath=${hooksPath.replace(/\\/g, '/')}`];
}

export async function isolatedGitExec(
  args: readonly string[],
  cwd?: string,
  opts?: GitExecOpts,
): Promise<GitExecResult> {
  const hooksPath = await getEmptyHooksDir();
  const isolation = snapshotGitIsolationArgs(hooksPath);
  const command = withDisabledExternalDiffHelpers(args);
  if (command[0] === 'config') {
    return gitExec([...isolation, ...command], cwd, opts);
  }
  if (!cwd) {
    throw new SnapshotGitIsolationError(
      'snapshot git isolation requires a repository path',
    );
  }
  const drivers = await discoveredDriverIsolationArgs(isolation, cwd, opts);
  return gitExec([...isolation, ...drivers, ...command], cwd, opts);
}

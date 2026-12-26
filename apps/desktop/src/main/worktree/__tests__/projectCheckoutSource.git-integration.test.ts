import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { gitExec } from '../gitExec';
import { readProjectSnapshot, resolveProjectSnapshotCommit } from '../projectSnapshotCore';
import { awaitBackgroundCheckout, createWorktree, listBranches } from '../WorktreeManager';

const profile = vi.hoisted(() => ({ root: '' }));
vi.mock('electron', () => ({ app: { getPath: () => profile.root } }));
vi.mock('../../logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../../localDb/client/current', () => ({
  getDbClient: () => ({ readLocalWorktreeReferences: async () => [] }),
}));
vi.mock('../piSubagentReferences', () => ({ readPiSubagentWorktreeReferences: async () => new Map() }));
vi.mock('../runtimeLeases', () => ({
  readWorktreeRuntimePaths: async () => new Set(),
  acquireWorktreeRuntimeLease: async () => ({}),
  recordWorktreeRuntimeLeaseChild: vi.fn(),
  releaseWorktreeRuntimeLease: vi.fn(),
  reclaimOrphanedWorktreeRuntimeLeases: async () => 0,
}));
vi.mock('../worktreeStore', () => ({
  get: () => null, getAll: () => [], getAllPaths: () => [], set: vi.fn(), del: vi.fn(),
}));
vi.mock('../includePatternsEngine', () => ({ applyWorktreeIncludeFile: async () => [] }));

// 真实 Git 会把同名标签和本地分支显示成不同于输入短名的 ref，模拟分支列表无法证明检出了谁。
it('uses the selected local branch for project history and checkout despite a same-name tag', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-project-source-'));
  try {
    profile.root = path.join(root, 'profile');
    await fs.mkdir(profile.root);
    vi.stubEnv('HOME', profile.root);
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('GIT_')) vi.stubEnv(key, undefined);
    }
    vi.stubEnv('GIT_CONFIG_GLOBAL', os.devNull);
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
    vi.stubEnv('GIT_NO_LAZY_FETCH', '1');
    const baseRepo = path.join(root, 'repo');
    await fs.mkdir(baseRepo);
    const git = async (...args: string[]) => (await gitExec(args, baseRepo)).stdout.trim();
    await git('init', '-b', 'main');
    const commit = async (message: string) => {
      await fs.writeFile(path.join(baseRepo, 'note.txt'), message);
      await git('add', 'note.txt');
      await git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', message);
    };
    await commit('old tag');
    await git('tag', 'main');
    await commit('selected branch');
    const { current } = await listBranches(baseRepo);
    const tip = await resolveProjectSnapshotCommit(baseRepo, current);
    expect(JSON.parse(await readProjectSnapshot(baseRepo, tip, 'snapshot_log', { limit: 1 })).items)
      .toEqual([{ sha: tip, subject: 'selected branch' }]);

    const sessionId = 'same-name';
    const result = await createWorktree({ sessionId, baseRepo, name: 'selected', sourceBranch: 'main' },
      { trackBackgroundCheckout: true });
    await awaitBackgroundCheckout(sessionId);
    if (!result.ok) throw new Error(result.error.rawStderr ?? result.error.message);
    expect((await gitExec(['rev-parse', 'HEAD'], result.meta.path)).stdout.trim()).toBe(tip);
    expect(await fs.readFile(path.join(result.meta.path, 'note.txt'), 'utf8')).toBe('selected branch');
  } finally {
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  }
});

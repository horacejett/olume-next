import { useState } from 'react';
import { mountPage } from '../../ui-page/harness';
import { WorktreeChipsRow } from '../../../src/renderer/components/new-chat/WorktreeChipsRow';
import type {
  ProjectHistoryRequest,
  ProjectHistoryResult,
} from '../../../src/shared/projectHistory';

// ui:check 的自定义来源没有安全上下文。复用 project-icon-list 的合成请求编号。
if (!crypto.randomUUID) {
  let sequence = 0;
  crypto.randomUUID = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`;
}

const branch = 'release/Neptune';
const commit = 'a8c35fc1'.repeat(5);
const prior = 'e4651bef'.repeat(5);
const repoRoot = '/fixtures/Neptune';

function Fixture() {
  const [source, setSource] = useState(branch);
  const [enabled, setEnabled] = useState(false);
  return (
    <main className="flex h-screen items-end justify-center bg-background p-6">
      <WorktreeChipsRow
        variant="advancedOnly"
        compact
        folderPickerMode="project"
        cwd={repoRoot}
        enabled={enabled}
        onEnabledChange={setEnabled}
        sourceBranch={source}
        onSourceBranchChange={setSource}
      />
    </main>
  );
}

void mountPage({
  host: ({ data }) => ({
    worktreeDetectCwd: async () => ({
      gitInstalled: true,
      isGitRepo: true,
      isInsideWorktree: false,
      repoRoot,
      currentBranch: 'main',
    }),
    worktreeListBranches: async () => ({
      current: 'main',
      branches: ['main', branch, 'fix/Neptune'],
    }),
    closeWorktreeProjectQuery: async () => {},
    worktreeProjectQuery: async ({
      operation,
      offset,
      sha,
    }: ProjectHistoryRequest): Promise<ProjectHistoryResult> => {
      const base = {
        ok: true,
        snapshotId: 'example',
        commit,
        sha: sha ?? commit,
        nextOffset: null,
      } as const;
      if (data.unavailable) return { ok: false, reason: 'unavailable' };
      if (operation === 'snapshot_branches')
        return { ...base, items: [{ branch }, { branch: 'main' }] };
      if (operation === 'snapshot_show')
        return {
          ...base,
          items: [
            {
              status: 'A',
              path: 'src/Neptune/observations/VeryLongUnbrokenDirectoryNameForScheduledObservationsOnTheOuterPlanets/plans.ts',
            },
            { status: 'M', path: 'src/Neptune/index.ts' },
            { status: 'D', path: 'src/legacy/observations.ts' },
          ],
        };
      if (offset) return { ...base, items: [{ sha: prior, subject: 'Set up Neptune' }] };
      return {
        ...base,
        nextOffset: 1,
        items: [{ sha: commit, subject: 'Neptune · Add observation plans' }],
      };
    },
  }),
  render: () => <Fixture />,
});

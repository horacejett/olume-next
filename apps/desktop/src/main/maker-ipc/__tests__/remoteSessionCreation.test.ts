import { describe, expect, it, vi } from 'vitest';

import { createRemoteSessionOpener } from '../remoteSessionCreation.js';

function baseDeps() {
  const openSessionCommit = vi.fn(async () => undefined);
  const broadcastCreated = vi.fn();
  const discardWorktree = vi.fn(async () => undefined);
  const openSession = vi.fn(async (req: { id: string; body: Record<string, unknown> }, commit?: (row: Record<string, unknown>, assertCurrent: () => void) => Promise<void>) => {
    const row = {
      id: req.id,
      title: req.body.title ?? null,
      model: req.body.model ?? 'sonnet',
      providerId: req.body.providerId ?? null,
      effort: req.body.effort ?? '',
      fastMode: req.body.fastMode ?? false,
      workspaceKind: req.body.workspaceKind ?? 'project',
      workingDir: req.body.workingDir ?? '/repo',
      agentDeviceId: req.body.agentDeviceId ?? null,
    };
    if (commit) {
      await commit(row, () => undefined);
    }
    return { row };
  });

  return {
    openSession,
    openSessionCommit,
    broadcastCreated,
    discardWorktree,
  };
}

describe('createRemoteSessionOpener', () => {
  it('stops on caller abort during slow prepareWorktree, avoids creating session, and discards late orphan worktree', async () => {
    const mocks = baseDeps();
    let resolveWorktree!: (value: { ok: true; path: string; baseRef?: string }) => void;
    let markWorktreeStarted!: () => void;
    const worktreeStarted = new Promise<void>((resolve) => {
      markWorktreeStarted = resolve;
    });
    let passedSignal: AbortSignal | undefined;

    const create = createRemoteSessionOpener({
      openSession: mocks.openSession as never,
      openSessionCommit: mocks.openSessionCommit,
      captureOwner: () => () => undefined,
      withSessionLock: (_id, run) => run(),
      sessionExists: async () => false,
      resolveProject: async () => ({ ok: true, projectDir: '/repo' }),
      validateDirectory: async (dir) => ({ ok: true, dir }),
      resolveExecution: async () => ({
        agentKind: 'claude-code',
        model: 'sonnet',
        fastMode: false,
      }),
      prepareWorktree: (_id, _dir, signal) => {
        passedSignal = signal;
        markWorktreeStarted();
        return new Promise((resolve) => {
          resolveWorktree = resolve;
        });
      },
      discardWorktree: mocks.discardWorktree,
      broadcastCreated: mocks.broadcastCreated,
    });

    const controller = new AbortController();
    const pending = create(
      '11111111-1111-4111-8111-111111111111',
      {
        title: 'Slow remote create',
        useWorktree: true,
        permissionMode: 'bypassPermissions',
      },
      async () => undefined,
      { signal: controller.signal },
    );

    await worktreeStarted;
    controller.abort();

    const result = await pending;
    expect(result).toMatchObject({ ok: false, errorCode: 'REQUEST_CANCELLED' });
    expect(passedSignal?.aborted).toBe(true);
    expect(mocks.openSession).not.toHaveBeenCalled();
    expect(mocks.broadcastCreated).not.toHaveBeenCalled();

    resolveWorktree({ ok: true, path: '/repo/.cindy-worktrees/late-orphan', baseRef: 'origin/main' });
    await vi.waitFor(() => {
      expect(mocks.discardWorktree).toHaveBeenCalledWith(
        '11111111-1111-4111-8111-111111111111',
        '/repo/.cindy-worktrees/late-orphan',
        expect.any(Function),
      );
    });
  });
});

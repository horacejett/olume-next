import { beforeEach, expect, it, vi } from 'vitest';
import { createProjectsRootSettingsHandlers } from '../projectRootHandlers.js';

const env = vi.hoisted(() => ({
  owner: 'synthetic',
  changing: false,
  write: vi.fn(),
  details: vi.fn(),
}));
vi.mock('../appSessionState.js', () => ({
  activeOwnerScopeKey: () => env.owner,
  getActiveAppSession: () => ({ dataOwnerId: env.owner }),
  isAppSessionBoundaryPending: () => env.changing,
}));
vi.mock('../projectCreation.js', () => ({ projectCreationRootDetails: env.details }));
vi.mock('../projects-root-settings.js', () => ({ writeProjectsRootDirectory: env.write }));
vi.mock('node:fs/promises', () => ({ stat: async () => ({ isDirectory: () => true }) }));

beforeEach(() => {
  vi.clearAllMocks();
  env.owner = 'synthetic';
  env.changing = false;
  env.details.mockResolvedValue({ path: '/test-projects', source: 'default' });
});

it('does not change storage on cancellation and resets only when requested', async () => {
  const host = createProjectsRootSettingsHandlers({ chooseDirectory: async () => null });
  await expect(host.choose()).resolves.toMatchObject({ exists: true, path: '/test-projects' });
  expect(env.write).not.toHaveBeenCalled();
  await host.reset();
  expect(env.write).toHaveBeenCalledWith(null);
});

it('rejects a previous owner’s picker selection without modifying either account', async () => {
  const host = createProjectsRootSettingsHandlers({
    chooseDirectory: async () => {
      env.owner = 'other';
      return '/test-other';
    },
  });
  await expect(host.choose()).rejects.toThrow('PRECONDITION_FAILED');
  expect(env.write).not.toHaveBeenCalled();
});

it('never reads or returns a directory across a pending owner boundary', async () => {
  const host = createProjectsRootSettingsHandlers({ chooseDirectory: async () => '/test-projects' });
  env.changing = true;
  await expect(host.get()).rejects.toThrow('PRECONDITION_FAILED');
  expect(env.details).not.toHaveBeenCalled();
  env.changing = false;
  env.details.mockImplementationOnce(async () => {
    env.owner = 'other';
    return { path: '/test-projects', source: 'setting' };
  });
  await expect(host.get()).rejects.toThrow('PRECONDITION_FAILED');
});

import { vi } from 'vitest';

import type { SetupSnapshotRequest } from '@cindy/device-link';

import {
  createSetupMigrationService,
  type PersistedSetupMigrationState,
  type SetupDeviceFact,
  type SetupMigrationServiceDeps,
} from '../service.js';
import { snapshot } from './fixtures.js';

export const device = (overrides: Partial<SetupDeviceFact> = {}): SetupDeviceFact => ({
  deviceId: 'dev-old',
  name: 'Mac mini',
  platform: 'darwin',
  online: true,
  remoteControlEnabled: true,
  controlEnabled: true,
  isSelf: false,
  lastSeenAt: '2026-10-19T00:00:00.000Z',
  ...overrides,
});

export function harness(overrides: Partial<SetupMigrationServiceDeps> = {}) {
  let owner: string | null = 'owner-a';
  let state: PersistedSetupMigrationState = { lastRun: null, suggestionDismissed: false };
  const remote = vi.fn(async (_deviceId: string, request: SetupSnapshotRequest): Promise<unknown> =>
    request.action === 'caps'
      ? { setupSnapshot: 1 }
      : snapshot({ skills: [{ name: 'deploy', version: '1.0.0', catalogScope: 'market', origin: 'installed', enabled: true }] }),
  );
  const deps: SetupMigrationServiceDeps = {
    platform: 'darwin',
    now: () => 1000,
    ownerKey: () => owner,
    listDevices: async () => [
      device(),
      device({ deviceId: 'phone', platform: 'ios' }),
      device({ deviceId: 'self', isSelf: true }),
      device({ deviceId: 'pc', name: 'Office PC', platform: 'win32', remoteControlEnabled: false }),
    ],
    invokeRemote: remote,
    targetGhosts: () => [],
    catalog: async () => new Map(),
    marketNames: async () => new Set(),
    localSkills: async () => new Map(),
    mcpIds: async () => new Set(),
    providerIds: async () => new Set(),
    builtinTools: async () => new Map(),
    access: () => ({ remoteControlEnabled: false, keepAwake: false }),
    builtinKeys: () => new Set(),
    sshHostIds: async () => new Set(),
    settingsGroups: [],
    readState: () => state,
    writeState: async (next) => {
      state = next;
    },
    checklistItemDone: () => null,
    looksNew: async () => true,
    legacyMigrated: () => false,
    source: {
      platform: 'darwin',
      now: () => 5,
      settingsGroups: [],
      readRendererPrefs: async () => null,
      readPlugins: async () => ({ ghosts: [], market: [] }),
      pluginSetupReady: () => null,
      readMarketSources: async () => [],
      readSkills: async () => [],
      readMcpServers: async () => [],
      readProviders: async () => [],
      isUserProvider: () => true,
      readBuiltinToolOverrides: async () => [],
      readAccess: () => ({ remoteControlEnabled: true, remoteDesktopEnabled: false, keepAwake: false }),
      readHints: async () => ({ builtinKeys: [], imChannels: [], sshHostCount: 0 }),
      readSshHosts: async () => [],
    },
    ...overrides,
  };
  return {
    deps,
    service: createSetupMigrationService(deps),
    remote,
    setOwner: (next: string | null) => {
      owner = next;
    },
    state: () => state,
  };
}

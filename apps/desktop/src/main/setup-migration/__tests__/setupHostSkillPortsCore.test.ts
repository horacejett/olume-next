// Copyright 2026 XD Inc. Apache-2.0. Adapted from v0.1.206 setup-migration/register.test.ts (#24964).
// Exercise the Host adapter separately while the setup wizard and skill endpoints are being integrated.
import type { BrowserWindow } from 'electron';
import { expect, it, vi } from 'vitest';
import { findHostIpcEntry, matchesHostIpcOwnerStamp } from '../../../../../../packages/maker-shared/src/hostIpcRegistry.js';
import { createHostSetupSkillPorts } from '../setupHostSkillPortsCore.js';

function hostSetupSkillHarness(available = true) {
  const state = {
    owner: { dataOwnerId: 'owner-a' as string | null, ownerGeneration: 12 },
    boundary: false,
    ownerBoundary: false,
    trusted: true,
    destroyed: false,
    currentDocument: 'migration-document',
    active: true,
    sameSignal: true,
  };
  const controller = new AbortController();
  const window = { isDestroyed: () => state.destroyed } as unknown as BrowserWindow;
  const invoke = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ success: true }));
  const ports = createHostSetupSkillPorts({
    findEntry: channel => available ? {
      channel, audience: ['local'], access: 'write', contractVersion: 1,
      sender: 'trusted-app-renderer', params: [], result: { type: 'json' },
    } : findHostIpcEntry(channel, []),
    readWindow: () => state.active ? window : null,
    isTrustedWindow: () => state.trusted && !state.destroyed,
    readDocument: () => ({
      id: state.currentDocument,
      signal: state.sameSignal ? controller.signal : new AbortController().signal,
    }),
    readOwner: () => state.owner,
    boundaryPending: () => state.boundary,
    ownerBoundaryPending: () => state.ownerBoundary,
    matchesOwner: matchesHostIpcOwnerStamp,
    invoke: (entry, args, doc) => invoke(entry.channel, args, doc),
  });
  return { state, controller, invoke, ports };
}

it('reports unsupported install and activation on a Host with no skill entries, with no fallback write', async () => {
  const host = hostSetupSkillHarness(false);
  await expect(host.ports.installHostSkill('notes', 'market')).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' });
  await expect(host.ports.setHostSkillEnabled('/host/skills/notes', true)).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' });
  expect(host.invoke).not.toHaveBeenCalled();
});

it.each(['market', 'team', null] as const)('routes %s skill installation and activation through the setup document', async catalogScope => {
  const host = hostSetupSkillHarness();
  const absolutePath = '/host/skills/notes';
  host.invoke.mockResolvedValueOnce({ success: true, absolutePath }).mockResolvedValueOnce({ cindyEnabled: true });
  await expect(host.ports.installHostSkill('notes', catalogScope)).resolves.toEqual({ absolutePath });
  await host.ports.setHostSkillEnabled(absolutePath, true);
  const document = { id: 'migration-document-setup', signal: host.controller.signal };
  expect(host.invoke.mock.calls).toEqual([
    ['skillhub:install', [{ name: 'notes', ...(catalogScope ? { catalogScope } : {}) }], document],
    ['skillhub:set-enabled', [{ absolutePath, enabled: true }], document],
  ]);
});

it('preserves Host installation errors and requires the installation path and activation receipt', async () => {
  const host = hostSetupSkillHarness();
  host.invoke.mockResolvedValueOnce({ success: false, errorCode: 'DOWNLOAD_FAILED', error: 'network unavailable' })
    .mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ cindyEnabled: false }).mockResolvedValueOnce({ enabled: false });
  await expect(host.ports.installHostSkill('notes', null)).rejects.toMatchObject({ code: 'SKILL_DOWNLOAD_FAILED' });
  await expect(host.ports.installHostSkill('notes', null)).rejects.toMatchObject({ code: 'SKILL_INSTALL_FAILED' });
  await expect(host.ports.setHostSkillEnabled('/host/skills/notes', true)).rejects.toMatchObject({ code: 'SKILL_ENABLE_FAILED' });
  await expect(host.ports.setHostSkillEnabled('/host/skills/notes', false)).resolves.toBeUndefined();
});

it.each([
  ['owner change', 'OWNER_CHANGED'],
  ['account boundary', 'OWNER_CHANGED'],
  ['window destruction', 'PRECONDITION_FAILED'],
  ['document abort', 'PRECONDITION_FAILED'],
  ['same owner re-login', 'OWNER_CHANGED'],
  ['document switch', 'PRECONDITION_FAILED'],
  ['reloaded document', 'PRECONDITION_FAILED'],
  ['window switch', 'PRECONDITION_FAILED'],
] as const)('rejects a late Host skill result after %s during delegation', async (change, code) => {
  const host = hostSetupSkillHarness();
  host.invoke.mockImplementationOnce(async () => {
    if (change === 'owner change') host.state.owner = { dataOwnerId: 'owner-b', ownerGeneration: 13 };
    if (change === 'account boundary') host.state.ownerBoundary = true;
    if (change === 'window destruction') host.state.destroyed = true;
    if (change === 'document abort') host.controller.abort();
    if (change === 'same owner re-login') host.state.owner.ownerGeneration++;
    if (change === 'document switch') host.state.currentDocument = 'another-document';
    if (change === 'reloaded document') host.state.sameSignal = false;
    if (change === 'window switch') host.state.active = false;
    return { success: true, absolutePath: '/host/skills/notes' };
  });
  await expect(host.ports.installHostSkill('notes', 'market')).rejects.toMatchObject({ code });
  expect(host.invoke).toHaveBeenCalledTimes(1);
});

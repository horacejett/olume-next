import { realpath } from 'node:fs/promises';
import os from 'node:os';

import { createConsoleLogger, normalizeInitializeResult } from '@cindy/maker-core';
import { describe, expect, it, vi } from 'vitest';

import type { GhostNodeRuntimeBroker } from '../../cindy-brain/nodeRuntimeBroker.js';
import { openLocalPluginEngineSession } from '../localPluginEngineSession.js';

const providerId = 'acp-plugin:_root__english:agy';
const ownerId = 'test-profile';

function fixture(agentCapabilities: Record<string, unknown> = {}) {
  const request = vi.fn(async () => ({ sessionId: 'fixture-session' }));
  const close = vi.fn(async () => {});
  const assertAuthorized = vi.fn();
  const openHarness = vi.fn(async () => ({
    approvedPackage: 'test-receipt',
    assertAuthorized,
    connection: { request, close },
    initialize: normalizeInitializeResult({ protocolVersion: 1, agentCapabilities }),
    whenStopped: Promise.resolve(),
  })) as unknown as GhostNodeRuntimeBroker['openHarness'];
  return {
    deps: { broker: { openHarness }, currentOwner: vi.fn((): string | null => ownerId), logger: createConsoleLogger('test') },
    request, assertAuthorized, close,
  };
}

describe('Main local plugin engine session lifecycle', () => {
  it('opens the exact provider and closes a created session and process once', async () => {
    const cwd = await realpath(os.tmpdir());
    const { deps, request, close } = fixture({ sessionCapabilities: { close: {} } });
    const task = await openLocalPluginEngineSession({ providerId, cwd }, deps);
    expect(deps.broker.openHarness).toHaveBeenCalledWith('_root__english', 'agy', deps.logger, undefined);
    expect(request).toHaveBeenCalledWith('session/new', { cwd, mcpServers: [] }, expect.anything());
    expect(task.binding).toEqual({ ownerId, providerId, cwd, sessionId: 'fixture-session', approvedPackage: 'test-receipt' });
    expect(task.outcome).toBe('new');
    await Promise.all([task.close(), task.close()]);
    expect(request).toHaveBeenCalledWith('session/close', { sessionId: 'fixture-session' }, expect.anything());
    expect(close).toHaveBeenCalledTimes(1);
  });

  it.each([
    { agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } }, method: 'session/resume', outcome: 'resumed' },
    { agentCapabilities: { loadSession: true }, method: 'session/load', outcome: 'loaded' },
  ])('retains the same session ID through $method', async ({ agentCapabilities, method, outcome }) => {
    const cwd = await realpath(os.tmpdir());
    const { deps, request } = fixture(agentCapabilities);
    const prior = { providerId, ownerId, cwd, approvedPackage: 'test-receipt', sessionId: 'previous-session' };
    const task = await openLocalPluginEngineSession({ providerId, cwd, resume: prior }, deps);
    expect(request).toHaveBeenCalledExactlyOnceWith(
      method, { sessionId: prior.sessionId, cwd, mcpServers: [] }, expect.anything(),
    );
    expect(task.binding.sessionId).toBe(prior.sessionId);
    expect(task.outcome).toBe(outcome);
    await task.close();
  });

  it('does not open a replacement session without a compatible resume route', async () => {
    const cwd = await realpath(os.tmpdir());
    const { deps, request, close } = fixture();
    const resume = { providerId, ownerId, cwd, approvedPackage: 'test-receipt', sessionId: 'previous-session' };
    await expect(openLocalPluginEngineSession({ providerId, cwd, resume }, deps)).rejects.toThrow('cannot resume');
    expect(request).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });

  it('refuses another owner and newer package without releasing a stored session id to the new process', async () => {
    const cwd = await realpath(os.tmpdir());
    const { deps, request, close } = fixture();
    const resume = { providerId, ownerId: 'different-profile', cwd, approvedPackage: 'previous-receipt', sessionId: 'previous-session' };
    await expect(openLocalPluginEngineSession({ providerId, cwd, resume }, deps)).rejects.toThrow('does not belong');
    expect(deps.broker.openHarness).not.toHaveBeenCalled();
    await expect(openLocalPluginEngineSession({ providerId, cwd, resume: { ...resume, ownerId } }, deps))
      .rejects.toThrow('installation changed');
    expect(request).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });

  it.each(['~12345678', '@other-provider', ' '])('declines unsupported provider variant %s', async suffix => {
    const { deps } = fixture();
    await expect(openLocalPluginEngineSession({ providerId: providerId + suffix, cwd: os.tmpdir() }, deps))
      .rejects.toThrow('Unsupported local standalone');
    expect(deps.broker.openHarness).not.toHaveBeenCalled();
  });

  it('discards a session result when ownership changes before the reply', async () => {
    const { deps, request, close } = fixture();
    request.mockImplementationOnce(async () => {
      deps.currentOwner.mockReturnValue('different-profile');
      return { sessionId: 'stale-session' };
    });
    await expect(openLocalPluginEngineSession({ providerId, cwd: os.tmpdir() }, deps)).rejects.toThrow('owner changed');
    expect(close).toHaveBeenCalledOnce();
  });
});

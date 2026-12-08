/**
 * Local standalone ACP task bootstrap. Uses the v1 new/resume/load/close order
 * from the upstream session lifecycle, with the approved plugin and owner
 * boundary enforced by the main process.
 */
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { AgentStartupCleanupPendingError, type Logger } from '@cindy/maker-core';

import type { GhostNodeRuntimeBroker } from '../cindy-brain/nodeRuntimeBroker.js';
import { isPluginInstanceKey } from '../../shared/pluginIdentity.js';
import { parsePluginEngineProviderId } from './pluginEngineIdentity.js';

const SESSION_OPEN_TIMEOUT_MS = 30_000;
const SESSION_CLOSE_TIMEOUT_MS = 2_000;

/** Stored only by trusted Main callers in the current user's task record. */
export interface PluginEngineSessionBinding {
  providerId: string;
  ownerId: string;
  approvedPackage: string;
  cwd: string;
  sessionId: string;
}

export interface LocalPluginEngineSession {
  binding: PluginEngineSessionBinding;
  outcome: 'new' | 'resumed' | 'loaded';
  close(): Promise<void>;
}

export async function openLocalPluginEngineSession(
  selection: { providerId: string; cwd: string; resume?: PluginEngineSessionBinding; signal?: AbortSignal },
  deps: {
    broker: Pick<GhostNodeRuntimeBroker, 'openHarness'>;
    currentOwner(): string | null;
    logger: Logger;
  },
): Promise<LocalPluginEngineSession> {
  selection.signal?.throwIfAborted();
  const provider = parsePluginEngineProviderId(selection.providerId);
  if (!provider || provider.hostProviderId || provider.suffix || !isPluginInstanceKey(provider.ghostId)) {
    throw new Error('Unsupported local standalone plugin engine provider');
  }
  const ownerId = deps.currentOwner();
  if (!ownerId) throw new Error('No active OLUME profile for plugin engine tasks');
  const requireOwner = () => {
    if (deps.currentOwner() !== ownerId) throw new Error('Plugin engine task owner changed');
  };
  if (!path.isAbsolute(selection.cwd)) throw new Error('Plugin engine needs a local workspace');
  const cwd = await realpath(selection.cwd);
  if (!(await stat(cwd)).isDirectory()) throw new Error('Plugin engine workspace is not a directory');
  requireOwner();
  const previous = selection.resume;
  if (previous && (previous.ownerId !== ownerId || previous.providerId !== provider.providerId
    || previous.cwd !== cwd || !previous.sessionId.trim())) {
    throw new Error('Plugin engine session does not belong to this owner, provider or workspace');
  }

  const { connection, initialize, approvedPackage, assertAuthorized, whenStopped } = await deps.broker.openHarness(
    provider.ghostId, provider.harnessId, deps.logger, selection.signal,
  );
  try {
    requireOwner();
    assertAuthorized();
    selection.signal?.throwIfAborted();
    if (previous && previous.approvedPackage !== approvedPackage) {
      throw new Error('The plugin installation changed since this session was saved');
    }
    const capabilities = initialize.agentCapabilities;
    const method = previous
      ? capabilities.sessionCapabilities.resume ? 'session/resume' : capabilities.loadSession ? 'session/load' : null
      : 'session/new';
    if (!method) throw new Error('This plugin engine cannot resume its saved session');
    const result = await connection.request(method, {
      cwd, mcpServers: [],
      ...(previous ? { sessionId: previous.sessionId } : {}),
    }, { timeoutMs: SESSION_OPEN_TIMEOUT_MS, signal: selection.signal });
    const sessionId = previous?.sessionId ?? result.sessionId;
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      throw new Error('Plugin engine returned no session ID');
    }
    requireOwner();
    assertAuthorized();
    selection.signal?.throwIfAborted();
    const outcome = method === 'session/resume' ? 'resumed' : method === 'session/load' ? 'loaded' : 'new';
    let closing: Promise<void> | undefined;
    return {
      binding: { ownerId, providerId: provider.providerId, cwd, approvedPackage, sessionId },
      outcome,
      close() {
        return closing ??= (async () => {
          try {
            requireOwner();
            assertAuthorized();
            if (capabilities.sessionCapabilities.close) {
              await connection.request('session/close', { sessionId }, { timeoutMs: SESSION_CLOSE_TIMEOUT_MS });
            }
          } catch {
            // Closing the process is still required after a rejected or revoked session.
          } finally {
            await connection.close();
          }
        })();
      },
    };
  } catch (error) {
    try {
      await connection.close();
    } catch {
      throw new AgentStartupCleanupPendingError('Waiting for the task engine to stop', { cause: error, whenStopped });
    }
    throw error;
  }
}

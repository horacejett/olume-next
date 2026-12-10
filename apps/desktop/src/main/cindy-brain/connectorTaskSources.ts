import { createHash } from 'node:crypto';
import {
  isConnectorSourceId,
  OLUME_CONNECTORS_ID,
  readConnectorSourceProjection,
  type ConnectorTaskSourceState,
} from '../../shared/connectorTaskSources.js';
import type { InstalledGhost } from '../../shared/ghost.js';
import type { GhostKvStore } from './ghostKvStore.js';

export function connectorSourceOrigin(ghost: InstalledGhost | null): string | null {
  if (ghost?.manifest.id !== OLUME_CONNECTORS_ID || ghost.namespace !== null ||
      ghost.namespaceState !== 'confirmed' || !ghost.enabled || ghost.approval.state !== 'approved' ||
      ghost.manifest.sessionContext !== true) return null;
  if (ghost.publishingSource?.kind === 'public-market') return `market:${ghost.publishingSource.pluginId}`;
  if (ghost.publishingSource?.kind === 'local') return `local:${ghost.publishingSource.source}`;
  return null;
}

export function connectorTaskKey(sessionId: string): string {
  if (!sessionId || sessionId.length > 128) throw new Error('无效的任务标识。');
  return createHash('sha256').update(sessionId).digest('hex').slice(0, 32);
}

/** An imported binding can be recorded before the matching account is connected. */
export function markConnectorTaskSourcePending(store: GhostKvStore, sessionId: string): void {
  store.write(connectorTaskKey(sessionId), { selectionPending: true });
}

export function getConnectorTaskSource(
  store: GhostKvStore,
  sessionId: string,
  origin: string,
  catalog: unknown,
  choice?: string | null,
): ConnectorTaskSourceState {
  const key = connectorTaskKey(sessionId);
  const sources = readConnectorSourceProjection(catalog);
  if (choice !== undefined) {
    if (choice !== null && !sources.some((source) => source.id === choice && source.state === 'connected')) {
      throw new Error('此数据源已断开。');
    }
    if (choice === null) store.remove(key);
    else store.write(key, { origin, connectionId: choice });
    return { selectedId: choice, selectionUnavailable: false, sources };
  }
  const binding = store.readStrict(key);
  const selectedId = isConnectorSourceId(binding.connectionId) ? binding.connectionId : null;
  const selectionUnavailable = binding.selectionPending === true || (binding.connectionId !== undefined &&
    (binding.origin !== origin || !sources.some((source) => source.id === selectedId && source.state === 'connected')));
  return { selectedId, selectionUnavailable, sources };
}

export function resolveConnectorTaskSource(
  store: GhostKvStore,
  sessionId: string,
  origin: string,
  catalog: unknown,
): { ok: true; connectionId?: string } | { ok: false } {
  const binding = store.readStrict(connectorTaskKey(sessionId));
  if (binding.selectionPending === true) return { ok: false };
  if (binding.connectionId === undefined) return { ok: true };
  if (binding.origin !== origin || !isConnectorSourceId(binding.connectionId)) return { ok: false };
  const sources = readConnectorSourceProjection(catalog);
  if (!sources.some((source) => source.id === binding.connectionId && source.state === 'connected')) return { ok: false };
  return { ok: true, connectionId: binding.connectionId };
}

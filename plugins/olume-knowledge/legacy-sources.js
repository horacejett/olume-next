import { CONNECTION_LOCK, configuredConnection, readConnectionState, SOURCES } from './connection-state.js';

const MAX_IMPORT_BYTES = 512 * 1024;
const KINDS = new Set(['bisheng', 'gbrain']);
const bounded = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const identity = ({ kind, url, username }) => JSON.stringify([kind, url, username || '']);

export function parseLegacySources(text) {
  const file = JSON.parse(text);
  if (file?.version !== 1 || !Array.isArray(file.sources)) throw new Error('invalidImport');
  return file.sources.map(source => {
    if (!KINDS.has(source?.type) || typeof source.baseUrl !== 'string' || source.baseUrl.length > 1024) return null;
    let url;
    try {
      url = new URL(source.baseUrl);
    } catch {
      return null;
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    return {
      kind: source.type,
      name: bounded(source.name, 120),
      url: url.href,
      username: source.type === 'bisheng' ? bounded(source.username, 200) : undefined,
      local: url.protocol === 'http:' || Boolean(url.port) || !url.hostname.includes('.'),
      startDisabled: source.enabled === false,
    };
  });
}

export async function importLegacySources(file, fetcher, locks) {
  if (!file || file.size > MAX_IMPORT_BYTES) throw new Error('invalidImport');
  const candidates = parseLegacySources(await file.text());
  return locks.request(CONNECTION_LOCK, { mode: 'exclusive' }, async () => {
    const current = await readConnectionState(fetcher);
    const connections = { ...current.connections };
    const existing = SOURCES.map(source => configuredConnection(current, source)).filter(Boolean);
    const known = new Set(existing.map(identity));
    let imported = 0;
    for (const candidate of candidates) {
      if (!candidate || known.has(identity(candidate))) continue;
      const slot = [candidate.kind, 'source1', 'source2'].find(key => !connections[key] ||
        connections[key].state === 'disconnected');
      if (!slot) continue;
      connections[slot] = { ...candidate, state: 'draft' };
      known.add(identity(candidate));
      imported++;
    }
    if (imported) {
      const response = await fetcher('/kv', {
        method: 'PUT', body: JSON.stringify({ ...current, connections }),
      });
      if (!response.ok) throw new Error('configurationUnavailable');
    }
    return { imported, skipped: candidates.length - imported };
  });
}

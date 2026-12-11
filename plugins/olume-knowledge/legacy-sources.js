import { CONNECTION_LOCK, listKnowledgeSources, newKnowledgeSource, readConnectionState, updateManagedSource } from './connection-state.js';

const MAX_IMPORT_BYTES = 512 * 1024;
const KINDS = new Set(['bisheng', 'gbrain']);
const legacyUuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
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
      ...(typeof source.id === 'string' && legacyUuid.test(source.id) ? { legacyId: source.id } : {}),
    };
  });
}

export async function importLegacySources(file, fetcher, locks) {
  if (!file || file.size > MAX_IMPORT_BYTES) throw new Error('invalidImport');
  const candidates = parseLegacySources(await file.text());
  return locks.request(CONNECTION_LOCK, { mode: 'exclusive' }, async () => {
    const { configured, managed } = await listKnowledgeSources(fetcher);
    const current = await readConnectionState(fetcher);
    const connections = { ...current.connections };
    const known = new Set(configured.map(identity));
    const knownIds = new Set(configured.map(source => source.legacyId).filter(Boolean));
    const unmarked = new Map();
    for (const source of configured.filter(source => !source.legacyId)) {
      const signature = identity(source);
      unmarked.set(signature, (unmarked.get(signature) ?? 0) + 1);
    }
    let imported = 0;
    for (const candidate of candidates) {
      if (!candidate) continue;
      const signature = identity(candidate);
      const legacyId = candidate.legacyId;
      if (!managed || !legacyId) {
        if (known.has(signature)) continue;
      } else {
        if (knownIds.has(legacyId)) continue;
        if (unmarked.get(signature) > 0) {
          unmarked.set(signature, unmarked.get(signature) - 1);
          knownIds.add(legacyId);
          continue;
        }
      }
      if (managed) {
        const { startDisabled, legacyId, ...profile } = candidate;
        await updateManagedSource(fetcher, newKnowledgeSource(), undefined, 'PUT', { action: 'draft', profile, startDisabled, legacyId });
        if (legacyId) knownIds.add(legacyId);
      } else {
        const slot = [candidate.kind, 'source1', 'source2'].find(key => !connections[key] ||
          connections[key].state === 'disconnected');
        if (!slot) continue;
        connections[slot] = { ...candidate, state: 'draft' };
      }
      known.add(signature);
      imported++;
    }
    if (imported && !managed) {
      const response = await fetcher('/kv', {
        method: 'PUT', body: JSON.stringify({ ...current, connections }),
      });
      if (!response.ok) throw new Error('configurationUnavailable');
    }
    return { imported, skipped: candidates.length - imported };
  });
}

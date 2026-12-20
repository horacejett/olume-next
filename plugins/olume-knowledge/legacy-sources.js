import { CONNECTION_LOCK, configuredConnection, newKnowledgeSource, readConnectionState, writeState } from './connection-state.js';
import { isPrivateOrLoopbackIpAddress } from '../../packages/browser-control-runtime/src/_generated/packages/net-policy/ip.js';

const MAX_IMPORT_BYTES = 512 * 1024;
const KINDS = new Set(['bisheng', 'gbrain']);
const legacyUuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const bounded = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const identity = ({ kind, url, username }) => JSON.stringify([kind, url, username || '']);

// 只用于填写初值。工作进程仍按用户确认的地址验证实际 DNS 结果。
export function suggestLocalNetwork(kind, url) {
  const host = url.hostname;
  if (kind === 'gbrain') return url.protocol === 'http:' || Boolean(url.port) || !host.includes('.');
  return isPrivateOrLoopbackIpAddress(host) || (!host.includes('.') && !host.includes(':')) ||
    /\.(?:localhost|local|internal|lan)$/u.test(host);
}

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
      local: suggestLocalNetwork(source.type, url),
      startDisabled: source.enabled === false,
      ...(typeof source.id === 'string' && legacyUuid.test(source.id) ? { legacyId: source.id } : {}),
    };
  });
}

export async function importLegacySources(file, fetcher, locks) {
  if (!file || file.size > MAX_IMPORT_BYTES) throw new Error('invalidImport');
  const candidates = parseLegacySources(await file.text());
  return locks.request(CONNECTION_LOCK, { mode: 'exclusive' }, async () => {
    const current = await readConnectionState(fetcher);
    const connections = { ...current.connections };
    const configured = Object.keys(connections).map(key => configuredConnection(current, key)).filter(Boolean);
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
      if (!legacyId) {
        if (known.has(signature)) continue;
      } else {
        if (knownIds.has(legacyId)) continue;
        if (unmarked.get(signature) > 0) {
          unmarked.set(signature, unmarked.get(signature) - 1);
          knownIds.add(legacyId);
          continue;
        }
      }
      connections[newKnowledgeSource()] = { ...candidate, state: 'draft' };
      if (legacyId) knownIds.add(legacyId);
      known.add(signature);
      imported++;
    }
    if (imported) await writeState(fetcher, { ...current, connections });
    return { imported, skipped: candidates.length - imported };
  });
}

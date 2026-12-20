export const CONNECTION_LOCK = 'olume-connectors-configuration';

export async function readConnectionState(fetcher) {
  const response = await fetcher('/kv', { cache: 'no-store' });
  if (!response.ok) throw new Error('configurationUnavailable');
  return await response.json();
}

export function readyGeneration(state, source) {
  const connection = state.connections?.[source];
  return connection?.state === 'ready' && typeof connection.generation === 'string'
    ? connection.generation
    : undefined;
}

/** Host /kv writes are whole-object replacements. Serialize mutations across plugin views. */
export async function changeConnection({ fetcher, locks, source, generation, commit, enabled }) {
  await locks.request(CONNECTION_LOCK, { mode: 'exclusive' }, async () => {
    const current = await readConnectionState(fetcher);
    async function write(state) {
      const next = {
        ...current,
        connections: { ...current.connections, [source]: { generation, state } },
      };
      const response = await fetcher('/kv', { method: 'PUT', body: JSON.stringify(next) });
      if (!response.ok) throw new Error('configurationUnavailable');
    }
    await write('changing');
    await commit();
    await write(enabled ? 'ready' : 'disconnected');
  });
}

// 宿主限制整份 KV 为 64 KiB。给简版 Abstract 的保存、断开操作留出所需空间。
function fitTaskSources(state, sources) {
  const encoder = new TextEncoder();
  const bytes = (value) => encoder.encode(JSON.stringify(value)).length;
  const connections = {
    ...state.connections, abstract: { generation: '0'.repeat(36), state: 'disconnected' },
  };
  const base = { ...state, connectorPlatformEnabled: true, connectorSourcesV1: [] };
  let remaining = 64 * 1024 - Math.max(bytes(base), bytes({ ...base, connections }));
  if (bytes(sources) - bytes([]) <= remaining) return sources;

  // 容量不足时优先保留已同步的可用账号，避免目录重排或过期账号挤掉它们。
  const previous = Array.isArray(state.connectorSourcesV1) ? state.connectorSourcesV1 : [];
  const known = new Set(previous.map((row) => row?.id));
  function priority(row) {
    if (row.state === 'expired') return 2;
    return known.has(row.id) ? 0 : 1;
  }
  const selected = [];
  for (const row of sources.toSorted((a, b) => priority(a) - priority(b))) {
    const size = bytes(row) + (selected.length ? 1 : 0);
    if (size > remaining) continue;
    selected.push(row);
    remaining -= size;
  }
  return selected;
}

export function projectConnections(state, current) {
  const sources = current.filter((row) => !row.virtual && row.configured)
    .map((row) => ({
      id: row.id, label: row.connectionName || row.service, providerId: row.service,
      state: row.status === 'reauth_required' ? 'expired' : 'connected',
    }));
  const published = fitTaskSources(state, sources);
  return {
    value: { ...state, connectorPlatformEnabled: true, connectorSourcesV1: published },
    missing: sources.length - published.length,
  };
}

export async function writeSecret(key, value) {
  const response = await fetch('/secrets/' + key, {
    method: value ? 'PUT' : 'DELETE', body: value ? JSON.stringify({ value }) : undefined,
  });
  if (!response.ok) throw new Error('无法更新本机凭据库。');
}

// 调用方持有 CONNECTION_LOCK，保证控制台和首个任务不会并发初始化两个密钥。
export async function ensureWorkspaceKey(state) {
  const response = await fetch('/secrets', { cache: 'no-store' });
  if (!response.ok) throw new Error('无法打开本机凭据库。');
  const entry = (await response.json()).find(item => item.key === 'connector_runtime_key');
  if (!entry?.saved) {
    if (entry?.saved !== false || state.connectorPlatformEnabled || state.connectorScope) {
      throw new Error('无法读取原有连接器密钥，请重新打开 OLUME 后重试。');
    }
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const key = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    await writeSecret('connector_runtime_key', key);
  }
}

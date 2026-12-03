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

export const CONNECTION_LOCK = 'olume-knowledge-configuration';
export const SOURCES = ['bisheng', 'gbrain', 'source1', 'source2'];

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

export function configuredConnection(state, source) {
  const connection = state.connections?.[source];
  if (!connection || !SOURCES.includes(source) || connection.state === 'disconnected') return undefined;
  const kind = ['bisheng', 'gbrain'].includes(source) ? source : connection.kind;
  if (kind !== 'bisheng' && kind !== 'gbrain') return undefined;
  return { source, kind, name: connection.name, url: connection.url, username: connection.username,
    local: connection.local === true, state: connection.state, generation: connection.generation,
    epoch: connection.epoch, check: connection.check, startDisabled: connection.startDisabled === true,
  };
}

/** Host /kv writes are whole-object replacements. Serialize mutations across plugin views. */
export async function changeConnection({ fetcher, locks, source, generation, commit, enabled, startDisabled = false, profile }) {
  if (!SOURCES.includes(source)) throw new Error('invalidSource');
  await locks.request(CONNECTION_LOCK, { mode: 'exclusive' }, async () => {
    const current = await readConnectionState(fetcher);
    const previous = configuredConnection(current, source);
    const details = profile ?? previous ?? {};
    // Persist only non-secret display fields. The actual connection remains in the host vault.
    const { kind, name, url, username, local } = details;
    const connection = { generation, kind, name, url, username, local };
    await writeConnection(fetcher, current, source, { ...connection, state: 'changing' });
    await commit();
    await writeConnection(fetcher, current, source, enabled
      ? { ...connection, state: startDisabled ? 'disabled' : 'ready' } : { generation, state: 'disconnected' });
  });
}

export async function setConnectionEnabled({ fetcher, locks, source, generation, enabled, epoch }) {
  await locks.request(CONNECTION_LOCK, { mode: 'exclusive' }, async () => {
    const current = await readConnectionState(fetcher);
    const connection = configuredConnection(current, source);
    if (connection?.generation !== generation || !['ready', 'disabled'].includes(connection.state)) {
      throw new Error('configurationChanged');
    }
    await writeConnection(fetcher, current, source, { ...current.connections[source], epoch,
      state: enabled ? 'ready' : 'disabled',
    });
  });
}

export async function saveConnectionCheck({ fetcher, locks, source, generation, ok }) {
  await locks.request(CONNECTION_LOCK, { mode: 'exclusive' }, async () => {
    const current = await readConnectionState(fetcher);
    const connection = configuredConnection(current, source);
    if (connection?.generation !== generation || connection.state !== 'ready') return;
    await writeConnection(fetcher, current, source, { ...current.connections[source], check: { ok, at: new Date().toISOString() } });
  });
}

async function writeConnection(fetcher, current, source, connection) {
  const response = await fetcher('/kv', { method: 'PUT', body: JSON.stringify({
    ...current, connections: { ...current.connections, [source]: connection },
  }) });
  if (!response.ok) throw new Error('configurationUnavailable');
}

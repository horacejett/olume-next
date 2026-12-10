export const CONNECTION_LOCK = 'olume-knowledge-configuration';
export const LEGACY_SOURCES = ['bisheng', 'gbrain', 'source1', 'source2'];
export const MANAGED_SOURCE_ROUTE = '/secrets/knowledge-sources';
export const MANAGED_SOURCE_PATTERN = /^ks_[a-f0-9]{24}$/u;
export const isManagedSource = source => typeof source === 'string' && MANAGED_SOURCE_PATTERN.test(source);
export const isKnowledgeSource = source => LEGACY_SOURCES.includes(source) || isManagedSource(source);
export const newKnowledgeSource = () => 'ks_' + crypto.randomUUID().replaceAll('-', '').slice(0, 24);

export async function readConnectionState(fetcher) {
  const response = await fetcher('/kv', { cache: 'no-store' });
  if (!response.ok) throw new Error('configurationUnavailable');
  return await response.json();
}

export function configuredConnection(state, source) {
  const connection = state.connections?.[source];
  if (!connection || !isKnowledgeSource(source) || connection.state === 'disconnected') return undefined;
  const kind = ['bisheng', 'gbrain'].includes(source) ? source : connection.kind;
  if (kind !== 'bisheng' && kind !== 'gbrain') return undefined;
  return { source, kind, name: connection.name, url: connection.url, username: connection.username,
    local: connection.local === true, state: connection.state, generation: connection.generation,
    epoch: connection.epoch, check: connection.check, startDisabled: connection.startDisabled === true,
    saved: connection.saved === true, legacyId: connection.legacyId,
  };
}

export async function readSourceConfiguration(fetcher, source) {
  if (isManagedSource(source)) {
    const response = await fetcher(`${MANAGED_SOURCE_ROUTE}/${source}`, { cache: 'no-store' });
    if (response.status === 404) return;
    if (!response.ok) throw new Error('configurationUnavailable');
    const entry = await response.json();
    if (entry.source === source) return configuredConnection({ connections: { [source]: entry } }, source);
    return;
  }
  if (LEGACY_SOURCES.includes(source)) return configuredConnection(await readConnectionState(fetcher), source);
}

export async function listKnowledgeSources(fetcher) {
  const [state, page] = await Promise.all([
    readConnectionState(fetcher),
    fetcher(MANAGED_SOURCE_ROUTE, { cache: 'no-store' }),
  ]);
  const configured = LEGACY_SOURCES.map(source => configuredConnection(state, source)).filter(Boolean);
  const unavailable = [];
  if (page.status === 404) return { configured, managed: false, unavailable };
  let response = page;
  let previous;
  do {
    if (!response.ok) throw new Error('configurationUnavailable');
    const { sources, unavailable: errors, next } = await response.json();
    if (!Array.isArray(sources)) throw new Error('configurationUnavailable');
    for (const entry of sources) {
      if (!isManagedSource(entry.source)) continue;
      const config = configuredConnection({ connections: { [entry.source]: entry } }, entry.source);
      if (config) configured.push(config);
    }
    if (Array.isArray(errors)) unavailable.push(...errors.filter(isManagedSource));
    if (!next) break;
    if (!isManagedSource(next) || (previous && next <= previous)) throw new Error('configurationUnavailable');
    previous = next;
    response = await fetcher(`${MANAGED_SOURCE_ROUTE}/page/${next}`, { cache: 'no-store' });
  } while (response);
  return { configured, managed: true, unavailable };
}

export async function updateManagedSource(fetcher, source, config, method, changes = {}) {
  if (!isManagedSource(source)) throw new Error('invalidSource');
  const response = await fetcher(`${MANAGED_SOURCE_ROUTE}/${source}`, {
    method,
    body: JSON.stringify({ generation: config?.generation ?? null, epoch: config?.epoch ?? null, ...changes }),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || 'configurationUnavailable');
  }
  return response.status === 204 ? undefined : await response.json();
}

/** Host /kv writes are whole-object replacements. Serialize mutations across plugin views. */
export async function changeConnection({ fetcher, locks, source, generation, commit, enabled, startDisabled = false, profile }) {
  if (!LEGACY_SOURCES.includes(source)) throw new Error('invalidSource');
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

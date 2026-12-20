export const CONNECTION_LOCK = 'olume-knowledge-configuration';
// 旧版固定槽位只属于原来的两个来源。所有新连接均沿用 ks_ 密封记录。
export const SOURCE_NAMES = Object.freeze({
  bisheng: 'bisheng', gbrain: 'GBrain', weknora: '腾讯 WeKnora', ima: '腾讯 ima',
  ragflow: 'RAGFlow', dify: 'Dify', llmwiki: 'Microsoft LLM Wiki',
});
/** @param {unknown} kind
 * @returns {kind is keyof typeof SOURCE_NAMES} */
export const isSourceType = kind => typeof kind === 'string' && Object.hasOwn(SOURCE_NAMES, kind);
export const IMA_ORIGIN = 'https://ima.qq.com';
export const supportsWebImport = kind => ['ima', 'weknora', 'ragflow'].includes(kind);
export const supportsCustomHttps = kind => ['bisheng', 'weknora', 'ragflow', 'dify'].includes(kind);
export const LEGACY_SOURCES = ['bisheng', 'gbrain'];
export const MANAGED_SOURCE_PATTERN = /^ks_[a-f0-9]{24}$/u;
export const isManagedSource = source => typeof source === 'string' && MANAGED_SOURCE_PATTERN.test(source);
export const isKnowledgeSource = source => LEGACY_SOURCES.includes(source) || isManagedSource(source);
export const newKnowledgeSource = () => 'ks_' + crypto.randomUUID().replaceAll('-', '').slice(0, 24);

export async function readConnectionState(fetcher) {
  const response = await fetcher('/kv', { cache: 'no-store' });
  if (!response.ok) throw new Error('configurationUnavailable');
  const current = await response.json();
  if (!current || typeof current !== 'object' || Array.isArray(current) ||
    (current.connections !== undefined && (!current.connections || typeof current.connections !== 'object' ||
    Array.isArray(current.connections)))) throw new Error('configurationUnavailable');
  // 不把验收版独有的槽位误认为空配置，也不覆盖其他格式。
  for (const [id, config] of Object.entries(current.connections ?? {})) {
    if (config?.state === 'disconnected') continue;
    if (!isKnowledgeSource(id) || !config || !['ready', 'disabled', 'changing', 'draft'].includes(config.state)
      || (isManagedSource(id) && config.state !== 'draft' && typeof config.sealed !== 'string')) {
      throw new Error('legacyConflict');
    }
  }
  return current;
}

export function configuredConnection(state, source) {
  const connection = state.connections?.[source];
  if (!connection || !isKnowledgeSource(source) || connection.state === 'disconnected') return undefined;
  const kind = LEGACY_SOURCES.includes(source) ? source : connection.kind;
  if (!isSourceType(kind)) return undefined;
  return { source, kind, name: connection.name, url: connection.url, username: connection.username,
    hasUploadKey: kind === 'weknora' && connection.hasUploadKey === true,
    local: connection.local === true, state: connection.state, generation: connection.generation,
    epoch: connection.epoch, check: connection.check, startDisabled: connection.startDisabled === true,
    saved: connection.saved === true, legacyId: connection.legacyId,
  };
}

export async function readSourceConfiguration(fetcher, source) {
  const current = await readConnectionState(fetcher);
  const config = configuredConnection(current, source);
  if (!config) return;
  if (isManagedSource(source)) config.sealed = current.connections[source].sealed;
  return config;
}

export async function listKnowledgeSources(fetcher) {
  const current = await readConnectionState(fetcher);
  const configured = Object.keys(current.connections ?? {}).map(id => configuredConnection(current, id)).filter(Boolean);
  return { configured };
}

function verifySnapshot(previous, expected) {
  if (expected === undefined) return;
  if (previous?.generation !== expected?.generation || previous?.state !== expected?.state ||
      previous?.epoch !== expected?.epoch) throw new Error('configurationChanged');
}

// 同一插件设置页和工作台共用一把 Web Lock，沿用连接器的单次密钥交接协议。
const randomKey = () => crypto.getRandomValues(new Uint8Array(32));
const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');

async function writeSecret(fetcher, key, value) {
  const response = await fetcher('/secrets/' + key, {
    method: value ? 'PUT' : 'DELETE', body: value ? JSON.stringify({ value }) : undefined,
  });
  if (!response.ok) throw new Error('credentialUnavailable');
}

export async function changeSealedConnection({ fetcher, locks, source, expected, profile, generation, value, enabled, seal }) {
  if (!isManagedSource(source)) throw new Error('invalidSource');
  await locks.request(CONNECTION_LOCK, { mode: 'exclusive' }, async () => {
    const current = await readConnectionState(fetcher);
    const previous = configuredConnection(current, source);
    verifySnapshot(previous, expected);
    if (!value) {
      if (!previous) throw new Error('invalidSource');
      const connections = { ...current.connections };
      delete connections[source];
      return writeState(fetcher, { ...current, connections });
    }
    const vault = await fetcher('/secrets', { cache: 'no-store' });
    if (!vault.ok) throw new Error('credentialUnavailable');
    const entries = await vault.json();
    const key = entries.find(item => item.key === 'vault_key');
    const scope = current.knowledgeScope;
    const hasSealed = Object.values(current.connections ?? {}).some(item => item.sealed);
    if (scope && !/^[a-f0-9]{64}$/u.test(scope) || hasSealed && !scope) throw new Error('vaultMismatch');
    if (key?.saved !== true) {
      // 仅全新的库可生成密钥。保留密钥指纹，即使最后一个来源被删除也禁止重新生成。
      if (key?.saved !== false || scope || hasSealed) throw new Error('vaultMismatch');
      const bytes = randomKey();
      try {
        await writeSecret(fetcher, 'vault_key', hex(bytes));
      } finally {
        bytes.fill(0);
      }
    }
    let result;
    try {
      await writeSecret(fetcher, 'vault_input', value);
      result = await seal({ source, generation, scope });
    } finally {
      await writeSecret(fetcher, 'vault_input');
    }
    if (typeof result?.sealed !== 'string' || !result.sealed || !/^[a-f0-9]{64}$/u.test(result.scope) || scope && scope !== result.scope) {
      throw new Error('vaultMismatch');
    }
    const connection = { ...profile, generation, sealed: result.sealed, state: enabled ? 'ready' : 'disabled',
      legacyId: previous?.legacyId };
    await writeConnection(fetcher, { ...current, knowledgeScope: result.scope }, source, connection);
  });
}

/** Host /kv writes are whole-object replacements. Serialize mutations across plugin views. */
export async function changeConnection({ fetcher, locks, source, generation, commit, enabled, startDisabled = false, profile, expected }) {
  if (!LEGACY_SOURCES.includes(source)) throw new Error('invalidSource');
  await locks.request(CONNECTION_LOCK, { mode: 'exclusive' }, async () => {
    const current = await readConnectionState(fetcher);
    const previous = configuredConnection(current, source);
    verifySnapshot(previous, expected);
    // 旧版升级、导入草稿和并发新建都不得覆盖未识别的既有凭据。
    if (expected === null || expected?.state === 'draft') {
      const response = await fetcher('/secrets', { cache: 'no-store' });
      if (!response.ok) throw new Error('configurationUnavailable');
      const keys = await response.json();
      if (!Array.isArray(keys) || !keys.some(item => item.key === source + '_connection' && item.saved === false)) {
        throw new Error('configurationChanged');
      }
    }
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

export async function setConnectionEnabled({ fetcher, locks, source, generation, enabled, epoch, name, expectedEpoch }) {
  await locks.request(CONNECTION_LOCK, { mode: 'exclusive' }, async () => {
    const current = await readConnectionState(fetcher);
    const connection = configuredConnection(current, source);
    if (connection?.generation !== generation || (name && connection?.epoch !== expectedEpoch) || !['ready', 'disabled'].includes(connection.state)) {
      throw new Error('configurationChanged');
    }
    await writeConnection(fetcher, current, source, { ...current.connections[source], epoch, ...(name ? { name } : {}),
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
  await writeState(fetcher, { ...current, connections: { ...current.connections, [source]: connection } });
}

export async function writeState(fetcher, next) {
  const response = await fetcher('/kv', { method: 'PUT', body: JSON.stringify(next) });
  if (!response.ok) throw new Error('configurationUnavailable');
}

import { randomUUID } from 'node:crypto';
import type { InstalledGhost } from '../../shared/ghost.js';
import { GhostKvError } from './ghostKvStore.js';

export const KNOWLEDGE_SOURCE_VAULT_PATH = '/secrets/knowledge-sources';

const SOURCE_ID = /^ks_[a-f0-9]{24}$/u;
const REVISION = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const OPERATIONS = new Set(['probe', 'bases', 'browse', 'search', 'read', 'chunks', 'preview', 'graph', 'expand',
  'createBegin', 'createChunk', 'createFinish', 'createCancel']);
const PAGE_SIZE = 40;

interface SourceProfile {
  kind: 'bisheng' | 'gbrain';
  name: string;
  url: string;
  username?: string;
  local: boolean;
}

interface VaultRecord extends SourceProfile {
  version: 3;
  generation: string;
  epoch: string;
  state: 'draft' | 'ready' | 'disabled';
  check?: { ok: boolean; at: string };
  startDisabled?: boolean;
  legacyId?: string;
  credential?: string;
}

export interface KnowledgeSourceVault {
  keys(): string[];
  read(source: string): string | null;
  write(source: string, value: string): boolean;
  remove(source: string): boolean;
}

export function isKnowledgeSourceKey(value: unknown): value is string {
  return typeof value === 'string' && SOURCE_ID.test(value);
}

/**
 * 扩展与官方桌面知识库当前的安装身份绑定。第三方同名组织安装、旧版、
 * 未批准安装及其它 Node 入口均使用本来就有的凭据能力。
 */
export function supportsKnowledgeSourceVault(ghost: InstalledGhost | null, ghostId: string): boolean {
  const node = ghost?.manifest.node;
  return ghost?.manifest.id === 'olume-knowledge' && ghost.namespace === null && ghost.namespaceState === 'confirmed'
    && ghost.enabled && ghost.approval.state === 'approved' && ghost.instanceKey === ghostId
    && ghost.manifest.confirm === true && node?.entry === 'node/worker.cjs'
    && node.protocol === 'json-rpc-stdio' && (node as unknown as Record<string, unknown>).olumeKnowledgeSourceVault === 1;
}

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function validText(value: unknown, max: number): value is string {
  // eslint-disable-next-line no-control-regex -- 界面文本、地址和凭据不能包含控制字符
  return typeof value === 'string' && value.length <= max && !/[\x00-\x1f\x7f]/u.test(value);
}

function sourceProfile(value: unknown): SourceProfile | undefined {
  const { kind, name, url, username, local } = fields(value);
  if ((kind !== 'bisheng' && kind !== 'gbrain') || !validText(name, 120) || !validText(url, 1024)
    || typeof local !== 'boolean' || (username !== undefined && !validText(username, 200))) return;
  if (!url) return { kind, name, url, local, ...(kind === 'bisheng' && username ? { username } : {}) };
  const endpoint = URL.parse(url);
  if (!endpoint || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) return;
  if (local ? endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:'
    : endpoint.protocol !== 'https:' || Boolean(endpoint.port) || !endpoint.hostname.includes('.')) return;
  return { kind, name, url: endpoint.href, local, ...(kind === 'bisheng' && username ? { username } : {}) };
}

function parseEntry(value: string | null): VaultRecord | undefined {
  if (value === null) return;
  const data = fields(JSON.parse(value));
  const profile = sourceProfile(data);
  const { version, generation, epoch, state, credential, check, startDisabled, legacyId } = data;
  if (!profile || version !== 3 || typeof generation !== 'string' || !REVISION.test(generation)
    || typeof epoch !== 'string' || !REVISION.test(epoch) || (state !== 'draft' && state !== 'ready' && state !== 'disabled')
    || (state !== 'draft' && (!profile.url || !validText(credential, 2048) || !credential
      || profile.kind === 'bisheng' && !profile.username))
    || (state === 'draft' && credential !== undefined)) throw new Error('Invalid knowledge source record');
  const checked = fields(check);
  return { ...profile, version, generation, epoch, state,
    ...(typeof credential === 'string' ? { credential } : {}),
    ...(typeof checked.ok === 'boolean' && typeof checked.at === 'string' ? { check: { ok: checked.ok, at: checked.at } } : {}),
    ...(startDisabled === true ? { startDisabled } : {}),
    ...(typeof legacyId === 'string' && REVISION.test(legacyId) ? { legacyId } : {}),
  };
}

function publicEntry(source: string, entry: VaultRecord) {
  const { credential, version: _version, ...profile } = entry;
  return { ...profile, source, saved: credential !== undefined };
}

function rejected(status: number, error: string) {
  return { status, body: JSON.stringify({ error }) };
}

function save(vault: KnowledgeSourceVault, source: string, entry: VaultRecord) {
  if (!vault.write(source, JSON.stringify(entry))) return rejected(500, 'credentialUnavailable');
  return { status: 200, body: JSON.stringify(publicEntry(source, entry)) };
}

export function knowledgeSourceRequest(method: string, params: unknown) {
  const [source, operation, ...rest] = method.split('/');
  if (!isKnowledgeSourceKey(source)) return;
  const { generation, epoch } = fields(params);
  return { source, valid: rest.length === 0 && OPERATIONS.has(operation ?? ''),
    generation, epoch };
}

export function approvedKnowledgeSourceCredential(value: string | null, request: NonNullable<ReturnType<typeof knowledgeSourceRequest>>) {
  const entry = parseEntry(value);
  if (request.valid && entry?.state === 'ready' && entry.generation === request.generation && entry.epoch === request.epoch) {
    // Node 仅接收这一次请求指定的记录；公开的来源列表不经过此分支。
    const { kind, name, url, username, credential, generation, local } = entry;
    return JSON.stringify({ version: 2, kind, name, url, username, credential, revision: generation,
      ...(local ? { privateOrigin: new URL(url).origin } : {}),
    });
  }
}

/** 同安装的每个新增来源与凭据原子写入一条安全存储记录。 */
export async function handleKnowledgeSourceVault(args: {
  method: string;
  pathname: string;
  readBodyText(): Promise<string>;
  isCurrent(): boolean;
  vault: KnowledgeSourceVault;
  confirm(profile: SourceProfile): Promise<boolean>;
  now?: () => Date;
}): Promise<{ status: number; body?: string }> {
  const { method, pathname, readBodyText, isCurrent, vault } = args;
  if (!isCurrent()) return rejected(403, 'configurationChanged');
  const subPath = pathname.slice(KNOWLEDGE_SOURCE_VAULT_PATH.length);
  try {
    if (subPath === '' || subPath.startsWith('/page/')) {
      if (method !== 'GET') return rejected(405, 'invalidRequest');
      const after = subPath ? subPath.slice('/page/'.length) : '';
      if (subPath && !isKnowledgeSourceKey(after)) return rejected(400, 'invalidRequest');
      const keys = vault.keys().filter(key => isKnowledgeSourceKey(key) && key > after).sort();
      const unavailable: string[] = [];
      const sources = keys.slice(0, PAGE_SIZE).flatMap(source => {
        try {
          const entry = parseEntry(vault.read(source));
          return entry ? [publicEntry(source, entry)] : [];
        } catch {
          unavailable.push(source);
          return [];
        }
      });
      const next = keys.length > PAGE_SIZE ? keys[PAGE_SIZE - 1] : undefined;
      return { status: 200, body: JSON.stringify({ sources, unavailable, next }) };
    }

    const source = subPath.slice(1);
    if (!isKnowledgeSourceKey(source)) return rejected(404, 'invalidSource');
    if (method === 'GET') {
      const entry = parseEntry(vault.read(source));
      return entry ? { status: 200, body: JSON.stringify(publicEntry(source, entry)) } : rejected(404, 'invalidSource');
    }
    if (method !== 'PUT' && method !== 'DELETE') return rejected(405, 'invalidRequest');
    let body: unknown;
    try {
      body = JSON.parse(await readBodyText());
    } catch (error) {
      return rejected(error instanceof GhostKvError && error.code === 'TOO_LARGE' ? 413 : 400, 'invalidRequest');
    }
    if (!isCurrent()) return rejected(403, 'configurationChanged');
    const data = fields(body);
    const previous = parseEntry(vault.read(source));
    if ((previous?.generation ?? null) !== data.generation || (previous?.epoch ?? null) !== data.epoch) {
      return rejected(409, 'configurationChanged');
    }
    if (method === 'DELETE') {
      return vault.remove(source) ? { status: 204 } : rejected(500, 'credentialUnavailable');
    }

    let next: VaultRecord;
    if (data.action === 'check') {
      if (previous?.state !== 'ready' || typeof data.ok !== 'boolean') return rejected(409, 'configurationChanged');
      next = { ...previous, check: { ok: data.ok, at: (args.now?.() ?? new Date()).toISOString() } };
    } else if (data.action === 'toggle') {
      if (!previous || previous.state === 'draft' || typeof data.enabled !== 'boolean') return rejected(409, 'configurationChanged');
      next = { ...previous, state: data.enabled ? 'ready' : 'disabled', epoch: randomUUID() };
    } else {
      const profile = sourceProfile(data.profile);
      if (!profile) return rejected(400, 'invalidAddress');
      const identity = { version: 3 as const, generation: randomUUID(), epoch: randomUUID() };
      if (data.action === 'draft' && !previous) {
        next = { ...profile, ...identity, state: 'draft', startDisabled: data.startDisabled === true,
          ...(typeof data.legacyId === 'string' && REVISION.test(data.legacyId) ? { legacyId: data.legacyId } : {}),
        };
      } else if (data.action === 'connect') {
        if (!profile.url || profile.kind === 'bisheng' && !profile.username || !validText(data.credential, 2048)) {
          return rejected(400, 'invalidRequest');
        }
        if (!data.credential.trim()) {
          if (!previous?.credential || profile.url !== previous.url || profile.kind !== previous.kind
            || profile.local !== previous.local || profile.username !== previous.username) {
            return rejected(400, 'credentialRequired');
          }
          return save(vault, source, { ...previous, name: profile.name });
        }
        if (!await args.confirm(profile)) return rejected(403, 'cancelled');
        if (!isCurrent()) return rejected(403, 'configurationChanged');
        const verified = parseEntry(vault.read(source));
        if ((verified?.generation ?? null) !== data.generation || (verified?.epoch ?? null) !== data.epoch) {
          return rejected(409, 'configurationChanged');
        }
        const disabled = verified?.state === 'disabled' || verified?.state === 'draft' && verified.startDisabled;
        next = { ...profile, ...identity, state: disabled ? 'disabled' : 'ready', credential: data.credential,
          ...(verified?.legacyId ? { legacyId: verified.legacyId } : {}),
        };
      } else return rejected(400, 'invalidRequest');
    }
    return save(vault, source, next);
  } catch {
    return rejected(500, 'configurationUnavailable');
  }
}

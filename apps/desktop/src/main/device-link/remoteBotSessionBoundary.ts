import {
  DL_HISTORY_QUERY_CHANNEL, DL_HISTORY_MESSAGES_CHANNEL, REMOTE_RESOURCE_GET_CHANNEL,
  REMOTE_RESOURCE_INVOKE_CHANNEL, REMOTE_RESOURCE_CHANGED_CHANNEL, parseRemoteResourceRef, topicForPush,
  type RemoteResourceRef,
} from '@cindy/device-link';
import { isCompanionShadowed } from '../companion-cloud/homes.js';
import { currentDbRpcAdmissionClass, type DbRpcAdmissionClass } from '../localDb/client/rpcAdmission.js';

/**
 * - ordinary / visible:正常可见;hidden:伙伴隐藏,任何远端读写都按不存在处理;
 * - background:插件后台隐藏任务,只从列表类结果(任务列表、运行中列表)中排除,单任务读取
 *   与操作照常,手机插件页可深链打开(未结束提示只回 id,已在源查询排除);missing:不存在。
 */
export type RemoteBotSessionAccess = 'ordinary' | 'visible' | 'hidden' | 'background' | 'missing';

/** 列表类 channel:插件后台隐藏任务不出现在这些结果里(与本机任务列表同口径)。 */
const BACKGROUND_EXCLUDED_LIST_CHANNELS = new Set([
  'local-db:sessions:list',
  'maker:list-active',
  'local-db:sessions:interrupted-pending',
]);

// 已迁出的副本只保留明确的历史读取。执行、编辑、插件调用都必须重新核对主机。
const HISTORY_READ_CHANNELS = new Set([
  DL_HISTORY_MESSAGES_CHANNEL,
  'local-db:sessions:get', 'local-db:sessions:get-many',
  'local-db:messages:list', 'local-db:messages:view', 'local-db:messages:work-details',
  'local-db:messages:view-intent', 'local-db:messages:around', 'local-db:messages:around-client-id',
  'local-db:messages:estimatedSessionValue', 'local-db:subagent-runs:list',
  'local-db:subagent-runs:detail', 'local-db:subagent-runs:transcript',
  'maker:input:get-projection', 'maker:get-pending-interactions', 'maker:session-in-turn',
]);

export type RemoteSessionLookupKind = 'session' | 'active-session' | 'bot';
type Lookup = (sessionId: string, kind?: RemoteSessionLookupKind) => Promise<RemoteBotSessionAccess>;
export type RemoteBotSessionBatchLookup = (ids: readonly string[], kind: RemoteSessionLookupKind) => Promise<ReadonlyMap<string, RemoteBotSessionAccess>>;
let lookup: Lookup | null = null;
let batchLookup: RemoteBotSessionBatchLookup | null = null;

type TopicRootLookup = (botId: string, rootSessionId: string) => Promise<boolean>;
let topicRootLookup: TopicRootLookup | null = null;

export function setRemoteBotSessionLookup(
  value: Lookup | null, batch: RemoteBotSessionBatchLookup | null = null, topicRoot: TopicRootLookup | null = null,
): void {
  topicRootLookup = value ? topicRoot : null;
  lookup = value;
  batchLookup = value ? batch : null;
  // Joined requests keep the lookup they were issued against; new ones use the new one.
  pendingPushAccess.clear();
}

/**
 * Push 授权的同轮合并读取(DataLoader 形状,不是缓存)。
 *
 * 同一次同步分发(多控制端扇出、一次批量 flush、一轮离线回放)里的 push 在调用时登记
 * 要查的任务 ID,本轮微任务结束时合并成一次批量读取;读取发出后的登记进入下一轮。
 * 因此每条 push 的授权读取都在它到达 wire 边界之后才发出,结果只交给已登记的请求,
 * 读取结算后不保留——隐藏/删除/换账号之后到达的 push 必然重新读库,与逐条读取同样新鲜。
 * 按 DB 准入等级分轮,后台读不会搭上交互读的轮次(反之亦然)。
 */
interface PushAccessRound {
  readonly ids: Set<string>;
  /** Settles per ID so an injected single lookup failure stays scoped to that ID. */
  readonly result: Promise<ReadonlyMap<string, Promise<RemoteBotSessionAccess>>>;
}
const pendingPushAccess = new Map<`${DbRpcAdmissionClass}:${RemoteSessionLookupKind}`, PushAccessRound>();

function readSessionAccess(
  single: Lookup, batch: RemoteBotSessionBatchLookup | null, ids: readonly string[], kind: RemoteSessionLookupKind,
): ReadonlyMap<string, Promise<RemoteBotSessionAccess>> {
  const access = new Map<string, Promise<RemoteBotSessionAccess>>();
  if (batch) {
    const rows = batch(ids, kind);
    for (const id of ids) access.set(id, rows.then((map) => map.get(id) ?? 'hidden'));
  } else {
    // Injected single-lookup consumers keep the previous one-at-a-time read shape.
    let previous: Promise<unknown> = Promise.resolve();
    for (const id of ids) {
      const current = previous.then(() => single(id, kind));
      access.set(id, current);
      previous = current.catch(() => undefined);
    }
  }
  for (const pending of access.values()) pending.catch(() => undefined);
  return access;
}

function readPushSessionAccess(single: Lookup, ids: readonly string[], kind: RemoteSessionLookupKind): Promise<RemoteBotSessionAccess[]> {
  const admission = `${currentDbRpcAdmissionClass()}:${kind}` as const;
  let round = pendingPushAccess.get(admission);
  if (!round) {
    const roundIds = new Set<string>();
    const activeBatch = batchLookup;
    let start!: () => void;
    const result = new Promise<void>((resolve) => { start = resolve; })
      .then(() => readSessionAccess(single, activeBatch, [...roundIds], kind));
    const created: PushAccessRound = { ids: roundIds, result };
    round = created;
    pendingPushAccess.set(admission, created);
    queueMicrotask(() => {
      if (pendingPushAccess.get(admission) === created) pendingPushAccess.delete(admission);
      start();
    });
  }
  for (const id of ids) round.ids.add(id);
  return round.result.then((access) => Promise.all(ids.map((id) => access.get(id) ?? 'hidden')));
}

function readSingleAccess(single: Lookup, id: string, kind: RemoteSessionLookupKind): Promise<RemoteBotSessionAccess> {
  return readPushSessionAccess(single, [id], kind).then((rows) => rows[0] ?? 'hidden');
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function sessionIds(value: unknown): string[] {
  const row = record(value);
  if (!row) return [];
  return [
    ...(Array.isArray(row.sessionIds) ? row.sessionIds : []),
    row.sessionId, row.parentSessionId, record(row.session)?.id, record(row.message)?.sessionId]
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
}

// 远程卡片、插件名称和邮件的 ref 使用 [sessionId, ...]，包括缓存回包的复验。
function pluginSessionId(ref: RemoteResourceRef | null): string | null {
  if (!ref || !['plugin-results', 'plugin-identities', 'mail-messages'].includes(ref.collectionId)) return null;
  try {
    const ids: unknown = JSON.parse(ref.id);
    if (Array.isArray(ids) && typeof ids[0] === 'string' && ids[0].length > 0 && ids[0].length <= 128) return ids[0];
  } catch { /* 与插件资源读取端一样拒绝无效引用。 */ }
  throw new Error('[NOT_FOUND] Resource does not exist');
}

/** 设置、待办和工作状态使用同一个 BOT 的派生资源 ID。 */
function botIdForResource(id: string): string {
  return /^(?:settings|todos|working):([^/]+)/.exec(id)?.[1] ?? id;
}

export const BOT_DELEGATIONS_CHANNEL = 'maker:bot-delegations:list';
export const NAV_INDEX_CHANNEL = 'local-db:messages:nav-index';

/** Resolve channel-specific Bot IDs before checking generic Session references. */
export async function assertRemoteBotInvocationAllowed(args: unknown[], channel = ''): Promise<void> {
  if (channel === BOT_DELEGATIONS_CHANNEL) {
    const id = args[0];
    if (args.length !== 1 || typeof id !== 'string' || !id.trim() || id.length > 128) {
      throw new Error('[INVALID_PARAMS] Invalid delegation session ID');
    }
    if (!lookup) throw new Error('[HOST_NOT_READY] History visibility is not ready');
    if (await readSingleAccess(lookup, id, 'session') !== 'visible') {
      throw new Error('[NOT_FOUND] Session does not exist');
    }
    return;
  }
  if (channel === NAV_INDEX_CHANNEL) {
    const id = args[0];
    if (!Array.isArray(args) || args.length > 2 || typeof id !== 'string' || !id.trim()) {
      throw new Error('[INVALID_PARAMS] Invalid navigation session ID');
    }
    if (!lookup) throw new Error('[HOST_NOT_READY] History visibility is not ready');
    if (await readSingleAccess(lookup, id, 'session') === 'hidden') {
      throw new Error('[NOT_FOUND] Session does not exist');
    }
    return;
  }
  if (channel === 'local-db:bots:dm-thread:list' || channel === 'local-db:bots:dm-thread:ensure') {
    const body = record(args[0]);
    const botId = body?.botId;
    const rootSessionId = body?.rootSessionId;
    const rootClientId = body?.rootClientId;
    if (args.length !== 1 || typeof botId !== 'string' || !/^\S{1,128}$/.test(botId)
      || typeof rootSessionId !== 'string' || !/^[^:\s]{1,128}$/.test(rootSessionId)
      || (channel.endsWith(':ensure') && (typeof rootClientId !== 'string' || !/^\S{1,256}$/.test(rootClientId)))) {
      throw new Error('[INVALID_PARAMS] Invalid private topic root');
    }
    if (!lookup) throw new Error('[HOST_NOT_READY] Topic visibility is not ready');
    // 在正式入口用一次联表核对归属；两个各自可见的不同 BOT 不能拼成同一个话题。
    const allowed = topicRootLookup
      ? await topicRootLookup(botId, rootSessionId)
      : await lookup(botId, 'bot') === 'visible' && await lookup(rootSessionId, 'session') === 'visible';
    if (!allowed || (channel.endsWith(':ensure') && isCompanionShadowed(botId))) {
      throw new Error('[NOT_FOUND] Topic does not exist');
    }
    return;
  }
  if (channel === DL_HISTORY_QUERY_CHANNEL) {
    if (!lookup) throw new Error('[HOST_NOT_READY] History visibility is not ready');
    const request = record(args[0]);
    const query = record(request?.args);
    const ids = query?.session_ids;
    if (ids !== undefined && (!Array.isArray(ids) || ids.length > 50 || ids.some((id) => typeof id !== 'string' || !id || id.length > 512))) {
      throw new Error('[INVALID_PARAMS] Invalid history session IDs');
    }
    if (request?.tool === 'list_tasks') {
      const teammateId = query?.teammate_id;
      if (teammateId !== undefined) {
        if (typeof teammateId !== 'string' || !teammateId || teammateId.length > 256) {
          throw new Error('[INVALID_PARAMS] Invalid history teammate ID');
        }
        if (await readSingleAccess(lookup, teammateId, 'bot') === 'hidden') throw new Error('[NOT_FOUND] History page is no longer available');
      }
      const originId = query?.origin_session_id;
      if (originId !== undefined) {
        if (typeof originId !== 'string' || !originId || originId.length > 512) {
          throw new Error('[INVALID_PARAMS] Invalid history origin session ID');
        }
        if (!originId.includes('::')) {
          const access = await readSingleAccess(lookup, originId, 'session');
          if (access === 'hidden' || access === 'background') throw new Error('[NOT_FOUND] History page is no longer available');
        }
      }
    }
    return;
  }
  if (channel === 'maker:review:start') {
    const id = record(args[0])?.sourceSessionId;
    if (typeof id !== 'string' || !id.trim() || id.length > 512) {
      throw new Error('[INVALID_PARAMS] Invalid review source session ID');
    }
    if (lookup && await lookup(id.trim(), 'active-session') === 'hidden') {
      throw new Error('[NOT_FOUND] Session does not exist');
    }
    return;
  }
  // Review queries nest the target under payload; recheck it before execution
  // and on cached/queued replies just like top-level Session reads.
  if (channel === 'git-review:remote-op') {
    const id = record(record(args[0])?.payload)?.sessionId;
    if (typeof id !== 'string' || !id.trim() || id.length > 256) {
      throw new Error('[INVALID_PARAMS] Invalid review session ID');
    }
    if (lookup && await lookup(id, 'session') === 'hidden') {
      throw new Error('[NOT_FOUND] Session does not exist');
    }
    return;
  }
  if (channel === 'local-db:task-tags:execute') {
    const request = record(args[0]);
    const targets = request?.sessionIds;
    // Match taskTagsTx's ids(..., 100) / text(..., 128) before any DB lookup.
    // Only sessionIds is consumed by this channel; unrelated object fields must
    // not manufacture additional authorization queries.
    if (!request || args.length !== 1 || (
      targets !== undefined && (
        !Array.isArray(targets) || !targets.length || targets.length > 100 ||
        targets.some((id) => typeof id !== 'string' || !id.trim() || id.trim().length > 128)
      )
    ) || (['get', 'attach', 'detach'].includes(String(request.action)) && targets === undefined)) {
      throw new Error('[INVALID_PARAMS] Invalid task tag session IDs');
    }
    if (lookup && Array.isArray(targets)) {
      for (const id of new Set(targets.map((id: string) => id.trim()))) {
        if (await lookup(id, request.action === 'get' ? 'session' : 'active-session') === 'hidden') {
          throw new Error('[NOT_FOUND] Session does not exist');
        }
      }
    }
    return;
  }
  if (!lookup) return;
  if (channel === 'maker:bot-direct-message-thread:get') {
    // The first argument is an opaque thread ID, not a Session. The local service
    // still checks membership; remote access additionally requires a visible viewer.
    // Dispatch calls this again for in-flight, cached and queued reply delivery.
    const viewerBotId = args[1];
    if (typeof viewerBotId !== 'string' || await lookup(viewerBotId, 'bot') !== 'visible') {
      throw new Error('[NOT_FOUND] Resource does not exist');
    }
    return;
  }
  const ids = new Set(args.flatMap((arg, index) => [
    ...(index === 0 && typeof arg === 'string' ? [arg] : []), ...sessionIds(arg),
  ]));
  const kind = channel.startsWith('local-db:bots:') ? 'bot'
    : HISTORY_READ_CHANNELS.has(channel) ? 'session' : 'active-session';
  for (const arg of args) {
    const row = record(arg);
    const ref = record(channel === REMOTE_RESOURCE_INVOKE_CHANNEL ? row?.resourceRef : row?.ref ?? row?.resourceRef);
    if (channel === REMOTE_RESOURCE_GET_CHANNEL || channel === REMOTE_RESOURCE_INVOKE_CHANNEL) {
      const sessionId = pluginSessionId(parseRemoteResourceRef(ref));
      if (sessionId) ids.add(sessionId);
    }
    if (ref?.kind === 'bot' && typeof ref.id === 'string') {
      const botId = botIdForResource(ref.id);
      if (await lookup(botId, 'bot') === 'hidden' || isCompanionShadowed(botId)) {
        throw new Error('[NOT_FOUND] Resource does not exist');
      }
    }
  }
  for (const id of ids) {
    if (await lookup(id, kind) === 'hidden') throw new Error('[NOT_FOUND] Session does not exist');
  }
}

async function assertHistoryReferences(ids: unknown[], kind: 'session' | 'bot', allowBackground = true): Promise<void> {
  if (!lookup) throw new Error('[HOST_NOT_READY] History visibility is not ready');
  if (ids.length > 1000 || ids.some(id => typeof id !== 'string' || !id || id.length > 512))
    throw new Error('[INVALID_PARAMS] Invalid history result');
  const unique = [...new Set(ids as string[])];
  const access = batchLookup ? await batchLookup(unique, kind)
    : new Map(await Promise.all(unique.map(async id => [id, await lookup!(id, kind)] as const)));
  const allowed: RemoteBotSessionAccess[] = kind === 'bot' ? ['visible'] : ['ordinary', 'visible'];
  if (kind === 'session' && allowBackground) allowed.push('background');
  if (unique.some(id => !allowed.includes(access.get(id) ?? 'hidden')))
    throw new Error('[NOT_FOUND] History page is no longer available');
}

export async function projectRemoteSessionResult(channel: string, value: unknown): Promise<unknown> {
  if (channel === BOT_DELEGATIONS_CHANNEL) {
    if (!lookup) throw new Error('[HOST_NOT_READY] History visibility is not ready');
    const result = record(value);
    if (result?.ok !== true || !Array.isArray(result.delegations)) return value;
    // 主会话可列出其他话题发起的委派。按每张卡片实际关联的会话复核，重发时也要重新读取。
    const rows = result.delegations.map(record);
    const ids = (values: unknown[]) => [...new Set(values.filter((id): id is string => typeof id === 'string' && !!id))];
    const botIds = ids(rows.flatMap(row => [row?.requestingBotId, row?.targetBotId]));
    const sessionIds = ids(rows.flatMap(row => [row?.parentSessionId, row?.childSessionId]));
    const [bots, sessions] = await Promise.all([
      readPushSessionAccess(lookup, botIds, 'bot'), readPushSessionAccess(lookup, sessionIds, 'session'),
    ]);
    const visibleBots = new Set(botIds.filter((_, i) => bots[i] === 'visible'));
    const visibleSessions = new Map(sessionIds.map((id, i) => [id, sessions[i]]));
    const delegations = rows.filter(row => {
      if (!row || typeof row.requestingBotId !== 'string' || !visibleBots.has(row.requestingBotId)) return false;
      if (typeof row.parentSessionId !== 'string' || visibleSessions.get(row.parentSessionId) !== 'visible') return false;
      if (row.targetBotId !== null && (typeof row.targetBotId !== 'string' || !visibleBots.has(row.targetBotId))) return false;
      if (row.childSessionId === null) return true;
      return typeof row.childSessionId === 'string'
        && visibleSessions.get(row.childSessionId) === (row.targetBotId === null ? 'ordinary' : 'visible');
    });
    return { ok: true, delegations, visibilityChecked: true };
  }
  if (channel === 'local-db:conversations:search') {
    if (!lookup) throw new Error('[HOST_NOT_READY] History visibility is not ready');
    const row = record(value);
    if (!row || !Array.isArray(row.results)) return value;
    // Search pages can wait in the transport cache while a companion is hidden.
    // Re-check personal ownership before returning snippets or identity metadata.
    const ids = [...new Set(row.results.flatMap(item => {
      const id = record(record(record(item)?.session)?.companion)?.id;
      return typeof id === 'string' ? [id] : [];
    }))];
    const access = batchLookup
      ? await batchLookup(ids, 'bot')
      : new Map(await Promise.all(ids.map(async id => [id, await lookup!(id, 'bot')] as const)));
    const results = row.results.filter(item => {
      const id = record(record(record(item)?.session)?.companion)?.id;
      return typeof id !== 'string' || access.get(id) === 'visible';
    });
    return { ...row, results };
  }
  if (channel === DL_HISTORY_QUERY_CHANNEL) {
    if (!lookup) throw new Error('[HOST_NOT_READY] History visibility is not ready');
    // Rechecked on normal, cached and queued delivery by the existing dispatch path.
    const row = record(value);
    if (!row || row.ok !== true) return value;
    if (Array.isArray(row.tasks)) {
      if (typeof row.teammate_id === 'string') {
        await assertHistoryReferences([row.teammate_id], 'bot');
      }
      const recent = Array.isArray(row.recentInView) ? row.recentInView : null;
      const taskRows = [...row.tasks, ...(recent ?? [])].map(record);
      await assertHistoryReferences(taskRows.map(item => item?.id), 'session', false);
      const botIds = [...new Set(taskRows.flatMap(item => [item?.ownerBotId, record(item?.companion)?.id])
        .filter((id): id is string => typeof id === 'string'))];
      if (!botIds.length) return value;
      const visible = batchLookup
        ? await batchLookup(botIds, 'bot')
        : new Map(await Promise.all(botIds.map(async id => [id, await lookup!(id, 'bot')] as const)));
      const projectTask = (item: unknown) => {
        const { ownerBotId, companion, ...task } = record(item)!;
        const companionRef = record(companion);
        const companionId = companionRef?.id;
        const canShowCompanion = typeof companionId === 'string' && visible.get(companionId) === 'visible';
        if (!canShowCompanion && companionRef && (
          companionRef.role !== 'collab' || task.kind === 'companion'
            || (typeof companionRef.name === 'string' && task.title === companionRef.name.trim().slice(0, 100))
        )) {
          throw new Error('[NOT_FOUND] History page is no longer available');
        }
        return {
          ...task,
          ...(typeof ownerBotId === 'string' && visible.get(ownerBotId) === 'visible' ? { ownerBotId } : {}),
          ...(canShowCompanion ? { companion } : {}),
        };
      };
      return { ...row, tasks: row.tasks.map(projectTask), ...(recent ? { recentInView: recent.map(projectTask) } : {}) };
    }
    const listing = Array.isArray(row.sessions);
    if (!listing && !Array.isArray(row.hits)) throw new Error('[INVALID_PARAMS] Invalid history result');
    const entries = (listing ? row.sessions : row.hits) as unknown[];
    const ids = [...new Set(entries.flatMap((item) => {
      const entry = record(item);
      return [listing ? entry?.id : entry?.sessionId, ...(listing ? [entry?.parentSessionId] : [])]
        .filter((id): id is string => typeof id === 'string');
    }))];
    const access = new Map<string, RemoteBotSessionAccess>();
    if (batchLookup) {
      for (const [id, status] of await batchLookup(ids, 'session')) access.set(id, status);
    } else {
      for (const id of ids) access.set(id, await lookup(id, 'session'));
    }
    const visible = (id: unknown) => typeof id === 'string'
      && (access.get(id) === 'ordinary' || access.get(id) === 'visible' || access.get(id) === 'background');
    // The page and its foreign references share one fresh, source-owned lookup.
    // Missing or hidden page members invalidate pagination; optional parents
    // are simply omitted, including on cached/queued delivery after a hide.
    if (entries.some((item) => !visible(listing ? record(item)?.id : record(item)?.sessionId))) {
      throw new Error('[NOT_FOUND] History page is no longer available');
    }
    if (Array.isArray(row.sessions)) {
      const sessions = row.sessions.map((item) => {
        const { parentSessionId, ...session } = record(item)!;
        return visible(parentSessionId) ? { ...session, parentSessionId } : session;
      });
      return { ...row, sessions };
    }
    const allowed = new Set(entries.map((hit) => record(hit)?.sessionId));
    return { ...row,
      sessions: Object.fromEntries(Object.entries(record(row.sessions) ?? {}).filter(([id]) => allowed.has(id))),
      // Hidden results must not reveal their content, metadata or candidate count.
      pool_size: undefined,
    };
  }
  if (!lookup || ![
      'local-db:task-tags:execute',
      'local-db:sessions:get', 'local-db:sessions:get-many', 'local-db:sessions:list', 'maker:list-active', 'local-db:sessions:interrupted-pending', 'local-db:bots:get', 'local-db:bots:list', 'maker:remote-resources:get', 'maker:remote-resources:list'].includes(channel)) return value;
  if (channel === 'local-db:task-tags:execute') {
    const row = record(value);
    if (!row) return value;
    return {
      ...row,
      sessions: await projectRemoteSessionResult('local-db:sessions:list', row.sessions),
    };
  }
  const activeLookup = lookup;
  const activeBatchLookup = batchLookup;
  const excludeBackground = BACKGROUND_EXCLUDED_LIST_CHANNELS.has(channel);
  const lookupKind = (kind: 'session' | 'bot'): RemoteSessionLookupKind =>
    kind === 'session' && excludeBackground ? 'active-session' : kind;
  const identity = (item: unknown) => {
    if (channel === 'local-db:sessions:interrupted-pending' && typeof item === 'string') {
      return { id: item, kind: 'session' as const };
    }
    const row = record(item);
    const ref = record(row?.ref);
    if (channel.startsWith('maker:remote-resources:') && ref?.kind !== 'bot') return null;
    const id = ref?.kind === 'bot' && typeof ref.id === 'string' ? botIdForResource(ref.id) : ref?.id ?? row?.id ?? row?.sessionId;
    if (!row || typeof id !== 'string') return null;
    return { id, kind: ref?.kind === 'bot' || channel.startsWith('local-db:bots:') ? 'bot' as const : 'session' as const };
  };
  const excluded = (access: RemoteBotSessionAccess, key: NonNullable<ReturnType<typeof identity>>) =>
    access === 'hidden' || (excludeBackground && access === 'background') ||
    (key.kind === 'bot' && channel !== 'local-db:bots:get' && isCompanionShadowed(key.id));
  const project = async (item: unknown) => {
    const key = identity(item);
    if (!key) return item;
    return excluded(await activeLookup(key.id, lookupKind(key.kind)), key) ? null : item;
  };
  if (Array.isArray(value)) {
    const identities = value.map(identity);
    const accessByKind = new Map<'session' | 'bot', ReadonlyMap<string, RemoteBotSessionAccess>>();
    for (const kind of ['session', 'bot'] as const) {
      const ids = [...new Set(identities.filter((key) => key?.kind === kind).map((key) => key!.id))];
      if (!ids.length) continue;
      if (activeBatchLookup) {
        accessByKind.set(kind, await activeBatchLookup(ids, lookupKind(kind)));
      } else {
        // Injected single-lookup consumers must not recreate the per-row RPC burst.
        const access = new Map<string, RemoteBotSessionAccess>();
        for (const id of ids) access.set(id, await activeLookup(id, lookupKind(kind)));
        accessByKind.set(kind, access);
      }
    }
    return value.filter((item, index) => {
      const key = identities[index];
      return item !== null && (!key || !excluded(accessByKind.get(key.kind)?.get(key.id) ?? 'hidden', key));
    });
  }
  const row = record(value);
  if (row && !row.id && Array.isArray(row.sessions)) {
    const sessions = await projectRemoteSessionResult(channel, row.sessions) as unknown[];
    // 队列或缓存回放时末行可能已隐藏；旧游标同样带有该行 ID，不得单独回传。
    const cursor = channel === 'local-db:sessions:list' && record(row.nextCursor);
    if (cursor && !sessions.some(item => record(item)?.id === cursor.id)) {
      throw new Error('[NOT_FOUND] Session does not exist');
    }
    return { ...row, sessions };
  }
  if (row && Array.isArray(row.items)) {
    const items = await projectRemoteSessionResult(channel, row.items) as unknown[];
    return { ...row, items, ...(items.length !== row.items.length ? { revision: items.map((item) => record(item)?.revision ?? '').join('|') } : {}) };
  }
  const projected = await project(value);
  if (projected === null && channel.endsWith(':get')) throw new Error('[NOT_FOUND] Resource does not exist');
  return projected;
}

/**
 * Called at delivery, including buffered batches and offline replay. The read is
 * shared only with pushes reaching the wire boundary in the same pass (see
 * readPushSessionAccess); it is never reused once issued.
 */
export async function projectRemoteBotPush(
  value: unknown, channel = '', legacyMirrorSessionId?: string,
): Promise<unknown | null> {
  if (!lookup) return value;
  const ids = sessionIds(value);
  // 协作事件按 leadSessionId 等字段路由，不能只看负载顶层的 sessionId。
  if (legacyMirrorSessionId) ids.push(legacyMirrorSessionId);
  const row = record(value);
  if (channel === REMOTE_RESOURCE_CHANGED_CHANNEL && Array.isArray(row?.resourceRefs)) {
    for (const ref of row.resourceRefs) {
      const parsed = parseRemoteResourceRef(ref);
      if (parsed?.kind === 'bot' && isCompanionShadowed(botIdForResource(parsed.id))) return null;
      const sessionId = pluginSessionId(parsed);
      if (sessionId) ids.push(sessionId);
    }
  }
  if (channel === 'local-db:sessions:created' && typeof row?.id === 'string') ids.push(row.id);
  const unique = [...new Set(ids)];
  if (!unique.length) return value;
  // 只有显式打开会话的订阅可以按历史权限读取迁出伙伴。
  const mirror = !!legacyMirrorSessionId || row?.listMessage === true || topicForPush(channel, value) === 'sessions';
  for (const status of await readPushSessionAccess(lookup, unique, mirror ? 'active-session' : 'session')) {
    if (status === 'hidden' || (status === 'missing' && row?.source === 'bot')) return null;
  }
  return value;
}

export function hasRemoteBotSessionLookup(): boolean { return lookup !== null; }

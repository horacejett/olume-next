import type { CloudPrincipal } from "../cloud-contract.ts";
import type { ModelRoomRef, ModelStorage } from "./modelStorage.ts";
import { ownerKey } from "./sharedGroups.ts";
import { deferredWorkId } from "./groupRounds.ts";
import type { Actor, Change, Execution, Owner, Room, State } from "./state.ts";

interface WorkRoom {
  hostKey: string;
  roomId: string;
}

interface WorkTarget extends WorkRoom {
  botId: string;
}

export interface WorkTargets {
  keys: Set<string>;
  targets: WorkTarget[];
  pendingIds: Set<string>;
}

const maxTargets = 128;

export interface WorkSubscription {
  /** 初次订阅或重置后按页恢复。null 表示已读完索引。 */
  recovery?: Iterator<ModelRoomRef> | null;
  deadlines: Map<string, WorkRoom & { at: number }>;
  notified: Map<string, string>;
}

export function expiredWorkId(e: Execution) {
  return `expired:${e.id}:${e.epoch}:${e.leaseUntil}`;
}

function* indexedRooms(store: ModelStorage, bots: ReadonlySet<string>) {
  for (const id of bots) yield* store.actorRoomRefs(id);
}

/** 执行或轮次到期只触发重查，授权成功后才判断能否领取。 */
function collectRoomWork(
  room: Room,
  home: ReadonlySet<string>,
  now: number,
  changed: boolean,
  candidate: (id: string, botId: string) => void,
) {
  let next = Infinity;
  if (room.kind === "group") {
    for (const round of room.rounds) {
      if (round.cancelled || round.deferredUntil === undefined) continue;
      for (const bot of round.botIds) {
        if (!home.has(bot)) continue;
        if (round.deferredUntil > now) next = Math.min(next, round.deferredUntil);
        else candidate(deferredWorkId(round, bot), bot);
      }
    }
  }
  // 另一台主力的租约也可能挡住本机伙伴顺序发言。SQLite 续租无事件，旧期限只用于唤醒重查。
  const queued = room.executions.filter((e) => e.status === "queued" && home.has(e.bot_id));
  let expired = false;
  for (const e of room.executions) {
    if (e.status !== "running" || (!home.has(e.bot_id) && !queued.length)) continue;
    if (e.leaseUntil > now) next = Math.min(next, e.leaseUntil);
    else {
      expired = true;
      if (home.has(e.bot_id) && !e.stopRequested) candidate(expiredWorkId(e), e.bot_id);
    }
  }
  if (expired || changed) {
    for (const e of queued) candidate(e.id, e.bot_id);
  }
  return next;
}

/** 每条本人订阅只保留相关房间的下一次到期时间。无到期、无工作增量且已恢复时不额外读取。 */
export function notificationTargets(
  store: ModelStorage,
  principal: CloudPrincipal,
  changes: Change[],
  subscription: WorkSubscription,
  now: number,
): WorkTargets | undefined {
  const { deadlines, notified } = subscription;
  if (!changes.length && subscription.recovery === null && !deadlines.size) return;
  const caller = ownerKey(principal);
  const rooms = new Map<string, WorkRoom>();
  const changed = new Set<string>();
  function add(hostKey: string, roomId: string) {
    if (rooms.size >= maxTargets) return;
    rooms.set(roomId, { hostKey, roomId });
    changed.add(roomId);
  }
  for (const ref of deadlines.values()) {
    if (ref.at <= now) rooms.set(ref.roomId, ref);
  }
  for (let i = changes.length - 1; i >= 0 && rooms.size < maxTargets; i--) {
    const change = changes[i]!;
    const data = change.data as Record<string, unknown>;
    if (
      (change.type === "execution.changed" || change.type === "message.created") &&
      typeof data.conversationId === "string"
    ) {
      add(caller, data.conversationId);
    } else if (change.type === "conversation.changed") {
      for (const key of store.roomOwnerKeys(change.entityId)) if (key !== caller) add(key, change.entityId);
    } else if (change.type === "actor.changed" && "homeDeviceId" in data) {
      if (data.homeDeviceId !== principal.deviceId) {
        for (const [id, bot] of notified) if (bot === change.entityId) notified.delete(id);
        continue;
      }
      // 主力迁入后，超过本批上限的房间也要恢复期限。
      subscription.recovery = undefined;
      for (const ref of store.actorRoomRefs(change.entityId)) {
        add(ref.ownerKey, ref.roomId);
        if (rooms.size === maxTargets) break;
      }
    }
  }
  if (subscription.recovery === null && !rooms.size) return;
  const state = store.workIndex ? undefined : store.read();
  const actors = store.workIndex?.actors(caller) ?? state?.owners[caller]?.actors ?? [];
  const home = new Set(
    actors.filter((a) => !a.disabled && a.homeDeviceId === principal.deviceId).map((a) => a.id),
  );
  if (!home.size) {
    deadlines.clear();
    subscription.recovery = null;
    return;
  }
  // 从最新游标重连时没有可重放的变化。分批恢复期限，普通排队任务仍由增量或补扫发现。
  if (subscription.recovery === undefined) subscription.recovery = indexedRooms(store, home);
  for (let n = 0; subscription.recovery && rooms.size < maxTargets && n < maxTargets; n++) {
    const ref = subscription.recovery.next();
    if (ref.done) {
      subscription.recovery = null;
      break;
    }
    const { ownerKey: hostKey, roomId } = ref.value;
    rooms.set(roomId, { hostKey, roomId });
  }
  const keys = new Set([caller]);
  const targets: WorkTarget[] = [];
  const pendingIds = new Set<string>();
  for (const ref of rooms.values()) {
    deadlines.delete(ref.roomId);
    const room = store.workIndex
      ? store.workIndex.room(ref.hostKey, ref.roomId)
      : state?.owners[ref.hostKey]?.rooms.find((r) => r.id === ref.roomId);
    if (!room || room.archived || (room.kind === "group" && room.dissolved_at)) continue;
    const bots = new Set<string>();
    const next = collectRoomWork(room, home, now, changed.has(room.id), (id, botId) => {
      if (notified.has(id) || pendingIds.size >= maxTargets) return;
      bots.add(botId);
      pendingIds.add(id);
    });
    if (next < Infinity && deadlines.size < maxTargets) deadlines.set(room.id, { ...ref, at: next });
    if (!bots.size) continue;
    keys.add(ref.hostKey);
    if (room.kind === "group") {
      for (const member of room.members) {
        if (member.foreignOwner) keys.add(member.foreignOwner);
      }
    }
    for (const botId of bots) targets.push({ ...ref, botId });
  }
  if (targets.length && keys.size <= maxTargets) return { keys, targets, pendingIds };
}

/** 授权桥返回后重读，不使用等待前的主力、成员和执行状态。执行 ID 只用于连接内去重。 */
export function currentWork(
  state: State,
  principal: CloudPrincipal,
  { keys, targets, pendingIds }: WorkTargets,
  claimableId: (host: Owner, room: Room, bot: Actor, ids: ReadonlySet<string>) => string | undefined,
) {
  const caller = ownerKey(principal);
  const account = state.owners[caller];
  if (!account || account.human.disabled) return [];
  return targets.flatMap(({ hostKey, roomId, botId }) => {
    const host = state.owners[hostKey];
    const room = host?.rooms.find((r) => r.id === roomId);
    const bot = account.actors.find((a) => a.id === botId);
    if (!host || !room || room.archived || !bot || bot.disabled || bot.homeDeviceId !== principal.deviceId)
      return [];
    if (room.kind === "direct") {
      if (host !== account || room.botId !== bot.id) return [];
    } else {
      if (room.dissolved_at || (room.region && room.region !== principal.region)) return [];
      if (room.members.some((m) => m.foreignOwner && !keys.has(m.foreignOwner))) return [];
      const member = room.members.find((m) => m.actorId === botId);
      if (member?.state !== "joined" || (member.foreignOwner ?? hostKey) !== caller) return [];
    }
    const id = claimableId(host, room, bot, pendingIds);
    return id ? [{ botId, conversationId: roomId, id }] : [];
  });
}

/** 仅限制可省略的提示，不占普通订阅、补扫和领取的配额。每个 Worker 独立计数。 */
export function createWorkReadBudget(clock = () => performance.now()) {
  let recent: { owner: string; at: number }[] = [];
  let active = 0;
  return function acquire(owner: string) {
    const now = clock();
    recent = recent.filter(({ at }) => now - at < 1000);
    if (active >= 4 || recent.length >= 8 || recent.filter((item) => item.owner === owner).length >= 4)
      return;
    active++;
    recent.push({ owner, at: now });
    return () => {
      active--;
    };
  };
}

import type { CloudPrincipal } from "../cloud-contract.ts";
import type { ModelStorage } from "./modelStorage.ts";
import { ownerKey } from "./sharedGroups.ts";
import type { Actor, Change, Owner, Room, State } from "./state.ts";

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

/** 只从已通过本人订阅检查的增量定位房间。外部伙伴的主人只收到 conversation.changed。 */
export function notificationTargets(
  store: ModelStorage,
  principal: CloudPrincipal,
  changes: Change[],
  notified: Map<string, string>,
): WorkTargets | undefined {
  const caller = ownerKey(principal);
  const rooms = new Map<string, WorkRoom>();
  function add(hostKey: string, roomId: string) {
    if (rooms.size < maxTargets) rooms.set(roomId, { hostKey, roomId });
  }
  for (let i = changes.length - 1; i >= 0 && rooms.size < maxTargets; i--) {
    const change = changes[i]!;
    const data = change.data as Record<string, unknown>;
    if (change.type === "execution.changed" && typeof data.conversationId === "string") {
      add(caller, data.conversationId);
    } else if (change.type === "conversation.changed") {
      for (const key of store.roomOwnerKeys(change.entityId)) if (key !== caller) add(key, change.entityId);
    } else if (change.type === "actor.changed" && "homeDeviceId" in data) {
      if (data.homeDeviceId !== principal.deviceId) {
        for (const [id, bot] of notified) if (bot === change.entityId) notified.delete(id);
        continue;
      }
      for (const ref of store.actorRoomRefs(change.entityId)) {
        add(ref.ownerKey, ref.roomId);
        if (rooms.size === maxTargets) break;
      }
    }
  }
  if (!rooms.size) return;
  const state = store.read();
  const account = state.owners[caller];
  if (!account) return;
  const home = new Set(
    account.actors.filter((a) => !a.disabled && a.homeDeviceId === principal.deviceId).map((a) => a.id),
  );
  if (!home.size) return;
  const keys = new Set([caller]);
  const targets: WorkTarget[] = [];
  const pendingIds = new Set<string>();
  for (const ref of rooms.values()) {
    const room = state.owners[ref.hostKey]?.rooms.find((r) => r.id === ref.roomId);
    if (!room || room.archived || (room.kind === "group" && room.dissolved_at)) continue;
    const bots = new Set<string>();
    for (const e of room.executions) {
      if (e.status !== "queued" || !home.has(e.bot_id) || notified.has(e.id)) continue;
      bots.add(e.bot_id);
      pendingIds.add(e.id);
      if (pendingIds.size === maxTargets) break;
    }
    if (!bots.size) continue;
    keys.add(ref.hostKey);
    if (room.kind === "group") {
      for (const member of room.members) {
        if (member.foreignOwner) keys.add(member.foreignOwner);
      }
    }
    if (keys.size > maxTargets) return;
    for (const botId of bots) targets.push({ ...ref, botId });
    if (pendingIds.size === maxTargets) break;
  }
  if (targets.length) return { keys, targets, pendingIds };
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

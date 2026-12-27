import { lstatSync } from "node:fs";
import path from "node:path";
import { openCompanionSqliteStore } from "./sqlite-store.ts";
import type { Actor, Change, Execution, GroupRoom, Message, Owner, Room, State } from "./state.ts";
import { validateState } from "./state.ts";
import { acquireStateWriter, openStore, requireValue } from "./store.ts";
import { historicalRoomActorIds } from "./profileProjection.ts";
import type { ThreadHistory } from "./threadIndex.ts";

const sqliteFilename = "state.sqlite";

export interface ModelRoomRef {
  ownerKey: string;
  roomId: string;
}

export interface ModelWriteScope {
  touchOwner(ownerKey: string): void;
  touchRoom(ownerKey: string, roomId: string): void;
}

export type AuthorizationGroup = Pick<GroupRoom, "region" | "members">;

export interface ModelStorage {
  read(): State;
  transaction<T>(write: (state: State, changes: ModelWriteScope) => T): T;
  ownerKeyForHuman(id: string): string | undefined;
  ownerOrder(ownerKey: string): number;
  actorRoomRefs(actorId: string): readonly ModelRoomRef[];
  roomOwnerKeys(roomId: string): readonly string[];
  /** SQLite 在通知初筛时跳过消息、附件和已完成的任务。 */
  workIndex?: {
    actors(ownerKey: string): Actor[];
    room(ownerKey: string, roomId: string): Room | undefined;
  };
  authorizationGroup(ownerKey: string, roomId: string): AuthorizationGroup | undefined;
  invitationRoomRefs(tokenHash: string): readonly ModelRoomRef[];
  /** 只含身份、账户头及指定房间的成员信息，不能用于写入。 */
  accessView?(roomId?: string): State;
  /** 仅增读目标群的邀请及申请子行，不读消息、任务、回执和其他房间。 */
  invitationView?(roomId: string): State;
  changeIndex?: {
    first(ownerKey: string): number | undefined;
    after(ownerKey: string, scope: string, after: number, limit?: number): Change[];
  };
  mayHaveWork?(ownerKey: string, actorId: string, receiptKey?: string): boolean;
  threadIndex?: {
    messagesBefore(ownerKey: string, roomId: string, before: bigint): Iterable<Message>;
    history(ownerKey: string, roomId: string, actorId: string): ThreadHistory;
  };
  heartbeat?<T>(roomId: string, executionId: string, renew: (state: State) => {
    ownerKey: string;
    execution: Execution;
    result: T;
  }): T;
  referencedMedia?(): Set<string>;
  referencedAvatars?(): Set<string>;
  close(): void;
}

/** 兼容原 JSON 目录；查找索引只在打开时读取一次完整状态。 */
export function openJsonModelStorage(dataDir: string): ModelStorage {
  const store = openStore<State>(dataDir, () => ({ version: 1, owners: {} }), validateState, () => {
    requireValue(!lstatSync(path.join(dataDir, sqliteFilename), { throwIfNoEntry: false }),
      503, "SQLITE_MODEL_STORAGE_REQUIRED");
  });
  const keysByHuman = new Map<string, string>();
  const ownerOrders = new Map<string, number>();
  const roomsByActor = new Map<string, Map<string, ModelRoomRef>>();
  const ownersByRoom = new Map<string, string[]>();
  const roomsByInvitation = new Map<string, ModelRoomRef[]>();

  function registerOwner(key: string, owner: Owner) {
    if (!ownerOrders.has(key)) ownerOrders.set(key, ownerOrders.size);
    keysByHuman.set(owner.human.id, key);
  }

  function registerRoom(ownerKey: string, owner: Owner, room: Room) {
    const key = `${ownerKey}:${room.id}`;
    let owners = ownersByRoom.get(room.id);
    if (!owners) ownersByRoom.set(room.id, owners = []);
    if (!owners.includes(ownerKey)) owners.push(ownerKey);
    for (const actorId of historicalRoomActorIds(owner, room)) {
      let refs = roomsByActor.get(actorId);
      if (!refs) roomsByActor.set(actorId, refs = new Map());
      if (!refs.has(key)) refs.set(key, { ownerKey, roomId: room.id });
    }
    if (room.kind === "group") for (const invite of room.invitations ?? []) {
      let refs = roomsByInvitation.get(invite.tokenHash);
      if (!refs) roomsByInvitation.set(invite.tokenHash, refs = []);
      if (!refs.some(ref => ref.ownerKey === ownerKey && ref.roomId === room.id))
        refs.push({ ownerKey, roomId: room.id });
    }
  }

  for (const [key, owner] of Object.entries(store.read().owners)) {
    registerOwner(key, owner);
    for (const room of owner.rooms) registerRoom(key, owner, room);
  }

  return {
    read: store.read,
    close: store.close,
    ownerKeyForHuman: id => keysByHuman.get(id),
    ownerOrder: key => ownerOrders.get(key) ?? Number.MAX_SAFE_INTEGER,
    actorRoomRefs: actorId => [...(roomsByActor.get(actorId)?.values() ?? [])],
    roomOwnerKeys: roomId => ownersByRoom.get(roomId) ?? [],
    authorizationGroup: (key, roomId) => {
      const room = store.read().owners[key]?.rooms.find(room => room.id === roomId);
      return room?.kind === "group" ? room : undefined;
    },
    invitationRoomRefs: digest => roomsByInvitation.get(digest) ?? [],
    transaction<T>(write: (state: State, changes: ModelWriteScope) => T): T {
      const previous = store.read();
      const touchedOwners = new Map<string, Set<string>>();
      function touchOwner(key: string) {
        let rooms = touchedOwners.get(key);
        if (!rooms) touchedOwners.set(key, rooms = new Set());
        return rooms;
      }
      try {
        return store.transaction(state => {
          const result = write(state, {
            touchOwner,
            touchRoom: (key, roomId) => touchOwner(key).add(roomId),
          });
          for (const key of touchedOwners.keys()) requireValue(
            Buffer.byteLength(JSON.stringify(state.owners[key])) <= 8 * 1024 * 1024,
            507, "OWNER_STORAGE_LIMIT",
          );
          return result;
        });
      } finally {
        const current = store.read();
        // rename 已提交但目录 fsync 报错时，索引也应沿用已提交状态。
        if (current !== previous) for (const [key, rooms] of touchedOwners) {
          const owner = current.owners[key];
          requireValue(owner, 500, "INVALID_STORE");
          registerOwner(key, owner);
          if (rooms.size) for (const room of owner.rooms)
            if (rooms.has(room.id)) registerRoom(key, owner, room);
        }
      }
    },
  };
}

/** 每个视图只读取被当前操作访问的 owner，Object.keys 只访问 ID 索引。 */
function ownerView(keys: () => string[], readOwner: (key: string) => Owner | undefined) {
  const data = Object.create(null) as State["owners"];
  const missing = new Set<string>();
  let persistedKeys: Set<string> | undefined;
  return new Proxy(data, {
    get(target, key) {
      if (typeof key === "string" && !Object.hasOwn(target, key) && !missing.has(key)) {
        const owner = readOwner(key);
        if (owner) target[key] = owner;
        else missing.add(key);
      }
      return Reflect.get(target, key);
    },
    ownKeys(target) {
      persistedKeys ??= new Set(keys());
      return [...new Set([...persistedKeys, ...Object.keys(target)])];
    },
    getOwnPropertyDescriptor(target, key) {
      const own = Reflect.getOwnPropertyDescriptor(target, key);
      if (own || typeof key !== "string" || missing.has(key)) return own;
      persistedKeys ??= new Set(keys());
      return persistedKeys.has(key) ? { configurable: true, enumerable: true } : undefined;
    },
  });
}

/** SQLite 只提交有变更的 owner；数据库将它们分解为独立行。 */
export function openSqliteModelStorage(dataDir: string): ModelStorage {
  const release = acquireStateWriter(dataDir);
  let db: ReturnType<typeof openCompanionSqliteStore> | undefined;
  try {
    const filename = path.join(dataDir, sqliteFilename);
    const file = lstatSync(filename, { throwIfNoEntry: false });
    requireValue(file?.isFile() && !(file.mode & 0o077), 503, "SQLITE_MODEL_STORAGE_REQUIRED");
    db = openCompanionSqliteStore(filename);
    requireValue(db.isInitialized(), 503, "SQLITE_MODEL_STORAGE_REQUIRED");
  } catch (error) {
    try { db?.close(); }
    finally { release(); }
    throw error;
  }
  const storage = db;
  let closed = false;
  function state(readOwner: typeof storage.readOwner): State {
    const invitationSecret = storage.invitationSecret();
    return {
      version: 1,
      ...(invitationSecret === undefined ? {} : { invitationSecret }),
      owners: ownerView(storage.ownerKeys, readOwner),
    };
  }
  return {
    read: () => state(storage.readOwner),
    ownerKeyForHuman: storage.ownerKeyForHuman,
    ownerOrder: key => storage.ownerOrder(key) ?? Number.MAX_SAFE_INTEGER,
    actorRoomRefs: storage.roomRefsForActor,
    roomOwnerKeys: storage.roomOwnerKeys,
    workIndex: { actors: storage.workActors, room: storage.workRoom },
    authorizationGroup: storage.authorizationGroup,
    invitationRoomRefs: storage.invitationRoomRefs,
    accessView: roomId => state(key => storage.readAccessOwner(key, roomId)),
    invitationView: roomId => state(key => storage.readAccessOwner(key, roomId, true)),
    changeIndex: { first: storage.firstChange, after: storage.changesAfter },
    mayHaveWork: storage.mayHaveWork,
    threadIndex: {
      messagesBefore: storage.messagesBefore,
      history: storage.readThreadHistory,
    },
    referencedMedia: storage.referencedMedia,
    referencedAvatars: storage.referencedAvatars,
    heartbeat: (roomId, executionId, renew) => storage.transaction(tx => {
      const snapshot = state(key => tx.readHeartbeatOwner(key, roomId, executionId));
      const { ownerKey, execution, result } = renew(snapshot);
      tx.writeExecution(ownerKey, roomId, execution);
      return result;
    }),
    transaction: write => storage.transaction(tx => {
      const previous = new Map<string, Owner | undefined>();
      const draft = state(key => {
        const before = tx.readOwner(key);
        previous.set(key, before);
        return before ? structuredClone(before) : undefined;
      });
      const secret = draft.invitationSecret;
      const touched = new Set<string>();
      const touchOwner = (key: string) => { touched.add(key); };
      const result = write(draft, { touchOwner, touchRoom: touchOwner });
      for (const key of touched) {
        const next = draft.owners[key];
        requireValue(next, 500, "INVALID_STORE");
        tx.writeOwner(key, previous.get(key), next);
      }
      if (draft.invitationSecret !== secret)
        tx.writeInvitationSecret(draft.invitationSecret!);
      return result;
    }),
    close() {
      if (closed) return;
      storage.close();
      closed = true;
      release();
    },
  };
}

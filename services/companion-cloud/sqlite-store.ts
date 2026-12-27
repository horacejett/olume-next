import {
  closeSync,
  constants,
  fsyncSync,
  fstatSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";
import type { SQLInputValue, StatementSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  type Actor,
  type Change,
  type Execution,
  type GroupMember,
  type Message,
  type Owner,
  type Room,
  type State,
  type ThreadRead,
  validateState,
} from "./state.ts";
import { requireValue } from "./store.ts";
import type { ThreadHistory } from "./threadIndex.ts";
import {
  decodeOwner,
  decodeRoom,
  executionRow,
  ownerHeader,
  ownerRows,
  roomHeader,
  roomRows,
  type StateRow,
} from "./sqlite-state.ts";

export const APPLICATION_ID = 0x4f4c424f; // OLBO
export const FORMAT_VERSION = 1;
const MAX_LEGACY_BYTES = 64 * 1024 * 1024;
const MAX_OWNER_BYTES = 8 * 1024 * 1024;

// 实体各有独立行，房间宿主分区与成员的当前 owner 角色相互独立。
const SCHEMA = `
  CREATE TABLE metadata (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    imported INTEGER NOT NULL DEFAULT 0 CHECK (imported IN (0, 1)),
    payload TEXT NOT NULL CHECK (json_valid(payload))
  ) STRICT;
  INSERT INTO metadata (id, payload) VALUES (1, '{"version":1}');
  CREATE TABLE owners (
    owner_key TEXT PRIMARY KEY CHECK (length(owner_key) = 64 AND owner_key NOT GLOB '*[^a-f0-9]*'),
    position INTEGER NOT NULL UNIQUE CHECK (position >= 0),
    human_id TEXT NOT NULL UNIQUE,
    bytes INTEGER NOT NULL CHECK (bytes > 0),
    payload TEXT NOT NULL CHECK (json_valid(payload))
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE owner_rows (
    owner_key TEXT NOT NULL REFERENCES owners ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('actors', 'changes', 'conversationList', 'preferenceLists', 'preferences', 'receipts')),
    parent TEXT NOT NULL,
    key TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    lookup TEXT,
    number INTEGER,
    payload TEXT NOT NULL CHECK (json_valid(payload)),
    PRIMARY KEY (owner_key, kind, parent, key)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX owner_rows_order ON owner_rows (owner_key, kind, parent, position);
  CREATE UNIQUE INDEX bot_actor_id ON owner_rows (key) WHERE kind = 'actors';
  CREATE INDEX owner_changes ON owner_rows (owner_key, lookup, number) WHERE kind = 'changes';
  CREATE TABLE rooms (
    owner_key TEXT NOT NULL REFERENCES owners ON DELETE CASCADE,
    room_id TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    bot_id TEXT,
    payload TEXT NOT NULL CHECK (json_valid(payload)),
    PRIMARY KEY (owner_key, room_id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX owner_rooms_order ON rooms (owner_key, position);
  CREATE INDEX room_locator ON rooms (room_id, owner_key);
  CREATE INDEX direct_bot_rooms ON rooms (owner_key, bot_id) WHERE bot_id IS NOT NULL;
  CREATE TABLE room_rows (
    owner_key TEXT NOT NULL,
    room_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('executions', 'invitations', 'members', 'messages', 'plans', 'planSteps', 'reads', 'rounds', 'threadReadLists', 'threadReads')),
    parent TEXT NOT NULL,
    key TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    lookup TEXT,
    number INTEGER,
    payload TEXT NOT NULL CHECK (json_valid(payload)),
    member_owner_key TEXT GENERATED ALWAYS AS (CASE WHEN kind = 'members' THEN lookup END) STORED
      REFERENCES owners(owner_key) DEFERRABLE INITIALLY DEFERRED,
    CHECK (kind <> 'members' OR lookup IS NOT NULL),
    PRIMARY KEY (owner_key, room_id, kind, parent, key),
    FOREIGN KEY (owner_key, room_id) REFERENCES rooms ON DELETE CASCADE
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX room_rows_order ON room_rows (owner_key, room_id, kind, parent, position);
  CREATE INDEX actor_room_membership ON room_rows (key, lookup, owner_key, room_id) WHERE kind = 'members';
  CREATE INDEX all_direct_bot_rooms ON rooms (bot_id, owner_key, room_id) WHERE bot_id IS NOT NULL;
  CREATE UNIQUE INDEX invitation_token ON room_rows (lookup) WHERE kind = 'invitations';
  CREATE INDEX room_messages ON room_rows (owner_key, room_id, lookup, number) WHERE kind = 'messages';
  CREATE INDEX bot_execution ON room_rows (lookup, number, owner_key, room_id) WHERE kind = 'executions';
`;

type StateHeader = Omit<State, "owners">;
interface RoomRef {
  ownerKey: string;
  roomId: string;
}

function absolute(filename: string) {
  requireValue(path.isAbsolute(filename), 500, "ABSOLUTE_DATA_DIR_REQUIRED");
  return filename;
}

function ensurePrivateFile(filename: string) {
  try {
    closeSync(openSync(filename, "wx", 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const existing = lstatSync(filename);
    requireValue(
      existing.isFile() &&
        existing.nlink === 1 &&
        (existing.mode & 0o077) === 0,
      500,
      "INVALID_STORE",
    );
  }
}

function decode<T>(payload: unknown): T {
  requireValue(typeof payload === "string", 500, "INVALID_STORE");
  return JSON.parse(payload) as T;
}

function syncRows(
  previous: Iterable<StateRow>,
  next: Iterable<StateRow>,
  scope: SQLInputValue[],
  upsert: StatementSync,
  remove: StatementSync,
) {
  const id = ({ kind, parent, key }: StateRow) =>
    JSON.stringify([kind, parent, key]);
  const prior = new Map(Array.from(previous, (row) => [id(row), row]));
  for (const row of next) {
    const key = id(row);
    const old = prior.get(key);
    prior.delete(key);
    if (isDeepStrictEqual(old, row)) continue;
    upsert.run(
      ...scope,
      row.kind,
      row.parent,
      row.key,
      row.position,
      row.lookup,
      row.number,
      JSON.stringify(row.value),
    );
  }
  for (const row of prior.values())
    remove.run(...scope, row.kind, row.parent, row.key);
}

/** 文件锁由 BOT 宿主持有。请求在一个同步事务内读写相关 owner。 */
export function openCompanionSqliteStore(filename: string) {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  ensurePrivateFile(absolute(filename));
  const db = new DatabaseSync(filename, {
    enableForeignKeyConstraints: true,
    timeout: 250,
  });
  try {
    db.exec("PRAGMA trusted_schema = OFF");
    const version = db.prepare("PRAGMA user_version").get()?.user_version;
    const application = db
      .prepare("PRAGMA application_id")
      .get()?.application_id;
    if (version === 0 && application === 0) {
      requireValue(
        !db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get(),
        500,
        "INVALID_STORE",
      );
      db.exec(
        `BEGIN IMMEDIATE; ${SCHEMA} PRAGMA application_id = ${APPLICATION_ID}; PRAGMA user_version = ${FORMAT_VERSION}; COMMIT`,
      );
    } else {
      requireValue(
        version === FORMAT_VERSION && application === APPLICATION_ID,
        500,
        "INVALID_STORE",
      );
    }
    const mode = db.prepare("PRAGMA journal_mode = DELETE").get()?.journal_mode;
    requireValue(mode === "delete", 500, "INVALID_STORE");
    db.exec("PRAGMA synchronous = FULL");
    requireValue(
      db.prepare("PRAGMA quick_check(1)").get()?.quick_check === "ok",
      500,
      "INVALID_STORE",
    );
  } catch (error) {
    db.close();
    throw error;
  }

  const sql = {
    header: db.prepare("SELECT imported, payload FROM metadata WHERE id = 1"),
    updateHeader: db.prepare(
      "UPDATE metadata SET payload = ?, imported = ? WHERE id = 1",
    ),
    ownerKeys: db.prepare("SELECT owner_key FROM owners ORDER BY position"),
    ownerForHuman: db.prepare(
      "SELECT owner_key FROM owners WHERE human_id = ?",
    ),
    owner: db.prepare(
      "SELECT payload, bytes, position FROM owners WHERE owner_key = ?",
    ),
    insertOwner:
      db.prepare(`INSERT INTO owners (owner_key, position, human_id, bytes, payload)
      VALUES (?, (SELECT coalesce(max(position) + 1, 0) FROM owners), ?, ?, ?)`),
    updateOwner: db.prepare(
      "UPDATE owners SET human_id = ?, bytes = ?, payload = ? WHERE owner_key = ?",
    ),
    ownerBytes: db.prepare("UPDATE owners SET bytes = ? WHERE owner_key = ?"),
    // 每个额外的 owner 由 64 位键、引号、冒号和逗号组成。
    totalBytes: db.prepare(
      "SELECT coalesce(sum(68 + bytes), 0) AS bytes FROM owners",
    ),
    ownerRows:
      db.prepare(`SELECT kind, parent, key, payload FROM owner_rows WHERE owner_key = ?
      ORDER BY kind, parent, position, key`),
    ownerActors:
      db.prepare(`SELECT kind, parent, key, payload FROM owner_rows WHERE owner_key = ? AND kind = 'actors'
      ORDER BY position, key`),
    firstChange: db.prepare(`SELECT position FROM owner_rows
      WHERE owner_key = ? AND kind = 'changes' AND parent = '' ORDER BY position LIMIT 1`),
    scopeChanges: db.prepare(`SELECT payload FROM owner_rows
      WHERE owner_key = ? AND kind = 'changes' AND lookup = ? AND number > ?
      ORDER BY number LIMIT ?`),
    receipt: db.prepare(`SELECT 1 FROM owner_rows
      WHERE owner_key = ? AND kind = 'receipts' AND parent = '' AND key = ?`),
    // 与 plans、groupRounds 的 needsMaintenance 一致，未开始的计划和其他成员的执行也可能需要维护。
    possibleWork: db.prepare(`SELECT 1 FROM room_rows
      WHERE owner_key = ? AND room_id = ? AND parent = '' AND kind IN ('executions', 'rounds', 'plans')
        AND ((kind = 'plans' AND json_extract(payload, '$.status') IN ('proposed', 'running', 'waiting'))
          OR (kind = 'rounds' AND json_type(payload, '$.deferredUntil') IS NOT NULL)
          OR (kind = 'executions' AND json_extract(payload, '$.status') IN ('running', 'queued')))
      LIMIT 1`),
    upsertOwnerRow:
      db.prepare(`INSERT INTO owner_rows (owner_key, kind, parent, key, position, lookup, number, payload)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (owner_key, kind, parent, key) DO UPDATE SET
        position = excluded.position, lookup = excluded.lookup, number = excluded.number, payload = excluded.payload`),
    removeOwnerRow: db.prepare(
      "DELETE FROM owner_rows WHERE owner_key = ? AND kind = ? AND parent = ? AND key = ?",
    ),
    room: db.prepare(
      "SELECT payload FROM rooms WHERE owner_key = ? AND room_id = ?",
    ),
    ownerRooms: db.prepare(
      "SELECT room_id, payload FROM rooms WHERE owner_key = ? ORDER BY position",
    ),
    roomOwnerKeys:
      db.prepare(`SELECT rooms.owner_key FROM rooms JOIN owners USING (owner_key)
      WHERE room_id = ? ORDER BY owners.position`),
    actorRooms: db.prepare(`WITH refs AS (
        SELECT owner_key, room_id FROM room_rows WHERE kind = 'members' AND key = ?
        UNION SELECT owner_key, room_id FROM rooms WHERE bot_id = ?
        UNION SELECT rooms.owner_key, rooms.room_id FROM owners JOIN rooms USING (owner_key)
          WHERE owners.human_id = ? AND rooms.bot_id IS NOT NULL
      ) SELECT refs.owner_key AS ownerKey, refs.room_id AS roomId
      FROM refs JOIN rooms USING (owner_key, room_id) JOIN owners USING (owner_key)
      ORDER BY owners.position, rooms.position`),
    invitationRooms:
      db.prepare(`SELECT owner_key AS ownerKey, room_id AS roomId FROM room_rows
      WHERE kind = 'invitations' AND lookup = ?`),
    upsertRoom:
      db.prepare(`INSERT INTO rooms (owner_key, room_id, position, bot_id, payload)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT (owner_key, room_id) DO UPDATE SET
        position = excluded.position, bot_id = excluded.bot_id, payload = excluded.payload`),
    removeRoom: db.prepare(
      "DELETE FROM rooms WHERE owner_key = ? AND room_id = ?",
    ),
    roomRows:
      db.prepare(`SELECT kind, parent, key, payload FROM room_rows WHERE owner_key = ? AND room_id = ?
      ORDER BY kind, parent, position, key`),
    workRows: db.prepare(`SELECT kind, parent, key, payload FROM room_rows
      WHERE owner_key = ? AND room_id = ? AND parent = '' AND kind IN ('members','executions','rounds')
        AND (kind = 'members'
          OR (kind = 'executions' AND json_extract(payload, '$.status') IN ('queued', 'running'))
          OR (kind = 'rounds' AND json_extract(payload, '$.deferredUntil') IS NOT NULL))
      ORDER BY kind, position, key`),
    invitationRows: db.prepare(`SELECT kind, parent, key, payload FROM room_rows WHERE owner_key = ? AND room_id = ?
      AND kind = 'invitations' ORDER BY parent, position, key`),
    groupMembers: db.prepare(`SELECT payload FROM room_rows WHERE owner_key = ? AND room_id = ?
      AND kind = 'members' AND parent = '' ORDER BY position, key`),
    messagesBefore: db.prepare(`SELECT payload FROM room_rows WHERE owner_key = ? AND room_id = ?
      AND kind = 'messages' AND parent = '' AND position < ? ORDER BY position DESC`),
    threadReplies: db.prepare(`SELECT payload FROM room_rows WHERE owner_key = ? AND room_id = ?
      AND kind = 'messages' AND parent = '' AND lookup IS NOT NULL ORDER BY position, key`),
    threadMessage: db.prepare(`SELECT payload FROM room_rows WHERE owner_key = ? AND room_id = ?
      AND kind = 'messages' AND parent = '' AND key = ?`),
    threadSpecificReplies: db.prepare(`SELECT payload FROM room_rows WHERE owner_key = ? AND room_id = ?
      AND kind = 'messages' AND lookup = ? ORDER BY number DESC`),
    threadReads: db.prepare(`SELECT key, payload FROM room_rows WHERE owner_key = ? AND room_id = ?
      AND kind = 'threadReads' AND parent = ?`),
    upsertRoomRow:
      db.prepare(`INSERT INTO room_rows (owner_key, room_id, kind, parent, key, position, lookup, number, payload)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (owner_key, room_id, kind, parent, key) DO UPDATE SET
        position = excluded.position, lookup = excluded.lookup, number = excluded.number, payload = excluded.payload`),
    removeRoomRow: db.prepare(
      "DELETE FROM room_rows WHERE owner_key = ? AND room_id = ? AND kind = ? AND parent = ? AND key = ?",
    ),
    execution:
      db.prepare(`SELECT payload FROM room_rows WHERE owner_key = ? AND room_id = ?
      AND kind = 'executions' AND parent = '' AND key = ?`),
    heartbeatRows: db.prepare(`WITH target(owner_key, room_id, source_id, plan_id) AS (VALUES (?, ?, ?, ?))
      SELECT kind, parent, key, position, payload FROM room_rows JOIN target USING (owner_key, room_id)
        WHERE kind = 'members' AND parent = ''
      UNION ALL SELECT kind, parent, key, position, payload FROM room_rows JOIN target USING (owner_key, room_id)
        WHERE kind = 'messages' AND parent = '' AND key = target.source_id
      UNION ALL SELECT kind, parent, key, position, payload FROM room_rows JOIN target USING (owner_key, room_id)
        WHERE kind = 'plans' AND parent = '' AND key = target.plan_id
      UNION ALL SELECT kind, parent, key, position, payload FROM room_rows JOIN target USING (owner_key, room_id)
        WHERE kind = 'planSteps' AND parent = target.plan_id
      ORDER BY kind, parent, position, key`),
    referencedMedia: db.prepare(`SELECT DISTINCT json_extract(block.value, '$.mediaId') AS value
      FROM room_rows JOIN json_each(room_rows.payload, '$.content') AS block
      WHERE kind = 'messages' AND json_type(block.value, '$.mediaId') = 'text'`),
    referencedAvatars: db.prepare(`SELECT json_extract(payload, '$.fields.human.avatar') AS value FROM owners
      UNION SELECT json_extract(payload, '$.avatar') AS value FROM owner_rows WHERE kind = 'actors'
      UNION SELECT json_extract(payload, '$.fields.avatar') AS value FROM rooms WHERE bot_id IS NULL
      UNION SELECT json_extract(payload, '$.groupAvatar') AS value FROM room_rows WHERE kind = 'members'`),
    updateExecution:
      db.prepare(`UPDATE room_rows SET lookup = ?, number = ?, payload = ?
      WHERE owner_key = ? AND room_id = ? AND kind = 'executions' AND parent = '' AND key = ?`),
  };
  let writing = false;
  let closed = false;

  function assertOpen() {
    requireValue(!closed, 503, "SERVICE_CLOSED");
  }

  function stateHeader() {
    assertOpen();
    return decode<StateHeader>(sql.header.get()?.payload);
  }

  function getRoom(ownerKey: string, roomId: string, header: unknown): Room {
    requireValue(typeof header === "string", 500, "INVALID_STORE");
    return decodeRoom(
      header,
      sql.roomRows.all(ownerKey, roomId) as unknown as Parameters<
        typeof decodeRoom
      >[1],
    );
  }

  const reader = {
    isInitialized() {
      assertOpen();
      return (
        sql.header.get()?.imported === 1 || sql.ownerKeys.get() !== undefined
      );
    },
    ownerKeys() {
      assertOpen();
      return sql.ownerKeys.all().map(({ owner_key }) => String(owner_key));
    },
    ownerOrder(ownerKey: string): number | undefined {
      assertOpen();
      const row = sql.owner.get(ownerKey);
      return row ? Number(row.position) : undefined;
    },
    invitationSecret() {
      return stateHeader().invitationSecret;
    },
    ownerKeyForHuman(actorId: string): string | undefined {
      assertOpen();
      const row = sql.ownerForHuman.get(actorId);
      return row ? String(row.owner_key) : undefined;
    },
    readOwner(ownerKey: string): Owner | undefined {
      assertOpen();
      const owner = sql.owner.get(ownerKey);
      if (!owner) return undefined;
      const rooms = sql.ownerRooms
        .all(ownerKey)
        .map(({ room_id, payload }) =>
          getRoom(ownerKey, String(room_id), payload),
        );
      requireValue(typeof owner.payload === "string", 500, "INVALID_STORE");
      return decodeOwner(
        owner.payload,
        sql.ownerRows.all(ownerKey) as unknown as Parameters<
          typeof decodeOwner
        >[1],
        rooms,
      );
    },
    readRoom(ownerKey: string, roomId: string): Room | undefined {
      assertOpen();
      const row = sql.room.get(ownerKey, roomId);
      return row ? getRoom(ownerKey, roomId, row.payload) : undefined;
    },
    workActors(ownerKey: string) {
      assertOpen();
      return sql.ownerActors.all(ownerKey).map(({ payload }) => decode<Actor>(payload));
    },
    workRoom(ownerKey: string, roomId: string) {
      assertOpen();
      const row = sql.room.get(ownerKey, roomId);
      if (!row) return undefined;
      const rows = sql.workRows.all(ownerKey, roomId);
      return decodeRoom(String(row.payload), rows as unknown as Parameters<typeof decodeRoom>[1]);
    },
    firstChange(ownerKey: string): number | undefined {
      assertOpen();
      const first = sql.firstChange.get(ownerKey);
      return first && Number(first.position);
    },
    changesAfter(ownerKey: string, scope: string, after: number, limit = -1): Change[] {
      assertOpen();
      return sql.scopeChanges.all(ownerKey, scope, after, limit).map(({ payload }) => decode<Change>(payload));
    },
    mayHaveWork(ownerKey: string, actorId: string, receiptKey?: string): boolean {
      assertOpen();
      if (receiptKey !== undefined && sql.receipt.get(ownerKey, receiptKey)) return true;
      return reader.roomRefsForActor(actorId).some(ref => sql.possibleWork.get(ref.ownerKey, ref.roomId));
    },
    readAccessOwner(ownerKey: string, roomId?: string, invitations = false): Owner | undefined {
      assertOpen();
      const row = sql.owner.get(ownerKey);
      if (!row) return undefined;
      const caller = decodeOwner(String(row.payload),
        sql.ownerActors.all(ownerKey) as unknown as Parameters<typeof decodeOwner>[1], []);
      const storedRoom = roomId === undefined ? undefined : sql.room.get(ownerKey, roomId);
      if (storedRoom && roomId !== undefined) {
        const room = decodeRoom(String(storedRoom.payload), invitations
          ? sql.invitationRows.all(ownerKey, roomId) as unknown as Parameters<typeof decodeRoom>[1]
          : []);
        if (room.kind === "group") room.members = sql.groupMembers
          .all(ownerKey, roomId).map(({ payload }) => decode<GroupMember>(payload));
        caller.rooms.push(room);
      }
      return caller;
    },
    *messagesBefore(ownerKey: string, roomId: string, before: bigint) {
      assertOpen();
      for (const { payload } of sql.messagesBefore.iterate(ownerKey, roomId, before))
        yield decode<Message>(payload);
    },
    readThreadHistory(ownerKey: string, roomId: string, actorId: string): ThreadHistory {
      assertOpen();
      const reads = Object.fromEntries(sql.threadReads.all(ownerKey, roomId, actorId)
        .map(({ key, payload }) => [String(key), decode<ThreadRead>(payload)]));
      function* replies() {
        for (const { payload } of sql.threadReplies.iterate(ownerKey, roomId))
          yield decode<Message>(payload);
      }
      return {
        reads,
        replies: replies(),
        message(id) {
          const row = sql.threadMessage.get(ownerKey, roomId, id);
          return row ? decode<Message>(row.payload) : undefined;
        },
        *repliesFor(id) {
          for (const { payload } of sql.threadSpecificReplies.iterate(ownerKey, roomId, id))
            yield decode<Message>(payload);
        },
      };
    },
    roomOwnerKeys(roomId: string) {
      assertOpen();
      return sql.roomOwnerKeys
        .all(roomId)
        .map(({ owner_key }) => String(owner_key));
    },
    authorizationGroup(ownerKey: string, roomId: string) {
      assertOpen();
      const row = sql.room.get(ownerKey, roomId);
      if (!row) return undefined;
      const { fields } = decode<ReturnType<typeof roomHeader>>(row.payload);
      if (fields.kind !== "group") return undefined;
      const members = sql.groupMembers.all(ownerKey, roomId).map(({ payload }) =>
        decode<GroupMember>(payload),
      );
      return { region: fields.region, members };
    },
    roomRefsForActor(actorId: string): RoomRef[] {
      assertOpen();
      return sql.actorRooms.all(
        actorId,
        actorId,
        actorId,
      ) as unknown as RoomRef[];
    },
    invitationRoomRefs(tokenHash: string): RoomRef[] {
      assertOpen();
      return sql.invitationRooms.all(tokenHash) as unknown as RoomRef[];
    },
    readExecution(
      ownerKey: string,
      roomId: string,
      id: string,
    ): Execution | undefined {
      assertOpen();
      const row = sql.execution.get(ownerKey, roomId, id);
      return row ? decode<Execution>(row.payload) : undefined;
    },
    readHeartbeatOwner(ownerKey: string, roomId: string, executionId: string): Owner | undefined {
      assertOpen();
      const owner = sql.owner.get(ownerKey);
      if (!owner) return undefined;
      const rooms: Room[] = [];
      const storedRoom = sql.room.get(ownerKey, roomId);
      if (storedRoom) {
        const execution = reader.readExecution(ownerKey, roomId, executionId);
        const rows = sql.heartbeatRows.all(ownerKey, roomId,
          execution?.source_message_id ?? null, execution?.plan_id ?? null);
        requireValue(typeof storedRoom.payload === "string", 500, "INVALID_STORE");
        const room = decodeRoom(storedRoom.payload, rows as unknown as Parameters<typeof decodeRoom>[1]);
        if (execution) room.executions.push(execution);
        rooms.push(room);
      }
      requireValue(typeof owner.payload === "string", 500, "INVALID_STORE");
      return decodeOwner(owner.payload,
        sql.ownerActors.all(ownerKey) as unknown as Parameters<typeof decodeOwner>[1], rooms);
    },
    referencedMedia() {
      assertOpen();
      return new Set(sql.referencedMedia.all().flatMap(({ value }) =>
        typeof value === "string" && value ? [value] : []));
    },
    referencedAvatars() {
      assertOpen();
      return new Set(sql.referencedAvatars.all().flatMap(({ value }) =>
        typeof value === "string" && value ? [value] : []));
    },
  };

  function assertStoreSize() {
    const header = stateHeader();
    const bytes = Buffer.byteLength(JSON.stringify({ ...header, owners: {} }));
    const total = Number(sql.totalBytes.get()?.bytes);
    requireValue(
      bytes + Math.max(0, total - 1) <= MAX_LEGACY_BYTES,
      507,
      "STORAGE_LIMIT",
    );
  }

  function snapshot(): State {
    const header = stateHeader();
    const owners = Object.fromEntries(
      sql.ownerKeys.all().map(({ owner_key }) => {
        const key = String(owner_key);
        return [key, reader.readOwner(key)!];
      }),
    );
    return { ...header, owners };
  }

  function writeOwner(
    ownerKey: string,
    previous: Owner | undefined,
    owner: Owner,
    importing = false,
  ) {
    if (isDeepStrictEqual(previous, owner)) return;
    const bytes = Buffer.byteLength(JSON.stringify(owner));
    if (!importing)
      requireValue(bytes <= MAX_OWNER_BYTES, 507, "OWNER_STORAGE_LIMIT");
    const header = JSON.stringify(ownerHeader(owner));
    if (previous) {
      const result = sql.updateOwner.run(
        owner.human.id,
        bytes,
        header,
        ownerKey,
      );
      requireValue(result.changes === 1, 500, "INVALID_STORE");
    } else {
      sql.insertOwner.run(ownerKey, owner.human.id, bytes, header);
    }
    syncRows(
      previous ? ownerRows(previous) : [],
      ownerRows(owner),
      [ownerKey],
      sql.upsertOwnerRow,
      sql.removeOwnerRow,
    );
    const before = new Map(
      previous?.rooms.map((room, index) => [room.id, { room, index }]),
    );
    for (const [index, room] of owner.rooms.entries()) {
      const prior = before.get(room.id);
      before.delete(room.id);
      if (
        !prior ||
        index !== prior.index ||
        !isDeepStrictEqual(roomHeader(prior.room), roomHeader(room))
      ) {
        sql.upsertRoom.run(
          ownerKey,
          room.id,
          index,
          room.kind === "direct" ? room.botId : null,
          JSON.stringify(roomHeader(room)),
        );
      }
      if (prior && isDeepStrictEqual(prior.room, room)) continue;
      syncRows(
        prior ? roomRows(ownerKey, prior.room) : [],
        roomRows(ownerKey, room),
        [ownerKey, room.id],
        sql.upsertRoomRow,
        sql.removeRoomRow,
      );
    }
    for (const id of before.keys()) sql.removeRoom.run(ownerKey, id);
  }

  function writeExecution(
    ownerKey: string,
    roomId: string,
    execution: Execution,
  ) {
    const current = sql.execution.get(ownerKey, roomId, execution.id);
    const owner = sql.owner.get(ownerKey);
    requireValue(
      typeof current?.payload === "string" &&
        typeof owner?.bytes === "number" &&
        execution.conversation_id === roomId,
      500,
      "INVALID_STORE",
    );
    const row = executionRow(execution, 0);
    const payload = JSON.stringify(row.value);
    const bytes =
      owner.bytes +
      Buffer.byteLength(payload) -
      Buffer.byteLength(current.payload);
    requireValue(bytes <= MAX_OWNER_BYTES, 507, "OWNER_STORAGE_LIMIT");
    sql.updateExecution.run(
      row.lookup,
      row.number,
      payload,
      ownerKey,
      roomId,
      execution.id,
    );
    sql.ownerBytes.run(bytes, ownerKey);
  }

  function transaction<R>(
    change: (
      tx: typeof reader & {
        writeOwner(
          ownerKey: string,
          previous: Owner | undefined,
          owner: Owner,
        ): void;
        writeExecution(
          ownerKey: string,
          roomId: string,
          execution: Execution,
        ): void;
        writeInvitationSecret(secret: string): void;
      },
    ) => R,
  ): R {
    assertOpen();
    requireValue(!writing, 500, "NESTED_STORE_TRANSACTION");
    db.exec("BEGIN IMMEDIATE");
    writing = true;
    let active = true;
    function assertActive() {
      requireValue(active, 500, "STORE_TRANSACTION_CLOSED");
    }
    try {
      const result = change({
        ...reader,
        writeOwner(ownerKey, previous, owner) {
          assertActive();
          writeOwner(ownerKey, previous, owner);
        },
        writeExecution(ownerKey, roomId, execution) {
          assertActive();
          writeExecution(ownerKey, roomId, execution);
        },
        writeInvitationSecret(secret) {
          assertActive();
          const header = stateHeader();
          requireValue(
            /^[a-f\d]{64}$/.test(secret) &&
              (header.invitationSecret === undefined ||
                header.invitationSecret === secret),
            500,
            "INVALID_STORE",
          );
          sql.updateHeader.run(
            JSON.stringify({ ...header, invitationSecret: secret }),
            1,
          );
        },
      });
      const then = (result as { then?: unknown } | null | undefined)?.then;
      requireValue(typeof then !== "function", 500, "ASYNC_STORE_TRANSACTION");
      assertStoreSize();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        /* SQLite may already have rolled back. */
      }
      throw error;
    } finally {
      active = false;
      writing = false;
    }
  }

  return {
    ...reader,
    transaction,
    snapshot,
    importState(state: State) {
      validateState(state);
      transaction(() => {
        requireValue(!reader.isInitialized(), 409, "STORE_ALREADY_INITIALIZED");
        const { owners, ...header } = state;
        sql.updateHeader.run(JSON.stringify(header), 1);
        for (const [key, owner] of Object.entries(owners))
          writeOwner(key, undefined, owner, true);
        requireValue(
          isDeepStrictEqual(
            stateHeader(),
            decode<StateHeader>(JSON.stringify(header)),
          ),
          500,
          "STORE_MIGRATION_MISMATCH",
        );
        for (const [key, owner] of Object.entries(owners)) {
          requireValue(
            isDeepStrictEqual(
              reader.readOwner(key),
              decode<Owner>(JSON.stringify(owner)),
            ),
            500,
            "STORE_MIGRATION_MISMATCH",
          );
        }
      });
    },
    close() {
      if (closed) return;
      requireValue(!writing, 500, "STORE_TRANSACTION_ACTIVE");
      db.close();
      closed = true;
    },
  };
}

export type CompanionSqliteStore = ReturnType<typeof openCompanionSqliteStore>;

export function readLegacyCompanionState(filename: string): State {
  const fd = openSync(
    absolute(filename),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  try {
    const stat = fstatSync(fd);
    requireValue(
      stat.isFile() && stat.size <= MAX_LEGACY_BYTES,
      500,
      "INVALID_STORE",
    );
    const state = JSON.parse(readFileSync(fd, "utf8")) as State;
    validateState(state);
    return state;
  } finally {
    closeSync(fd);
  }
}

/** 写入并校验新文件，原子发布到空目标。结果供停写后回退旧格式。 */
export function exportLegacyCompanionState(
  store: CompanionSqliteStore,
  filename: string,
) {
  absolute(filename);
  const state = store.snapshot();
  validateState(state);
  const temporary = `${filename}.${randomUUID()}.tmp`;
  const fd = openSync(temporary, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, JSON.stringify(state));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    requireValue(
      isDeepStrictEqual(state, readLegacyCompanionState(temporary)),
      500,
      "STORE_MIGRATION_MISMATCH",
    );
    linkSync(temporary, filename);
    const directory = openSync(path.dirname(filename), "r");
    try {
      fsyncSync(directory);
    } finally {
      closeSync(directory);
    }
  } finally {
    unlinkSync(temporary);
  }
}

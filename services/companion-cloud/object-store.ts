import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { object, openStore, requireValue } from "./store.ts";

const uuid = /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const MAX_METADATA_BYTES = 64 * 1024 * 1024;
const APPLICATION_ID = 0x4f4c4d44; // OLMD
const FORMAT_VERSION = 1;

export interface StoredObject {
  accessKey?: string;
  id: string;
  owner: string;
  room: string | null;
  actor: string | null;
  name: string;
  type: string;
  size: number;
  createdAt: number;
  status: "pending" | "uploaded" | "sealed";
  digest?: string;
  receipt: string;
  requestHash: string;
  avatarManaged?: true;
  unreferencedAt?: number;
}
export interface ObjectState {
  version: 1;
  objects: StoredObject[];
}

export function validateObjectState(value: unknown): void {
  const state = object(value);
  requireValue(
    state.version === 1 && Array.isArray(state.objects),
    500,
    "INVALID_OBJECT_STORE",
  );
  const ids = new Set();
  for (const raw of state.objects) {
    const row = object(raw);
    requireValue(
      typeof row.id === "string" && uuid.test(row.id) && !ids.has(row.id),
      500,
      "INVALID_OBJECT_STORE",
    );
    ids.add(row.id);
    requireValue(
      row.accessKey === undefined || typeof row.accessKey === "string",
      500,
      "INVALID_OBJECT_STORE",
    );
    requireValue(
      typeof row.owner === "string" &&
        /^[a-f\d]{64}$/.test(row.owner) &&
        typeof row.name === "string" &&
        typeof row.type === "string" &&
        Number.isSafeInteger(row.size) &&
        Number(row.size) > 0 &&
        Number(row.size) <= 100 * 1024 ** 2 &&
        Number.isSafeInteger(row.createdAt),
      500,
      "INVALID_OBJECT_STORE",
    );
    requireValue(
      row.room === null ||
        (typeof row.room === "string" && uuid.test(row.room)),
      500,
      "INVALID_OBJECT_STORE",
    );
    requireValue(
      row.actor === null ||
        (typeof row.actor === "string" && uuid.test(row.actor)),
      500,
      "INVALID_OBJECT_STORE",
    );
    requireValue(
      ["pending", "uploaded", "sealed"].includes(String(row.status)) &&
        typeof row.receipt === "string" &&
        typeof row.requestHash === "string",
      500,
      "INVALID_OBJECT_STORE",
    );
    if (row.status !== "pending")
      requireValue(
        typeof row.digest === "string" && /^[a-f\d]{64}$/.test(row.digest),
        500,
        "INVALID_OBJECT_STORE",
      );
    requireValue(
      (row.avatarManaged === undefined ||
        (row.avatarManaged === true && row.room === null)) &&
        (row.unreferencedAt === undefined ||
          (row.avatarManaged === true &&
            Number.isSafeInteger(row.unreferencedAt) &&
            Number(row.unreferencedAt) >= 0)),
      500,
      "INVALID_OBJECT_STORE",
    );
  }
}

interface Usage {
  totalCount: number;
  totalBytes: number;
  ownerCount: number;
  ownerBytes: number;
}
interface ObjectMetadata {
  byId(id: string): StoredObject | undefined;
  byReceipt(receipt: string): StoredObject | undefined;
  byteIds(): Set<string>;
  usage(owner: string): Usage;
  add(entry: StoredObject): void;
  edit(ids: string[], apply: (entry: StoredObject) => void): void;
  remove(ids: string[]): void;
  managedAvatars(): StoredObject[];
  expiryCandidates(
    uploadCutoff: number,
    orphanCutoff: number,
    manageAvatars: boolean,
  ): StoredObject[];
  close(): void;
}

function exists(filename: string) {
  try {
    lstatSync(filename);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return false;
  }
}

function filenames(directory: string) {
  requireValue(path.isAbsolute(directory), 500, "ABSOLUTE_DATA_DIR_REQUIRED");
  return {
    sqlite: path.join(directory, "state.sqlite"),
    legacy: path.join(directory, "state.json"),
  };
}

function lockDirectory(directory: string) {
  const filename = path.join(directory, ".writer.lock");
  const fd = openSync(filename, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, `${process.pid}\n`);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    unlinkSync(filename);
    throw error;
  }
  return () => unlinkSync(filename);
}

function isExpiredCandidate(
  entry: StoredObject,
  uploadCutoff: number,
  orphanCutoff: number,
  manageAvatars: boolean,
) {
  if (entry.status !== "sealed") return entry.createdAt <= uploadCutoff;
  if (entry.room !== null) return entry.createdAt <= orphanCutoff;
  return (
    manageAvatars &&
    entry.avatarManaged === true &&
    entry.unreferencedAt !== undefined &&
    entry.unreferencedAt <= orphanCutoff
  );
}

function openLegacyMetadata(directory: string, sqlite: string): ObjectMetadata {
  const store = openStore<ObjectState>(
    directory,
    () => ({ version: 1, objects: [] }),
    (state) => {
      // 已取得同一写锁，旧 backend 不会与迁移或新 backend 交错启动。
      requireValue(!exists(sqlite), 503, "OBJECT_SQLITE_REQUIRED");
      validateObjectState(state);
    },
  );
  return {
    byId: (id) => store.read().objects.find((row) => row.id === id),
    byReceipt: (receipt) =>
      store.read().objects.find((row) => row.receipt === receipt),
    byteIds: () =>
      new Set(
        store
          .read()
          .objects.filter((row) => row.status !== "pending")
          .map((row) => row.id),
      ),
    usage(owner) {
      const rows = store.read().objects;
      const used: Usage = {
        totalCount: rows.length,
        totalBytes: 0,
        ownerCount: 0,
        ownerBytes: 0,
      };
      for (const row of rows) {
        used.totalBytes += row.size;
        if (row.owner === owner) {
          used.ownerCount++;
          used.ownerBytes += row.size;
        }
      }
      return used;
    },
    add: (entry) => {
      store.transaction((draft) => draft.objects.push(entry));
    },
    edit(ids, apply) {
      const selected = new Set(ids);
      store.transaction((draft) => {
        for (const row of draft.objects) if (selected.has(row.id)) apply(row);
      });
    },
    remove(ids) {
      const selected = new Set(ids);
      store.transaction((draft) => {
        draft.objects = draft.objects.filter((row) => !selected.has(row.id));
      });
    },
    managedAvatars: () =>
      store
        .read()
        .objects.filter((row) => row.avatarManaged && row.status === "sealed"),
    expiryCandidates: (upload, orphan, manage) =>
      store
        .read()
        .objects.filter((row) =>
          isExpiredCandidate(row, upload, orphan, manage),
        ),
    close: store.close,
  };
}

const SCHEMA = `
  CREATE TABLE metadata (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    header TEXT NOT NULL CHECK (json_valid(header)),
    initialized INTEGER NOT NULL CHECK (initialized IN (0, 1))
  ) STRICT;
  INSERT INTO metadata VALUES (1, '{"version":1}', 0);
  CREATE TABLE objects (
    position INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    owner TEXT NOT NULL CHECK (length(owner) = 64 AND owner NOT GLOB '*[^a-f0-9]*'),
    receipt TEXT NOT NULL,
    room TEXT,
    size INTEGER NOT NULL CHECK (size BETWEEN 1 AND 104857600),
    created_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'uploaded', 'sealed')),
    managed INTEGER NOT NULL CHECK (managed IN (0, 1) AND (managed = 0 OR room IS NULL)),
    unreferenced_at INTEGER CHECK (unreferenced_at IS NULL OR (managed = 1 AND unreferenced_at >= 0)),
    payload TEXT NOT NULL CHECK (json_valid(payload)),
    payload_bytes INTEGER NOT NULL CHECK (payload_bytes > 0)
  ) STRICT;
  CREATE TABLE totals (id INTEGER PRIMARY KEY CHECK (id = 1), count INTEGER NOT NULL, bytes INTEGER NOT NULL, payload_bytes INTEGER NOT NULL) STRICT;
  INSERT INTO totals VALUES (1, 0, 0, 0);
  CREATE TRIGGER totals_insert AFTER INSERT ON objects BEGIN
    UPDATE totals SET count = count + 1, bytes = bytes + NEW.size, payload_bytes = payload_bytes + NEW.payload_bytes + 1 WHERE id = 1;
  END;
  CREATE TRIGGER totals_update AFTER UPDATE ON objects BEGIN
    UPDATE totals SET bytes = bytes + NEW.size - OLD.size, payload_bytes = payload_bytes + NEW.payload_bytes - OLD.payload_bytes WHERE id = 1;
  END;
  CREATE TRIGGER totals_delete AFTER DELETE ON objects BEGIN
    UPDATE totals SET count = count - 1, bytes = bytes - OLD.size, payload_bytes = payload_bytes - OLD.payload_bytes - 1 WHERE id = 1;
  END;
  CREATE INDEX object_receipt ON objects (receipt, position);
  CREATE INDEX object_owner_usage ON objects (owner, size);
  CREATE INDEX object_upload_expiry ON objects (created_at) WHERE status <> 'sealed';
  CREATE INDEX object_orphan_expiry ON objects (created_at) WHERE status = 'sealed' AND room IS NOT NULL;
  CREATE INDEX object_avatar_expiry ON objects (unreferenced_at) WHERE status = 'sealed' AND managed = 1;
`;

function openSqliteMetadata(filename: string, allowCreate: boolean) {
  if (allowCreate && !exists(filename))
    closeSync(openSync(filename, "wx", 0o600));
  const stat = lstatSync(filename);
  requireValue(
    stat.isFile() && stat.nlink === 1 && (stat.mode & 0o077) === 0,
    500,
    "INVALID_OBJECT_STORE",
  );
  const { DatabaseSync: Database } = createRequire(import.meta.url)(
    "node:sqlite",
  ) as typeof import("node:sqlite");
  const db = new Database(filename, { timeout: 250 });
  try {
    db.exec("PRAGMA trusted_schema = OFF");
    const app = db.prepare("PRAGMA application_id").get()?.application_id;
    const version = db.prepare("PRAGMA user_version").get()?.user_version;
    if (allowCreate && app === 0 && version === 0) {
      requireValue(
        !db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get(),
        500,
        "INVALID_OBJECT_STORE",
      );
      db.exec(
        `BEGIN IMMEDIATE; ${SCHEMA} PRAGMA application_id = ${APPLICATION_ID}; PRAGMA user_version = ${FORMAT_VERSION}; COMMIT`,
      );
    } else {
      requireValue(
        app === APPLICATION_ID && version === FORMAT_VERSION,
        500,
        "INVALID_OBJECT_STORE",
      );
    }
    requireValue(
      db.prepare("PRAGMA journal_mode = DELETE").get()?.journal_mode ===
        "delete",
      500,
      "INVALID_OBJECT_STORE",
    );
    db.exec("PRAGMA synchronous = FULL");
    requireValue(
      db.prepare("PRAGMA quick_check(1)").get()?.quick_check === "ok",
      500,
      "INVALID_OBJECT_STORE",
    );
    return bindSqliteMetadata(db);
  } catch (error) {
    db.close();
    throw error;
  }
}

function bindSqliteMetadata(db: DatabaseSync) {
  const header = db.prepare(
    "SELECT header, initialized FROM metadata WHERE id = 1",
  );
  const initialize = db.prepare(
    "UPDATE metadata SET header = ?, initialized = 1 WHERE id = 1",
  );
  const byId = db.prepare("SELECT payload FROM objects WHERE id = ?");
  const byReceipt = db.prepare(
    "SELECT payload FROM objects WHERE receipt = ? ORDER BY position LIMIT 1",
  );
  const byteIds = db.prepare(
    "SELECT id FROM objects WHERE status <> 'pending'",
  );
  const total = db.prepare(
    "SELECT count AS n, bytes, payload_bytes FROM totals WHERE id = 1",
  );
  const byOwner = db.prepare(
    "SELECT count(*) AS n, coalesce(sum(size), 0) AS bytes FROM objects WHERE owner = ?",
  );
  const insert =
    db.prepare(`INSERT INTO objects (owner, receipt, room, size, created_at, status, managed, unreferenced_at, payload, payload_bytes, id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const update = db.prepare(
    `UPDATE objects SET owner = ?, receipt = ?, room = ?, size = ?, created_at = ?, status = ?, managed = ?, unreferenced_at = ?, payload = ?, payload_bytes = ? WHERE id = ?`,
  );
  const remove = db.prepare("DELETE FROM objects WHERE id = ?");
  const avatars = db.prepare(
    "SELECT payload FROM objects WHERE status = 'sealed' AND managed = 1 ORDER BY position",
  );
  const expiry =
    db.prepare(`SELECT payload FROM objects WHERE status <> 'sealed' AND created_at <= ?
    UNION ALL SELECT payload FROM objects WHERE status = 'sealed' AND room IS NOT NULL AND created_at <= ?
    UNION ALL SELECT payload FROM objects WHERE ? AND status = 'sealed' AND managed = 1 AND unreferenced_at <= ?`);
  const all = db.prepare("SELECT payload FROM objects ORDER BY position");

  function decode(row: { payload?: unknown }): StoredObject {
    requireValue(typeof row.payload === "string", 500, "INVALID_OBJECT_STORE");
    return JSON.parse(row.payload) as StoredObject;
  }
  function encode(entry: StoredObject) {
    const payload = JSON.stringify(entry);
    return [
      entry.owner,
      entry.receipt,
      entry.room,
      entry.size,
      entry.createdAt,
      entry.status,
      entry.avatarManaged ? 1 : 0,
      entry.unreferencedAt ?? null,
      payload,
      Buffer.byteLength(payload),
      entry.id,
    ] as const;
  }
  function atomic(change: () => void) {
    db.exec("BEGIN IMMEDIATE");
    try {
      change();
      const row = header.get();
      requireValue(
        typeof row?.header === "string",
        500,
        "INVALID_OBJECT_STORE",
      );
      const bytes = Buffer.byteLength(
        JSON.stringify({ ...JSON.parse(row.header), objects: [] }),
      );
      requireValue(
        bytes + Math.max(0, Number(total.get()?.payload_bytes) - 1) <=
          MAX_METADATA_BYTES,
        507,
        "STORAGE_LIMIT",
      );
      db.exec("COMMIT");
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        /* SQLite 可能已回退。 */
      }
      throw error;
    }
  }
  function snapshot(): ObjectState {
    const current = header.get();
    requireValue(
      typeof current?.header === "string" && current.initialized === 1,
      500,
      "OBJECT_MIGRATION_REQUIRED",
    );
    return { ...JSON.parse(current.header), objects: all.all().map(decode) };
  }
  return {
    byId(id: string) {
      const row = byId.get(id);
      return row && decode(row);
    },
    byReceipt(receipt: string) {
      const row = byReceipt.get(receipt);
      return row && decode(row);
    },
    byteIds: () => new Set(byteIds.all().map((row) => String(row.id))),
    usage(owner: string): Usage {
      const overall = total.get();
      const owned = byOwner.get(owner);
      return {
        totalCount: Number(overall?.n),
        totalBytes: Number(overall?.bytes),
        ownerCount: Number(owned?.n),
        ownerBytes: Number(owned?.bytes),
      };
    },
    add: (entry: StoredObject) =>
      atomic(() => {
        insert.run(...encode(entry));
      }),
    edit: (ids: string[], apply: (entry: StoredObject) => void) =>
      atomic(() => {
        for (const id of new Set(ids)) {
          const row = byId.get(id);
          requireValue(row, 404, "MEDIA_NOT_FOUND");
          const entry = decode(row);
          apply(entry);
          requireValue(entry.id === id, 500, "INVALID_OBJECT_STORE");
          update.run(...encode(entry));
        }
      }),
    remove: (ids: string[]) =>
      atomic(() => {
        for (const id of ids) remove.run(id);
      }),
    managedAvatars: () => avatars.all().map(decode),
    expiryCandidates: (upload: number, orphan: number, manage: boolean) =>
      expiry.all(upload, orphan, manage ? 1 : 0, orphan).map(decode),
    initialized: () => header.get()?.initialized === 1,
    snapshot,
    importState(state: ObjectState) {
      validateObjectState(state);
      atomic(() => {
        requireValue(
          header.get()?.initialized === 0 && !all.get(),
          409,
          "OBJECT_STORE_ALREADY_INITIALIZED",
        );
        const { objects, ...fields } = state;
        initialize.run(JSON.stringify(fields));
        for (const entry of objects) {
          insert.run(...encode(entry));
          const stored = byId.get(entry.id);
          requireValue(
            stored && isDeepStrictEqual(decode(stored), entry),
            500,
            "OBJECT_MIGRATION_MISMATCH",
          );
        }
      });
    },
    close: () => db.close(),
  };
}

type SqliteMetadata = ReturnType<typeof openSqliteMetadata>;

export function openObjectMetadata(
  directory: string,
  mode: "json" | "sqlite" = "json",
): ObjectMetadata {
  const { sqlite, legacy } = filenames(directory);
  requireValue(
    mode === "json" || mode === "sqlite",
    500,
    "INVALID_OBJECT_STORAGE_MODE",
  );
  if (mode === "json") {
    requireValue(!exists(sqlite), 503, "OBJECT_SQLITE_REQUIRED");
    return openLegacyMetadata(directory, sqlite);
  }
  const unlock = lockDirectory(directory);
  let storage: SqliteMetadata | undefined;
  try {
    const fresh = !exists(legacy) && !exists(sqlite);
    requireValue(fresh || exists(sqlite), 503, "OBJECT_MIGRATION_REQUIRED");
    if (fresh) publishMetadata(directory, sqlite, { version: 1, objects: [] });
    storage = openSqliteMetadata(sqlite, false);
    requireValue(storage.initialized(), 503, "OBJECT_MIGRATION_REQUIRED");
    const active = storage;
    let closed = false;
    return {
      ...active,
      close() {
        if (closed) return;
        active.close();
        closed = true;
        unlock();
      },
    };
  } catch (error) {
    try {
      storage?.close();
    } finally {
      unlock();
    }
    throw error;
  }
}

function readLegacyObjectMetadata(filename: string): ObjectState {
  const fd = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    requireValue(
      stat.isFile() && stat.size <= MAX_METADATA_BYTES,
      500,
      "INVALID_OBJECT_STORE",
    );
    const state = JSON.parse(readFileSync(fd, "utf8")) as ObjectState;
    validateObjectState(state);
    return state;
  } finally {
    closeSync(fd);
  }
}

function offline<T>(
  directory: string,
  operation: (storage: SqliteMetadata) => T,
) {
  const unlock = lockDirectory(directory);
  let storage: SqliteMetadata | undefined;
  try {
    storage = openSqliteMetadata(filenames(directory).sqlite, false);
    return operation(storage);
  } finally {
    try {
      storage?.close();
    } finally {
      unlock();
    }
  }
}

function verifyFiles(directory: string, state: ObjectState) {
  const chunk = Buffer.alloc(64 * 1024);
  for (const entry of state.objects) {
    if (entry.status === "pending") continue;
    const fd = openSync(
      path.join(directory, "bytes", entry.id),
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      const stat = fstatSync(fd);
      requireValue(
        stat.isFile() && stat.size === entry.size,
        500,
        "OBJECT_BYTES_MISMATCH",
      );
      const checksum = createHash("sha256");
      let size = 0;
      let count: number;
      while ((count = readSync(fd, chunk)) > 0) {
        size += count;
        requireValue(size <= entry.size, 500, "OBJECT_BYTES_MISMATCH");
        checksum.update(chunk.subarray(0, count));
      }
      requireValue(
        size === entry.size && checksum.digest("hex") === entry.digest,
        500,
        "OBJECT_BYTES_MISMATCH",
      );
    } finally {
      closeSync(fd);
    }
  }
}

/** 停服务并核验附件字节后，原子发布索引；旧文件和字节保留原位。 */
export function migrateLegacyObjectMetadata(directory: string) {
  const { legacy, sqlite } = filenames(directory);
  const unlock = lockDirectory(directory);
  try {
    requireValue(!exists(sqlite), 409, "OBJECT_STORE_ALREADY_INITIALIZED");
    const state = readLegacyObjectMetadata(legacy);
    verifyFiles(directory, state);
    publishMetadata(directory, sqlite, state);
    return { count: state.objects.length };
  } finally {
    unlock();
  }
}

function publishMetadata(
  directory: string,
  sqlite: string,
  state: ObjectState,
) {
  const temporary = `${sqlite}.${randomUUID()}.tmp`;
  try {
    const storage = openSqliteMetadata(temporary, true);
    try {
      storage.importState(state);
    } finally {
      storage.close();
    }
    // 同一目录写锁保护检查与重命名。服务只能发现完整提交的正本。
    renameSync(temporary, sqlite);
    syncDirectory(directory);
  } finally {
    if (exists(temporary)) unlinkSync(temporary);
  }
}

function syncDirectory(directory: string) {
  const fd = openSync(directory, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function readObjectMetadataSnapshot(directory: string): ObjectState {
  return offline(directory, (storage) => {
    const state = storage.snapshot();
    validateObjectState(state);
    return state;
  });
}

/** 仅写此前不存在的回退文件，保留原 JSON 和当前 SQLite 正本。 */
export function exportLegacyObjectMetadata(
  directory: string,
  filename: string,
) {
  requireValue(path.isAbsolute(filename), 500, "ABSOLUTE_DATA_DIR_REQUIRED");
  return offline(directory, (storage) => {
    const state = storage.snapshot();
    validateObjectState(state);
    verifyFiles(directory, state);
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
        isDeepStrictEqual(readLegacyObjectMetadata(temporary), state),
        500,
        "OBJECT_MIGRATION_MISMATCH",
      );
      linkSync(temporary, filename);
      unlinkSync(temporary);
      syncDirectory(path.dirname(filename));
      return { count: state.objects.length };
    } finally {
      if (exists(temporary)) unlinkSync(temporary);
    }
  });
}

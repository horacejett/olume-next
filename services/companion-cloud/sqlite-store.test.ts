import { createHash, randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { guestFixture, guestPost } from "./guestTestHarness.ts";
import { harness, setup } from "./testHarness.ts";
import {
  exportLegacyCompanionState,
  openCompanionSqliteStore,
  readLegacyCompanionState,
} from "./sqlite-store.ts";
import type { Execution, Message, State } from "./state.ts";

const keyOf = (ownerId: string) =>
  createHash("sha256").update(`cn\0${ownerId}`).digest("hex");

test("导入跨账户旧状态保留个人和房间记录、索引、历史顺序及新写入的回退数据", async () => {
  const fixture = await guestFixture();
  const { h, room, bot, guest } = fixture;
  const posted = await guestPost(h, room, bot, "two:a", {
    deferExecution: true,
  });
  expect(posted.status).toBe(200);
  const source = posted.data as unknown as Message;
  expect(
    (
      await h.call(
        `/conversations/${room}/plans`,
        "POST",
        {
          operationId: "migration-plan",
          sourceMessageId: source.id,
          organizerId: bot,
          request: "留存分工步骤",
          steps: [{ botId: bot, task: "核对记录" }],
        },
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await h.call(
        `/conversations/${room}/list-state`,
        "POST",
        {
          operationId: "migration-list",
          expectedRevision: 0,
          hidden: true,
        },
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await h.call(
        "/preferences",
        "POST",
        {
          operationId: "migration-preference",
          expectedRevision: 0,
          key: "companion.ordinary-setting",
          value: { answer: ["合成值", true] },
        },
        bot,
      )
    ).status,
  ).toBe(200);
  await h.close();

  const host = keyOf("one");
  const guestKey = keyOf("two");
  const legacy = path.join(h.root, "state.json");
  const original = await readFile(legacy, "utf8");
  const state = readLegacyCompanionState(legacy);
  // 可选空集合与不存在的属性在兼容导出中保持原样。
  const originalRoom = state.owners[host]!.rooms.find((r) => r.id === room);
  expect(originalRoom?.kind).toBe("group");
  if (originalRoom?.kind !== "group") throw Error("缺少群状态");
  originalRoom.threadReads = { [guest]: {} };
  state.owners[guestKey]!.preferences[guest] = [];
  const filename = path.join(h.root, "state.sqlite");
  const database = openCompanionSqliteStore(filename);
  try {
    database.importState(state);
    expect(database.snapshot()).toEqual(state);
    expect(database.ownerKeys()).toEqual(Object.keys(state.owners));
    expect(database.ownerKeyForHuman(guest)).toBe(guestKey);
    expect(database.roomOwnerKeys(room)).toEqual([host]);
    expect(database.roomRefsForActor(guest)).toEqual([
      { ownerKey: host, roomId: room },
    ]);
    expect(database.roomRefsForActor(bot).map((ref) => ref.roomId)).toEqual(
      state.owners[host]!.rooms.map((r) => r.id),
    );
    expect(
      database.invitationRoomRefs(originalRoom.invitations![0]!.tokenHash),
    ).toEqual([{ ownerKey: host, roomId: room }]);
    expect(() => database.importState(state)).toThrow(
      "STORE_ALREADY_INITIALIZED",
    );
    expect((await stat(filename)).mode & 0o777).toBe(0o600);

    database.transaction((tx) => {
      const next = tx.readOwner(guestKey)!;
      const before = structuredClone(next);
      next.human.name = "迁移后改名";
      tx.writeOwner(guestKey, before, next);
    });
    const output = path.join(h.root, "rollback-state.json");
    exportLegacyCompanionState(database, output);
    expect(readLegacyCompanionState(output)).toEqual(database.snapshot());
    expect(readLegacyCompanionState(output).owners[guestKey]!.human.name).toBe(
      "迁移后改名",
    );
    expect(() => exportLegacyCompanionState(database, output)).toThrow(
      /EEXIST/,
    );
    expect(await readFile(legacy, "utf8")).toBe(original);
  } finally {
    database.close();
  }
  const reopened = openCompanionSqliteStore(filename);
  try {
    expect(reopened.readOwner(guestKey)!.human.name).toBe("迁移后改名");
    expect(reopened.readRoom(host, room)).toEqual(originalRoom);
  } finally {
    reopened.close();
  }
});

test("一个事务写多个账户时一并回退，随后提交可继续写入", async () => {
  const h = await harness();
  await setup(h);
  await h.call("/me", "GET", undefined, undefined, "two:a");
  await h.close();
  const original = readLegacyCompanionState(path.join(h.root, "state.json"));
  const database = openCompanionSqliteStore(path.join(h.root, "state.sqlite"));
  try {
    expect(() =>
      database.importState({ ...original, version: 2 } as unknown as State),
    ).toThrow("INVALID_STORE");
    expect(database.ownerKeys()).toEqual([]);
    database.importState(original);
    const keys = [keyOf("one"), keyOf("two")];
    const write = (fail: boolean) =>
      database.transaction((tx) => {
        for (const key of keys) {
          const before = tx.readOwner(key)!;
          tx.writeOwner(key, before, {
            ...before,
            human: { ...before.human, name: "同批更新" },
          });
        }
        if (fail) throw Error("模拟中途停止");
      });
    expect(() => write(true)).toThrow("模拟中途停止");
    expect(database.snapshot()).toEqual(original);
    write(false);
    expect(keys.map((key) => database.readOwner(key)!.human.name)).toEqual([
      "同批更新",
      "同批更新",
    ]);
  } finally {
    database.close();
  }
});

test("仅调整执行租期时单独更新执行行，其他数据保持原样", async () => {
  const h = await harness();
  const { room, bot } = await setup(h);
  expect(
    (
      await h.call(`/conversations/${room}/messages`, "POST", {
        operationId: randomUUID(),
        content: [{ type: "text", text: "合成任务" }],
      })
    ).status,
  ).toBe(200);
  const claim = await h.call(
    "/executions/claim",
    "POST",
    {
      operationId: randomUUID(),
      directRoomVersion: 1,
      executorId: "sqlite-test-executor",
    },
    bot,
  );
  expect(claim.status).toBe(200);
  const execution = claim.data.execution as unknown as Execution;
  expect(execution.status).toBe("running");
  await h.close();
  const original = readLegacyCompanionState(path.join(h.root, "state.json"));
  const key = keyOf("one");
  const filename = path.join(h.root, "state.sqlite");
  const database = openCompanionSqliteStore(filename);
  try {
    database.importState(original);
    const newLease = database.transaction((tx) => {
      const current = tx.readExecution(key, room, execution.id)!;
      const next = { ...current, leaseUntil: current.leaseUntil + 15_000 };
      tx.writeExecution(key, room, next);
      return next;
    });
    const expected = structuredClone(original);
    expected.owners[key]!.rooms.find(
      (item) => item.id === room,
    )!.executions[0] = newLease;
    expect(database.snapshot()).toEqual(expected);
    const sql = new DatabaseSync(filename, { readOnly: true });
    try {
      expect(
        sql.prepare("SELECT bytes FROM owners WHERE owner_key = ?").get(key)
          ?.bytes,
      ).toBe(Buffer.byteLength(JSON.stringify(expected.owners[key])));
      expect(sql.prepare("PRAGMA journal_mode").get()?.journal_mode).toBe(
        "delete",
      );
    } finally {
      sql.close();
    }
  } finally {
    database.close();
  }
});

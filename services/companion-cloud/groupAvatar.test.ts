import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { key } from "./authorizationTestHarness.ts";
import { guestFixture } from "./guestTestHarness.ts";
import { avatarOptions, prepareAvatar, transfer, uploadAvatar } from "./memberProfileTestHarness.ts";
import { openSqliteModelStorage } from "./modelStorage.ts";
import { openCompanionSqliteStore, readLegacyCompanionState } from "./sqlite-store.ts";
import { validateState } from "./state.ts";
import { harness } from "./testHarness.ts";

test.each(["JSON", "SQLite"])("%s 兼容版回退保留群头像引用，未使用的头像仍可回收", async mode => {
  const h = await harness(undefined, { objects: avatarOptions });
  const { data } = await h.call("/conversations", "POST", {
    operationId: randomUUID(), kind: "group", name: "群头像", participants: [],
  });
  const url = await uploadAvatar(h);
  const unused = await uploadAvatar(h);
  await h.close();

  // 模拟开启版已保存的头像。头像只挂在群上，任何个人与成员当前均未使用它。
  const filename = path.join(h.root, "state.json");
  const state = readLegacyCompanionState(filename);
  const room = state.owners[key("one")]!.rooms[0]!;
  if (room.kind !== "group") throw Error("群不存在");
  room.avatar = "https://objects.test/invalid";
  expect(() => validateState(state)).toThrow();
  room.avatar = url;
  validateState(state);
  if (mode === "SQLite") {
    const db = openCompanionSqliteStore(path.join(h.root, "state.sqlite"));
    try { db.importState(state); } finally { db.close(); }
  } else {
    await writeFile(filename, JSON.stringify(state));
  }
  const resume = () => harness(h.root, {
    objects: avatarOptions, openStorage: mode === "SQLite" ? openSqliteModelStorage : undefined,
  });
  const rollback = await resume();
  const updated = await rollback.call("/conversations/" + data.id, "PATCH", {
    operationId: randomUUID(), expectedRevision: 1, topic: "回退后修改群介绍",
  });
  expect(updated.status).toBe(200);
  rollback.service.collectObjects();
  await rollback.close();
  const restarted = await resume();
  restarted.advance(10_000);
  restarted.service.collectObjects();
  expect((await transfer(restarted, unused, { method: "HEAD" })).status).toBe(404);
  expect((await transfer(restarted, url, { method: "HEAD" })).status).toBe(200);
  expect((await restarted.call("/conversations/" + data.id + "/snapshot")).data)
    .toMatchObject({ room: { avatar: url, topic: "回退后修改群介绍" } });
});

test("群头像只接受当前管理员本人已完成的上传，清除后可正常回收", async () => {
  const { h, room } = await guestFixture({ objects: avatarOptions, groupAvatar: true });
  const route = "/conversations/" + room;
  const snap = async () => ((await h.call(route + "/snapshot")).data as unknown as {
    room: { revision: number; avatar?: string | null };
  }).room;
  const rev = (await snap()).revision;
  const save = (avatar: string | null, who = "one:a", expectedRevision = rev, operationId = randomUUID()) =>
    h.call(route, "PATCH", { avatar, expectedRevision, operationId }, undefined, who);
  const own = await uploadAvatar(h);
  const peer = await uploadAvatar(h, "two:a");
  const pending = await prepareAvatar(h);
  expect((await save(peer, "two:a")).status).toBe(403);
  expect((await save(peer)).status).toBe(404);
  expect((await save(pending.publicUrl)).status).toBe(400);
  expect((await save(own.replace("objects.test", "other.test"))).status).toBe(400);
  expect((await save(own + "?extra")).status).toBe(400);
  expect((await snap()).revision).toBe(rev);
  const operationId = randomUUID();
  const updated = await save(own, "one:a", rev, operationId);
  expect(updated.data).toMatchObject({ avatar: own, revision: rev + 1 });
  expect(await save(own, "one:a", rev, operationId)).toEqual(updated);
  expect((await save(null)).status).toBe(409);
  expect((await snap()).avatar).toBe(own);
  expect((await save(null, "one:a", rev + 1)).data).toMatchObject({ avatar: null });
  h.service.collectObjects();
  h.advance(10_000);
  h.service.collectObjects();
  expect((await transfer(h, own, { method: "HEAD" })).status).toBe(404);
});

import { expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { harness, setup } from "./testHarness.ts";
import {
  guestFixture,
  guestPost,
  guestClaim,
  guestFinish,
} from "./guestTestHarness.ts";
import { validateState, type Execution, type State } from "./state.ts";

type H = Awaited<ReturnType<typeof harness>>;
const list = (h: H, token = "one:a", query = "") =>
  h.call(
    `/conversation-list-state${query}`,
    "GET",
    undefined,
    undefined,
    token,
  );
const set = (
  h: H,
  room: string,
  hidden: boolean,
  expectedRevision: number,
  token = "one:a",
  operationId = randomUUID(),
  actor?: string,
) =>
  h.call(
    `/conversations/${room}/list-state`,
    "POST",
    { operationId, hidden, expectedRevision },
    actor,
    token,
  );
const saved = async (h: H) =>
  JSON.parse(await readFile(path.join(h.root, "state.json"), "utf8")) as State;

test("Given 原JSON无个人状态 When 隐藏/恢复及重启 Then 两设备共享独立版本且房间/消息/成员不变", async () => {
  const f = await guestFixture();
  expect((await list(f.h)).data).toEqual([]);
  const before = (await f.h.call(`/conversations/${f.room}/snapshot`))
    .data as unknown as { cursor: string; room: { head: string } };
  const capabilities = (await f.h.call("/me")).data as unknown as {
    capabilities: Record<string, unknown>;
  };
  expect(capabilities.capabilities.conversationListStateVersion).toBe(1);
  expect(capabilities.capabilities.groupLifecycleVersion).toBe(1);
  expect(capabilities.capabilities.groupDiscussionParity).toBeUndefined();
  expect((await set(f.h, f.room, true, 0)).data).toEqual({
    conversationId: f.room,
    hidden: true,
    revision: 1,
  });
  expect((await list(f.h, "one:b")).data).toEqual([
    { conversationId: f.room, hidden: true, revision: 1 },
  ]);
  expect((await list(f.h, "two:a")).data).toEqual([]);
  // 当前服务的head/cursor共用账号事件序号；个人事件可推进游标，房间业务数据不变。
  const after = (await f.h.call(`/conversations/${f.room}/snapshot`))
    .data as unknown as { cursor: string; room: { head: string } };
  expect(after).toEqual({
    ...before,
    cursor: after.cursor,
    room: {
      ...(before.room as object),
      head: (after.room as { head: string }).head,
    },
  });
  await f.h.close();
  const restored = await harness(f.h.root);
  expect((await set(restored, f.room, false, 1, "one:b")).data).toEqual({
    conversationId: f.room,
    hidden: false,
    revision: 2,
  });
  expect((await list(restored)).data).toEqual([
    { conversationId: f.room, hidden: false, revision: 2 },
  ]);
  validateState(await saved(restored));
});

test("Given 已离群且snapshot禁止 When 隐藏再恢复 Then 历史成员可管理本人列表且不能恢复读取/发送权限", async () => {
  const f = await guestFixture();
  expect(
    (
      await f.h.call(
        `/conversations/${f.room}/members`,
        "POST",
        { operationId: randomUUID(), actorId: f.guest, action: "leave" },
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
  for (const hidden of [true, false]) {
    expect(
      (await set(f.h, f.room, hidden, hidden ? 0 : 1, "two:a")).status,
    ).toBe(200);
    expect(
      (
        await f.h.call(
          `/conversations/${f.room}/snapshot`,
          "GET",
          undefined,
          undefined,
          "two:a",
        )
      ).status,
    ).toBe(403);
    expect((await guestPost(f.h, f.room, f.bot)).status).toBe(403);
  }
  expect((await list(f.h, "two:a")).data).toEqual([
    { conversationId: f.room, hidden: false, revision: 2 },
  ]);
  expect((await list(f.h)).data).toEqual([]);
});

test("Given 从未加入者/异区域/伪造actor When 操作或列状态 Then 不泄露他人房间且代演始终是本人账号投影", async () => {
  const h = await harness();
  const f = await setup(h);
  for (const token of ["two:a", "global:a"]) {
    expect(
      (await set(h, f.room, true, 0, token)).status,
    ).toBeGreaterThanOrEqual(400);
    if (token === "global:a")
      expect((await list(h, token)).data.error.code).toBe("REGION_MISMATCH");
    else expect((await list(h, token)).data).toEqual([]);
  }
  const outsider = (await h.call("/me", "GET", undefined, undefined, "two:a"))
    .data.actor.id;
  expect(
    (await set(h, f.room, true, 0, "one:a", randomUUID(), outsider)).status,
  ).toBe(403);
  expect(
    (await set(h, f.room, true, 0, "one:a", randomUUID(), f.bot)).status,
  ).toBe(200);
  expect((await list(h)).data).toEqual([
    { conversationId: f.room, hidden: true, revision: 1 },
  ]);
  expect((await set(h, randomUUID(), true, 0)).status).toBe(404);
});

test("Given 两设备CAS竞争与丢回包 When 重试旧operation和相同值 Then 旧回执不覆盖新状态且冲突不写事件", async () => {
  const h = await harness();
  const f = await setup(h),
    op = randomUUID();
  const first = await set(h, f.room, true, 0, "one:a", op);
  expect(first.status).toBe(200);
  expect((await set(h, f.room, false, 0, "one:b")).data.error.code).toBe(
    "REVISION_CONFLICT",
  );
  expect((await set(h, f.room, true, 1)).data.revision).toBe(1);
  expect((await set(h, f.room, false, 1, "one:b")).data.revision).toBe(2);
  expect((await set(h, f.room, true, 0, "one:b", op)).data).toEqual(first.data);
  expect((await set(h, f.room, false, 0, "one:a", op)).data.error.code).toBe(
    "OPERATION_CONFLICT",
  );
  await h.close();
  const restored = await harness(h.root);
  expect((await set(restored, f.room, true, 0, "one:a", op)).data).toEqual(
    first.data,
  );
  expect((await list(restored)).data).toEqual([
    { conversationId: f.room, hidden: false, revision: 2 },
  ]);
  const changes = (
    await restored.call(`/changes?scope=actor:${f.human}&after=0`)
  ).data as unknown as { changes: Array<{ type: string }> };
  expect(
    changes.changes.filter((c) => c.type === "conversation.list.changed"),
  ).toHaveLength(2);
});

test("Given 正在执行的访客请求 When 主人和访客各自隐藏 Then 任务可正常完成且仅本人actor收到列表事件", async () => {
  const f = await guestFixture();
  await guestPost(f.h, f.room, f.bot);
  const e = (await guestClaim(f.h, f.bot)).data
    .execution as unknown as Execution;
  expect(e.status).toBe("running");
  const before = await saved(f.h);
  expect((await set(f.h, f.room, true, 0)).status).toBe(200);
  const after = await saved(f.h);
  const host = Object.values(after.owners).find((o) => o.human.id === f.human)!;
  const guest = Object.values(after.owners).find(
    (o) => o.human.id === f.guest,
  )!;
  expect(guest).toEqual(
    Object.values(before.owners).find((o) => o.human.id === f.guest),
  );
  expect(host.changes.at(-1)).toMatchObject({
    scope: `actor:${f.human}`,
    type: "conversation.list.changed",
    entityId: f.room,
    data: { conversationId: f.room, hidden: true, revision: 1 },
  });
  expect(host.rooms).toEqual(
    Object.values(before.owners).find((o) => o.human.id === f.human)!.rooms,
  );
  expect((await set(f.h, f.room, true, 0, "two:a")).status).toBe(200);
  expect((await guestFinish(f.h, e)).status).toBe(200);
});

test("Given 超过100个个人条目 When 分页读取 Then UUID稳定有序不丢项且保留恢复记录", async () => {
  const h = await harness();
  const f = await setup(h);
  const ids: string[] = [];
  for (let n = 0; n < 102; n++) {
    const room = (
      await h.call("/conversations", "POST", {
        operationId: randomUUID(),
        kind: "group",
        name: "分页合成",
        participants: [f.bot],
      })
    ).data.id;
    ids.push(room);
    expect((await set(h, room, n !== 0, 0)).status).toBe(200);
  }
  const first = (await list(h, "one:a", "?limit=100"))
    .data as unknown as Array<{ conversationId: string }>;
  const second = (
    await list(h, "one:a", `?limit=100&after=${first.at(-1)!.conversationId}`)
  ).data as unknown as Array<{ conversationId: string }>;
  expect(first).toHaveLength(100);
  expect(second).toHaveLength(2);
  expect([...first, ...second].map((r) => r.conversationId)).toEqual(
    ids.sort(),
  );
  validateState(await saved(h));
}, 15000);

test("Given 非法字段/版本/游标与撤销身份 When 请求个人状态 Then 拒绝且不落盘", async () => {
  const h = await harness();
  const f = await setup(h),
    before = await saved(h);
  for (const bad of [
    { hidden: "yes" },
    { expectedRevision: -1 },
    { expectedRevision: 0.5 },
    { expectedRevision: "0" },
    { actorId: f.human },
    { conversationId: randomUUID() },
  ]) {
    expect(
      (
        await h.call(`/conversations/${f.room}/list-state`, "POST", {
          operationId: randomUUID(),
          hidden: true,
          expectedRevision: 0,
          ...bad,
        })
      ).status,
    ).toBe(400);
  }
  for (const q of [
    "?limit=0",
    "?limit=101",
    "?limit=1.2",
    "?after=bad",
    "?owner=two",
  ])
    expect((await list(h, "one:a", q)).status).toBe(400);
  expect(await saved(h)).toEqual(before);
  h.revoked.add("one:a");
  expect((await list(h)).status).toBe(401);
  expect((await set(h, f.room, true, 0)).status).toBe(401);
});

test("Given 持久个人状态 When 内容损坏或借用他人条目 Then 启动验证拒绝且旧JSON仍可读", async () => {
  const f = await guestFixture();
  await set(f.h, f.room, true, 0);
  const state = await saved(f.h);
  validateState(state);
  const ownerKey = Object.keys(state.owners).find(
    (k) => state.owners[k]!.human.id === f.human,
  )!;
  for (const invalid of [
    null,
    [],
    { [f.room]: { conversationId: f.room, hidden: "true", revision: 1 } },
    { [f.room]: { conversationId: randomUUID(), hidden: true, revision: 1 } },
    { [randomUUID()]: { conversationId: f.room, hidden: true, revision: 1 } },
    { [f.room]: { conversationId: f.room, hidden: true, revision: 0 } },
  ]) {
    const changed = structuredClone(state);
    Object.assign(changed.owners[ownerKey]!, { conversationList: invalid });
    expect(() => validateState(changed)).toThrow("INVALID_STORE");
  }
  const direct = Object.values(state.owners)
    .find((o) => o.human.id === f.human)!
    .rooms.find((r) => r.kind === "direct")!;
  const leaked = structuredClone(state);
  Object.assign(
    Object.values(leaked.owners).find((o) => o.human.id === f.guest)!,
    {
      conversationList: {
        [direct.id]: { conversationId: direct.id, hidden: true, revision: 1 },
      },
    },
  );
  expect(() => validateState(leaked)).toThrow("INVALID_STORE");
  const legacy = structuredClone(state);
  delete (legacy.owners[ownerKey] as unknown as Record<string, unknown>)
    .conversationList;
  validateState(legacy);
  await f.h.close();
  await writeFile(path.join(f.h.root, "state.json"), JSON.stringify(legacy));
  expect((await list(await harness(f.h.root))).data).toEqual([]);
});

test("隐藏状态只随本人恢复请求返回，普通分页、BOT 身份和其他账户不混用", async () => {
  const { h, bot, room } = await guestFixture();
  type View = { id: string; list_hidden?: boolean; list_revision?: number };
  const page = async (query: string, token = "one:a", actor?: string) => {
    const response = await h.call("/conversations?" + query, "GET", undefined, actor, token);
    expect(response.status).toBe(200);
    return response.data as unknown as View[];
  };
  expect((await set(h, room, true, 0)).status).toBe(200);
  const query = "limit=1&includeHidden=true";
  const [first] = await page(query);
  const [second] = await page(query + "&after=" + first!.id);
  const group = [first!, second!].find(r => r.id === room);
  expect(group).toMatchObject({ list_hidden: true, list_revision: 1 });
  expect(await page(query, "two:a")).toMatchObject([{ id: room, list_hidden: false, list_revision: 0 }]);
  for (const rows of [await page(""), await page("includeHidden=false"), await page("includeHidden=true", "one:a", bot)]) {
    expect(rows.find(r => r.id === room)).toEqual(expect.objectContaining({ id: room }));
    for (const row of rows) {
      expect(row).not.toHaveProperty("list_hidden");
      expect(row).not.toHaveProperty("list_revision");
    }
  }
  expect((await set(h, room, false, 1)).status).toBe(200);
  expect((await page("includeHidden=true", "one:b")).find(r => r.id === room)).toMatchObject({
    list_hidden: false, list_revision: 2,
  });
});

import { expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { harness, setup } from "./testHarness.ts";
import {
  guestFixture,
  guestClaim,
  guestPost,
  guestFinish,
} from "./guestTestHarness.ts";
import {
  avatarOptions,
  snapshot,
  uploadAvatar,
  prepareAvatar,
  transfer,
  type Harness,
} from "./memberProfileTestHarness.ts";
import {
  validateState,
  type GroupRoom,
  type State,
  type Execution,
} from "./state.ts";
const edit = (
  h: Harness,
  room: string,
  actorId: string,
  fields: Record<string, unknown>,
  token = "one:a",
  operationId = randomUUID(),
  acting?: string,
) =>
  h.call(
    `/conversations/${room}/nickname`,
    "POST",
    { operationId, actorId, ...fields },
    acting,
    token,
  );
const member = async (h: Harness, room: string, id: string) =>
  (await snapshot(h, room)).members.find((m) => m.id === id)!;
const stored = async (h: Harness) =>
  JSON.parse(await readFile(path.join(h.root, "state.json"), "utf8")) as State;

test("Given 本人及自有伙伴 When 两字段独立修改与重置 Then 仅当前群投影生效且使用最新默认资料", async () => {
  let defaultAvatar: string | null = null;
  const readAccountProfile = async (p: {
    ownerId: string;
    region: "cn" | "global";
  }) => ({ ...p, displayName: "账号名字", avatarUrl: defaultAvatar });
  const { h, room, human, bot } = await guestFixture({
    objects: avatarOptions,
    readAccountProfile,
  });
  const other = (
    await h.call("/conversations", "POST", {
      operationId: randomUUID(),
      kind: "group",
      name: "另一个群",
      participants: [bot],
    })
  ).data.id;
  const before = await snapshot(h, room);
  const avatar = await uploadAvatar(h);
  expect(
    (await edit(h, room, human, { nickname: "  群内名字  " })).status,
  ).toBe(200);
  expect((await edit(h, room, human, { avatar })).status).toBe(200);
  expect(await member(h, room, human)).toMatchObject({
    name: "群内名字",
    nickname: "群内名字",
    displayName: "账号名字",
    avatar,
    groupAvatar: avatar,
    defaultAvatarUrl: null,
    accessRevision: before.members[0]!.accessRevision,
  });
  defaultAvatar = await uploadAvatar(h);
  expect((await h.call("/profile/refresh", "POST", {})).status).toBe(200);
  expect(await member(h, room, human)).toMatchObject({
    avatar,
    defaultAvatarUrl: defaultAvatar,
  });
  expect((await edit(h, room, human, { avatar: null })).status).toBe(200);
  expect(await member(h, room, human)).toMatchObject({
    name: "群内名字",
    avatar: defaultAvatar,
    groupAvatar: null,
  });
  expect((await edit(h, room, human, { nickname: "   " })).status).toBe(200);
  expect(await member(h, room, human)).toMatchObject({
    name: "账号名字",
    nickname: null,
  });
  expect(
    (await edit(h, room, bot, { nickname: "群内助手", avatar })).status,
  ).toBe(200);
  expect(await member(h, other, bot)).toMatchObject({
    name: "合成伙伴",
    avatar: null,
    nickname: null,
  });
  expect((await snapshot(h, room)).room.updated_at).toBe(
    before.room.updated_at,
  );
  const actors = (await h.call("/actors")).data as unknown as Array<{
    id: string;
    name: string;
    avatar: string | null;
  }>;
  expect(actors.find((a) => a.id === bot)).toMatchObject({
    name: "合成伙伴",
    avatar: null,
  });
});

test("Given 多账户群 When 本人或伙伴主人编辑 Then 管理员身份不授予他人资料写权", async () => {
  const { h, room, human, bot, guest } = await guestFixture({
    objects: avatarOptions,
  });
  expect(
    (await edit(h, room, guest, { nickname: "客人" }, "two:a")).status,
  ).toBe(200);
  expect((await edit(h, room, guest, { nickname: "越权" })).status).toBe(403);
  expect((await edit(h, room, bot, { nickname: "越权" }, "two:a")).status).toBe(
    403,
  );
  expect(
    (await edit(h, room, human, { nickname: "越权" }, "two:a")).status,
  ).toBe(403);
  expect(
    (await edit(h, room, bot, { nickname: "设备乙" }, "one:b")).status,
  ).toBe(200);
  expect(
    (
      await edit(
        h,
        room,
        human,
        { nickname: "同账户代演" },
        "one:a",
        randomUUID(),
        bot,
      )
    ).status,
  ).toBe(200);
  expect(
    (await edit(h, room, human, { nickname: "跨区" }, "global:a")).status,
  ).toBe(403);
  h.revoked.add("one:b");
  expect((await edit(h, room, bot, { nickname: "撤销" }, "one:b")).status).toBe(
    401,
  );
});

test("Given 可选字段 When 空提交、畸形、超长或混入角色 Then 原子拒绝且空白归一化", async () => {
  const { h, room, human } = await guestFixture({ objects: avatarOptions });
  const before = await snapshot(h, room);
  for (const fields of [
    {},
    { nickname: 1 },
    { nickname: "字".repeat(41) },
    { avatar: 1 },
    { nickname: "x", role: "owner" },
    { avatar: "javascript:alert(1)" },
    { avatar: "https://example.com/x.png" },
  ])
    expect((await edit(h, room, human, fields)).status).toBeGreaterThanOrEqual(
      400,
    );
  expect(await snapshot(h, room)).toEqual(before);
  expect(
    (await edit(h, room, human, { nickname: "字".repeat(40) })).status,
  ).toBe(200);
  expect(
    (await edit(h, room, human, { nickname: "😀".repeat(21) })).status,
  ).toBe(400);
  expect((await edit(h, room, human, { nickname: null })).status).toBe(200);
  expect(
    (await edit(h, room, human, { nickname: null, avatar: null })).status,
  ).toBe(200);
});

test("Given 幂等回执 When 丢ACK重启重放或新值后重放 Then 保留旧回执但不覆盖当前资料", async () => {
  const { h, room, human } = await guestFixture({ objects: avatarOptions });
  const operation = randomUUID();
  const first = await edit(
    h,
    room,
    human,
    { nickname: "初值" },
    "one:a",
    operation,
  );
  expect(first.status).toBe(200);
  const afterFirst = await snapshot(h, room);
  expect((await edit(h, room, human, { nickname: "初值" })).status).toBe(200);
  expect(await snapshot(h, room)).toEqual(afterFirst);
  expect((await edit(h, room, human, { nickname: "新值" })).status).toBe(200);
  const latest = await snapshot(h, room);
  expect(
    (await edit(h, room, human, { nickname: "篡改" }, "one:a", operation)).data
      .error.code,
  ).toBe("OPERATION_CONFLICT");
  await h.close();
  const again = await harness(h.root, { objects: avatarOptions });
  expect(
    await edit(again, room, human, { nickname: "初值" }, "one:a", operation),
  ).toEqual(first);
  expect(await snapshot(again, room)).toEqual(latest);
  validateState(await stored(again));
});

test("Given 旧成功回执 When 目标移除、停用或群解散 Then 重放仍检查当前资格", async () => {
  const { h, room, bot, human } = await guestFixture({
    objects: avatarOptions,
  });
  const operation = randomUUID();
  expect(
    (await edit(h, room, bot, { nickname: "旧值" }, "one:a", operation)).status,
  ).toBe(200);
  expect(
    (
      await h.call(`/conversations/${room}/members`, "POST", {
        operationId: randomUUID(),
        actorId: bot,
        action: "remove",
      })
    ).status,
  ).toBe(200);
  expect(
    (await edit(h, room, bot, { nickname: "旧值" }, "one:a", operation)).status,
  ).toBe(403);
  expect(
    (
      await h.call(`/conversations/${room}/members`, "POST", {
        operationId: randomUUID(),
        actorId: bot,
        action: "invite",
      })
    ).status,
  ).toBe(200);
  expect(
    (await h.call(`/actors/${bot}`, "PATCH", { disabled: true })).status,
  ).toBe(200);
  expect(
    (await edit(h, room, bot, { nickname: "旧值" }, "one:a", operation)).status,
  ).toBe(403);
  const ownOperation = randomUUID();
  expect(
    (await edit(h, room, human, { nickname: "自己" }, "one:a", ownOperation))
      .status,
  ).toBe(200);
  expect(
    (
      await h.call(`/conversations/${room}/dissolve`, "POST", {
        operationId: randomUUID(),
        expectedRevision: (await snapshot(h, room)).room.revision,
      })
    ).status,
  ).toBe(200);
  expect(
    (await edit(h, room, human, { nickname: "自己" }, "one:a", ownOperation))
      .data.error.code,
  ).toBe("GROUP_DISSOLVED");
});

test("Given 非成员与一对一 When 发送群资料写入 Then 无入口且不建立隐藏成员", async () => {
  const h = await harness(undefined, { objects: avatarOptions });
  const { room, human } = await setup(h);
  expect(
    (await edit(h, room, human, { nickname: "不是群" })).status,
  ).toBeGreaterThanOrEqual(400);
  expect(
    (await edit(h, randomUUID(), human, { nickname: "不存在" })).status,
  ).toBe(404);
});

test("Given 无对象配置 When 查询能力与编辑 Then 昵称可用而头像能力不宣称", async () => {
  const { h, room, human } = await guestFixture();
  const me = (await h.call("/me")).data as unknown as {
    capabilities: Record<string, unknown>;
  };
  expect(me.capabilities.groupMemberAvatar).toBeUndefined();
  expect(me.capabilities.groupDiscussionParity).toBeUndefined();
  expect((await edit(h, room, human, { nickname: "可改" })).status).toBe(200);
  expect((await edit(h, room, human, { avatar: null })).data.error.code).toBe(
    "OBJECTS_UNAVAILABLE",
  );
});

test("Given 已密封且归属正确的公开对象 When 提交跨账户、未上传或已回收对象 Then 拒绝且旧引用不变", async () => {
  const { h, room, human, guest } = await guestFixture({
    objects: avatarOptions,
  });
  const own = await uploadAvatar(h),
    foreign = await uploadAvatar(h, "two:a");
  expect((await edit(h, room, human, { avatar: own })).status).toBe(200);
  expect(
    (await edit(h, room, human, { nickname: "不能部分写入", avatar: foreign }))
      .status,
  ).toBe(404);
  expect(
    (await edit(h, room, guest, { avatar: foreign }, "two:a")).status,
  ).toBe(200);
  const pending = await prepareAvatar(h);
  expect(
    (await edit(h, room, human, { avatar: pending.publicUrl })).status,
  ).toBeGreaterThanOrEqual(400);
  const orphan = await uploadAvatar(h);
  h.service.collectObjects();
  h.advance(3000);
  h.service.collectObjects();
  await expect
    .poll(async () => {
      h.service.collectObjects();
      return (await transfer(h, orphan, { method: "HEAD" })).status;
    })
    .toBe(404);
  expect((await edit(h, room, human, { avatar: orphan })).status).toBe(404);
  expect(await member(h, room, human)).toMatchObject({
    avatar: own,
    nickname: null,
  });
});

test("Given 群中多处头像引用 When 重启、移除与解散 Then 历史引用保护对象而最后重置后才回收", async () => {
  const { h, room, bot, human } = await guestFixture({
    objects: avatarOptions,
  });
  const avatar = await uploadAvatar(h);
  expect((await edit(h, room, bot, { avatar })).status).toBe(200);
  expect((await edit(h, room, human, { avatar })).status).toBe(200);
  expect((await edit(h, room, bot, { avatar: null })).status).toBe(200);
  h.advance(5000);
  h.service.collectObjects();
  expect((await transfer(h, avatar, { method: "HEAD" })).status).toBe(200);
  expect((await edit(h, room, human, { avatar: null })).status).toBe(200);
  h.service.collectObjects();
  h.advance(2001);
  h.service.collectObjects();
  expect((await transfer(h, avatar, { method: "HEAD" })).status).toBe(404);
  const historical = await uploadAvatar(h);
  expect((await edit(h, room, bot, { avatar: historical })).status).toBe(200);
  expect(
    (
      await h.call(`/conversations/${room}/members`, "POST", {
        operationId: randomUUID(),
        actorId: bot,
        action: "remove",
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await h.call(`/conversations/${room}/dissolve`, "POST", {
        operationId: randomUUID(),
        expectedRevision: (await snapshot(h, room)).room.revision,
      })
    ).status,
  ).toBe(200);
  await h.close();
  const again = await harness(h.root, {
    objects: { ...avatarOptions, publicBaseUrl: "https://new.objects.test" },
  });
  again.advance(10000);
  again.service.collectObjects();
  expect((await transfer(again, historical, { method: "HEAD" })).status).toBe(
    200,
  );
  validateState(await stored(again));
});

test("Given 运行中访客请求 When 修改名字与头像 Then 身份代次及来源快照保持且执行仍能完成", async () => {
  const { h, room, bot, guest } = await guestFixture({
    objects: avatarOptions,
  });
  await guestPost(h, room, bot);
  const claimed = await guestClaim(h, bot);
  const execution = claimed.data.execution as unknown as Execution;
  expect(execution).toBeTruthy();
  const before = await member(h, room, guest);
  const messages = Object.values((await stored(h)).owners)
    .flatMap((o) => o.rooms)
    .find((r) => r.id === room)!.messages;
  const avatar = await uploadAvatar(h, "two:a");
  expect(
    (await edit(h, room, guest, { nickname: "新群名", avatar }, "two:a"))
      .status,
  ).toBe(200);
  expect((await member(h, room, guest)).accessRevision).toBe(
    before.accessRevision,
  );
  expect(
    Object.values((await stored(h)).owners)
      .flatMap((o) => o.rooms)
      .find((r) => r.id === room)!.messages,
  ).toEqual(messages);
  expect((await guestFinish(h, execution, "heartbeat")).status).toBe(200);
  expect((await guestFinish(h, execution)).status).toBe(200);
});

test("Given 旧JSON与畸形群资料 When 冷恢复 Then 旧空覆盖兼容而损坏状态拒绝", async () => {
  const { h, room, human } = await guestFixture();
  expect((await edit(h, room, human, { nickname: "已有昵称" })).status).toBe(
    200,
  );
  await h.close();
  const state = await stored(h);
  const group = Object.values(state.owners)
    .flatMap((o) => o.rooms)
    .find((r) => r.id === room) as GroupRoom;
  for (const m of group.members)
    delete (m as unknown as Record<string, unknown>).groupAvatar;
  validateState(state);
  for (const value of [7, "", "javascript:x", "https://example.com/x.png"]) {
    const corrupt = structuredClone(state);
    const target = Object.values(corrupt.owners)
      .flatMap((o) => o.rooms)
      .find((r) => r.id === room) as GroupRoom;
    (target.members[0] as unknown as Record<string, unknown>).groupAvatar =
      value;
    expect(() => validateState(corrupt)).toThrow();
  }
  await writeFile(path.join(h.root, "state.json"), JSON.stringify(state));
  const again = await harness(h.root);
  expect(await member(again, room, human)).toMatchObject({
    nickname: "已有昵称",
    groupAvatar: null,
  });
});

test("Given 群头像操作 When 持久事件投递三条可见scope并回收旧对象 Then 重放仍返回原回执且不重发", async () => {
  const { h, room, human, guest } = await guestFixture({
    objects: avatarOptions,
  });
  const avatar = await uploadAvatar(h),
    operation = randomUUID();
  const before = (await snapshot(h, room)).cursor;
  const foreign = await h.call(
    `/changes?scope=actor:${guest}&after=0`,
    "GET",
    undefined,
    undefined,
    "two:a",
  );
  const foreignCursor = (foreign.data as unknown as { cursor: string }).cursor;
  const first = await edit(h, room, human, { avatar }, "one:a", operation);
  expect(first.status).toBe(200);
  const readChanges = async (scope: string, after: string, token = "one:a") => {
    const response = await h.call(
      `/changes?scope=${scope}&after=${after}`,
      "GET",
      undefined,
      undefined,
      token,
    );
    expect(response.status).toBe(200);
    return response.data as unknown as {
      cursor: string;
      changes: Array<{ type: string; entityId: string }>;
    };
  };
  expect((await readChanges(`conversation:${room}`, before)).changes).toEqual([
    expect.objectContaining({ type: "membership.changed", entityId: human }),
  ]);
  expect((await readChanges(`actor:${human}`, before)).changes).toHaveLength(1);
  expect(
    (await readChanges(`actor:${guest}`, foreignCursor, "two:a")).changes,
  ).toEqual([
    expect.objectContaining({ type: "conversation.changed", entityId: room }),
  ]);
  expect((await edit(h, room, human, { avatar: null })).status).toBe(200);
  h.service.collectObjects();
  h.advance(2001);
  h.service.collectObjects();
  expect((await transfer(h, avatar, { method: "HEAD" })).status).toBe(404);
  const reset = await snapshot(h, room);
  expect(await edit(h, room, human, { avatar }, "one:a", operation)).toEqual(
    first,
  );
  expect(await snapshot(h, room)).toEqual(reset);
  expect(
    (await readChanges(`conversation:${room}`, reset.cursor)).changes,
  ).toEqual([]);
});

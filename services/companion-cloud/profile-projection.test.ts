import { expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { harness } from "./testHarness.ts";
import { guestFixture } from "./guestTestHarness.ts";
import {
  avatarOptions,
  snapshot,
  uploadAvatar,
  type Harness,
} from "./memberProfileTestHarness.ts";
import type { CloudReadAccountProfile } from "../cloud-contract.ts";
interface Change {
  type: string;
  entityId: string;
  data: Record<string, unknown>;
}
async function changes(
  h: Harness,
  scope: string,
  after = "0",
  token = "one:a",
) {
  const r = await h.call(
    `/changes?scope=${scope}&after=${after}`,
    "GET",
    undefined,
    undefined,
    token,
  );
  expect(r.status).toBe(200);
  return r.data as unknown as { cursor: string; changes: Change[] };
}
const refresh = (h: Harness, token = "one:a") =>
  h.call("/profile/refresh", "POST", {}, undefined, token);
async function fixture() {
  const profiles = new Map<
    string,
    { displayName: string; avatarUrl: string | null }
  >([
    ["one", { displayName: "主人", avatarUrl: null }],
    ["two", { displayName: "访客", avatarUrl: null }],
  ]);
  let failure = false,
    mismatch = false;
  const read: CloudReadAccountProfile = async (p) => {
    if (failure) throw Error("合成正本不可用");
    return {
      ownerId: mismatch ? "other" : p.ownerId,
      region: p.region,
      ...profiles.get(p.ownerId)!,
    };
  };
  const f = await guestFixture({
    objects: avatarOptions,
    readAccountProfile: read,
  });
  return {
    ...f,
    profiles,
    read,
    fail: () => {
      failure = true;
    },
    mismatch: () => {
      mismatch = true;
    },
  };
}

test("同账号两台设备可读取 200 字符的 BOT 名称及更新", async () => {
  const h = await harness();
  const name = "测".repeat(200);
  const actor = await h.call("/actors", "POST", {
    operationId: "long-bot",
    kind: "bot",
    externalId: "long-bot",
    name,
  });
  expect(actor.status).toBe(200);
  const bot = actor.data.id;
  expect((await h.call(`/actors/${bot}`, "PATCH", { homeDeviceId: "a", expectedHomeDeviceId: null })).status)
    .toBe(200);
  expect((await h.call(`/actors/${bot}/profile`, "POST", {
    name: "更" + name.slice(1),
    avatar: null,
    avatarSource: null,
  })).status).toBe(200);
  expect((await h.call("/actors", "GET", undefined, undefined, "one:b")).data)
    .toContainEqual(expect.objectContaining({ id: bot, name: "更" + name.slice(1) }));
  const invalid = await h.call(`/actors/${bot}`, "PATCH", { name: name + "余" });
  expect(invalid.status).toBe(400);
});

test("Given 可信账户默认资料 When 刷新 Then 所有相关房间与当前群成员收到无敏感内容的投影通知", async () => {
  const f = await fixture(),
    { h, room, human, guest } = f;
  const before = await snapshot(h, room),
    foreign = (await changes(h, `actor:${guest}`, "0", "two:a")).cursor;
  const defaultAvatar = await uploadAvatar(h);
  f.profiles.set("one", { displayName: "新的主人", avatarUrl: defaultAvatar });
  expect((await refresh(h)).status).toBe(200);
  const roomEvents = (await changes(h, `conversation:${room}`, before.cursor))
    .changes;
  expect(roomEvents).toEqual([
    {
      type: "conversation.updated",
      entityId: room,
      seq: expect.any(String),
      scope: `conversation:${room}`,
      data: {},
    },
  ]);
  const own = (await changes(h, `actor:${human}`, before.cursor)).changes;
  expect(
    own.filter((e) => e.type === "conversation.updated").map((e) => e.entityId),
  ).toContain(room);
  expect(
    (await changes(h, `actor:${guest}`, foreign, "two:a")).changes,
  ).toEqual([
    expect.objectContaining({
      type: "conversation.changed",
      entityId: room,
      data: { conversationId: room },
    }),
  ]);
  const after = await snapshot(h, room, "two:a");
  expect(after.members.find((m) => m.id === human)).toMatchObject({
    name: "新的主人",
    avatar: defaultAvatar,
    defaultAvatarUrl: defaultAvatar,
  });
  expect(after.room).toMatchObject({
    revision: before.room.revision,
    updated_at: before.room.updated_at,
  });
});

test("Given 外部成员有自己的默认资料 When refresh发生在其账户 Then 宿主房间及其他成员同样收到更新", async () => {
  const f = await fixture(),
    { h, room, human, guest } = f;
  const before = await snapshot(h, room),
    own = (await changes(h, `actor:${guest}`, "0", "two:a")).cursor;
  f.profiles.set("two", {
    displayName: "新的访客",
    avatarUrl: await uploadAvatar(h, "two:a"),
  });
  expect((await refresh(h, "two:a")).status).toBe(200);
  expect(
    (await changes(h, `conversation:${room}`, before.cursor)).changes.some(
      (e) => e.type === "conversation.updated",
    ),
  ).toBe(true);
  expect(
    (await changes(h, `actor:${human}`, before.cursor)).changes.some(
      (e) => e.entityId === room,
    ),
  ).toBe(true);
  expect(
    (await changes(h, `actor:${guest}`, own, "two:a")).changes.filter(
      (e) => e.type === "actor.changed",
    ),
  ).toHaveLength(1);
  expect(
    (await snapshot(h, room)).members.find((m) => m.id === guest)?.name,
  ).toBe("新的访客");
});

test("Given 伙伴profile发布或旧PATCH When 名称头像变动 Then 默认投影同步但主力与来源元数据变化不冒充资料变动", async () => {
  const f = await fixture(),
    { h, room, bot } = f;
  let cursor = (await snapshot(h, room)).cursor;
  const payload = {
    name: "伙伴新版",
    avatar: await uploadAvatar(h),
    avatarSource: "a".repeat(64),
  };
  expect((await h.call(`/actors/${bot}/profile`, "POST", payload)).status).toBe(
    200,
  );
  expect(
    (await changes(h, `conversation:${room}`, cursor)).changes.map(
      (e) => e.type,
    ),
  ).toEqual(["conversation.updated"]);
  cursor = (await snapshot(h, room)).cursor;
  expect(
    (
      await h.call(`/actors/${bot}/profile`, "POST", {
        ...payload,
        avatarSource: "b".repeat(64),
      })
    ).status,
  ).toBe(200);
  expect((await changes(h, `conversation:${room}`, cursor)).changes).toEqual(
    [],
  );
  expect(
    (
      await h.call(`/actors/${bot}`, "PATCH", {
        name: "旧接口新名",
        avatar: null,
      })
    ).status,
  ).toBe(200);
  expect(
    (await changes(h, `conversation:${room}`, cursor)).changes.map(
      (e) => e.type,
    ),
  ).toEqual(["conversation.updated"]);
});

test("Given 群昵称和头像覆盖 When 默认资料更新 Then 覆盖不变、默认字段变动、身份代次及消息不变", async () => {
  const f = await fixture(),
    { h, room, human } = f;
  const avatar = await uploadAvatar(h);
  expect(
    (
      await h.call(`/conversations/${room}/nickname`, "POST", {
        operationId: randomUUID(),
        actorId: human,
        nickname: "群别名",
        avatar,
      })
    ).status,
  ).toBe(200);
  const before = await snapshot(h, room);
  f.profiles.set("one", {
    displayName: "默认新名",
    avatarUrl: await uploadAvatar(h),
  });
  expect((await refresh(h)).status).toBe(200);
  const after = await snapshot(h, room);
  expect(after.members.find((m) => m.id === human)).toMatchObject({
    name: "群别名",
    displayName: "默认新名",
    avatar,
    defaultAvatarUrl: f.profiles.get("one")!.avatarUrl,
    accessRevision: before.members.find((m) => m.id === human)!.accessRevision,
  });
  expect(
    (await changes(h, `conversation:${room}`, before.cursor)).changes.map(
      (e) => e.type,
    ),
  ).toEqual(["conversation.updated"]);
  expect(after.room.revision).toBe(before.room.revision);
});

test("Given 资料相同、正本失败或归属不符 When 再刷新 Then 不写房间事件且旧资料保持", async () => {
  const f = await fixture(),
    { h, room } = f;
  const before = await snapshot(h, room);
  expect((await refresh(h)).status).toBe(200);
  expect(
    (await changes(h, `conversation:${room}`, before.cursor)).changes,
  ).toEqual([]);
  f.mismatch();
  expect((await refresh(h)).status).toBe(403);
  f.fail();
  expect((await refresh(h)).status).toBe(503);
  expect(await snapshot(h, room)).toEqual(before);
});

test("Given 已离开或解散的群 When 默认资料刷新 Then 历史投影可更新但不向旧成员泄露群变化或恢复群", async () => {
  const f = await fixture(),
    { h, room, human, guest } = f;
  expect(
    (
      await h.call(
        `/conversations/${room}/members`,
        "POST",
        { operationId: randomUUID(), actorId: guest, action: "leave" },
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
  const before = await snapshot(h, room),
    guestCursor = (await changes(h, `actor:${guest}`, "0", "two:a")).cursor;
  f.profiles.set("one", { displayName: "离群后新名", avatarUrl: null });
  expect((await refresh(h)).status).toBe(200);
  expect(
    (await changes(h, `actor:${guest}`, guestCursor, "two:a")).changes,
  ).toEqual([]);
  expect(
    (await changes(h, `conversation:${room}`, before.cursor)).changes,
  ).toHaveLength(1);
  expect(
    (
      await h.call(`/conversations/${room}/dissolve`, "POST", {
        operationId: randomUUID(),
        expectedRevision: before.room.revision,
      })
    ).status,
  ).toBe(200);
  const dissolved = await snapshot(h, room);
  f.profiles.set("one", { displayName: "解散后的默认名", avatarUrl: null });
  expect((await refresh(h)).status).toBe(200);
  const after = await snapshot(h, room);
  expect(after.room).toMatchObject({
    ...dissolved.room,
    head: expect.any(String),
  });
  expect(after.members.find((m) => m.id === human)?.name).toBe(
    "解散后的默认名",
  );
  expect(
    (await changes(h, `conversation:${room}`, dissolved.cursor)).changes,
  ).toHaveLength(1);
});

test("Given 持久投影事件 When 服务冷恢复后同值刷新 Then 断线消费者可回放且不会重复产生变更", async () => {
  const f = await fixture(),
    { h, room, guest } = f;
  const before = (await changes(h, `actor:${guest}`, "0", "two:a")).cursor;
  f.profiles.set("one", { displayName: "冷恢复后的名字", avatarUrl: null });
  expect((await refresh(h)).status).toBe(200);
  const committed = await changes(h, `actor:${guest}`, before, "two:a");
  expect(committed.changes).toHaveLength(1);
  await h.close();
  const again = await harness(h.root, {
    objects: avatarOptions,
    readAccountProfile: f.read,
  });
  expect(await changes(again, `actor:${guest}`, before, "two:a")).toEqual(
    committed,
  );
  expect((await refresh(again)).status).toBe(200);
  expect(
    (await changes(again, `actor:${guest}`, committed.cursor, "two:a")).changes,
  ).toEqual([]);
  expect(
    (await snapshot(again, room)).members.find(
      (m) => m.name === "冷恢复后的名字",
    ),
  ).toBeTruthy();
});

test("Given 同账户多个无关房间 When 仅某伙伴默认资料变动 Then 只通知包含该伙伴的房间", async () => {
  const f = await fixture(),
    { h, room, bot } = f;
  const other = (
    await h.call("/conversations", "POST", {
      operationId: randomUUID(),
      kind: "group",
      name: "无关群",
      participants: [],
    })
  ).data.id;
  const before = await snapshot(h, room),
    otherBefore = await snapshot(h, other);
  expect(
    (await h.call(`/actors/${bot}`, "PATCH", { name: "只改此伙伴" })).status,
  ).toBe(200);
  expect(
    (await changes(h, `conversation:${room}`, before.cursor)).changes,
  ).toHaveLength(1);
  expect(
    (await changes(h, `conversation:${other}`, otherBefore.cursor)).changes,
  ).toEqual([]);
});

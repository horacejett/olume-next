import { expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { harness } from "./testHarness.ts";
import {
  guestFixture,
  guestPost,
  guestClaim,
  guestFinish,
} from "./guestTestHarness.ts";
import {
  validateState,
  type State,
  type GroupRoom,
  type Execution,
  type GroupPlan,
} from "./state.ts";
type H = Awaited<ReturnType<typeof harness>>;
const read = async (h: H) =>
  JSON.parse(await readFile(path.join(h.root, "state.json"), "utf8")) as State;
const roomOf = (s: State, id: string) =>
  Object.values(s.owners)
    .flatMap((o) => o.rooms)
    .find((r) => r.id === id) as GroupRoom;
const revision = async (h: H, id: string) => roomOf(await read(h), id).revision;
const dissolve = (
  h: H,
  id: string,
  expectedRevision: number,
  operationId = randomUUID(),
  actor?: string,
  token = "one:a",
) =>
  h.call(
    `/conversations/${id}/dissolve`,
    "POST",
    { operationId, expectedRevision },
    actor,
    token,
  );
const member = (
  h: H,
  id: string,
  actorId: string,
  action: string,
  token = "one:a",
  extra = {},
) =>
  h.call(
    `/conversations/${id}/members`,
    "POST",
    { operationId: randomUUID(), actorId, action, ...extra },
    undefined,
    token,
  );

test("Given 主人/访客/欢迎与Thread/延期任务 When owner解散 Then 同事务停止所有任务且历史成员与消息保留", async () => {
  const f = await guestFixture();
  await guestPost(f.h, f.room, f.bot);
  const claimOperation = randomUUID();
  const active = (await guestClaim(f.h, f.bot, claimOperation)).data
    .execution as unknown as Execution;
  expect(active.status).toBe("running");
  await guestPost(f.h, f.room, f.bot);
  const root = (await guestPost(f.h, f.room, f.bot, "one:a")).data.id;
  await guestPost(f.h, f.room, f.bot, "one:a", { threadRootId: root });
  await guestPost(f.h, f.room, f.bot, "one:a", { deferExecution: true });
  const before = roomOf(await read(f.h), f.room),
    op = randomUUID();
  const result = await dissolve(f.h, f.room, before.revision, op);
  expect(result.status).toBe(200);
  expect(result.data).toMatchObject({
    revision: before.revision + 1,
    dissolvedBy: f.human,
  });
  const after = roomOf(await read(f.h), f.room);
  expect(after).toMatchObject({
    archived: true,
    dissolved_at: expect.any(String),
  });
  expect(after.messages).toEqual(before.messages);
  expect(after.members).toEqual(before.members);
  expect(
    after.rounds.every((r) => r.cancelled && r.deferredUntil === undefined),
  ).toBe(true);
  expect(after.executions.every((e) => e.status === "cancelled")).toBe(true);
  expect(after.invitations?.every((i) => i.revokedAt !== null)).toBe(true);
  expect((await guestFinish(f.h, active, "heartbeat")).data.error.code).toBe(
    "GROUP_DISSOLVED",
  );
  expect((await guestFinish(f.h, active)).data.error.code).toBe(
    "GROUP_DISSOLVED",
  );
  expect((await guestClaim(f.h, f.bot, claimOperation)).data.error.code).toBe(
    "GROUP_DISSOLVED",
  );
  expect((await guestClaim(f.h, f.bot)).data.execution).toBeNull();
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
  ).toBe(200);
  expect(await dissolve(f.h, f.room, before.revision, op)).toEqual(result);
  await f.h.close();
  const restored = await harness(f.h.root);
  expect(await dissolve(restored, f.room, before.revision, op)).toEqual(result);
  restored.advance(180000);
  expect((await guestClaim(restored, f.bot)).data.execution).toBeNull();
  validateState(await read(restored));
});

test.each(["proposed", "running", "waiting"])(
  "Given %s分工 When 解散 Then 终止分工与执行并拒绝重启/交接",
  async (stage) => {
    const f = await guestFixture();
    const source = (
      await guestPost(f.h, f.room, f.bot, "one:a", { deferExecution: true })
    ).data.id;
    const created = await f.h.call(`/conversations/${f.room}/plans`, "POST", {
      operationId: randomUUID(),
      sourceMessageId: source,
      organizerId: f.bot,
      request: "合成分工",
      steps: [
        { botId: f.bot, task: "第一步" },
        { botId: f.bot, task: "第二步" },
      ],
    });
    expect(created.status).toBe(200);
    const plan = created.data as unknown as GroupPlan;
    if (stage !== "proposed") {
      expect(
        (
          await f.h.call(`/conversations/${f.room}/plans/${plan.id}`, "POST", {
            operationId: randomUUID(),
            expectedRevision: plan.revision,
            action: "start",
          })
        ).status,
      ).toBe(200);
      const e = (
        await f.h.call(
          "/executions/claim",
          "POST",
          {
            operationId: randomUUID(),
            executorId: "guest-worker",
            accessPolicyVersion: 1,
            planVersion: 1,
          },
          f.bot,
        )
      ).data.execution as unknown as Execution;
      expect(e.plan_id).toBe(plan.id);
      if (stage === "waiting")
        expect((await guestFinish(f.h, e)).status).toBe(200);
    }
    const before = roomOf(await read(f.h), f.room);
    expect(before.plans?.[0]?.status).toBe(stage);
    expect((await dissolve(f.h, f.room, before.revision)).status).toBe(200);
    const after = roomOf(await read(f.h), f.room);
    expect(after.plans?.[0]?.status).toBe("stopped");
    expect(
      after.executions.every((e) => !["queued", "running"].includes(e.status)),
    ).toBe(true);
    expect(
      (
        await f.h.call(`/conversations/${f.room}/plans/${plan.id}`, "POST", {
          operationId: randomUUID(),
          expectedRevision: after.plans![0]!.revision,
          action: "continue",
        })
      ).data.error.code,
    ).toBe("GROUP_DISSOLVED");
    validateState(await read(f.h));
  },
);

test("Given 错误角色/旧revision/非法字段/直接房间 When 解散 Then 无副作用且能力只声明已实现终态", async () => {
  const f = await guestFixture(),
    v = await revision(f.h, f.room);
  for (const actor of [undefined, f.bot]) {
    const rejected = await dissolve(
      f.h,
      f.room,
      v,
      randomUUID(),
      actor,
      actor ? "one:a" : "two:a",
    );
    expect(rejected.data.error.code).toBe("OWNER_REQUIRED");
  }
  expect(
    (await member(f.h, f.room, f.guest, "role", "one:a", { role: "admin" }))
      .status,
  ).toBe(200);
  expect(
    (
      await dissolve(
        f.h,
        f.room,
        await revision(f.h, f.room),
        randomUUID(),
        undefined,
        "two:a",
      )
    ).data.error.code,
  ).toBe("OWNER_REQUIRED");
  const before = await read(f.h);
  expect((await dissolve(f.h, f.room, v)).data.error.code).toBe(
    "REVISION_CONFLICT",
  );
  for (const bad of [
    { expectedRevision: 0 },
    { expectedRevision: "1" },
    { dissolvedBy: f.guest },
    { dissolvedAt: "fake" },
  ])
    expect(
      (
        await f.h.call(`/conversations/${f.room}/dissolve`, "POST", {
          operationId: randomUUID(),
          expectedRevision: await revision(f.h, f.room),
          ...bad,
        })
      ).status,
    ).toBe(400);
  const direct = Object.values(before.owners)
    .flatMap((o) => o.rooms)
    .find((r) => r.kind === "direct")!;
  expect((await dissolve(f.h, direct.id, 1)).status).toBeGreaterThanOrEqual(
    400,
  );
  expect(await read(f.h)).toEqual(before);
  const me = (await f.h.call("/me")).data as unknown as {
    capabilities: Record<string, unknown>;
  };
  expect(me.capabilities.groupLifecycleVersion).toBe(1);
  expect(me.capabilities.groupDiscussionParity).toBeUndefined();
});

test("Given 已离群且已发布邀请 When 解散后隐藏/读历史/重放邀请 Then 本人隐藏仍可用而离群者不能恢复", async () => {
  const f = await guestFixture();
  expect((await member(f.h, f.room, f.guest, "leave", "two:a")).status).toBe(
    200,
  );
  expect(
    (await dissolve(f.h, f.room, await revision(f.h, f.room))).status,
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
  expect(
    (
      await f.h.call(
        `/conversations/${f.room}/list-state`,
        "POST",
        { operationId: randomUUID(), hidden: true, expectedRevision: 0 },
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
  for (const route of ["preview", "accept"])
    expect(
      (
        await f.h.call(
          `/invite-links/${route}`,
          "POST",
          { operationId: randomUUID(), token: f.token },
          undefined,
          "two:a",
        )
      ).status,
    ).toBeGreaterThanOrEqual(400);
  expect(
    (
      await f.h.call(`/conversations/${f.room}/invite-links`, "POST", {
        operationId: randomUUID(),
      })
    ).status,
  ).toBeGreaterThanOrEqual(400);
});

test("Given 解散终态 When 修改/取消归档/发言/反应/续轮/成员/授权 Then 拒绝且本人已读与隐藏仍可写", async () => {
  const f = await guestFixture();
  const message = (await guestPost(f.h, f.room, f.bot, "one:a")).data.id;
  expect(
    (await dissolve(f.h, f.room, await revision(f.h, f.room))).status,
  ).toBe(200);
  const before = roomOf(await read(f.h), f.room);
  const writes: Array<[string, string, Record<string, unknown>]> = [
    ["", "PATCH", { expectedRevision: before.revision, archived: false }],
    ["", "PATCH", { expectedRevision: before.revision, name: "不应改名" }],
    ["/messages", "POST", { content: [{ type: "text", text: "不可再发送" }] }],
    [`/messages/${message}/reactions`, "POST", { emoji: "👍", present: true }],
    [`/messages/${message}/continue`, "POST", {}],
    ["/members", "POST", { actorId: f.guest, action: "leave" }],
    [
      "/bot-access",
      "POST",
      { actorId: f.bot, access: "none", expectedRevision: 1 },
    ],
  ];
  for (const [route, method, body] of writes)
    expect(
      (
        await f.h.call(`/conversations/${f.room}${route}`, method, {
          operationId: randomUUID(),
          ...body,
        })
      ).data.error.code,
    ).toBe("GROUP_DISSOLVED");
  expect(roomOf(await read(f.h), f.room)).toEqual(before);
  expect(
    (
      await f.h.call(`/conversations/${f.room}/read`, "POST", {
        operationId: randomUUID(),
        readSeq: before.messages.at(-1)!.seq,
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await f.h.call(`/conversations/${f.room}/list-state`, "POST", {
        operationId: randomUUID(),
        hidden: true,
        expectedRevision: 0,
      })
    ).status,
  ).toBe(200);
});

test("Given 外部成员仅订阅本人actor When 解散 Then 收到原消费者识别的conversation.updated终态事件", async () => {
  const f = await guestFixture();
  expect(
    (await dissolve(f.h, f.room, await revision(f.h, f.room))).status,
  ).toBe(200);
  for (const [scope, token] of [
    [`actor:${f.human}`, "one:a"],
    [`actor:${f.guest}`, "two:a"],
    [`conversation:${f.room}`, "two:a"],
  ]) {
    const response = await f.h.call(
      `/changes?scope=${scope}&after=0`,
      "GET",
      undefined,
      undefined,
      token,
    );
    const changes = (
      response.data as unknown as {
        changes: Array<{ type: string; entityId: string; data: unknown }>;
      }
    ).changes;
    expect(changes.filter((c) => c.type === "conversation.updated")).toEqual([
      expect.objectContaining({
        entityId: f.room,
        data: expect.objectContaining({
          dissolvedAt: expect.any(String),
          dissolvedBy: f.human,
        }),
      }),
    ]);
  }
});

test("Given 持久终态 When 复活任务/邀请/归档或破坏解散身份 Then 校验拒绝", async () => {
  const f = await guestFixture();
  await guestPost(f.h, f.room, f.bot);
  expect(
    (await dissolve(f.h, f.room, await revision(f.h, f.room))).status,
  ).toBe(200);
  const saved = await read(f.h);
  validateState(saved);
  for (const mutate of [
    (r: GroupRoom) => {
      r.archived = false;
    },
    (r: GroupRoom) => {
      r.dissolved_at = "invalid";
    },
    (r: GroupRoom) => {
      Object.assign(r, { dissolved_by: f.bot });
    },
    (r: GroupRoom) => {
      r.executions[0]!.status = "queued";
    },
    (r: GroupRoom) => {
      r.rounds[0]!.cancelled = false;
    },
    (r: GroupRoom) => {
      r.invitations![0]!.revokedAt = null;
    },
  ]) {
    const changed = structuredClone(saved);
    mutate(roomOf(changed, f.room));
    expect(() => validateState(changed)).toThrow("INVALID_STORE");
  }
});

test("Given 解散前已完成回复 When 重放完成回执 Then 已有历史不变但旧执行回执不可继续交付", async () => {
  const f = await guestFixture();
  await guestPost(f.h, f.room, f.bot);
  const e = (await guestClaim(f.h, f.bot)).data
    .execution as unknown as Execution;
  const body = {
    operationId: randomUUID(),
    executorId: "guest-worker",
    epoch: e.epoch,
    action: "complete",
    content: [{ type: "text", text: "已提交结果" }],
  };
  const route = `/conversations/${f.room}/executions/${e.id}`;
  expect((await f.h.call(route, "POST", body, f.bot)).status).toBe(200);
  const before = roomOf(await read(f.h), f.room).messages;
  expect(
    (await dissolve(f.h, f.room, await revision(f.h, f.room))).status,
  ).toBe(200);
  expect((await f.h.call(route, "POST", body, f.bot)).data.error.code).toBe(
    "GROUP_DISSOLVED",
  );
  expect(roomOf(await read(f.h), f.room).messages).toEqual(before);
});

test("Given 已发布附件及未完成上传 When 解散 Then 历史下载保留而prepare/旧PUT/seal均拒绝", async () => {
  const f = await guestFixture({
    objects: {
      publicBaseUrl: "https://synthetic.invalid",
      ownerBytes: 10000,
      totalBytes: 20000,
    },
  });
  interface File {
    id: string;
    uploadUrl: string;
  }
  const prepare = async () => {
    const result = await f.h.call(`/conversations/${f.room}/media`, "POST", {
      operationId: randomUUID(),
      name: "合成.txt",
      type: "text/plain",
      size: 5,
    });
    expect(result.status).toBe(200);
    return result.data as unknown as File;
  };
  const transfer = (url: string, init?: RequestInit) => {
    const u = new URL(url);
    return fetch(f.h.url + u.pathname + u.search, init);
  };
  const published = await prepare(),
    partial = await prepare(),
    queued = await prepare();
  const put = {
    method: "PUT",
    headers: { "Content-Type": "text/plain" },
    body: "hello",
  };
  for (const file of [published, partial])
    expect((await transfer(file.uploadUrl, put)).status).toBe(200);
  expect(
    (
      await f.h.call(
        `/conversations/${f.room}/media/${published.id}/complete`,
        "POST",
        { operationId: randomUUID() },
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await guestPost(f.h, f.room, f.bot, "one:a", {
        content: [{ type: "media", mediaId: published.id }],
      })
    ).status,
  ).toBe(200);
  const meta = await f.h.call(
    `/conversations/${f.room}/media/${published.id}`,
    "GET",
    undefined,
    undefined,
    "two:a",
  );
  expect(meta.status).toBe(200);
  expect(
    (await dissolve(f.h, f.room, await revision(f.h, f.room))).status,
  ).toBe(200);
  expect(
    await (
      await transfer((meta.data as unknown as { url: string }).url)
    ).text(),
  ).toBe("hello");
  expect((await transfer(queued.uploadUrl, put)).status).toBe(409);
  expect(
    (
      await f.h.call(
        `/conversations/${f.room}/media/${partial.id}/complete`,
        "POST",
        { operationId: randomUUID() },
      )
    ).data.error.code,
  ).toBe("GROUP_DISSOLVED");
  expect(
    (
      await f.h.call(`/conversations/${f.room}/media`, "POST", {
        operationId: randomUUID(),
        name: "新文件",
        type: "text/plain",
        size: 5,
      })
    ).data.error.code,
  ).toBe("GROUP_DISSOLVED");
});

test("解散并隐藏仅影响当前群主的个人列表，版本冲突、错误参数或非群主请求不应提前隐藏", async () => {
  const { h, room, guest } = await guestFixture();
  const route = `/conversations/${room}`;
  await h.call(route + "/transfer", "POST", { operationId: randomUUID(), actorId: guest });
  const expectedRevision = await revision(h, room);
  const body = { operationId: randomUUID(), expectedRevision, hideFromList: true };
  const post = (input: unknown) => h.call(route + "/dissolve", "POST", input, undefined, "two:a");
  const list = (token: string) => h.call("/conversation-list-state", "GET", undefined, undefined, token);
  expect((await h.call(route + "/dissolve", "POST", body)).status).toBe(403);
  expect((await post({ ...body, hideFromList: "true" })).status).toBe(400);
  expect((await post({ ...body, expectedRevision: expectedRevision + 1 })).status).toBe(409);
  expect((await list("two:a")).data).toEqual([]);
  expect(await revision(h, room)).toBe(expectedRevision);
  const listState = { conversationId: room, hidden: true, revision: 1 };
  const result = await post(body);
  expect(result).toMatchObject({ status: 200, data: { dissolvedBy: guest, listState } });
  expect(await post(body)).toEqual(result);
  expect((await list("one:a")).data).toEqual([]);
  expect((await list("two:a")).data).toEqual([listState]);
  const events = await h.call(`/changes?scope=conversation:${room}&after=0`);
  expect(events.status).toBe(200);
  expect(JSON.stringify(events.data)).not.toContain("listState");
  const unhide = { operationId: randomUUID(), hidden: false, expectedRevision: 1 };
  expect((await h.call(route + "/list-state", "POST", unhide, undefined, "two:a")).status).toBe(200);
  expect(await post(body)).toEqual(result);
  expect((await list("two:a")).data).toEqual([{ ...listState, hidden: false, revision: 2 }]);
  validateState(await read(h));
});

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
} from "./state.ts";
import { avatarOptions, uploadAvatar } from "./memberProfileTestHarness.ts";
type H = Awaited<ReturnType<typeof harness>>;
const read = async (h: H) =>
  JSON.parse(await readFile(path.join(h.root, "state.json"), "utf8")) as State;
const group = (s: State, id: string) =>
  Object.values(s.owners)
    .flatMap((o) => o.rooms)
    .find((r) => r.id === id) as GroupRoom;
const transfer = (
  h: H,
  room: string,
  actorId: string,
  token = "one:a",
  operationId = randomUUID(),
  acting?: string,
) =>
  h.call(
    `/conversations/${room}/transfer`,
    "POST",
    { operationId, actorId },
    acting,
    token,
  );
const change = (
  h: H,
  room: string,
  actorId: string,
  action: string,
  token = "one:a",
  extra: Record<string, unknown> = {},
) =>
  h.call(
    `/conversations/${room}/members`,
    "POST",
    { operationId: randomUUID(), actorId, action, ...extra },
    undefined,
    token,
  );
const current = async (h: H, room: string) => group(await read(h), room);
const patch = (h: H, room: string, revision: number, token = "one:a") =>
  h.call(
    `/conversations/${room}`,
    "PATCH",
    {
      operationId: randomUUID(),
      expectedRevision: revision,
      name: "交接后的群",
    },
    undefined,
    token,
  );

test("Given 两个当前真人 When owner转让 Then 唯一群主改变、旧主降权但伙伴所有权不转移", async () => {
  const f = await guestFixture(),
    { h, room, human, bot, guest } = f;
  const before = await current(h, room),
    operation = randomUUID();
  const result = await transfer(h, room, guest, "one:a", operation);
  expect(result.status).toBe(200);
  const after = await current(h, room);
  expect(after.revision).toBe(before.revision + 1);
  expect(
    after.members.filter((m) => m.role === "owner").map((m) => m.actorId),
  ).toEqual([guest]);
  expect(after.members.find((m) => m.actorId === human)).toMatchObject({
    role: "member",
    accessRevision:
      before.members.find((m) => m.actorId === human)!.accessRevision + 1,
  });
  expect(after.members.find((m) => m.actorId === guest)!.accessRevision).toBe(
    before.members.find((m) => m.actorId === guest)!.accessRevision + 1,
  );
  expect((await patch(h, room, after.revision)).status).toBe(403);
  expect((await patch(h, room, after.revision, "two:a")).status).toBe(200);
  const edited = await current(h, room);
  expect(await transfer(h, room, guest, "one:a", operation)).toEqual(result);
  expect(await current(h, room)).toEqual(edited);
  expect((await transfer(h, room, guest)).data.error.code).toBe(
    "OWNER_REQUIRED",
  );
  expect(
    (
      await h.call(
        `/conversations/${room}/bot-access`,
        "POST",
        {
          operationId: randomUUID(),
          actorId: bot,
          access: "tools",
          expectedRevision: 1,
        },
        undefined,
        "two:a",
      )
    ).data.error.code,
  ).toBe("OWNER_REQUIRED");
  validateState(await read(h));
});

test("Given 管理员、伙伴、离群或非法目标 When 转让 Then 当前角色与严格真人成员合同阻止写入", async () => {
  const { h, room, human, bot, guest } = await guestFixture();
  expect((await transfer(h, room, bot)).data.error.code).toBe(
    "HUMAN_OWNER_REQUIRED",
  );
  expect((await transfer(h, room, randomUUID())).status).toBe(404);
  expect((await transfer(h, room, human)).status).toBe(400);
  expect(
    (await change(h, room, guest, "role", "one:a", { role: "admin" })).status,
  ).toBe(200);
  expect((await transfer(h, room, human, "two:a")).data.error.code).toBe(
    "OWNER_REQUIRED",
  );
  expect(
    (await transfer(h, room, guest, "one:a", randomUUID(), bot)).data.error
      .code,
  ).toBe("OWNER_REQUIRED");
  const before = await current(h, room);
  expect(
    (
      await h.call(`/conversations/${room}/transfer`, "POST", {
        operationId: randomUUID(),
        actorId: guest,
        role: "owner",
      })
    ).status,
  ).toBe(400);
  expect(await current(h, room)).toEqual(before);
  expect((await change(h, room, guest, "leave", "two:a")).status).toBe(200);
  expect((await transfer(h, room, guest)).status).toBe(404);
  expect((await transfer(h, room, guest, "global:a")).status).toBe(403);
});

test("Given 接收者账户正本已停用或不可查 When 转让 Then 不把仍在成员表的人当有效继任者", async () => {
  let active = true,
    failed = false;
  const { h, room, guest } = await guestFixture({
    readAccountAuthorization: (ref) => {
      if (failed) throw Error("合成故障");
      return { active: ref.ownerId === "two" ? active : true, generation: 1 };
    },
  });
  const before = await current(h, room);
  active = false;
  expect((await transfer(h, room, guest)).status).toBe(403);
  failed = true;
  expect((await transfer(h, room, guest)).status).toBe(503);
  expect(await current(h, room)).toEqual(before);
});

test("Given 转让成功的回执 When 竞争请求、改载荷或会话撤销 Then 只发生一次角色变化且不绕过身份", async () => {
  const { h, room, human, guest } = await guestFixture();
  const operation = randomUUID(),
    before = await current(h, room);
  const results = await Promise.all([
    transfer(h, room, guest, "one:a", operation),
    transfer(h, room, guest, "one:a", operation),
  ]);
  expect(results[0]).toEqual(results[1]);
  expect(results[0]!.status).toBe(200);
  expect((await current(h, room)).revision).toBe(before.revision + 1);
  expect(
    (await transfer(h, room, human, "one:a", operation)).status,
  ).toBeGreaterThanOrEqual(400);
  h.revoked.add("one:a");
  expect((await transfer(h, room, guest, "one:a", operation)).status).toBe(401);
});

test("Given 旧主链接与新主链接 When 交接后旧主离开并再次加入 Then 旧发行资格失效、宿主重入不误作访客", async () => {
  const { h, room, human, guest, token } = await guestFixture({
    invitations: { lifetimeMs: null },
  });
  expect((await transfer(h, room, guest)).status).toBe(200);
  expect(
    (await h.call("/invite-links/preview", "POST", { token })).status,
  ).toBe(409);
  const invite = await h.call(
    `/conversations/${room}/invite-links`,
    "POST",
    { operationId: randomUUID() },
    undefined,
    "two:a",
  );
  expect(invite.status).toBe(200);
  const newToken = (invite.data as unknown as { token: string }).token;
  expect((await change(h, room, human, "leave")).status).toBe(200);
  expect(
    (await h.call("/invite-links/preview", "POST", { token: newToken })).status,
  ).toBe(200);
  expect(
    (
      await h.call("/invite-links/accept", "POST", {
        operationId: randomUUID(),
        token: newToken,
      })
    ).status,
  ).toBe(200);
  expect(
    (await current(h, room)).members.find((m) => m.actorId === human),
  ).toMatchObject({ state: "joined", role: "member" });
  validateState(await read(h));
});

test("Given 原数据宿主已离群 When 新主继续管理与解散 Then 宿主和其伙伴被撤权且不再接收群事件，冷恢复保持新主", async () => {
  const { h, room, human, guest, bot } = await guestFixture({
    objects: avatarOptions,
  });
  const avatar = await uploadAvatar(h);
  expect(
    (
      await h.call(`/conversations/${room}/nickname`, "POST", {
        operationId: randomUUID(),
        actorId: bot,
        avatar,
      })
    ).status,
  ).toBe(200);
  const operation = randomUUID();
  expect((await transfer(h, room, guest, "one:a", operation)).status).toBe(200);
  expect((await change(h, room, human, "leave")).status).toBe(200);
  const left = await current(h, room);
  expect(left.members.find((m) => m.actorId === bot)).toMatchObject({
    state: "left",
    groupAvatar: avatar,
  });
  expect((await h.call(`/conversations/${room}/snapshot`)).status).toBe(403);
  expect(
    (await h.call(`/conversations/${room}/snapshot`, "GET", undefined, bot))
      .status,
  ).toBe(403);
  expect((await transfer(h, room, guest, "one:a", operation)).status).toBe(403);
  const own = await h.call(`/changes?scope=actor:${human}&after=0`);
  const cursor = (own.data as unknown as { cursor: string }).cursor;
  expect((await patch(h, room, left.revision, "two:a")).status).toBe(200);
  expect(
    (await h.call(`/changes?scope=actor:${human}&after=${cursor}`)).data,
  ).toMatchObject({ changes: [] });
  const v = (await current(h, room)).revision;
  expect(
    (
      await h.call(
        `/conversations/${room}/dissolve`,
        "POST",
        { operationId: randomUUID(), expectedRevision: v },
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
  await h.close();
  const again = await harness(h.root, { objects: avatarOptions });
  validateState(await read(again));
  expect((await current(again, room)).dissolved_by).toBe(guest);
  expect(
    (
      await again.call(
        `/conversations/${room}/snapshot`,
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
  expect((await again.call(`/conversations/${room}/snapshot`)).status).toBe(
    403,
  );
});

test.each(["one:a", "two:a"])(
  "Given %s发起的运行任务 When 群主角色交接 Then 伙伴所有权不变而旧访客资格停止",
  async (requester) => {
    const { h, room, bot, guest } = await guestFixture();
    await guestPost(h, room, bot, requester);
    const execution = (await guestClaim(h, bot)).data
      .execution as unknown as Execution;
    expect(execution.status).toBe("running");
    expect((await transfer(h, room, guest)).status).toBe(200);
    expect((await guestFinish(h, execution, "heartbeat")).status).toBe(
      requester === "one:a" ? 200 : 409,
    );
    if (requester === "one:a")
      expect((await guestFinish(h, execution)).status).toBe(200);
    else
      expect(
        (await current(h, room)).executions.find((e) => e.id === execution.id)
          ?.status,
      ).toBe("cancelled");
  },
);

test("Given 持久转让状态 When 冷恢复与损坏唯一owner Then 正常数据保留身份而坏数据拒绝", async () => {
  const { h, room, human, guest, bot } = await guestFixture();
  expect((await transfer(h, room, guest)).status).toBe(200);
  const state = await read(h);
  validateState(state);
  for (const mode of ["none", "two", "bot"]) {
    const corrupt = structuredClone(state),
      r = group(corrupt, room);
    if (mode === "none")
      r.members.find((m) => m.actorId === guest)!.role = "member";
    if (mode === "two")
      r.members.find((m) => m.actorId === human)!.role = "owner";
    if (mode === "bot") {
      r.members.find((m) => m.actorId === guest)!.role = "member";
      r.members.find((m) => m.actorId === bot)!.role = "owner";
    }
    expect(() => validateState(corrupt)).toThrow();
  }
  await h.close();
  const again = await harness(h.root);
  expect(
    (await current(again, room)).members.find((m) => m.actorId === guest)?.role,
  ).toBe("owner");
});

test.each(["leave", "remove", "ban"])(
  "Given 主人仍有伙伴与延后任务 When 转让后%s Then 从属伙伴退出、邀请和所有延后执行撤销",
  async (action) => {
    const { h, room, human, guest, bot } = await guestFixture({
      invitations: { lifetimeMs: null },
    });
    await guestPost(h, room, bot, "one:a", { deferExecution: true });
    expect((await transfer(h, room, guest)).status).toBe(200);
    expect(
      (
        await change(
          h,
          room,
          human,
          action,
          action === "leave" ? "one:a" : "two:a",
        )
      ).status,
    ).toBe(200);
    const state = await current(h, room);
    expect(state.members.find((m) => m.actorId === human)?.state).toBe(
      action === "leave" ? "left" : action === "remove" ? "removed" : "banned",
    );
    expect(state.members.find((m) => m.actorId === bot)?.state).toBe("left");
    expect(state.rounds.every((r) => r.cancelled && !r.deferredUntil)).toBe(
      true,
    );
    expect(
      state.executions.every((e) => !["running", "queued"].includes(e.status)),
    ).toBe(true);
    expect((await change(h, room, bot, "invite")).status).toBe(403);
    validateState(await read(h));
  },
);

test.each(["proposed", "running", "waiting"])(
  "Given %s分工 When 转让后原主人离群 Then 分工及旧执行停止且不能借重入恢复",
  async (stage) => {
    const { h, room, human, guest, bot } = await guestFixture();
    const source = (
      await guestPost(h, room, bot, "one:a", { deferExecution: true })
    ).data.id;
    const created = await h.call(`/conversations/${room}/plans`, "POST", {
      operationId: randomUUID(),
      sourceMessageId: source,
      organizerId: bot,
      request: "交接期间分工",
      steps: [
        { botId: bot, task: "第一步" },
        { botId: bot, task: "第二步" },
      ],
    });
    expect(created.status).toBe(200);
    const planId = created.data.id;
    if (stage !== "proposed") {
      expect(
        (
          await h.call(`/conversations/${room}/plans/${planId}`, "POST", {
            operationId: randomUUID(),
            action: "start",
            expectedRevision: created.data.revision,
          })
        ).status,
      ).toBe(200);
      if (stage === "waiting") {
        const claimed = await h.call(
          "/executions/claim",
          "POST",
          {
            operationId: randomUUID(),
            executorId: "guest-worker",
            accessPolicyVersion: 1,
            planVersion: 1,
          },
          bot,
        );
        expect(
          (
            await guestFinish(
              h,
              claimed.data.execution as unknown as Execution,
              "complete",
              { content: [{ type: "text", text: "已完成第一步" }] },
            )
          ).status,
        ).toBe(200);
      }
    }
    expect((await transfer(h, room, guest)).status).toBe(200);
    expect((await change(h, room, human, "leave")).status).toBe(200);
    const after = await current(h, room);
    expect(after.plans!.find((p) => p.id === planId)?.status).toBe("stopped");
    expect(
      after.executions.every((e) => !["running", "queued"].includes(e.status)),
    ).toBe(true);
    validateState(await read(h));
  },
);

test.each(["stop", "dismiss"])(
  "Given 新群主不是伙伴主人 When 对共享分工%s Then 可终止但不能修改他人伙伴授权",
  async (action) => {
    const { h, room, guest, bot } = await guestFixture();
    const source = (
      await guestPost(h, room, bot, "one:a", { deferExecution: true })
    ).data.id;
    const created = await h.call(`/conversations/${room}/plans`, "POST", {
      operationId: randomUUID(),
      sourceMessageId: source,
      organizerId: bot,
      request: "共享分工",
      steps: [{ botId: bot, task: "第一步" }],
    });
    expect((await transfer(h, room, guest)).status).toBe(200);
    const endpoint = `/conversations/${room}/plans/${created.data.id}`;
    expect(
      (
        await h.call(
          `/conversations/${room}/bot-access`,
          "POST",
          {
            operationId: randomUUID(),
            actorId: bot,
            access: "tools",
            expectedRevision: 1,
          },
          undefined,
          "two:a",
        )
      ).data.error.code,
    ).toBe("OWNER_REQUIRED");
    expect(
      (
        await h.call(
          endpoint,
          "POST",
          {
            operationId: randomUUID(),
            action,
            expectedRevision: created.data.revision,
          },
          undefined,
          "two:a",
        )
      ).status,
    ).toBe(200);
  },
);

test("Given 转让已经再交回 When 重放首次回执 Then 历史成功不覆盖当前群主", async () => {
  const { h, room, human, guest } = await guestFixture(),
    operation = randomUUID();
  const first = await transfer(h, room, guest, "one:a", operation);
  expect(first.status).toBe(200);
  expect((await transfer(h, room, human, "two:a")).status).toBe(200);
  const latest = await current(h, room);
  expect(await transfer(h, room, guest, "one:a", operation)).toEqual(first);
  expect(await current(h, room)).toEqual(latest);
  expect(latest.members.find((m) => m.role === "owner")?.actorId).toBe(human);
});

test("Given 伙伴已有独立admin角色 When 其主人转让 Then 保留admin但不得代演取得owner权限", async () => {
  const { h, room, human, guest, bot } = await guestFixture();
  expect(
    (await change(h, room, bot, "role", "one:a", { role: "admin" })).status,
  ).toBe(200);
  expect((await transfer(h, room, guest)).status).toBe(200);
  expect(
    (await current(h, room)).members.find((m) => m.actorId === bot)?.role,
  ).toBe("admin");
  expect(
    (await transfer(h, room, human, "one:a", randomUUID(), bot)).data.error
      .code,
  ).toBe("OWNER_REQUIRED");
});

test("Given 旧主附件和下载票据 When 转让并离群 Then 新主能读已发布字节而原所有者票据失效", async () => {
  const { h, room, human, guest, bot } = await guestFixture({
    objects: avatarOptions,
  });
  const prepared = await h.call(`/conversations/${room}/media`, "POST", {
    operationId: randomUUID(),
    name: "交接.txt",
    type: "text/plain",
    size: 5,
  });
  expect(prepared.status).toBe(200);
  const file = prepared.data as unknown as { id: string; uploadUrl: string };
  const fetchObject = (url: string, init?: RequestInit) => {
    const u = new URL(url);
    return fetch(h.url + u.pathname + u.search, init);
  };
  expect(
    (
      await fetchObject(file.uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "text/plain" },
        body: "hello",
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await h.call(`/conversations/${room}/media/${file.id}/complete`, "POST", {
        operationId: randomUUID(),
      })
    ).status,
  ).toBe(200);
  await guestPost(h, room, bot, "one:a", {
    content: [{ type: "media", mediaId: file.id }],
  });
  const old = (await h.call(`/conversations/${room}/media/${file.id}`))
    .data as unknown as { url: string };
  expect((await transfer(h, room, guest)).status).toBe(200);
  expect((await change(h, room, human, "leave")).status).toBe(200);
  expect((await fetchObject(old.url)).status).toBe(403);
  const next = await h.call(
    `/conversations/${room}/media/${file.id}`,
    "GET",
    undefined,
    undefined,
    "two:a",
  );
  expect(next.status).toBe(200);
  expect(
    await (
      await fetchObject((next.data as unknown as { url: string }).url)
    ).text(),
  ).toBe("hello");
});

test("转让并退群同一次提交撤销原群主和关联 BOT 权限，竞争和重启重放只返回原回执", async () => {
  const { h, room, human, guest, bot, token } = await guestFixture();
  await guestPost(h, room, bot);
  const before = await current(h, room);
  const route = `/conversations/${room}/members`;
  const body = { operationId: randomUUID(), actorId: human, action: "leave", transferOwnerTo: guest };
  const [first, second] = await Promise.all([h.call(route, "POST", body), h.call(route, "POST", body)]);
  expect(first).toEqual({ status: 200, data: { revision: before.revision + 2 } });
  expect(second).toEqual(first);
  const after = await current(h, room);
  expect(after.members.filter((m) => m.state === "joined")).toMatchObject([{ actorId: guest, role: "owner" }]);
  for (const actorId of [human, bot])
    expect(after.members.find((m) => m.actorId === actorId)).toMatchObject({ state: "left" });
  expect((await guestClaim(h, bot)).data.execution).toBeNull();
  expect((await h.call("/invite-links/preview", "POST", { token })).status).toBe(409);
  expect((await patch(h, room, after.revision)).status).toBe(403);
  expect((await patch(h, room, after.revision, "two:a")).status).toBe(200);
  await h.close();
  const resumed = await harness(h.root);
  expect(await resumed.call(route, "POST", body)).toEqual(first);
  const conflict = await resumed.call(route, "POST", { ...body, transferOwnerTo: human });
  expect(conflict.data.error.code).toBe("OPERATION_CONFLICT");
  expect((await current(resumed, room)).revision).toBe(after.revision + 1);
  resumed.revoked.add("one:a");
  expect((await resumed.call(route, "POST", body)).status).toBe(401);
  validateState(await read(resumed));
});

test("转让并退群拒绝代退、错误目标和已停用用户，不可部分变更群角色", async () => {
  let active = true;
  const { h, room, human, guest, bot } = await guestFixture({
    readAccountAuthorization: ({ ownerId }) => ({ active: ownerId !== "two" || active, generation: 1 }),
  });
  const before = await current(h, room);
  const leave = (target: string, actor = human, token = "one:a", extra = {}) =>
    change(h, room, actor, "leave", token, { transferOwnerTo: target, ...extra });
  expect((await leave(human, guest, "two:a")).data.error.code).toBe("OWNER_REQUIRED");
  expect((await leave(guest, guest)).status).toBe(403);
  expect((await leave(human)).data.error.code).toBe("INVALID_TRANSFER_TARGET");
  expect((await leave(randomUUID())).status).toBe(404);
  expect((await leave(bot)).data.error.code).toBe("HUMAN_OWNER_REQUIRED");
  expect((await leave(guest, human, "one:a", { role: "admin" })).status).toBe(400);
  active = false;
  expect((await leave(guest)).data.error.code).toBe("MEMBER_UNAVAILABLE");
  expect(await current(h, room)).toEqual(before);
  await h.close();
  const noBridge = await harness(h.root, { readAccountAuthorization: undefined });
  expect((await noBridge.call("/me")).data).not.toHaveProperty("capabilities.groupOwnerTransferLeave");
  expect((await change(noBridge, room, human, "leave", "one:a", { transferOwnerTo: guest })).status).toBe(501);
  expect(await current(noBridge, room)).toEqual(before);
});

test("外部群主转回原宿主并退出，回执归属申请人，不能再读取群快照", async () => {
  const { h, room, human, guest } = await guestFixture();
  expect((await transfer(h, room, guest)).status).toBe(200);
  const input = { operationId: randomUUID(), transferOwnerTo: human };
  const leave = () => change(h, room, guest, "leave", "two:a", input);
  const result = await leave();
  expect(result.status).toBe(200);
  expect(await leave()).toEqual(result);
  const after = await current(h, room);
  expect(after.members.find((m) => m.actorId === human)).toMatchObject({ role: "owner", state: "joined" });
  expect(after.members.find((m) => m.actorId === guest)).toMatchObject({ role: "member", state: "left" });
  const snapshot = await h.call(`/conversations/${room}/snapshot`, "GET", undefined, undefined, "two:a");
  expect([403, 404]).toContain(snapshot.status);
  validateState(await read(h));
});

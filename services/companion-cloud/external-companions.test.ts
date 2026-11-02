import { expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { guestFixture, guestPost, grant } from "./guestTestHarness.ts";
import { harness } from "./testHarness.ts";
import {
  externalBot,
  change,
  claim,
  finish,
} from "./externalCompanionTestHarness.ts";
import {
  validateState,
  type State,
  type GroupRoom,
  type Execution,
} from "./state.ts";
import { avatarOptions, transfer } from "./memberProfileTestHarness.ts";
import type { CompanionCloudOptions } from "./index.ts";
type H = Awaited<ReturnType<typeof harness>>;
const stored = async (h: H) =>
  JSON.parse(await readFile(path.join(h.root, "state.json"), "utf8")) as State;
const group = (s: State, room: string) =>
  Object.values(s.owners)
    .flatMap((o) => o.rooms)
    .find((r) => r.id === room) as GroupRoom;
const current = async (h: H, room: string) => group(await stored(h), room);
const fixture = async (options: Partial<CompanionCloudOptions> = {}) => {
  const f = await guestFixture(options),
    external = await externalBot(f.h);
  expect((await change(f.h, f.room, external)).status).toBe(200);
  return { ...f, external };
};
const execute = async (
  f: Awaited<ReturnType<typeof fixture>>,
  token = "two:a",
  extra: Record<string, unknown> = {},
) => {
  expect((await guestPost(f.h, f.room, f.external, token, extra)).status).toBe(
    200,
  );
  const result = await claim(f.h, f.external);
  expect(result.status).toBe(200);
  expect(result.data.execution).not.toBeNull();
  return result.data.execution as Execution;
};
test("Given 已入群普通成员 When 带入自己的伙伴 Then 按真实主人执行并在冷恢复后保留成员", async () => {
  const { h, room, guest } = await guestFixture(),
    bot = await externalBot(h);
  expect((await change(h, room, bot)).status).toBe(200);
  expect((await guestPost(h, room, bot)).status).toBe(200);
  const result = await claim(h, bot),
    e = result.data.execution as Execution;
  expect(result.status).toBe(200);
  expect(e).toMatchObject({
    bot_id: bot,
    requester_id: guest,
    access_mode: "owner",
  });
  expect((await finish(h, e)).status).toBe(200);
  await h.close();
  const reopened = await harness(h.root);
  expect(
    (
      await reopened.call(
        `/conversations/${room}/snapshot`,
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
});

test("Given 外部伙伴 When 其他主人看名片或伪造Actor Then 归属正确且不暴露本地ID主力与私人资料", async () => {
  const f = await fixture(),
    { h, room, external, guest } = f;
  const result = await h.call(`/conversations/${room}/members`),
    list = result.data as unknown as Array<Record<string, unknown>>;
  expect(list.find((m) => m.id === external)).toMatchObject({
    ownerActorId: guest,
    kind: "bot",
    state: "joined",
    guestAccess: "chat",
  });
  expect(list.find((m) => m.id === external)).not.toHaveProperty("externalId");
  expect(list.find((m) => m.id === external)).not.toHaveProperty(
    "homeDeviceId",
  );
  expect(
    (await h.call("/preferences", "GET", undefined, external)).status,
  ).toBe(403);
  expect((await change(h, room, external, "invite", "one:a")).status).toBe(404);
  expect((await claim(h, external, "one:a")).status).toBe(403);
  const member = (await current(h, room)).members.find(
    (m) => m.actorId === external,
  )!;
  expect(
    (await grant(h, room, external, "tools", member.accessRevision)).status,
  ).toBe(403);
});

test("Given 外部伙伴 When 其主人与群主分别请求 Then owner/chat/tools取决于伙伴所有权且撤回拒绝旧交付", async () => {
  const f = await fixture(),
    { h, room, external } = f;
  const own = await execute(f);
  expect(own.access_mode).toBe("owner");
  expect((await finish(h, own)).status).toBe(200);
  const chat = await execute(f, "one:a");
  expect(chat.access_mode).toBe("chat");
  expect((await finish(h, chat)).status).toBe(200);
  let member = (await current(h, room)).members.find(
    (m) => m.actorId === external,
  )!;
  expect(
    (await grant(h, room, external, "tools", member.accessRevision, "two:a"))
      .status,
  ).toBe(200);
  const tools = await execute(f, "one:a");
  expect(tools.access_mode).toBe("tools");
  member = (await current(h, room)).members.find(
    (m) => m.actorId === external,
  )!;
  expect(
    (await grant(h, room, external, "none", member.accessRevision, "two:a"))
      .status,
  ).toBe(200);
  expect((await finish(h, tools)).data.error.code).toBe("STALE_EXECUTOR");
  expect((await guestPost(h, room, external, "one:a")).data.error.code).toBe(
    "GUEST_ACCESS_DENIED",
  );
  const again = await execute(f);
  expect(again.access_mode).toBe("owner");
});

test.each(["leave", "remove", "ban"])(
  "Given 外部主人有执行 When 主人%s Then 伙伴级联退出、历史保留且旧租约拒绝",
  async (action) => {
    const f = await fixture(),
      { h, room, external, guest } = f,
      e = await execute(f);
    expect(
      (
        await change(
          h,
          room,
          guest,
          action,
          action === "leave" ? "two:a" : "one:a",
        )
      ).status,
    ).toBe(200);
    expect(
      (await current(h, room)).members.find((m) => m.actorId === external)
        ?.state,
    ).toBe("left");
    expect((await finish(h, e)).status).toBe(403);
    expect(
      (await current(h, room)).executions.find((x) => x.id === e.id)?.status,
    ).toBe("cancelled");
    await h.close();
    const reopened = await harness(h.root);
    expect(
      (await reopened.call(`/conversations/${room}/snapshot`)).status,
    ).toBe(200);
    expect(
      (
        await reopened.call(
          `/conversations/${room}/snapshot`,
          "GET",
          undefined,
          undefined,
          "two:a",
        )
      ).status,
    ).toBe(403);
  },
);

test("Given 曾授权tools的外部伙伴 When 主人退出再受邀带入 Then 旧授权和任务不复活", async () => {
  const f = await fixture(),
    { h, room, external, guest } = f;
  let m = (await current(h, room)).members.find((m) => m.actorId === external)!;
  await grant(h, room, external, "tools", m.accessRevision, "two:a");
  const e = await execute(f, "one:a");
  await change(h, room, guest, "leave");
  const token = (
    await h.call(`/conversations/${room}/invite-links`, "POST", {
      operationId: randomUUID(),
    })
  ).data as unknown as { token: string };
  expect(
    (
      await h.call(
        "/invite-links/accept",
        "POST",
        { operationId: randomUUID(), token: token.token },
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
  expect(
    (await current(h, room)).members.find((m) => m.actorId === external)?.state,
  ).toBe("left");
  expect((await change(h, room, external)).status).toBe(200);
  m = (await current(h, room)).members.find((m) => m.actorId === external)!;
  expect(m.guestAccess).toBe("chat");
  expect(m.accessRevision).toBeGreaterThan(e.access_revision);
  expect((await finish(h, e)).data.error.code).toBe("STALE_EXECUTOR");
});

test.each(["remove", "ban"])(
  "Given 外部伙伴已领取 When 管理员%s Then 幂等旧领取不恢复，重新加入需当前许可",
  async (action) => {
    const f = await fixture(),
      { h, room, external } = f;
    await guestPost(h, room, external);
    const operation = randomUUID(),
      e = (await claim(h, external, "two:a", operation)).data
        .execution as Execution;
    expect((await change(h, room, external, action, "one:a")).status).toBe(200);
    expect((await claim(h, external, "two:a", operation)).status).toBe(403);
    expect((await finish(h, e)).status).toBe(403);
    if (action === "ban") {
      expect((await change(h, room, external)).data.error.code).toBe(
        "MEMBER_BANNED",
      );
      expect((await change(h, room, external, "unban", "one:a")).status).toBe(
        200,
      );
    }
    expect((await change(h, room, external)).status).toBe(200);
    expect((await finish(h, e)).data.error.code).toBe("STALE_EXECUTOR");
  },
);

test("Given 已加入外部伙伴 When 主人在原账户停用 Then 宿主房间即时取消执行并拒绝旧回执", async () => {
  const f = await fixture(),
    { h, room, external } = f,
    e = await execute(f);
  expect(
    (
      await h.call(
        `/actors/${external}`,
        "PATCH",
        { disabled: true },
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
  expect(
    (await current(h, room)).executions.find((x) => x.id === e.id)?.status,
  ).toBe("cancelled");
  expect((await finish(h, e)).status).toBe(403);
  expect((await change(h, room, external)).data.error.code).toBe(
    "MEMBER_UNAVAILABLE",
  );
});

test.each(["inactive", "generation", "unavailable"])(
  "Given 外部伙伴已领取 When 主人正本%s Then 心跳交付严格复核且故障不冒充撤权",
  async (mode) => {
    let active = true,
      generation = 1,
      unavailable = false;
    const f = await fixture({
        readAccountAuthorization: (ref) => {
          if (ref.ownerId !== "two") return { active: true, generation: 1 };
          if (unavailable) throw Error("正本故障");
          return { active, generation };
        },
      }),
      { h, external, room } = f;
    const e = await execute(f, "one:a");
    if (mode === "inactive") active = false;
    else if (mode === "generation") generation++;
    else unavailable = true;
    const expected = mode === "unavailable" ? 503 : 409;
    expect((await finish(h, e, "two:a", "heartbeat")).status).toBe(expected);
    expect((await finish(h, e)).status).toBe(expected);
    if (mode === "unavailable") {
      expect(
        (await current(h, room)).executions.find((x) => x.id === e.id)?.status,
      ).toBe("running");
      unavailable = false;
      expect((await finish(h, e)).status).toBe(200);
    } else {
      await claim(h, external);
      expect(
        (await current(h, room)).executions.find((x) => x.id === e.id)?.status,
      ).toBe("cancelled");
      active = true;
      generation++;
      expect((await finish(h, e)).status).toBe(409);
    }
  },
);

test("Given 外部伙伴Thread When 领取交付与继续 Then 回复保持话题并重新校验主人授权", async () => {
  const f = await fixture(),
    { h, room, external } = f;
  const root = await h.call(`/conversations/${room}/messages`, "POST", {
    operationId: randomUUID(),
    content: [{ type: "text", text: "真人根消息" }],
    mentions: [f.human],
  });
  const e = await execute(f, "two:a", { threadRootId: root.data.id });
  expect((await finish(h, e)).status).toBe(200);
  const r = await current(h, room);
  expect(r.messages.at(-1)?.threadRootId).toBe(root.data.id);
  expect(
    (
      await h.call(
        `/conversations/${room}/messages/${e.source_message_id}/continue`,
        "POST",
        { operationId: randomUUID() },
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
  expect((await claim(h, external)).data.execution).toMatchObject({
    access_mode: "owner",
  });
});

test("Given 外部伙伴冷恢复 When 原领取回执重试 Then 同一执行且证明不向消费者泄露，损坏归属拒绝", async () => {
  const f = await fixture(),
    { h, room, external } = f;
  await guestPost(h, room, external);
  const operation = randomUUID(),
    claimed = await claim(h, external, "two:a", operation),
    e = claimed.data.execution as Execution;
  expect(e).not.toHaveProperty("requesterAuthorization");
  expect(e).not.toHaveProperty("botOwnerAuthorization");
  const state = await stored(h),
    r = group(state, room);
  expect(
    r.executions.find((x) => x.id === e.id)?.botOwnerAuthorization?.ownerId,
  ).toBe("two");
  r.members.find((m) => m.actorId === external)!.foreignOwner = "f".repeat(64);
  expect(() => validateState(state)).toThrow();
  await h.close();
  const reopened = await harness(h.root);
  expect(
    (await claim(reopened, external, "two:a", operation)).data.execution,
  ).toEqual(e);
  expect((await finish(reopened, e)).status).toBe(200);
});

test("Given 外部伙伴主力切换 When 新主力CAS成功 Then 原房间执行结束且旧主力不能交付", async () => {
  const f = await fixture({ canUseHomeDevice: async (_p, id) => id === "b" }),
    { h, room, external } = f;
  expect(
    (
      await h.call(
        "/preferences",
        "POST",
        {
          operationId: randomUUID(),
          key: "companion.profile.v1",
          expectedRevision: 0,
          value: {
            name: "外部",
            description: "",
            soul: "",
            systemPrompt: "",
            user: "",
          },
        },
        external,
        "two:a",
      )
    ).status,
  ).toBe(200);
  const e = await execute(f);
  expect(
    (
      await h.call(
        `/actors/${external}`,
        "PATCH",
        { homeDeviceId: "b", expectedHomeDeviceId: "a" },
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
  expect(
    (await current(h, room)).executions.find((x) => x.id === e.id)?.status,
  ).toBe("failed");
  expect((await finish(h, e)).data.error.code).toBe("NOT_HOME");
});

test("Given 外部伙伴同时领取 When 相同操作重放或不同操作竞争 Then 仅一次领取，payload改动冲突", async () => {
  const f = await fixture(),
    { h, external, room } = f;
  await guestPost(h, room, external);
  const operation = randomUUID();
  const [a, b] = await Promise.all([
    claim(h, external, "two:a", operation),
    claim(h, external, "two:a", operation),
  ]);
  expect(a).toEqual(b);
  expect((await claim(h, external)).data.execution).toBeNull();
  expect(
    (
      await h.call(
        "/executions/claim",
        "POST",
        {
          operationId: operation,
          executorId: "different-worker",
          accessPolicyVersion: 1,
        },
        external,
        "two:a",
      )
    ).data.error.code,
  ).toBe("OPERATION_CONFLICT");
  expect(
    (await current(h, room)).executions.filter(
      (e) => e.bot_id === external && e.status === "running",
    ),
  ).toHaveLength(1);
});

test("Given 已入群真人带入多个伙伴 When 达到总人数上限 Then 完整事务回滚并保留已有成员", async () => {
  const f = await fixture(),
    { h, room } = f;
  for (let i = 0; i < 3; i++)
    expect((await change(h, room, await externalBot(h))).status).toBe(200);
  const before = await current(h, room);
  expect(before.members.filter((m) => m.state === "joined")).toHaveLength(7);
  expect((await change(h, room, await externalBot(h))).data.error.code).toBe(
    "MEMBER_LIMIT",
  );
  expect(await current(h, room)).toEqual(before);
});

test("Given 不在群内的伙伴主人 When 用旧成员邀请回执或伙伴Actor加入 Then 无法绕过主人在群条件", async () => {
  const f = await fixture(),
    { h, room, guest, external } = f,
    operation = randomUUID();
  expect(
    (await change(h, room, external, "invite", "two:a", operation)).status,
  ).toBe(200);
  await change(h, room, guest, "leave");
  expect(
    (await change(h, room, external, "invite", "two:a", operation)).status,
  ).toBe(403);
  expect(
    (
      await h.call(
        `/conversations/${room}/members`,
        "POST",
        { operationId: randomUUID(), actorId: external, action: "invite" },
        external,
        "two:a",
      )
    ).status,
  ).toBe(403);
});

test("Given 外部伙伴分享附件 When 宿主读取、主人退出和冷恢复 Then 已发布字节保留且旧主人票据失效", async () => {
  const f = await fixture({ objects: avatarOptions }),
    { h, room, external, guest } = f,
    e = await execute(f);
  const prepared = await h.call(
    `/conversations/${room}/media`,
    "POST",
    {
      operationId: randomUUID(),
      name: "外部.txt",
      type: "text/plain",
      size: 5,
    },
    external,
    "two:a",
  );
  expect(prepared.status).toBe(200);
  const file = prepared.data as unknown as { id: string; uploadUrl: string };
  const uploaded = await transfer(h, file.uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": "text/plain" },
    body: "hello",
  });
  expect(uploaded.status).toBe(200);
  await uploaded.arrayBuffer();
  expect(
    (
      await h.call(
        `/conversations/${room}/media/${file.id}/complete`,
        "POST",
        { operationId: randomUUID() },
        external,
        "two:a",
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await h.call(
        `/conversations/${room}/executions/${e.id}`,
        "POST",
        {
          operationId: randomUUID(),
          executorId: "external-worker",
          epoch: e.epoch,
          action: "complete",
          content: [{ type: "media", mediaId: file.id }],
        },
        external,
        "two:a",
      )
    ).status,
  ).toBe(200);
  const old = (
    await h.call(
      `/conversations/${room}/media/${file.id}`,
      "GET",
      undefined,
      undefined,
      "two:a",
    )
  ).data as unknown as { url: string };
  expect(await (await transfer(h, old.url)).text()).toBe("hello");
  await change(h, room, guest, "leave");
  expect((await transfer(h, old.url)).status).toBe(403);
  await h.close();
  const reopened = await harness(h.root, { objects: avatarOptions }),
    next = await reopened.call(`/conversations/${room}/media/${file.id}`);
  expect(next.status).toBe(200);
  expect(
    await (
      await transfer(reopened, (next.data as unknown as { url: string }).url)
    ).text(),
  ).toBe("hello");
});

test("Given 外部伙伴旧执行已完成 When 主人授权代次变化且其他伙伴请求下一圈 Then 不给旧轮次刷新外部主人证明", async () => {
  let generation = 1;
  const f = await fixture({
      readAccountAuthorization: (ref) => ({
        active: true,
        generation: ref.ownerId === "two" ? generation : 1,
      }),
    }),
    { h, room, external, bot } = f;
  await guestPost(h, room, external, "one:a", { mentions: [external, bot] });
  const externalExecution = (await claim(h, external)).data
    .execution as Execution;
  expect((await finish(h, externalExecution)).status).toBe(200);
  const local = (await claim(h, bot, "one:a")).data.execution as Execution;
  generation++;
  expect(
    (
      await h.call(
        `/conversations/${room}/executions/${local.id}`,
        "POST",
        {
          operationId: randomUUID(),
          executorId: "external-worker",
          epoch: local.epoch,
          action: "complete",
          content: [{ type: "text", text: "继续" }],
          continueDiscussion: true,
        },
        bot,
      )
    ).status,
  ).toBe(200);
  expect((await claim(h, external)).data.execution).toBeNull();
  expect(
    (await current(h, room)).executions.filter(
      (e) =>
        e.bot_id === external &&
        e.source_message_id === externalExecution.source_message_id,
    ),
  ).toHaveLength(1);
});

test("Given 外部伙伴等待领取 When 主人正本撤权 Then 新主力轮询取消旧队列而不签发租约", async () => {
  let active = true;
  const f = await fixture({
      readAccountAuthorization: (ref) => ({
        active: ref.ownerId !== "two" || active,
        generation: 1,
      }),
    }),
    { h, room, external } = f;
  await guestPost(h, room, external, "one:a");
  active = false;
  expect((await claim(h, external)).data.execution).toBeNull();
  expect(
    (await current(h, room)).executions
      .filter((e) => e.bot_id === external)
      .every((e) => e.status === "cancelled"),
  ).toBe(true);
  expect((await change(h, room, await externalBot(h))).data.error.code).toBe(
    "GUEST_ACCESS_DENIED",
  );
});

test("Given 外部伙伴群 When 请求跨主人延期分工 Then 保存请求和主人证明但不立即执行", async () => {
  const f = await fixture();
  for (const token of ["one:a", "two:a"]) {
    const result = await guestPost(f.h, f.room, f.external, token, {
      deferExecution: true,
    });
    expect(result.status).toBe(200);
    const r = await current(f.h, f.room),
      round = r.rounds.find((round) => round.sourceId === result.data.id)!;
    expect(round.deferredUntil).toBeGreaterThan(0);
    expect(round.botOwnerAuthorizations?.[f.external]?.ownerId).toBe("two");
    expect(
      r.executions.some((e) => e.source_message_id === result.data.id),
    ).toBe(false);
  }
});

test("Given 外部主人角色变化 When 当前群主转让 Then 旧执行证明失效而新请求按实际主人重建", async () => {
  const f = await fixture(),
    { h, room, guest } = f,
    e = await execute(f);
  expect(
    (
      await h.call(`/conversations/${room}/transfer`, "POST", {
        operationId: randomUUID(),
        actorId: guest,
      })
    ).status,
  ).toBe(200);
  expect((await finish(h, e)).data.error.code).toBe("STALE_EXECUTOR");
  const next = await execute(f);
  expect(next.access_mode).toBe("owner");
  expect((await finish(h, next)).status).toBe(200);
});

test("Given 外部伙伴获admin并发行邀请 When 主人退出 Then 成员角色撤销、发行链接失效且重启不恢复", async () => {
  const f = await fixture(),
    { h, room, external, guest } = f;
  expect(
    (
      await h.call(`/conversations/${room}/members`, "POST", {
        operationId: randomUUID(),
        actorId: external,
        action: "role",
        role: "admin",
      })
    ).status,
  ).toBe(200);
  const issued = await h.call(
    `/conversations/${room}/invite-links`,
    "POST",
    { operationId: randomUUID() },
    external,
    "two:a",
  );
  expect(issued.status).toBe(200);
  const invite = issued.data as unknown as { token: string };
  await change(h, room, guest, "leave");
  expect(
    (await h.call("/invite-links/preview", "POST", { token: invite.token }))
      .data.error.code,
  ).toBe("INVITATION_UNAVAILABLE");
  await h.close();
  const again = await harness(h.root);
  expect(
    (await again.call("/invite-links/preview", "POST", { token: invite.token }))
      .data.error.code,
  ).toBe("INVITATION_UNAVAILABLE");
});

test.each(["archive", "dissolve"])(
  "Given 外部伙伴运行 When 群%s Then 所有外部租约被取消且旧回执不能启动",
  async (action) => {
    const f = await fixture(),
      { h, room, external } = f,
      e = await execute(f),
      r = await current(h, room);
    const result =
      action === "archive"
        ? await h.call(`/conversations/${room}`, "PATCH", {
            operationId: randomUUID(),
            expectedRevision: r.revision,
            archived: true,
          })
        : await h.call(`/conversations/${room}/dissolve`, "POST", {
            operationId: randomUUID(),
            expectedRevision: r.revision,
          });
    expect(result.status).toBe(200);
    expect(
      (await current(h, room)).executions.find((x) => x.id === e.id)?.status,
    ).toBe("cancelled");
    expect((await finish(h, e)).status).toBe(409);
    expect((await claim(h, external)).data.execution).toBeNull();
  },
);

test("Given 外部admin伙伴曾带入同账户伙伴 When admin降权后重放旧邀请 Then 当前角色先于receipt拒绝", async () => {
  const f = await fixture(),
    { h, room, external } = f,
    other = await externalBot(h),
    operationId = randomUUID();
  expect(
    (
      await h.call(`/conversations/${room}/members`, "POST", {
        operationId: randomUUID(),
        actorId: external,
        action: "role",
        role: "admin",
      })
    ).status,
  ).toBe(200);
  const body = { operationId, actorId: other, action: "invite" };
  expect(
    (
      await h.call(
        `/conversations/${room}/members`,
        "POST",
        body,
        external,
        "two:a",
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await h.call(`/conversations/${room}/members`, "POST", {
        operationId: randomUUID(),
        actorId: external,
        action: "role",
        role: "member",
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await h.call(
        `/conversations/${room}/members`,
        "POST",
        body,
        external,
        "two:a",
      )
    ).data.error.code,
  ).toBe("ADMIN_REQUIRED");
});

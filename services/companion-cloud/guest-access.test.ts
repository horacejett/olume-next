import { expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { harness } from "./testHarness.ts";
import type { CompanionCloudOptions } from "./index.ts";
import {
  validateState,
  type Execution,
  type State,
  type GroupRoom,
} from "./state.ts";
import {
  guestFixture,
  guestPost,
  guestClaim,
  guestFinish,
  grant,
} from "./guestTestHarness.ts";
type H = Awaited<ReturnType<typeof harness>>;
const ordinaryExecutions = async (h: H, room: string) =>
  (
    (await h.call(`/conversations/${room}/executions`))
      .data as unknown as Execution[]
  ).filter((e) => !e.trigger);

test("Given 新群与访客 When 默认chat和所有者分别发言 Then 模式由真实身份决定且不泄露账户证明", async () => {
  const f = await guestFixture();
  expect((await f.h.call(`/conversations/${f.room}/members`)).data).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: f.bot,
        guestAccess: "chat",
        accessRevision: 1,
      }),
    ]),
  );
  expect((await guestPost(f.h, f.room, f.bot)).status).toBe(200);
  const response = await guestClaim(f.h, f.bot);
  expect(response.status).toBe(200);
  expect(response.data.execution).toMatchObject({
    access_mode: "chat",
    access_revision: 1,
    requester_id: f.guest,
  });
  expect(response.data.execution).not.toHaveProperty("requesterAuthorization");
  const e = response.data.execution as unknown as Execution;
  expect(
    (
      await guestFinish(f.h, e, "complete", {
        content: [{ type: "text", text: "公开答复" }],
      })
    ).status,
  ).toBe(200);
  expect((await guestPost(f.h, f.room, f.bot, "one:a")).status).toBe(200);
  expect((await guestClaim(f.h, f.bot)).data.execution).toMatchObject({
    access_mode: "owner",
    requester_id: f.human,
  });
  expect(
    (await guestPost(f.h, f.room, f.bot, "two:a", { access_mode: "owner" }))
      .status,
  ).toBe(501);
});

test("Given 访客是群管理员 When 修改别人的伙伴授权或CAS冲突 Then 拒绝且只有主人可幂等更新成员revision", async () => {
  const f = await guestFixture();
  expect(
    (
      await f.h.call(`/conversations/${f.room}/members`, "POST", {
        operationId: randomUUID(),
        actorId: f.guest,
        action: "role",
        role: "admin",
      })
    ).status,
  ).toBe(200);
  expect((await grant(f.h, f.room, f.bot, "tools", 1, "two:a")).status).toBe(
    403,
  );
  expect((await grant(f.h, f.room, f.bot, "tools", 2)).data.error.code).toBe(
    "REVISION_CONFLICT",
  );
  const operation = randomUUID();
  const first = await grant(f.h, f.room, f.bot, "tools", 1, "one:a", operation);
  expect(first.status).toBe(200);
  expect(first.data).toMatchObject({ guestAccess: "tools", accessRevision: 2 });
  expect(
    await grant(f.h, f.room, f.bot, "tools", 1, "one:a", operation),
  ).toEqual(first);
  expect((await grant(f.h, f.room, f.human, "tools", 1)).status).toBe(403);
  expect((await grant(f.h, f.room, f.bot, "owner", 2)).status).toBe(400);
  expect((await guestPost(f.h, f.room, f.bot)).status).toBe(200);
  expect((await guestClaim(f.h, f.bot)).data.execution).toMatchObject({
    access_mode: "tools",
    access_revision: 2,
  });
});

test("Given tools运行与排队请求 When 改none再tools并重启 Then 旧运行/排队/领取回执均不能恢复且新请求使用新revision", async () => {
  const f = await guestFixture();
  await grant(f.h, f.room, f.bot, "tools", 1);
  await guestPost(f.h, f.room, f.bot);
  const operation = randomUUID(),
    claimed = await guestClaim(f.h, f.bot, operation);
  const e = claimed.data.execution as unknown as Execution;
  await guestPost(f.h, f.room, f.bot);
  expect((await grant(f.h, f.room, f.bot, "none", 2)).status).toBe(200);
  expect((await guestFinish(f.h, e, "heartbeat")).status).toBe(409);
  expect(
    (
      await guestFinish(f.h, e, "complete", {
        content: [{ type: "text", text: "晚到私密结果" }],
      })
    ).status,
  ).toBe(409);
  expect((await guestPost(f.h, f.room, f.bot)).status).toBe(403);
  expect((await grant(f.h, f.room, f.bot, "tools", 3)).status).toBe(200);
  await f.h.close();
  const restarted = await harness(f.h.root);
  expect((await guestClaim(restarted, f.bot, operation)).status).toBe(409);
  expect((await guestClaim(restarted, f.bot)).data.execution).toBeNull();
  expect(
    (await ordinaryExecutions(restarted, f.room)).map((e) => e.status),
  ).toEqual(["cancelled", "cancelled"]);
  await guestPost(restarted, f.room, f.bot);
  expect((await guestClaim(restarted, f.bot)).data.execution).toMatchObject({
    access_mode: "tools",
    access_revision: 4,
  });
});

test("Given 访客离群又入群 When 旧请求未被轮询 Then 成员代次使旧任务失效而宿主任务不受影响", async () => {
  const f = await guestFixture();
  await guestPost(f.h, f.room, f.bot);
  await guestPost(f.h, f.room, f.bot, "one:a");
  expect(
    (
      await f.h.call(`/conversations/${f.room}/members`, "POST", {
        operationId: randomUUID(),
        actorId: f.guest,
        action: "remove",
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await f.h.call(
        "/invite-links/accept",
        "POST",
        { operationId: randomUUID(), token: f.token },
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
  const old = await ordinaryExecutions(f.h, f.room);
  expect(old[0]?.status).toBe("cancelled");
  expect((await guestClaim(f.h, f.bot)).data.execution).toMatchObject({
    requester_id: f.human,
    access_mode: "owner",
  });
});

test("Given 发起账户停用再恢复且期间无请求 When 重启领取或旧租约完成 Then 持久账户代次阻止复活", async () => {
  let generation = 1;
  const options: Partial<CompanionCloudOptions> = {
    readAccountAuthorization: () => ({ active: true, generation }),
  };
  const f = await guestFixture(options);
  await guestPost(f.h, f.room, f.bot);
  const old = (await guestClaim(f.h, f.bot)).data
    .execution as unknown as Execution;
  await guestPost(f.h, f.room, f.bot);
  generation = 2;
  await f.h.close();
  const h = await harness(f.h.root, options);
  expect((await guestFinish(h, old, "heartbeat")).status).toBe(409);
  expect((await guestClaim(h, f.bot)).data.execution).toBeNull();
  expect((await ordinaryExecutions(h, f.room)).map((e) => e.status)).toEqual([
    "cancelled",
    "cancelled",
  ]);
  expect((await guestPost(h, f.room, f.bot)).status).toBe(200);
  expect((await guestClaim(h, f.bot)).data.execution).toMatchObject({
    access_mode: "chat",
  });
});

test("Given 账户查询暂时失败 When 心跳或领取 Then 503不延长租约且恢复后原执行可重试，停用立即拒绝", async () => {
  let unavailable = false,
    active = true;
  const f = await guestFixture({
    readAccountAuthorization: () => {
      if (unavailable) throw Error("合成错误，不返回内部细节");
      return { active, generation: 1 };
    },
  });
  await guestPost(f.h, f.room, f.bot);
  const e = (await guestClaim(f.h, f.bot)).data
    .execution as unknown as Execution;
  unavailable = true;
  const failed = await guestFinish(f.h, e, "heartbeat");
  expect(failed.status).toBe(503);
  expect(JSON.stringify(failed.data)).not.toContain("内部细节");
  unavailable = false;
  expect((await guestFinish(f.h, e, "heartbeat")).status).toBe(200);
  active = false;
  expect((await guestFinish(f.h, e, "complete")).status).toBe(409);
  expect((await guestClaim(f.h, f.bot)).data.execution).toBeNull();
});

test("Given 历史JSON未记录guestAccess When 升级加载 Then 保留none且显式授权后才创建访客执行", async () => {
  const f = await guestFixture();
  await f.h.close();
  const file = path.join(f.h.root, "state.json"),
    state = JSON.parse(await readFile(file, "utf8")) as State;
  for (const o of Object.values(state.owners))
    for (const r of o.rooms)
      if (r.kind === "group")
        for (const m of r.members)
          delete (m as unknown as Record<string, unknown>).guestAccess;
  await writeFile(file, JSON.stringify(state));
  const h = await harness(f.h.root);
  expect((await guestPost(h, f.room, f.bot)).status).toBe(403);
  expect((await grant(h, f.room, f.bot, "chat", 1)).status).toBe(200);
  expect((await guestPost(h, f.room, f.bot)).status).toBe(200);
});

test("Given 持久访客执行 When 篡改owner模式/请求者/账户证明/授权枚举 Then 拒绝损坏快照", async () => {
  const f = await guestFixture();
  await guestPost(f.h, f.room, f.bot);
  const saved = JSON.parse(
    await readFile(path.join(f.h.root, "state.json"), "utf8"),
  ) as State;
  for (const mutate of [
    (r: GroupRoom) => {
      r.executions.find((e) => !e.trigger)!.access_mode = "owner";
    },
    (r: GroupRoom) => {
      r.executions.find((e) => !e.trigger)!.requester_id = f.human;
    },
    (r: GroupRoom) => {
      (
        r.executions.find((e) => !e.trigger) as unknown as Record<
          string,
          unknown
        >
      ).requesterAuthorization = {
        ownerId: "one",
        region: "cn",
        generation: 1,
        memberRevision: 1,
      };
    },
    (r: GroupRoom) => {
      (
        r.members.find((m) => m.actorId === f.bot) as unknown as Record<
          string,
          unknown
        >
      ).guestAccess = "owner";
    },
  ]) {
    const copy = structuredClone(saved),
      r = Object.values(copy.owners)
        .flatMap((o) => o.rooms)
        .find((r) => r.id === f.room) as GroupRoom;
    mutate(r);
    expect(() => validateState(copy)).toThrow("INVALID_STORE");
  }
});

test("Given 账户查询不可用或丢失 When 排队领取与主人撤权 Then 领取拒绝但撤权仍可完成且无旧任务复活", async () => {
  let unavailable = false;
  const f = await guestFixture({
    readAccountAuthorization: () => {
      if (unavailable) throw Error("合成故障");
      return { active: true, generation: 1 };
    },
  });
  await guestPost(f.h, f.room, f.bot);
  unavailable = true;
  expect((await guestClaim(f.h, f.bot)).status).toBe(503);
  expect((await grant(f.h, f.room, f.bot, "none", 1)).status).toBe(200);
  expect((await ordinaryExecutions(f.h, f.room))[0]?.status).toBe("cancelled");
  unavailable = false;
  await grant(f.h, f.room, f.bot, "tools", 2);
  await guestPost(f.h, f.room, f.bot);
  await f.h.close();
  const h = await harness(f.h.root, { readAccountAuthorization: undefined });
  expect((await guestClaim(h, f.bot)).data.error.code).toBe(
    "GROUP_AUTHORIZATION_UNAVAILABLE",
  );
  expect((await grant(h, f.room, f.bot, "none", 3)).status).toBe(200);
});

test("Given 两伙伴混合权限 When 无点名请求与后续轮次撤权 Then 只调度可用授权且不会用新grant恢复旧轮次", async () => {
  const f = await guestFixture();
  const second = (
    await f.h.call("/actors", "POST", {
      operationId: randomUUID(),
      kind: "bot",
      externalId: "second-bot",
      name: "第二合成伙伴",
    })
  ).data.id;
  await f.h.call(`/actors/${second}`, "PATCH", {
    homeDeviceId: "a",
    expectedHomeDeviceId: null,
  });
  await f.h.call(`/conversations/${f.room}/members`, "POST", {
    operationId: randomUUID(),
    actorId: second,
    action: "invite",
  });
  await grant(f.h, f.room, f.bot, "none", 1);
  await guestPost(f.h, f.room, f.bot, "two:a", { mentions: [] });
  expect((await guestClaim(f.h, f.bot)).data.execution).toBeNull();
  const first = (await guestClaim(f.h, second)).data
    .execution as unknown as Execution;
  expect(first).toMatchObject({ access_mode: "chat", requester_id: f.guest });
  await guestFinish(f.h, first);
  await grant(f.h, f.room, f.bot, "tools", 2);
  await guestPost(f.h, f.room, f.bot, "two:a", { mentions: [] });
  const a = (await guestClaim(f.h, f.bot)).data
    .execution as unknown as Execution;
  const b = (await guestClaim(f.h, second)).data
    .execution as unknown as Execution;
  expect(
    (
      await guestFinish(f.h, a, "complete", {
        content: [{ type: "text", text: "请求继续讨论" }],
        continueDiscussion: true,
      })
    ).status,
  ).toBe(200);
  await grant(f.h, f.room, f.bot, "none", 3);
  await grant(f.h, f.room, f.bot, "tools", 4);
  expect(
    (
      await guestFinish(f.h, b, "complete", {
        content: [{ type: "text", text: "结束本轮" }],
      })
    ).status,
  ).toBe(200);
  expect((await guestClaim(f.h, f.bot)).data.execution).toBeNull();
  expect((await guestClaim(f.h, second)).data.execution).toMatchObject({
    access_mode: "chat",
  });
});

test("Given 访客与主人分属不同Thread When 访客停止自身请求 Then 不取消主人任务且不能控制他人执行", async () => {
  const f = await guestFixture();
  const root = (
    await guestPost(f.h, f.room, f.bot, "one:a", { mentions: [f.human] })
  ).data.id;
  await guestPost(f.h, f.room, f.bot, "one:a");
  const owner = (await guestClaim(f.h, f.bot)).data
    .execution as unknown as Execution;
  await guestPost(f.h, f.room, f.bot, "two:a", { threadRootId: root });
  const guest = (await guestClaim(f.h, f.bot)).data
    .execution as unknown as Execution;
  const stop = (e: Execution) =>
    f.h.call(
      `/conversations/${f.room}/executions/${e.id}/control`,
      "POST",
      { operationId: randomUUID(), action: "stop" },
      undefined,
      "two:a",
    );
  expect((await stop(owner)).status).toBe(403);
  expect((await stop(guest)).status).toBe(200);
  expect((await guestFinish(f.h, guest)).data.error.code).toBe(
    "STOP_REQUESTED",
  );
  expect((await guestFinish(f.h, guest, "cancel")).status).toBe(200);
  expect((await guestFinish(f.h, owner)).status).toBe(200);
});

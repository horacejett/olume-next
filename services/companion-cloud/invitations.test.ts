import { expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import WebSocket from "ws";
import { harness, setup, cleanups } from "./testHarness.ts";
type Harness = Awaited<ReturnType<typeof harness>>;
async function invitedGroup(h: Harness) {
  const { human, bot, room: direct } = await setup(h);
  const room = (
    await h.call("/conversations", "POST", {
      operationId: "create-group",
      kind: "group",
      name: "合成共享群",
      participants: [bot],
    })
  ).data.id;
  const created = await h.call(`/conversations/${room}/invite-links`, "POST", {
    operationId: "create-invite",
  });
  expect(created.status).toBe(200);
  const invite = created.data as unknown as {
    token: string;
    expiresAt: string | null;
    reusable: boolean;
  };
  return { human, bot, direct, room, invite };
}
const accept = (
  h: Harness,
  token: string,
  operationId = randomUUID(),
  who = "two:a",
) =>
  h.call(
    "/invite-links/accept",
    "POST",
    { token, operationId },
    undefined,
    who,
  );

test("Given 群链接 When 预览、显式加入和重启 Then 不提前授权且真人历史双向可用", async () => {
  const h = await harness();
  const { room, direct, human, bot, invite } = await invitedGroup(h);
  expect(invite).toMatchObject({ expiresAt: null, reusable: true });
  expect(invite.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  const retry = await h.call(`/conversations/${room}/invite-links`, "POST", {
    operationId: "create-invite",
  });
  expect(retry.data).toEqual(invite);
  expect(
    (
      await h.call(
        `/conversations/${room}/snapshot`,
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(404);
  expect(
    (
      await h.call(
        "/invite-links/preview",
        "POST",
        { token: invite.token },
        undefined,
        "two:a",
      )
    ).data,
  ).toMatchObject({ groupId: room, joined: false, name: "合成共享群" });
  expect(
    (
      await h.call(
        `/conversations/${room}/snapshot`,
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(404);
  const id = randomUUID();
  expect((await accept(h, invite.token, id)).data).toEqual({ groupId: room });
  expect((await accept(h, invite.token, id)).data).toEqual({ groupId: room });
  const guest = (await h.call("/me", "GET", undefined, undefined, "two:a")).data
    .actor.id;
  expect(
    (await h.call("/conversations", "GET", undefined, undefined, "two:a")).data,
  ).toEqual([expect.objectContaining({ id: room })]);
  const snapshot = (
    await h.call(
      `/conversations/${room}/snapshot`,
      "GET",
      undefined,
      undefined,
      "two:a",
    )
  ).data as unknown as { members: Array<Record<string, unknown>> };
  expect(snapshot.members).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: guest,
        ownerActorId: guest,
        kind: "human",
      }),
      expect.objectContaining({
        id: bot,
        ownerActorId: human,
        guestAccess: "chat",
      }),
    ]),
  );
  expect(snapshot.members.find((m) => m.id === bot)).not.toHaveProperty(
    "externalId",
  );
  expect(
    (
      await h.call(
        `/conversations/${direct}/snapshot`,
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(404);
  expect(
    (
      await h.call(
        `/actors/${bot}/preferences`,
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).status,
  ).toBeGreaterThanOrEqual(400);
  expect(
    (
      await h.call(
        `/conversations/${room}/snapshot`,
        "GET",
        undefined,
        bot,
        "two:a",
      )
    ).status,
  ).toBe(403);
  const send = {
    operationId: "guest-message",
    content: [{ type: "text", text: "真人发言" }],
    mentions: [],
  };
  expect(
    (
      await h.call(
        `/conversations/${room}/messages`,
        "POST",
        send,
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
  expect((await h.call(`/conversations/${room}/messages`)).data).toEqual([
    expect.objectContaining({
      authorId: guest,
      author: { kind: "human", name: "OLUME" },
      origin: "user",
    }),
    expect.objectContaining({ authorId: guest, origin: "system" }),
  ]);
  expect(
    (
      await h.call(
        "/executions/claim",
        "POST",
        {
          operationId: "guest-claim",
          executorId: "worker",
          accessPolicyVersion: 1,
          planVersion: 1,
          directRoomVersion: 1,
        },
        bot,
      )
    ).data.execution,
  ).toMatchObject({ access_mode: "chat", requester_id: guest });
  expect(await readFile(path.join(h.root, "state.json"), "utf8")).not.toContain(
    invite.token,
  );
  await h.close();
  const restored = await harness(h.root);
  expect(
    (
      await restored.call(
        `/conversations/${room}/snapshot`,
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await restored.call(
        "/invite-links/preview",
        "POST",
        { token: invite.token },
        undefined,
        "two:a",
      )
    ).data,
  ).toMatchObject({ joined: true });
});

test("Given 已加入真人 When 移除后重放旧加入/消息与再入群 Then 旧回执不能恢复权限", async () => {
  const h = await harness();
  const { room, invite } = await invitedGroup(h);
  const id = randomUUID();
  await accept(h, invite.token, id);
  const guest = (await h.call("/me", "GET", undefined, undefined, "two:a")).data
    .actor.id;
  const remove = {
    operationId: "remove-member",
    actorId: guest,
    action: "remove",
  };
  expect(
    (await h.call(`/conversations/${room}/members`, "POST", remove)).status,
  ).toBe(200);
  expect((await accept(h, invite.token, id)).status).toBe(409);
  expect(
    (
      await h.call(
        `/conversations/${room}/snapshot`,
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(403);
  expect((await accept(h, invite.token)).status).toBe(200);
  expect(
    (
      await h.call(`/conversations/${room}/members`, "POST", {
        ...remove,
        operationId: "ban-member",
        action: "ban",
      })
    ).status,
  ).toBe(200);
  expect((await accept(h, invite.token)).status).toBe(409);
});

test("Given 管理与区域边界 When 撤销、跨群、越权和跨region Then 精确失败且不回显口令", async () => {
  const h = await harness();
  const { room, bot, invite } = await invitedGroup(h);
  const revoke = { operationId: randomUUID(), token: invite.token };
  expect(
    (
      await h.call(
        `/conversations/${room}/invite-links/revoke`,
        "POST",
        revoke,
        bot,
      )
    ).status,
  ).toBe(403);
  await accept(h, invite.token);
  expect(
    (
      await h.call(
        `/conversations/${room}/invite-links`,
        "POST",
        { operationId: randomUUID() },
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await h.call(
        "/invite-links/preview",
        "POST",
        { token: invite.token },
        undefined,
        "global:a",
      )
    ).status,
  ).toBe(403);
  expect(
    (await h.call(`/conversations/${room}/invite-links/revoke`, "POST", revoke))
      .data,
  ).toEqual({ revoked: true });
  expect(
    (await h.call(`/conversations/${room}/invite-links/revoke`, "POST", revoke))
      .data,
  ).toEqual({ revoked: true });
  const denied = await h.call(
    "/invite-links/preview",
    "POST",
    { token: invite.token },
    undefined,
    "two:a",
  );
  expect(denied.status).toBe(409);
  expect(JSON.stringify(denied)).not.toContain(invite.token);
  expect(
    (
      await h.call(
        `/conversations/${room}/snapshot`,
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await h.call("/invite-links/preview", "POST", {
        token: invite.token + "x",
      })
    ).status,
  ).toBe(400);
});

test("Given 有限期单次链接 When 到期/已用/退出再用 Then 不重复授权且重启保持失效", async () => {
  const h = await harness(undefined, { invitations: { lifetimeMs: 1000 } });
  const { room, invite } = await invitedGroup(h);
  expect(invite.reusable).toBe(false);
  expect(invite.expiresAt).toEqual(expect.any(String));
  const second = (
    await h.call(`/conversations/${room}/invite-links`, "POST", {
      operationId: "other-invite",
    })
  ).data as unknown as { token: string };
  await accept(h, invite.token);
  const guest = (await h.call("/me", "GET", undefined, undefined, "two:a")).data
    .actor.id;
  expect(
    (
      await h.call(
        `/conversations/${room}/members`,
        "POST",
        { operationId: "leave-member", actorId: guest, action: "leave" },
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
  expect((await accept(h, invite.token)).status).toBe(409);
  h.advance(1001);
  expect((await accept(h, second.token)).status).toBe(409);
  await h.close();
  const restored = await harness(h.root, { invitations: { lifetimeMs: 1000 } });
  restored.advance(2000);
  expect((await accept(restored, second.token)).status).toBe(409);
});

test("Given 外部真人管理角色 When 邀请/降权/归档/跨群撤销 Then 重放仍复核当前权限", async () => {
  const h = await harness();
  const { room, invite } = await invitedGroup(h);
  await accept(h, invite.token);
  const guest = (await h.call("/me", "GET", undefined, undefined, "two:a")).data
    .actor.id;
  const manage = (action: string, extra: Record<string, unknown> = {}) =>
    h.call(`/conversations/${room}/members`, "POST", {
      operationId: randomUUID(),
      actorId: guest,
      action,
      ...extra,
    });
  await manage("role", { role: "admin" });
  const create = { operationId: randomUUID() };
  const shared = (
    await h.call(
      `/conversations/${room}/invite-links`,
      "POST",
      create,
      undefined,
      "two:a",
    )
  ).data as unknown as { token: string };
  expect(shared.token).toHaveLength(43);
  await manage("role", { role: "member" });
  expect(
    (
      await h.call(
        `/conversations/${room}/invite-links`,
        "POST",
        create,
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(403);
  expect(
    (await h.call("/invite-links/preview", "POST", { token: shared.token }))
      .status,
  ).toBe(409);
  await manage("role", { role: "admin" });
  expect(
    (await h.call("/invite-links/preview", "POST", { token: shared.token }))
      .status,
  ).toBe(409);
  const other = (
    await h.call("/conversations", "POST", {
      operationId: "other-group",
      kind: "group",
      name: "另一群",
      participants: [],
    })
  ).data.id;
  expect(
    (
      await h.call(`/conversations/${other}/invite-links/revoke`, "POST", {
        operationId: randomUUID(),
        token: invite.token,
      })
    ).data.error.code,
  ).toBe("INVITATION_NOT_FOUND");
  const snap = (await h.call(`/conversations/${room}/snapshot`))
    .data as unknown as { room: { revision: number } };
  expect(
    (
      await h.call(`/conversations/${room}`, "PATCH", {
        operationId: randomUUID(),
        expectedRevision: snap.room.revision,
        archived: true,
      })
    ).status,
  ).toBe(200);
  expect((await accept(h, invite.token)).status).toBe(409);
  expect(
    (
      await h.call(
        `/conversations/${room}/snapshot`,
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await h.call(
        `/conversations/${room}/messages`,
        "POST",
        {
          operationId: randomUUID(),
          content: [{ type: "text", text: "归档写" }],
        },
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(409);
});

test("Given 主人正在执行 When 访客发言/点名/停止/分工 Then 不改变owner租约或权限", async () => {
  const h = await harness(undefined, { groupSingleSpeaker: true });
  const { room, bot, invite } = await invitedGroup(h);
  await h.call(`/conversations/${room}/bot-access`, "POST", {
    operationId: randomUUID(),
    actorId: bot,
    access: "none",
    expectedRevision: 1,
  });
  await accept(h, invite.token);
  await h.call(`/conversations/${room}/messages`, "POST", {
    operationId: "owner-message",
    content: [{ type: "text", text: "主人请求" }],
    mentions: [bot],
  });
  const run = (
    await h.call(
      "/executions/claim",
      "POST",
      {
        operationId: "owner-claim",
        executorId: "worker",
        accessPolicyVersion: 1,
        planVersion: 1,
        directRoomVersion: 1,
      },
      bot,
    )
  ).data.execution;
  expect(run).not.toBeNull();
  const send = (mentions: string[]) =>
    h.call(
      `/conversations/${room}/messages`,
      "POST",
      {
        operationId: randomUUID(),
        content: [{ type: "text", text: "访客请求" }],
        mentions,
      },
      undefined,
      "two:a",
    );
  expect((await send([])).status).toBe(200);
  expect((await send([bot])).data.error.code).toBe("GUEST_ACCESS_DENIED");
  expect(
    (
      await h.call(
        `/conversations/${room}/plans`,
        "POST",
        { operationId: randomUUID() },
        undefined,
        "two:a",
      )
    ).data.error.code,
  ).toBe("GUEST_PLANS_UNSUPPORTED");
  expect(
    (
      await h.call(
        `/conversations/${room}/executions/${run.id}/control`,
        "POST",
        { operationId: randomUUID(), action: "stop" },
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await h.call(
        `/conversations/${room}/executions/${run.id}`,
        "POST",
        {
          operationId: randomUUID(),
          action: "heartbeat",
          epoch: run.epoch,
          executorId: "worker",
        },
        bot,
      )
    ).status,
  ).toBe(200);
});

test("Given 共享房间媒体 When 草稿/发布/撤销后重入 Then 仅发布对象可跨账户且旧票据不复活", async () => {
  const h = await harness(undefined, {
    objects: { publicBaseUrl: "https://objects.test" },
  });
  const { room, invite } = await invitedGroup(h);
  await accept(h, invite.token);
  const guest = (await h.call("/me", "GET", undefined, undefined, "two:a")).data
    .actor.id;
  const transfer = (url: string, init?: RequestInit) => {
    const u = new URL(url);
    return fetch(h.url + u.pathname + u.search, init);
  };
  const upload = async (who: string) => {
    const prepared = await h.call(
      `/conversations/${room}/media`,
      "POST",
      {
        operationId: randomUUID(),
        name: "合成.txt",
        type: "text/plain",
        size: 5,
      },
      undefined,
      who,
    );
    expect(prepared.status).toBe(200);
    const file = prepared.data as unknown as { id: string; uploadUrl: string };
    expect(
      (
        await transfer(file.uploadUrl, {
          method: "PUT",
          headers: { "Content-Type": "text/plain" },
          body: "hello",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await h.call(
          `/conversations/${room}/media/${file.id}/complete`,
          "POST",
          { operationId: randomUUID() },
          undefined,
          who,
        )
      ).status,
    ).toBe(200);
    return file;
  };
  for (const [who, reader] of [
    ["one:a", "two:a"],
    ["two:a", "one:a"],
  ]) {
    const file = await upload(who!);
    expect(
      (
        await h.call(
          `/conversations/${room}/media/${file.id}`,
          "GET",
          undefined,
          undefined,
          reader,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await h.call(
          `/conversations/${room}/media/${file.id}/complete`,
          "POST",
          { operationId: randomUUID() },
          undefined,
          reader,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await h.call(
          `/conversations/${room}/messages`,
          "POST",
          {
            operationId: randomUUID(),
            content: [{ type: "media", mediaId: file.id }],
            mentions: [],
          },
          undefined,
          who,
        )
      ).status,
    ).toBe(200);
    const media = (
      await h.call(
        `/conversations/${room}/media/${file.id}`,
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).data as unknown as { url: string };
    expect(await (await transfer(media.url)).text()).toBe("hello");
    expect(
      (
        await h.call(`/conversations/${room}/members`, "POST", {
          operationId: randomUUID(),
          actorId: guest,
          action: "remove",
        })
      ).status,
    ).toBe(200);
    expect((await transfer(media.url)).status).toBe(403);
    await accept(h, invite.token);
    expect((await transfer(media.url)).status).toBe(403);
    const fresh = (
      await h.call(
        `/conversations/${room}/media/${file.id}`,
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).data as unknown as { url: string };
    expect(await (await transfer(fresh.url)).text()).toBe("hello");
  }
  const pending = (
    await h.call(
      `/conversations/${room}/media`,
      "POST",
      {
        operationId: "pending-file",
        name: "pending.txt",
        type: "text/plain",
        size: 5,
      },
      undefined,
      "two:a",
    )
  ).data as unknown as { uploadUrl: string };
  await h.call(`/conversations/${room}/members`, "POST", {
    operationId: randomUUID(),
    actorId: guest,
    action: "remove",
  });
  await accept(h, invite.token);
  expect(
    (
      await transfer(pending.uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "text/plain" },
        body: "hello",
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await h.call(
        `/conversations/${room}/media`,
        "POST",
        {
          operationId: "pending-file",
          name: "pending.txt",
          type: "text/plain",
          size: 5,
        },
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(403);
});

test("Given 访客WS与当前会话 When 加入/发言/被移除 Then 两种scope有独立游标且旧连接停止", async () => {
  const h = await harness();
  const { room, invite } = await invitedGroup(h);
  await accept(h, invite.token);
  const guest = (await h.call("/me", "GET", undefined, undefined, "two:a")).data
    .actor.id;
  const socket = new WebSocket(h.url.replace("http", "ws") + "/v1/ws");
  cleanups.push(async () => {
    socket.terminate();
  });
  interface Event {
    type: string;
    scope?: string;
    changes?: Array<{ type: string }>;
    cursor?: string;
  }
  const events: Event[] = [];
  socket.on("message", (data) =>
    events.push(JSON.parse(data.toString()) as Event),
  );
  await new Promise<void>((resolve) => socket.once("open", resolve));
  socket.send(JSON.stringify({ type: "auth", token: "two:a" }));
  await expect.poll(() => events.some((e) => e.type === "ready")).toBe(true);
  for (const scope of [`actor:${guest}`, `conversation:${room}`])
    socket.send(JSON.stringify({ type: "subscribe", scope, after: "0" }));
  await expect
    .poll(() => events.filter((e) => e.type === "changes").length)
    .toBe(2);
  const before = events.length;
  await h.call(`/conversations/${room}/messages`, "POST", {
    operationId: randomUUID(),
    content: [{ type: "text", text: "共享通知" }],
    mentions: [],
  });
  await expect
    .poll(() =>
      events
        .slice(before)
        .some(
          (e) =>
            e.scope === `conversation:${room}` &&
            e.changes?.some((c) => c.type === "message.created"),
        ),
    )
    .toBe(true);
  await expect
    .poll(() =>
      events
        .slice(before)
        .some(
          (e) =>
            e.scope === `actor:${guest}` &&
            e.changes?.some((c) => c.type === "conversation.changed"),
        ),
    )
    .toBe(true);
  await h.call(`/conversations/${room}/members`, "POST", {
    operationId: randomUUID(),
    actorId: guest,
    action: "remove",
  });
  await expect.poll(() => socket.readyState).toBe(WebSocket.CLOSED);
});

test("Given JSON成员信任记录 When 归属被篡改 Then 拒绝启动且不覆盖快照", async () => {
  const h = await harness();
  const { invite } = await invitedGroup(h);
  await accept(h, invite.token);
  await h.close();
  const file = path.join(h.root, "state.json");
  const original = await readFile(file, "utf8");
  const damaged = original.replace(
    /"foreignOwner":"[a-f\d]{64}"/,
    '"foreignOwner":"' + "0".repeat(64) + '"',
  );
  expect(damaged).not.toEqual(original);
  await writeFile(file, damaged);
  await expect(harness(h.root)).rejects.toThrow("INVALID_STORE");
  expect(await readFile(file, "utf8")).toBe(damaged);
});

test("Given 群满与自报Actor/归属字段 When 接受邀请 Then 事务不留下越权成员", async () => {
  const h = await harness();
  const { room, bot, invite } = await invitedGroup(h);
  for (let i = 0; i < 5; i++) {
    const other = (
      await h.call("/actors", "POST", {
        operationId: randomUUID(),
        kind: "bot",
        externalId: `limit-${i}`,
        name: "成员",
      })
    ).data.id;
    expect(
      (
        await h.call(`/conversations/${room}/members`, "POST", {
          operationId: randomUUID(),
          action: "invite",
          actorId: other,
        })
      ).status,
    ).toBe(200);
  }
  expect((await accept(h, invite.token)).data.error.code).toBe("MEMBER_LIMIT");
  expect(
    (
      await h.call(
        "/invite-links/accept",
        "POST",
        { token: invite.token, operationId: randomUUID(), ownerId: "one" },
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(400);
  expect(
    (
      await h.call(
        "/invite-links/accept",
        "POST",
        { token: invite.token, operationId: randomUUID() },
        bot,
        "two:a",
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await h.call(
        `/conversations/${room}/snapshot`,
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(404);
  h.revoked.add("two:a");
  expect((await accept(h, invite.token)).status).toBe(401);
});

test("Given 同一快照中的另一region实例 When 用cn口令访问 Then 无跨区域查找或成员写入", async () => {
  const h = await harness();
  const { invite } = await invitedGroup(h);
  await h.close();
  const global = await harness(h.root, { region: "global" });
  expect(
    (
      await global.call(
        "/invite-links/preview",
        "POST",
        { token: invite.token },
        undefined,
        "global:a",
      )
    ).data.error.code,
  ).toBe("INVITATION_NOT_FOUND");
  expect(
    (await accept(global, invite.token, randomUUID(), "global:a")).status,
  ).toBe(404);
  expect(
    (
      await global.call(
        "/conversations",
        "GET",
        undefined,
        undefined,
        "global:a",
      )
    ).data,
  ).toEqual([]);
});

import { expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, stat } from "node:fs/promises";
import path from "node:path";
import WebSocket from "ws";
import type { State } from "./state.ts";
import { harness, setup, cleanups } from "./testHarness.ts";
type H = Awaited<ReturnType<typeof harness>>;
interface Reaction {
  emoji: string;
  count: number;
  me: boolean;
}
interface PublicMessage {
  id: string;
  seq: string;
  createdAt: string;
  reactions?: Reaction[];
  reactionActors?: unknown;
}
async function fixture(h: H, guest = true) {
  const { human, bot, room: direct } = await setup(h);
  const room = (
    await h.call("/conversations", "POST", {
      operationId: randomUUID(),
      kind: "group",
      name: "反应合成群",
      participants: [bot],
    })
  ).data.id;
  if (guest) {
    const invite = (
      await h.call(`/conversations/${room}/invite-links`, "POST", {
        operationId: randomUUID(),
      })
    ).data as unknown as { token: string };
    expect(
      (
        await h.call(
          "/invite-links/accept",
          "POST",
          { operationId: randomUUID(), token: invite.token },
          undefined,
          "two:a",
        )
      ).status,
    ).toBe(200);
  }
  const message = (
    await h.call(`/conversations/${room}/messages`, "POST", {
      operationId: randomUUID(),
      content: [{ type: "text", text: "待回应" }],
      mentions: [human],
    })
  ).data as unknown as PublicMessage;
  return {
    human,
    bot,
    room,
    direct,
    message,
    route: `/conversations/${room}/messages/${message.id}/reactions`,
  };
}
function react(
  h: H,
  route: string,
  present: boolean,
  token = "one:a",
  emoji = "👍",
  operationId = randomUUID(),
  actor?: string,
) {
  return h.call(route, "POST", { operationId, emoji, present }, actor, token);
}
async function message(
  h: H,
  room: string,
  id: string,
  token = "one:a",
  actor?: string,
) {
  return (
    await h.call(
      `/conversations/${room}/messages/${id}`,
      "GET",
      undefined,
      actor,
      token,
    )
  ).data as unknown as PublicMessage;
}

test("Given 两账户真人 When 添加/取消/重放 Then 聚合me按当前读者且不触发执行", async () => {
  const h = await harness();
  const f = await fixture(h);
  const initialExecutions = (
    await h.call(`/conversations/${f.room}/executions`)
  ).data;
  const operation = randomUUID();
  expect((await react(h, f.route, true, "one:a", "👍", operation)).status).toBe(
    200,
  );
  expect((await react(h, f.route, true, "two:a")).status).toBe(200);
  expect((await message(h, f.room, f.message.id)).reactions).toEqual([
    { emoji: "👍", count: 2, me: true },
  ]);
  expect(
    (await message(h, f.room, f.message.id, "one:a", f.bot)).reactions,
  ).toEqual([{ emoji: "👍", count: 2, me: false }]);
  expect((await react(h, f.route, false)).status).toBe(200);
  expect((await react(h, f.route, true, "one:a", "👍", operation)).status).toBe(
    200,
  );
  expect((await message(h, f.room, f.message.id)).reactions).toEqual([
    { emoji: "👍", count: 1, me: false },
  ]);
  expect((await message(h, f.room, f.message.id, "two:a")).reactions).toEqual([
    { emoji: "👍", count: 1, me: true },
  ]);
  expect(
    (await react(h, f.route, false, "one:a", "👍", operation)).data.error.code,
  ).toBe("OPERATION_CONFLICT");
  const snap = (
    await h.call(
      `/conversations/${f.room}/snapshot`,
      "GET",
      undefined,
      undefined,
      "two:a",
    )
  ).data as unknown as { messages: PublicMessage[] };
  expect(snap.messages[0]!.reactions).toEqual([
    { emoji: "👍", count: 1, me: true },
  ]);
  expect(snap.messages[0]).not.toHaveProperty("reactionActors");
  expect(await message(h, f.room, f.message.id)).toMatchObject({
    seq: f.message.seq,
    createdAt: f.message.createdAt,
  });
  expect((await h.call(`/conversations/${f.room}/executions`)).data).toEqual(
    initialExecutions,
  );
  const file = path.join(h.root, "state.json");
  const before = await stat(file);
  await h.call(f.route + "?emoji=" + encodeURIComponent("👍") + "&limit=100");
  expect((await stat(file)).mtimeMs).toBe(before.mtimeMs);
  expect((await react(h, f.route, false, "two:a")).status).toBe(200);
  expect((await message(h, f.room, f.message.id)).reactions).toEqual([]);
});

test("Given 撤权/归档/越权 When 读取或重放旧反应 Then 当前成员权限优先且不改其他人的反应", async () => {
  const h = await harness();
  const f = await fixture(h);
  const id = randomUUID();
  expect((await react(h, f.route, true, "two:a", "🎉", id)).status).toBe(200);
  const guest = (await h.call("/me", "GET", undefined, undefined, "two:a")).data
    .actor.id;
  expect(
    (
      await h.call(f.route, "POST", {
        operationId: randomUUID(),
        emoji: "🎉",
        present: false,
        actorId: guest,
      })
    ).status,
  ).toBe(400);
  expect((await react(h, f.route, false)).status).toBe(200);
  expect((await message(h, f.room, f.message.id)).reactions).toEqual([
    { emoji: "🎉", count: 1, me: false },
  ]);
  await h.call(`/conversations/${f.room}/members`, "POST", {
    operationId: randomUUID(),
    actorId: guest,
    action: "remove",
  });
  expect((await react(h, f.route, true, "two:a", "🎉", id)).status).toBe(403);
  expect(
    (
      await h.call(
        f.route + "?emoji=" + encodeURIComponent("🎉"),
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(403);
  expect(
    (await h.call(f.route + "?emoji=" + encodeURIComponent("🎉"))).data,
  ).toEqual([{ actor_id: guest }]);
  expect(
    (await react(h, f.route, true, "two:a", "👍", randomUUID(), f.bot)).status,
  ).toBe(403);
  const other = (
    await h.call("/conversations", "POST", {
      operationId: randomUUID(),
      kind: "group",
      name: "另一群",
      participants: [],
    })
  ).data.id;
  expect(
    (
      await react(
        h,
        `/conversations/${other}/messages/${f.message.id}/reactions`,
        true,
      )
    ).status,
  ).toBe(404);
  expect(
    (
      await react(
        h,
        `/conversations/${f.direct}/messages/${f.message.id}/reactions`,
        true,
      )
    ).status,
  ).toBeGreaterThanOrEqual(400);
  const snap = (await h.call(`/conversations/${f.room}/snapshot`))
    .data as unknown as { room: { revision: number } };
  await h.call(`/conversations/${f.room}`, "PATCH", {
    operationId: randomUUID(),
    archived: true,
    expectedRevision: snap.room.revision,
  });
  expect((await react(h, f.route, true)).status).toBe(409);
  expect(
    (await h.call(f.route + "?emoji=" + encodeURIComponent("🎉"))).status,
  ).toBe(200);
});

test("Given 旧JSON无反应字段 When 修改与重启 Then 可选迁移保留历史与真实集合", async () => {
  const h = await harness();
  const f = await fixture(h, false);
  const file = path.join(h.root, "state.json");
  expect(await readFile(file, "utf8")).not.toContain("reactionActors");
  expect((await react(h, f.route, true)).status).toBe(200);
  await h.close();
  const restored = await harness(h.root);
  expect((await message(restored, f.room, f.message.id)).reactions).toEqual([
    { emoji: "👍", count: 1, me: true },
  ]);
  expect((await restored.call("/me")).data).not.toHaveProperty(
    "capabilities.groupDiscussionParity",
  );
  await restored.close();
  const saved = await readFile(file, "utf8");
  const state = JSON.parse(saved) as State;
  const stored = Object.values(state.owners)
    .flatMap((o) => o.rooms)
    .find((r) => r.id === f.room)!
    .messages.find((m) => m.id === f.message.id)!;
  stored.reactionActors![0]!.actorIds.push(randomUUID());
  const damaged = JSON.stringify(state);
  await writeFile(file, damaged);
  await expect(harness(h.root)).rejects.toThrow("INVALID_STORE");
  expect(await readFile(file, "utf8")).toBe(damaged);
});

test("Given 历史反应超过当前容量 When 按actor游标翻页 Then 不按当前成员数截断或按名字合并", async () => {
  const h = await harness();
  const f = await fixture(h);
  const actors = [
    f.human,
    (await h.call("/me", "GET", undefined, undefined, "two:a")).data.actor.id,
  ];
  await react(h, f.route, true);
  await react(h, f.route, true, "two:a");
  for (let i = 0; i < 100; i++) {
    const bot =
      i === 0
        ? f.bot
        : (
            await h.call("/actors", "POST", {
              operationId: randomUUID(),
              kind: "bot",
              externalId: `former-${i}`,
              name: "同名伙伴",
            })
          ).data.id;
    if (i > 0)
      expect(
        (
          await h.call(`/conversations/${f.room}/members`, "POST", {
            operationId: randomUUID(),
            actorId: bot,
            action: "invite",
          })
        ).status,
      ).toBe(200);
    expect(
      (await react(h, f.route, true, "one:a", "👍", randomUUID(), bot)).status,
    ).toBe(200);
    actors.push(bot);
    expect(
      (
        await h.call(`/conversations/${f.room}/members`, "POST", {
          operationId: randomUUID(),
          actorId: bot,
          action: "remove",
        })
      ).status,
    ).toBe(200);
  }
  actors.sort();
  const query = "?emoji=" + encodeURIComponent("👍") + "&limit=100";
  const first = (await h.call(f.route + query)).data as unknown as Array<{
    actor_id: string;
  }>;
  const second = (
    await h.call(f.route + query + "&after=" + first.at(-1)!.actor_id)
  ).data as unknown as Array<{ actor_id: string }>;
  expect(first).toHaveLength(100);
  expect(second).toHaveLength(2);
  expect([...first, ...second].map((r) => r.actor_id)).toEqual(actors);
  expect((await message(h, f.room, f.message.id)).reactions).toEqual([
    { emoji: "👍", count: 102, me: true },
  ]);
}, 20000);

test("Given 畸形反应与分页 When 请求失败 Then 不留事件或损坏聚合", async () => {
  const h = await harness();
  const f = await fixture(h);
  for (const input of [
    { emoji: "", present: true },
    { emoji: "a".repeat(129), present: true },
    { emoji: "👍", present: "true" },
    { emoji: "👍", present: true, actorId: f.bot },
  ])
    expect(
      (await h.call(f.route, "POST", { operationId: randomUUID(), ...input }))
        .status,
    ).toBe(400);
  for (const query of [
    "?emoji=x&limit=0",
    "?emoji=x&limit=101",
    "?emoji=x&after=oops",
    "?limit=1",
    "?emoji=x&ownerId=one",
  ])
    expect((await h.call(f.route + query)).status).toBe(400);
  expect((await message(h, f.room, f.message.id)).reactions).toBeUndefined();
  expect((await react(h, f.route, true, "one:a", "__proto__")).status).toBe(
    200,
  );
  expect((await message(h, f.room, f.message.id)).reactions).toEqual([
    { emoji: "__proto__", count: 1, me: true },
  ]);
});

test("Given 真实WS与在途执行 When 反应变化/断线重连/停止 Then 反应事件可恢复且不改变执行租约", async () => {
  const h = await harness();
  const f = await fixture(h);
  const source = (
    await h.call(`/conversations/${f.room}/messages`, "POST", {
      operationId: randomUUID(),
      content: [{ type: "text", text: "在途执行" }],
      mentions: [f.bot],
    })
  ).data.id;
  const run = (
    await h.call(
      "/executions/claim",
      "POST",
      {
        operationId: randomUUID(),
        executorId: "worker",
        accessPolicyVersion: 1,
        planVersion: 1,
        directRoomVersion: 1,
      },
      f.bot,
    )
  ).data.execution;
  expect(run).not.toBeNull();
  interface Batch {
    type: string;
    cursor: string;
    scope?: string;
    changes?: Array<{
      type: string;
      entityId: string;
      data: Record<string, unknown>;
    }>;
  }
  const connect = async (after: string) => {
    const socket = new WebSocket(h.url.replace("http", "ws") + "/v1/ws");
    cleanups.push(async () => {
      socket.terminate();
    });
    const events: Batch[] = [];
    socket.on("message", (data) =>
      events.push(JSON.parse(data.toString()) as Batch),
    );
    await new Promise<void>((resolve) => socket.once("open", resolve));
    socket.send(JSON.stringify({ type: "auth", token: "two:a" }));
    await expect.poll(() => events.some((e) => e.type === "ready")).toBe(true);
    socket.send(
      JSON.stringify({
        type: "subscribe",
        scope: `conversation:${f.room}`,
        after,
      }),
    );
    await expect
      .poll(() => events.some((e) => e.type === "changes"))
      .toBe(true);
    return { socket, events };
  };
  const ws = await connect("0");
  const initial = ws.events.find((e) => e.type === "changes")!.cursor;
  await react(h, f.route, true, "two:a");
  await expect
    .poll(() =>
      ws.events
        .flatMap((e) => e.changes ?? [])
        .some(
          (c) => c.type === "reaction.changed" && c.entityId === f.message.id,
        ),
    )
    .toBe(true);
  const last = ws.events.filter((e) => e.type === "changes").at(-1)!.cursor;
  expect(BigInt(last)).toBeGreaterThan(BigInt(initial));
  ws.socket.terminate();
  await react(h, f.route, false, "two:a");
  const reconnected = await connect(last);
  expect(reconnected.events.flatMap((e) => e.changes ?? [])).toContainEqual(
    expect.objectContaining({
      type: "reaction.changed",
      entityId: f.message.id,
      data: { emoji: "👍", present: false },
    }),
  );
  expect(
    (
      await h.call(
        `/conversations/${f.room}/executions/${run.id}`,
        "POST",
        {
          operationId: randomUUID(),
          executorId: "worker",
          epoch: run.epoch,
          action: "heartbeat",
        },
        f.bot,
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await h.call(
        `/conversations/${f.room}/executions/${run.id}/control`,
        "POST",
        { operationId: randomUUID(), action: "stop" },
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await react(
        h,
        `/conversations/${f.room}/messages/${source}/reactions`,
        true,
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await h.call(
        `/conversations/${f.room}/executions/${run.id}`,
        "POST",
        {
          operationId: randomUUID(),
          executorId: "worker",
          epoch: run.epoch,
          action: "heartbeat",
        },
        f.bot,
      )
    ).data.error.code,
  ).toBe("STOP_REQUESTED");
  const guest = (await h.call("/me", "GET", undefined, undefined, "two:a")).data
    .actor.id;
  await h.call(`/conversations/${f.room}/members`, "POST", {
    operationId: randomUUID(),
    actorId: guest,
    action: "remove",
  });
  await expect.poll(() => reconnected.socket.readyState).toBe(WebSocket.CLOSED);
});

test("Given HTTP增量恢复 When 分页/超前游标/撤权 Then 独占游标不漏事件且当前授权优先", async () => {
  const h = await harness();
  const f = await fixture(h);
  interface ChangePage {
    cursor: string;
    hasMore: boolean;
    changes: Array<{ seq: string; type: string; entityId: string }>;
  }
  const initial = (await h.call(`/conversations/${f.room}/snapshot`))
    .data as unknown as { cursor: string };
  const route = `/changes?scope=conversation:${f.room}`;
  await react(h, f.route, true);
  await react(h, f.route, false);
  await react(h, f.route, true, "two:a");
  const page = async (after: string) =>
    (
      await h.call(
        `${route}&after=${after}&limit=1`,
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).data as unknown as ChangePage;
  const first = await page(initial.cursor),
    second = await page(first.cursor),
    third = await page(second.cursor);
  expect(first.hasMore).toBe(true);
  expect(second.hasMore).toBe(true);
  expect(third.hasMore).toBe(false);
  expect([first, second, third].flatMap((p) => p.changes)).toEqual([
    expect.objectContaining({
      type: "reaction.changed",
      entityId: f.message.id,
    }),
    expect.objectContaining({
      type: "reaction.changed",
      entityId: f.message.id,
    }),
    expect.objectContaining({
      type: "reaction.changed",
      entityId: f.message.id,
    }),
  ]);
  expect(
    new Set([first, second, third].flatMap((p) => p.changes.map((c) => c.seq)))
      .size,
  ).toBe(3);
  expect((await page(third.cursor)).changes).toEqual([]);
  expect(
    (await h.call(`${route}&after=9999999999999999`)).data.error.code,
  ).toBe("CURSOR_AHEAD");
  for (const suffix of [
    "&after=-1",
    "&after=nope",
    "&limit=0",
    "&limit=101",
    "&ownerId=two",
  ])
    expect((await h.call(route + suffix)).status).toBe(400);
  expect(
    (
      await h.call(
        `/changes?scope=actor:${f.human}`,
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(403);
  const guest = (await h.call("/me", "GET", undefined, undefined, "two:a")).data
    .actor.id;
  await h.call(`/conversations/${f.room}/members`, "POST", {
    operationId: randomUUID(),
    actorId: guest,
    action: "remove",
  });
  expect(
    (
      await h.call(
        `${route}&after=9999999999999999`,
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).data.error.code,
  ).toBe("NOT_MEMBER");
});

test("Given HTTP游标滑出窗口 When 恢复旧历史 Then 返回RESET_REQUIRED并允许新快照继续", async () => {
  const h = await harness();
  const { human, room } = await setup(h);
  const initial = (await h.call(`/conversations/${room}/snapshot`))
    .data as unknown as { cursor: string };
  for (let batch = 0; batch < 11; batch++) {
    expect(
      (
        await h.call(`/conversations/${room}/import`, "POST", {
          operationId: randomUUID(),
          messages: Array.from({ length: 100 }, (_, i) => ({
            sourceId: `${batch}:${i}`,
            authorId: human,
            createdAt: new Date().toISOString(),
            content: [{ type: "text", text: "恢复窗口" }],
          })),
        })
      ).status,
    ).toBe(200);
  }
  const route = `/changes?scope=conversation:${room}`;
  expect(
    (await h.call(`${route}&after=${initial.cursor}`)).data.error.code,
  ).toBe("RESET_REQUIRED");
  const latest = (await h.call(`/conversations/${room}/snapshot`))
    .data as unknown as { cursor: string };
  expect((await h.call(`${route}&after=${latest.cursor}`)).data).toMatchObject({
    cursor: latest.cursor,
    hasMore: false,
    changes: [],
  });
});

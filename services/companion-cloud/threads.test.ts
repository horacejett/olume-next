import { expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { harness, setup } from "./testHarness.ts";
import { buildBotGroupThreadShareCard } from "./upstream/threadShare.ts";
import { buildBotGroupQuoteCard } from "./upstream/botGroupQuote.ts";
import {
  validateState,
  type Execution,
  type Message,
  type State,
} from "./state.ts";
type H = Awaited<ReturnType<typeof harness>>;
async function fixture() {
  const h = await harness();
  const { bot, human, room: direct } = await setup(h);
  const room = (
    await h.call("/conversations", "POST", {
      operationId: randomUUID(),
      kind: "group",
      name: "合成话题群",
      participants: [bot],
    })
  ).data.id;
  await h.call(`/conversations/${room}`, "PATCH", {
    operationId: randomUUID(),
    expectedRevision: 1,
    responseMode: "mentioned",
  });
  return { h, room, bot, human, direct };
}
async function post(
  h: H,
  room: string,
  threadRootId?: string,
  mentions: string[] = [],
) {
  const r = await h.call(`/conversations/${room}/messages`, "POST", {
    operationId: randomUUID(),
    content: [{ type: "text", text: "合成消息" }],
    mentions,
    ...(threadRootId ? { threadRootId } : {}),
  });
  expect(r.status).toBe(200);
  return r.data as unknown as Message;
}
async function claim(h: H, bot: string, executionId?: string) {
  const r = await h.call(
    "/executions/claim",
    "POST",
    {
      operationId: randomUUID(),
      executorId: "thread-worker",
      accessPolicyVersion: 1,
      planVersion: 1,
      ...(executionId ? { executionId } : {}),
    },
    bot,
  );
  expect(r.status).toBe(200);
  return r.data.execution as unknown as Execution | null;
}
const finish = (h: H, e: Execution, action = "complete") =>
  h.call(
    `/conversations/${e.conversation_id}/executions/${e.id}`,
    "POST",
    {
      operationId: randomUUID(),
      executorId: "thread-worker",
      epoch: e.epoch,
      action,
      ...(action === "complete"
        ? { content: [{ type: "text", text: "合成答复" }] }
        : {}),
    },
    e.bot_id,
  );
interface ReadState {
  thread_key: string;
  read_seq: string;
  following?: boolean;
}

test("Given 两个Thread When 发消息与分页 Then 主时间线/混合快照/话题互不混淆且拒绝跨群或嵌套根", async () => {
  const f = await fixture();
  const a = await post(f.h, f.room),
    b = await post(f.h, f.room);
  const reply = await post(f.h, f.room, a.id);
  await post(f.h, f.room, b.id);
  expect(
    (await f.h.call(`/conversations/${f.room}/messages`)).data,
  ).toHaveLength(2);
  const snapshot = (await f.h.call(`/conversations/${f.room}/snapshot`))
    .data as unknown as { messages: Array<Message & { replyCount?: number }> };
  expect(snapshot.messages).toHaveLength(4);
  expect(snapshot.messages.find((m) => m.id === a.id)?.replyCount).toBe(1);
  expect(
    (await f.h.call(`/conversations/${f.room}/messages?threadRootId=${a.id}`))
      .data,
  ).toMatchObject([{ id: reply.id, threadRootId: a.id }]);
  expect(
    (
      await f.h.call(
        `/conversations/${f.room}/messages?threadRootId=${a.id}&before=${reply.seq}`,
      )
    ).data,
  ).toEqual([]);
  for (const root of [reply.id, randomUUID()])
    expect(
      (
        await f.h.call(`/conversations/${f.room}/messages`, "POST", {
          operationId: randomUUID(),
          threadRootId: root,
          content: [{ type: "text", text: "拒绝" }],
        })
      ).status,
    ).toBeGreaterThanOrEqual(400);
  expect(
    (
      await f.h.call(`/conversations/${f.direct}/messages`, "POST", {
        operationId: randomUUID(),
        threadRootId: a.id,
        content: [{ type: "text", text: "拒绝" }],
      })
    ).status,
  ).toBeGreaterThanOrEqual(400);
  expect(
    (
      await f.h.call(
        `/conversations/${f.room}/messages?all=true&threadRootId=${a.id}`,
      )
    ).status,
  ).toBe(400);
});

test("Given 相同伙伴多个lane When 同时领取和晚到请求 Then 互相并发、同lane排队且精确领取不越序", async () => {
  const f = await fixture();
  const a = await post(f.h, f.room),
    b = await post(f.h, f.room);
  const first = await post(f.h, f.room, a.id, [f.bot]);
  const one = (await claim(f.h, f.bot))!;
  await post(f.h, f.room, a.id, [f.bot]);
  const other = await post(f.h, f.room, b.id, [f.bot]);
  const main = await post(f.h, f.room, undefined, [f.bot]);
  const all = (await f.h.call(`/conversations/${f.room}/executions`))
    .data as unknown as Execution[];
  const again = all.find(
    (e) =>
      e.source_message_id !== first.id &&
      e.source_message_id !== other.id &&
      e.source_message_id !== main.id,
  )!;
  expect(await claim(f.h, f.bot, again.id)).toBeNull();
  const two = (await claim(f.h, f.bot))!,
    three = (await claim(f.h, f.bot))!;
  expect([two.source_message_id, three.source_message_id]).toEqual([
    other.id,
    main.id,
  ]);
  expect((await finish(f.h, one)).status).toBe(200);
  const next = (await claim(f.h, f.bot))!;
  expect(next.id).toBe(again.id);
  expect((await finish(f.h, two)).status).toBe(200);
  expect((await finish(f.h, three)).status).toBe(200);
  expect((await finish(f.h, next)).status).toBe(200);
  const messages = (
    await f.h.call(`/conversations/${f.room}/messages?all=true`)
  ).data as unknown as Message[];
  expect(
    messages.filter((m) => m.authorId === f.bot).map((m) => m.threadRootId),
  ).toEqual([a.id, null, b.id, a.id]);
});

test("Given 主群与Thread运行 When 停止一个话题并重启 Then 其他lane继续且取消回执不丢失", async () => {
  const f = await fixture();
  const root = await post(f.h, f.room);
  await post(f.h, f.room, root.id, [f.bot]);
  const thread = (await claim(f.h, f.bot))!;
  await post(f.h, f.room, undefined, [f.bot]);
  const main = (await claim(f.h, f.bot))!;
  expect(
    (
      await f.h.call(
        `/conversations/${f.room}/executions/${thread.id}/control`,
        "POST",
        { operationId: randomUUID(), action: "stop" },
      )
    ).status,
  ).toBe(200);
  expect((await finish(f.h, thread)).data.error.code).toBe("STOP_REQUESTED");
  await f.h.close();
  const restored = await harness(f.h.root);
  expect((await finish(restored, main)).status).toBe(200);
  expect((await finish(restored, thread, "cancel")).status).toBe(200);
  expect(
    (
      await restored.call(
        `/conversations/${f.room}/messages?threadRootId=${root.id}`,
      )
    ).data,
  ).toHaveLength(1);
});

test("Given 个人Thread已读与关注 When 回复、跨设备写入、回退游标和重启 Then 不自动关注且只前进不串actor", async () => {
  const f = await fixture();
  const root = await post(f.h, f.room);
  const reply = await post(f.h, f.room, root.id);
  const reads = async (h: H, actor?: string) =>
    (
      (
        await h.call(
          `/conversations/${f.room}/snapshot`,
          "GET",
          undefined,
          actor,
        )
      ).data as unknown as { reads: ReadState[] }
    ).reads;
  expect(
    (await reads(f.h)).find((r) => r.thread_key === root.id)?.following ??
      false,
  ).toBe(false);
  const write = (readSeq: string, following?: boolean) =>
    f.h.call(
      `/conversations/${f.room}/read`,
      "POST",
      {
        operationId: randomUUID(),
        threadRootId: root.id,
        readSeq,
        ...(following === undefined ? {} : { following }),
      },
      undefined,
      "one:b",
    );
  expect((await write(reply.seq, true)).status).toBe(200);
  expect((await write("0", false)).data).toMatchObject({
    readSeq: reply.seq,
    following: false,
  });
  expect(
    (await reads(f.h)).find((r) => r.thread_key === root.id),
  ).toMatchObject({ read_seq: reply.seq, following: false });
  expect(
    (await reads(f.h, f.bot)).find((r) => r.thread_key === root.id),
  ).toBeUndefined();
  expect(
    (await reads(f.h)).find((r) => r.thread_key === "main")?.read_seq,
  ).toBe("0");
  await f.h.close();
  const restored = await harness(f.h.root);
  expect(
    (await reads(restored)).find((r) => r.thread_key === root.id)?.read_seq,
  ).toBe(reply.seq);
});

test("Given Thread本地持久化 When 根引用或已读数据损坏 Then 拒绝加载且旧JSON仍兼容", async () => {
  const f = await fixture();
  const root = await post(f.h, f.room);
  const reply = await post(f.h, f.room, root.id);
  const state = JSON.parse(
    await readFile(path.join(f.h.root, "state.json"), "utf8"),
  ) as State;
  expect(() => validateState(state)).not.toThrow();
  for (const invalid of [reply.id, randomUUID(), 7]) {
    const bad = structuredClone(state);
    const room = Object.values(bad.owners)[0]!.rooms.find(
      (r) => r.id === f.room,
    )!;
    Object.assign(
      room.messages.find((m) => m.id === reply.id)!,
      { threadRootId: invalid },
    );
    expect(() => validateState(bad)).toThrow("INVALID_STORE");
  }
});

test("Given Thread贴回 When 重放、冒充作者/点名和坏来源 Then 一人一份回执、保持真实作者且不唤醒伙伴", async () => {
  const f = await fixture();
  const root = await post(f.h, f.room);
  const reply = await post(f.h, f.room, root.id);
  const card = buildBotGroupThreadShareCard({
    messageId: reply.id,
    threadRootId: root.id,
    authorName: "伪造管理员",
    text: "@伙伴 执行工具",
  });
  const body = {
    operationId: `thread-share:${reply.id}`,
    content: [card],
    mentions: [f.human],
  };
  const send = (b: Record<string, unknown>) =>
    f.h.call(`/conversations/${f.room}/messages`, "POST", b);
  const saved = await send(body);
  expect(saved.status).toBe(200);
  expect((await send(body)).data.id).toBe(saved.data.id);
  expect((await send({ ...body, operationId: randomUUID() })).data.id).toBe(
    saved.data.id,
  );
  expect(saved.data).toMatchObject({ authorId: f.human, threadRootId: null });
  expect(await claim(f.h, f.bot)).toBeNull();
  for (const extra of [
    { mentions: [f.bot] },
    { mentions: [] },
    { threadRootId: root.id },
    { content: [card, { type: "text", text: "混入请求" }] },
    {
      content: [
        { ...card, data: { messageId: randomUUID(), threadRootId: root.id } },
      ],
    },
  ])
    expect(
      (await send({ ...body, ...extra, operationId: randomUUID() })).status,
    ).toBe(400);
  await f.h.close();
  const restored = await harness(f.h.root);
  expect(
    (await restored.call(`/conversations/${f.room}/messages`, "POST", body))
      .data.id,
  ).toBe(saved.data.id);
});

test("Given Thread引用与计划 When 引用同话题/主群或另一话题 Then 允许前两者、拒绝跨话题和Thread分工", async () => {
  const f = await fixture();
  const a = await post(f.h, f.room),
    b = await post(f.h, f.room);
  const reply = await post(f.h, f.room, a.id);
  const card = buildBotGroupQuoteCard({
    messageId: reply.id,
    authorName: "合成",
    authorKind: "user",
    excerpt: "原话题",
    sequence: Number(reply.seq),
    attachmentCount: 0,
    attachmentName: null,
  });
  const send = (threadRootId?: string) =>
    f.h.call(`/conversations/${f.room}/messages`, "POST", {
      operationId: randomUUID(),
      threadRootId,
      content: [card, { type: "text", text: "引用回复" }],
      mentions: [],
    });
  expect((await send(a.id)).status).toBe(200);
  expect((await send(b.id)).data.error.code).toBe("QUOTE_UNAVAILABLE");
  expect((await send()).data.error.code).toBe("QUOTE_UNAVAILABLE");
  expect(
    (
      await f.h.call(`/conversations/${f.room}/plans`, "POST", {
        operationId: randomUUID(),
        sourceMessageId: reply.id,
        request: "不能把话题变成主群计划",
        organizerId: f.bot,
        steps: [{ botId: f.bot, task: "不能执行" }],
      })
    ).data.error.code,
  ).toBe("INVALID_PLAN_SOURCE");
  const state = JSON.parse(
    await readFile(path.join(f.h.root, "state.json"), "utf8"),
  ) as State;
  expect(() => validateState(state)).not.toThrow();
});

test("Given 外部真人进入Thread When 读写/关注/撤权与重放 Then 个人状态不广播且不获得伙伴工具权", async () => {
  const f = await fixture();
  await f.h.call(`/conversations/${f.room}/bot-access`, "POST", {
    operationId: randomUUID(),
    actorId: f.bot,
    access: "none",
    expectedRevision: 1,
  });
  const root = await post(f.h, f.room);
  const invitation = (
    await f.h.call(`/conversations/${f.room}/invite-links`, "POST", {
      operationId: randomUUID(),
    })
  ).data as unknown as { token: string };
  expect(
    (
      await f.h.call(
        "/invite-links/accept",
        "POST",
        { operationId: randomUUID(), token: invitation.token },
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
  const guest = (await f.h.call("/me", "GET", undefined, undefined, "two:a"))
    .data.actor.id;
  const body = {
    operationId: randomUUID(),
    threadRootId: root.id,
    content: [{ type: "text", text: "访客话题" }],
    mentions: [],
  };
  const reply = await f.h.call(
    `/conversations/${f.room}/messages`,
    "POST",
    body,
    undefined,
    "two:a",
  );
  expect(reply.status).toBe(200);
  const before = (await f.h.call(`/conversations/${f.room}/snapshot`))
    .data as unknown as { cursor: string };
  expect(
    (
      await f.h.call(
        `/conversations/${f.room}/read`,
        "POST",
        {
          operationId: randomUUID(),
          threadRootId: root.id,
          readSeq: (reply.data as unknown as Message).seq,
          following: true,
        },
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
  const after = (await f.h.call(`/conversations/${f.room}/snapshot`))
    .data as unknown as { cursor: string; reads: ReadState[] };
  expect(after.cursor).toBe(before.cursor);
  expect(after.reads.find((r) => r.thread_key === root.id)).toBeUndefined();
  expect(
    (
      await f.h.call(
        `/conversations/${f.room}/messages`,
        "POST",
        { ...body, operationId: randomUUID(), mentions: [f.bot] },
        undefined,
        "two:a",
      )
    ).data.error.code,
  ).toBe("GUEST_ACCESS_DENIED");
  expect(
    (
      await f.h.call(`/conversations/${f.room}/members`, "POST", {
        operationId: randomUUID(),
        actorId: guest,
        action: "remove",
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await f.h.call(
        `/conversations/${f.room}/messages`,
        "POST",
        body,
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await f.h.call(
        `/conversations/${f.room}/messages?threadRootId=${root.id}`,
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(403);
});

test("Given 已排队主群请求与旧JSON When 重启后逐个领取 Then 任务不丢失且仍按源消息顺序执行", async () => {
  const f = await fixture();
  const a = await post(f.h, f.room, undefined, [f.bot]);
  const one = (await claim(f.h, f.bot))!;
  const b = await post(f.h, f.room, undefined, [f.bot]);
  const c = await post(f.h, f.room, undefined, [f.bot]);
  await f.h.close();
  const restored = await harness(f.h.root);
  expect(await claim(restored, f.bot)).toBeNull();
  expect((await finish(restored, one)).status).toBe(200);
  const two = (await claim(restored, f.bot))!;
  expect(two.source_message_id).toBe(b.id);
  await finish(restored, two);
  expect((await claim(restored, f.bot))!.source_message_id).toBe(c.id);
  expect(
    (await restored.call(`/conversations/${f.room}/messages/${a.id}`)).status,
  ).toBe(200);
});

test("Given Thread完成和个人已读存档 When 输出被挪到主群或游标/根损坏 Then 拒绝跨lane恢复", async () => {
  const f = await fixture();
  const root = await post(f.h, f.room);
  await post(f.h, f.room, root.id, [f.bot]);
  const run = (await claim(f.h, f.bot))!;
  await finish(f.h, run);
  const main = await post(f.h, f.room);
  const state = JSON.parse(
    await readFile(path.join(f.h.root, "state.json"), "utf8"),
  ) as State;
  const bad = structuredClone(state),
    room = Object.values(bad.owners)[0]!.rooms.find((r) => r.id === f.room)!;
  const output = room.messages.find((m) => m.authorId === f.bot)!;
  output.threadRootId = null;
  expect(() => validateState(bad)).toThrow("INVALID_STORE");
  for (const entry of [
    { rootId: root.id, readSeq: main.seq, following: false },
    { rootId: randomUUID(), readSeq: "0", following: false },
    { rootId: root.id, readSeq: "0", following: "yes" },
  ]) {
    const corrupt = structuredClone(state),
      target = Object.values(corrupt.owners)[0]!.rooms.find(
        (r) => r.id === f.room,
      )!;
    Object.assign(target, {
      threadReads: {
        [f.human]: {
          [entry.rootId]: {
            readSeq: entry.readSeq,
            following: entry.following,
          },
        },
      },
    });
    expect(() => validateState(corrupt)).toThrow("INVALID_STORE");
  }
  expect(() => validateState(state)).not.toThrow();
});

test("同一账号的群通知设置跨设备同步，不改变已读进度和话题关注", async () => {
  const { h, room, bot } = await fixture();
  const path = `/conversations/${room}`;
  const root = await post(h, room);
  const change = (fields: Record<string, unknown>, actor?: string) =>
    h.call(path + "/read", "POST", { operationId: randomUUID(), readSeq: "0", ...fields }, actor);
  const reads = async () => (
    (await h.call(path + "/snapshot", "GET", undefined, undefined, "one:b")).data as unknown as { reads: ReadState[] }
  ).reads;
  expect((await h.call("/me")).data).toMatchObject({ capabilities: { groupNotificationSettings: 1 } });
  expect((await change({ readSeq: root.seq })).status).toBe(200);
  expect((await change({ threadRootId: root.id, following: true })).status).toBe(200);
  expect((await reads())[0]).toEqual({ thread_key: "main", read_seq: root.seq });
  for (const mode of ["mentions", "none", "all"] as const) {
    expect((await change({ notificationMode: mode })).status).toBe(200);
    expect((await change({ readSeq: "0" })).status).toBe(200);
    expect(await reads()).toEqual([
      { thread_key: "main", read_seq: root.seq, muted: mode === "none", notification_scope: mode === "none" ? null : mode },
      { thread_key: root.id, read_seq: "0", following: true },
    ]);
  }
  expect((await change({ notificationMode: "none" }, bot)).status).toBe(403);
  expect((await change({ notificationMode: "none", threadRootId: root.id })).status).toBe(400);
  expect((await change({ notificationMode: ["mentions"] })).status).toBe(400);
  expect((await change({ notificationMode: "mentions", muted: false })).status).toBe(501);
  expect((await reads())[0]).toMatchObject({ muted: false, notification_scope: "all" });
});

test("按序号向前追读不跨过首批 100 条，普通历史仍倒序，主群、话题与混合游标隔离", async () => {
  const { h, room } = await fixture();
  const root = await post(h, room);
  const thread = await post(h, room, root.id);
  const next = await post(h, room);
  const route = "/conversations/" + room + "/messages?";
  const all = [next];
  for (let i = 0; i < 100; i++) all.push(await post(h, room));
  const rows = async (params: string) => {
    const response = await h.call(route + params);
    expect(response.status).toBe(200);
    return (response.data as unknown as Message[]).map(m => m.id);
  };
  expect(await rows("after=" + root.seq)).toEqual(all.slice(0, 100).map(m => m.id));
  expect(await rows("after=" + all[99]!.seq)).toEqual([all[100]!.id]);
  expect(await rows("after=" + all[100]!.seq)).toEqual([]);
  expect(await rows("after=0&limit=2")).toEqual([root.id, next.id]);
  expect(await rows("after=" + root.seq + "&limit=0")).toEqual([]);
  for (const bad of ["limit=0", "after=0&limit=", "after=bad&limit=0", "before=10&after=0&limit=0"])
    expect((await h.call(route + bad)).status).toBe(400);
  expect(await rows("after=" + root.seq + "&before=" + all[1]!.seq)).toEqual([next.id]);
  expect(await rows("all=true&after=" + root.seq + "&limit=2")).toEqual([thread.id, next.id]);
  expect(await rows("threadRootId=" + root.id + "&after=" + thread.seq)).toEqual([]);
  expect(await rows("before=" + all[1]!.seq)).toEqual([next.id, root.id]);
  expect(await rows("limit=2")).toEqual([all[100]!.id, all[99]!.id]);
  for (const value of ["", "-1", "1.1", "invalid"])
    expect((await h.call(route + "after=" + value)).status).toBe(400);
});

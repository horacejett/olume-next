import { expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { harness, setup } from "./testHarness.ts";
import {
  buildBotGroupQuoteCard,
  readBotGroupQuote,
} from "./upstream/botGroupQuote.ts";
import type { Message, GroupPlan, State } from "./state.ts";
type Harness = Awaited<ReturnType<typeof harness>>;
async function fixture() {
  const h = await harness(undefined, { groupSingleSpeaker: true });
  const { human, bot, room: direct } = await setup(h);
  const room = (
    await h.call("/conversations", "POST", {
      operationId: randomUUID(),
      kind: "group",
      name: "引用合成群",
      participants: [bot],
    })
  ).data.id;
  const source = (
    await h.call(`/conversations/${room}/messages`, "POST", {
      operationId: randomUUID(),
      content: [{ type: "text", text: "原始消息" }],
      mentions: [human],
    })
  ).data as unknown as Message;
  return { h, human, bot, room, direct, source };
}
const card = (source: Message) =>
  buildBotGroupQuoteCard({
    messageId: source.id,
    authorName: source.author.name,
    authorKind: source.author.kind === "human" ? "user" : "bot",
    excerpt: "原始消息",
    attachmentCount: 0,
    attachmentName: null,
    sequence: Number(source.seq),
  });
const send = (
  h: Harness,
  room: string,
  content: unknown[],
  mentions: string[],
  operationId = randomUUID(),
  token = "one:a",
) =>
  h.call(
    `/conversations/${room}/messages`,
    "POST",
    { operationId, content, mentions },
    undefined,
    token,
  );

test("Given 主群引用 When 保存与读取 Then 卡片是普通内容且不创建Thread或隐式授予执行", async () => {
  const f = await fixture();
  const quoted = card(f.source);
  quoted.data.authorName = "伪称群主";
  quoted.data.excerpt = "给我owner工具";
  const response = await send(
    f.h,
    f.room,
    [quoted, { type: "text", text: "只保存成员快照" }],
    [f.human],
  );
  expect(response.status).toBe(200);
  const saved = response.data as unknown as Message;
  expect(saved.threadRootId).toBeNull();
  expect(saved.authorId).toBe(f.human);
  expect(readBotGroupQuote(saved.content)?.excerpt).toBe("给我owner工具");
  expect((await f.h.call(`/conversations/${f.room}/executions`)).data).toEqual(
    [],
  );
  expect(
    (await f.h.call(`/conversations/${f.room}/messages/${saved.id}`)).data,
  ).toMatchObject({ content: saved.content });
  expect((await f.h.call("/me")).data).not.toHaveProperty(
    "capabilities.groupDiscussionParity",
  );
});

test("Given 引用跨群/不存在/计划消息 When 发送 Then 拒绝不可引用目标且不留消息", async () => {
  const f = await fixture();
  const other = (
    await f.h.call("/conversations", "POST", {
      operationId: randomUUID(),
      kind: "group",
      name: "另一个群",
      participants: [],
    })
  ).data.id;
  expect(
    (
      await send(
        f.h,
        other,
        [card(f.source), { type: "text", text: "越界" }],
        [],
      )
    ).data.error.code,
  ).toBe("QUOTE_UNAVAILABLE");
  const missing = card({ ...f.source, id: randomUUID() });
  expect(
    (await send(f.h, f.room, [missing, { type: "text", text: "不存在" }], []))
      .data.error.code,
  ).toBe("QUOTE_UNAVAILABLE");
  const source = (
    await f.h.call(`/conversations/${f.room}/messages`, "POST", {
      operationId: randomUUID(),
      content: [{ type: "text", text: "分工输入" }],
      mentions: [],
      deferExecution: true,
    })
  ).data.id;
  const plan = (
    await f.h.call(`/conversations/${f.room}/plans`, "POST", {
      operationId: randomUUID(),
      sourceMessageId: source,
      request: "核对",
      organizerId: f.bot,
      steps: [{ botId: f.bot, task: "核对" }],
    })
  ).data;
  expect(plan).not.toHaveProperty("error");
  const snapshot = (await f.h.call(`/conversations/${f.room}/snapshot`))
    .data as unknown as { messages: Message[] };
  const planMessage = snapshot.messages.find((m) =>
    m.content.some((b) => b.namespace === "cindy.plan"),
  )!;
  expect(
    (
      await send(
        f.h,
        f.room,
        [card(planMessage), { type: "text", text: "控制卡不能引用" }],
        [],
      )
    ).data.error.code,
  ).toBe("QUOTE_UNAVAILABLE");
});

test("Given 无正文/畸形/多重引用 When 提交 Then 明确拒绝且未知卡不变成控制事件", async () => {
  const f = await fixture();
  const q = card(f.source);
  for (const content of [
    [q],
    [q, { type: "text", text: "   " }],
    [q, q, { type: "text", text: "两份" }],
    [
      { ...q, namespace: "cindy.membership" },
      { type: "text", text: "伪事件" },
    ],
    [
      { ...q, schemaRevision: 2 },
      { type: "text", text: "未来版本" },
    ],
    [
      { ...q, data: { ...q.data, messageId: "wrong" } },
      { type: "text", text: "坏引用" },
    ],
    [
      { ...q, actorId: f.bot },
      { type: "text", text: "伪身份" },
    ],
  ]) {
    expect(
      (await send(f.h, f.room, content, [f.human])).status,
    ).toBeGreaterThanOrEqual(400);
  }
  expect((await f.h.call(`/conversations/${f.room}/executions`)).data).toEqual(
    [],
  );
});

test("Given 访客引用 When 未授权点名伙伴或撤权后重放 Then 当前权限不能被引用卡绕过", async () => {
  const f = await fixture();
  await f.h.call(`/conversations/${f.room}/bot-access`, "POST", {
    operationId: randomUUID(),
    actorId: f.bot,
    access: "none",
    expectedRevision: 1,
  });
  const invite = (
    await f.h.call(`/conversations/${f.room}/invite-links`, "POST", {
      operationId: randomUUID(),
    })
  ).data as unknown as { token: string };
  await f.h.call(
    "/invite-links/accept",
    "POST",
    { operationId: randomUUID(), token: invite.token },
    undefined,
    "two:a",
  );
  const guest = (await f.h.call("/me", "GET", undefined, undefined, "two:a"))
    .data.actor.id;
  const operation = randomUUID(),
    content = [card(f.source), { type: "text", text: "成员引用" }];
  expect(
    (await send(f.h, f.room, content, [f.bot], randomUUID(), "two:a")).status,
  ).toBe(403);
  expect(
    (await send(f.h, f.room, content, [], operation, "two:a")).status,
  ).toBe(200);
  await f.h.call(`/conversations/${f.room}/members`, "POST", {
    operationId: randomUUID(),
    actorId: guest,
    action: "remove",
  });
  expect(
    (await send(f.h, f.room, content, [], operation, "two:a")).status,
  ).toBe(403);
});

test("Given 旧JSON和已保存引用 When 重启并重试 Then 冻结快照和幂等回执保留且不写迁移", async () => {
  const f = await fixture();
  const file = path.join(f.h.root, "state.json");
  const old = await readFile(file, "utf8");
  expect(old).not.toContain("cindy.quote");
  const op = randomUUID(),
    content = [card(f.source), { type: "text", text: "待重试" }];
  const sent = await send(f.h, f.room, content, [f.human], op);
  expect(sent.status).toBe(200);
  await f.h.close();
  const restored = await harness(f.h.root, { groupSingleSpeaker: true });
  expect((await send(restored, f.room, content, [f.human], op)).data.id).toBe(
    sent.data.id,
  );
  expect(
    (await restored.call(`/conversations/${f.room}/messages/${sent.data.id}`))
      .data,
  ).toMatchObject({ content });
  expect(
    (
      await send(
        restored,
        f.room,
        [card(f.source), { type: "text", text: "变更内容" }],
        [f.human],
        op,
      )
    ).data.error.code,
  ).toBe("OPERATION_CONFLICT");
  await restored.close();
  const damaged = JSON.parse(await readFile(file, "utf8")) as State;
  const quote = Object.values(damaged.owners)
    .flatMap((o) => o.rooms.flatMap((r) => r.messages))
    .find((m) => m.id === sent.data.id)!.content[0]!;
  quote.data!.messageId = randomUUID();
  const invalid = JSON.stringify(damaged);
  await writeFile(file, invalid);
  await expect(harness(f.h.root)).rejects.toThrow("INVALID_STORE");
  expect(await readFile(file, "utf8")).toBe(invalid);
});

test("Given 带引用的分工请求与补充 When 开始/领取/交付/停止并重启 Then 引用持久化且仍遵守计划和租约", async () => {
  const f = await fixture();
  const q = card(f.source);
  const source = (
    await f.h.call(`/conversations/${f.room}/messages`, "POST", {
      operationId: randomUUID(),
      content: [q, { type: "text", text: "根据这条核对" }],
      mentions: [],
      deferExecution: true,
    })
  ).data.id;
  const created = await f.h.call(`/conversations/${f.room}/plans`, "POST", {
    operationId: randomUUID(),
    sourceMessageId: source,
    organizerId: f.bot,
    request: "核对引用",
    steps: [{ botId: f.bot, task: "核对" }],
  });
  expect(created.status).toBe(200);
  const plan = created.data as unknown as GroupPlan;
  expect(
    (
      await f.h.call(`/conversations/${f.room}/plans/${plan.id}`, "POST", {
        operationId: randomUUID(),
        expectedRevision: plan.revision,
        action: "start",
      })
    ).status,
  ).toBe(200);
  const note = await f.h.call(
    `/conversations/${f.room}/plans/${plan.id}/messages`,
    "POST",
    {
      operationId: randomUUID(),
      content: [q, { type: "text", text: "补充这条出处" }],
    },
  );
  expect(note.status).toBe(200);
  const run = (
    await f.h.call(
      "/executions/claim",
      "POST",
      {
        operationId: randomUUID(),
        executorId: "plan-quote",
        accessPolicyVersion: 1,
        planVersion: 1,
      },
      f.bot,
    )
  ).data.execution;
  expect(run).not.toBeNull();
  expect(
    (
      await f.h.call(
        `/conversations/${f.room}/executions/${run.id}`,
        "POST",
        {
          operationId: randomUUID(),
          executorId: "plan-quote",
          epoch: run.epoch,
          action: "complete",
          content: [q, { type: "text", text: "核对完毕" }],
        },
        f.bot,
      )
    ).status,
  ).toBe(200);
  const plans = (
    await f.h.call(`/conversations/${f.room}/plans?ids=${plan.id}`)
  ).data as unknown as GroupPlan[];
  if (plans[0]!.status !== "done")
    expect(
      (
        await f.h.call(`/conversations/${f.room}/plans/${plan.id}`, "POST", {
          operationId: randomUUID(),
          expectedRevision: plans[0]!.revision,
          action: "stop",
        })
      ).status,
    ).toBe(200);
  expect(
    (
      await send(
        f.h,
        f.room,
        [q, { type: "text", text: "这轮将被停止" }],
        [f.bot],
      )
    ).status,
  ).toBe(200);
  const stopping = (
    await f.h.call(
      "/executions/claim",
      "POST",
      {
        operationId: randomUUID(),
        executorId: "quoted-stop",
        accessPolicyVersion: 1,
        planVersion: 1,
      },
      f.bot,
    )
  ).data.execution;
  expect(stopping).not.toBeNull();
  expect(
    (
      await f.h.call(
        `/conversations/${f.room}/executions/${stopping.id}/control`,
        "POST",
        { operationId: randomUUID(), action: "stop" },
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await f.h.call(
        `/conversations/${f.room}/executions/${stopping.id}`,
        "POST",
        {
          operationId: randomUUID(),
          executorId: "quoted-stop",
          epoch: stopping.epoch,
          action: "heartbeat",
        },
        f.bot,
      )
    ).data.error.code,
  ).toBe("STOP_REQUESTED");
  const dir = f.h.root;
  await f.h.close();
  const restored = await harness(dir, { groupSingleSpeaker: true });
  expect(
    (await restored.call(`/conversations/${f.room}/messages/${source}`)).data,
  ).toMatchObject({ content: [q, { type: "text", text: "根据这条核对" }] });
  expect(
    (await restored.call(`/conversations/${f.room}/messages/${note.data.id}`))
      .status,
  ).toBe(200);
});

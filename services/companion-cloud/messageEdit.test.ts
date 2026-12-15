import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import {
  guestClaim,
  guestFinish,
  guestFixture,
  guestPost,
} from "./guestTestHarness.ts";
import type { Execution, Message } from "./state.ts";
import { harness, setup } from "./testHarness.ts";
import { buildBotGroupQuoteCard } from "./upstream/botGroupQuote.ts";

type H = Awaited<ReturnType<typeof harness>>;
const text = (value: string) => ({ type: "text", text: value });
const edit = (value: string, expectedRevision = 1) => ({
  operationId: randomUUID(),
  expectedRevision,
  content: [text(value)],
});

async function fixture(groupSingleSpeaker = false) {
  const h = await harness(undefined, { groupSingleSpeaker });
  const { human, bot } = await setup(h);
  const group = await h.call("/conversations", "POST", {
    operationId: randomUUID(),
    kind: "group",
    name: "编辑合成群",
    participants: [bot],
  });
  expect(group.status).toBe(200);
  const room = group.data.id;
  const post = async (extra: Record<string, unknown> = {}) => {
    const result = await guestPost(h, room, bot, "one:a", extra);
    expect(result.status).toBe(200);
    return result.data as unknown as Message;
  };
  return { h, room, human, bot, post };
}

async function claim(h: H, bot: string) {
  const result = await guestClaim(h, bot);
  expect(result.status).toBe(200);
  return result.data.execution as unknown as Execution | null;
}

function expectRejected(result: { status: number }) {
  expect(result.status).toBeGreaterThanOrEqual(400);
  expect(result.status).toBeLessThan(500);
}

async function complete(h: H, run: Execution, reply: string) {
  const result = await guestFinish(h, run, "complete", {
    content: [text(reply)],
  });
  expect(result.status).toBe(200);
}

test("Given 群话题内自己的消息 When 跨设备编辑、冲突并重启重放 Then 原位更新且只通知一次", async () => {
  const { h, room, human, post } = await fixture();
  const root = await post({ mentions: [human] });
  const reply = await post({ threadRootId: root.id, mentions: [human] });
  const route = `/conversations/${room}/messages/${reply.id}`;
  const reaction = await h.call(`${route}/reactions`, "POST", {
    operationId: randomUUID(),
    emoji: "👍",
    present: true,
  });
  expect(reaction.status).toBe(200);
  const { cursor } = (await h.call(`/conversations/${room}/snapshot`))
    .data as unknown as { cursor: string };
  const patch = edit("修订后的消息");
  const result = await h.call(route, "PATCH", patch, undefined, "one:b");
  expect(result).toMatchObject({
    status: 200,
    data: { id: reply.id, revision: 2 },
  });
  expect(await h.call(route, "PATCH", edit("并发覆盖"))).toMatchObject({
    status: 409,
    data: { error: { code: "REVISION_CONFLICT" } },
  });
  expect(
    await h.call(route, "PATCH", { ...patch, content: [text("改参重放")] }),
  ).toMatchObject({
    status: 409,
    data: { error: { code: "OPERATION_CONFLICT" } },
  });
  await h.close();
  const restored = await harness(h.root);
  expect(await restored.call(route, "PATCH", patch)).toEqual(result);
  expect((await restored.call(route)).data).toMatchObject({
    id: reply.id,
    seq: reply.seq,
    createdAt: reply.createdAt,
    authorId: human,
    threadRootId: root.id,
    mentions: [human],
    reactions: [{ emoji: "👍", count: 1, me: true }],
    revision: 2,
    content: patch.content,
  });
  const changes = await restored.call(
    `/changes?scope=conversation:${room}&after=${cursor}`,
  );
  expect(changes.data).toMatchObject({
    changes: [
      {
        type: "message.updated",
        entityId: reply.id,
        data: { revision: 2, threadRootId: root.id },
      },
    ],
  });
  const archive = await restored.call(`/conversations/${room}`, "PATCH", {
    operationId: randomUUID(),
    expectedRevision: 1,
    archived: true,
  });
  expect(archive.status).toBe(200);
  expect(await restored.call(route, "PATCH", patch)).toMatchObject({
    status: 409,
    data: { error: { code: "CONVERSATION_ARCHIVED" } },
  });
});

test("Given 访客作者 When 群主或伙伴代改、原作者被移除后重放 Then 只有在群的本人可改", async () => {
  const { h, room, human, bot, guest } = await guestFixture();
  const sent = await guestPost(h, room, human);
  expect(sent.status).toBe(200);
  const route = `/conversations/${room}/messages/${sent.data.id}`;
  const patch = edit("访客自己的修订");
  expect((await h.call(route, "PATCH", patch)).status).toBe(403);
  expect((await h.call(route, "PATCH", patch, bot)).status).toBe(403);
  const asGuest = () => h.call(route, "PATCH", patch, undefined, "two:a");
  expect((await asGuest()).status).toBe(200);
  const removed = await h.call(`/conversations/${room}/members`, "POST", {
    operationId: randomUUID(),
    actorId: guest,
    action: "remove",
  });
  expect(removed.status).toBe(200);
  expect((await asGuest()).status).toBe(403);
  expect((await h.call(route)).data).toMatchObject({
    authorId: guest,
    revision: 2,
    content: patch.content,
  });
});

test("Given 入群通知署名为本人 When 本人提交普通正文 Then 系统消息仍只读", async () => {
  const { h, room, guest } = await guestFixture();
  const route = `/conversations/${room}/messages`;
  const messages = (await h.call(route)).data as unknown as Message[];
  const joined = messages.find((m) => m.origin === "system")!;
  expect(joined.authorId).toBe(guest);
  const target = `${route}/${joined.id}`;
  expectRejected(
    await h.call(target, "PATCH", edit("替换系统通知"), undefined, "two:a"),
  );
  expect((await h.call(target)).data).toMatchObject({
    origin: "system",
    content: joined.content,
  });
});

test("Given 正在执行的请求 When 版本错误或提交越界字段 Then 拒绝编辑且不误停执行", async () => {
  const { h, room, human, bot, post } = await fixture();
  const source = await post();
  const run = (await claim(h, bot))!;
  const route = `/conversations/${room}/messages/${source.id}`;
  const original = await h.call(route);
  expect(
    (await h.call(route, "PATCH", edit(source.content[0]!.text!))).data,
  ).toEqual({ id: source.id, revision: 1 });
  expect(await h.call(route, "PATCH", edit("不匹配的版本", 2))).toMatchObject({
    status: 409,
    data: { error: { code: "REVISION_CONFLICT" } },
  });
  for (const invalid of [
    edit("   "),
    edit("字".repeat(8001)),
    { ...edit("非法版本"), expectedRevision: "1" },
    { ...edit("改接收人"), mentions: [human] },
    { ...edit("改话题"), threadRootId: randomUUID() },
  ]) {
    expectRejected(await h.call(route, "PATCH", invalid));
  }
  expect(await h.call(route)).toEqual(original);
  await complete(h, run, "仍可交付");
});

test("Given 同一伙伴在主群和话题执行 When 编辑主群请求再显式继续 Then 只停原执行，继续重试只派发一次", async () => {
  const { h, room, bot, post } = await fixture();
  const source = await post();
  const old = (await claim(h, bot))!;
  expect(old.source_message_id).toBe(source.id);
  const other = await post({ threadRootId: source.id });
  const sibling = (await claim(h, bot))!;
  expect(sibling.source_message_id).toBe(other.id);
  const route = `/conversations/${room}/messages/${source.id}`;
  const patch = edit("使用修订后的问题");
  expect((await h.call(route, "PATCH", patch)).status).toBe(200);
  const executions = await h.call(`/conversations/${room}/executions`);
  expect(executions.data).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: old.id, status: "stopping" }),
      expect.objectContaining({ id: sibling.id, status: "running" }),
    ]),
  );
  expect((await guestFinish(h, sibling, "heartbeat")).status).toBe(200);
  for (const action of ["heartbeat", "complete"]) {
    const late = await guestFinish(
      h,
      old,
      action,
      action === "complete" ? { content: [text("过期回复")] } : {},
    );
    expect(late).toMatchObject({
      status: 409,
      data: { error: { code: "STOP_REQUESTED" } },
    });
  }
  const request = { operationId: randomUUID() };
  const resume = () => h.call(`${route}/continue`, "POST", request);
  expect(await resume()).toMatchObject({
    status: 409,
    data: { error: { code: "DISCUSSION_ACTIVE" } },
  });
  expect((await guestFinish(h, old, "cancel")).status).toBe(200);
  expect(await claim(h, bot)).toBeNull();
  const resumed = await resume();
  expect(resumed.status).toBe(200);
  expect(await resume()).toEqual(resumed);
  const next = (await claim(h, bot))!;
  expect(next.source_message_id).toBe(source.id);
  expect(next.id).not.toBe(old.id);
  expect((await h.call(route, "PATCH", patch)).status).toBe(200);
  await complete(h, next, "新回复");
  expect(await claim(h, bot)).toBeNull();
  expect((await h.call(`/conversations/${room}/messages`)).data).toMatchObject([
    { authorId: bot, content: [text("新回复")] },
    { id: source.id, content: patch.content },
  ]);
});

test("Given 两条排队请求 When 编辑第一条 Then 第二条照常领取且第一条不会自动重跑", async () => {
  const { h, room, bot, post } = await fixture();
  const first = await post();
  const second = await post();
  const route = `/conversations/${room}/messages/${first.id}`;
  expect((await h.call(route, "PATCH", edit("新问题"))).status).toBe(200);
  const next = (await claim(h, bot))!;
  expect(next.source_message_id).toBe(second.id);
  await complete(h, next, "第二条回复");
  expect(await claim(h, bot)).toBeNull();
});

test.each([false, true])(
  "Given 单发言=%s 的延期请求 When 编辑后重启并超时 Then 仅显式继续会派发",
  async (groupSingleSpeaker) => {
    const { h, room, bot, post } = await fixture(groupSingleSpeaker);
    const source = await post({ deferExecution: true });
    const route = `/conversations/${room}/messages/${source.id}`;
    expect((await h.call(route, "PATCH", edit("新的延期问题"))).status).toBe(
      200,
    );
    const latePlan = await h.call(`/conversations/${room}/plans`, "POST", {
      operationId: randomUUID(),
      sourceMessageId: source.id,
      organizerId: bot,
      request: "旧问题的迟到计划",
      steps: [{ botId: bot, task: "旧任务" }],
    });
    expect(latePlan).toMatchObject({
      status: 409,
      data: { error: { code: "PLAN_CLOSED" } },
    });
    await h.close();
    const restored = await harness(h.root, { groupSingleSpeaker });
    restored.advance(121000);
    expect(await claim(restored, bot)).toBeNull();
    const resumed = await restored.call(`${route}/continue`, "POST", {
      operationId: randomUUID(),
    });
    expect(resumed.status).toBe(200);
    expect(await claim(restored, bot)).toMatchObject({
      source_message_id: source.id,
    });
  },
);

test("Given 引用与已上传附件 When 编辑正文 Then 禁止改写快照或附件且允许只保留附件与引用", async () => {
  const { h, room, human } = await guestFixture({
    objects: { publicBaseUrl: "https://objects.test" },
  });
  const base = `/conversations/${room}`;
  const prepared = await h.call(`${base}/media`, "POST", {
    operationId: randomUUID(),
    name: "示例.txt",
    type: "text/plain",
    size: 5,
  });
  expect(prepared.status).toBe(200);
  const file = prepared.data as unknown as { id: string; uploadUrl: string };
  const target = new URL(file.uploadUrl);
  const upload = await fetch(h.url + target.pathname + target.search, {
    method: "PUT",
    headers: { "Content-Type": "text/plain" },
    body: "hello",
  });
  expect(upload.status).toBe(200);
  const sealed = await h.call(`${base}/media/${file.id}/complete`, "POST", {
    operationId: randomUUID(),
  });
  expect(sealed.status).toBe(200);
  const original = await guestPost(h, room, human);
  expect(original.status).toBe(200);
  const source = original.data as unknown as Message;
  const quote = buildBotGroupQuoteCard({
    messageId: source.id,
    authorName: source.author.name,
    authorKind: "user",
    excerpt: source.content[0].text!,
    attachmentCount: 0,
    attachmentName: null,
    sequence: Number(source.seq),
  });
  const media = { type: "media", mediaId: file.id, caption: "示例.txt" };
  const sent = await guestPost(h, room, human, "one:a", {
    content: [quote, text("旧说明"), media],
  });
  expect(sent.status).toBe(200);
  const route = `${base}/messages/${sent.data.id}`;
  const replace = (content: unknown[], expectedRevision = 1) =>
    h.call(route, "PATCH", {
      operationId: randomUUID(),
      expectedRevision,
      content,
    });
  for (const invalid of [
    [quote, text("删附件")],
    [text("删引用"), media],
    [quote, text("改文件名"), { ...media, caption: "另一份.txt" }],
    [
      { ...quote, data: { ...quote.data, excerpt: "伪造" } },
      text("新说明"),
      media,
    ],
  ]) {
    expectRejected(await replace(invalid));
  }
  const updated = [quote, text("新说明"), media];
  expect((await replace(updated)).status).toBe(200);
  expect((await h.call(route)).data).toMatchObject({
    revision: 2,
    content: updated,
  });
  expect((await replace([quote, media], 2)).status).toBe(200);
  expect((await h.call(route)).data).toMatchObject({
    revision: 3,
    content: [quote, media],
  });
  expect((await h.call(`${base}/media/${file.id}`)).status).toBe(200);
});

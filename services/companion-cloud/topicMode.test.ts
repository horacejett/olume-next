import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { guestFixture } from "./guestTestHarness.ts";
import { act, claim, finish, group, sharedFixture, stored, written, type H } from "./sharedPlanTestHarness.ts";
import { validateState, type Execution, type Message } from "./state.ts";
import { harness } from "./testHarness.ts";
import { buildBotGroupThreadShareCard } from "./upstream/threadShare.ts";
import { readBotGroupChatModeChangeEvent } from "./upstream/topicMode.ts";

const enabled = { groupSingleSpeaker: true, groupTopicMode: true };
const body = [{ type: "text", text: "合成首帖" }];
function api(h: H, room: string) {
  const route = "/conversations/" + room;
  const snapshot = async () => (await h.call(route + "/snapshot")).data as unknown as {
    room: { revision: number; chat_mode?: string; chat_mode_changed_seq?: string }; messages: Message[];
  };
  return {
    route, snapshot,
    async change(patch: object, account = "one:a") {
      const expectedRevision = (await snapshot()).room.revision;
      return h.call(route, "PATCH", { operationId: randomUUID(), expectedRevision, ...patch }, undefined, account);
    },
    post: (extra: object = {}, account = "one:a") => h.call(route + "/messages", "POST", {
      operationId: randomUUID(), content: body, ...extra,
    }, undefined, account),
    lock: (id: string, locked: boolean, account = "one:a", operationId = randomUUID()) =>
      h.call(route + "/messages/" + id + "/lock", "PATCH", { operationId, locked }, undefined, account),
  };
}

test("话题权限只约束发帖，管理员可锁定，降权后同一操作也不可重放，切回仍能解锁", async () => {
  const { h, room, human, guest } = await guestFixture(enabled);
  const { route, change, snapshot, post, lock } = api(h, room);
  expect((await h.call("/me")).data).toMatchObject({ capabilities: { groupTopicMode: 1, groupTopicLock: 1 } });
  const before = (await snapshot()).room.revision;
  const patch = { chatMode: "topic", topicPostPermission: "managers", responseMode: "mentioned" };
  expect((await change(patch, "two:a")).status).toBe(403);
  expect((await change(patch)).data).toMatchObject({
    chat_mode: "topic", topic_post_permission: "managers", response_mode: "mentioned", revision: before + 1,
  });
  expect((await change({ chatMode: "standard", expectedRevision: before })).data.error.code).toBe("REVISION_CONFLICT");
  const switched = await snapshot();
  const modeChange = switched.messages.find(m => m.seq === switched.room.chat_mode_changed_seq)!;
  expect(readBotGroupChatModeChangeEvent(modeChange)).toMatchObject({ chatMode: "topic" });
  expect(modeChange.authorId).toBe(human);
  expect((await post({}, "two:a")).data.error.code).toBe("TOPIC_POST_FORBIDDEN");
  const first = await post({ title: "  项目\n跟进  " });
  expect(first.data).toMatchObject({ entry_mode: "topic", title: "项目 跟进" });
  const root = first.data.id;
  expect((await h.call(route + "/search?q=" + encodeURIComponent("项目 跟进"))).data).toMatchObject([{ id: root }]);
  const reply = await post({ threadRootId: root }, "two:a");
  expect(reply.status).toBe(200);
  const share = buildBotGroupThreadShareCard({ messageId: reply.data.id, threadRootId: root, authorName: "测试", text: "回复" });
  expect((await post({ content: [share], mentions: [human] })).data.error.code).toBe("THREAD_SHARE_FORBIDDEN");
  expect((await lock(root, true, "two:a")).data.error.code).toBe("TOPIC_LOCK_FORBIDDEN");
  expect((await lock(reply.data.id, true)).status).toBe(403);
  expect((await lock(modeChange.id, true)).status).toBe(403);
  const role = (value: string) => h.call(route + "/members", "POST", {
    operationId: randomUUID(), action: "role", actorId: guest, role: value,
  });
  expect((await role("admin")).status).toBe(200);
  expect((await post({}, "two:a")).status).toBe(200);
  const op = randomUUID();
  expect((await lock(root, true, "two:a", op)).status).toBe(200);
  expect((await lock(root, true, "two:a", op)).status).toBe(200);
  expect((await role("member")).status).toBe(200);
  expect((await lock(root, true, "two:a", op)).status).toBe(403);
  expect((await post({ threadRootId: root })).data.error.code).toBe("TOPIC_LOCKED");
  const damaged = await stored(h);
  const locked = group(damaged, room).messages.find(message => message.id === root)!;
  locked.lockedBy = randomUUID();
  expect(() => validateState(damaged)).toThrow();
  expect((await h.call(route + "/messages/" + root)).data).toMatchObject({ locked: true, lockedBy: guest });
  expect((await change({ chatMode: "standard" })).status).toBe(200);
  expect((await post({ threadRootId: root }, "two:a")).status).toBe(409);
  expect((await lock(root, false)).status).toBe(200);
  expect((await post({ threadRootId: root }, "two:a")).status).toBe(200);
  expect((await lock(root, true)).status).toBe(403);
  const edit = (title: string | null, expectedRevision: number) => h.call(route + "/messages/" + root, "PATCH", {
    operationId: randomUUID(), expectedRevision, content: body, title,
  });
  expect((await edit("修订标题", 1)).status).toBe(200);
  expect((await edit(null, 2)).status).toBe(200);
  expect((await h.call(route + "/messages/" + root)).data).toMatchObject({ title: null, revision: 3 });
  expect((await change({ chatMode: "topic" })).status).toBe(200);
  expect((await post({}, "two:a")).status).toBe(403);
  validateState(await stored(h));
});

test("两个话题并行、普通讨论不误唤醒。锁定与模式切换不干预已接单的 BOT", async () => {
  const { h, room, bot } = await guestFixture(enabled);
  const { change, post, lock, route } = api(h, room);
  expect((await change({ chatMode: "topic", responseMode: "all" })).status).toBe(200);
  const roots = [(await post()).data.id, (await post({ mentions: [bot] })).data.id];
  const runs: Execution[] = [];
  for (const root of roots) {
    const run = (await claim(h, bot, "one:a")).data.execution as unknown as Execution;
    expect(run).toMatchObject({ source_message_id: root, target_thread_root_id: root });
    runs.push(run);
  }
  expect((await post({ threadRootId: roots[0] })).status).toBe(200);
  expect((await lock(roots[0]!, true)).status).toBe(200);
  expect((await h.call(route + "/messages/" + roots[0] + "/continue", "POST", {
    operationId: randomUUID(),
  })).data.error.code).toBe("TOPIC_LOCKED");
  const damaged = await stored(h);
  validateState(damaged);
  group(damaged, room).executions.find(e => e.id === runs[0]!.id)!.target_thread_root_id = roots[1]!;
  expect(() => validateState(damaged)).toThrow();
  expect((await change({ chatMode: "standard" })).status).toBe(200);
  for (const run of runs) {
    expect((await finish(h, run, "one:a")).status).toBe(200);
    const page = (await h.call(route + "/messages?threadRootId=" + run.source_message_id)).data;
    expect(page).toContainEqual(expect.objectContaining({ authorId: bot, threadRootId: run.source_message_id }));
  }
  expect((await claim(h, bot, "one:a")).data.execution).toBeNull();
  validateState(await stored(h));
  await h.close();
  const back = await harness(h.root, { groupSingleSpeaker: true });
  expect((await back.call("/me")).data).not.toHaveProperty("capabilities.groupTopicMode");
  const fallback = api(back, room);
  expect((await fallback.change({ chatMode: "topic" })).status).toBe(501);
  expect((await fallback.post({ threadRootId: roots[0] })).data.error.code).toBe("TOPIC_LOCKED");
  expect((await fallback.lock(roots[0]!, false)).status).toBe(200);
});

test("升级前已排队的普通消息保留主线，新话题追问须点名，锁定不清空在途回答", async () => {
  const previous = await guestFixture({ groupSingleSpeaker: true });
  const { room, bot } = previous;
  const legacy = api(previous.h, room);
  const question = await legacy.post({ mentions: [bot] });
  expect((await legacy.change({ chatMode: "topic" })).status).toBe(501);
  await previous.h.close();

  const h = await harness(previous.h.root, enabled);
  const { change, route, post, lock } = api(h, room);
  expect((await change({ chatMode: "topic", responseMode: "mentioned" })).status).toBe(200);
  const root = (await post()).data.id;
  const follow = await post({ threadRootId: root, mentions: [bot] });
  expect((await lock(root, true)).status).toBe(200);
  const run = async () => (await claim(h, bot, "one:a")).data.execution as unknown as Execution;
  const old = await run();
  expect(old).toMatchObject({ source_message_id: question.data.id, target_thread_root_id: null });
  const topic = await run();
  expect(topic).toMatchObject({ source_message_id: follow.data.id, target_thread_root_id: root });
  for (const task of [old, topic]) expect((await finish(h, task, "one:a")).status).toBe(200);
  expect((await h.call(route + "/messages")).data).toContainEqual(expect.objectContaining({ authorId: bot, threadRootId: null, entry_mode: "standard" }));
  expect((await h.call(route + "/messages?threadRootId=" + root)).data)
    .toContainEqual(expect.objectContaining({ authorId: bot, threadRootId: root }));
  validateState(await stored(h));
});

test("切入话题模式后，旧端不能再向主线分工卡补发消息，已接单的分工仍可完成", async () => {
  const fixture = await sharedFixture(enabled);
  const { h, room, external } = fixture;
  const { route, change } = api(h, room);
  const plan = await written(fixture);
  expect((await act(h, room, plan, "start")).status).toBe(200);
  const run = (await claim(h, external)).data.execution as unknown as Execution;
  expect((await change({ chatMode: "topic", topicPostPermission: "managers" })).status).toBe(200);
  const note = await h.call(route + "/plans/" + plan.id + "/messages", "POST", {
    operationId: randomUUID(), content: body,
  }, undefined, "two:a");
  expect(note.data.error.code).toBe("PLAN_UNAVAILABLE");
  expect((await finish(h, run)).status).toBe(200);
  validateState(await stored(h));
});

test("普通群 BOT 跟帖开关只影响新发言，不挪动排队、在途任务或话题内追问", async () => {
  const { h, bot, room } = await guestFixture({ ...enabled, groupBotReplyInThread: true });
  const { change, snapshot, post, route } = api(h, room);
  const run = async () => (await claim(h, bot, "one:a")).data.execution as unknown as Execution;
  const target = { mentions: [bot] };
  const main = (await post(target)).data.id;
  expect((await change({ botReplyInThread: "true" })).status).toBe(400);
  expect((await change({ botReplyInThread: true }, "two:a")).status).toBe(403);
  expect((await change({ botReplyInThread: true })).data).toMatchObject({ bot_reply_in_thread: true });
  const root = (await post(target)).data.id;
  const mainRun = await run();
  const rootRun = await run();
  expect(mainRun).toMatchObject({ source_message_id: main, target_thread_root_id: null });
  expect(rootRun).toMatchObject({ source_message_id: root, target_thread_root_id: root });
  expect((await change({ botReplyInThread: false })).status).toBe(200);
  expect((await h.call(route + "/messages/" + root + "/continue", "POST", {
    operationId: randomUUID(),
  })).data.error.code).toBe("EXECUTION_BUSY");
  for (const task of [mainRun, rootRun]) expect((await finish(h, task, "one:a")).status).toBe(200);
  const question = (await post({ ...target, threadRootId: root })).data.id;
  const follow = await run();
  expect(follow).toMatchObject({ source_message_id: question, target_thread_root_id: root });
  expect((await finish(h, follow, "one:a")).status).toBe(200);
  expect((await snapshot()).room).not.toHaveProperty("chat_mode");
  const history = (await h.call(route + "/messages?threadRootId=" + root)).data;
  expect(history).toContainEqual(expect.objectContaining({ authorId: bot, threadRootId: root }));
  const state = await stored(h);
  validateState(state);
  group(state, room).executions.find(e => e.id === rootRun.id)!.target_thread_root_id = main;
  expect(() => validateState(state)).toThrow();
});

test("延期轮次在收信时固定跟帖位置，回退后保留已有设置，可解除但不能重新启用", async () => {
  const { h, bot, room } = await guestFixture({ groupSingleSpeaker: true, groupBotReplyInThread: true });
  const { change, post } = api(h, room);
  expect((await change({ botReplyInThread: true })).status).toBe(200);
  const deferred = (await post({ mentions: [bot], deferExecution: true })).data.id;
  await h.close();
  const back = await harness(h.root, { groupSingleSpeaker: true });
  expect((await back.call("/me")).data).not.toHaveProperty("capabilities.groupBotReplyInThread");
  const fallback = api(back, room);
  const second = (await fallback.post({ mentions: [bot] })).data.id;
  expect((await fallback.change({ botReplyInThread: false })).status).toBe(200);
  expect((await fallback.change({ botReplyInThread: true })).status).toBe(501);
  const active = (await claim(back, bot, "one:a")).data.execution as unknown as Execution;
  expect(active).toMatchObject({ source_message_id: second, target_thread_root_id: second });
  expect((await finish(back, active, "one:a")).status).toBe(200);
  back.advance(125000);
  const released = (await claim(back, bot, "one:a")).data.execution as unknown as Execution;
  expect(released).toMatchObject({ source_message_id: deferred, target_thread_root_id: deferred });
  expect((await finish(back, released, "one:a")).status).toBe(200);
  validateState(await stored(back));
});

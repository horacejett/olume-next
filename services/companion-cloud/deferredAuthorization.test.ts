import { randomUUID } from "node:crypto";
import { realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { key, mockAccountBridge } from "./authorizationTestHarness.ts";
import { grant, guestPost } from "./guestTestHarness.ts";
import { openSqliteModelStorage } from "./modelStorage.ts";
import { claim, finish, group, sharedFixture, stored } from "./sharedPlanTestHarness.ts";
import type { Execution } from "./state.ts";
import { migrateBotStorage } from "./storage-migration.ts";
import { harness } from "./testHarness.ts";

test.each(["到期补扫", "显式继续"])("延期后撤回再提升访客权限，%s只保留同轮未改授权的伙伴", async (mode) => {
  const { h, room, bot, external } = await sharedFixture();
  const source = await guestPost(h, room, external, "one:a", {
    mentions: [external, bot],
    deferExecution: true,
  });
  expect(source.status).toBe(200);
  expect((await grant(h, room, external, "none", 1, "two:a")).status).toBe(200);
  expect((await grant(h, room, external, "tools", 2, "two:a")).status).toBe(200);
  if (mode === "到期补扫") h.advance(121_000);
  else {
    const result = await h.call(`/conversations/${room}/messages/${source.data.id}/continue`, "POST", {
      operationId: randomUUID(),
    });
    expect(result.status).toBe(200);
  }
  const probe = await h.call("/executions/availability", "POST", { botIds: [external] }, undefined, "two:a");
  expect.soft(probe.data).toMatchObject({ items: [{ pending: false }] });
  expect.soft((await claim(h, external)).data.execution).toBeNull();
  expect((await claim(h, bot, "one:a")).data.execution).toMatchObject({
    source_message_id: source.data.id,
    access_mode: "owner",
  });
  const next = await guestPost(h, room, external, "one:a");
  expect((await claim(h, external)).data.execution).toMatchObject({
    source_message_id: next.data.id,
    access_mode: "tools",
  });
});

test.each(["JSON", "SQLite"])(
  "%s 恢复旧延期轮次时，缺外部主人证明不能补签，本地伙伴仍可领取",
  async (mode) => {
    const bridge = mockAccountBridge();
    const { h, room, bot, external } = await sharedFixture(bridge.options);
    const invite = await h.call(`/conversations/${room}/invite-links`, "POST", {
      operationId: randomUUID(),
    });
    const { token } = invite.data as unknown as { token: string };
    const join = await h.call(
      "/invite-links/accept",
      "POST",
      {
        operationId: randomUUID(),
        token,
      },
      undefined,
      "three:a",
    );
    expect(join.status).toBe(200);
    const source = await guestPost(h, room, external, "three:a", {
      mentions: [external, bot],
      deferExecution: true,
    });
    expect(source.status).toBe(200);
    const state = await stored(h);
    const round = group(state, room).rounds.find((r) => r.sourceId === source.data.id)!;
    expect(round.botOwnerAuthorizations?.[external]?.generation).toBe(1);
    delete round.botOwnerAuthorizations;
    await h.close();
    const root = await realpath(h.root);
    await writeFile(path.join(root, "state.json"), JSON.stringify(state));
    if (mode === "SQLite") migrateBotStorage("import", root);
    bridge.generations.set(key("two"), 2);
    const next = await harness(root, {
      ...bridge.options,
      groupSingleSpeaker: true,
      openStorage: mode === "SQLite" ? openSqliteModelStorage : undefined,
    });
    next.advance(121_000);
    expect.soft((await claim(next, external)).data.execution).toBeNull();
    expect((await claim(next, bot, "one:a")).data.execution).toMatchObject({
      source_message_id: source.data.id,
      access_mode: "chat",
    });
  },
);

test("访客授权未变化时，延期请求按原权限派发", async () => {
  const { h, room, external } = await sharedFixture();
  const source = await guestPost(h, room, external, "one:a", { deferExecution: true });
  expect((await grant(h, room, external, "chat", 1, "two:a")).status).toBe(200);
  expect((await claim(h, external)).data.execution).toBeNull();
  h.advance(121_000);
  expect((await claim(h, external)).data.execution).toMatchObject({
    source_message_id: source.data.id,
    access_mode: "chat",
    access_revision: 1,
  });
});

test("旧即时轮次仅在执行中保留主人证明时，有效证明仍可续轮", async () => {
  const { h, room, bot, external } = await sharedFixture({ groupSingleSpeaker: false });
  const source = await guestPost(h, room, external, "two:a", { mentions: [external, bot] });
  const first = (await claim(h, external)).data.execution as Execution;
  expect((await finish(h, first)).status).toBe(200);
  const second = (await claim(h, bot, "one:a")).data.execution as Execution;
  const state = await stored(h);
  const round = group(state, room).rounds.find((r) => r.sourceId === source.data.id)!;
  delete round.botOwnerAuthorizations;
  await h.close();
  await writeFile(path.join(h.root, "state.json"), JSON.stringify(state));
  const next = await harness(h.root);
  const reply = await finish(next, second, "one:a", "complete", { continueDiscussion: true });
  expect(reply.status).toBe(200);
  expect(group(await stored(next), room).executions).toContainEqual(
    expect.objectContaining({
      bot_id: external,
      roundId: round.id,
      cycle: 2,
      status: "queued",
      botOwnerAuthorization: { ownerId: "two", region: "cn", generation: 1, memberRevision: 1 },
    }),
  );
});

test.each([true, false])(
  "恢复已获工具权限的延期请求，仅保留具备原始伙伴权限版本的任务（有证明 %s）",
  async (keepRevision) => {
    const { h, room, bot, guest } = await sharedFixture();
    expect((await grant(h, room, bot, "tools", 1)).status).toBe(200);
    const source = await guestPost(h, room, bot, "two:a", { deferExecution: true });
    expect(source.status).toBe(200);
    const state = await stored(h);
    const round = group(state, room).rounds.find((r) => r.sourceId === source.data.id)!;
    if (!keepRevision) delete round.deferredAccessRevisions;
    await h.close();
    await writeFile(path.join(h.root, "state.json"), JSON.stringify(state));
    const restored = await harness(h.root);
    restored.advance(121_000);
    expect((await restored.call("/executions/availability", "POST", { botIds: [bot] })).data).toMatchObject({
      items: [{ pending: keepRevision }],
    });
    const result = (await claim(restored, bot, "one:a")).data.execution;
    if (keepRevision)
      expect(result).toMatchObject({ requester_id: guest, access_mode: "tools", access_revision: 2 });
    else expect(result).toBeNull();
  },
);

test("从未获得首轮授权的旧延期访客任务不会在下一轮自动加入", async () => {
  const { h, room, bot, external } = await sharedFixture({ groupSingleSpeaker: false });
  expect((await grant(h, room, external, "tools", 1, "two:a")).status).toBe(200);
  const source = await guestPost(h, room, external, "one:a", {
    mentions: [external, bot],
    deferExecution: true,
  });
  const state = await stored(h);
  const round = group(state, room).rounds.find((r) => r.sourceId === source.data.id)!;
  delete round.deferredAccessRevisions;
  await h.close();
  await writeFile(path.join(h.root, "state.json"), JSON.stringify(state));
  const restored = await harness(h.root);
  restored.advance(121_000);
  const local = (await claim(restored, bot, "one:a")).data.execution as Execution;
  expect(local).toMatchObject({ source_message_id: source.data.id });
  expect((await finish(restored, local, "one:a", "complete", { continueDiscussion: true })).status).toBe(200);
  const executions = group(await stored(restored), room).executions.filter((e) => e.roundId === round.id);
  expect(executions.some((e) => e.cycle === 2)).toBe(true);
  expect(executions.some((e) => e.bot_id === external)).toBe(false);
});

test("独立回复分别核验本人与跨账户 BOT 的授权，撤销后不能领取或再次点名", async () => {
  const { h, room, bot, external } = await sharedFixture({ independentReplies: "accept" });
  const post = () => guestPost(h, room, external, "one:a", {
    independentReplies: true, mentions: [external, bot],
  });
  const first = await post();
  expect(first.status).toBe(200);
  expect((await claim(h, bot, "one:a")).data.execution).toMatchObject({
    source_message_id: first.data.id, access_mode: "owner",
  });
  expect((await grant(h, room, external, "none", 1, "two:a")).status).toBe(200);
  expect((await claim(h, external)).data.execution).toBeNull();
  expect((await post()).data.error.code).toBe("GUEST_ACCESS_DENIED");
  expect((await grant(h, room, external, "chat", 2, "two:a")).status).toBe(200);
  expect((await claim(h, external)).data.execution).toBeNull();
  const next = await post();
  expect((await claim(h, external)).data.execution).toMatchObject({
    source_message_id: next.data.id, access_mode: "chat",
  });
});

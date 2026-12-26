import { once } from "node:events";
import { readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import WebSocket from "ws";
import { expect, test } from "vitest";
import {
  change,
  claim,
  externalBot,
  finish,
} from "./externalCompanionTestHarness.ts";
import { key, mockAccountBridge } from "./authorizationTestHarness.ts";
import { guestFixture, guestPost } from "./guestTestHarness.ts";
import { openSqliteModelStorage } from "./modelStorage.ts";
import { openCompanionSqliteStore } from "./sqlite-store.ts";
import { validateState, type Execution, type State } from "./state.ts";
import { migrateBotStorage } from "./storage-migration.ts";
import { cleanups, harness, setup } from "./testHarness.ts";

function marker(actorId: string, disposition = "keep_project") {
  const key = `companion.deleted.v2:${actorId}`;
  return {
    operationId: key,
    key,
    expectedRevision: 0,
    value: { actorId, disposition },
  };
}

const disable = { disabled: true, homeDeviceId: null };
const registration = {
  operationId: "bot",
  kind: "bot",
  externalId: "local-bot",
  name: "合成伙伴",
};
const claimBody = {
  operationId: "claim",
  executorId: "worker",
  directRoomVersion: 1,
};

function sqlite(dir: string) {
  const db = openCompanionSqliteStore(path.join(dir, "state.sqlite"));
  try {
    db.importState({ version: 1, owners: {} });
  } finally {
    db.close();
  }
  return openSqliteModelStorage(dir);
}

test.each(["json", "sqlite"])(
  "%s 原主力离线，另一设备删除后重启补读，旧注册和执行均不能复活",
  async (mode) => {
    const h = await harness(
      undefined,
      mode === "sqlite" ? { openStorage: sqlite } : {},
    );
    const { human, bot, room } = await setup(h);
    const route = `/actors/${bot}`;
    const messages = `/conversations/${room}/messages`;
    const scope = `actor:${human}`;
    const body = marker(bot);
    const remote = (url: string, method: string, data: unknown) =>
      h.call(url, method, data, undefined, "one:b");
    for (const operationId of ["first", "second"])
      expect(
        (
          await h.call(messages, "POST", {
            operationId,
            content: [{ type: "text", text: operationId }],
          })
        ).status,
      ).toBe(200);
    const run = (await h.call("/executions/claim", "POST", claimBody, bot)).data
      .execution;
    expect(run.status).toBe("running");
    const { cursor } = (await h.call(`/changes?scope=${scope}`))
      .data as unknown as { cursor: string };
    expect((await remote("/preferences", "POST", body)).data.revision).toBe(1);
    expect((await remote("/preferences", "POST", body)).data.revision).toBe(1);
    expect((await h.call("/actors")).data).toContainEqual(
      expect.objectContaining({ id: bot, disabled: false, homeDeviceId: "a" }),
    );
    const patch = { ...disable, deleteDisposition: "keep_project" };
    expect((await remote(route, "PATCH", patch)).data).toMatchObject({
      id: bot,
      ...patch,
    });
    expect((await remote(route, "PATCH", disable)).status).toBe(200);
    expect((await h.call("/me")).data).toMatchObject({
      capabilities: { companionDeleteDisposition: 1 },
    });
    await h.close();
    const next = await harness(
      h.root,
      mode === "sqlite" ? { openStorage: openSqliteModelStorage } : {},
    );
    const ws = new WebSocket(next.url.replace("http", "ws") + "/v1/ws");
    cleanups.push(async () => ws.terminate());
    await once(ws, "open");
    async function frame(payload: unknown) {
      const received = once(ws, "message");
      ws.send(JSON.stringify(payload));
      return JSON.parse((await received)[0].toString()) as {
        type: string;
        changes: Array<{ type: string }>;
      };
    }
    expect(await frame({ type: "auth", token: "one:a" })).toMatchObject({
      type: "ready",
      actorId: human,
    });
    const batch = await frame({ type: "subscribe", scope, after: cursor });
    expect(
      batch.changes.filter((item) => item.type === "actor.changed"),
    ).toEqual([expect.objectContaining({ entityId: bot, data: patch })]);
    expect((await next.call("/actors")).data).toContainEqual(
      expect.objectContaining({ id: bot, ...patch }),
    );
    expect(
      (await next.call(`/preferences?key=${encodeURIComponent(body.key)}`))
        .data,
    ).toEqual([{ key: body.key, value: body.value, revision: 1 }]);
    expect((await next.call(route, "PATCH", patch)).status).toBe(200);
    expect(
      (
        await next.call(route, "PATCH", {
          ...disable,
          deleteDisposition: "purge",
        })
      ).status,
    ).toBe(409);
    expect(
      (await next.call("/preferences", "POST", marker(bot, "purge"))).data.error
        .code,
    ).toBe("REVISION_CONFLICT");
    for (const operationId of ["bot", "fresh"])
      expect(
        (await next.call("/actors", "POST", { ...registration, operationId }))
          .data.error.code,
      ).toBe("ACTOR_DISABLED");
    expect(
      (await next.call("/actors", "POST", { ...registration, name: "冲突" }))
        .data.error.code,
    ).toBe("OPERATION_CONFLICT");
    expect(
      (
        await next.call(route, "PATCH", {
          homeDeviceId: "a",
          expectedHomeDeviceId: null,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await next.call(route, "PATCH", {
          disabled: false,
          expectedHomeDeviceId: null,
        })
      ).status,
    ).toBe(403);
    expect(
      (await next.call("/executions/claim", "POST", claimBody, bot)).status,
    ).toBe(403);
    expect(
      (
        await next.call(
          `/conversations/${room}/executions/${run.id}`,
          "POST",
          {
            operationId: "late",
            action: "complete",
            epoch: run.epoch,
            executorId: "worker",
          },
          bot,
        )
      ).status,
    ).toBe(403);
    expect(
      (await next.call(`/conversations/${room}/executions`)).data,
    ).toMatchObject([{ status: "cancelled" }, { status: "cancelled" }]);
    expect(
      (
        await next.call(messages, "POST", {
          operationId: "after",
          content: [{ type: "text", text: "过期" }],
        })
      ).status,
    ).toBe(403);
    expect(
      (await next.call(`/conversations/${room}/snapshot`)).data,
    ).toMatchObject({
      members: expect.arrayContaining([
        expect.objectContaining({ id: bot, disabled: true }),
      ]),
      messages: [
        { content: [{ text: "second" }] },
        { content: [{ text: "first" }] },
      ],
    });
    expect(
      (
        await next.call(
          `/conversations/${room}/snapshot`,
          "GET",
          undefined,
          undefined,
          "two:a",
        )
      ).status,
    ).toBe(404);
  },
);

test("删除证明只属于本账户真人，拒绝伪造、冲突、已撤权和非法清理方式", async () => {
  const h = await harness();
  const { bot, human } = await setup(h);
  const route = `/actors/${bot}`;
  const body = marker(bot);
  expect(
    (await h.call("/preferences", "POST", body, undefined, "two:a")).status,
  ).toBe(404);
  expect((await h.call("/preferences", "POST", body, bot)).status).toBe(403);
  expect((await h.call("/preferences", "POST", marker(human))).status).toBe(
    404,
  );
  expect(
    (await h.call("/preferences", "POST", marker(bot, "erase"))).status,
  ).toBe(400);
  expect(
    (
      await h.call("/preferences", "POST", {
        ...body,
        value: marker(human).value,
      })
    ).status,
  ).toBe(400);
  expect(
    (await h.call("/preferences", "POST", { ...body, ownerId: "two" })).status,
  ).toBe(400);
  expect(
    (await h.call(route, "PATCH", disable, undefined, "one:b")).status,
  ).toBe(409);
  expect((await h.call("/preferences", "POST", body)).status).toBe(200);
  expect(
    (await h.call(route, "PATCH", disable, undefined, "two:a")).status,
  ).toBe(404);
  expect((await h.call(route, "PATCH", disable, bot)).status).toBe(403);
  expect(
    (await h.call(route, "PATCH", { ...disable, name: "夹带" })).status,
  ).toBe(400);
  expect(
    (await h.call(route, "PATCH", { ...disable, deleteDisposition: "erase" }))
      .status,
  ).toBe(400);
  expect(
    (await h.call(route, "PATCH", { ...disable, deleteDisposition: "purge" }))
      .status,
  ).toBe(409);
  h.revoked.add("one:b");
  expect(
    (await h.call(route, "PATCH", disable, undefined, "one:b")).status,
  ).toBe(401);
  expect((await h.call("/actors")).data).toContainEqual(
    expect.objectContaining({ id: bot, disabled: false }),
  );
  expect(
    (
      await h.call("/preferences", "POST", {
        ...body,
        operationId: "change",
        expectedRevision: 1,
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await h.call("/preferences", "POST", {
        ...body,
        key: "companion.profile.v1",
      })
    ).status,
  ).toBe(403);
});

test.each(["json", "sqlite"])(
  "%s 主力迁出撤销未完成标记，迟到删除不能影响新主力的处置选择",
  async (mode) => {
    const h = await harness(
      undefined,
      mode === "sqlite" ? { openStorage: sqlite } : {},
    );
    const { bot } = await setup(h);
    const route = `/actors/${bot}`;
    expect(
      (await h.call("/preferences", "POST", marker(bot, "purge"))).status,
    ).toBe(200);
    const profile = {
      name: "n",
      description: "",
      soul: "",
      systemPrompt: "",
      user: "",
    };
    await h.call(
      "/preferences",
      "POST",
      {
        key: "companion.profile.v1",
        operationId: "p",
        expectedRevision: 0,
        value: profile,
      },
      bot,
    );
    const install = {
      key: "companion.install.v1",
      expectedRevision: 0,
      operationId: "i1",
      value: { installationId: "clone", deviceId: "a" },
    };
    expect(
      (await h.call("/preferences", "POST", install, bot)).data.revision,
    ).toBe(1);
    expect(
      (
        await h.call(
          route,
          "PATCH",
          { homeDeviceId: "b", expectedHomeDeviceId: "a" },
          undefined,
          "one:b",
        )
      ).status,
    ).toBe(200);
    expect(
      (await h.call(route, "PATCH", { ...disable, expectedHomeDeviceId: "a" }))
        .data.error,
    ).toMatchObject({
      code: "HOME_DEVICE_CONFLICT",
      details: { homeDeviceId: "b" },
    });
    expect((await h.call("/actors", "POST", registration)).data).toMatchObject({
      id: bot,
      homeDeviceId: "b",
      disabled: false,
    });
    expect((await h.call("/preferences", "POST", install, bot)).status).toBe(
      403,
    );
    const nextInstall = {
      ...install,
      operationId: "i2",
      expectedRevision: 1,
      value: { ...install.value, deviceId: "b" },
    };
    expect(
      (await h.call("/preferences", "POST", nextInstall, bot, "one:b")).data
        .revision,
    ).toBe(2);
    await h.close();
    const next = await harness(
      h.root,
      mode === "sqlite" ? { openStorage: openSqliteModelStorage } : {},
    );
    expect(
      (await next.call("/preferences?key=" + marker(bot).key)).data,
    ).toEqual([]);
    expect((await next.call(route, "PATCH", disable)).data.error.code).toBe(
      "DELETION_MARKER_REQUIRED",
    );
    expect(
      (await next.call("/preferences", "POST", marker(bot), undefined, "one:b"))
        .status,
    ).toBe(200);
    expect(
      (
        await next.call(
          route,
          "PATCH",
          { ...disable, expectedHomeDeviceId: "b" },
          undefined,
          "one:b",
        )
      ).data,
    ).toMatchObject({ ...disable, deleteDisposition: "keep_project" });
  },
);

test("外部伙伴由其本人退休，宿主不能代删，群执行取消，历史保留", async () => {
  const { h, room } = await guestFixture();
  const bot = await externalBot(h);
  expect((await change(h, room, bot)).status).toBe(200);
  expect((await guestPost(h, room, bot, "one:a")).status).toBe(200);
  const run = (await claim(h, bot)).data.execution as Execution;
  expect(run.status).toBe("running");
  expect((await h.call("/preferences", "POST", marker(bot))).status).toBe(404);
  expect(
    (await h.call("/preferences", "POST", marker(bot), undefined, "two:a"))
      .status,
  ).toBe(200);
  expect(
    (await h.call(`/actors/${bot}`, "PATCH", disable, undefined, "two:a"))
      .status,
  ).toBe(200);
  expect((await finish(h, run)).status).toBe(403);
  expect(
    (await h.call(`/conversations/${room}/executions`)).data,
  ).toContainEqual(
    expect.objectContaining({ id: run.id, status: "cancelled" }),
  );
  expect((await h.call(`/conversations/${room}/snapshot`)).data).toMatchObject({
    members: expect.arrayContaining([
      expect.objectContaining({ id: bot, disabled: true }),
    ]),
  });
});

test.each(["json", "sqlite"])(
  "%s 新机先接管，旧机的迟到标记在 CAS 失败时失效，不能撤销新机的标记",
  async (mode) => {
    const h = await harness(
      undefined,
      mode === "sqlite" ? { openStorage: sqlite } : {},
    );
    const { bot } = await setup(h);
    const route = `/actors/${bot}`;
    const profile = {
      name: "n",
      description: "",
      soul: "",
      systemPrompt: "",
      user: "",
    };
    expect(
      (
        await h.call(
          "/preferences",
          "POST",
          {
            key: "companion.profile.v1",
            operationId: "p",
            expectedRevision: 0,
            value: profile,
          },
          bot,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await h.call(
          route,
          "PATCH",
          { homeDeviceId: "b", expectedHomeDeviceId: "a" },
          undefined,
          "one:b",
        )
      ).status,
    ).toBe(200);
    const stale = {
      ...disable,
      expectedHomeDeviceId: "a",
      deleteDisposition: "purge",
    };
    const body = marker(bot, "purge");
    expect((await h.call("/preferences", "POST", body)).data).toEqual({
      key: body.key,
      value: body.value,
      revision: 1,
    });
    expect((await h.call(route, "PATCH", stale)).data.error.code).toBe(
      "HOME_DEVICE_CONFLICT",
    );
    await h.close();
    const next = await harness(
      h.root,
      mode === "sqlite" ? { openStorage: openSqliteModelStorage } : {},
    );
    expect((await next.call("/preferences?key=" + body.key)).data).toEqual([]);
    expect(
      (await next.call("/preferences", "POST", marker(bot), undefined, "one:b"))
        .status,
    ).toBe(200);
    expect((await next.call(route, "PATCH", stale)).data.error.code).toBe(
      "HOME_DEVICE_CONFLICT",
    );
    expect(
      (
        await next.call(
          route,
          "PATCH",
          { ...disable, expectedHomeDeviceId: "b" },
          undefined,
          "one:b",
        )
      ).data,
    ).toMatchObject({ ...disable, deleteDisposition: "keep_project" });
  },
);

test("另一设备只写了标记时，旧本机无处置的待重试不会把它当成自己的清理授权", async () => {
  const h = await harness();
  const { bot } = await setup(h);
  const body = marker(bot, "purge");
  expect(
    (await h.call("/preferences", "POST", body, undefined, "one:b")).status,
  ).toBe(200);
  expect(
    (
      await h.call(`/actors/${bot}`, "PATCH", {
        ...disable,
        expectedHomeDeviceId: "a",
      })
    ).status,
  ).toBe(200);
  const rows = (await h.call("/actors")).data as unknown as Array<{
    id: string;
  }>;
  expect(rows.find((row) => row.id === bot)).not.toHaveProperty(
    "deleteDisposition",
  );
  expect((await h.call("/preferences?key=" + body.key)).data).toEqual([]);
});

test("冷恢复拒绝篡改的清理方式和缺失标记，历史无处置的旧停用可读", async () => {
  const h = await harness();
  const { human, bot } = await setup(h);
  await h.call("/preferences", "POST", marker(bot));
  expect((await h.call(`/actors/${bot}`, "PATCH", disable)).status).toBe(200);
  await h.close();
  const state = JSON.parse(
    await readFile(path.join(h.root, "state.json"), "utf8"),
  ) as State;
  const account = Object.values(state.owners)[0]!;
  const actor = account.actors[0]!;
  validateState(state);
  actor.deleteDisposition = "purge";
  expect(() => validateState(state)).toThrow("INVALID_STORE");
  delete account.preferences[human];
  expect(() => validateState(state)).toThrow("INVALID_STORE");
  delete actor.deleteDisposition;
  validateState(state);
});

// #18026，integration。原换机测试改变 deviceId，漏掉同机接管。
// 最小复现：A 读到版本 1，B 在 A 的 PATCH 等待授权时提交版本 2。A 应收到冲突，B 保持可用。
const installKey = "companion.install.v1";
const localDisable = { ...disable, expectedHomeDeviceId: "a" };
function install(bot: string, installationId: string, expectedRevision: number) {
  return {
    key: installKey,
    operationId: `cinstall:${bot}:${installationId}:${expectedRevision}`,
    expectedRevision,
    value: { installationId, deviceId: "a" },
  };
}
function condition(expectedInstallationId: string, expectedInstallRevision: number) {
  return { expectedInstallationId, expectedInstallRevision };
}
const conflict = { status: 409, data: { error: { code: "INSTALLATION_CONFLICT" } } };

test.each(["json", "sqlite"])(
  "%s 同机接管先提交，旧标记、回执和迟到停用都不能误删新安装",
  async (mode) => {
    const bridge = mockAccountBridge();
    const h = await harness(undefined, {
      ...bridge.options,
      ...(mode === "sqlite" ? { openStorage: sqlite } : {}),
    });
    const { bot, human, room } = await setup(h);
    const route = `/actors/${bot}`;
    const changes = `/changes?scope=actor:${human}`;
    const old = install(bot, "release-A", 0);
    const next = install(bot, "dev-B", 1);
    expect((await h.call("/preferences", "POST", old, bot)).data.revision).toBe(1);
    const a = condition("release-A", 1);
    const conversation = `/conversations/${room}`;
    expect((await h.call(conversation + "/messages", "POST", {
      operationId: "queued", content: [{ type: "text", text: "合成任务" }],
    })).status).toBe(200);
    expect((await h.call("/executions/claim", "POST", claimBody, bot)).data.execution.status).toBe("running");
    const mark = { ...marker(bot, "purge"), ...a };
    const patch = { ...localDisable, deleteDisposition: "purge", ...a };
    expect((await h.call("/preferences", "POST", mark)).status).toBe(200);
    bridge.beforeNextReply(async () => {
      expect((await h.call("/preferences", "POST", next, bot)).data.revision).toBe(2);
    });
    expect(await h.call(route, "PATCH", patch)).toEqual(conflict);
    expect((await h.call("/preferences?key=" + mark.key)).data).toEqual([]);
    const afterTakeover = (await h.call(changes)).data;
    expect(await h.call("/preferences", "POST", mark)).toEqual(conflict);
    expect(await h.call(route, "PATCH", { ...localDisable, ...a })).toEqual(conflict);
    expect((await h.call("/actors")).data).toContainEqual(
      expect.objectContaining({ id: bot, homeDeviceId: "a", disabled: false }),
    );

    expect((await h.call(changes)).data).toEqual(afterTakeover);
    expect((await h.call(conversation + "/executions")).data).toMatchObject([{ status: "running" }]);

    const b = condition("dev-B", 2);
    const keep = { ...marker(bot), ...b };
    expect((await h.call("/preferences", "POST", keep)).data).toEqual({
      key: keep.key, value: keep.value, revision: 1,
    });
    await h.close();
    const restarted = await harness(h.root, {
      ...bridge.options,
      ...(mode === "sqlite" ? { openStorage: openSqliteModelStorage } : {}),
    });
    const { call } = restarted;
    const restored = (await call(changes)).data;
    expect(await call(route, "PATCH", patch)).toEqual(conflict);
    expect((await call("/preferences", "POST", old, bot)).status).toBe(200);
    expect((await call("/preferences", "POST", next, bot)).data).toEqual({
      key: installKey, value: next.value, revision: 2,
    });
    expect((await call("/preferences?key=" + installKey, "GET", undefined, bot)).data)
      .toEqual([{ key: installKey, value: next.value, revision: 2 }]);
    expect(await call(route, "PATCH", localDisable)).toEqual(conflict);
    expect(await call("/preferences", "POST", marker(bot))).toEqual(conflict);
    expect((await call(changes)).data).toEqual(restored);
    const current = { ...localDisable, deleteDisposition: "keep_project", ...b };
    for (let i = 0; i < 2; i++)
      expect((await call(route, "PATCH", current)).data).toMatchObject({
        ...disable, deleteDisposition: "keep_project",
      });
    expect(await call(route, "PATCH", patch)).toEqual(conflict);
    expect((await call(conversation + "/executions")).data).toMatchObject([{ status: "cancelled" }]);
    expect((await call("/preferences", "POST", install(bot, "release-A", 2), bot)).status).toBe(403);
  },
);

test("同设备相同安装 ID 再次认领也要核对版本和认领会话，不能借回执、请求字段或其他账户停用", async () => {
  const bridge = mockAccountBridge();
  const h = await harness(undefined, bridge.options);
  const { bot } = await setup(h);
  const route = `/actors/${bot}`;
  const guard = condition("release-A", 1);
  const patch = { ...localDisable, ...guard };
  const mark = { ...marker(bot), ...guard };
  expect(await h.call(route, "PATCH", patch)).toEqual(conflict);
  const first = install(bot, "release-A", 0);
  expect((await h.call("/preferences", "POST", first, bot)).status).toBe(200);
  expect((await h.call(route, "PATCH", patch, undefined, "two:a")).status).toBe(404);
  expect((await h.call(route, "PATCH", patch, bot)).status).toBe(403);
  expect((await h.call(route, "PATCH", patch, undefined, "one:b")).status).toBe(403);
  expect(await h.call(route, "PATCH", patch, undefined, "one:a:other")).toEqual(conflict);
  expect(await h.call("/preferences", "POST", mark, undefined, "one:a:other")).toEqual(conflict);
  expect(await h.call(route, "PATCH", { ...patch, expectedInstallationId: "other" })).toEqual(conflict);

  for (const fields of [
    { expectedInstallationId: "release-A" }, { expectedInstallRevision: 1 },
    condition("", 1), condition(" ", 1), condition("release-A", 0), condition("release-A", 1.5),
    { ...guard, expectedInstallRevision: "1" }, { ...guard, deviceId: "a" },
    { ...guard, sessionId: "one:a" }, { ...guard, ownerId: "one" },
  ]) {
    expect((await h.call(route, "PATCH", { ...localDisable, ...fields })).status).toBe(400);
    expect((await h.call("/preferences", "POST", { ...marker(bot), ...fields })).status).toBe(400);
  }
  expect((await h.call(route, "PATCH", { ...disable, ...guard })).status).toBe(400);
  expect((await h.call("/preferences?key=" + mark.key)).data).toEqual([]);
  expect((await h.call("/preferences", "POST", mark)).status).toBe(200);
  expect((await h.call("/preferences", "POST", mark)).data.revision).toBe(1);
  expect((await h.call("/preferences", "POST", install(bot, "loser", 0), bot)).data.error.code)
    .toBe("REVISION_CONFLICT");
  expect((await h.call("/preferences?key=" + mark.key)).data).toEqual([
    { key: mark.key, value: mark.value, revision: 1 },
  ]);
  const second = install(bot, "release-A", 1);
  expect((await h.call("/preferences", "POST", second, bot, "one:a:new")).data.revision).toBe(2);
  await h.call("/preferences", "POST", first, bot);
  expect(await h.call(route, "PATCH", patch)).toEqual(conflict);
  const renewed = { ...patch, expectedInstallRevision: 2 };
  expect(await h.call(route, "PATCH", renewed)).toEqual(conflict);
  expect(await h.call(route, "PATCH", patch, undefined, "one:a:new")).toEqual(conflict);
  expect((await h.call(route, "PATCH", renewed, undefined, "one:a:new")).data)
    .toMatchObject(disable);
  expect((await h.call("/preferences?key=" + mark.key)).data).toEqual([]);
});

test("停用在先，授权等待中的同机认领无法复活，未协商的老设备仍可主动删除离线伙伴", async () => {
  const bridge = mockAccountBridge();
  const h = await harness(undefined, bridge.options);
  const { bot } = await setup(h);
  const route = `/actors/${bot}`;
  const guard = condition("release-A", 1);
  expect((await h.call("/me")).data).not.toHaveProperty("capabilities.companionInstallRetirementVersion");
  expect((await h.call("/preferences", "POST", install(bot, "release-A", 0), bot)).status).toBe(200);
  const mark = { ...marker(bot), ...guard };
  expect((await h.call("/preferences", "POST", mark)).status).toBe(200);
  const patch = { ...localDisable, ...guard, deleteDisposition: "keep_project" };
  bridge.beforeNextReply(async () => { bridge.disabled.add(key("one")); });
  expect((await h.call(route, "PATCH", patch)).status).toBe(401);
  bridge.disabled.clear();
  bridge.beforeNextReply(async () => {
    expect((await h.call(route, "PATCH", patch)).data).toMatchObject(disable);
  });
  expect((await h.call("/preferences", "POST", install(bot, "dev-B", 1), bot)).status).toBe(403);
  const legacy = await harness();
  const { bot: other } = await setup(legacy);
  expect((await legacy.call("/preferences", "POST", install(other, "old", 0), other)).status).toBe(200);
  expect((await legacy.call("/preferences", "POST", marker(other), undefined, "one:b")).status).toBe(200);
  expect(await legacy.call(`/actors/${other}`, "PATCH", { ...localDisable, ...condition("old", 1) }))
    .toEqual(conflict);
  expect((await legacy.call("/preferences", "POST", install(other, "new", 1), other)).data.revision).toBe(2);
  expect((await legacy.call(`/actors/${other}`, "PATCH", disable, undefined, "one:b")).data)
    .toMatchObject({ ...disable, deleteDisposition: "keep_project" });
});

// 旧库没有认领会话。即使 ID 完全一致，也不能用第一条条件请求给历史记录补签。
test("旧 JSON 导入后，错误设备和旧回执不能补签，重新认领的待定标记经 SQLite 重启仍有效", async () => {
  const h = await harness();
  const { human, bot } = await setup(h);
  const route = `/actors/${bot}`;
  const first = install(bot, "A", 0);
  expect((await h.call("/preferences", "POST", first, bot)).status).toBe(200);
  const root = await realpath(h.root);
  await h.close();
  const file = path.join(root, "state.json");
  const state = JSON.parse(await readFile(file, "utf8")) as State;
  const account = Object.values(state.owners)[0]!;
  const row = account.preferences[bot]![0]!;
  delete row.installBinding;
  await writeFile(file, JSON.stringify(state));
  const previous = await harness(root);
  expect((await previous.call("/preferences", "POST", first, bot)).status).toBe(200);
  expect(await previous.call(route, "PATCH", { ...localDisable, ...condition("A", 1) })).toEqual(conflict);

  const clone = { ...install(bot, "A", 1), value: { installationId: "A", deviceId: "b" } };
  expect((await previous.call("/preferences", "POST", clone, bot)).data.revision).toBe(2);
  expect(await previous.call(route, "PATCH", { ...localDisable, ...condition("A", 2) })).toEqual(conflict);
  expect((await previous.call("/preferences", "POST", install(bot, "A", 2), bot)).data.revision).toBe(3);
  const guard = condition("A", 3);
  expect((await previous.call("/preferences", "POST", { ...marker(bot), ...guard })).status).toBe(200);
  await previous.close();
  const pending = JSON.parse(await readFile(file, "utf8")) as State;
  const intention = Object.values(pending.owners)[0]!.preferences[human]![0]!;
  intention.pendingInstallRevision = 1;
  expect(() => validateState(pending)).toThrow("INVALID_STORE");
  migrateBotStorage("import", root);
  const next = await harness(root, { openStorage: openSqliteModelStorage });
  const patch = { ...localDisable, ...guard, deleteDisposition: "keep_project" };
  expect((await next.call(route, "PATCH", patch)).data).toMatchObject({
    ...disable, deleteDisposition: "keep_project",
  });
  await next.close();
  migrateBotStorage("check", root);
  const restored = await harness(root, { openStorage: openSqliteModelStorage });
  expect((await restored.call(route, "PATCH", patch)).data).toMatchObject({
    ...disable, deleteDisposition: "keep_project",
  });
});

test("迁出再迁回同一设备，未更新的安装记录不重新获得本机停用权", async () => {
  const h = await harness();
  const { bot } = await setup(h);
  const route = `/actors/${bot}`;
  expect((await h.call("/preferences", "POST", install(bot, "A", 0), bot)).data.revision).toBe(1);
  const patch = { ...localDisable, ...condition("A", 1) };
  expect((await h.call("/preferences", "POST", {
    operationId: "profile", key: "companion.profile.v1", expectedRevision: 0,
    value: { name: "n", description: "", soul: "", systemPrompt: "", user: "" },
  }, bot)).status).toBe(200);
  expect((await h.call(route, "PATCH", { homeDeviceId: "b", expectedHomeDeviceId: "a" },
    undefined, "one:b")).status).toBe(200);
  expect((await h.call(route, "PATCH", patch)).data.error.code).toBe("HOME_DEVICE_CONFLICT");
  expect((await h.call(route, "PATCH", { homeDeviceId: "a", expectedHomeDeviceId: "b" })).status).toBe(200);
  expect(await h.call(route, "PATCH", patch)).toEqual(conflict);
  expect((await h.call(route, "PATCH", localDisable)).data).toMatchObject(disable);
});

test.each(["json", "sqlite"])("%s 开启协商须同次授权，两步缺一不可，关闭后不能降级消费", async mode => {
  const bridge = mockAccountBridge();
  const enabled = { ...bridge.options, companionInstallRetirement: true };
  const h = await harness(undefined, { ...enabled, openStorage: mode === "sqlite" ? sqlite : undefined });
  const { bot } = await setup(h);
  const route = "/actors/" + bot;
  const guard = condition("A", 1);
  const registration = install(bot, "A", 0);
  const mark = { ...marker(bot), ...guard };
  expect((await h.call("/preferences", "POST", registration, bot)).data.revision).toBe(1);
  expect(await h.call(route, "PATCH", { ...localDisable, ...guard })).toEqual(conflict);
  expect((await h.call("/preferences", "POST", mark)).status).toBe(200);
  for (const body of [localDisable, { disabled: true }, { ...localDisable, homeDeviceId: "a" }])
    expect((await h.call(route, "PATCH", body)).data.error).toMatchObject({
      code: "HOME_DEVICE_CONFLICT", details: { homeDeviceId: "a" },
    });
  bridge.generations.set(key("one"), 2);
  expect((await h.call("/preferences", "POST", registration, bot)).data.error.code).toBe("REVISION_CONFLICT");
  expect(await h.call("/preferences", "POST", mark)).toEqual(conflict);
  expect(await h.call(route, "PATCH", { ...localDisable, ...guard })).toEqual(conflict);
  await h.close();
  const openStorage = mode === "sqlite" ? openSqliteModelStorage : undefined;
  const off = await harness(h.root, { ...bridge.options, openStorage });
  expect((await off.call("/me")).data).not.toHaveProperty("capabilities.companionInstallRetirementVersion");
  expect(await off.call(route, "PATCH", { ...localDisable, ...guard })).toEqual(conflict);
  expect((await off.call(route, "PATCH", { ...localDisable, homeDeviceId: "a" })).status).toBe(409);
  expect((await off.call("/preferences?key=" + mark.key)).data).toHaveLength(1);
  await off.close();
  const restored = await harness(h.root, { ...enabled, openStorage });
  expect((await restored.call("/preferences", "POST", install(bot, "A", 1), bot)).data.revision).toBe(2);
  expect((await restored.call("/preferences?key=" + mark.key)).data).toEqual([]);
  // 跨设备的账户删除无本机条件，不能与本机重试混用处置。
  expect((await restored.call("/preferences", "POST", marker(bot, "purge"), undefined, "one:b")).status).toBe(200);
  expect(await restored.call("/preferences", "POST", { ...marker(bot), ...condition("A", 2) })).toEqual(conflict);
  expect((await restored.call(route, "PATCH", disable, undefined, "one:b")).data)
    .toMatchObject({ ...disable, deleteDisposition: "purge" });
});

test("没有正本不声明能力，未激活或无效代次不得协商", async () => {
  const options = { companionInstallRetirement: true };
  const fallback = await harness(undefined, { ...options, readAccountAuthorization: undefined });
  expect((await fallback.call("/me")).data).not.toHaveProperty("capabilities.companionInstallRetirementVersion");
  const inactive = await harness(undefined, { ...options, readAccountAuthorization: () => null });
  expect((await inactive.call("/me")).status).toBe(401);
  const invalid = await harness(undefined, { ...options, readAccountAuthorization: () => ({ active: true, generation: -1 }) });
  expect((await invalid.call("/me")).status).toBe(503);
});

test.each(["json", "sqlite"])("%s 重申主力后不借用同 ID 的旧认领，关停再开仍须重新认领", async mode => {
  const enabled = { companionInstallRetirement: true };
  const h = await harness(undefined, { ...enabled, openStorage: mode === "sqlite" ? sqlite : undefined });
  const { bot } = await setup(h);
  const route = "/actors/" + bot;
  const local = { ...localDisable, homeDeviceId: "a" };
  const reassert = { homeDeviceId: "a", expectedHomeDeviceId: "a" };
  const original = install(bot, "A", 0);
  const mark = { ...marker(bot), ...condition("A", 1) };
  expect((await h.call("/preferences", "POST", original, bot)).status).toBe(200);
  expect((await h.call("/preferences", "POST", mark)).status).toBe(200);
  expect((await h.call(route, "PATCH", reassert)).status).toBe(200);
  expect((await h.call("/preferences?key=" + mark.key)).data).toEqual([]);
  expect((await h.call("/preferences", "POST", original, bot)).data.error.code).toBe("REVISION_CONFLICT");
  expect(await h.call("/preferences", "POST", mark)).toEqual(conflict);
  expect(await h.call(route, "PATCH", { ...localDisable, ...condition("A", 1) })).toEqual(conflict);
  await h.close();

  const openStorage = mode === "sqlite" ? openSqliteModelStorage : undefined;
  const off = await harness(h.root, { openStorage });
  expect((await off.call(route, "PATCH", local)).status).toBe(409);
  expect(await off.call("/preferences", "POST", original, bot)).toMatchObject({
    status: 409, data: { error: { code: "REVISION_CONFLICT", details: { revision: 1 } } },
  });
  const next = install(bot, "B", 1);
  expect((await off.call("/preferences", "POST", next, bot)).data)
    .toEqual({ key: installKey, value: next.value, revision: 2 });
  await off.close();
  const cold = await harness(h.root, { openStorage });
  // 相同设备 ID 的另一账号没有目标伙伴，也看不到该伙伴的回执或标记。
  expect((await cold.call("/preferences", "POST", original, bot, "two:a")).status).toBe(403);
  expect((await cold.call("/preferences?key=" + mark.key, "GET", undefined, undefined, "two:a")).data).toEqual([]);
  for (const claim of [original, next]) {
    // 回退后没有可用的会话与代次证明，即使是同一操作号也不能确认归属。
    expect(await cold.call("/preferences", "POST", claim, bot)).toMatchObject({
      status: 409, data: { error: { code: "REVISION_CONFLICT", details: { revision: 2 } } },
    });
  }
  expect((await cold.call("/preferences?key=" + installKey, "GET", undefined, bot)).data)
    .toEqual([{ key: installKey, value: next.value, revision: 2 }]);
  expect((await cold.call(route, "PATCH", local)).data.error.code).toBe("HOME_DEVICE_CONFLICT");
  expect(await cold.call(route, "PATCH", { ...localDisable, ...condition("B", 2) })).toEqual(conflict);
  await cold.close();

  const restored = await harness(h.root, { ...enabled, openStorage });
  expect(await restored.call("/preferences", "POST", { ...marker(bot), ...condition("B", 2) })).toEqual(conflict);
  expect((await restored.call("/preferences", "POST", install(bot, "B", 2), bot)).data.revision).toBe(3);
  const guard = condition("B", 3);
  expect((await restored.call("/preferences", "POST", { ...marker(bot), ...guard })).status).toBe(200);
  expect((await restored.call(route, "PATCH", { ...localDisable, ...guard })).data)
    .toMatchObject({ ...disable, deleteDisposition: "keep_project" });
});

test("已协商但没有安装记录时拒绝无证明的本机停用，仍可显式删除", async () => {
  const h = await harness(undefined, { companionInstallRetirement: true });
  const { bot } = await setup(h);
  const route = "/actors/" + bot;
  for (const body of [localDisable, { disabled: true }, { ...localDisable, homeDeviceId: "a" }]) {
    const response = await h.call(route, "PATCH", body);
    expect(response).toMatchObject({ status: 409, data: { error: { code: "HOME_DEVICE_CONFLICT" } } });
  }
  expect((await h.call("/preferences", "POST", marker(bot))).status).toBe(200);
  expect((await h.call(route, "PATCH", disable)).data).toMatchObject({ ...disable, deleteDisposition: "keep_project" });
});

test("重申主力不抹去显式账户删除，换机往返后关闭协商也不能降级", async () => {
  const h = await harness(undefined, { companionInstallRetirement: true });
  const { bot } = await setup(h);
  const route = "/actors/" + bot;
  expect((await h.call("/preferences", "POST", install(bot, "A", 0), bot)).status).toBe(200);
  const explicit = marker(bot, "purge");
  expect((await h.call("/preferences", "POST", explicit, undefined, "one:b")).status).toBe(200);
  expect((await h.call(route, "PATCH", { homeDeviceId: "a", expectedHomeDeviceId: "a" })).status).toBe(200);
  expect((await h.call("/preferences?key=" + explicit.key)).data).toHaveLength(1);
  expect((await h.call("/preferences", "POST", install(bot, "A", 1), bot)).data.revision).toBe(2);
  expect((await h.call("/preferences", "POST", {
    operationId: "profile", key: "companion.profile.v1", expectedRevision: 0,
    value: { name: "n", description: "", soul: "", systemPrompt: "", user: "" },
  }, bot)).status).toBe(200);
  expect((await h.call(route, "PATCH", { homeDeviceId: "b", expectedHomeDeviceId: "a" },
    undefined, "one:b")).status).toBe(200);
  expect((await h.call(route, "PATCH", { homeDeviceId: "a", expectedHomeDeviceId: "b" })).status).toBe(200);
  await h.close();
  const off = await harness(h.root);
  expect((await off.call("/preferences?key=" + explicit.key)).data).toEqual([]);
  expect((await off.call(route, "PATCH", localDisable)).status).toBe(409);
});

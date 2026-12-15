import { once } from "node:events";
import { readFile } from "node:fs/promises";
import path from "node:path";
import WebSocket from "ws";
import { expect, test } from "vitest";
import {
  change,
  claim,
  externalBot,
  finish,
} from "./externalCompanionTestHarness.ts";
import { guestFixture, guestPost } from "./guestTestHarness.ts";
import { openSqliteModelStorage } from "./modelStorage.ts";
import { openCompanionSqliteStore } from "./sqlite-store.ts";
import { validateState, type Execution, type State } from "./state.ts";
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

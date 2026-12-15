import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, test } from "vitest";
import { createScopedBotWorkerAuthorization } from "../bot-worker.ts";
import type { CloudPrincipal } from "../cloud-contract.ts";
import { guestClaim, guestFinish, guestFixture, guestPost } from "./guestTestHarness.ts";
import { openSqliteModelStorage } from "./modelStorage.ts";
import { openCompanionSqliteStore, readLegacyCompanionState } from "./sqlite-store.ts";
import type { Execution } from "./state.ts";
import { hash } from "./store.ts";
import { harness } from "./testHarness.ts";

const key = (ownerId: string) => hash(`cn\0${ownerId}`);
function mockAccountBridge() {
  const calls: string[][] = [];
  const disabled = new Set<string>();
  let beforeReply: (() => Promise<void>) | undefined;
  async function authenticate(token: string): Promise<CloudPrincipal> {
    const [ownerId, deviceId] = token.split(":");
    if (deviceId !== "a" || !["one", "two", "three"].includes(ownerId!)) throw Error("拒绝");
    return { ownerId: ownerId!, deviceId, region: "cn", sessionId: token, expiresAt: Date.now() + 60_000 };
  }
  return {
    calls,
    disabled,
    beforeNextReply(callback: () => Promise<void>) { beforeReply = callback; },
    options: createScopedBotWorkerAuthorization({
      authenticate,
      async check() {},
      async canUseHomeDevice() { return true; },
      async readAccountProfile({ ownerId, region }) {
        return { ownerId, region, displayName: ownerId, avatarUrl: null };
      },
      async readAuthorizations(token, keys) {
        expect(keys.length).toBeLessThanOrEqual(2048);
        calls.push([...keys].sort());
        const principal = await authenticate(token);
        const callback = beforeReply;
        beforeReply = undefined;
        if (callback) await callback();
        return { principal, authorizations: keys.map(ownerKey => ({ ownerKey,
          access: { active: !disabled.has(ownerKey), generation: 1 },
        })) };
      },
    }, ({ ownerId, region }) => hash(`${region}\0${ownerId}`)),
  };
}

test.each(["JSON", "SQLite"])("%s 群执行仅读取房间授权，账号停用后拒绝旧执行交付", async mode => {
  const bridge = mockAccountBridge();
  const { h, room, bot } = await guestFixture({ ...bridge.options, readAccountProfile: undefined });
  expect((await h.call("/me", "GET", undefined, undefined, "three:a")).status).toBe(200);
  let active = h;
  if (mode === "SQLite") {
    await h.close();
    const state = readLegacyCompanionState(path.join(h.root, "state.json"));
    const unrelated = state.owners[key("three")]!;
    for (let index = 0; index < 2049; index++) {
      const externalId = `unrelated-${index}`;
      state.owners[key(externalId)] = {
        human: { ...unrelated.human, id: randomUUID(), externalId },
        actors: [], rooms: [], preferences: {}, receipts: {}, seq: 0, changes: [],
      };
    }
    const sqlite = openCompanionSqliteStore(path.join(h.root, "state.sqlite"));
    try { sqlite.importState(state); }
    finally { sqlite.close(); }
    active = await harness(h.root, { ...bridge.options, openStorage: openSqliteModelStorage });
  }
  expect((await active.call(`/conversations/${room}/snapshot`, "GET", undefined, undefined, "two:a")).status).toBe(200);
  expect(bridge.calls.at(-1)).toEqual([key("two")]);
  expect((await guestPost(active, room, bot)).status).toBe(200);
  const roomKeys = [key("one"), key("two")].sort();
  expect(bridge.calls.at(-1)).toEqual(roomKeys);
  const probe = await active.call("/executions/availability", "POST", { botIds: [bot] });
  expect(probe.data).toEqual({ items: [{ botId: bot, enabled: true, pending: true }] });
  expect(bridge.calls.at(-1)).toEqual(roomKeys);
  const result = await guestClaim(active, bot);
  expect(result.status).toBe(200);
  expect(result.data.execution).toMatchObject({ bot_id: bot, status: "running" });
  expect(bridge.calls.at(-1)).toEqual(roomKeys);
  const execution = result.data.execution as Execution;
  expect((await guestFinish(active, execution, "heartbeat")).status).toBe(200);
  expect(bridge.calls.at(-1)).toEqual(roomKeys);
  bridge.disabled.add(key("two"));
  const delivery = await guestFinish(active, execution);
  expect(delivery.status).toBe(409);
  expect(delivery.data.error.code).toBe("STALE_EXECUTOR");
});

test("查询桥期间有新成员入群时，在实际写入前重新读取房间授权", async () => {
  const bridge = mockAccountBridge();
  const { h, room, bot } = await guestFixture(bridge.options);
  const invitation = await h.call(`/conversations/${room}/invite-links`, "POST", { operationId: randomUUID() });
  const { token } = invitation.data as unknown as { token: string };
  const start = bridge.calls.length;
  bridge.beforeNextReply(async () => {
    const result = await h.call("/invite-links/accept", "POST", { operationId: randomUUID(), token }, undefined, "three:a");
    expect(result.status).toBe(200);
  });
  const reply = await guestPost(h, room, bot, "one:a");
  expect(reply.status).toBe(200);
  const before = [key("one"), key("two")].sort();
  const after = [key("one"), key("two"), key("three")].sort();
  expect(bridge.calls.slice(start)).toEqual([before, after, after]);
});

test("补扫按当前主力的群成员请求授权，访客撤权后不再提示旧任务", async () => {
  const bridge = mockAccountBridge();
  const { h, bot, room } = await guestFixture(bridge.options);
  expect((await guestPost(h, room, bot)).status).toBe(200);
  const probe = (token: string) => h.call("/executions/availability", "POST", { botIds: [bot] }, undefined, token);
  expect((await probe("two:a")).data).toEqual({ items: [{ botId: bot, enabled: false, pending: false }] });
  expect(bridge.calls.at(-1)).toEqual([key("two")]);
  expect((await probe("one:a")).data).toEqual({ items: [{ botId: bot, enabled: true, pending: true }] });
  expect(bridge.calls.at(-1)).toEqual([key("one"), key("two")].sort());
  bridge.disabled.add(key("two"));
  expect((await probe("one:a")).data).toEqual({ items: [{ botId: bot, enabled: true, pending: false }] });
  expect((await guestClaim(h, bot)).data.execution).toBeNull();
});

test("写完标记后授权桥返回当前账户已停用，不能完成删除或读取补扫结果", async () => {
  const bridge = mockAccountBridge();
  const { h, bot } = await guestFixture(bridge.options);
  const marker = "companion.deleted.v2:" + bot;
  const request = { key: marker, operationId: marker, expectedRevision: 0, value: { actorId: bot, disposition: "keep_project" } };
  expect((await h.call("/preferences", "POST", request)).status).toBe(200);
  bridge.disabled.add(key("one"));
  const patch = { disabled: true, homeDeviceId: null, deleteDisposition: "keep_project" };
  expect((await h.call(`/actors/${bot}`, "PATCH", patch)).status).toBe(401);
  expect((await h.call("/executions/availability", "POST", { botIds: [bot] })).status).toBe(401);
  bridge.disabled.clear();
  expect((await h.call("/actors")).data).toContainEqual(expect.objectContaining({ id: bot, disabled: false }));
});

import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";
import { expect, test } from "vitest";
import { createBotWorker } from "../bot-worker.ts";
import { mockAccountBridge } from "./authorizationTestHarness.ts";
import { pinnedClient } from "./pinnedClient.ts";
import { migrateBotStorage } from "./storage-migration.ts";
import { cleanups, harness, setup } from "./testHarness.ts";

const source = process.env.OLUME_V206_CLIENT_SOURCE;
const commit = "ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87";

async function workerFixture() {
  const bridge = mockAccountBridge();
  const publicBaseUrl = "http://127.0.0.1:8793";
  const h = await harness(undefined, { ...bridge.options, objects: { publicBaseUrl, allowLoopback: true } });
  const { bot, human } = await setup(h);
  const dataDirectory = await realpath(h.root);
  await h.close();
  migrateBotStorage("import", dataDirectory);
  const open = async (groupJoinControl = true) => {
    const worker = await createBotWorker({
      dataDirectory, publicBaseUrl, groupJoinControl, authorization: bridge.options,
      port: 0, storageEngine: "sqlite", region: "cn",
    });
    cleanups.push(worker.close);
    const address = worker.server.address();
    if (!address || typeof address === "string") throw Error("隔离实例未启动");
    const client = (token: string) => async <T>(route: string, method = "GET", body?: unknown, actor?: string) => {
      const result = await fetch(`http://127.0.0.1:${address.port}/v1${route}`, {
        method, headers: {
          Authorization: "Bearer " + token, "Content-Type": "application/json",
          ...(actor ? { "X-Chat-Actor": actor } : {}),
        }, body: JSON.stringify(body),
      });
      if (!result.ok) throw Error(((await result.json()) as { error: { code: string } }).error.code);
      return await result.json() as T;
    };
    return { host: client("one:a"), guest: client("two:a"), close: worker.close };
  };
  const start = await open();
  const { id } = await start.host<{ id: string }>("/conversations", "POST", {
    operationId: randomUUID(), name: "本地联调", participants: [bot], kind: "group",
  });
  const room = "/conversations/" + id;
  const { token } = await start.host<{ token: string }>(room + "/invite-links", "POST", { operationId: randomUUID() });
  return { ...start, open, id, room, token, human };
}

test("独立 BOT 入口使用行级库，审批关闭不改变受保护的旧链接，重启后可继续审批", async () => {
  const { open, id, room, host, guest, close, token } = await workerFixture();
  await host(room, "PATCH", { operationId: randomUUID(), joinVerification: "approval_required", expectedRevision: 1 });
  const sent = await guest<{ requestId: string }>("/invite-links/request", "POST", { token, operationId: randomUUID() });
  await close();
  const paused = await open(false);
  expect(JSON.stringify(await paused.host("/me"))).not.toContain("groupJoinControl");
  await expect(paused.guest("/invite-links/accept", "POST", { token, operationId: randomUUID() }))
    .rejects.toThrow("JOIN_APPROVAL_REQUIRED");
  await paused.close();
  const resumed = await open();
  const route = room + "/join-requests/" + sent.requestId + "/decide";
  const body = { operationId: randomUUID(), decision: "approve" };
  expect(await resumed.host(route, "POST", body)).toEqual({ status: "approved", room: { id } });
  await resumed.close();
  const final = await open();
  expect(await final.host(route, "POST", body)).toEqual({ status: "approved", room: { id } });
  expect(JSON.stringify(await final.guest(room + "/snapshot")).match(/member\.joined/g)).toHaveLength(1);
});

test.skipIf(!source)("v206 移动端申请撤回、桌面管理原入口与独立 BOT 行级库 HTTP 互通", async () => {
  const dir = path.join(process.cwd(), ".codex-audit");
  await mkdir(dir, { recursive: true });
  const buildDir = await mkdtemp(path.join(dir, "join-consumer-"));
  cleanups.push(() => rm(buildDir, { recursive: true, force: true }));
  const built = await build({
    stdin: {
      loader: "ts", resolveDir: source,
      contents: `
        export { createChatGroupManagement } from ${JSON.stringify(path.join(source!, "apps/desktop/src/main/maker-ipc/chatServerGroupCore.ts"))};
        export { createChatServerClient } from ${JSON.stringify(path.join(source!, "apps/mobile/src/chat/chatServerClient.ts"))};
      `,
    },
    bundle: true, format: "esm", platform: "node", write: false, plugins: [pinnedClient(source!, commit)],
  });
  const file = path.join(buildDir, "consumer.mjs");
  await writeFile(file, built.outputFiles[0]!.text);
  const { createChatGroupManagement, createChatServerClient } = await import(file);
  const { host, guest, id, room, human, token } = await workerFixture();
  const info = await host<{ capabilities: { groupJoinControl?: number } }>("/me");
  const snapshot = () => host(room + "/snapshot");
  const desktop = createChatGroupManagement({
    request: host, selfId: () => human, recentSnapshot: snapshot,
    capabilities: () => ({ supportsJoinControl: info.capabilities.groupJoinControl === 1 }),
  });
  await desktop.prepareUpdate({ groupId: id, joinVerification: "approval_required" })(await snapshot());
  const mobile = createChatServerClient(guest);
  const apply = () => mobile.acceptInvite(token, randomUUID(), undefined, { mode: "request", note: "协作" });
  const list = () => desktop.manage(id, { type: "listJoinRequests" });
  expect(await mobile.previewInvite(token)).toMatchObject({ requiresApproval: true, pendingRequest: null });
  const first = await apply();
  expect(first.status).toBe("pending");
  expect(await mobile.previewInvite(token)).toMatchObject({ pendingRequest: { id: first.requestId } });
  await mobile.withdrawJoinRequest(id, randomUUID());
  expect(await list()).toMatchObject({ joinRequests: { requests: [] } });
  const next = await apply();
  expect(await list()).toMatchObject({ joinRequests: { requests: [{ id: next.requestId, note: "协作" }] } });
  await desktop.manage(id, { type: "decideJoinRequest", requestId: next.requestId, decision: "approve" });
  expect(await mobile.previewInvite(token)).toMatchObject({ joined: true, pendingRequest: null });
}, 30_000);

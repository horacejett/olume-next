import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";
import { expect, test } from "vitest";
import { createBotWorker } from "../bot-worker.ts";
import { mockAccountBridge } from "./authorizationTestHarness.ts";
import { uploadAvatar } from "./memberProfileTestHarness.ts";
import { subscribeReceipts } from "./receiptTestHarness.ts";
import { pinnedClient } from "./pinnedClient.ts";
import { migrateBotStorage } from "./storage-migration.ts";
import { cleanups, harness, setup } from "./testHarness.ts";

const source = process.env.OLUME_V206_CLIENT_SOURCE;
const commit = "ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87";

async function workerFixture(publicBaseUrl = "http://127.0.0.1:8793") {
  const bridge = mockAccountBridge();
  const h = await harness(undefined, { ...bridge.options, objects: { publicBaseUrl, allowLoopback: true } });
  const { bot, human, room: directId } = await setup(h);
  const dataDirectory = await realpath(h.root);
  await h.close();
  migrateBotStorage("import", dataDirectory);
  const open = async (
    groupJoinControl = true, groupMemberInvites = true,
    independentReplies: boolean | "accept" = false,
    settings: Pick<Parameters<typeof createBotWorker>[0], "groupTopicMode" | "groupSlowmode" | "groupBotReplyInThread" | "groupMentionAudiences" | "groupBotInvites" | "personalMentionHistory" | "groupProject"> = {},
  ) => {
    const worker = await createBotWorker({
      dataDirectory, publicBaseUrl, groupJoinControl, groupMemberInvites, independentReplies, ...settings, authorization: bridge.options,
      port: 0, storageEngine: "sqlite", region: "cn",
    });
    cleanups.push(worker.close);
    const address = worker.server.address();
    if (!address || typeof address === "string") throw Error("隔离实例未启动");
    const url = `http://127.0.0.1:${address.port}`;
    const client = (token: string) => async <T>(route: string, method = "GET", body?: unknown, actor?: string) => {
      const result = await fetch(`${url}/v1${route}`, {
        method, headers: {
          Authorization: "Bearer " + token, "Content-Type": "application/json",
          ...(actor ? { "X-Chat-Actor": actor } : {}),
        }, body: JSON.stringify(body),
      });
      if (!result.ok) throw Error(((await result.json()) as { error: { code: string } }).error.code);
      return await result.json() as T;
    };
    return { url, host: client("one:a"), guest: client("two:a"), third: client("three:a"), close: worker.close };
  };
  const start = await open();
  const { id } = await start.host<{ id: string }>("/conversations", "POST", {
    operationId: randomUUID(), name: "本地联调", participants: [bot], kind: "group",
  });
  const room = "/conversations/" + id;
  const { token } = await start.host<{ token: string }>(room + "/invite-links", "POST", { operationId: randomUUID() });
  return { ...start, open, id, room, token, human, bot, directId };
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

test("成员邀请回退兼容版停止新签发，仍可处理已有申请和撤销存量链接", async () => {
  const { open, id, room, host, guest, third, close, token } = await workerFixture();
  type Snapshot = { room: { revision: number } };
  await guest("/invite-links/accept", "POST", { token, operationId: randomUUID() });
  const enabled = await host<Snapshot>(room + "/snapshot");
  await host(room, "PATCH", {
    operationId: randomUUID(), expectedRevision: enabled.room.revision,
    memberInvitePermission: "all_members", joinVerification: "approval_required",
  });
  const issue = () => guest<{ token: string }>(room + "/invite-links", "POST", { operationId: randomUUID() });
  const link = await issue();
  const spare = await issue();
  const pending = await third<{ requestId: string }>("/invite-links/request", "POST", {
    token: link.token, operationId: randomUUID(),
  });
  await close();

  const compatible = await open(true, false);
  const { capabilities } = await compatible.guest<{ capabilities: object }>("/me");
  expect(capabilities).toMatchObject({ groupJoinControl: 1 });
  expect(capabilities).not.toHaveProperty("groupMemberInvites");
  const snapshot = await compatible.host<Snapshot>(room + "/snapshot");
  expect(snapshot.room).not.toHaveProperty("member_invite_permission");
  expect(snapshot.room).not.toHaveProperty("memberInvitePermission");
  await expect(compatible.guest(room + "/invite-links", "POST", { operationId: randomUUID() }))
    .rejects.toThrow("ROLE_REQUIRED");
  await expect(compatible.host(room, "PATCH", {
    operationId: randomUUID(), expectedRevision: snapshot.room.revision, allowMemberInvites: false,
  })).rejects.toThrow("UNSUPPORTED_CAPABILITY");
  await expect(compatible.host("/conversations", "POST", {
    operationId: randomUUID(), kind: "group", name: "新群", participants: [], allowMemberInvites: true,
  })).rejects.toThrow("UNSUPPORTED_CAPABILITY");
  expect(await compatible.guest(room + "/invite-links/revoke", "POST", {
    token: spare.token, operationId: randomUUID(),
  })).toEqual({ revoked: true });
  expect(await compatible.third("/invite-links/preview", "POST", { token: link.token }))
    .toMatchObject({ requiresApproval: true, pendingRequest: { id: pending.requestId } });
  expect(await compatible.host(room + "/join-requests/" + pending.requestId + "/decide", "POST", {
    operationId: randomUUID(), decision: "approve",
  })).toEqual({ status: "approved", room: { id } });
  await compatible.close();
  const resumed = await open();
  expect(await resumed.third(room + "/snapshot")).toMatchObject({ room: { id, member_invite_permission: "all_members" } });
  await expect(resumed.third("/invite-links/preview", "POST", { token: spare.token }))
    .rejects.toThrow("INVITATION_UNAVAILABLE");
});

async function groupClients(withSend = false, extra?: "files" | "failures" | "follow" | "project") {
  const withFiles = extra === "files";
  const dir = path.join(process.cwd(), ".codex-audit");
  await mkdir(dir, { recursive: true });
  const buildDir = await mkdtemp(path.join(dir, "join-consumer-"));
  cleanups.push(() => rm(buildDir, { recursive: true, force: true }));
  const built = await build({
    stdin: {
      loader: "ts", resolveDir: source,
      contents: `
        ${extra === "project" ? `
          export { createCloudGroupRooms } from ${JSON.stringify(path.join(source!, "apps/desktop/src/main/maker-ipc/cloudGroupRoomsCore.ts"))};
          export { readGroupRepository } from "@cindy/maker-shared/botGroupChat";
          export { chatGroupManagementActor } from "@cindy/maker-shared/botGroupPresentation";
        ` : ""}
        ${extra === "follow" ? `
          export { createChatServerAgentTools } from ${JSON.stringify(path.join(source!, "apps/desktop/src/main/maker-ipc/chatServerAgentTools.ts"))};
          export { createGroupReplyFollows } from ${JSON.stringify(path.join(source!, "apps/desktop/src/main/maker-ipc/groupReplyFollows.ts"))};
        ` : ""}
        ${extra === "failures" ? `export { createChatExecutionCore } from ${JSON.stringify(path.join(source!, "apps/desktop/src/main/maker-ipc/chatExecutionCore.ts"))};` : ""}
        export { botGroupRuntimeFailureDetail } from "@cindy/maker-shared/botGroupChat";
        ${withFiles ? `export { createChatServerUpload } from ${JSON.stringify(path.join(source!, "apps/mobile/src/chat/chatServerUpload.ts"))};` : ""}
        ${withFiles ? `export { createChatMediaCore } from ${JSON.stringify(path.join(source!, "apps/desktop/src/main/maker-ipc/chatServerMediaCore.ts"))};` : ""}
        ${withSend ? `export { createChatGroupSend } from ${JSON.stringify(path.join(source!, "apps/desktop/src/main/maker-ipc/chatGroupSend.ts"))};` : ""}
        ${withSend ? `export { ChatResponseError, chatGroupFailure, retryableResponse, rateLimitDeadline } from ${JSON.stringify(path.join(source!, "apps/desktop/src/main/maker-ipc/chatServerErrors.ts"))};` : ""}
        export { createChatGroupManagement, chatGroupCapabilities } from ${JSON.stringify(path.join(source!, "apps/desktop/src/main/maker-ipc/chatServerGroupCore.ts"))};
        export { createMessageReaders, createThreadList } from ${JSON.stringify(path.join(source!, "apps/desktop/src/main/maker-ipc/chatServerReadsCore.ts"))};
        export { createHostReadReceipts } from ${JSON.stringify(path.join(source!, "apps/host/src/agent/groupReadReceiptsCore.ts"))};
        export { createConversationListState } from "@cindy/maker-shared/chatConversationList";
        export { chatGroupInvitationActor } from "@cindy/maker-shared/botGroupPresentation";
        export { runHiddenChatGroups } from ${JSON.stringify(path.join(source!, "apps/desktop/src/main/maker-ipc/hiddenChatGroupsCore.ts"))};
        export { createChatExecutionPlans } from ${JSON.stringify(path.join(source!, "apps/desktop/src/main/maker-ipc/chatExecutionPlans.ts"))};
        export { createChatServerClient, chatGroupView } from ${JSON.stringify(path.join(source!, "apps/mobile/src/chat/chatServerClient.ts"))};
      `,
    },
    bundle: true, format: "esm", platform: "node", write: false,
    plugins: [{
      name: "isolated-chat-journal",
      setup(builder) {
        // 普通发信不执行 BOT，也不加载整套推理 SDK。
        builder.onResolve({ filter: /^@cindy\/maker-core$/ }, ({ path }) =>
          extra === "failures" ? { path, namespace: "failure-code" } : { path, external: true, sideEffects: false });
        // 仅加载原桌面错误分类依赖的两个纯函数模块，避免初始化模型 SDK。
        builder.onLoad({ filter: /.*/, namespace: "failure-code" }, () => ({
          contents: `
            export * from ${JSON.stringify(path.join(source!, "packages/maker-core/src/session-send-outcome.ts"))};
            export * from ${JSON.stringify(path.join(source!, "packages/maker-core/src/agents/shared/overload-error.ts"))};
          `,
        }));
        // 群文件的前台上传不依赖原生后台文件系统和应用语言包。
        if (withFiles) builder.onResolve({ filter: /^(@\/i18n|expo-file-system)$/ }, ({ path }) =>
          ({ path, external: true, sideEffects: false }));
        // 仅隔离 Electron 的用户目录，发送意图和回执仍由原版 journal 读写。
        builder.onResolve({ filter: /appSessionState\.js$/ }, ({ importer }) =>
          /\/(chatSendJournal|chatServerMediaCore)\.ts$/.test(importer) ? { path: "journal", namespace: "isolated" } : undefined);
        builder.onLoad({ filter: /.*/, namespace: "isolated" }, () => ({
          contents: `import path from 'node:path'; export const ownerScopedUserDataPath=(...parts)=>path.join(${JSON.stringify(buildDir)},...parts);`,
        }));
      },
    }, pinnedClient(source!, commit)],
  });
  const file = path.join(buildDir, "consumer.mjs");
  await writeFile(file, built.outputFiles[0]!.text);
  return import(file);
}

test.skipIf(!source)("v206 移动端申请撤回、桌面管理原入口与独立 BOT 行级库 HTTP 互通", async () => {
  const { createChatGroupManagement, createChatServerClient } = await groupClients();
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

test.skipIf(!source).each(["desktop", "mobile"])(
  "v206 %s 原入口一次请求完成转让退群，重启后新群主一次请求解散并仅隐藏本人列表",
  async (platform) => {
    const { createChatGroupManagement, createChatServerClient, chatGroupCapabilities } = await groupClients();
    const { host, guest, id, room, human, token, close, open } = await workerFixture();
    await guest("/invite-links/accept", "POST", { operationId: randomUUID(), token });
    const other = (await guest<{ actor: { id: string } }>("/me")).actor.id;
    const writes: { route: string; body: unknown }[] = [];
    async function clients(call: typeof host, self: string) {
      const request = async (route: string, method?: string, body?: unknown, actor?: string) => {
        if (method === "POST") writes.push({ route, body });
        return call(route, method, body, actor);
      };
      const snapshot = () => request(room + "/snapshot");
      const caps = chatGroupCapabilities(await request("/me"));
      const desktop = createChatGroupManagement({
        request, selfId: () => self, snapshot, recentSnapshot: snapshot, capabilities: () => caps,
      });
      return { desktop, mobile: createChatServerClient(request) };
    }
    const owner = await clients(host, human);
    if (platform === "mobile") await owner.mobile.leave(id, randomUUID(), other);
    else await owner.desktop.manage(id, { type: "member", action: "leave", actorId: human, transferToActorId: other });
    expect(writes).toMatchObject([{
      route: room + "/members", body: { actorId: human, action: "leave", transferOwnerTo: other },
    }]);
    await close();
    const resumed = await open();
    await expect(resumed.host(room + "/snapshot")).rejects.toThrow("NOT_MEMBER");
    const snapshot = await resumed.guest<{ room: { revision: number } }>(room + "/snapshot");
    const next = await clients(resumed.guest, other);
    const expectedRevision = snapshot.room.revision;
    if (platform === "mobile") await next.mobile.dissolve(id, expectedRevision, randomUUID());
    else await next.desktop.manage(id, { type: "dissolve", expectedRevision });
    expect(writes.slice(1)).toMatchObject([{
      route: room + "/dissolve", body: { expectedRevision, hideFromList: true },
    }]);
    await resumed.close();
    const final = await open();
    expect(await final.guest("/conversation-list-state")).toEqual([{ conversationId: id, revision: 1, hidden: true }]);
    expect(await final.host("/conversation-list-state")).toEqual([]);
    await expect(final.guest(room + "/snapshot")).resolves.toMatchObject({ room: { archived: true, dissolved_by: other } });
  }, 30_000,
);

test("群消息通知偏好仅当前账号可见，SQLite 重启和旧操作重试不覆盖新设置", async () => {
  const { open, room, host, guest, close, token } = await workerFixture();
  await guest("/invite-links/accept", "POST", { token, operationId: randomUUID() });
  const mute = { operationId: randomUUID(), notificationMode: "none", readSeq: "0" };
  await guest(room + "/read", "POST", mute);
  expect(await guest(room + "/snapshot")).toMatchObject({ reads: [{ muted: true }] });
  expect(JSON.stringify(await host(room + "/snapshot"))).not.toMatch(/notificationMode|notification_scope|muted/);
  expect(JSON.stringify(await host(room + "/members"))).not.toMatch(/notificationMode|notification_scope|muted/);
  await guest(room + "/read", "POST", { ...mute, operationId: randomUUID(), notificationMode: "mentions" });
  await close();
  const resumed = await open();
  await resumed.guest(room + "/read", "POST", mute);
  expect(await resumed.guest(room + "/snapshot")).toMatchObject({
    reads: [{ muted: false, notification_scope: "mentions" }],
  });
  expect(JSON.stringify(await resumed.host(room + "/snapshot"))).not.toMatch(/notificationMode|notification_scope|muted/);
});

async function inviteBot(call: Awaited<ReturnType<typeof workerFixture>>["host"], room: string, name: string) {
  const actor = await call<{ id: string }>("/actors", "POST", {
    operationId: randomUUID(), kind: "bot", externalId: randomUUID(), name,
  });
  await call("/actors/" + actor.id, "PATCH", { homeDeviceId: "a", expectedHomeDeviceId: null });
  await call(room + "/members", "POST", { operationId: randomUUID(), action: "invite", actorId: actor.id });
  return actor.id;
}

test.skipIf(!source)("v206 移动端跳过后续发言，行级库重启后桌面跳过排队发言", async () => {
  const { createChatExecutionPlans, createChatServerClient } = await groupClients();
  const { id, room, host, human, bot, close, open } = await workerFixture();
  const second = await inviteBot(host, room, "第二位"), third = await inviteBot(host, room, "第三位");
  await host(room + "/messages", "POST", {
    operationId: randomUUID(), mentions: [bot, second, third], content: [{ type: "text", text: "讨论" }],
  });
  type Plan = { id: string; revision: number; activeExecution: { id: string } };
  const [plan] = await host<Plan[]>(room + "/plans");
  await createChatServerClient(host).actPlan(id, plan, { action: "skip", position: 1 }, randomUUID());
  await close();
  const resumed = await open();
  const desktop = createChatExecutionPlans({
    request: resumed.host, projection: { isAssistant: () => false }, selfId: human,
    recentSnapshot: () => resumed.host(room + "/snapshot"), groupRoom: () => id,
    replacePlanIntent: () => {}, changed: () => {},
  }, () => {});
  await desktop.actPlan({
    groupId: id, planId: plan!.id, position: 0, action: "skip", executionId: plan!.activeExecution.id,
  }, "skip");
  await resumed.close();
  const final = await open();
  expect(await final.host(room + "/plans")).toMatchObject([{
    id: plan!.id, current_step: 2, revision: plan!.revision + 2,
    steps: [{ status: "skipped" }, { status: "skipped" }, { botId: third, status: "running" }],
  }]);
  const claim = (actor: string) => final.host("/executions/claim", "POST", {
    operationId: randomUUID(), executorId: "test", accessPolicyVersion: 1, planVersion: 1,
  }, actor);
  expect(await claim(bot)).toEqual({ execution: null });
  expect(await claim(second)).toEqual({ execution: null });
  expect(await claim(third)).toMatchObject({ execution: { bot_id: third, plan_step: 2 } });
}, 30_000);

test.skipIf(!source)("v206 隐藏群跨移动与桌面恢复，解散后仍可查看本人已隐藏的历史群", async () => {
  const { createChatServerClient, createConversationListState, runHiddenChatGroups } = await groupClients();
  const { id, room, host, guest, token, close, open } = await workerFixture();
  await guest("/invite-links/accept", "POST", { operationId: randomUUID(), token });
  expect(await guest("/me")).toMatchObject({
    capabilities: { conversationListStateVersion: 1, groupListRecovery: 1 },
  });
  await createChatServerClient(guest).hide(id, randomUUID());
  expect(await createChatServerClient(host).listHiddenGroups()).toEqual([]);
  await close();
  const restored = await open();
  const state = createConversationListState();
  const desktop = (action: unknown) => runHiddenChatGroups(action, state, restored.guest, true, () => {});
  expect(await desktop({ type: "list" })).toEqual({ groups: [{ id, name: "本地联调", revision: 1 }] });
  await desktop({ type: "restore", id, revision: 1 });
  expect(await createChatServerClient(restored.guest).listHiddenGroups()).toEqual([]);
  const snapshot = await restored.host<{ room: { revision: number } }>(room + "/snapshot");
  const owner = createChatServerClient(restored.host);
  await owner.dissolve(id, snapshot.room.revision, randomUUID());
  expect(await owner.listHiddenGroups()).toEqual([{
    id, name: "本地联调", revision: 1, dissolvedAt: expect.any(String),
  }]);
  await owner.restoreHiddenGroup(id, 1, randomUUID());
  expect(await owner.listHiddenGroups()).toEqual([]);
  expect(await restored.host(room + "/snapshot")).toMatchObject({ room: { archived: true, dissolved_at: expect.any(String) } });
}, 30_000);

test.skipIf(!source)("v206 桌面与移动原停止入口按代次只停止本人 BOT，保留另一成员的讨论步骤", async () => {
  const { createChatExecutionPlans, createChatServerClient } = await groupClients();
  for (const platform of ["desktop", "mobile"]) {
    const { id, room, host, guest, human, bot, token } = await workerFixture();
    await guest("/invite-links/accept", "POST", { operationId: randomUUID(), token });
    expect(await host("/me")).toMatchObject({ capabilities: { groupStopRunEpoch: 1 } });
    const peer = await inviteBot(guest, room, "协作成员");
    await host(room + "/messages", "POST", {
      operationId: randomUUID(), mentions: [bot, peer], content: [{ type: "text", text: "协作讨论" }],
    });
    // 入群欢迎和正式讨论可能同时排队，只停止本人 BOT 的全部待执行任务。
    const queued = await host<{ id: string; bot_id: string; status: string; epoch: number }[]>(room + "/executions");
    const expected = queued.filter(e => e.bot_id === bot && e.status === "queued")
      .map(e => room + "/executions/" + e.id + "/control?runEpoch=" + (e.epoch + 1));
    expect(expected.length).toBeGreaterThan(0);
    const writes: string[] = [];
    const request = (route: string, method?: string, body?: unknown, actor?: string) => {
      if (method === "POST") writes.push(route);
      return host(route, method, body, actor);
    };
    if (platform === "mobile") await createChatServerClient(request).stop(id, randomUUID());
    else await createChatExecutionPlans({
      request, projection: { isAssistant: () => false }, selfId: human,
      recentSnapshot: () => host(room + "/snapshot"), groupRoom: () => id,
      replacePlanIntent: () => {}, changed: () => {}, hasPlanning: () => false,
    }, () => {}).stopRound(id);
    expect(writes.sort()).toEqual(expected.sort());
    expect(await host(room + "/plans")).toMatchObject([{
      status: "waiting", steps: [{ status: "failed" }, { botId: peer, status: "pending" }],
    }]);
  }
}, 30_000);

test.skipIf(!source)("v206 桌面授权、移动成员签发私有链接，行级库重启后收回权限", async () => {
  const { chatGroupInvitationActor, chatGroupCapabilities, createChatGroupManagement, createChatServerClient } = await groupClients();
  const { id, room, host, guest, token, human, close, open } = await workerFixture();
  await guest("/invite-links/accept", "POST", { operationId: randomUUID(), token });
  const snap = () => host(room + "/snapshot");
  const caps = chatGroupCapabilities(await host("/me"));
  expect(caps.supportsMemberInvites).toBe(true);
  const desktop = createChatGroupManagement({
    request: host, selfId: () => human, recentSnapshot: snap, capabilities: () => caps,
  });
  await desktop.prepareUpdate({ groupId: id, memberInvitePermission: "all_members" })(await snap());
  // 此处只验签发与身份，外部分享短链不在隔离环境执行。
  const client = createChatServerClient(guest, undefined, undefined, { create: (_id: string, value: string) => value });
  const { snapshot, self } = await client.groupSettings(id);
  expect(snapshot.room).toMatchObject({ member_invite_permission: "all_members", allow_member_invites: true });
  const actor = chatGroupInvitationActor(snapshot.members, self, snapshot.room.member_invite_permission);
  expect(actor).toBe(self);
  const { link } = await client.createInvite(id, actor, randomUUID());
  expect(await host("/invite-links/preview", "POST", { token: link })).toMatchObject({ groupId: id });
  await close();
  const resumed = await open();
  const manager = createChatServerClient(resumed.host);
  const current = await manager.groupSettings(id);
  await manager.manageGroup(id, human, {
    type: "update", expectedRevision: current.snapshot.room.revision, memberInvitePermission: "managers_only",
  }, randomUUID());
  await expect(resumed.guest(room + "/invite-links", "POST", { operationId: randomUUID() })).rejects.toThrow("ROLE_REQUIRED");
  await expect(resumed.host("/invite-links/preview", "POST", { token: link })).rejects.toThrow("INVITATION_UNAVAILABLE");
}, 30_000);

test.skipIf(!source)("v206 桌面推进已读、Host 收私有回执并显示详情，SQLite 重启后仍能恢复", async () => {
  const { createChatGroupManagement, chatGroupCapabilities, createHostReadReceipts, createMessageReaders } =
    await groupClients();
  const { url, host, guest, id, room, human, token, close, open } = await workerFixture();
  const peer = (await guest<{ actor: { id: string } }>("/me")).actor.id;
  await guest("/invite-links/accept", "POST", { operationId: randomUUID(), token });
  const message = await host<{ id: string; seq: string }>(room + "/messages", "POST", {
    operationId: randomUUID(), content: [{ type: "text", text: "双端回执" }], mentions: [],
  });
  const caps = chatGroupCapabilities(await host("/me"));
  expect(caps.supportsMessageReaders).toBe(true);
  const receipt = createHostReadReceipts((actor: string) => actor);
  const view = { serverSequence: message.seq, isSelf: true, readByOthers: false };
  const initial = await host(room + "/snapshot");
  const mark = (snapshot: unknown) => receipt.mark([view], receipt.positions(human, caps.supportsMessageReaders, id, snapshot));
  mark(initial);
  expect(view.readByOthers).toBe(false);
  const desktop = createChatGroupManagement({
    capabilities: () => caps, cachedSnapshot: () => undefined, recentSnapshot: () => guest(room + "/snapshot"),
    writeReadState: (_room: string, body: object) => guest(room + "/read", "POST", body),
  });
  const owner = await subscribeReceipts(url, "one:b");
  await desktop.manage(id, { type: "read", messageId: message.id });
  await expect.poll(() => owner.receipts().length).toBe(1);
  expect(receipt.receive(human, owner.receipts()[0], (watched: string) => watched === id)).toBe(id);
  mark(initial);
  expect(view.readByOthers).toBe(true);
  await close();
  const reopened = await open();
  view.readByOthers = false;
  mark(await reopened.host(room + "/snapshot"));
  expect(view.readByOthers).toBe(true);
  const list = createMessageReaders({
    supported: () => caps.supportsMessageReaders, room: () => id, api: reopened.host,
    refresh: () => reopened.host(room + "/snapshot"), checkAccess: () => {}, canCache: () => true,
    memberName: (member: { name: string }) => member.name,
  });
  expect(await list.read({ groupId: id, messageId: message.id })).toMatchObject({
    readers: { messageId: message.id, readCount: 1, listed: true, readers: [{ actorId: peer, readAt: null }] },
  });
}, 30_000);

test.skipIf(!source)("v206 桌面上传并设置群头像，移动端读到后可清除，SQLite 重启保持一致", async () => {
  const { createChatGroupManagement, createChatServerClient, chatGroupCapabilities } = await groupClients();
  const { host, guest, id, room, human, token, close, open, url } = await workerFixture();
  await guest("/invite-links/accept", "POST", { operationId: randomUUID(), token });
  const caps = chatGroupCapabilities(await host("/me"));
  expect(caps.supportsGroupAvatar).toBe(true);
  const desktop = createChatGroupManagement({
    request: host, selfId: () => human, snapshot: () => host(room + "/snapshot"), capabilities: () => caps,
  });
  const avatar = await uploadAvatar({ url });
  await desktop.setGroupAvatar(id, avatar);
  const peer = await createChatServerClient(guest).groupSettings(id);
  expect(peer.snapshot.room.avatar).toBe(avatar);
  await close();
  const resumed = await open();
  const mobile = createChatServerClient(resumed.host);
  const current = await mobile.groupSettings(id);
  expect(current.snapshot.room.avatar).toBe(avatar);
  await mobile.manageGroup(id, human, {
    type: "update", expectedRevision: current.snapshot.room.revision, avatar: null,
  }, randomUUID());
  expect(await resumed.guest(room + "/snapshot")).toMatchObject({ room: { avatar: null } });
}, 30_000);

async function desktopSender(
  started: Pick<Awaited<ReturnType<typeof workerFixture>>, "host" | "url">,
  human: string, clients: Awaited<ReturnType<typeof groupClients>>, media?: unknown,
) {
  const { createChatGroupSend, chatGroupCapabilities } = clients;
  const calls: { route: string; method: string; body?: unknown }[] = [];
  const api = (route: string, method = "GET", body?: unknown, actor?: string) => {
    calls.push({ route, method, body });
    return started.host(route, method, body, actor);
  };
  // v206 chatServer.ts 分别从群能力投影及 /me 获取这两项。
  const me = await started.host<{ capabilities: { groupSingleSpeaker?: number } }>("/me");
  const caps = { ...chatGroupCapabilities(me), singleSpeaker: me.capabilities.groupSingleSpeaker === 1 };
  expect(caps.singleSpeaker).toBe(true);
  expect(caps.independentReplies).toBe(true);
  const desktop = createChatGroupSend({
    endpoint: started.url, preloadJournalRooms: false, current: () => true, self: () => human,
    api, changed: () => {}, resolveGroup: async (group: string) => group,
    groupSnapshot: (group: string) => api("/conversations/" + group + "/snapshot"),
    directSnapshot: (room: string) => api("/conversations/" + room + "/snapshot"),
    snapshotNeedsConfirmation: () => false, localBot: () => undefined,
    media: media ?? { upload: async () => [] },
    runtime: media ? {
      // 只替代本地文件选择。原上传、发送与下载仍走 v206 实现。
      prepareAttachments: async ({ attachments }: { attachments: unknown[] }) => ({ ok: true, attachments, commit: () => {} }),
    } : {},
    caps: () => caps, safe: (work: () => unknown) => work(),
  });
  return { desktop, caps, api, calls };
}

test.skipIf(!source)("v206 桌面与手机按独立回复声明发消息，退回同库后旧端仍可续聊", async () => {
  const clients = await groupClients(true);
  const { chatGroupCapabilities, createChatServerClient } = clients;
  const { open, close, id, room, human } = await workerFixture();
  await close();
  const started = await open(true, true, true);
  const { desktop, api, calls } = await desktopSender(started, human, clients);
  const mentions = { all: false, botIds: [] };
  // 改接 HTTP 真服务。复用 v206 chatServer.test.ts 的 independent-send 用例和断言。
  const input = { groupId: id, text: "Another thing", clientId: "independent-send", mentions };
  const sent = await desktop.sendMessage(input);
  expect(sent).toMatchObject({ ok: true, messageId: expect.any(String) });
  expect(await desktop.sendMessage(input)).toEqual(sent);
  const messages = () => calls.filter(c => c.route === room + "/messages" && c.method === "POST");
  expect(messages()).toHaveLength(1);
  expect(messages()[0]!.body).toMatchObject({ independentReplies: true });
  expect(messages()[0]!.body).not.toHaveProperty("deferExecution", true);
  expect(calls.some(c => c.route.endsWith("/plans"))).toBe(false);

  const mobile = createChatServerClient(api);
  await mobile.groupSettings(id);
  const reply = await mobile.send(id, {
    clientId: randomUUID(), text: "引用单独提问", mentions, threadRootId: sent.messageId, quote: { messageId: sent.messageId },
  });
  expect(messages()[1]!.body).toMatchObject({ independentReplies: true, replyToId: sent.messageId, threadRootId: sent.messageId });
  const other = await desktop.sendMessage({ ...input, clientId: randomUUID() });
  await expect(api(room + "/messages", "POST", {
    ...messages()[1]!.body as object, operationId: randomUUID(), threadRootId: other.messageId,
  })).rejects.toThrow("QUOTE_UNAVAILABLE");
  await started.close();
  const fallback = await open(true, true, "accept");
  expect(chatGroupCapabilities(await fallback.host("/me")).independentReplies).toBe(false);
  await expect(fallback.host(room + "/messages", "POST", {
    ...messages()[0]!.body as object, operationId: randomUUID(),
  })).resolves.toHaveProperty("id");
  await expect(fallback.host(room + "/messages/" + reply.id)).resolves.toMatchObject({ id: reply.id });
  const legacy = createChatServerClient(fallback.host);
  await legacy.groupSettings(id);
  await expect(legacy.send(id, { clientId: randomUUID(), text: "继续交流", mentions })).resolves.toBeTruthy();
}, 30_000);

test.skipIf(!source)("v206 桌面与手机共用话题、锁与标题，SQLite 兼容阶段保留原权限和锁", async () => {
  const { createChatGroupManagement, chatGroupCapabilities, createChatServerClient } = await groupClients();
  const { guest, token, room, id, human, close, open } = await workerFixture();
  await guest("/invite-links/accept", "POST", { operationId: randomUUID(), token });
  await close();
  const next = await open(true, true, "accept", { groupTopicMode: true });
  const caps = chatGroupCapabilities(await next.host("/me"));
  expect(caps).toMatchObject({ supportsTopicMode: true, supportsTopicLock: true, independentReplies: false });
  const snapshot = () => next.host(room + "/snapshot");
  const desktop = createChatGroupManagement({
    request: next.host, selfId: () => human, recentSnapshot: snapshot, capabilities: () => caps,
  });
  await desktop.prepareUpdate({ groupId: id, chatMode: "topic", topicPostPermission: "managers", replyMode: "mentioned" })(await snapshot());
  const owner = createChatServerClient(next.host);
  const mobile = createChatServerClient(next.guest);
  await owner.groupSettings(id);
  expect((await mobile.groupSettings(id)).snapshot.room).toMatchObject({
    chat_mode: "topic", topic_post_permission: "managers", response_mode: "mentioned",
  });
  const text = { text: "异地协作", mentions: { all: false, botIds: [] } };
  const root = await owner.send(id, { ...text, clientId: randomUUID(), title: " 汇总\n任务 " });
  const reply = { ...text, threadRootId: root.id, clientId: randomUUID() };
  await mobile.send(id, reply);
  await desktop.manage(id, { type: "lockTopic", messageId: root.id, locked: true });
  await expect(mobile.send(id, { ...reply, clientId: randomUUID() })).rejects.toThrow("TOPIC_LOCKED");
  expect(await next.guest(room + "/threads")).toMatchObject({
    threads: [expect.objectContaining({ locked: true, root: expect.objectContaining({ title: "汇总 任务", locked: true }) })],
  });
  await next.close();

  const back = await open(true, true, "accept");
  const legacy = createChatServerClient(back.guest);
  await legacy.groupSettings(id);
  expect(legacy.lifecycleCapabilities()).toMatchObject({ supportsTopicMode: false, supportsTopicLock: false });
  await expect(legacy.send(id, { ...text, clientId: randomUUID() })).rejects.toThrow("TOPIC_POST_FORBIDDEN");
  await expect(legacy.send(id, { ...reply, clientId: randomUUID() })).rejects.toThrow("TOPIC_LOCKED");
  await back.close();

  const restored = await open(true, true, "accept", { groupTopicMode: true });
  const admin = createChatServerClient(restored.host);
  const current = await admin.groupSettings(id);
  await admin.manageGroup(id, human, {
    type: "update", expectedRevision: current.snapshot.room.revision, chatMode: "standard",
  }, randomUUID());
  await admin.manageGroup(id, human, { type: "lockTopic", messageId: root.id, locked: false }, randomUUID());
  await expect(createChatServerClient(restored.guest).send(id, { ...reply, clientId: randomUUID() })).resolves.toHaveProperty("id");
}, 30_000);

test.skipIf(!source)("v206 双端设置与限频解析，SQLite 同库重启、兼容回退和重新启用", async () => {
  const { createChatGroupManagement, chatGroupCapabilities, createChatServerClient, ChatResponseError,
    rateLimitDeadline, retryableResponse, chatGroupFailure } = await groupClients(true);
  const { guest, token, room, id, human, close, open } = await workerFixture();
  await guest("/invite-links/accept", "POST", { operationId: randomUUID(), token });
  await close();
  const next = await open(true, true, "accept", { groupTopicMode: true, groupSlowmode: true });
  const caps = chatGroupCapabilities(await next.host("/me"));
  expect(caps.supportsSlowmode).toBe(true);
  const snapshot = () => next.host(room + "/snapshot");
  const desktop = createChatGroupManagement({
    request: next.host, selfId: () => human, recentSnapshot: snapshot, capabilities: () => caps,
  });
  await desktop.prepareUpdate({ groupId: id, chatMode: "topic", slowmodeSeconds: 30 })(await snapshot());
  const owner = createChatServerClient(next.host);
  const current = await owner.groupSettings(id);
  expect(current.snapshot.room.slowmode_seconds).toBe(30);
  await owner.manageGroup(id, human, {
    type: "update", expectedRevision: current.snapshot.room.revision, topicPostSlowmodeSeconds: 300,
  }, randomUUID());
  const mobile = createChatServerClient(next.guest);
  expect((await mobile.groupSettings(id)).snapshot.room.topic_post_slowmode_seconds).toBe(300);
  expect(mobile.lifecycleCapabilities().supportsSlowmode).toBe(true);
  const text = { text: "进度", mentions: { all: false, botIds: [] } };
  const root = await mobile.send(id, { ...text, clientId: randomUUID() });
  const reply = { ...text, threadRootId: root.id, clientId: randomUUID() };
  await mobile.send(id, reply);
  const post = () => ({ operationId: randomUUID(), content: [{ type: "text", text: "再发一条" }] });
  const limited = await fetch(next.url + "/v1" + room + "/messages", {
    method: "POST", headers: { Authorization: "Bearer two:b", "Content-Type": "application/json" },
    body: JSON.stringify(post()),
  });
  expect(limited.status).toBe(429);
  expect(limited.headers.has("retry-after")).toBe(false);
  const { error } = await limited.json() as { error: { code: string; details: { retryAt: number; retryAfterMs: number } } };
  const failure = new ChatResponseError(error.code, limited.status, undefined, error.details);
  expect(chatGroupFailure(failure)).toMatchObject({
    ok: false, errorCode: "SLOWMODE_LIMITED", slowmodeScope: "topic_post", retryAt: expect.any(Number),
  });
  expect(error.details.retryAfterMs).toBeGreaterThan(0);
  expect(error.details.retryAfterMs).toBeLessThanOrEqual(300_000);
  expect(retryableResponse(failure)).toBe(false);
  expect(rateLimitDeadline(failure, 30_000)).toBeUndefined();
  await next.close();

  const back = await open(true, true, "accept");
  expect(await back.guest("/me")).not.toHaveProperty("capabilities.groupSlowmode");
  await expect(back.guest(room + "/messages", "POST", post())).rejects.toThrow("SLOWMODE_LIMITED");
  const change = async (slowmodeSeconds: number) => {
    const view = await back.host<{ room: { revision: number } }>(room + "/snapshot");
    return back.host(room, "PATCH", { operationId: randomUUID(), expectedRevision: view.room.revision, slowmodeSeconds });
  };
  await expect(change(6)).rejects.toThrow("UNSUPPORTED_CAPABILITY");
  await expect(change(0)).resolves.toHaveProperty("slowmode_seconds", 0);
  await back.close();

  const restored = await open(true, true, "accept", { groupTopicMode: true, groupSlowmode: true });
  const client = createChatServerClient(restored.guest);
  await client.groupSettings(id);
  await expect(client.send(id, { ...reply, clientId: randomUUID() })).resolves.toHaveProperty("id");
  await expect(client.send(id, { ...text, clientId: randomUUID() })).rejects.toThrow("SLOWMODE_LIMITED");
}, 30_000);

test.skipIf(!source)("v206 桌面开启普通群 BOT 跟帖、手机发问后关闭跟帖并从原话题读取在途交付", async () => {
  const { createChatGroupManagement, chatGroupCapabilities, createChatServerClient } = await groupClients();
  const { open, close, id, room, human, bot, token, guest } = await workerFixture();
  await guest("/invite-links/accept", "POST", { operationId: randomUUID(), token });
  await close();
  const current = await open(true, true, true, { groupBotReplyInThread: true });
  const caps = chatGroupCapabilities(await current.host("/me"));
  expect(caps.supportsBotReplyInThread).toBe(true);
  const snapshot = () => current.host(room + "/snapshot");
  const desktop = createChatGroupManagement({
    request: current.host, selfId: () => human, recentSnapshot: snapshot, capabilities: () => caps,
  });
  await desktop.prepareUpdate({ groupId: id, botReplyInThread: true })(await snapshot());
  const mobile = createChatServerClient(current.guest);
  expect((await mobile.groupSettings(id)).snapshot.room.bot_reply_in_thread).toBe(true);
  expect(mobile.lifecycleCapabilities().supportsBotReplyInThread).toBe(true);
  const source = await mobile.send(id, {
    text: "检查结果", mentions: { botIds: [bot], all: false }, clientId: randomUUID(),
  });
  const executorId = "synthetic-host";
  const claim = { operationId: randomUUID(), executorId, accessPolicyVersion: 1 };
  const { execution } = await current.host<{ execution: { id: string; epoch: number } }>("/executions/claim", "POST", claim, bot);
  expect(execution).toMatchObject({ source_message_id: source.id, target_thread_root_id: source.id });
  const admin = createChatServerClient(current.host);
  const settings = await admin.groupSettings(id);
  await admin.manageGroup(id, human, {
    type: "update", expectedRevision: settings.snapshot.room.revision, botReplyInThread: false,
  }, randomUUID());
  await current.host(room + "/executions/" + execution.id, "POST", {
    operationId: randomUUID(), executorId, epoch: execution.epoch, action: "complete",
    content: [{ type: "text", text: "分组完成" }],
  }, bot);
  const thread = await mobile.load(id, undefined, source.id);
  expect(thread.messages).toContainEqual(expect.objectContaining({ authorId: bot, threadRootId: source.id }));
  const main = await mobile.load(id);
  expect(main.messages).not.toContainEqual(expect.objectContaining({ authorId: bot }));
  expect(main.messages).toContainEqual(expect.objectContaining({ id: source.id, replyCount: 1 }));
}, 30_000);

test.skipIf(!source)("v206 桌面展开广播与手机只传范围投向同一批成员，话题内广播不计个人点名", async () => {
  const clients = await groupClients(true);
  const { createChatServerClient, createChatGroupManagement } = clients;
  const { open, close, room, id, guest, token, human, bot } = await workerFixture();
  await guest("/invite-links/accept", "POST", { operationId: randomUUID(), token });
  const guestId = (await guest<{ actor: { id: string } }>("/me")).actor.id;
  await close();
  const active = await open(true, true, true, { groupMentionAudiences: true });
  const { desktop, caps, api, calls } = await desktopSender(active, human, clients);
  expect(caps).toMatchObject({ supportsMentionAudiences: true, supportsMemberMentionAll: true });
  const snapshot = () => active.host(room + "/snapshot");
  const controls = createChatGroupManagement({
    request: active.host, selfId: () => human, recentSnapshot: snapshot, capabilities: () => caps,
  });
  await controls.prepareUpdate({ groupId: id, allowMemberMentionAll: true, allowMentionAllBots: true })(await snapshot());
  const mobile = createChatServerClient(active.guest);
  const current = await mobile.groupSettings(id);
  expect(current.snapshot.room).toMatchObject({ allow_member_mention_all: true, allow_mention_all_bots: true });
  const humans = { all: true, botIds: [] };
  const root = await desktop.sendMessage({ groupId: id, text: "提醒群成员", clientId: randomUUID(), mentions: humans });
  expect(root.ok).toBe(true);
  expect(calls.find(c => c.route === room + "/messages")!.body).toMatchObject({
    mentions: [guestId], mentionAudience: "humans",
  });
  await mobile.send(id, { threadRootId: root.messageId, text: "进度更新", mentions: humans, clientId: randomUUID() });
  expect(await api(room + "/threads")).toMatchObject({ threads: [{
    mentionedMe: false, lastMention: null, unread: { mentioned: false },
    latestReply: { mentionAudience: "humans", mentions: [human] },
  }] });
  const actors = { all: false, allBots: true, botIds: [] };
  const sent = await desktop.sendMessage({ groupId: id, text: "请各自回复", clientId: randomUUID(), mentions: actors });
  expect(sent.ok).toBe(true);
  const message = await mobile.send(id, { text: "请跟进", mentions: actors, clientId: randomUUID() });
  for (const target of [sent.messageId, message.id]) {
    expect(await api(room + "/messages/" + target)).toMatchObject({ mentionAudience: "bots", mentions: [bot] });
  }
  await active.close();
  const fallback = await open(true, true, "accept", { groupMentionAudiences: "accept" });
  expect(await fallback.host("/me")).not.toHaveProperty("capabilities.groupMentionAudiences");
  expect(await fallback.guest(room + "/messages/" + message.id)).toMatchObject({ mentionAudience: "bots", mentions: [bot] });
}, 30_000);

test.skipIf(!source)("v206 桌面和移动端区分真人和 BOT 邀请权限，SQLite 回退保留既有限制", async () => {
  const { createChatGroupManagement, chatGroupCapabilities, createChatServerClient, chatGroupView } = await groupClients();
  const { open, close, id, room, human, token, guest } = await workerFixture();
  await guest("/invite-links/accept", "POST", { operationId: randomUUID(), token });
  const other = await guest<{ id: string }>("/actors", "POST", {
    operationId: randomUUID(), kind: "bot", name: "协作 BOT", externalId: randomUUID(),
  });
  const add = { type: "member", actorId: other.id, action: "invite" };
  const flags = { groupBotInvites: true };
  await close();
  const active = await open(true, true, true, flags);
  const snapshot = () => active.host(room + "/snapshot");
  const caps = chatGroupCapabilities(await active.host("/me"));
  const desktop = createChatGroupManagement({
    request: active.host, selfId: () => human, recentSnapshot: snapshot, capabilities: () => caps,
  });
  await desktop.prepareUpdate({
    groupId: id, memberInvitePermission: "all_members", botInvitePermission: "managers_only",
  })(await snapshot());
  const client = createChatServerClient(active.guest);
  const settings = await client.groupSettings(id);
  const view = chatGroupView({ snapshot: settings.snapshot, messages: [], before: null }, settings.self, [], "group");
  expect(view).toMatchObject({ canInvite: true, canInviteBots: false, botInvitePermission: "managers_only" });
  await expect(client.manageGroup(id, undefined, add, randomUUID())).rejects.toThrow("BOT_INVITE_FORBIDDEN");
  await active.close();
  const back = await open();
  expect(await back.guest("/me")).not.toHaveProperty("capabilities.groupBotInvites");
  const legacy = createChatServerClient(back.guest);
  const paused = (await legacy.groupSettings(id)).snapshot.room;
  expect(paused.bot_invite_permission).toBe("managers_only");
  await expect(back.host(room, "PATCH", {
    operationId: randomUUID(), expectedRevision: paused.revision, botInvitePermission: "all_members",
  })).rejects.toThrow("UNSUPPORTED_CAPABILITY");
  await expect(legacy.manageGroup(id, undefined, add, randomUUID())).rejects.toThrow("BOT_INVITE_FORBIDDEN");
  await back.close();
  const resumed = await open(true, true, true, flags);
  const manager = createChatServerClient(resumed.host);
  const current = await manager.groupSettings(id);
  await manager.manageGroup(id, human, {
    type: "update", expectedRevision: current.snapshot.room.revision, botInvitePermission: "all_members",
  }, randomUUID());
  const restored = createChatServerClient(resumed.guest);
  await restored.manageGroup(id, undefined, add, randomUUID());
  expect((await restored.groupSettings(id)).snapshot.members).toContainEqual(expect.objectContaining({
    id: other.id, kind: "bot", state: "joined", ownerActorId: settings.self,
  }));
}, 30_000);

test.skipIf(!source)("v206 桌面上传中文群文件，移动端读取和引用，重启后重新签发并复核成员资格", async () => {
  const origin = "https://objects.test";
  const clients = await groupClients(true, "files");
  const { open, close, id, room, human, token } = await workerFixture(origin);
  await close();
  const started = await open(true, true, true, { groupMentionAudiences: true, groupBotInvites: true });
  await started.guest("/invite-links/accept", "POST", { operationId: randomUUID(), token });
  const transfer = (base: string, url: string, init?: RequestInit) => {
    const target = new URL(url);
    expect(target.origin).toBe(origin);
    return fetch(base + target.pathname + target.search, { ...init, redirect: "error" });
  };
  const files = clients.createChatMediaCore({
    fetch: (url: string, init?: RequestInit) => transfer(started.url, url, init),
    captureCacheValidity: () => () => {}, cacheGeneration: () => 0, isTransientGetTransportReset: () => false,
  }, started.host, () => true, origin);
  const { desktop, calls } = await desktopSender(started, human, clients, files);
  const name = "运维周报（示例）.html";
  const bytes = Buffer.from("<!doctype html><meta charset=utf-8><title>巡检</title>");
  const attachment = {
    id: randomUUID(), name, mimeType: "application/octet-stream", category: "file",
    size: bytes.length, path: null, url: null, readBytes: async () => bytes,
  };
  const mentions = { all: false, botIds: [] };
  const input = { groupId: id, clientId: randomUUID(), text: "", mentions, attachments: [attachment] };
  const sent = await desktop.sendMessage(input);
  expect(sent).toMatchObject({ ok: true, messageId: expect.any(String) });
  expect(await desktop.sendMessage(input)).toEqual(sent);
  const posts = calls.filter(c => c.route === room + "/messages" && c.method === "POST");
  expect(posts).toHaveLength(1);
  expect(posts[0]!.body).toMatchObject({ independentReplies: true, content: [{ type: "media", caption: name }] });
  const mobile = clients.createChatServerClient(started.guest);
  await mobile.groupSettings(id);
  const page = await mobile.snapshot(id);
  const message = page.messages.find((m: { id: string }) => m.id === sent.messageId);
  expect(message.content).toMatchObject([{ type: "media", caption: name, mediaId: expect.any(String) }]);
  const mediaId = message.content[0].mediaId;
  expect(await readFile((await files.download(id, mediaId)).path)).toEqual(bytes);
  const signed = await mobile.media(id, mediaId);
  expect(signed).toMatchObject({ name, mimeType: attachment.mimeType, size: bytes.length });
  expect(Buffer.from(await (await transfer(started.url, signed.url)).arrayBuffer())).toEqual(bytes);
  const receipt = Buffer.from("巡检核对记录");
  const upload = clients.createChatServerUpload({
    current: () => true, operationId: randomUUID, request: started.guest,
    put: async (url: string, _uri: string, type: string) => {
      const result = await transfer(started.url, url, {
        method: "PUT", headers: { "Content-Type": type }, body: new Uint8Array(receipt),
      });
      expect(result.status).toBe(200);
      await result.body?.cancel();
    },
  });
  const file = await upload(id, { name: "核对记录.txt", size: receipt.length, mimeType: "text/plain" }, "test-file");
  await expect(started.host(room + "/media/" + file.id)).rejects.toThrow("MEDIA_NOT_FOUND");
  const reply = await mobile.send(id, {
    clientId: randomUUID(), text: "已核对", mentions, attachments: [file], threadRootId: sent.messageId, quote: { messageId: sent.messageId },
  });
  expect(await started.host(room + "/messages/" + reply.id)).toMatchObject({ threadRootId: sent.messageId });
  expect(await readFile((await files.download(id, file.id)).path)).toEqual(receipt);
  await expect(started.third(room + "/media/" + mediaId)).rejects.toThrow("CONVERSATION_NOT_FOUND");
  await started.close();
  const resumed = await open(true, true, "accept");
  expect((await transfer(resumed.url, signed.url)).status).toBe(403);
  const returned = clients.createChatServerClient(resumed.guest);
  const renewed = await returned.media(id, mediaId);
  expect(Buffer.from(await (await transfer(resumed.url, renewed.url)).arrayBuffer())).toEqual(bytes);
  await returned.leave(id, randomUUID());
  expect((await transfer(resumed.url, renewed.url)).status).toBe(403);
  await expect(returned.media(id, mediaId)).rejects.toThrow("NOT_MEMBER");
}, 30_000);

test.skipIf(!source)("v206 双端列出独立主帖与主帖点名，兼容回退后跟帖按最新活动排序", async () => {
  const clients = await groupClients(true);
  const { open, close, room, id, guest, token, human } = await workerFixture();
  await guest("/invite-links/accept", "POST", { operationId: randomUUID(), token });
  const guestId = (await guest<{ actor: { id: string } }>("/me")).actor.id;
  await close();
  const active = await open(true, true, true, { groupTopicMode: true, groupMentionAudiences: true });
  const { desktop, caps } = await desktopSender(active, human, clients);
  const snapshot = () => active.host(room + "/snapshot");
  const controls = clients.createChatGroupManagement({
    request: active.host, selfId: () => human, recentSnapshot: snapshot, capabilities: () => caps,
  });
  await controls.prepareUpdate({ groupId: id, chatMode: "topic", replyMode: "mentioned" })(await snapshot());
  const post = (title: string, all: boolean) => desktop.sendMessage({
    groupId: id, clientId: randomUUID(), title, text: "请确认本次进度",
    mentions: { all, botIds: all ? [] : [guestId] },
  });
  const named = await post("跟进排期", false);
  const broadcast = await post("部门通知", true);
  expect(named.ok && broadcast.ok).toBe(true);
  const desktopList = clients.createThreadList({
    room: async () => id, supported: () => caps.supportsGroupThreadIndex,
    api: active.guest, knownMembers: () => undefined,
    messageView: (m: { author: { name: string }; createdAt: string }) => ({
      authorName: m.author.name, authorBotId: null, createdAt: Date.parse(m.createdAt),
    }),
  });
  const viewer = clients.createChatServerClient(active.guest);
  const first = await desktopList({ groupId: id, limit: 1 });
  expect(first).toMatchObject({ threads: [{ rootId: broadcast.messageId, replyCount: 0 }], hasMore: true });
  expect(first.threads[0]).not.toHaveProperty("mentionedMe");
  expect(await viewer.listThreads(id, { before: first.nextBefore })).toMatchObject({
    threads: [{ rootId: named.messageId, rootText: "跟进排期", mentionedMe: true, replyCount: 0,
      lastMention: { messageId: named.messageId }, unread: { count: 0, mentioned: false }, lastReply: null }],
    hasMore: false,
  });
  expect(await desktopList({ groupId: id, scope: "mine", query: "排期" })).toMatchObject({
    threads: [{ rootId: named.messageId, mentionedMe: true, lastMention: { messageId: named.messageId } }],
  });
  expect(await viewer.listThreads(id, { scope: "mine" })).toMatchObject({ threads: [{ rootId: named.messageId }] });
  await active.close();

  const back = await open(true, true, "accept");
  const mobile = clients.createChatServerClient(back.guest);
  expect(await mobile.listThreads(id)).toMatchObject({ threads: [{ rootId: broadcast.messageId }, { rootId: named.messageId }] });
  await mobile.send(id, {
    clientId: randomUUID(), text: "排期已确认", threadRootId: named.messageId, mentions: { all: false, botIds: [] },
  });
  expect(await mobile.listThreads(id)).toMatchObject({
    threads: [{ rootId: named.messageId, mentionedMe: true, replyCount: 1 }, { rootId: broadcast.messageId }],
  });
}, 30_000);

test.skipIf(!source)("v206 桌面分批查询只返回本页失败，手机重读仍能区分远程设备与总量限制", async () => {
  const clients = await groupClients(false, "failures");
  const { host, guest, token, room, id, human, bot, open, close } = await workerFixture();
  await guest("/invite-links/accept", "POST", { operationId: randomUUID(), token });
  const mobile = clients.createChatServerClient(guest);
  await mobile.groupSettings(id);
  const postFailure = async (code: string) => {
    const message = await mobile.send(id, {
      clientId: randomUUID(), text: "查询进度", mentions: { all: false, botIds: [bot] },
    });
    const executorId = randomUUID();
    const { execution } = await host<{ execution: { id: string; epoch: number; source_message_id: string } }>("/executions/claim", "POST", {
      operationId: randomUUID(), executorId, accessPolicyVersion: 1,
    }, bot);
    expect(execution.source_message_id).toBe(message.id);
    await host(room + "/executions/" + execution.id, "POST", {
      operationId: randomUUID(), executorId, epoch: execution.epoch,
      action: "fail", detail: clients.botGroupRuntimeFailureDetail(code),
    }, bot);
    return message.id as string;
  };
  const first = await postFailure("REMOTE_DEVICE_LIMIT");
  const last = await postFailure("REMOTE_TOTAL_LIMIT");
  const scopes: string[][] = [];
  const request = async (route: string) => {
    scopes.push(new URLSearchParams(route.split("?")[1]).get("sourceIds")!.split(","));
    return host(route);
  };
  const desktop = clients.createChatExecutionCore({
    request, selfId: human, runtime: {}, actors: [], projection: {}, localBot: () => undefined,
  });
  // v206 chatServer.test.ts 的 100/100/50 三批加重复 ID，改用真实 HTTP 数据。
  const ids = [first, ...Array.from({ length: 248 }, () => randomUUID()), last];
  const rows = await desktop.failureSnapshot(id, [], [...ids, last]);
  desktop.dispose();
  expect(scopes.map(batch => batch.length)).toEqual([100, 100, 50]);
  expect(scopes.flat()).toEqual(ids);
  expect(rows).toMatchObject([
    { sourceMessageId: first, code: "REMOTE_DEVICE_LIMIT" },
    { sourceMessageId: last, code: "REMOTE_TOTAL_LIMIT" },
  ]);
  await close();
  const resumed = await open();
  const page = await clients.createChatServerClient(resumed.guest).load(id);
  expect(page.failures).toMatchObject([
    { source_message_id: first, failure_code: "REMOTE_DEVICE_LIMIT" },
    { source_message_id: last, failure_code: "REMOTE_TOTAL_LIMIT" },
  ]);
  await expect(resumed.third(room + "/execution-failures?sourceIds=" + first)).rejects.toThrow("CONVERSATION_NOT_FOUND");
}, 30_000);

function desktopHistory(
  clients: Awaited<ReturnType<typeof groupClients>>,
  host: Awaited<ReturnType<typeof workerFixture>>["host"], human: string,
) {
  return clients.createChatServerAgentTools({
    api: host, selfId: () => human, ensureReady: async () => {}, supportsMessageSearch: () => false,
    recentSnapshot: (room: string) => host("/conversations/" + room + "/snapshot"),
    readMessage: async (room: string, id: string) => {
      try { return await host("/conversations/" + room + "/messages/" + id); }
      catch (error) {
        if (error instanceof Error && error.message === "MESSAGE_NOT_FOUND") return null;
        throw error;
      }
    },
    projection: {
      memberName: (member: { name: string }) => member.name,
      shownMessages: (messages: unknown[]) => messages, isAssistant: () => false,
    },
  });
}

test.skipIf(!source)("v206 桌面跟进任务仅收到一次手机回复，主群与话题游标分别前进", async () => {
  const clients = await groupClients(false, "follow");
  const { host, guest, token, room, id, human } = await workerFixture();
  await guest("/invite-links/accept", "POST", { operationId: randomUUID(), token });
  const guestId = (await guest<{ actor: { id: string } }>("/me")).actor.id;
  const mobile = clients.createChatServerClient(guest);
  const owner = clients.createChatServerClient(host);
  const root = await owner.send(id, {
    clientId: randomUUID(), text: "请确认时间", mentions: { all: false, botIds: [guestId] },
  });
  const tools = desktopHistory(clients, host, human);
  // 复用 v206 groupReplyFollows.test.ts 的内存交付端。消息分页和跟进逻辑使用未修改的桌面实现。
  const deliveries: { messageId: string; message: string }[] = [];
  let stored: unknown[] = [];
  const follows = clients.createGroupReplyFollows({
    current: () => true, readMessages: tools.readMessages,
    load: () => structuredClone(stored), save: (rows: unknown[]) => { stored = structuredClone(rows); },
    deliver: async (input: typeof deliveries[number]) => { deliveries.push(input); return "delivered"; },
  });
  cleanups.push(() => follows.dispose());
  follows.follow({
    sessionId: "local", groupId: id, groupName: "巡检", questionMessageId: root.id, askerActorId: human, seq: root.seq,
  });
  const reply = (text: string, thread: boolean) => mobile.send(id, {
    clientId: randomUUID(), text, mentions: { all: false, botIds: [human] },
    ...(thread ? { threadRootId: root.id } : { quote: { messageId: root.id } }),
  });
  const first = await reply("周二巡检", true);
  await follows.flush();
  expect(deliveries).toMatchObject([{ messageId: first.id }]);
  follows.notifyGroup(id);
  await follows.flush();
  expect(deliveries).toHaveLength(1);
  const main = await reply("周三出报告", false);
  follows.notifyGroup(id);
  await follows.flush();
  expect(deliveries).toMatchObject([{ messageId: first.id }, { messageId: main.id }]);
  expect(deliveries[1]!.message).not.toContain("周二巡检");
  const second = await reply("后续补充", true);
  const query = { groupId: id, threadRootId: root.id, afterSeq: root.seq, limit: 1 };
  expect(await tools.readMessages(query)).toMatchObject({ ok: true, messages: [{ id: first.id }], newest_seq: first.seq });
  expect(await tools.readMessages({ ...query, afterSeq: first.seq })).toMatchObject({ messages: [{ id: second.id }] });
  expect(await tools.readMessages({ ...query, afterSeq: second.seq })).toMatchObject({ messages: [] });
}, 30_000);

test.skipIf(!source)("v206 桌面直聊回复显式关闭分工，手机省略字段，独立 BOT 均只入队一次", async () => {
  const clients = await groupClients(true);
  const { close, open, human, directId, bot } = await workerFixture();
  await close();
  const started = await open(true, true, true);
  const { desktop, calls } = await desktopSender(started, human, clients);
  // v206 chatServer.test.ts 的 opens, reads and answers a direct notification 用例，改走真实 HTTP。
  const route = "/conversations/" + directId;
  const input = { groupId: directId, conversationKind: "direct", text: "Received",
    clientId: "direct-notice-reply", mentions: { all: false, botIds: [] } };
  const sent = await desktop.sendMessage(input);
  expect(sent).toMatchObject({ ok: true, messageId: expect.any(String) });
  expect(await desktop.sendMessage(input)).toEqual(sent);
  const posts = calls.filter(c => c.method === "POST");
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({ route: route + "/messages", body: {
    content: [{ type: "text", text: "Received" }], deferExecution: false,
  } });
  expect(calls.some(c => c.route.endsWith("/plans"))).toBe(false);
  const payload = posts[0]!.body as Record<string, unknown>;
  await expect(started.guest(route + "/messages", "POST", payload)).rejects.toThrow("CONVERSATION_NOT_FOUND");
  await started.close();
  const resumed = await open();
  expect(await resumed.host(route + "/messages", "POST", payload)).toMatchObject({ id: sent.messageId });
  const mobile = clients.createChatServerClient(resumed.host);
  const next = await mobile.send(directId, { ...input, text: "手机继续", clientId: randomUUID() });
  expect(await resumed.host(route + "/executions")).toMatchObject([
    { status: "queued", bot_id: bot, source_message_id: sent.messageId },
    { status: "queued", bot_id: bot, source_message_id: next.id },
  ]);
}, 30_000);

test.skipIf(!source)("v206 桌面标记 BOT 直聊已读，重复打开和同库重启不再重复提交", async () => {
  const { createChatGroupManagement, chatGroupCapabilities } = await groupClients();
  const { host, close, open, directId, bot, human } = await workerFixture();
  const route = "/conversations/" + directId;
  await host(route + "/import", "POST", { operationId: randomUUID(), messages: [{
    sourceId: randomUUID(), authorId: bot, createdAt: new Date().toISOString(),
    content: [{ type: "text", text: "待确认" }],
  }] });
  const [message] = await host<{ id: string; seq: string }[]>(route + "/messages");
  const caps = chatGroupCapabilities(await host("/me"));
  const writes: unknown[] = [];
  const mark = (api: typeof host) => {
    // 复用 chatServer.test.ts 的 direct notification 已读动作，同 chatServer.ts 一样传递读进度。
    const management = createChatGroupManagement({
      request: api, selfId: () => human, recentSnapshot: () => api(route + "/snapshot"),
      capabilities: () => caps, cachedSnapshot: () => null,
      writeReadState: (roomId: string, body: unknown) => {
        writes.push(body);
        return api("/conversations/" + roomId + "/read", "POST", body);
      },
    });
    return management.manage(directId, { type: "read", conversationKind: "direct", messageId: message!.id });
  };
  await mark(host);
  await mark(host);
  await close();
  const resumed = await open();
  await mark(resumed.host);
  expect(writes).toEqual([{ operationId: "read-main:" + directId + ":" + message!.seq, readSeq: message!.seq }]);
  expect(await resumed.host(route + "/snapshot")).toMatchObject({
    reads: [{ thread_key: "main", read_seq: message!.seq }],
  });
}, 30_000);

test.skipIf(!source)("v206 未开跨群搜索时按消息和序号定位话题，单条锚点不因第二页为空而失败", async () => {
  const clients = await groupClients(false, "follow");
  const { host, guest, id, room, human, token } = await workerFixture();
  await guest("/invite-links/accept", "POST", { token, operationId: randomUUID() });
  expect((await host<{ capabilities: object }>("/me")).capabilities).not.toHaveProperty("messageSearch");
  const mobile = clients.createChatServerClient(guest);
  const send = (text: string, threadRootId?: string) => mobile.send(id, {
    text, clientId: randomUUID(), mentions: { all: false, botIds: [human] }, threadRootId,
  });
  const root = await send("现场记录");
  const a = await send("到达现场", root.id);
  const other = await send("主线消息");
  const b = await send("检查", root.id);
  const c = await send("完成", root.id);
  const tools = desktopHistory(clients, host, human);
  // v206 chatServerAgentTools.test.ts 中 around、message_ids 和 thread 三类读法，关闭 messageSearch。
  const read = (params: object) => tools.readMessages({ groupId: id, ...params });
  const single = await read({ aroundMessageId: a.id, limit: 1 });
  expect(single).toMatchObject({ ok: true, mode: "around", thread_root_id: root.id, messages: [{ id: a.id }] });
  expect(await read({ aroundMessageId: b.id, limit: 3 })).toMatchObject({
    ok: true, mode: "around", thread_root: { id: root.id }, messages: [{ id: a.id }, { id: b.id }, { id: c.id }],
  });
  expect(await read({ aroundSeq: single.anchor_seq, threadRootId: b.id })).toMatchObject({
    ok: true, thread_root_id: root.id, messages: [{ id: a.id }, { id: b.id }, { id: c.id }],
  });
  expect(await read({ messageIds: [other.id, a.id, randomUUID(), a.id] })).toMatchObject({
    ok: true, mode: "ids", messages: [{ id: a.id }, { id: other.id }],
  });
  expect(await read({ aroundMessageId: randomUUID() })).toMatchObject({ ok: false, errorCode: "MESSAGE_NOT_FOUND" });
  await host(room + "/members", "POST", {
    operationId: randomUUID(), action: "remove", actorId: (await guest<{ actor: { id: string } }>("/me")).actor.id,
  });
  await expect(guest(room + "/messages?after=" + single.anchor_seq + "&limit=0")).rejects.toThrow();
}, 30_000);

test.skipIf(!source)("v206 桌面和手机群广播中显式点名，独立 BOT 同库确认个人提及并退回兼容", async () => {
  const clients = await groupClients(true);
  const { open, close, room, id, guest, token, human } = await workerFixture();
  await guest("/invite-links/accept", "POST", { operationId: randomUUID(), token });
  const guestId = (await guest<{ actor: { id: string } }>("/me")).actor.id;
  await close();
  const active = await open(true, true, true, { groupMentionAudiences: true, personalMentionHistory: true });
  const { desktop, caps, calls } = await desktopSender(active, human, clients);
  expect(caps).toMatchObject({ supportsPersonalMentionHistory: true });
  expect(await active.guest("/me")).not.toHaveProperty("capabilities.personalMask");
  const mentions = { all: true, botIds: [guestId] };
  const main = await desktop.sendMessage({ groupId: id, text: "请核对", clientId: randomUUID(), mentions });
  expect(main.ok).toBe(true);
  expect(calls.find(c => c.route === room + "/messages")!.body).toMatchObject({
    mentions: [guestId], mentionAudience: "humans", namedMentions: [guestId],
  });
  const phone = clients.createChatServerClient(active.host);
  await phone.groupSettings(id);
  const reply = await phone.send(id, { clientId: randomUUID(), threadRootId: main.messageId, text: "已更新", mentions });
  await phone.send(id, { clientId: randomUUID(), text: "全员通知", mentions: { all: true, botIds: [] } });
  const recipient = clients.createChatServerClient(active.guest);
  expect(await recipient.mentionOriginal(id, main.messageId)).toMatchObject({ messageId: main.messageId, text: "请核对" });
  // 上游个人历史列表还依赖代回复能力。这里只按原协议请求，不伪造该能力。
  const base = room + "/mentions";
  const unread = base + "?limit=100&scope=personal-unread";
  const history = base + "?limit=100&scope=personal-history";
  expect(await active.guest(history)).toMatchObject({
    messages: [{ id: reply.id, threadRootId: main.messageId }, { id: main.messageId }], hasMore: false,
  });
  await active.guest(base + "/read", "POST", { operationId: randomUUID(), messageIds: [main.messageId] });
  await active.close();
  const back = await open(true, true, "accept", { groupMentionAudiences: "accept", personalMentionHistory: "accept" });
  expect(await back.guest("/me")).not.toHaveProperty("capabilities.personalMentionHistory");
  expect(await back.guest(unread)).toMatchObject({ messages: [{ id: reply.id }], hasMore: false });
  await back.guest(base + "/read", "POST", { operationId: randomUUID(), messageIds: [reply.id] });
  expect(await back.guest(unread)).toEqual({ messages: [], hasMore: false });
  expect(await back.guest(history)).toMatchObject({ messages: [{ id: reply.id }, { id: main.messageId }] });
}, 30_000);

// v206 chatServer.test.ts 的 GitHub、GitLab、SSH 地址与本地目录用例。使用原 updateGroup 和真实 HTTP。
test.skipIf(!source)("v206 桌面群关联仓库只发送结构化项目标识，手机重读、旧端回退、重新开启与清除", async () => {
  const clients = await groupClients(true, "project");
  const { open, close, room, id, guest, host, token, human } = await workerFixture();
  await guest("/invite-links/accept", "POST", { token, operationId: randomUUID() });
  expect(await host("/me")).not.toHaveProperty("capabilities.groupProject");
  await close();
  const active = await open(true, true, true, { groupProject: true });
  const { capabilities } = await active.host<{ capabilities: Record<string, number> }>("/me");
  const snapshot = () => active.host(room + "/snapshot");
  const patches: unknown[] = [];
  const request = (route: string, method?: string, body?: unknown, actor?: string) => {
    if (method === "PATCH") patches.push(body);
    return active.host(route, method, body, actor);
  };
  const groupManagement = clients.createChatGroupManagement({ request, selfId: () => human, capabilities: () => ({}) });
  const workspaces = new Map<string, unknown>();
  const service = clients.createCloudGroupRooms({
    validateProjectDir: async (dir: string) => ({ ok: true, dir }),
    workspaces: () => ({ read: (key: string) => workspaces.get(key),
      save: (key: string, data: unknown) => workspaces.set(key, data) }),
    supportsGroupProject: () => capabilities.groupProject === 1,
    supportsGroupProjectGit: () => capabilities.groupProjectGit === 1,
    groupManagement, groupSnapshot: snapshot, api: request, resolveGroup: async (value: string) => value,
    current: () => true, changed: () => {},
    managementActor: (s: { members: unknown[] }) => clients.chatGroupManagementActor(s.members, human),
  });
  const phone = clients.createChatServerClient(active.guest);
  for (const [repository, expected] of [
    ["https://gitlab.example.com/platform/tools/cindy/-/tree/main", { kind: "git", host: "gitlab.example.com", path: "platform/tools/cindy" }],
    ["git@cnb.cool:org/name.git", { kind: "git", host: "cnb.cool", path: "org/name" }],
    ["https://github.com/makecindy/cindy/tree/main", { kind: "github", repo: "makecindy/cindy" }],
  ] as const) {
    expect(await service.updateGroup({ groupId: id, repository })).toEqual({ ok: true });
    expect(patches.at(-1)).toMatchObject({ project: expected });
    const page = await phone.groupSettings(id);
    expect(clients.readGroupRepository(page.snapshot.room.project)).toEqual(expected);
  }
  for (const repository of ["not a repository", "https://gitlab.example.com:65536/platform/cindy", "https://999.999.999.999/org/repo"])
    await expect(service.updateGroup({ groupId: id, repository })).rejects.toThrow("INVALID_REPOSITORY");
  expect(patches).toHaveLength(3);
  expect(await service.updateGroup({ groupId: id, repository: null })).toEqual({ ok: true });
  expect((await phone.groupSettings(id)).snapshot.room.project).toBeNull();
  await service.updateGroup({ groupId: id, projectDir: "/work/fixture/checkout",
    repository: "https://fixture:synthetic@gitlab.example.org/team/tools.git?ref=fixture" });
  expect(workspaces.get(id)).toMatchObject({ projectDir: "/work/fixture/checkout" });
  expect(patches.at(-1)).toMatchObject({ project: { kind: "git", host: "gitlab.example.org", path: "team/tools" } });
  expect(JSON.stringify(patches)).not.toContain("fixture");
  await active.close();
  const old = await open();
  expect(await old.host("/me")).not.toHaveProperty("capabilities.groupProjectGit");
  const saved = await old.host<{ room: { revision: number } }>(room + "/snapshot");
  expect(saved.room).not.toHaveProperty("project");
  await old.host(room, "PATCH", { operationId: randomUUID(), expectedRevision: saved.room.revision, name: "旧客户端改名" });
  await old.close();
  const again = await open(true, true, true, { groupProject: true });
  expect(await again.guest(room + "/snapshot")).toMatchObject({ room: {
    name: "旧客户端改名", project: { kind: "git", host: "gitlab.example.org", path: "team/tools" },
  } });
}, 30_000);

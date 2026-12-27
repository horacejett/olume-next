import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, test } from "vitest";
import { key, mockAccountBridge } from "./authorizationTestHarness.ts";
import { harness } from "./testHarness.ts";
import { openCompanionSqliteStore, readLegacyCompanionState } from "./sqlite-store.ts";
import { openSqliteModelStorage } from "./modelStorage.ts";
import { validateState } from "./state.ts";

type Harness = Awaited<ReturnType<typeof harness>>;
const applicant = "two:a";
const guest = (h: Harness, route: string, data?: object, token = applicant) =>
  h.call(route, data ? "POST" : "GET", data, undefined, token);
const apply = (h: Harness, token: string, operationId = randomUUID(), who = applicant) =>
  guest(h, "/invite-links/request", { token, operationId, note: "  申请协作  " }, who);
const withdraw = (h: Harness, groupId: string, operationId = randomUUID(), who = applicant) =>
  h.call(`/conversations/${groupId}/join-requests/mine`, "DELETE", { operationId }, undefined, who);
const decide = (h: Harness, id: string, requestId: string, decision = "approve", operationId = randomUUID(), who = "one:a") =>
  guest(h, `/conversations/${id}/join-requests/${requestId}/decide`, { decision, operationId }, who);
const page = async (h: Harness, id: string, search = "?status=pending") => {
  const reply = await h.call(`/conversations/${id}/join-requests${search}`);
  expect(reply.status).toBe(200);
  return reply.data as unknown as { requests: { id: string; actorId: string; displayName: string }[]; hasMore: boolean; nextBefore: string | null };
};
async function fixture(lifetimeMs: number | null = null, joinVerification = "approval_required") {
  const bridge = mockAccountBridge();
  const options = { ...bridge.options, invitations: { lifetimeMs }, groupJoinControl: true, groupMemberInvites: true };
  const h = await harness(undefined, options);
  const created = await h.call("/conversations", "POST", {
    kind: "group", name: "邀请测试", participants: [], operationId: randomUUID(), joinVerification,
  });
  expect(created.status).toBe(200);
  const id = created.data.id;
  const route = `/conversations/${id}`;
  const link = await h.call(route + "/invite-links", "POST", { operationId: randomUUID() });
  expect(link.status).toBe(200);
  const { token } = link.data as unknown as { token: string };
  return { bridge, options, h, id, route, token, snapshot: route + "/snapshot" };
}

test.each(["JSON", "SQLite"])("%s 申请不入群，迁移重启后并发审批只生成一次入群事件", async mode => {
  const { bridge, options, h, id, token, snapshot } = await fixture();
  expect((await h.call("/me")).data).toMatchObject({ capabilities: { groupJoinControl: 1 } });
  expect((await guest(h, "/invite-links/preview", { token })).data).toMatchObject({
    groupId: id, requiresApproval: true, joined: false, pendingRequest: null,
  });
  const direct = await guest(h, "/invite-links/accept", { token, operationId: randomUUID() });
  expect(direct.data.error.code).toBe("JOIN_APPROVAL_REQUIRED");
  const op = randomUUID();
  const first = await apply(h, token, op);
  expect(first.data).toMatchObject({ status: "pending", groupId: id });
  expect((await apply(h, token, op)).data).toEqual(first.data);
  expect((await apply(h, token, randomUUID(), "two:b")).data).toEqual(first.data);
  expect((await guest(h, snapshot)).status).toBe(404);
  expect((await guest(h, "/invite-links/preview", { token })).data).toMatchObject({
    pendingRequest: { status: "pending", note: "申请协作" },
  });
  expect((await guest(h, "/invite-links/preview", { token }, "three:a")).data).toMatchObject({ pendingRequest: null });
  const before = (await h.call(snapshot)).data;
  expect(before).toMatchObject({ room: { pending_join_request_count: 1 } });
  expect(JSON.stringify(before)).not.toContain("申请协作");
  const current = await page(h, id);
  expect(current).toMatchObject({ hasMore: false, nextBefore: null,
    requests: [{ displayName: "two", groupId: id, sourceKind: "invite_link", status: "pending", note: "申请协作" }] });
  expect(JSON.stringify(current)).not.toMatch(/generation|ownerKey|tokenHash/);
  const request = current.requests[0]!;
  expect(first.data).toMatchObject({ requestId: request.id });
  await h.close();
  const initial = readLegacyCompanionState(path.join(h.root, "state.json"));
  const copy = structuredClone(initial);
  const group = copy.owners[key("one")]!.rooms[0]!;
  if (group.kind !== "group") throw Error("群不存在");
  group.invitations![0]!.pending![0]!.ownerKey = key("three");
  expect(() => validateState(copy)).toThrow();
  if (mode === "SQLite") {
    const db = openCompanionSqliteStore(path.join(h.root, "state.sqlite"));
    try { db.importState(initial); expect(db.snapshot()).toEqual(initial); }
    finally { db.close(); }
  }
  let fullReads = 0;
  const reopen = () => harness(h.root, {
    ...options,
    openStorage: mode === "SQLite" ? (dir) => {
      const storage = openSqliteModelStorage(dir);
      return { ...storage, read: () => { fullReads++; return storage.read(); } };
    } : undefined,
  });
  const active = await reopen();
  fullReads = 0;
  expect((await page(active, id)).requests).toHaveLength(1);
  expect((await guest(active, "/invite-links/preview", { token })).data).toMatchObject({
    pendingRequest: { id: request.id },
  });
  expect(fullReads).toBe(0);
  const decision = randomUUID();
  const replies = await Promise.all(["one:a", "one:b"].map(who => decide(active, id, request.id, "approve", decision, who)));
  for (const reply of replies) expect(reply.data).toEqual({ status: "approved", room: { id } });
  expect(bridge.calls.some(c => c.includes(key("two")) && c.includes(key("one")) && !c.includes(key("three")))).toBe(true);
  expect((await decide(active, id, request.id, "reject")).status).toBe(409);
  await active.close();
  const final = await reopen();
  expect((await decide(final, id, request.id, "approve", decision)).status).toBe(200);
  const after = (await guest(final, snapshot)).data;
  expect(after).toMatchObject({ members: expect.arrayContaining([expect.objectContaining({ id: request.actorId, state: "joined" })]) });
  expect(JSON.stringify(after).match(/member\.joined/g)).toHaveLength(1);
  expect(JSON.stringify(after)).not.toContain("pending_join_request_count");
  expect((await page(final, id)).requests).toEqual([]);
  expect((await guest(final, `/conversations/${id}/join-requests`)).status).toBe(403);
  expect((await apply(final, token)).data).toMatchObject({ status: "joined", groupId: id });
});

test("撤回与审批在授权桥交错，重试旧请求既不复活也不撤销新申请", async () => {
  const { h, bridge, id, token, snapshot } = await fixture();
  const op = randomUUID(), cancel = randomUUID();
  await apply(h, token, op);
  const [request] = (await page(h, id)).requests;
  await withdraw(h, id, randomUUID(), "three:a");
  expect((await page(h, id)).requests).toHaveLength(1);
  bridge.beforeNextReply(async () => {
    expect((await withdraw(h, id, cancel)).data).toEqual({ status: "withdrawn" });
  });
  expect((await decide(h, id, request!.id)).data.error.code).toBe("JOIN_REQUEST_ALREADY_DECIDED");
  expect((await guest(h, snapshot)).status).toBe(404);
  expect((await apply(h, token, op)).status).toBe(409);
  expect((await apply(h, token)).status).toBe(200);
  await withdraw(h, id, cancel);
  const [next] = (await page(h, id)).requests;
  expect(next!.id).not.toBe(request!.id);
  expect((await decide(h, id, next!.id, "reject")).data).toEqual({ status: "rejected" });
  expect((await page(h, id)).requests).toHaveLength(0);
  expect((await guest(h, snapshot)).status).toBe(404);
});

test.each(["one", "two"])("停用或重新启用 %s 后旧申请不能通过", async who => {
  const { h, bridge, id, token, snapshot } = await fixture();
  await apply(h, token);
  const request = (await page(h, id)).requests[0]!;
  bridge.disabled.add(key(who));
  expect((await decide(h, id, request.id)).status).not.toBe(200);
  bridge.disabled.clear();
  bridge.generations.set(key(who), 2);
  expect((await decide(h, id, request.id)).status).toBe(409);
  expect((await guest(h, snapshot)).status).toBe(404);
});

test("单次链接两人申请，分页与令牌消费互不绕过", async () => {
  const { h, id, token } = await fixture(100000);
  await apply(h, token);
  await apply(h, token, randomUUID(), "three:a");
  const a = await page(h, id, "?limit=1");
  expect(a.hasMore).toBe(true);
  const b = await page(h, id, "?limit=1&before=" + encodeURIComponent(a.nextBefore!));
  expect(b.hasMore).toBe(false);
  expect(b.requests[0]!.id).not.toEqual(a.requests[0]!.id);
  expect((await decide(h, id, a.requests[0]!.id)).status).toBe(200);
  expect((await decide(h, id, b.requests[0]!.id)).status).toBe(409);
  expect((await page(h, id)).requests).toHaveLength(0);
});

test.each(["expired", "revoked", "closed", "ban"])("%s 不得继续批准、接受或重复申请", async mode => {
  const { h, id, route, token } = await fixture(5000);
  await apply(h, token);
  const request = (await page(h, id)).requests[0]!;
  if (mode === "expired") h.advance(6000);
  if (mode === "revoked") await h.call(route + "/invite-links/revoke", "POST", { token, operationId: randomUUID() });
  if (mode === "closed") await h.call(route, "PATCH", { joinVerification: "closed", expectedRevision: 1, operationId: randomUUID() });
  if (mode === "ban") expect((await decide(h, id, request.id, "reject_and_ban")).status).toBe(200);
  expect((await page(h, id)).requests).toHaveLength(0);
  expect((await decide(h, id, request.id)).status).toBe(409);
  expect((await apply(h, token)).status).not.toBe(200);
  expect((await guest(h, "/invite-links/accept", { token, operationId: randomUUID() })).status).not.toBe(200);
});

test("既有链接跟随群规则，切回旧合同不放开审批群", async () => {
  const { h, route, token } = await fixture(null, "open");
  expect((await h.call(route, "PATCH", { operationId: randomUUID(), expectedRevision: 1,
    joinVerification: "approval_required" })).status).toBe(200);
  await h.close();
  const closed = await harness(h.root);
  expect(JSON.stringify((await closed.call("/me")).data)).not.toContain("groupJoinControl");
  expect((await guest(closed, "/invite-links/accept", { token, operationId: randomUUID() })).data.error.code)
    .toBe("JOIN_APPROVAL_REQUIRED");
  expect((await apply(closed, token)).status).toBe(501);
});

test("旧客户端接受链接在途开启审核，不能绕过新规则", async () => {
  const { h, bridge, route, token, snapshot } = await fixture(null, "open");
  bridge.beforeNextReply(async () => {
    expect((await h.call(route, "PATCH", { operationId: randomUUID(), expectedRevision: 1,
      joinVerification: "approval_required" })).status).toBe(200);
  });
  expect((await guest(h, "/invite-links/accept", { token, operationId: randomUUID() })).data)
    .toMatchObject({ error: { code: "JOIN_APPROVAL_REQUIRED" } });
  expect((await guest(h, snapshot)).status).toBe(404);
});

test("新操作号的延迟撤回不能取消另一个设备重提的申请", async () => {
  const { h, bridge, id, token } = await fixture();
  await apply(h, token);
  const first = (await page(h, id)).requests[0]!;
  bridge.beforeNextReply(async () => {
    await withdraw(h, id, randomUUID(), "two:b");
    expect((await apply(h, token, randomUUID(), "two:b")).status).toBe(200);
  });
  expect((await withdraw(h, id)).data.error.code).toBe("JOIN_REQUEST_ALREADY_DECIDED");
  const current = (await page(h, id)).requests;
  expect(current).toHaveLength(1);
  expect(current[0]!.id).not.toBe(first.id);
});

test("申请人无法自批，已经离群的旧申请重放不会虚报成功", async () => {
  const { h, id, route, token, snapshot } = await fixture();
  await apply(h, token);
  const first = (await page(h, id)).requests[0]!;
  const decision = randomUUID();
  expect((await decide(h, id, first.id, "approve", decision, applicant)).status).toBe(404);
  expect((await decide(h, id, first.id, "approve", decision)).status).toBe(200);
  expect((await guest(h, route + "/members", { operationId: randomUUID(), actorId: first.actorId, action: "leave" })).status)
    .toBe(200);
  expect((await decide(h, id, first.id, "approve", decision)).status).toBe(409);
  expect((await guest(h, snapshot)).status).toBe(403);
});

async function invitationFixture() {
  const result = await fixture(null, "open");
  const { h, token, route } = result;
  expect((await guest(h, "/invite-links/accept", { token, operationId: randomUUID() })).status).toBe(200);
  const patch = async (changes: object, actor = "one:a") => {
    const snap = (await h.call(route + "/snapshot")).data as unknown as { room: { revision: number } };
    return h.call(route, "PATCH", { operationId: randomUUID(), expectedRevision: snap.room.revision, ...changes }, undefined, actor);
  };
  const issue = (operationId = randomUUID()) => guest(h, route + "/invite-links", { operationId });
  const preview = (value: string) => guest(h, "/invite-links/preview", { token: value }, "three:a");
  const revoke = (value: string) => guest(h, route + "/invite-links/revoke", { operationId: randomUUID(), token: value });
  return { ...result, patch, issue, preview, revoke };
}

test("群主明确开启成员邀请，成员只能撤回自己的链接，不能管理群设置和审批", async () => {
  const { h, id, route, bridge, token, patch, issue, preview, revoke } = await invitationFixture();
  expect((await issue()).status).toBe(403);
  expect((await patch({ allowMemberInvites: true }, applicant)).status).toBe(403);
  expect((await patch({ memberInvitePermission: "org_members" })).status).toBe(501);
  expect((await patch({ memberInvitePermission: "managers_only", allowMemberInvites: true })).status).toBe(400);
  expect((await issue()).status).toBe(403);
  expect((await patch({ memberInvitePermission: "all_members", joinVerification: "approval_required" })).data)
    .toMatchObject({ allow_member_invites: true, member_invite_permission: "all_members" });
  const op = randomUUID();
  const issued = await issue(op);
  expect(issued.status).toBe(200);
  expect(await issue(op)).toEqual(issued);
  const memberLink = (issued.data as unknown as { token: string }).token;
  expect((await revoke(token)).status).toBe(403);
  expect((await preview(token)).status).toBe(200);
  expect((await preview(memberLink)).data).toMatchObject({ requiresApproval: true, inviterName: "two" });
  expect((await guest(h, "/invite-links/accept", { token: memberLink, operationId: randomUUID() }, "three:a"))
    .data.error.code).toBe("JOIN_APPROVAL_REQUIRED");
  expect((await apply(h, memberLink, randomUUID(), "three:a")).status).toBe(200);
  const [request] = (await page(h, id)).requests;
  expect((await guest(h, route + "/join-requests")).status).toBe(403);
  expect((await decide(h, id, request!.id, "approve", randomUUID(), applicant)).status).toBe(403);
  bridge.disabled.add(key("two"));
  expect((await preview(memberLink)).status).toBe(409);
  expect((await decide(h, id, request!.id)).status).toBe(409);
  bridge.disabled.clear();
  expect((await revoke(memberLink)).status).toBe(200);
  expect((await page(h, id)).requests).toEqual([]);
  expect((await preview(memberLink)).status).toBe(409);
});

test("成员邀请权限收回、重开和重启不会恢复旧链接或审批，管理员邀请不受影响", async () => {
  const { h, id, token, patch, issue, preview, options } = await invitationFixture();
  await patch({ allowMemberInvites: true, joinVerification: "approval_required" });
  const old = ((await issue()).data as unknown as { token: string }).token;
  expect((await apply(h, old, randomUUID(), "three:a")).status).toBe(200);
  expect((await patch({ allowMemberInvites: false })).data)
    .toMatchObject({ member_invite_permission: "managers_only", allow_member_invites: false });
  expect((await issue()).status).toBe(403);
  expect((await preview(token)).status).toBe(200);
  expect((await patch({ memberInvitePermission: "all_members" })).status).toBe(200);
  const next = ((await issue()).data as unknown as { token: string }).token;
  await h.close();
  const resumed = await harness(h.root, options);
  expect((await page(resumed, id)).requests).toEqual([]);
  expect((await guest(resumed, "/invite-links/preview", { token: old }, "three:a")).status).toBe(409);
  await apply(resumed, next, randomUUID(), "three:a");
  const [request] = (await page(resumed, id)).requests;
  expect((await decide(resumed, id, request!.id)).status).toBe(200);
  expect((await guest(resumed, "/conversations/" + id + "/snapshot", undefined, "three:a")).status).toBe(200);
});

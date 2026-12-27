import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { change, externalBot } from "./externalCompanionTestHarness.ts";
import { guestFixture } from "./guestTestHarness.ts";
import { group, stored } from "./sharedPlanTestHarness.ts";
import { validateState } from "./state.ts";
import { harness } from "./testHarness.ts";

const join = { groupJoinControl: true, groupMemberInvites: true };

test("兼容入口保留原群规则，收紧后不接受普通成员按旧回执再次添加 BOT", async () => {
  const { h, room, guest } = await guestFixture(join);
  const route = "/conversations/" + room;
  const first = await externalBot(h);
  const op = randomUUID();
  expect((await change(h, room, first, "invite", "two:a", op)).status).toBe(200);
  await h.close();
  const state = await stored(h);
  const target = group(state, room);
  Object.assign(target, { bot_invite_permission: "org_members" });
  expect(() => validateState(state)).toThrow();
  target.bot_invite_permission = "managers_only";
  validateState(state);
  await writeFile(path.join(h.root, "state.json"), JSON.stringify(state), { mode: 0o600 });

  const back = await harness(h.root, join);
  expect((await back.call("/me")).data).not.toHaveProperty("capabilities.groupBotInvites");
  const snapshot = () => back.call(route + "/snapshot");
  expect((await snapshot()).data).toMatchObject({ room: { bot_invite_permission: "managers_only" } });
  expect((await change(back, room, first, "invite", "two:a", op)).data.error.code).toBe("BOT_INVITE_FORBIDDEN");
  const second = await externalBot(back);
  expect((await change(back, room, second)).status).toBe(403);
  const role = (actorId: string, role: string) => back.call(route + "/members", "POST", {
    operationId: randomUUID(), action: "role", actorId, role,
  });
  // 上游允许以同一账户已经在群中的管理员 BOT 身份管理自己的 BOT。
  expect((await role(first, "admin")).status).toBe(200);
  expect((await change(back, room, second)).status).toBe(200);
  expect((await role(first, "member")).status).toBe(200);
  const third = await externalBot(back);
  expect((await change(back, room, third)).status).toBe(403);
  expect((await role(guest, "admin")).status).toBe(200);
  expect((await change(back, room, third)).status).toBe(200);
  expect((await change(back, room, third, "invite", "one:a")).status).toBe(404);
  validateState(await stored(back));
});

test("BOT 邀请设置与真人邀请独立，只允许群管理者按当前版本修改，个人群不接受组织权限", async () => {
  const { h, room, human, guest } = await guestFixture({ ...join, groupBotInvites: true });
  const base = "/conversations/" + room;
  const create = (permission: unknown) => h.call("/conversations", "POST", {
    operationId: randomUUID(), kind: "group", participants: [], name: "合成群", botInvitePermission: permission,
  });
  const snapshot = async () => (await h.call(base + "/snapshot")).data as unknown as {
    room: { revision: number; member_invite_permission?: string; bot_invite_permission?: string };
  };
  expect((await h.call("/me")).data).toMatchObject({ capabilities: { groupBotInvites: 1 } });
  expect((await create("managers_only")).data).toMatchObject({ bot_invite_permission: "managers_only" });
  expect((await create("org_members")).status).toBe(501);
  expect((await create(null)).status).toBe(400);
  const before = await snapshot();
  const settings = {
    operationId: randomUUID(), expectedRevision: before.room.revision,
    memberInvitePermission: "all_members", botInvitePermission: "managers_only",
  };
  expect((await h.call(base, "PATCH", settings, undefined, "two:a")).status).toBe(403);
  expect((await h.call(base, "PATCH", { ...settings, botInvitePermission: "org_members" })).status).toBe(501);
  expect((await h.call(base, "PATCH", { ...settings, botInvitePermission: true })).status).toBe(400);
  expect((await snapshot()).room).toEqual(before.room);
  const applied = (await h.call(base, "PATCH", settings)).data;
  expect(applied).toMatchObject({ member_invite_permission: "all_members", bot_invite_permission: "managers_only" });
  expect((await h.call(base, "PATCH", settings)).data).toEqual(applied);
  expect((await h.call(base, "PATCH", {
    ...settings, operationId: randomUUID(), botInvitePermission: "all_members",
  })).data.error.code).toBe("REVISION_CONFLICT");
  expect((await h.call(base + "/invite-links", "POST", { operationId: randomUUID() }, undefined, "two:a")).status).toBe(200);
  expect((await change(h, room, await externalBot(h))).data.error.code).toBe("BOT_INVITE_FORBIDDEN");
  expect((await h.call(base + "/transfer", "POST", { operationId: randomUUID(), actorId: guest })).status).toBe(200);
  expect((await h.call(base, "PATCH", settings)).status).toBe(403);
  expect((await change(h, room, await externalBot(h, "one:a"), "invite", "one:a")).status).toBe(403);
  expect((await change(h, room, await externalBot(h))).status).toBe(200);
  expect((await snapshot()).room.bot_invite_permission).toBe("managers_only");
  await h.close();
  const readOnly = await harness(h.root, { groupJoinControl: "existing", groupBotInvites: true });
  expect((await readOnly.call("/me")).data).not.toHaveProperty("capabilities.groupBotInvites");
  expect((await readOnly.call(base, "PATCH", settings, undefined, "two:a")).data.error.code).toBe("JOIN_POLICY_READ_ONLY");
  expect((await readOnly.call(base + "/snapshot")).data).toMatchObject({
    members: expect.arrayContaining([expect.objectContaining({ id: human, role: "member" })]),
    room: { bot_invite_permission: "managers_only" },
  });
});

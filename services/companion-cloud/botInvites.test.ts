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

import { expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { harness, setup } from "./testHarness.ts";
import type {
  InvitationAccountAccess,
  ReadAccountAuthorization,
} from "./invitationAccount.ts";
import type { State } from "./state.ts";
async function fixture(
  readAccountAuthorization: ReadAccountAuthorization | undefined,
) {
  const h = await harness(undefined, { readAccountAuthorization });
  const { human, bot } = await setup(h);
  const room = (
    await h.call("/conversations", "POST", {
      operationId: randomUUID(),
      kind: "group",
      name: "账户停用合成群",
      participants: [bot],
    })
  ).data.id;
  const operationId = randomUUID(),
    route = `/conversations/${room}/invite-links`;
  const response = await h.call(route, "POST", { operationId });
  return { h, human, bot, room, operationId, route, response };
}
test("Given 发行账户停用且全部会话撤销 When 另一账户preview/accept持久邀请 Then 当前账户状态拒绝旧令牌", async () => {
  const account: InvitationAccountAccess = { active: true, generation: 1 };
  const reads: Array<{ ownerId: string; region: string }> = [];
  const f = await fixture((ref) => {
    reads.push(ref);
    return { ...account };
  });
  expect(f.response.status).toBe(200);
  const token = (f.response.data as unknown as { token: string }).token;
  expect(
    (
      await f.h.call(
        "/invite-links/preview",
        "POST",
        { token },
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
  account.active = false;
  account.generation = 2;
  f.h.revoked.add("one:a");
  f.h.revoked.add("one:b");
  expect((await f.h.call("/me")).status).toBe(401);
  for (const route of ["preview", "accept"])
    expect(
      (
        await f.h.call(
          `/invite-links/${route}`,
          "POST",
          {
            token,
            ...(route === "accept" ? { operationId: randomUUID() } : {}),
          },
          undefined,
          "two:a",
        )
      ).data.error.code,
    ).toBe("INVITATION_UNAVAILABLE");
  expect(
    reads.every((ref) => ref.ownerId === "one" && ref.region === "cn"),
  ).toBe(true);
  const state = JSON.parse(
    await readFile(path.join(f.h.root, "state.json"), "utf8"),
  ) as State;
  expect(
    Object.values(state.owners).find((o) => o.human.id === f.human)!.human
      .disabled,
  ).toBe(false);
});

test("Given 发行账户停用后恢复且期间未访问邀请 When 旧token或create回执重放 Then 旧授权永不因active恢复而复活", async () => {
  const account: InvitationAccountAccess = { active: true, generation: 1 };
  const f = await fixture(() => ({ ...account }));
  expect(f.response.status).toBe(200);
  const token = (f.response.data as unknown as { token: string }).token;
  account.active = false;
  account.generation = 2;
  account.active = true;
  expect(
    (
      await f.h.call(
        "/invite-links/preview",
        "POST",
        { token },
        undefined,
        "two:a",
      )
    ).data.error.code,
  ).toBe("INVITATION_UNAVAILABLE");
  expect(
    (await f.h.call(f.route, "POST", { operationId: f.operationId })).data.error
      .code,
  ).toBe("INVITATION_UNAVAILABLE");
  const fresh = await f.h.call(f.route, "POST", { operationId: randomUUID() });
  expect(fresh.status).toBe(200);
  const next = (fresh.data as unknown as { token: string }).token;
  expect(next).not.toBe(token);
  expect(
    (
      await f.h.call(
        "/invite-links/accept",
        "POST",
        { token: next, operationId: randomUUID() },
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
});

test("Given 缺少账户hook或读取失败 When 邀请入口请求 Then 明确关闭且不伪报已校验", async () => {
  expect((await fixture(undefined)).response.data.error.code).toBe(
    "INVITATION_ACCOUNT_CHECK_UNAVAILABLE",
  );
  expect(
    (
      await fixture(() => {
        throw Error("只读账户源不可用");
      })
    ).response.status,
  ).toBe(503);
  expect((await fixture(() => null)).response.data.error.code).toBe(
    "INVITATION_UNAVAILABLE",
  );
});

test("Given 旧快照邀请无账户代次 When 新服务加载和重放 Then 保留数据但要求明确重新签发", async () => {
  const hook: ReadAccountAuthorization = () => ({
    active: true,
    generation: 1,
  });
  const f = await fixture(hook);
  expect(f.response.status).toBe(200);
  const token = (f.response.data as unknown as { token: string }).token;
  await f.h.close();
  const file = path.join(f.h.root, "state.json"),
    state = JSON.parse(await readFile(file, "utf8")) as State;
  for (const o of Object.values(state.owners))
    for (const room of o.rooms)
      if (room.kind === "group")
        for (const invite of room.invitations ?? [])
          delete (invite as unknown as Record<string, unknown>)
            .issuerAuthorization;
  await writeFile(file, JSON.stringify(state));
  const restored = await harness(f.h.root, { readAccountAuthorization: hook });
  expect(
    (
      await restored.call(
        "/invite-links/preview",
        "POST",
        { token },
        undefined,
        "two:a",
      )
    ).data.error.code,
  ).toBe("INVITATION_REISSUE_REQUIRED");
  expect(
    (await restored.call(f.route, "POST", { operationId: f.operationId })).data
      .error.code,
  ).toBe("INVITATION_REISSUE_REQUIRED");
  expect(
    (await restored.call(f.route, "POST", { operationId: randomUUID() }))
      .status,
  ).toBe(200);
});

test("Given 已加入成员与发行人停用 When 读取历史或重放accept Then 历史成员权保留但旧邀请仍失效", async () => {
  const account: InvitationAccountAccess = { active: true, generation: 1 };
  const f = await fixture(() => ({ ...account }));
  const token = (f.response.data as unknown as { token: string }).token;
  const operationId = randomUUID();
  expect(
    (
      await f.h.call(
        "/invite-links/accept",
        "POST",
        { token, operationId },
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
  account.active = false;
  account.generation = 2;
  expect(
    (
      await f.h.call(
        "/invite-links/accept",
        "POST",
        { token, operationId },
        undefined,
        "two:a",
      )
    ).data.error.code,
  ).toBe("INVITATION_UNAVAILABLE");
  expect(
    (
      await f.h.call(
        `/conversations/${f.room}/snapshot`,
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
  await f.h.close();
  const noHook = await harness(f.h.root, {
    readAccountAuthorization: undefined,
  });
  expect(
    (
      await noHook.call(
        "/invite-links/preview",
        "POST",
        { token },
        undefined,
        "two:a",
      )
    ).data.error.code,
  ).toBe("INVITATION_ACCOUNT_CHECK_UNAVAILABLE");
  expect(
    (
      await noHook.call(
        "/invite-links/accept",
        "POST",
        { token, operationId },
        undefined,
        "two:a",
      )
    ).data.error.code,
  ).toBe("INVITATION_ACCOUNT_CHECK_UNAVAILABLE");
  expect(
    (
      await noHook.call(
        `/conversations/${f.room}/snapshot`,
        "GET",
        undefined,
        undefined,
        "two:a",
      )
    ).status,
  ).toBe(200);
});

test("Given 外部账户管理员发行邀请 When 该管理员账户停用 Then 检查实际发行账户而非群主或接受者", async () => {
  const accounts = new Map<string, InvitationAccountAccess>([
    ["one", { active: true, generation: 1 }],
    ["two", { active: true, generation: 7 }],
  ]);
  const checked: string[] = [];
  const f = await fixture((ref) => {
    checked.push(ref.ownerId);
    return accounts.get(ref.ownerId) ?? null;
  });
  const token = (f.response.data as unknown as { token: string }).token;
  await f.h.call(
    "/invite-links/accept",
    "POST",
    { token, operationId: randomUUID() },
    undefined,
    "two:a",
  );
  const guest = (await f.h.call("/me", "GET", undefined, undefined, "two:a"))
    .data.actor.id;
  expect(
    (
      await f.h.call(`/conversations/${f.room}/members`, "POST", {
        operationId: randomUUID(),
        actorId: guest,
        action: "role",
        role: "admin",
      })
    ).status,
  ).toBe(200);
  const op = randomUUID();
  const issued = await f.h.call(
    f.route,
    "POST",
    { operationId: op },
    undefined,
    "two:a",
  );
  expect(issued.status).toBe(200);
  const adminToken = (issued.data as unknown as { token: string }).token;
  checked.length = 0;
  expect(
    (await f.h.call("/invite-links/preview", "POST", { token: adminToken }))
      .status,
  ).toBe(200);
  accounts.set("two", { active: false, generation: 8 });
  expect(
    (await f.h.call("/invite-links/preview", "POST", { token: adminToken }))
      .data.error.code,
  ).toBe("INVITATION_UNAVAILABLE");
  expect(
    (await f.h.call(f.route, "POST", { operationId: op }, undefined, "two:a"))
      .data.error.code,
  ).toBe("INVITATION_UNAVAILABLE");
  expect(checked).toEqual(["two", "two", "two"]);
  const saved = JSON.parse(
    await readFile(path.join(f.h.root, "state.json"), "utf8"),
  ) as State;
  const invitations = Object.values(saved.owners).flatMap((o) =>
    o.rooms.flatMap((r) => (r.kind === "group" ? (r.invitations ?? []) : [])),
  );
  expect(
    invitations.find((i) => i.inviterId === guest)?.issuerAuthorization,
  ).toEqual({ ownerId: "two", region: "cn", generation: 7 });
});

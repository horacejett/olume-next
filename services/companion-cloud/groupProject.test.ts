import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { key, mockAccountBridge } from "./authorizationTestHarness.ts";
import { guestFixture } from "./guestTestHarness.ts";
import { group, stored } from "./sharedPlanTestHarness.ts";
import { validateState } from "./state.ts";
import { harness } from "./testHarness.ts";

const github = { kind: "github", repo: "team/tools" } as const;
const git = { kind: "git", host: "git.example.org:8443", path: "team/infra/tools" } as const;

async function projectFixture() {
  const bridge = mockAccountBridge();
  const { h, room, guest, direct } = await guestFixture({ ...bridge.options, groupProject: true });
  const path = "/conversations/" + room;
  const snapshot = async (token = "one:a") => {
    const response = await h.call(path + "/snapshot", "GET", undefined, undefined, token);
    expect(response.status).toBe(200);
    return (response.data as unknown as { room: { revision: number; project: unknown; name: string } }).room;
  };
  const update = (body: object, token = "one:a") => h.call(path, "PATCH", body, undefined, token);
  const role = async (value: "admin" | "member") => {
    const response = await h.call(path + "/members", "POST", {
      operationId: randomUUID(), actorId: guest, action: "role", role: value,
    });
    expect(response.status).toBe(200);
  };
  return { bridge, h, room, direct, path, role, snapshot, update };
}

test("群项目沿用当前管理权限、版本冲突、跨设备幂等与撤权规则", async () => {
  const { h, bridge, snapshot, role, update } = await projectFixture();
  expect((await h.call("/me")).data).toMatchObject({ capabilities: { groupProject: 1, groupProjectGit: 1 } });
  const request = { project: github, operationId: randomUUID(), expectedRevision: (await snapshot()).revision };
  expect((await update(request, "two:a")).status).toBe(403);
  expect((await update(request, "three:a")).status).toBe(404);
  await role("admin");
  request.expectedRevision = (await snapshot()).revision;
  const saved = await update(request, "two:a");
  expect(saved).toMatchObject({ status: 200, data: { project: github } });
  expect(await update(request, "two:b")).toEqual(saved);
  expect((await update({ ...request, project: git }, "two:b")).data.error.code).toBe("OPERATION_CONFLICT");
  expect((await update({ ...request, operationId: randomUUID(), project: null })).data.error.code).toBe("REVISION_CONFLICT");
  for (const [account, status] of [["one", 403], ["two", 401]] as const) {
    bridge.disabled.add(key(account));
    expect((await update(request, "two:b")).status).toBe(status);
    bridge.disabled.clear();
  }
  await role("member");
  expect((await update(request, "two:a")).status).toBe(403);
  const current = await snapshot("two:b");
  expect(current.project).toEqual(github);
  const clear = { project: null, operationId: randomUUID(), expectedRevision: current.revision };
  expect((await update(clear, "two:a")).status).toBe(403);
  expect((await update(clear)).status).toBe(200);
  expect((await snapshot("two:b")).project).toBeNull();
});

test("项目只接受上游规范标识，拒收目录、原始地址、凭据与附加字段，失败不修改其他设置", async () => {
  const { h, snapshot, room, direct, update } = await projectFixture();
  const previous = await snapshot();
  const identifiers = [
    "https://git.example.org/team/tools", "/work/fixture/private",
    { ...github, repo: "org/.." }, { ...github, token: "fixture" },
    { ...git, path: "/work/fixture/private" }, { ...git, path: "team/tools?ref=fixture" },
    { ...git, host: "fixture@git.example.org" }, { ...git, host: "git.example.org:65536" },
    { ...git, path: "team/../tools" }, { ...git, path: "team/tools#fixture" },
    { ...git, path: "team/" + "a".repeat(600) }, { ...git, projectDir: "/work/fixture" },
  ];
  for (const project of identifiers) {
    const result = await update({ operationId: randomUUID(), expectedRevision: previous.revision, name: "不应变更", project });
    expect(result).toMatchObject({ status: 400, data: { error: { code: "INVALID_REPOSITORY" } } });
  }
  expect((await update({ operationId: randomUUID(), expectedRevision: previous.revision, projectDir: "/work/fixture" })).status).toBe(400);
  expect(await snapshot()).toEqual(previous);
  const state = await stored(h);
  expect(JSON.stringify(state)).not.toContain("fixture");
  validateState(state);
  const target = group(state, room);
  target.project = { ...git, host: "fixture@git.example.org" };
  expect(() => validateState(state)).toThrow();
  delete target.project;
  const dm = Object.values(state.owners).flatMap(o => o.rooms).find(r => r.id === direct)!;
  Object.assign(dm, { project: github });
  expect(() => validateState(state)).toThrow();
});

test("群内项目不经邀请预览外传，默认关闭时拒绝重放，重新启用可继续修改", async () => {
  const { h, snapshot, path, update } = await projectFixture();
  const save = { operationId: randomUUID(), expectedRevision: (await snapshot()).revision, project: git };
  expect((await update(save)).status).toBe(200);
  const invite = await h.call(path + "/invite-links", "POST", { operationId: randomUUID() });
  const preview = await h.call("/invite-links/preview", "POST", {
    token: (invite.data as unknown as { token: string }).token,
  }, undefined, "three:a");
  expect(preview.status).toBe(200);
  expect(JSON.stringify(preview.data)).not.toContain(git.host);
  await h.close();
  const back = await harness(h.root);
  expect((await back.call("/me")).data).not.toHaveProperty("capabilities.groupProject");
  expect((await back.call(path + "/snapshot")).data).not.toHaveProperty("room.project");
  expect((await back.call(path, "PATCH", save)).status).toBe(501);
  await back.close();
  const next = await harness(h.root, { groupProject: true });
  expect((await next.call(path + "/snapshot")).data).toMatchObject({ room: { project: git } });
});

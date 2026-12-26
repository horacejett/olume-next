import { afterEach, expect, test, vi } from "vitest";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CloudPrincipal } from "../cloud-contract.ts";
import { sharedTaskFixture } from "./shared-task/fixture.ts";

const endpoint = "/api/device-link/plugin-automation-host";
const key = "public/cindy-contacts";
const empty = { revision: 0, selected: false, isPrimary: false, deviceName: null, deviceId: null };
const denied = { granted: false, validForMs: 0 };

afterEach(() => vi.useRealTimers());

async function setup() {
  const f = await sharedTaskFixture(false);
  const a = f.host;
  const b = f.actor(a.ownerId, "computer-b");
  const other = f.actor("other", a.deviceId);
  await Promise.all([a, b, other].map((who) => f.connect(who, false)));
  const read = (who: CloudPrincipal, name = key) => f.raw(who, endpoint + "?key=" + encodeURIComponent(name));
  const put = (who: CloudPrincipal, revision: number, options: Record<string, unknown> = {}) =>
    f.raw(who, endpoint, { key, revision, useThisDevice: true, ...options }, "PUT");
  const post = (who: CloudPrincipal, action: string, runId: string, name = key) =>
    f.raw(who, endpoint + "/run", { action, runId, key: name });
  const run = async (who: CloudPrincipal, action: string, runId: string, name = key) => {
    const result = await post(who, action, runId, name);
    expect(result.status).toBe(200);
    return result.json();
  };
  return { ...f, a, b, other, read, put, post, run };
}

test("同版本两台电脑并发选主仅一台成功，非主机不能用本机清除替代跨机确认", async () => {
  const { a, b, read, put, raw } = await setup();
  const first = await read(a);
  expect(first.headers.get("cache-control")).toBe("no-store");
  expect(await first.json()).toEqual(empty);
  const results = await Promise.all([put(a, 0), put(b, 0)]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  const [leader, follower] = results[0].ok ? [a, b] : [b, a];
  const choice = {
    revision: 1,
    selected: true,
    isPrimary: true,
    deviceId: leader.deviceId,
    deviceName: leader.deviceId,
  };
  expect(await results.find((r) => r.ok)!.json()).toEqual(choice);
  expect(await (await read(follower)).json()).toEqual({ ...choice, isPrimary: false });
  expect((await put(follower, 1, { useThisDevice: false })).status).toBe(409);
  expect(
    (await raw(leader, "/api/device-link/devices/" + leader.deviceId, { name: "书房" }, "PATCH")).status,
  ).toBe(200);
  expect(await (await read(follower)).json()).toMatchObject({ deviceName: "书房", revision: 1 });
  expect(await (await put(follower, 1, { useThisDevice: false, clearAnyDevice: true })).json()).toEqual({
    ...empty,
    revision: 2,
  });
  expect((await put(leader, 0)).status).toBe(409);
  expect((await put(leader, 2)).status).toBe(200);
  expect(await (await put(leader, 3, { useThisDevice: false })).json()).toEqual({ ...empty, revision: 4 });
});

test("身份、地区、设备登记与插件空间隔离，认证请求不能自报归属或冒选未登记目标", async () => {
  const { a, b, other, actor, raw, read, put, run, post, sessions } = await setup();
  expect((await put(a, 0)).status).toBe(200);
  const unknown = actor(a.ownerId, "unregistered");
  expect((await read(unknown)).status).toBe(403);
  expect((await put(unknown, 1)).status).toBe(403);
  expect((await post(unknown, "acquire", "x")).status).toBe(403);
  expect((await put(other, 0, { useThisDevice: false, targetDeviceId: b.deviceId })).status).toBe(403);
  expect(await (await read(other)).json()).toEqual(empty);
  expect((await put(other, 0)).status).toBe(200);
  for (const name of ["local/cindy-contacts", "org.acme-1/cindy-contacts"]) {
    expect(await (await read(b, name)).json()).toEqual(empty);
    expect((await put(b, 0, { key: name })).status).toBe(200);
    expect(await run(b, "acquire", "same", name)).toMatchObject({ granted: true });
  }
  for (const who of [a, other]) expect(await run(who, "acquire", "same")).toMatchObject({ granted: true });
  expect(await run(b, "renew", "same")).toEqual(denied);
  expect(await run(b, "release", "same")).toEqual(denied);
  expect(await run(a, "renew", "same")).toMatchObject({ granted: true });
  const wrongRegion = { ...a, region: "cn" as const, sessionId: "other-region" };
  sessions.set(wrongRegion.sessionId, wrongRegion);
  expect((await read(wrongRegion)).status).toBe(401);
  for (const name of [
    "public/",
    "org./test",
    "org.local/test",
    "org.acme/../test",
    "other/test",
    "local/Bad",
    "public/con",
    "local/" + "a".repeat(33),
  ]) {
    expect((await read(a, name)).status).toBe(400);
    expect((await put(a, 1, { key: name })).status).toBe(400);
    expect((await post(a, "acquire", "x", name)).status).toBe(400);
  }
  for (const bad of [
    { ownerId: "other" },
    { revision: 1.2 },
    { revision: -1 },
    { useThisDevice: "false" },
    { targetDeviceId: b.deviceId },
    { clearAnyDevice: true },
    { useThisDevice: false, clearAnyDevice: true, targetDeviceId: b.deviceId },
  ])
    expect((await put(a, 1, bad)).status).toBe(400);
  expect((await post(a, "renew", "")).status).toBe(400);
  expect((await post(a, "replace", "x")).status).toBe(400);
  expect(
    (await raw(a, endpoint + "/run", { key, action: "acquire", runId: "x", deviceId: b.deviceId })).status,
  ).toBe(400);
  expect((await raw(a, endpoint + "/run", { key }, "PUT")).status).toBe(400);
  expect((await raw(a, endpoint, { key }, "POST")).status).toBe(400);
  expect((await raw(a, endpoint + "?key=" + key + "&key=local/test")).status).toBe(400);
  expect((await raw(a, endpoint, { key: "x".repeat(5000) }, "PUT")).status).toBe(400);
});

test("并发领租、重启续租、切换后旧任务只能释放原租，迟到的释放和续租不影响新任务", async () => {
  const { a, b, read, put, run, restart } = await setup();
  expect(await run(a, "acquire", "none")).toEqual(denied);
  expect((await put(a, 0)).status).toBe(200);
  const ids = ["one", "two", "three"];
  const results = await Promise.all(ids.map((id) => run(a, "acquire", id)));
  expect(results.filter((x) => x.granted)).toHaveLength(1);
  const winner = results.findIndex((x) => x.granted);
  const id = ids[winner];
  expect(results[winner].validForMs).toBeGreaterThan(5000);
  expect(results[winner].validForMs).toBeLessThanOrEqual(120000);
  await restart();
  expect(await (await read(a)).json()).toMatchObject({ isPrimary: true, revision: 1 });
  expect(await run(a, "acquire", "new")).toEqual(denied);
  expect(await run(a, "acquire", id)).toEqual(denied);
  expect(await run(a, "renew", "unknown")).toEqual(denied);
  expect(await run(a, "renew", id)).toEqual(results[winner]);
  expect(await (await put(a, 1, { useThisDevice: false, targetDeviceId: b.deviceId })).json()).toEqual({
    selected: true,
    isPrimary: false,
    revision: 2,
    deviceName: b.deviceId,
    deviceId: b.deviceId,
  });
  expect(await run(a, "renew", id)).toEqual(denied);
  expect(await run(b, "acquire", "new")).toEqual(denied);
  await restart();
  expect(await run(b, "acquire", "new")).toEqual(denied);
  expect(await run(a, "release", id)).toEqual(denied);
  expect(await run(b, "acquire", "new")).toEqual(results[winner]);
  await run(a, "release", id);
  expect(await run(a, "renew", id)).toEqual(denied);
  expect(await run(b, "renew", "new")).toEqual(results[winner]);
});

test("换机再换回不会复活旧租，续租推迟到期，过期只能重新申请", async () => {
  const { a, b, put, run } = await setup();
  vi.useFakeTimers({ toFake: ["Date"] });
  const now = Date.now();
  await put(a, 0);
  const grant = await run(a, "acquire", "first");
  vi.setSystemTime(now + grant.validForMs - 1);
  expect(await run(a, "renew", "first")).toEqual(grant);
  expect((await put(b, 1)).status).toBe(200);
  expect((await put(a, 2)).status).toBe(200);
  vi.setSystemTime(now + grant.validForMs);
  expect(await run(a, "renew", "first")).toEqual(denied);
  expect(await run(a, "acquire", "second")).toEqual(denied);
  vi.setSystemTime(now + 2 * grant.validForMs - 1);
  expect(await run(a, "acquire", "second")).toEqual(grant);
  vi.setSystemTime(now + 3 * grant.validForMs);
  expect(await run(a, "renew", "second")).toEqual(denied);
  expect(await run(a, "acquire", "next")).toEqual(grant);
});

test("移除设备后旧会话立即失效，同设备重新登记须显式重选，旧租到期前不能抢跑", async () => {
  const { a, b, put, raw, read, connect, actor, run, post, restart } = await setup();
  await put(a, 0);
  const grant = await run(a, "acquire", "old");
  expect((await raw(b, "/api/device-link/devices/" + a.deviceId, undefined, "DELETE")).status).toBe(200);
  expect((await post(a, "renew", "old")).status).toBe(401);
  expect(await (await read(b)).json()).toEqual({ ...empty, revision: 1 });
  await restart();
  const replacement = actor(a.ownerId, a.deviceId);
  await connect(replacement, false);
  expect(await run(replacement, "renew", "old")).toEqual(denied);
  await run(replacement, "release", "old");
  expect((await put(replacement, 1)).status).toBe(200);
  expect(await run(replacement, "acquire", "new")).toEqual(denied);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + grant.validForMs);
  expect(await run(replacement, "acquire", "new")).toEqual(grant);
});

test("授权检查跨过请求体读取时撤销或换会话，不能提交旧主机选择", async () => {
  const { a, b, read, put, authenticate, accounts, sessions, connect } = await setup();
  authenticate.mockResolvedValueOnce({ ...a }).mockResolvedValueOnce({ ...b });
  expect((await put(a, 0)).status).toBe(401);
  expect(await (await read(b)).json()).toEqual(empty);
  const fresh = { ...a, sessionId: "fresh" };
  sessions.set(fresh.sessionId, fresh);
  await connect(fresh, false);
  expect((await put(a, 0)).status).toBe(403);
  expect((await put(fresh, 0)).status).toBe(200);
  accounts.get(a.ownerId)!.active = false;
  expect((await read(fresh)).status).toBe(401);
});

test("损坏的选择文件不会被空主机覆盖，其他账号照常使用", async () => {
  const { a, other, directory, put, read, restart } = await setup();
  expect((await put(a, 0)).status).toBe(200);
  const store = path.join(directory, "plugin-automation-host");
  const [name] = await readdir(store);
  const file = path.join(store, name);
  expect(await readFile(file, "utf8")).not.toContain(a.sessionId);
  await writeFile(file, "{");
  await restart();
  expect((await read(a)).status).toBe(500);
  expect((await put(a, 0)).status).toBe(500);
  expect(await readFile(file, "utf8")).toBe("{");
  expect(await (await read(other)).json()).toEqual(empty);
});

test("读入请求体期间同一会话变更设备授权，旧请求不能提交到新的登记代次", async () => {
  const { a, b, read, put, authenticate, connect } = await setup();
  // 首次认证立即通过，写入前的第二次认证等待另一条 WS 重新登记能力。
  authenticate.mockResolvedValueOnce({ ...a }).mockImplementationOnce(async () => {
    await connect(a, true);
    return { ...a };
  });
  expect((await put(a, 0)).status).toBe(403);
  expect(await (await read(b)).json()).toEqual(empty);
  expect((await put(a, 0)).status).toBe(200);
});

test("清除和重选都不放行未释放的任务，已释放的同号请求不能重放或续租", async () => {
  const { a, b, put, run, restart } = await setup();
  await put(a, 0);
  expect(await run(a, "acquire", "task")).toMatchObject({ granted: true });
  expect((await put(b, 1, { useThisDevice: false, clearAnyDevice: true })).status).toBe(200);
  expect(await run(a, "renew", "task")).toEqual(denied);
  expect((await put(a, 2)).status).toBe(200);
  expect(await run(a, "acquire", "next")).toEqual(denied);
  await run(a, "release", "task");
  await restart();
  expect(await run(a, "acquire", "task")).toEqual(denied);
  expect(await run(a, "renew", "task")).toEqual(denied);
  expect(await run(a, "acquire", "next")).toMatchObject({ granted: true });
});

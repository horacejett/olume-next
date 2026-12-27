// shared-task.mjs 复制到临时目录，在旧云和当前云分别运行正式桌面的 SharedTaskHost。
import { expect, test, vi } from "vitest";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { sharedTaskFixture } from "../../services/device-link/shared-task/fixture.ts";
import { sharedTaskFixture as legacyFixture } from "./legacy/services/device-link/shared-task/fixture.ts";
import { taskPersistence as oldLoader } from "./legacy/services/device-link/shared-task/persistence.ts";
import { createSharedTaskApi as oldSdk } from "./legacy/packages/device-link/src/sharedTaskApi.ts";
import { createSharedTaskApi as sdk } from "../../packages/device-link/src/sharedTaskApi.ts";
import { SharedTaskHost } from "./upstream/apps/desktop/src/main/device-link/sharedTaskHost.ts";
import { parseSharedTaskSnapshot } from "./upstream/packages/device-link/src/sharedTask.ts";
import { createSharedTaskApi } from "./upstream/packages/device-link/src/sharedTaskApi.ts";
import { filterCindyMakeSharedTasks } from "./upstream/packages/maker-shared/src/cindyMakeFeature.ts";

test.each([false, true])("v206 桌面创建和离线来源筛选，旧云 %s", async (legacy) => {
  const f = await (legacy ? legacyFixture : sharedTaskFixture)();
  const connection = await f.connect(f.host);
  const creates: number[] = [];
  const account = (actor: typeof f.host, create = createSharedTaskApi) => create({
    captureScope: () => ({ isCurrent: () => true }),
    request: async (route, input) => {
      const response = await f.raw(actor, route, input.body, input.method);
      if (route === "/api/device-link/shared-tasks" && input.method === "POST") creates.push(response.status);
      const result = await response.json();
      if (!response.ok) throw Object.assign(Error("云端拒绝"), result.error);
      input.observeResponse?.(result);
      return result;
    },
  });
  const api = account(f.host);
  const records = new Map();
  const host = new SharedTaskHost({
    api, ownerAccountId: "membership-host", hostDeviceId: f.host.deviceId, isCurrent: () => true,
    readSession: async id => ({ id, title: "本机协作", status: "active", source: "desktop" }),
    changed: vi.fn(), revoke: vi.fn(),
    // @journal
  });
  const id = await host.open("local-session");
  expect(creates).toEqual(legacy ? [400, 200] : [200]);
  const guest = account(f.guest);
  await guest.join((await api.invite(id)).invitation, "来宾");
  await host.refresh(id);
  expect(host.authorize(id, { accountId: "membership-guest", deviceId: f.guest.deviceId },
    "local-session", "history.read").allowed).toBe(true);
  connection.ws.close();
  await vi.waitFor(() => expect(connection.closed).toHaveLength(1));
  const tasks = await guest.list();
  expect(tasks).toHaveLength(1);
  const current = account(f.guest, sdk);
  const earlier = account(f.guest, oldSdk);
  expect(await current.list()).toEqual(tasks);
  expect(await current.get(id)).toEqual(await guest.get(id));
  expect((await earlier.list())[0]).not.toHaveProperty("sessionSource");
  expect(await earlier.get(id)).not.toHaveProperty("sessionSource");
  const readSession = vi.fn(async () => null);
  const filtered = await filterCindyMakeSharedTasks(tasks, {
    knownSession: () => null, readSession, isCurrent: () => true,
  });
  if (legacy) {
    expect(tasks[0]).not.toHaveProperty("sessionSource");
    expect(filtered).toEqual([]);
    expect(readSession).toHaveBeenCalledOnce();
  } else {
    expect(filtered).toMatchObject([{ sharedTaskId: id, sessionSource: "desktop", source: "desktop" }]);
    expect(readSession).not.toHaveBeenCalled();
    // 用旧版加载器在独立副本读写同一权限格式，保持真实任务目录单写。
    const dir = join(f.directory, "rollback");
    mkdirSync(dir);
    copyFileSync(join(f.directory, "shared-task/shared-tasks.json"), join(dir, "shared-tasks.json"));
    const rollback = oldLoader(dir, () => {});
    const state = rollback.load();
    rollback.save(state);
    expect(rollback.load().tasks[0]).toMatchObject({ sharedTaskId: id, sessionSource: "desktop" });
  }
  await guest.leave(id);
  expect(await guest.list()).toEqual([]);
  await host.refresh(id);
  expect(host.authorize(id, { accountId: "membership-guest", deviceId: f.guest.deviceId },
    "local-session", "history.read").allowed).toBe(false);
  const creator = account(f.host, sdk);
  const observe = vi.fn();
  creates.length = 0;
  const next = await creator.create("another-session", "SDK 兼容", observe, { sessionSource: null });
  expect(creates).toEqual(legacy ? [400, 200] : [200]);
  expect(observe).toHaveBeenCalledExactlyOnceWith(next.sharedTaskId);
  const detail = await api.get(next.sharedTaskId);
  if (legacy) expect(detail).not.toHaveProperty("sessionSource");
  else expect(detail.sessionSource).toBeNull();
});

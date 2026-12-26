// 由 automation.mjs 放入临时桌面源码副本。只替代 Electron 会话与网络端口，不重写消费者或调度器。
import { expect, test, vi } from "vitest";
import { sharedTaskFixture } from "../../../../../services/device-link/shared-task/fixture.ts";
import { createServerApiClient } from "./src/main/serverApiClient.js";
import { createOfficialDeviceLinkApiFetch } from "./src/main/device-link/deviceLinkApi.js";
import { createPluginAutomationAccounts } from "./src/main/device-link/pluginAutomationHostCore.js";
import { withPluginAutomationHost } from "./src/main/scheduler-host/pluginAutomationHostGuard.js";
import { pluginAutomationHostKey } from "./src/shared/pluginIdentity.js";
import type { FireContext, Schedule, ScheduleRunner } from "@cindy/maker-scheduler";

vi.mock("./src/main/appSessionState.js", () => ({
  activeOwnerScopeKey: () => "synthetic-scope",
  getActiveAppSession: () => ({ mode: "cloud" }),
  isAppSessionBoundaryPending: () => false,
  onAppSessionInvalidated: () => () => {},
}));

test("原版选机和守卫经 HTTP 换主机，续租被拒后旧任务中止并释放，新机才可执行", async () => {
  const f = await sharedTaskFixture(false);
  const a = f.host,
    b = f.actor(a.ownerId, "other-pc");
  await Promise.all([f.connect(a, false), f.connect(b, false)]);
  const key = pluginAutomationHostKey("acme", "contacts");
  const schedule = { id: "contacts", primaryHostKey: key } as Schedule;
  const context = () =>
    ({ runId: "test", firedAt: Date.now(), signal: new AbortController().signal }) as FireContext;
  const requests: string[] = [];
  function consumer(device: typeof a) {
    const serverApiFetch = createServerApiClient({
      auth: {
        getAccessToken: () => device.sessionId,
        refresh: async () => false,
        invalidateSession: vi.fn(),
      },
      log: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
      locale: () => "zh-CN",
      fetch: async (url, init: RequestInit & { beforeDispatch?: () => void } = {}) => {
        expect(new URL(String(url)).origin).toBe(f.base);
        init.beforeDispatch?.();
        if (init.method === "POST")
          requests.push(device.deviceId + " " + JSON.parse(String(init.body)).action);
        return fetch(url, { ...init, redirect: "error" });
      },
    });
    return createPluginAutomationAccounts({
      deviceId: () => device.deviceId,
      fetch: createOfficialDeviceLinkApiFetch({ getClientEndpoint: () => f.base, serverApiFetch }),
    });
  }
  const first = consumer(a),
    second = consumer(b);
  const client = first(key);
  const initial = await client.read();
  expect(initial).toMatchObject({ selected: false, deviceId: null, revision: 0 });
  const role = await client.select(initial.revision, true);
  expect(role).toMatchObject({ isPrimary: true, deviceId: a.deviceId, revision: 1 });
  await expect(second(key).select(0, true)).rejects.toMatchObject({ statusCode: 409 });
  const switchHost = client.prepareCrossDeviceSelection(role, { targetDeviceId: b.deviceId })!;
  const execute = vi.fn(async () => ({ sessionId: "new-run" }));
  const follower = withPluginAutomationHost({ fire: execute }, second);
  expect(await follower.fire(schedule, context())).toMatchObject({ skipped: true });
  const started = Promise.withResolvers<FireContext>();
  const fire: ScheduleRunner["fire"] = async (_schedule, ctx) => {
    started.resolve(ctx);
    await new Promise<void>((resolve) =>
      ctx.signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    return { sessionId: "original" };
  };
  const running = withPluginAutomationHost({ fire }, first).fire(schedule, context());
  const active = await started.promise;
  expect(active.canDispatch?.()).toBe(true);
  expect(await switchHost()).toMatchObject({ revision: 2, isPrimary: false, deviceId: b.deviceId });
  expect(await follower.fire(schedule, context())).toMatchObject({ skipped: true });
  expect(execute).not.toHaveBeenCalled();
  await running;
  expect(active.signal.aborted).toBe(true);
  expect(active.canDispatch?.()).toBe(false);
  expect(requests.filter((entry) => entry.startsWith(a.deviceId + " "))).toEqual(
    ["acquire", "renew", "release"].map((action) => a.deviceId + " " + action),
  );
  expect(await follower.fire(schedule, context())).toEqual({ sessionId: "new-run" });
  expect(execute).toHaveBeenCalledOnce();
  const clear = client.prepareCrossDeviceSelection(await client.read(), { clearAnyDevice: true })!;
  expect(await clear()).toMatchObject({ revision: 3, selected: false, deviceId: null });
  expect(await follower.fire(schedule, context())).toMatchObject({ skipped: true });
  expect(execute).toHaveBeenCalledOnce();
}, 30000);

// 用正式桌面设备工厂发包。每个用例独立账户存储，所有安装共享设备、会话与认证代次。
import { describe, expect, it } from "vitest";
import { bot, createDevice, fixture, oldDevice, waitFor } from "./devices.ts";
import { createDevice as nextDevice } from "./next/apps/desktop/src/main/companion-cloud/__tests__/device.ts";

const clients = { "0.0.64": oldDevice, "0.0.65": createDevice, next: nextDevice };
const versions = Object.keys(clients) as Array<keyof typeof clients>;
const live = { disabled: false, homeDeviceId: "studio" };
const retired = { disabled: true, homeDeviceId: null, deleteDisposition: "keep_project" };
const original = { expectedInstallationId: "A", expectedInstallRevision: 1 };
const legacy = { disabled: true, homeDeviceId: "studio", expectedHomeDeviceId: "studio" };

describe.each(["json", "sqlite"])("%s", (format) => {
  const sqlite = format === "sqlite";
  it("0.0.64 的接管者 B 与在途 A 发出的停用完全相同，均不能按设备放行", async () => {
    const { first, hooks, actor, markers, competitor, writes, installation } = await fixture(
      sqlite,
      oldDevice,
      oldDevice,
    );
    const takeOver = await competitor();
    hooks.beforePatch = async () => {
      delete hooks.beforePatch;
      const second = await takeOver();
      second.profiles.delete(bot);
      await second.runtime.retire(bot);
      expect(second.runtime.state.bot(bot)?.retirePending).toBeUndefined();
    };
    first.profiles.delete(bot);
    await first.runtime.retire(bot);
    expect(writes).toHaveLength(2);
    expect(writes[0]).toEqual(writes[1]);
    expect(writes[0]).toMatchObject({
      method: "PATCH",
      body: legacy,
      status: 409,
      error: "HOME_DEVICE_CONFLICT",
    });
    expect(writes[0].body).toEqual(legacy);
    expect(first.runtime.state.bot(bot)?.retirePending).toBeUndefined();
    expect(await installation()).toMatchObject([{ value: { installationId: "B" }, revision: 2 }]);
    expect(await actor()).toMatchObject(live);
    expect(await markers()).toEqual([]);
  });

  for (const version of versions) {
    const start = clients[version];
    const old = start === oldDevice;

    it(version + " 从未开启协商时保留原停用协议", async () => {
      const { first, actor, writes } = await fixture(sqlite, start, oldDevice, false);
      first.profiles.delete(bot);
      await first.runtime.retire(bot);
      expect(writes.map((w) => w.status)).toEqual([200]);
      expect(writes[0].body).toEqual(legacy);
      expect(await actor()).toMatchObject({ disabled: true, homeDeviceId: "studio" });
    });

    it(version + " 单独认领并停用", async () => {
      const { first, actor, markers, writes } = await fixture(sqlite, start);
      first.profiles.delete(bot);
      await first.runtime.retire(bot);
      expect(writes.map((w) => w.status)).toEqual(old ? [409] : [200, 200]);
      if (old) expect(writes[0].body).toEqual(legacy);
      else for (const w of writes) expect(w.body).toMatchObject(original);
      expect(first.runtime.state.bot(bot)?.retirePending).toBeUndefined();
      expect(await actor()).toMatchObject(old ? live : retired);
      expect(await markers()).toHaveLength(old ? 0 : 1);
    });

    it(version + " 最后一步撤权，重启恢复授权后不借用新代次", async () => {
      const { first, hooks, actor, markers, access, writes, resume } = await fixture(sqlite, start);
      hooks.beforePatch = async () => {
        access.active = false;
      };
      first.profiles.delete(bot);
      await expect(first.runtime.retire(bot)).rejects.toMatchObject({ status: 401 });
      expect(first.runtime.state.bot(bot)?.retirePending).toBe(true);
      delete hooks.beforePatch;
      access.generation++;
      access.active = true;
      await resume(true);
      await waitFor(() => !first.runtime.state.bot(bot)?.retirePending, "终止过期重试");
      expect(writes.map((w) => w.status)).toEqual(old ? [401, 409] : [200, 401, 409]);
      expect(writes.at(-1)?.error).toBe(old ? "HOME_DEVICE_CONFLICT" : "INSTALLATION_CONFLICT");
      if (!old) for (const w of writes) expect(w.body).toMatchObject(original);
      expect(await actor()).toMatchObject(live);
      expect(await markers()).toHaveLength(old ? 0 : 1);
    });

    if (!old) {
      it("0.0.64 在关闭协商时认领，升级到 " + version + " 后显式重绑才可停用", async () => {
        const { first, restart, competitor, actor, writes, installation } = await fixture(
          sqlite,
          oldDevice,
          start,
          false,
        );
        first.stop();
        await restart(true);
        const takeOver = await competitor("A");
        expect(await installation()).toMatchObject([{ revision: 1 }]);
        const second = await takeOver();
        expect(await installation()).toMatchObject([{ revision: 2 }]);
        second.profiles.delete(bot);
        await second.runtime.retire(bot);
        expect(writes.map((w) => w.status)).toEqual([200, 200]);
        for (const w of writes)
          expect(w.body).toMatchObject({ expectedInstallationId: "A", expectedInstallRevision: 2 });
        expect(await actor()).toMatchObject(retired);
      });

      for (const hook of ["beforeMarker", "beforePatch"] as const)
        it(version + " 在途停用时 0.0.64 用相同安装 ID 重申主力 " + hook, async () => {
          const { first, hooks, actor, markers, competitor, writes, installation } = await fixture(
            sqlite,
            start,
            oldDevice,
          );
          hooks[hook] = await competitor("A");
          first.profiles.delete(bot);
          await first.runtime.retire(bot);
          expect(writes.map((w) => w.status)).toEqual(hook === "beforeMarker" ? [409] : [200, 409]);
          expect(await installation()).toMatchObject([{ value: { installationId: "A" }, revision: 1 }]);
          expect(writes.at(-1)?.error).toBe("INSTALLATION_CONFLICT");
          expect(await actor()).toMatchObject(live);
          expect(await markers()).toEqual([]);
        });
    }

    it(version + " 关闭协商后接管已保护伙伴，迟到的 0.0.64 不得停用它", async () => {
      const { first, hooks, actor, markers, competitor, writes, restart, installation } = await fixture(
        sqlite,
        oldDevice,
        start,
      );
      hooks.beforePatch = async () => {
        await restart(false);
        const takeOver = await competitor();
        await takeOver();
      };
      first.profiles.delete(bot);
      await first.runtime.retire(bot);
      expect(writes.map((w) => w.status)).toEqual([409]);
      expect(writes[0].error).toBe("HOME_DEVICE_CONFLICT");
      expect(await actor()).toMatchObject(live);
      expect(await installation()).toMatchObject([{ value: { installationId: "B" }, revision: 2 }]);
      expect(await markers()).toEqual([]);
    });

    for (const other of versions) {
      if (version === other) continue;
      for (const hook of old ? (["beforePatch"] as const) : (["beforeMarker", "beforePatch"] as const)) {
        it(version + " → " + other + " 跨版本同机接管 " + hook, async () => {
          const { first, hooks, actor, markers, competitor, writes, installation } = await fixture(
            sqlite,
            start,
            clients[other],
          );
          hooks[hook] = await competitor();
          first.profiles.delete(bot);
          await first.runtime.retire(bot);
          expect(writes.map((w) => w.status)).toEqual(old || hook === "beforeMarker" ? [409] : [200, 409]);
          expect(writes.at(-1)?.error).toBe(old ? "HOME_DEVICE_CONFLICT" : "INSTALLATION_CONFLICT");
          expect(first.runtime.state.bot(bot)?.retirePending).toBeUndefined();
          expect(await actor()).toMatchObject(live);
          expect(await installation()).toMatchObject([{ value: { installationId: "B" }, revision: 2 }]);
          expect(await markers()).toEqual([]);
        });
      }
    }
  }
});

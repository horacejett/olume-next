import { describe, expect, it } from "vitest";
import { bot, createDevice, fixture, oldDevice, waitFor } from "./devices.ts";

describe.each(["json", "sqlite"])("%s", (format) => {
  it.each([false, true])("双方同机，另一版在最后一步前接管，旧版先启动 %s", async (old) => {
    const { first, hooks, actor, markers, competitor, writes, resume } = await fixture(
      format === "sqlite",
      old ? oldDevice : createDevice,
      old ? createDevice : oldDevice,
    );
    hooks.beforePatch = await competitor();
    first.profiles.delete(bot);
    await first.runtime.retire(bot);
    expect(writes.map((w) => w.method)).toEqual(old ? ["PATCH"] : ["POST", "PATCH"]);
    expect(first.runtime.state.bot(bot)?.retirePending).toBeUndefined();
    expect(await actor()).toMatchObject({ disabled: false, homeDeviceId: "studio" });
    expect(await markers()).toEqual([]);
    delete hooks.beforePatch;
    await resume(false);
    expect(await actor()).toMatchObject({ disabled: false, homeDeviceId: "studio" });
    expect(writes).toHaveLength(old ? 1 : 2);
  });

  it("写标记后断网，关闭能力保留原意图，重新开启后仍用原版本", async () => {
    const { first, hooks, actor, markers, writes, resume } = await fixture(format === "sqlite");
    hooks.beforePatch = async () => {
      throw new Error("ECONNRESET");
    };
    first.profiles.delete(bot);
    await expect(first.runtime.retire(bot)).rejects.toThrow("ECONNRESET");
    expect(await markers()).toHaveLength(1);
    delete hooks.beforePatch;
    await resume(false);
    const guard = { expectedInstallationId: "A", expectedInstallRevision: 1 };
    expect(first.runtime.state.bot(bot)?.retireInstall).toMatchObject(guard);
    expect(await actor()).toMatchObject({ disabled: false });
    expect(writes).toHaveLength(2);
    await resume(true);
    await waitFor(() => !first.runtime.state.bot(bot)?.retirePending, "恢复退休");
    expect(writes.map((w) => w.method)).toEqual(["POST", "PATCH", "POST", "PATCH"]);
    for (const write of writes) expect(write.body).toMatchObject(guard);
    expect(await actor()).toMatchObject({
      disabled: true,
      homeDeviceId: null,
      deleteDisposition: "keep_project",
    });
  });

  it("未归类的 fetch failed 先保留待确认状态，重连读到终态后清除", async () => {
    const { first, hooks, actor, writes, resume } = await fixture(format === "sqlite");
    first.profiles.delete(bot);
    hooks.loseReply = "fetch failed";
    await expect(first.runtime.retire(bot)).rejects.toThrow("fetch failed");
    expect(first.runtime.state.bot(bot)?.retirePending).toBe(true);
    await resume(true);
    expect(first.runtime.state.bot(bot)?.retirePending).toBeUndefined();
    expect(writes).toHaveLength(2);
    expect(await actor()).toMatchObject({
      disabled: true,
      homeDeviceId: null,
      deleteDisposition: "keep_project",
    });
  });

  it("停用已提交但回执丢失，复读含处置的 actor 后不再重发", async () => {
    const { first, hooks, actor, markers, writes, resume } = await fixture(format === "sqlite");
    first.profiles.delete(bot);
    hooks.loseReply = "ECONNRESET";
    await first.runtime.retire(bot);
    expect(first.runtime.state.bot(bot)?.retirePending).toBeUndefined();
    expect(first.calls.at(-1)).toEqual({ route: "/actors", method: "GET" });
    await resume(false);
    expect(writes).toHaveLength(2);
    expect(await actor()).toMatchObject({
      disabled: true,
      homeDeviceId: null,
      deleteDisposition: "keep_project",
    });
    expect(await markers()).toHaveLength(1);
  });
});

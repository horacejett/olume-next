import { describe, expect, it } from "vitest";
import { bot, createDevice, fixture, oldDevice, waitFor } from "./devices.ts";
import { createDevice as nextDevice } from "./next/apps/desktop/src/main/companion-cloud/__tests__/device.ts";

const clients = { "0.0.64": oldDevice, "0.0.65": createDevice, next: nextDevice };
const live = { disabled: false, homeDeviceId: "studio" };

describe.each(["json", "sqlite"])("%s 冷恢复", (format) => {
  for (const [version, start] of Object.entries(clients)) {
    it(version + " 回退时在途认领被重放，另一安装再接管并冷启动，迟到的同号请求不能取得主力", async () => {
      const { first, actor, actorId, installation, claims, resume, restart, competitor, hooks, markers } =
        await fixture(format === "sqlite", nextDevice, start);
      await resume(false);
      await waitFor(() => first.runtime.installConfirmed(bot), "A 恢复");
      const takeOver = await competitor();
      hooks.beforeClaim = async () => {
        delete hooks.beforeClaim;
        // 同一操作先提交一次，原请求仍在传输。A 重新接管后旧回执的版本已经过期。
        const request = claims.at(-1)!.body;
        await expect(first.api("/preferences", "POST", request, actorId)).resolves.toMatchObject({
          revision: 2,
        });
        expect(await first.runtime.takeOver(bot)).toEqual({ ok: true });
        expect(await installation()).toMatchObject([{ revision: 3, value: { installationId: "A" } }]);
        await restart(false);
      };
      const second = await takeOver(false);
      expect(second.runtime.isShadowed(bot)).toBe(true);
      expect(claims[1]).toMatchObject({ status: 409, error: "REVISION_CONFLICT" });
      expect(await installation()).toMatchObject([{ revision: 3, value: { installationId: "A" } }]);
      expect(await markers()).toEqual([]);
      expect(await actor()).toMatchObject(live);
    });

    it(version + " 认领后回退协商，重放旧操作不能确认已接管的安装", async () => {
      const { first, actor, actorId, installation, claims, restart, competitor, markers } = await fixture(
        format === "sqlite",
        start,
        nextDevice,
      );
      expect(claims).toHaveLength(1);
      const firstClaim = claims[0].body;
      const replay = () => first.api("/preferences", "POST", firstClaim, actorId);
      await restart(true);
      await expect(replay()).resolves.toMatchObject({ revision: 1 });
      await restart(false);
      const takeOver = await competitor();
      const second = await takeOver();
      await restart(false);
      await expect(replay()).rejects.toMatchObject({
        status: 409,
        message: "REVISION_CONFLICT",
        details: { revision: 2 },
      });
      expect(second.runtime.installConfirmed(bot)).toBe(true);
      expect(await installation()).toMatchObject([{ revision: 2, value: { installationId: "B" } }]);
      expect(await markers()).toEqual([]);
      expect(await actor()).toMatchObject(live);
    });
  }
});

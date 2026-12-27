import { afterEach, describe, expect, it } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import type { CloudPrincipal } from "../../cloud-contract.ts";
import { createSharedTaskApi } from "../../../packages/device-link/src/sharedTaskApi.ts";
import { SharedTaskStore } from "./store.ts";
import type { TaskState } from "./persistence.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});
function fixture() {
  const directory = mkdtempSync(path.join(tmpdir(), "olume-shared-task-"));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  let now = 1_000_000,
    locked = true;
  const accounts = new Map<string, { active: boolean; generation: string }>();
  const sessions = new Map<string, CloudPrincipal>(),
    online = new Set<string>();
  const options = {
    assertLocked() {
      if (!locked) throw Error("合成实例锁已释放");
    },
    readAccountStatus: ({
      ownerId,
    }: Pick<CloudPrincipal, "ownerId" | "region">) =>
      accounts.get(ownerId) ?? null,
    isSessionActive: (
      who: Pick<
        CloudPrincipal,
        "ownerId" | "region" | "sessionId" | "deviceId"
      >,
    ) => {
      const saved = sessions.get(who.sessionId);
      return (
        !!saved &&
        saved.ownerId === who.ownerId &&
        saved.region === who.region &&
        saved.deviceId === who.deviceId &&
        saved.expiresAt > now
      );
    },
    readSubject: (who: CloudPrincipal) => "membership-" + who.ownerId,
    hostOnline: (
      who: Pick<CloudPrincipal, "ownerId" | "region" | "deviceId">,
    ) => online.has([who.region, who.ownerId, who.deviceId].join("/")),
    now: () => now,
  };
  let store = new SharedTaskStore(directory, options);
  cleanup.push(() => store.close());
  const actor = (
    ownerId: string,
    deviceId = ownerId + "-device",
    region: CloudPrincipal["region"] = "global",
  ) => {
    accounts.set(
      ownerId,
      accounts.get(ownerId) ?? { active: true, generation: "1" },
    );
    const principal = {
      ownerId,
      deviceId,
      region,
      sessionId: ownerId + ":" + deviceId,
      expiresAt: now + 3_600_000,
    };
    sessions.set(principal.sessionId, principal);
    online.add([region, ownerId, deviceId].join("/"));
    return principal;
  };
  const api = (who: CloudPrincipal) =>
    createSharedTaskApi({
      captureScope: () => ({ isCurrent: () => true }),
      request: async (route, input) =>
        store.execute(
          input.method,
          route.slice("/api/device-link/shared-tasks".length),
          input.body,
          who,
        ),
    });
  const host = actor("host"),
    guest = actor("guest"),
    outsider = actor("outsider");
  return {
    directory,
    accounts,
    sessions,
    online,
    options,
    actor,
    api,
    host,
    guest,
    outsider,
    get store() {
      return store;
    },
    advance(ms: number) {
      now += ms;
    },
    unlock() {
      locked = false;
    },
    reopen() {
      store.close();
      store = new SharedTaskStore(directory, options);
    },
  };
}
async function joined(f: ReturnType<typeof fixture>) {
  const task = await f.api(f.host).create("session", "共同任务");
  const invite = await f.api(f.host).invite(task.sharedTaskId);
  const member = await f.api(f.guest).join(invite.invitation, "访客");
  return { ...task, ...invite, member };
}
describe("SharedTask权威库 / 原v121 API消费者", () => {
  it.each(["account", "session"] as const)(
    "Given 房主%s事实暂不可读，Then 返回可重试错误而非成功空列表，不永久移除成员",
    async (kind) => {
      const f = fixture(),
        task = await joined(f),
        original = f.options.isSessionActive;
      if (kind === "account") f.accounts.delete("host");
      else
        f.options.isSessionActive = (who) => {
          if (who.ownerId === "host") throw Error("合成临时故障");
          return original(who);
        };
      await expect(f.api(f.guest).list()).rejects.toThrow(
        "SERVICE_UNAVAILABLE",
      );
      expect(await f.api(f.outsider).list()).toEqual([]);
      f.accounts.set("host", { active: true, generation: "1" });
      f.options.isSessionActive = original;
      expect((await f.api(f.guest).get(task.sharedTaskId)).status).toBe(
        "active",
      );
    },
  );

  it("Given 内外身份不同，Then API只返回membership身份，任务内容和内部鉴权字段不泄漏", async () => {
    const f = fixture(),
      task = await joined(f),
      detail = await f.api(f.host).get(task.sharedTaskId);
    expect(detail.ownerAccountId).toBe("membership-host");
    expect(detail.guests[0]?.accountId).toBe("membership-guest");
    expect(detail.memberLabels[0]?.displayName).toBe("访客");
    const raw = f.store.execute(
      "GET",
      "/" + task.sharedTaskId,
      undefined,
      f.host,
    );
    expect(JSON.stringify(raw)).not.toMatch(
      /ownerId|ownerGeneration|hostSessionId|inviteDigest/,
    );
    expect(await f.api(f.outsider).list()).toEqual([]);
    await expect(f.api(f.outsider).get(task.sharedTaskId)).rejects.toThrow(
      "NOT_FOUND",
    );
  });
  it("Given 同账号重复加入和第二设备，Then 一名成员一份配额并递增设备代次", async () => {
    const f = fixture(),
      task = await joined(f),
      before = await f.api(f.host).get(task.sharedTaskId);
    expect(
      (await f.api(f.guest).join(task.invitation, "其他名字")).created,
    ).toBe(false);
    const second = f.actor("guest", "guest-two");
    expect((await f.api(second).join(task.invitation, "访客")).memberId).toBe(
      task.member.memberId,
    );
    const after = await f.api(f.host).get(task.sharedTaskId);
    expect(after.guests).toHaveLength(1);
    expect(after.guests[0]?.deviceIds).toHaveLength(2);
    expect(after.guests[0]!.version).toBeGreaterThan(before.guests[0]!.version);
    await expect(f.api(f.host).join(task.invitation, "房主")).rejects.toThrow(
      "SHARED_TASK_SELF_JOIN",
    );
  });
  it.each(["remove", "leave"] as const)(
    "Given 成员%s，Then 原邀请不能恢复，重新邀请发新memberId",
    async (action) => {
      const f = fixture(),
        task = await joined(f);
      if (action === "remove")
        await f.api(f.host).remove(task.sharedTaskId, task.member.memberId);
      else await f.api(f.guest).leave(task.sharedTaskId);
      f.reopen();
      await expect(
        f.api(f.guest).join(task.invitation, "访客"),
      ).rejects.toThrow("NOT_FOUND");
      const next = await f.api(f.host).invite(task.sharedTaskId),
        rejoined = await f.api(f.guest).join(next.invitation, "访客");
      expect(rejoined.memberId).not.toBe(task.member.memberId);
    },
  );
  it("Given 房主关闭或再次打开，Then 已关闭ID和邀请永不复活", async () => {
    const f = fixture(),
      task = await joined(f);
    await f.api(f.host).close(task.sharedTaskId);
    f.reopen();
    expect((await f.api(f.host).get(task.sharedTaskId)).status).toBe("closed");
    expect(await f.api(f.guest).list()).toEqual([]);
    await expect(f.api(f.guest).join(task.invitation, "访客")).rejects.toThrow(
      "NOT_FOUND",
    );
    expect(
      (await f.api(f.host).create("session", "再开")).sharedTaskId,
    ).not.toBe(task.sharedTaskId);
  });
  it("Given 房主瞬断和重连，Then 60秒内保留、超过宽限持久关闭", async () => {
    const f = fixture(),
      task = await joined(f);
    f.online.clear();
    f.store.maintain();
    f.advance(59_999);
    expect((await f.api(f.guest).list()).length).toBe(1);
    f.online.add("global/host/host-device");
    f.store.maintain();
    f.advance(30_000);
    expect((await f.api(f.host).get(task.sharedTaskId)).status).toBe("active");
    f.online.clear();
    f.store.maintain();
    f.reopen();
    f.advance(60_000);
    f.store.maintain();
    f.online.add("global/host/host-device");
    expect((await f.api(f.host).get(task.sharedTaskId)).status).toBe("closed");
  });
  it.each(["session", "account", "generation"] as const)(
    "Given 房主%s撤权，Then 即时拒绝且落盘关闭",
    async (cause) => {
      const f = fixture(),
        task = await joined(f);
      if (cause === "session") f.sessions.delete(f.host.sessionId);
      else
        f.accounts.set("host", {
          active: cause === "generation",
          generation: "2",
        });
      f.store.maintain();
      expect(await f.api(f.guest).list()).toEqual([]);
      expect(() => f.store.media(f.guest, task.sharedTaskId)).toThrow();
      f.accounts.set("host", { active: true, generation: "3" });
      f.actor("host");
      f.reopen();
      expect((await f.api(f.host).get(task.sharedTaskId)).status).toBe(
        "closed",
      );
    },
  );
  it("Given 访客停用恢复，Then 旧权限和旧邀请不随新登录恢复", async () => {
    const f = fixture(),
      task = await joined(f);
    f.accounts.set("guest", { active: false, generation: "2" });
    f.store.maintain();
    f.accounts.set("guest", { active: true, generation: "3" });
    f.actor("guest");
    f.reopen();
    expect(await f.api(f.guest).list()).toEqual([]);
    await expect(f.api(f.guest).join(task.invitation, "访客")).rejects.toThrow(
      "NOT_FOUND",
    );
  });
  it("Given 单任务已满两名访客，Then 第三名被拒且离线不释放名额", async () => {
    const f = fixture(),
      task = await joined(f);
    await f.api(f.outsider).join(task.invitation, "另一人");
    f.sessions.delete(f.guest.sessionId);
    f.store.maintain();
    await expect(
      f.api(f.actor("third")).join(task.invitation, "第三人"),
    ).rejects.toThrow("SHARED_TASK_GUEST_LIMIT");
  });
  it("Given 五个发起任务，Then 多设备共享发起限额且重试不重复占位", async () => {
    const f = fixture();
    for (let i = 0; i < 5; i++)
      await f.api(f.host).create("session" + i, "任务");
    expect((await f.api(f.host).list()).length).toBe(5);
    await f.api(f.host).create("session0", "重复");
    await expect(
      f.api(f.actor("host", "another")).create("six", "超限"),
    ).rejects.toThrow("SHARED_TASK_HOST_LIMIT");
  });
  it("Given 五个加入任务，Then 独立加入配额跨房主生效且不占发起配额", async () => {
    const f = fixture();
    for (let i = 0; i < 6; i++) {
      const host = f.actor("host" + i),
        api = f.api(host),
        task = await api.create("session", "任务"),
        invitation = await api.invite(task.sharedTaskId);
      const join = f.api(f.guest).join(invitation.invitation, "访客");
      if (i < 5) await join;
      else await expect(join).rejects.toThrow("SHARED_TASK_JOIN_LIMIT");
    }
    await expect(
      f.api(f.guest).create("own", "自己发起"),
    ).resolves.toHaveProperty("sharedTaskId");
  });
  it("Given 第65台访客设备，Then 明确拒绝，既有设备可继续", async () => {
    const f = fixture(),
      task = await joined(f);
    for (let i = 1; i < 64; i++)
      await f.api(f.actor("guest", "d" + i)).join(task.invitation, "访客");
    await expect(
      f.api(f.actor("guest", "d64")).join(task.invitation, "访客"),
    ).rejects.toThrow("RATE_LIMITED");
    await expect(f.api(f.guest).get(task.sharedTaskId)).resolves.toHaveProperty(
      "status",
      "active",
    );
  });
  it("Given 访客或同owner不同物理设备伪造scope，Then 不授予host/跨任务路由", async () => {
    const f = fixture(),
      task = await joined(f);
    const frame = {
      v: 1,
      kind: "invoke" as const,
      dst: f.host.deviceId,
      sharedTask: {
        sharedTaskId: task.sharedTaskId,
        target: { role: "host" as const },
        source: { role: "host" as const },
      },
      payload: {},
    };
    const route = f.store.route(f.guest, frame);
    expect(route?.destination.ownerId).toBe("host");
    expect(route?.scope.source).toEqual({
      role: "guest",
      memberId: task.member.memberId,
    });
    expect(f.store.route(f.outsider, frame)).toBeNull();
    expect(f.store.route(f.actor("guest", "unregistered"), frame)).toBeNull();
    expect(
      f.store.route(f.guest, {
        ...frame,
        kind: "push",
        payload: { topic: "evil" },
      }),
    ).toBeNull();
    expect(
      f.store.route(f.guest, {
        ...frame,
        sharedTask: { ...frame.sharedTask, sharedTaskId: "other" },
      }),
    ).toBeNull();
    const reply = {
      ...frame,
      kind: "invoke-result" as const,
      dst: f.guest.deviceId,
      sharedTask: {
        sharedTaskId: task.sharedTaskId,
        target: { role: "guest" as const, memberId: task.member.memberId },
      },
    };
    expect(f.store.route(f.host, reply)?.scope.source).toEqual({
      role: "host",
    });
    expect(f.store.route(f.actor("host", "other-host"), reply)).toBeNull();
    await f.api(f.host).remove(task.sharedTaskId, task.member.memberId);
    expect(f.store.route(f.guest, frame)).toBeNull();
    expect(f.store.route(f.host, reply)).toBeNull();
  });
  it("Given 区域不符、过期或注销，Then HTTP写入和媒体授权均拒绝", async () => {
    const f = fixture(),
      task = await joined(f),
      foreign = f.actor("guest", "cn-device", "cn");
    await expect(f.api(foreign).get(task.sharedTaskId)).rejects.toThrow(
      "NOT_FOUND",
    );
    await expect(
      f.api({ ...f.guest, expiresAt: 0 }).create("bad", "过期"),
    ).rejects.toThrow("PERMISSION_DENIED");
    f.sessions.delete(f.guest.sessionId);
    expect(() => f.store.media(f.guest, task.sharedTaskId)).toThrow(
      "PERMISSION_DENIED",
    );
  });
  it("Given 设备删除，Then host关闭、guest只注销被删设备且权限代次变化", async () => {
    const f = fixture(),
      task = await joined(f),
      second = f.actor("guest", "second");
    await f.api(second).join(task.invitation, "访客");
    const before = f.store.media(second, task.sharedTaskId);
    f.store.removeDevice(f.guest, f.guest.deviceId);
    expect(f.store.media(second, task.sharedTaskId).generation).not.toBe(
      before.generation,
    );
    expect(() => f.store.media(f.guest, task.sharedTaskId)).toThrow(
      "PERMISSION_DENIED",
    );
    f.store.removeDevice(f.host, f.host.deviceId);
    expect((await f.api(f.host).get(task.sharedTaskId)).status).toBe("closed");
  });
  it("Given 保存失败或锁失效，Then 不返回成功、不复用未持久化权限", async () => {
    const f = fixture();
    f.unlock();
    await expect(f.api(f.host).create("bad", "任务")).rejects.toThrow();
    expect(f.store.ready()).toBe(false);
  });
  it("Given 写入目标损坏，Then 不成功提交且当前实例永久失败关闭", async () => {
    const f = fixture();
    await joined(f);
    const file = path.join(f.directory, "shared-tasks.json");
    rmSync(file);
    mkdirSync(file);
    await expect(f.api(f.host).create("another", "写入失败")).rejects.toThrow(
      "SERVICE_UNAVAILABLE",
    );
    expect(f.store.ready()).toBe(false);
  });
  it("Given 旧快照有三名访客，Then 保留旧成员并拒绝第四名新增", async () => {
    const f = fixture(),
      task = await joined(f);
    f.actor("old-two");
    f.actor("old-three");
    const file = path.join(f.directory, "shared-tasks.json");
    const state = JSON.parse(readFileSync(file, "utf8")) as TaskState;
    const row = state.tasks[0],
      guest = row.guests[0];
    for (const ownerId of ["old-two", "old-three"])
      row.guests.push({
        ...guest,
        ownerId,
        accountId: "membership-" + ownerId,
        memberId: ownerId,
        deviceIds: [ownerId + "-device"],
      });
    writeFileSync(file, JSON.stringify(state));
    f.reopen();
    expect((await f.api(f.host).get(task.sharedTaskId)).guests).toHaveLength(3);
    await expect(
      f.api(f.outsider).join(task.invitation, "第四人"),
    ).rejects.toThrow("SHARED_TASK_GUEST_LIMIT");
    row.guests.push({
      ...guest, ownerId: "four", accountId: "membership-four", memberId: "four", deviceIds: ["four-device"],
    });
    writeFileSync(file, JSON.stringify(state));
    expect(() => f.reopen()).toThrow("存储损坏");
  });
  it("Given 磁盘损坏，Then 重启拒绝而不重置权限库", async () => {
    const f = fixture();
    await joined(f);
    const file = path.join(f.directory, "shared-tasks.json");
    expect(readFileSync(file, "utf8")).not.toMatch(/"invitation"/);
    writeFileSync(file, '{"version":999,"tasks":[]}');
    expect(() => f.reopen()).toThrow("存储损坏");
  });
  it("来源损坏时拒绝重载，不把损坏的来源当成旧快照", async () => {
    const f = fixture();
    await joined(f);
    const file = path.join(f.directory, "shared-tasks.json");
    const state = JSON.parse(readFileSync(file, "utf8")) as TaskState;
    state.tasks[0].sessionSource = "desktop\u007f";
    const bytes = JSON.stringify(state);
    writeFileSync(file, bytes);
    expect(() => f.reopen()).toThrow("INVALID_PARAMS");
    expect(readFileSync(file, "utf8")).toEqual(bytes);
  });
});

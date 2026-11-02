import { describe, expect, it } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { sharingFixture, next } from "./provider-sharing-fixture.ts";
import { DIRECT_LINK_SIGNAL } from "../../packages/device-link/src/directNegotiation.ts";
import { PROVIDER_SHARE_DIRECT_SIGNAL_CAPABILITY } from "../../packages/device-link-protocol/src/index.ts";

const endpoint = "/api/device-link/provider-shares/delegations";
async function prepared(direct = true) {
  const f = await sharingFixture(direct);
  const invitation = await f.link(),
    request = await f.apply(invitation.invitation);
  const member = await f.api(f.host).approve(request.requestId);
  const o = await f.connect(f.host),
    g = await f.connect(f.guest),
    m = await f.connect(f.sibling);
  const frame = {
    v: 1,
    kind: "link-open",
    id: "enrol",
    dst: f.host.deviceId,
    providerShare: { shareId: member.shareId, target: { role: "host" } },
    payload: {},
  };
  g.ws.send(JSON.stringify(frame));
  await next(o.ws, o.messages, "link-open");
  const input = {
    ...member,
    guestDeviceId: f.guest.deviceId,
    executorDeviceId: f.sibling.deviceId,
  };
  const grant = async () => {
    const result = await f.raw(f.host, endpoint, input);
    expect(result.status).toBe(200);
    return (await result.json()) as { generation: string; expiresAt: number };
  };
  const check = async () =>
    (await f.raw(f.sibling, endpoint + "/check", input)).json();
  const denied = async () => {
    g.ws.send(
      JSON.stringify({ ...frame, id: "denied", dst: f.sibling.deviceId }),
    );
    expect((await next(g.ws, g.messages, "relay-error")).payload).toMatchObject(
      { code: "DEVICE_OFFLINE" },
    );
  };
  return {
    ...f,
    o,
    g,
    m,
    input,
    frame,
    grant,
    check,
    denied,
    invitation,
    request,
  };
}
const signal = {
  channel: DIRECT_LINK_SIGNAL,
  payload: {
    action: "offer",
    id: "rtc-1",
    stream: "g",
    targetStream: "m",
    sdp: "v=0\r\n",
  },
};

describe("供应商委派 / 权威O-G-M链", () => {
  it("Given 已批准并登记G/O/M，When O签发，Then M真实核权且G/M中继不经过O", async () => {
    const f = await prepared(),
      lease = await f.grant();
    expect(await f.check()).toMatchObject({
      active: true,
      ownerDeviceId: f.host.deviceId,
      generation: lease.generation,
    });
    f.g.ws.send(
      JSON.stringify({
        ...f.frame,
        id: "direct-link",
        dst: f.sibling.deviceId,
      }),
    );
    expect(
      (await next(f.m.ws, f.m.messages, "link-open")).providerShare,
    ).toMatchObject({ source: { role: "guest", memberId: f.input.memberId } });
    for (const kind of ["link-accept", "invoke-result", "push"]) {
      f.m.ws.send(
        JSON.stringify({
          ...f.frame,
          kind,
          id: kind,
          dst: f.guest.deviceId,
          providerShare: {
            shareId: f.input.shareId,
            target: { role: "guest", memberId: f.input.memberId },
            source: { role: "guest", memberId: "spoof" },
          },
        }),
      );
      expect(
        (await next(f.g.ws, f.g.messages, kind)).providerShare,
      ).toMatchObject({ source: { role: "host" } });
    }
    expect(
      f.o.messages.some((value) =>
        ["direct-link", "invoke-result", "push"].includes(
          (value as { id: string }).id,
        ),
      ),
    ).toBe(false);
    await f.raw(f.host, endpoint + "/revoke", {
      ...f.input,
      generation: lease.generation,
    });
    await f.denied();
  });
  it("Given 真实授权scope，Then G/O与G/M双向信令保留id且由服务器覆写来源", async () => {
    const f = await prepared();
    await f.grant();
    for (const peer of [
      { actor: f.host, socket: f.o },
      { actor: f.sibling, socket: f.m },
    ]) {
      f.g.ws.send(
        JSON.stringify({
          ...f.frame,
          kind: "push",
          id: "signal",
          dst: peer.actor.deviceId,
          payload: signal,
        }),
      );
      expect(
        await next(peer.socket.ws, peer.socket.messages, "push"),
      ).toMatchObject({
        id: "signal",
        payload: signal,
        providerShare: {
          source: { role: "guest", memberId: f.input.memberId },
        },
      });
      peer.socket.ws.send(
        JSON.stringify({
          ...f.frame,
          kind: "push",
          id: "answer",
          dst: f.guest.deviceId,
          payload: {
            ...signal,
            payload: { ...signal.payload, action: "answer" },
          },
          providerShare: {
            shareId: f.input.shareId,
            target: { role: "guest", memberId: f.input.memberId },
          },
        }),
      );
      expect(await next(f.g.ws, f.g.messages, "push")).toMatchObject({
        id: "answer",
        providerShare: { source: { role: "host" } },
      });
    }
  });
  it.each(["malformed", "oversize", "arbitrary", "wrong-kind"])(
    "Given %s信令，Then 不扩展G的可执行方向",
    async (mode) => {
      const f = await prepared();
      await f.grant();
      const payload =
        mode === "arbitrary"
          ? { channel: "execute:anything", payload: {} }
          : {
              ...signal,
              payload: {
                ...signal.payload,
                sdp: mode === "oversize" ? "a".repeat(128 * 1024 + 1) : "",
              },
            };
      f.g.ws.send(
        JSON.stringify({
          ...f.frame,
          kind: mode === "wrong-kind" ? "invoke-result" : "push",
          id: "bad-signal",
          dst: f.sibling.deviceId,
          payload,
        }),
      );
      expect(await next(f.g.ws, f.g.messages, "relay-error")).toMatchObject({
        id: "bad-signal",
        payload: { code: "DEVICE_OFFLINE" },
      });
      expect(
        f.m.messages.some(
          (value) => (value as { id?: string }).id === "bad-signal",
        ),
      ).toBe(false);
    },
  );
  it("Given 未配置direct，Then 不声明直接信令能力且拒绝信令和委派", async () => {
    const f = await prepared(false);
    expect((await f.raw(f.host, endpoint, f.input)).status).toBe(404);
    f.g.ws.send(JSON.stringify({ ...f.frame, kind: "push", payload: signal }));
    await next(f.g.ws, f.g.messages, "relay-error");
    const another = await f.connect(f.actor("owner", "capability"));
    // 新连接已消费hello-ack；用原始客户端观察初始化结果的fixture记录。
    expect(another.hello.payload).not.toMatchObject({
      capabilities: expect.arrayContaining([
        PROVIDER_SHARE_DIRECT_SIGNAL_CAPABILITY,
      ]),
    });
  });
  it("Given direct已接权威来源，Then 只声明服务器信令能力，端点hello无需自报direct-link", async () => {
    const f = await prepared();
    expect(f.m.hello.payload).toMatchObject({
      capabilities: expect.arrayContaining([
        PROVIDER_SHARE_DIRECT_SIGNAL_CAPABILITY,
      ]),
    });
    await f.grant();
  });
  it.each(["no-device", "no-enrolment", "other-owner", "other-host"])(
    "Given %s，Then 不能越过权威成员和设备来源签发",
    async (mode) => {
      const f = await prepared();
      const input = { ...f.input };
      if (mode === "no-device") input.executorDeviceId = "missing";
      if (mode === "no-enrolment") {
        input.guestDeviceId = "new-guest";
        await f.connect(f.actor("guest", "new-guest"));
      }
      if (mode === "other-owner") {
        input.executorDeviceId = "foreign";
        await f.connect(f.actor("outsider", "foreign"));
      }
      const result = await f.raw(
        mode === "other-host" ? f.sibling : f.host,
        endpoint,
        input,
      );
      expect(result.status).toBe(mode === "other-host" ? 403 : 404);
    },
  );
  it.each(["host", "guest", "sibling"] as const)(
    "Given %s的session撤销，Then 旧许可立即无效",
    async (role) => {
      const f = await prepared();
      await f.grant();
      f.sessions.delete(f[role].sessionId);
      if (role === "sibling")
        expect(
          (await f.raw(f.sibling, endpoint + "/check", f.input)).status,
        ).toBe(401);
      else expect(await f.check()).toEqual({ active: false });
    },
  );
  it.each(["host", "guest", "sibling"] as const)(
    "Given %s同物理设备新登录，Then 新session不能继承旧许可",
    async (role) => {
      const f = await prepared();
      await f.grant();
      const old = f[role],
        fresh = f.actor(old.ownerId, old.deviceId, ":new-login");
      await f.connect(fresh);
      expect(
        await (
          await f.raw(
            role === "sibling" ? fresh : f.sibling,
            endpoint + "/check",
            f.input,
          )
        ).json(),
      ).toEqual({ active: false });
    },
  );
  it("Given 同session重连，Then 许可保留；远控关闭再恢复即使未查旧许可也不能复活", async () => {
    const f = await prepared();
    await f.grant();
    const m = await f.connect(f.sibling);
    expect(await f.check()).toMatchObject({ active: true });
    for (const remoteControlEnabled of [false, true]) {
      m.ws.send(
        JSON.stringify({
          v: 1,
          kind: "presence-set",
          payload: { remoteControlEnabled },
        }),
      );
      await next(m.ws, m.messages, "presence-changed");
    }
    expect(await f.check()).toEqual({ active: false });
  });
  it("Given 同G/M对续签，Then 旧撤销不影响新generation，30分钟后失效且可重新签发", async () => {
    const f = await prepared(),
      first = await f.grant(),
      second = await f.grant();
    expect(first.generation).not.toBe(second.generation);
    await f.raw(f.host, endpoint + "/revoke", {
      ...f.input,
      generation: first.generation,
    });
    expect(await f.check()).toMatchObject({ generation: second.generation });
    f.clock(30 * 60_000 + 1);
    expect(await f.check()).toEqual({ active: false });
    await f.grant();
  });
  it("Given O离线但会话仍有效，Then G/M许可继续；成员暂停恢复则必须重授", async () => {
    const f = await prepared();
    await f.grant();
    f.o.ws.close();
    expect(await f.check()).toMatchObject({ active: true });
    for (const action of ["pause", "resume"] as const)
      await f.api(f.host).setMember(f.input.memberId, action);
    expect(await f.check()).toEqual({ active: false });
    await f.grant();
  });
  it.each(["owner", "guest"])(
    "Given %s停用→恢复期间无读取，Then 重启后旧邀请/成员/委派不复活且新审批可用",
    async (ownerId) => {
      const f = await prepared();
      await f.grant();
      const unused = await f.link();
      f.changeStatus(ownerId, false);
      f.changeStatus(ownerId, true);
      expect(await f.check()).toEqual({ active: false });
      await f.restart();
      expect(await f.api(f.guest).listReceived()).toEqual([]);
      if (ownerId === "owner")
        await expect(
          f.api(f.outsider).preview(unused.invitation),
        ).rejects.toThrow("NOT_FOUND");
      else
        await expect(
          f.api(f.host).setMember(f.input.memberId, "resume"),
        ).rejects.toThrow("CONFLICT");
      const renewed = await f.link(),
        pending = await f.apply(renewed.invitation);
      await f.api(f.host).approve(pending.requestId);
      expect(await f.api(f.guest).listReceived()).toHaveLength(1);
    },
  );
  it("Given 普通session结束，Then 新登录仍保留持久成员关系，不把token到期当owner撤销", async () => {
    const f = await prepared();
    f.sessions.delete(f.guest.sessionId);
    const renewed = f.actor("guest", f.guest.deviceId, ":new");
    expect(await f.api(renewed).listReceived()).toHaveLength(1);
  });
  it("Given 申请人停用恢复，Then 尚未审批的旧申请不能使用新session批准", async () => {
    const f = await sharingFixture(true),
      invitation = await f.link(),
      request = await f.apply(invitation.invitation);
    f.changeStatus("guest", false);
    f.changeStatus("guest", true);
    await expect(f.api(f.host).approve(request.requestId)).rejects.toThrow(
      "NOT_FOUND",
    );
  });
  it("Given 设备移除后重登，Then 旧许可不恢复；服务重启也不恢复内存许可", async () => {
    const f = await prepared();
    await f.grant();
    expect(
      (
        await f.raw(
          f.host,
          "/api/device-link/devices/" + f.sibling.deviceId,
          undefined,
          "DELETE",
        )
      ).status,
    ).toBe(200);
    const fresh = f.actor("owner", "sibling", ":renewed");
    await f.connect(fresh);
    expect(
      await (await f.raw(fresh, endpoint + "/check", f.input)).json(),
    ).toEqual({ active: false });
    await f.grant();
    await f.restart();
    expect(
      await (await f.raw(fresh, endpoint + "/check", f.input)).json(),
    ).toEqual({ active: false });
  });
  it("Given M回查等待期间成员暂停恢复，Then 迟到结果不能投递旧代次帧", async () => {
    const f = await prepared();
    await f.grant();
    const original = f.options.authenticate;
    let release!: () => void, entered!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reached = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let once = true;
    f.options.authenticate = async (token) => {
      const result = await original(token);
      if (once && token === f.sibling.sessionId) {
        once = false;
        entered();
        await blocked;
      }
      return result;
    };
    const denied = f.denied();
    await reached;
    for (const action of ["pause", "resume"] as const)
      await f.api(f.host).setMember(f.input.memberId, action);
    release();
    await denied;
    expect(
      f.m.messages.some((value) => (value as { id?: string }).id === "denied"),
    ).toBe(false);
  });
  it.each(["owner", "guest"])(
    "Given %s当前停用，Then 另一方也读不到成员或邀请",
    async (ownerId) => {
      const f = await prepared();
      const unused = await f.link();
      f.changeStatus(ownerId, false);
      if (ownerId === "owner") {
        expect(await f.api(f.guest).listReceived()).toEqual([]);
        await expect(
          f.api(f.outsider).preview(unused.invitation),
        ).rejects.toThrow("NOT_FOUND");
      } else expect((await f.api(f.host).listOwned())[0]?.members).toEqual([]);
    },
  );
  it.each(["missing", "throws", "promise"])(
    "Given 账户状态hook %s，Then 不因未知状态开放分享",
    async (mode) => {
      const f = await prepared();
      await f.grant();
      const original = f.options.providerSharing.readAccountStatus;
      f.options.providerSharing.readAccountStatus = (() => {
        if (mode === "throws") throw Error("unavailable");
        return mode === "promise" ? Promise.reject(Error("late")) : null;
      }) as typeof original;
      // Store保存函数，故重新构造服务后才替换接线。
      await f.restart();
      expect(
        (await f.raw(f.host, "/api/device-link/provider-shares")).status,
      ).toBe(404);
      expect((await f.raw(f.host, endpoint, f.input)).status).toBe(404);
    },
  );
  it("Given v1目录恢复，Then M必须重新认证登记；历史无账户代次的分享必须重新审批", async () => {
    const f = await prepared();
    const filename = path.join(f.directory, "devices.json");
    const saved = JSON.parse(await readFile(filename, "utf8"));
    saved.version = 1;
    await f.restart(); // 关闭连接可能刷新目录，随后覆盖并重新加载历史文件。
    await writeFile(filename, JSON.stringify(saved));
    await f.restart();
    expect((await f.raw(f.host, endpoint, f.input)).status).toBe(404);
    const shares = path.join(f.directory, "provider-shares.json"),
      old = JSON.parse(await readFile(shares, "utf8"));
    old.version = 1;
    await writeFile(shares, JSON.stringify(old));
    await f.restart();
    expect(await f.api(f.guest).listReceived()).toEqual([]);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { once } from "node:events";
import WebSocket from "ws";
import { CindyAuthClient } from "../../../packages/auth-client/src/index.ts";
import { createSharedTaskApi } from "../../../packages/device-link/src/sharedTaskApi.ts";
import type { Envelope } from "../../../packages/device-link-protocol/src/index.ts";
import { createCloudRuntime } from "../../runtime.ts";
import { readConfig } from "../../../apps/account-service/src/config.ts";
import { digest } from "../../../apps/account-service/src/sessions.ts";
import type { GatewayAdapter } from "../../../apps/account-service/src/contracts.ts";
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
async function fixture(enabled = true) {
  const directory = await mkdtemp(path.join(tmpdir(), "olume-task-account-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const webCallback = "https://m.olume.cn/auth/callback";
  const config = readConfig({
    OLUME_ACCOUNT_PUBLIC_URL: "http://127.0.0.1:8787",
    OLUME_ACCOUNT_WEB_CALLBACK_URL: webCallback,
    OLUME_ACCOUNT_DATA_DIR: directory,
    OLUME_ACCOUNT_REGION: "cn",
    OLUME_ACCOUNT_SIGNING_KEY: "11".repeat(32),
    OLUME_ACCOUNT_STORAGE_KEY: "22".repeat(32),
    OLUME_GATEWAY_URL: "https://synthetic.invalid",
    OLUME_GATEWAY_DEPLOYMENT_ID: "synthetic",
  });
  const unexpected = async (): Promise<never> => {
    throw Error("不得访问真实模型网关");
  };
  const gateway: GatewayAdapter = {
    async authenticateIdentity(username, password) {
      if (
        !["owner", "guest"].includes(username) ||
        password !== "SYNTHETIC_PASSWORD"
      )
        throw Error("合成账户拒绝");
      return {
        id: username === "owner" ? 1 : 2,
        username,
        displayName: username,
        cookie: "SYNTHETIC_COOKIE",
        apiKey: "SYNTHETIC_GATEWAY_KEY",
      };
    },
    login: unexpected,
    models: unexpected,
    usage: unexpected,
    infer: unexpected,
  };
  const runtime = await createCloudRuntime({
    config,
    gateway,
    sharedTasks: enabled,
    drainTimeoutMs: 50,
  });
  cleanup.push(() => runtime.close());
  runtime.server.listen(0, "127.0.0.1");
  await once(runtime.server, "listening");
  const address = runtime.server.address();
  if (!address || typeof address === "string") throw Error("端口无效");
  const base = "http://127.0.0.1:" + address.port;
  const http = (route: string, input?: RequestInit) =>
    fetch(base + route, { ...input, signal: AbortSignal.timeout(5000) });
  async function login(username: string, deviceId: string, clientType: "desktop" | "web" = "desktop") {
    const client = new CindyAuthClient({
      baseUrl: config.publicUrl,
      region: "cn",
      deviceId,
      clientType,
      fetch(target, init) {
        const url = new URL(target);
        return http(url.pathname + url.search, init);
      },
    });
    const verifier = "v".repeat(64),
      url = new URL(
        client.buildAuthorizeUrl({
          kind: "account",
          providerOrConnectionId: "olume",
          redirectUri: clientType === "web" ? webCallback : "http://127.0.0.1:49152/auth/callback",
          codeChallenge: digest(verifier),
          state: "synthetic",
        }),
      );
    const page = await http(url.pathname + url.search),
      html = await page.text();
    const authorization = /name="authorization" value="([^"]+)"/.exec(
        html,
      )![1]!,
      csrf = /name="csrf" value="([^"]+)"/.exec(html)![1]!;
    const submit = await http("/api/auth/account/submit", {
      method: "POST",
      redirect: "manual",
      headers: {
        Origin: config.publicUrl,
        Cookie: page.headers.get("set-cookie")!.split(";")[0]!,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        authorization,
        csrf,
        username,
        password: "SYNTHETIC_PASSWORD",
      }),
    });
    expect(submit.status).toBe(303);
    await submit.body?.cancel();
    const pair = await client.exchangeAuthorizationCode(
      new URL(submit.headers.get("location")!).searchParams.get("code")!,
      verifier,
    );
    if (!("accessToken" in pair)) throw Error("合成个人账户不应进入组织选择");
    return { ...pair, deviceId, client };
  }
  const api = (token: string) =>
    createSharedTaskApi({
      captureScope: () => ({ isCurrent: () => true }),
      request: async (route, input) => {
        const response = await http(route, {
          method: input.method,
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
          },
          ...(input.body === undefined
            ? {}
            : { body: JSON.stringify(input.body) }),
        });
        const body: unknown = await response.json();
        if (!response.ok) throw Error(JSON.stringify(body));
        return body;
      },
    });
  const connect = async (token: string) => {
    const ws = new WebSocket(
      base.replace("http:", "ws:") + "/api/device-link/ws",
      { headers: { Authorization: "Bearer " + token } },
    );
    const frames: Envelope[] = [];
    ws.on("message", (data) => frames.push(JSON.parse(data.toString())));
    await once(ws, "open");
    ws.send(
      JSON.stringify({
        v: 1,
        kind: "hello",
        payload: {
          deviceName: "合成桌面",
          platform: "darwin",
          appVersion: "test",
          remoteControlEnabled: false,
          busy: false,
          capabilities: ["shared-task-v2"],
        },
      }),
    );
    await vi.waitFor(() =>
      expect(frames.some((frame) => frame.kind === "hello-ack")).toBe(true),
    );
    return { ws, frames };
  };
  return { api, login, connect, http, directory };
}
describe("真实账户PKCE与共享任务独立接线", () => {
  it("web 会话可读取本人列表与详情，来宾仅读列表不会登记新设备", async () => {
    const f = await fixture();
    const host = await f.login("owner", "host-desktop");
    const guest = await f.login("guest", "guest-desktop");
    const ownerWeb = await f.login("owner", "owner-browser", "web");
    const guestWeb = await f.login("guest", "guest-browser", "web");
    await f.connect(host.accessToken);
    const api = f.api(host.accessToken);
    const { sharedTaskId } = await api.create("local-session", "网页只读");
    await f.api(guest.accessToken).join((await api.invite(sharedTaskId)).invitation, "来宾");
    const file = path.join(f.directory, "device-link/shared-task/shared-tasks.json");
    const before = await readFile(file);
    const web = f.api(ownerWeb.accessToken);
    expect(await web.list()).toMatchObject([{ sharedTaskId, ownerAccountId: ownerWeb.membership.id }]);
    expect(await web.get(sharedTaskId)).toMatchObject({
      ownerAccountId: ownerWeb.membership.id,
      guests: [{ accountId: guestWeb.membership.id, deviceIds: ["guest-desktop"] }],
    });
    const listed = await f.api(guestWeb.accessToken).list();
    expect(listed).toHaveLength(1);
    expect(listed.filter(task => task.ownerAccountId === guestWeb.membership.id)).toEqual([]);
    expect(await readFile(file)).toEqual(before);
    await ownerWeb.client.logout(ownerWeb.accessToken);
    await expect(web.list()).rejects.toThrow("UNAUTHORIZED");
    await expect(web.get(sharedTaskId)).rejects.toThrow("UNAUTHORIZED");
    expect((await api.get(sharedTaskId)).status).toBe("active");
  });

  it("Given 未初始化名片keyring，Then 显式共享任务仍可用且公开身份是membership", async () => {
    const f = await fixture(),
      host = await f.login("owner", "host-device"),
      guest = await f.login("guest", "guest-device");
    const connection = await f.connect(host.accessToken);
    expect(
      connection.frames.find((frame) => frame.kind === "hello-ack")?.payload,
    ).toMatchObject({ capabilities: ["shared-task-v2"] });
    const api = f.api(host.accessToken),
      task = await api.create("local-session", "共享任务"),
      invitation = await api.invite(task.sharedTaskId);
    const admitted = await f
      .api(guest.accessToken)
      .join(invitation.invitation, "访客");
    const detail = await api.get(task.sharedTaskId);
    expect(detail.ownerAccountId).toBe(host.membership.id);
    expect(detail.guests[0]?.accountId).toBe(guest.membership.id);
    await guest.client.logout(guest.accessToken);
    await expect(
      f.api(guest.accessToken).get(task.sharedTaskId),
    ).rejects.toThrow("UNAUTHORIZED");
    // 访客注销不释放成员名额；同账号新登录恢复仍有效的成员资格。
    const next = await f.login("guest", "guest-device");
    expect(
      (await f.api(next.accessToken).join(invitation.invitation, "访客"))
        .memberId,
    ).toBe(admitted.memberId);
    await host.client.logout(host.accessToken);
    expect(await f.api(next.accessToken).list()).toEqual([]);
    const owner = await f.login("owner", "host-device");
    expect((await f.api(owner.accessToken).get(task.sharedTaskId)).status).toBe(
      "closed",
    );
  });
  it("Given 根选项关闭，Then 不因登录或可用账户库自动开放新能力", async () => {
    const f = await fixture(false),
      host = await f.login("owner", "host-device"),
      connection = await f.connect(host.accessToken);
    expect(
      connection.frames.find((frame) => frame.kind === "hello-ack")?.payload,
    ).toMatchObject({ capabilities: [] });
    await expect(
      f.api(host.accessToken).create("session", "任务"),
    ).rejects.toThrow("NOT_SUPPORTED");
  });
});

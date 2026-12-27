// 按 services/device-link/service.test.ts 的 originalClient 装配桌面原协议客户端。
// 主机只挂载本轮需要的通道。两端均用本地合成登录，控制端身份取已认证帧的 src。
import WebSocket from "ws";
import { isIpcError } from "./src/shared/ipc-errors.ts";
import {
  DeviceLinkClient,
  REMOTE_INVOKE_ALLOWLIST,
  computeAllowlistHash,
  type InvokePayload,
} from "@cindy/device-link";
import { runDeviceLinkInvokeContext } from "./src/main/device-link/invoke-context.ts";
import {
  setRemoteBotSessionLookup,
  assertRemoteBotInvocationAllowed,
} from "./src/main/device-link/remoteBotSessionBoundary.ts";

async function withRelay(run: (link: LocalLink) => Promise<void>) {
  const server = await fixture(dataPath("cloud"));
  state.url = server.base;
  const sockets: WebSocket[] = [];
  const clients: DeviceLinkClient[] = [];
  const errors: unknown[] = [];
  const appVersion = "0.0.0-test";
  const offer = { controllerName: "合成电脑", protocolVersion: 1, appVersion };
  let dropReadAck = false;
  let dropped = false;
  async function attach(id: string) {
    const { accessToken } = await server.login("alice", id);
    if (id === nextDevice) {
      state.deviceId = id;
      state.token = accessToken;
    }
    const client = new DeviceLinkClient({
      getWsUrl: () => server.base.replace("http:", "ws:") + "/api/device-link/ws",
      getToken: async () => accessToken,
      getHello: () => ({
        deviceName: id,
        platform: "darwin",
        appVersion,
        busy: false,
        remoteControlEnabled: !oneWay || id !== firstDevice,
      }),
      createWebSocket: (url, headers) => {
        const socket = new WebSocket(url, { headers });
        sockets.push(socket);
        return socket;
      },
      timing: { requestTimeoutMs: 4000, transportRetryIntervalMs: 100 },
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    });
    clients.push(client);
    client.onFrame((frame) => {
      const { src, id: requestId } = frame;
      if (!src || !requestId) return;
      if (oneWay && id === firstDevice && (frame.kind === "link-open" || frame.kind === "invoke")) {
        errors.push(Error("单向交接不允许回连发送机"));
        return;
      }
      if (frame.kind === "link-open")
        client.sendLinkAccept(src, requestId, { appVersion, allowlistHash: computeAllowlistHash() });
      if (frame.kind !== "invoke") return;
      const { channel, args } = frame.payload as InvokePayload;
      const handle = async () => {
        expect(src).toBe(id === firstDevice ? nextDevice : firstDevice);
        expect(REMOTE_INVOKE_ALLOWLIST.has(channel)).toBe(true);
        if (id === firstDevice)
          expect([channel, (args[0] as { action: string }).action]).toEqual([
            DL_SESSION_HANDOFF_CHANNEL,
            "validate-task-action",
          ]);
        const captureAccess = (deviceId: string) => {
          const token = client.getInboundSessionToken(src);
          const check = () => {
            if (
              deviceId !== src ||
              !token ||
              client.getStatus() !== "online" ||
              client.getInboundSessionToken(src) !== token
            ) {
              throw Error("回执校验连接已改变");
            }
          };
          check();
          return check;
        };
        const context = { controllerDeviceId: src, channel, assertTaskActionAccess: captureAccess(src) };
        await assertRemoteBotInvocationAllowed(args, channel);
        if (id === firstDevice && mixedSender) {
          const result = await mixedSender.validate({ controllerDeviceId: src, captureAccess }, args[0]);
          client.sendInvokeResult(src, requestId, { ok: true, result });
          return;
        }
        const handler = state.handlers.get(channel);
        if (!handler) throw Error("未挂载 " + channel);
        const result = await runDeviceLinkInvokeContext(context, () =>
          handler({}, args[0], args[1]),
        );
        if (dropReadAck && channel === "maker:schedule:mark-run-read") {
          dropped = true;
          // 已读已提交。中断客户端和套接字，不向它回传成功。
          clients[0].stop();
          sockets[0].terminate();
          return;
        }
        client.sendInvokeResult(src, requestId, { ok: true, result });
      };
      void handle().catch((error) => {
        if (!isIpcError(error)) errors.push(error);
        client.sendInvokeResult(src, requestId, {
          ok: false,
          error: { code: "IPC_ERROR", message: isIpcError(error) ? error.message : "合成接收端失败" },
        });
      });
    });
    client.start();
    await vi.waitFor(() => expect(client.getStatus()).toBe("online"), { timeout: 4000 });
    return client;
  }
  setRemoteBotSessionLookup(async () => "ordinary");
  try {
    const a = await attach(firstDevice);
    const b = await attach(nextDevice);
    await a.openLink(nextDevice, offer);
    if (!oneWay) await b.openLink(firstDevice, offer);
    await run({
      a,
      b,
      dropNextReadAck() {
        dropReadAck = true;
      },
    });
    expect(dropped).toBe(dropReadAck);
  } finally {
    setRemoteBotSessionLookup(null);
    for (const client of clients) client.stop();
    for (const socket of sockets) socket.terminate();
    if (errors.length) throw errors[0];
  }
}
interface LocalLink {
  a: DeviceLinkClient;
  b: DeviceLinkClient;
  dropNextReadAck(): void;
}

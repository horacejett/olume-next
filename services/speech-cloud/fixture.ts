/** 合成测试专用：loopback、内存身份和假网关，不加载用户配置。 */
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { once } from "node:events";
import { WebSocket, WebSocketServer } from "ws";
import type { Duplex } from "node:stream";
import type { AddressInfo } from "node:net";
import { createSpeechCloud } from "./index.ts";
import type { SpeechAdmission } from "./admission.ts";
import type { CloudAuthenticate } from "../cloud-contract.ts";
import type { SpeechConfig, SpeechOptions } from "./config.ts";

export const provider = "litellm-qwen3-asr-flash-realtime";
export const sessionBody = {
  mode: "dictation",
  language: "zh-CN",
  client: "desktop",
  clientVersion: "0.1.121",
  asrProvider: provider,
  refinerProvider: "auto",
};
export const refineBody = {
  model: "ignored-client-model",
  stream: true,
  response_format: { type: "json_object" },
  messages: [
    { role: "system", content: "合成测试" },
    { role: "user", content: "合成转写" },
  ],
};
export interface SessionReply {
  sessionId: string;
  ticket: string;
  expiresAt: string;
  asr: { provider: string; websocketUrl: string };
  refiner: { enabled: boolean };
}
export async function fixture(
  overrides: Partial<SpeechConfig> = {},
  disabled = false,
  allProviders = false,
  admission?: SpeechAdmission,
  authorize?: SpeechOptions["authorize"],
) {
  const clock = { value: Date.now() };
  const revoked = new Set<string>();
  const gatewayCalls: Array<{
    headers: IncomingMessage["headers"];
    body: Record<string, unknown>;
  }> = [];
  const socketCalls: IncomingMessage["headers"][] = [];
  const behavior: {
    http?: (req: IncomingMessage, res: ServerResponse) => void;
    ws?: (socket: WebSocket) => void;
    authenticate?: CloudAuthenticate;
    authorize?: SpeechOptions["authorize"];
    beforeUpgrade?: () => Promise<void>;
    upgradeStatus?: number;
  } = {};
  const gateway = createServer(async (request, response) => {
    if (behavior.http) {
      behavior.http(request, response);
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    gatewayCalls.push({
      headers: request.headers,
      body: JSON.parse(Buffer.concat(chunks).toString()) as Record<
        string,
        unknown
      >,
    });
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      `data: ${JSON.stringify({ model: "synthetic-refiner", choices: [{ delta: { content: JSON.stringify({ text: "合成润色" }) } }], usage: { prompt_tokens: 3, completion_tokens: 2 } })}\n\ndata: [DONE]\n\n`,
    );
  });
  const gatewayWs = new WebSocketServer({ noServer: true });
  const gatewayUpgrades = new Set<Duplex>();
  gateway.on("upgrade", (request, socket, head) => {
    gatewayUpgrades.add(socket);
    socket.on("error", () => {});
    socket.once("close", () => gatewayUpgrades.delete(socket));
    void (async () => {
      await behavior.beforeUpgrade?.();
      if (socket.destroyed) return;
      if (behavior.upgradeStatus) {
        socket.end(
          `HTTP/1.1 ${behavior.upgradeStatus} Rejected\r\nLocation: /must-not-follow\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`,
        );
        return;
      }
      gatewayWs.handleUpgrade(request, socket, head, (ws) => {
        gatewayUpgrades.delete(socket);
        gatewayWs.emit("connection", ws, request);
      });
    })().catch(() => socket.destroy());
  });
  gatewayWs.on("connection", (socket, request) => {
    socket.on("error", () => {});
    socketCalls.push(request.headers);
    if (behavior.ws) behavior.ws(socket);
    else socket.on("message", (data, binary) => socket.send(data, { binary }));
  });
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  const gatewayOrigin = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
  let service: ReturnType<typeof createSpeechCloud>;
  const server = createServer((request, response) => {
    void service.handleHttp(request, response).then((handled) => {
      if (!handled) {
        response.writeHead(404);
        response.end();
      }
    });
  });
  server.on("upgrade", (request, socket, head) => {
    if (!service.handleUpgrade(request, socket, head)) socket.destroy();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config: SpeechConfig = {
    enabled: true,
    region: "cn",
    publicBaseUrl: origin,
    allowLoopback: true,
    asr: {
      [provider]: {
        url: gatewayOrigin.replace("http", "ws") + "/realtime",
        headers: { Authorization: "Bearer synthetic-gateway-only" },
      },
    },
    refiner: {
      url: gatewayOrigin + "/chat",
      headers: { Authorization: "Bearer synthetic-refiner-only" },
      model: "synthetic-refiner",
    },
    limits: {
      maxSessions: 50,
      maxSessionsPerAccount: 10,
      sessionsPerMinute: 20,
      ticketTtlMs: 10000,
      sessionTtlMs: 60000,
      maxAudioBytes: 1024 * 1024,
      maxFrameBytes: 65536,
      maxBufferedBytes: 65536,
      maxRefinesPerSession: 10,
      maxRefinerBytes: 65536,
      gatewayTimeoutMs: 1000,
      authCheckMs: 20,
    },
    ...overrides,
  };
  if (allProviders) {
    config.asr["litellm-gpt-realtime-whisper"] = config.asr[provider];
    config.asr["litellm-volcengine-sauc-asr"] = config.asr[provider];
  }
  service = createSpeechCloud({
    config: disabled ? undefined : config,
    admission,
    authorize: (principal) =>
      behavior.authorize
        ? behavior.authorize(principal)
        : (authorize?.(principal) ?? true),
    now: () => clock.value,
    authenticate: async (token) => {
      if (behavior.authenticate) return behavior.authenticate(token);
      if (
        revoked.has(token) ||
        ![
          "alice",
          "alice-refreshed",
          "bob",
          "alice-device2",
          "alice-session2",
          "global",
        ].includes(token)
      )
        throw Error("合成无效身份");
      return {
        ownerId: token === "bob" ? "bob" : "alice",
        sessionId: token === "alice-session2" ? "s2" : "s1",
        deviceId: token === "alice-device2" ? "d2" : "d1",
        region: token === "global" ? "global" : "cn",
        expiresAt: clock.value + 120000,
      };
    },
  });
  async function post(path: string, body: unknown, token = "alice") {
    return fetch(origin + path, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  }
  async function allocate(
    token = "alice",
    body: unknown = sessionBody,
  ): Promise<SessionReply> {
    const response = await post("/api/voice/sessions", body, token);
    if (!response.ok) throw Error(`分配失败 ${response.status}`);
    return (await response.json()) as SessionReply;
  }
  return {
    service,
    config,
    origin,
    gatewayOrigin,
    gatewayWs,
    post,
    allocate,
    revoked,
    clock,
    gatewayCalls,
    socketCalls,
    behavior,
    async close() {
      await service.close();
      for (const socket of gatewayUpgrades) socket.destroy();
      for (const socket of gatewayWs.clients) socket.terminate();
      gatewayWs.close();
      server.closeAllConnections();
      gateway.closeAllConnections();
      await Promise.all([
        new Promise<void>((resolve) => server.close(() => resolve())),
        new Promise<void>((resolve) => gateway.close(() => resolve())),
      ]);
    },
  };
}
export function connect(
  session: SessionReply,
  ticket = session.ticket,
  autoPong = true,
) {
  const socket = new WebSocket(session.asr.websocketUrl, {
    headers: { Authorization: `Bearer ${ticket}` },
    autoPong,
  });
  socket.on("error", () => {});
  return new Promise<WebSocket>((resolve, reject) => {
    socket.once("open", () => resolve(socket));
    socket.once("error", reject);
    socket.once("unexpected-response", (_request, response) => {
      response.resume();
      reject(Error(`HTTP ${response.statusCode}`));
      socket.terminate();
    });
  });
}

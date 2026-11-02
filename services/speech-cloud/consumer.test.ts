import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { fixture, provider } from "./fixture.ts";

interface Connection {
  websocketUrl: string;
  authorizationToken: string;
}
interface Context {
  createAsrConnection(provider: string): Promise<Connection>;
  createRefinerTarget(
    provider: string,
  ): Promise<{ url: string; authorization: string }>;
  warmRefiner(input: {
    system: string;
    user: unknown;
    promptCacheKey: string;
  }): Promise<void>;
}
interface Asr {
  start(): Promise<void>;
  stop(): Promise<void>;
  dispose(): Promise<void>;
  recover(): Promise<void>;
  appendAudio(buffer: ArrayBuffer): void;
  onEvent(callback: (event: { type: string; text?: string }) => void): void;
}
interface Consumers {
  configure(input: { origin: string; token: string }): void;
  CindyVoiceRunContext: new (language: string, refiner?: string) => Context;
  MobileCindyVoiceRunContext: new (
    get: () => Promise<string>,
    refresh: () => Promise<string>,
    api: <T>(path: string, options: Record<string, unknown>) => Promise<T>,
    language: string,
    refiner?: string,
  ) => Context;
  apiFetchRaw<T>(path: string, options: Record<string, unknown>): Promise<T>;
  RealtimeAsrWebSocketProvider: new (options: Record<string, unknown>) => Asr;
  VolcengineSaucAsrProvider: new (options: Record<string, unknown>) => Asr;
  LiteLlmTextModelClient: new (options: Record<string, unknown>) => {
    requestJson<T>(input: {
      model: string;
      system: string;
      user: unknown;
      schemaName: string;
    }): Promise<T>;
  };
  getLiteLlmRefinerHttpDispatcher(): { close(): Promise<void> };
}
let consumers: Consumers;
const active: Array<Awaited<ReturnType<typeof fixture>>> = [];
async function start() {
  const f = await fixture({}, false, true);
  active.push(f);
  consumers.configure({ origin: f.origin, token: "alice" });
  return f;
}
afterEach(async () => {
  await Promise.all(active.splice(0).map((f) => f.close()));
});

describe.skipIf(!process.env.OLUME_CLIENT_SOURCE)(
  "固定 v121 原消费者通过真实 HTTP/WS 访问合成服务",
  () => {
    beforeAll(async () => {
      consumers = (await import(
        pathToFileURL(path.resolve(".codex-audit/speech-consumer.mjs")).href
      )) as Consumers;
    });
    afterAll(async () => {
      await consumers?.getLiteLlmRefinerHttpDispatcher().close();
    });
    it.each(["qwen", "openai"])(
      "原桌面 %s WS 消费者完成申请、识别、恢复与停止",
      async (kind) => {
        const f = await start();
        f.behavior.ws = (socket) =>
          socket.on("message", (data) => {
            const event = JSON.parse(data.toString()) as { type: string };
            if (event.type === "session.update")
              socket.send(JSON.stringify({ type: "session.updated" }));
            if (event.type === "input_audio_buffer.append")
              socket.send(
                JSON.stringify({
                  type: "conversation.item.input_audio_transcription.completed",
                  item_id: "synthetic",
                  transcript: "合成语音",
                }),
              );
            if (event.type === "session.finish")
              socket.send(JSON.stringify({ type: "session.finished" }));
          });
        const context = new consumers.CindyVoiceRunContext("zh-CN", "auto");
        const id = kind === "qwen" ? provider : "litellm-gpt-realtime-whisper";
        const asr = new consumers.RealtimeAsrWebSocketProvider({
          accessTokenProvider: async () => null,
          connectionProvider: () => context.createAsrConnection(id),
          model:
            kind === "qwen"
              ? "qwen3-asr-flash-realtime"
              : "gpt-realtime-whisper",
          protocolProfile:
            kind === "qwen"
              ? "qwen-asr-server-vad"
              : "openai-transcription-manual",
          pcmSampleRate: kind === "qwen" ? 16000 : 24000,
        });
        const events: Array<{ type: string; text?: string }> = [];
        asr.onEvent((event) => events.push(event));
        try {
          await asr.start();
          asr.appendAudio(new Int16Array(16000).buffer);
          await expect
            .poll(() =>
              events.some((event) => event.text?.includes("合成语音")),
            )
            .toBe(true);
          await asr.recover();
          expect(f.socketCalls.length).toBe(2);
          if (kind === "openai")
            expect(f.socketCalls[0]["x-litellm-model"]).toBe(
              "gpt-realtime-whisper",
            );
        } finally {
          await asr.dispose();
        }
      },
    );
    it("原桌面 Volc 二进制消费者识别假网关压缩响应", async () => {
      const f = await start();
      f.behavior.ws = (socket) =>
        socket.on("message", (data) => {
          const frame = Buffer.from(data as Buffer);
          if (frame[1] >> 4 === 1) socket.send(packet({}));
          else
            socket.send(
              packet({
                result: {
                  text: "合成二进制",
                  utterances: [
                    {
                      text: "合成二进制",
                      start_time: 0,
                      end_time: 500,
                      definite: true,
                    },
                  ],
                },
              }),
            );
        });
      const context = new consumers.CindyVoiceRunContext("zh-CN", "auto");
      const asr = new consumers.VolcengineSaucAsrProvider({
        connectionProvider: () =>
          context.createAsrConnection("litellm-volcengine-sauc-asr"),
        resourceId: "volc.seedasr.sauc.duration",
      });
      const events: Array<{ type: string; text?: string }> = [];
      asr.onEvent((event) => events.push(event));
      try {
        await asr.start();
        asr.appendAudio(new Int16Array(16000).buffer);
        await expect
          .poll(() =>
            events.some((event) => event.text?.includes("合成二进制")),
          )
          .toBe(true);
      } finally {
        await asr.dispose();
      }
    });
    it.each(["desktop", "mobile"])(
      "原 %s 会话与原润色消费者解析响应和 usage",
      async (client) => {
        const f = await start();
        const context =
          client === "desktop"
            ? new consumers.CindyVoiceRunContext("zh-CN", "auto")
            : new consumers.MobileCindyVoiceRunContext(
                async () => "alice",
                async () => "alice",
                (route, options) =>
                  consumers.apiFetchRaw(route, { ...options, token: "alice" }),
                "zh-CN",
                "auto",
              );
        const connection = await context.createAsrConnection(provider);
        expect(connection.authorizationToken).not.toBe("alice");
        const usage: unknown[] = [];
        const refiner = new consumers.LiteLlmTextModelClient({
          requestTargetProvider: () => context.createRefinerTarget("auto"),
          onUsage: (value: unknown) => usage.push(value),
        });
        expect(
          await refiner.requestJson({
            model: "auto",
            system: "合成指令",
            user: { text: "合成原文" },
            schemaName: "synthetic",
          }),
        ).toEqual({ text: "合成润色" });
        expect(usage).toEqual([
          expect.objectContaining({
            promptTokens: 3,
            completionTokens: 2,
            servedModel: "synthetic-refiner",
          }),
        ]);
        await expect(
          context.warmRefiner({
            system: "合成",
            user: {},
            promptCacheKey: "test",
          }),
        ).rejects.toThrow();
        expect(f.gatewayCalls).toHaveLength(1);
      },
    );
    it("原手机 HTTP 错误保留账户限流码，不进入旧服务 400 降级", async () => {
      const f = await start();
      for (let i = 0; i < 10; i++) await f.allocate();
      const context = new consumers.MobileCindyVoiceRunContext(
        async () => "alice",
        async () => "alice",
        (route, options) =>
          consumers.apiFetchRaw(route, { ...options, token: "alice" }),
        "zh-CN",
        "auto",
      );
      await expect(context.createAsrConnection(provider)).rejects.toMatchObject(
        { code: "RATE_LIMITED", status: 429 },
      );
    });
  },
);
function packet(value: unknown) {
  const payload = gzipSync(Buffer.from(JSON.stringify(value)));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(payload.length);
  return Buffer.concat([Buffer.from([0x11, 0x90, 0x11, 0]), size, payload]);
}

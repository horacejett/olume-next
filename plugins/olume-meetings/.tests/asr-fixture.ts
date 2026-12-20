import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { vi } from "vitest";
import { fixture } from "./fixture";
import { createService } from "../node/service.cjs";
import { createPluginHost } from "../plugin-host.js";
import type { Transcript } from "../.types/contracts";

export const asrConfig = {
  endpoint: "https://asr.example.invalid/prefix/v1",
  model: "synthetic-asr",
  format: "verbose_json" as const,
  language: "zh",
};

// 走随包的音频分片、转写任务与回收流程，仅替换付费识别服务和本地媒体读取。
export async function asrFixture() {
  const f = await fixture();
  const asr: { body: Partial<Transcript> } = {
    body: {
      text: "合成转写结果",
      segments: [
        { startMs: 125, endMs: 875, text: "合成转写结果", speaker: "A" },
      ],
    },
  };
  const fetchImpl = vi.fn(async () => ({ segments: [], ...asr.body }));
  const worker = createService({ temp: f.root, recognize: fetchImpl });
  const owner = randomUUID();
  const host = createPluginHost(
    {
      library: f.host.library,
      send: f.host.send,
      node: {
        request: async ({
          method,
          params,
        }: {
          method: string;
          params: Record<string, unknown>;
        }) => ({
          ok: true,
          result: await worker.request(method, params, {
            asr_api_key: "fixture",
          }),
        }),
      },
    },
    async () => owner,
  );
  vi.stubGlobal("fetch", async (url: string) => {
    if (/^\/media\/[a-f0-9]{64}\.wav$/.test(url))
      return new Response(await f.readMedia(url.slice(7)));
    if (/^\/library\/meeting-audio\/[a-f0-9]{8}\/[a-f0-9]{56}\.wav$/.test(url))
      return new Response(await readFile(join(f.libraryRoot, url.slice(9))));
    throw new Error("无效的测试媒体路径");
  });
  return {
    ...f,
    host,
    asr,
    fetchImpl,
    close: async () => {
      vi.unstubAllGlobals();
      await worker.close();
      await f.close();
    },
  };
}

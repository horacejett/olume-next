import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { transform } from "esbuild";
import { describe, expect, it, test, vi } from "vitest";
import { harness, setup } from "./testHarness.ts";

const source = process.env.OLUME_V180_SOURCE;
type Disposition = "purge" | "keep_project";
interface Consumer {
  registerTests(api: {
    describe: typeof describe;
    expect: typeof expect;
    it: typeof it;
    vi: typeof vi;
  }): void;
  createChatServerClient(
    request: (
      route: string,
      method?: string,
      body?: unknown,
      actor?: string,
    ) => Promise<unknown>,
  ): {
    capabilities(): Promise<{
      companionHome: boolean;
      companionDeleteDisposition?: boolean;
    }>;
    actors(options?: {
      includeRetiredCompanions: boolean;
    }): Promise<Array<{ id: string; retired?: boolean }>>;
    deleteCompanion(id: string, disposition: Disposition): Promise<void>;
  };
}

// makecindy/cindy v0.1.180 @ 21acff9a35e687a93d02b7a228807e8199fbf7a2，Apache-2.0。
// 校验原始字节后提取身份、能力、名单和删除方法，避开无关的原生媒体依赖。
async function loadConsumer(root: string): Promise<Consumer> {
  if (!path.isAbsolute(root)) throw Error("OLUME_V180_SOURCE 必须是绝对路径");
  async function lines(file: string, blob: string) {
    const raw = await readFile(path.join(root, file));
    const hash = createHash("sha1")
      .update(`blob ${raw.length}\0`)
      .update(raw)
      .digest("hex");
    if (hash !== blob) throw Error(`上游文件不匹配：${file}`);
    const rows = raw.toString().split("\n");
    return (first: number, last?: number) =>
      rows.slice(first - 1, last).join("\n");
  }
  const [client, list, cases] = await Promise.all([
    lines(
      "apps/mobile/src/chat/chatServerClient.ts",
      "b9bb5d34ba7d76219cc9121c5bd162f99865bfe0",
    ),
    lines(
      "packages/maker-shared/src/chatConversationList.ts",
      "263a0fa9475e7335113d5284370f7210b795d779",
    ),
    lines(
      "apps/mobile/src/__tests__/chatServerClient.test.ts",
      "7cc1ac138480e93745fe8739397ba40f0ac62802",
    ),
  ]);
  const original = [
    list(1),
    client(196, 200),
    client(223, 240),
    client(918, 925),
    client(940, 941),
    client(1015, 1080),
    "return {",
    client(1373, 1398),
    client(1431, 1466),
    "}; }",
    "export function registerTests({ describe, expect, it, vi }) {",
    cases(12, 12),
    cases(2191, 2191),
    cases(2278, 2372),
    "}",
  ].join("\n");
  const { code } = await transform(original, {
    loader: "ts",
    format: "esm",
    target: "node22",
  });
  return import(
    `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
  );
}

const original = source ? await loadConsumer(source) : undefined;
original?.registerTests({ describe, expect, it, vi });

test.skipIf(!original).each([
  { mode: "支持处置字段", disposition: "keep_project" },
  { mode: "未声明能力", disposition: "purge" },
  { mode: "旧副本拒绝新字段", disposition: "keep_project" },
] as const)(
  "原移动端在 $mode 时跨设备删除并由原主力补读名单",
  async ({ mode, disposition }) => {
    const h = await harness();
    const { bot } = await setup(h);
    const patches: unknown[] = [];
    const remote = original!.createChatServerClient(
      async (route, method = "GET", body, actor) => {
        if (method === "PATCH") {
          expect(route).toBe(`/actors/${bot}`);
          patches.push(body);
          // 仅模拟滚动发布时旧副本拒绝新字段，降级写入仍走真实 HTTP。
          if (mode === "旧副本拒绝新字段" && patches.length === 1)
            throw Object.assign(Error("INVALID_INPUT"), {
              status: 400,
              code: "INVALID_INPUT",
            });
        }
        const { status, data } = await h.call(
          route,
          method,
          body,
          actor,
          "one:b",
        );
        if (status !== 200)
          throw Object.assign(Error(data.error.code), {
            status,
            ...data.error,
          });
        if (route === "/me" && mode === "未声明能力")
          return { ...data, capabilities: { companionHome: true } };
        return data;
      },
    );
    expect(await remote.capabilities()).toEqual({
      companionHome: true,
      ...(mode === "未声明能力" ? {} : { companionDeleteDisposition: true }),
    });
    await remote.deleteCompanion(bot, disposition);
    const legacy = { disabled: true, homeDeviceId: null };
    const modern = { ...legacy, deleteDisposition: disposition };
    const expected = [];
    if (mode !== "未声明能力") expected.push(modern);
    if (mode !== "支持处置字段") expected.push(legacy);
    expect(patches).toEqual(expected);
    expect((await h.call("/actors")).data).toContainEqual(
      expect.objectContaining({ id: bot, ...modern }),
    );

    // 处置冲突后，客户端必须保留原选择，且不能继续 PATCH。
    await expect(
      remote.deleteCompanion(
        bot,
        disposition === "purge" ? "keep_project" : "purge",
      ),
    ).rejects.toMatchObject({ status: 409, code: "REVISION_CONFLICT" });
    expect(patches).toEqual(expected);

    // 停用云同步仍保留主力。重连时不能将它投影成另一条删除记录。
    const local = await h.call("/actors", "POST", {
      kind: "bot",
      operationId: "offline-only",
      externalId: "local-only",
      name: "仅本地",
    });
    expect(local.status).toBe(200);
    const route = `/actors/${local.data.id}`;
    expect(
      (
        await h.call(route, "PATCH", {
          homeDeviceId: "a",
          expectedHomeDeviceId: null,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await h.call(route, "PATCH", {
          disabled: true,
          expectedHomeDeviceId: "a",
        })
      ).status,
    ).toBe(200);
    await h.close();
    const restored = await harness(h.root);
    const home = original!.createChatServerClient(
      async (route) => (await restored.call(route)).data,
    );
    expect((await home.actors()).some((row) => row.id === bot)).toBe(false);
    const roster = await home.actors({ includeRetiredCompanions: true });
    expect(roster).toContainEqual(
      expect.objectContaining({ id: bot, retired: true }),
    );
    expect(roster.some((row) => row.id === local.data.id)).toBe(false);
  },
);

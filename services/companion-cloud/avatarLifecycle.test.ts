import { expect, test } from "vitest";
import { harness, setup, cleanups } from "./testHarness.ts";
import type { ObjectOptions } from "./objects.ts";
import { execFileSync } from "node:child_process";
import { build } from "esbuild";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pinnedClient } from "./pinnedClient.ts";
import { get, type IncomingMessage } from "node:http";

const source = process.env.OLUME_CLIENT_SOURCE;
test.skipIf(!source)(
  "Given 固定 v121 原 publishActorProfile When 上传发布并重复 Then 原入口成功且 avatarSource 阻止重复上传",
  async () => {
    const baseline = "727afb1ad6902176e2ec55254154b900c489a998";
    const serverSource = execFileSync(
      "git",
      ["show", `${baseline}:apps/desktop/src/main/maker-ipc/chatServer.ts`],
      { cwd: source, encoding: "utf8" },
    );
    const start = serverSource.indexOf("  async function publishActorProfile(");
    const end = serverSource.indexOf("\n  /**", start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const originalFunction = serverSource.slice(start, end);
    await mkdir(path.join(process.cwd(), ".codex-audit"), { recursive: true });
    const temporary = await mkdtemp(
      path.join(process.cwd(), ".codex-audit/avatar-publisher-"),
    );
    cleanups.push(() => rm(temporary, { recursive: true, force: true }));
    const bundle = await build({
      stdin: {
        contents: `
      import { createHash } from 'node:crypto';
      import { uploadPublicAsset } from ${JSON.stringify(path.join(source!, "apps/desktop/src/main/ossPublicUpload.ts"))};
      export function publisher(deps) {
        const { api, readMedia, net, getClientEndpoint, getAccessToken } = deps;
        const companionHome=true, selfDeviceId='a';
        const companion={isShadowed:()=>false,installConfirmed:()=>true};
        const current=()=>true;
        ${originalFunction}
        return publishActorProfile;
      }
    `,
        loader: "ts",
        resolveDir: source,
      },
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      plugins: [pinnedClient(source!, baseline)],
    });
    const filename = path.join(temporary, "publisher.mjs");
    await writeFile(filename, bundle.outputFiles![0]!.text);
    const h = await harness(undefined, { objects: options });
    const { bot } = await setup(h);
    let uploads = 0;
    const module = (await import(filename)) as {
      publisher(deps: {
        api: (route: string, method: string, body: unknown) => Promise<unknown>;
        readMedia: () => Promise<{ buffer: Buffer; mimeType: string }>;
        net: { fetch: typeof fetch };
        getClientEndpoint: () => string;
        getAccessToken: () => string;
      }): (
        profile: { id: string; avatar: string; displayName: string },
        actor: {
          id: string;
          homeDeviceId: string;
          name: string;
          avatar: string | null;
          avatarSource: string | null;
        },
      ) => Promise<void>;
    };
    const publishOriginal = module.publisher({
      api: async (route, method, body) => {
        const response = await h.call(route, method, body);
        expect(response.status).toBe(200);
        return response.data;
      },
      readMedia: async () => ({ buffer: png, mimeType: "image/png" }),
      net: {
        fetch: async (input, init) => {
          if (init?.method === "PUT") uploads++;
          return transfer(h, String(input), init);
        },
      },
      getClientEndpoint: () => options.publicBaseUrl,
      getAccessToken: () => "one:a",
    });
    const actor = {
      id: bot,
      homeDeviceId: "a",
      name: "旧名字",
      avatar: null,
      avatarSource: null,
    };
    const profile = {
      id: "local-bot",
      avatar: `cindy-media://blobs/${"a".repeat(64)}.png`,
      displayName: "真实发布函数",
    };
    await publishOriginal(profile, actor);
    await publishOriginal(profile, actor);
    expect(uploads).toBe(1);
    const actors = (await h.call("/actors")).data as unknown as Array<
      typeof actor
    >;
    const saved = actors.find((item) => item.id === bot)!;
    expect(saved).toMatchObject({
      name: "真实发布函数",
      avatar: expect.stringMatching(
        /^https:\/\/objects.test\/public\/avatars\//,
      ),
      avatarSource: expect.stringMatching(/^[a-f\d]{64}$/),
    });
    await publishOriginal(profile, saved);
    expect(uploads).toBe(1);
  },
);

const options: ObjectOptions = {
  publicBaseUrl: "https://objects.test",
  orphanLifetimeMs: 2000,
  avatarRetention: "companion-only",
};
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8N8AAAAASUVORK5CYII=",
  "base64",
);
type Harness = Awaited<ReturnType<typeof harness>>;

function transfer(h: Harness, url: string, init?: RequestInit) {
  const target = new URL(url);
  return fetch(h.url + target.pathname + target.search, init);
}
async function upload(h: Harness, bytes = png) {
  const response = await fetch(h.url + "/api/oss/presign-put", {
    method: "POST",
    headers: {
      Authorization: "Bearer one:a",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      scene: "avatar",
      contentType: "image/png",
      size: bytes.length,
    }),
  });
  expect(response.status).toBe(200);
  const uploaded = (await response.json()) as {
    putUrl: string;
    publicUrl: string;
    headers: Record<string, string>;
  };
  expect(
    (
      await transfer(h, uploaded.putUrl, {
        method: "PUT",
        headers: uploaded.headers,
        body: bytes,
      })
    ).status,
  ).toBe(200);
  return uploaded.publicUrl;
}
async function publish(
  h: Harness,
  bot: string,
  avatar: string | null,
  token = "one:a",
) {
  return h.call(
    `/actors/${bot}/profile`,
    "POST",
    {
      name: "合成伙伴",
      avatar,
      avatarSource: avatar ? "a".repeat(64) : null,
    },
    undefined,
    token,
  );
}
async function readable(h: Harness, url: string) {
  const response = await transfer(h, url, { method: "HEAD" });
  await response.arrayBuffer();
  return response.status;
}

test("Given 默认及旧公开头像 When 启用新回收策略并重启 Then 仍保留未知外部引用", async () => {
  const h = await harness(undefined, {
    objects: { ...options, avatarRetention: undefined },
  });
  const url = await upload(h);
  h.advance(10000);
  h.service.collectObjects();
  expect(await readable(h, url)).toBe(200);
  await h.close();
  const again = await harness(h.root, { objects: options });
  again.service.collectObjects();
  again.advance(20000);
  again.service.collectObjects();
  expect(await readable(again, url)).toBe(200);
});

test("Given 明确限伙伴的新头像 When 无引用宽限期跨重启到期 Then 回收字节并释放配额", async () => {
  const h = await harness(undefined, {
    objects: { ...options, ownerBytes: png.length },
  });
  const url = await upload(h);
  h.service.collectObjects();
  await h.close();
  const again = await harness(h.root, {
    objects: { ...options, ownerBytes: png.length },
  });
  again.advance(3000);
  again.service.collectObjects();
  expect(await readable(again, url)).toBe(404);
  const replacement = await upload(again);
  expect(await readable(again, replacement)).toBe(200);
});

test("Given 两个伙伴共享头像 When 替换、重绑定及清除最后引用 Then 从最后解除引用后重新计时", async () => {
  const h = await harness(undefined, { objects: options });
  const { bot } = await setup(h);
  const second = (
    await h.call("/actors", "POST", {
      operationId: "second",
      kind: "bot",
      externalId: "second",
      name: "第二伙伴",
    })
  ).data.id;
  await h.call(`/actors/${second}`, "PATCH", {
    homeDeviceId: "a",
    expectedHomeDeviceId: null,
  });
  const url = await upload(h);
  h.service.collectObjects();
  h.advance(3000);
  expect((await publish(h, bot, url)).status).toBe(200);
  expect((await publish(h, second, url)).status).toBe(200);
  h.service.collectObjects();
  expect((await publish(h, bot, null)).status).toBe(200);
  h.advance(10000);
  h.service.collectObjects();
  expect(await readable(h, url)).toBe(200);
  expect((await publish(h, second, null)).status).toBe(200);
  h.service.collectObjects();
  h.advance(1999);
  h.service.collectObjects();
  expect(await readable(h, url)).toBe(200);
  h.advance(2);
  h.service.collectObjects();
  expect(await readable(h, url)).toBe(404);
});

test("Given 已发布头像 When 域名迁移、重启、停用或暂停回收 Then 引用仍保护字节", async () => {
  const h = await harness(undefined, { objects: options });
  const { bot } = await setup(h);
  const url = await upload(h);
  expect((await publish(h, bot, url)).status).toBe(200);
  expect(
    (await h.call(`/actors/${bot}`, "PATCH", { disabled: true })).status,
  ).toBe(200);
  await h.close();
  const again = await harness(h.root, {
    objects: { ...options, publicBaseUrl: "https://new.objects.test" },
  });
  again.advance(20000);
  again.service.collectObjects();
  expect(await readable(again, url)).toBe(200);
  const orphan = await upload(again);
  again.service.collectObjects();
  await again.close();
  const retained = await harness(h.root, {
    objects: { ...options, avatarRetention: "retain" },
  });
  retained.advance(20000);
  retained.service.collectObjects();
  expect(await readable(retained, orphan)).toBe(200);
});

test("Given 过期头像正被读取 When 回收后取消读取 Then 活动流结束后才删除", async () => {
  const h = await harness(undefined, { objects: options });
  const bytes = Buffer.alloc(5 * 1024 ** 2);
  png.copy(bytes);
  const url = await upload(h, bytes);
  h.service.collectObjects();
  const target = new URL(url);
  let response!: IncomingMessage;
  const request = get(h.url + target.pathname, (res) => {
    response = res;
    res.pause();
  });
  request.on("error", () => {});
  try {
    await expect.poll(() => response?.statusCode).toBe(200);
    h.advance(3000);
    h.service.collectObjects();
    expect(await readable(h, url)).toBe(200);
    response.destroy();
    request.destroy();
    await expect
      .poll(async () => {
        h.service.collectObjects();
        return readable(h, url);
      })
      .toBe(404);
  } finally {
    response?.destroy();
    request.destroy();
  }
});

test("Given 真正 profile 发布入口 When 非主力、跨账户或坏来源写入 Then 拒绝且旧资料保持", async () => {
  const h = await harness(undefined, { objects: options });
  const { bot } = await setup(h);
  const url = await upload(h);
  expect((await publish(h, bot, url, "one:b")).status).toBe(403);
  expect((await publish(h, bot, url, "two:a")).status).toBe(403);
  expect((await publish(h, bot, url)).status).toBe(200);
  expect(
    (
      await h.call(`/actors/${bot}/profile`, "POST", {
        name: "不能覆盖",
        avatar: null,
        avatarSource: "invalid",
      })
    ).status,
  ).toBe(400);
  const actors = (await h.call("/actors")).data as unknown as Array<{
    id: string;
    name: string;
    avatar: string;
    avatarSource: string;
  }>;
  expect(actors.find((actor) => actor.id === bot)).toMatchObject({
    name: "合成伙伴",
    avatar: url,
    avatarSource: "a".repeat(64),
  });
  const head = await transfer(h, url, { method: "HEAD" });
  expect(head.status).toBe(200);
  expect(head.headers.get("content-length")).toBe(String(png.length));
  expect(await head.text()).toBe("");
  const partial = await transfer(h, url, { headers: { Range: "bytes=0-7" } });
  expect(partial.status).toBe(206);
  expect(Buffer.from(await partial.arrayBuffer())).toEqual(png.subarray(0, 8));
});

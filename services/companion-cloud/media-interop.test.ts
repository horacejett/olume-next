import { pinnedClient } from "./pinnedClient.ts";
import { expect, test } from "vitest";
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile, readFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { harness, setup, cleanups } from "./testHarness.ts";
const source = process.env.OLUME_CLIENT_SOURCE;
const baseline = "727afb1ad6902176e2ec55254154b900c489a998";
interface Attachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  path: string | null;
  url: string | null;
  category: string;
  readBytes?: () => Promise<Buffer>;
}
interface MediaConsumer {
  createChatMedia(
    api: <T>(
      route: string,
      method?: string,
      body?: unknown,
      actor?: string,
    ) => Promise<T>,
    current: () => boolean,
    endpoint: string,
  ): {
    upload(
      room: string,
      source: string,
      files: Attachment[],
      actor: string,
      check?: () => void,
    ): Promise<Array<{ type: string; mediaId: string; caption: string }>>;
    download(room: string, id: string): Promise<Attachment>;
  };
}
interface AvatarConsumer {
  uploadPublicAsset(
    deps: {
      fetchImpl: typeof fetch;
      getBaseUrl: () => string;
      getToken: () => string;
    },
    input: { scene: "avatar"; contentType: string; body: Uint8Array },
  ): Promise<{ ok: boolean; publicUrl: string; key: string }>;
}

test.skipIf(!source)(
  "Given v121 原媒体/头像函数 When 上传回复文件、下载、取消 Then 字节与权限闭环",
  async () => {
    const h = await harness(undefined, {
      objects: { publicBaseUrl: "https://objects.test" },
    });
    const { room, bot } = await setup(h);
    await mkdir(path.join(process.cwd(), ".codex-audit"), { recursive: true });
    const temporary = await mkdtemp(
      path.join(process.cwd(), ".codex-audit/media-consumer-"),
    );
    cleanups.push(() => rm(temporary, { recursive: true, force: true }));
    const realFetch = globalThis.fetch;
    const transport: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      return realFetch(
        url.origin === "https://objects.test"
          ? h.url + url.pathname + url.search
          : input,
        init,
      );
    };
    const runtime = globalThis as typeof globalThis & {
      __mediaTest?: { fetch: typeof fetch; root: string };
    };
    runtime.__mediaTest = { fetch: transport, root: temporary };
    cleanups.push(async () => {
      delete runtime.__mediaTest;
    });
    const sources = new Set<string>();
    const entries = [
      "apps/desktop/src/main/maker-ipc/chatServerMedia.ts",
      "apps/desktop/src/main/ossPublicUpload.ts",
      "apps/desktop/src/main/companion-cloud/mirror.ts",
      "apps/desktop/src/main/companion-cloud/state.ts",
      "apps/mobile/src/chat/chatServerClient.ts",
    ];
    const result = await build({
      stdin: {
        contents: entries
          .map(
            (file, i) =>
              `export * as m${i} from ${JSON.stringify(path.join(source!, file))};`,
          )
          .join("\n"),
        resolveDir: source,
      },
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      plugins: [
        {
          name: "isolated-host",
          setup(build) {
            build.onResolve(
              {
                filter:
                  /^(electron|@cindy\/auth-client)$|blobStore\.js$|remoteMediaPersistentCache\.js$|appSessionState\.js$|botGroupWorkDir\.js$|botGroupAttachments\.js$|chatServerErrors\.js$/,
              },
              (args) => ({ path: args.path, namespace: "host" }),
            );
            build.onLoad({ filter: /.*/, namespace: "host" }, () => ({
              contents: `
       import path from 'node:path';
       export const net={fetch:(...args)=>globalThis.__mediaTest.fetch(...args)};
       export const retryAfterDeadline=()=>Date.now()+1000;
       export const readFile=()=>{throw Error('不可访问真实媒体库')};
       export const supportedMime=()=>false;
       export const captureRemoteMediaCacheValidity=()=>()=>{};
       export const chatMediaPersistentCache=()=>null;
       export const remoteMediaCacheGeneration=()=>0;
       export const ownerScopedUserDataPath=()=>globalThis.__mediaTest.root;
       export const botGroupAttachmentsPath=(root,room)=>path.join(root,room);
       export const safeAttachmentFileName=name=>path.basename(name);
       export const chatErrorDiagnostic=()=>({});
     `,
              loader: "js",
            }));
            build.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, (args) => {
              if (
                !args.path.startsWith(source! + path.sep) ||
                args.path.includes("node_modules")
              )
                return;
              const relative = path.relative(source!, args.path);
              sources.add(relative);
              return {
                contents: execFileSync(
                  "git",
                  ["show", `${baseline}:${relative}`],
                  {
                    cwd: source,
                    encoding: "utf8",
                    maxBuffer: 10 * 1024 * 1024,
                  },
                ),
                loader: "ts",
                resolveDir: path.dirname(args.path),
              };
            });
          },
        },
        pinnedClient(source!, baseline),
      ],
    });
    expect(sources.has(entries[0]!)).toBe(true);
    const bundle = path.join(temporary, "consumer.mjs");
    await writeFile(bundle, result.outputFiles![0]!.text);
    const modules = await import(bundle);
    const media = modules.m0 as MediaConsumer;
    const avatar = modules.m1 as AvatarConsumer;
    const api = async <T>(
      route: string,
      method = "GET",
      body?: unknown,
      actor?: string,
    ): Promise<T> => {
      const result = await h.call(route, method, body, actor);
      if (result.status >= 400)
        throw Object.assign(Error(result.data.error.code), {
          status: result.status,
        });
      return result.data as T;
    };
    let current = true;
    const client = media.createChatMedia(
      api,
      () => current,
      "https://objects.test",
    );
    const file: Attachment = {
      id: "reply-file",
      name: "报告.txt",
      mimeType: "text/plain",
      size: 6,
      path: null,
      url: null,
      category: "file",
      readBytes: async () => Buffer.from("回复"),
    };
    const blocks = await client.upload(
      room,
      "assistant-reply",
      [file, { ...file, id: "second" }, { ...file, id: "third" }],
      bot,
    );
    expect(blocks).toHaveLength(3);
    interface MirrorRow {
      id: string;
      clientId: string;
      role: string;
      content: string;
      agentMeta: null;
      createdAt: number;
    }
    interface Mirror {
      createCompanionMirror(input: {
        api: typeof api;
        state: unknown;
        humanActorId: () => string;
        canonicalSession: () => Promise<string>;
        latestRows: () => Promise<MirrorRow[]>;
        rowsAfter: () => Promise<MirrorRow[]>;
        replyAttachments: () => Promise<Attachment[]>;
        uploadMedia: (
          room: string,
          source: string,
          files: Attachment[],
          actor: string,
        ) => Promise<Array<{ type: string; mediaId: string; caption: string }>>;
      }): { syncBot(bot: string, actor: string, name: string): Promise<void> };
    }
    interface State {
      createCompanionCloudState(input: {
        filePath: string;
        io: {
          read: () => string | null;
          write: (_path: string, value: string) => void;
        };
      }): unknown;
    }
    let data: string | null = null;
    const state = (modules.m3 as State).createCompanionCloudState({
      filePath: "synthetic",
      io: {
        read: () => data,
        write: (_path, value) => {
          data = value;
        },
      },
    });
    const human = (await h.call("/me")).data.actor.id;
    const mirror = (modules.m2 as Mirror).createCompanionMirror({
      api,
      state,
      humanActorId: () => human,
      canonicalSession: async () => "synthetic-session",
      latestRows: async () => [
        {
          id: "reply",
          clientId: "reply",
          role: "assistant",
          content: "请看附件",
          agentMeta: null,
          createdAt: Date.now(),
        },
      ],
      rowsAfter: async () => [],
      replyAttachments: async () => [file],
      uploadMedia: (room, source, files, actor) =>
        client.upload(room, source, files, actor),
    });
    await mirror.syncBot("local-bot", bot, "合成对话");
    const messages = await api<
      Array<{
        authorId: string;
        content: Array<{ type: string; mediaId?: string }>;
      }>
    >(`/conversations/${room}/messages`);
    expect(messages[0]!.authorId).toBe(bot);
    expect(messages[0]!.content.some((block) => block.type === "media")).toBe(
      true,
    );

    const downloaded = await client.download(room, blocks[0]!.mediaId);
    expect(await readFile(downloaded.path!, "utf8")).toBe("回复");
    interface Mobile {
      createChatServerClient(request: typeof api): {
        media(
          room: string,
          id: string,
        ): Promise<{ url: string; size: number; mimeType: string }>;
      };
    }
    const mobile = (modules.m4 as Mobile).createChatServerClient(api);
    const attachment = await mobile.media(room, blocks[0]!.mediaId);
    expect(attachment.size).toBe(6);
    expect(attachment.mimeType).toBe("text/plain");
    expect(await (await transport(attachment.url)).text()).toBe("回复");
    expect(
      (await client.upload(room, "assistant-reply", [file], bot))[0]!.mediaId,
    ).toBe(blocks[0]!.mediaId);
    current = false;
    await expect(client.upload(room, "cancelled", [file], bot)).rejects.toThrow(
      "OWNER_CHANGED",
    );
    current = true;
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8N8AAAAASUVORK5CYII=",
      "base64",
    );
    const uploaded = await avatar.uploadPublicAsset(
      {
        fetchImpl: transport,
        getBaseUrl: () => "https://objects.test",
        getToken: () => "one:a",
      },
      { scene: "avatar", contentType: "image/png", body: png },
    );
    expect(uploaded.ok).toBe(true);
    expect(
      Buffer.from(await (await transport(uploaded.publicUrl)).arrayBuffer()),
    ).toEqual(png);
    expect(
      (
        await h.call(`/actors/${bot}`, "PATCH", {
          avatar: uploaded.publicUrl,
          expectedHomeDeviceId: "a",
        })
      ).status,
    ).toBe(200);
    const other = (
      await h.call(
        "/actors",
        "POST",
        {
          operationId: "other",
          kind: "bot",
          externalId: "other",
          name: "other",
        },
        undefined,
        "two:a",
      )
    ).data.id;
    await h.call(
      `/actors/${other}`,
      "PATCH",
      { homeDeviceId: "a", expectedHomeDeviceId: null },
      undefined,
      "two:a",
    );
    expect(
      (
        await h.call(
          `/actors/${other}`,
          "PATCH",
          { avatar: uploaded.publicUrl, expectedHomeDeviceId: "a" },
          undefined,
          "two:a",
        )
      ).status,
    ).toBe(404);
    const invalid = await avatar.uploadPublicAsset(
      {
        fetchImpl: transport,
        getBaseUrl: () => "https://objects.test",
        getToken: () => "one:a",
      },
      {
        scene: "avatar",
        contentType: "image/svg+xml",
        body: Buffer.from("<svg/>"),
      },
    );
    expect(invalid.ok).toBe(false);
  },
);

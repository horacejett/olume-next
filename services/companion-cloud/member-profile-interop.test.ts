import { beforeAll, expect, test, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import WebSocket from "ws";
import { guestFixture } from "./guestTestHarness.ts";
import { harness } from "./testHarness.ts";
import {
  avatarOptions,
  png,
  snapshot,
  transfer,
  type Member,
  type Harness,
} from "./memberProfileTestHarness.ts";
const source = process.env.OLUME_CLIENT_SOURCE;
type Request = <T>(
  route: string,
  method?: string,
  body?: unknown,
  actor?: string,
) => Promise<T>;
interface DesktopDeps {
  api: Request;
  selfId: string;
  net: { fetch: typeof fetch };
  nativeImage: {
    createFromBuffer(bytes: Buffer): {
      isEmpty(): boolean;
      getSize(): { width: number; height: number };
    };
  };
  getClientEndpoint(): string;
  getAccessToken(): string;
  current(): boolean;
  supported?: boolean;
  upload?: () => Promise<{ ok: boolean; publicUrl?: string }>;
}
interface Consumer {
  chatGroupView(
    page: unknown,
    self: string,
  ): {
    members: Array<{ actorId: string; name: string; avatarUrl: string | null }>;
  };
  subscribeChatServer(options: {
    baseUrl: string;
    token(): Promise<string>;
    current(): boolean;
    socket(url: string): WebSocket;
    ready(actor: string): Promise<{ scope: string; cursor: string }>;
    changed(changes?: Array<{ type: string }>): void;
    unavailable(): void;
  }): () => void;
  desktopMemberProfile(deps: DesktopDeps): {
    manage(input: {
      groupId: string;
      action: Record<string, unknown>;
    }): Promise<{ ok: boolean; errorCode?: string }>;
  };
  createChatServerClient(api: Request): {
    load(room: string): Promise<{ snapshot: { members: Member[] } }>;
  };
}
let original: Consumer;
const nativeImage: DesktopDeps["nativeImage"] = {
  createFromBuffer: () => ({
    isEmpty: () => false,
    getSize: () => ({ width: 1, height: 1 }),
  }),
};
beforeAll(async () => {
  if (!source) return;
  execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "services/companion-cloud/verify-upstream-member-profile.ts",
    ],
    { env: process.env, stdio: "pipe" },
  );
  original = (await import(
    path.resolve(".codex-audit/member-profile-consumer.mjs")
  )) as Consumer;
});
test
  .skipIf(!source)
  .each([
    "set",
    "reset",
    "keep",
    "invalid",
    "unsupported",
    "upload-failure",
    "account-change",
  ])(
  "Given 固定原manage及上游场景 When 群头像 %s Then 原验证和提交边界保持",
  async (mode) => {
    const self = randomUUID(),
      room = randomUUID();
    let current = true;
    const calls: Array<[string, string | undefined, unknown]> = [];
    const api: Request = async <T>(
      route: string,
      method?: string,
      body?: unknown,
    ) => {
      calls.push([route, method, body]);
      return (
        route.endsWith("/snapshot")
          ? {
              room: { id: room, kind: "group" },
              members: [{ id: self, ownerActorId: self, state: "joined" }],
            }
          : {}
      ) as T;
    };
    const upload = vi.fn(async () => {
      if (mode === "account-change") current = false;
      return mode === "upload-failure"
        ? { ok: false }
        : { ok: true, publicUrl: "https://example.com/new-group.png" };
    });
    const desktop = original.desktopMemberProfile({
      api,
      selfId: self,
      net: { fetch },
      nativeImage,
      getClientEndpoint: () => "https://example.com",
      getAccessToken: () => "synthetic",
      current: () => current,
      supported: mode !== "unsupported",
      upload,
    });
    const avatar =
      mode === "reset" || mode === "keep"
        ? { type: mode }
        : {
            type: "set",
            data:
              mode === "invalid" ? new Uint8Array([1]) : new Uint8Array(png),
            mimeType: "image/png",
          };
    const result = await desktop.manage({
      groupId: room,
      action: { type: "avatar", actorId: self, avatar },
    });
    const writes = calls.filter(
      ([route, method]) => route.endsWith("/nickname") && method === "POST",
    );
    if (mode === "set" || mode === "reset") {
      expect(result).toEqual({ ok: true });
      expect(writes).toEqual([
        [
          `/conversations/${room}/nickname`,
          "POST",
          {
            operationId: expect.any(String),
            actorId: self,
            avatar:
              mode === "reset" ? null : "https://example.com/new-group.png",
          },
        ],
      ]);
    } else {
      expect(writes).toEqual([]);
      expect(result.ok).toBe(mode === "keep");
    }
    if (["keep", "reset", "invalid", "unsupported"].includes(mode))
      expect(upload).not.toHaveBeenCalled();
    expect(calls.some(([route]) => route.includes("/api/me/profile"))).toBe(
      false,
    );
  },
);

function request(h: Harness, token = "one:a"): Request {
  return async <T>(
    route: string,
    method = "GET",
    body?: unknown,
    actor?: string,
  ) => {
    const result = await h.call(route, method, body, actor, token);
    if (result.status !== 200) throw Error(result.data.error.code);
    return result.data as T;
  };
}
function desktop(
  h: Harness,
  selfId: string,
  overrides: Partial<DesktopDeps> = {},
) {
  return original.desktopMemberProfile({
    api: request(h),
    selfId,
    nativeImage,
    current: () => true,
    getClientEndpoint: () => avatarOptions.publicBaseUrl,
    getAccessToken: () => "one:a",
    net: { fetch: (input, init) => transfer(h, String(input), init) },
    ...overrides,
  });
}

test.skipIf(!source)(
  "Given 原桌面manage和完整手机消费者 When 真实上传、只改头像和重置 Then 手机有效头像与群昵称一致",
  async () => {
    const { h, room, human, bot } = await guestFixture({
      objects: avatarOptions,
    });
    const me = (await h.call("/me")).data as unknown as {
      capabilities: { groupMemberAvatar: number };
    };
    expect(me.capabilities.groupMemberAvatar).toBe(1);
    const client = desktop(h, human, {
      supported: me.capabilities.groupMemberAvatar === 1,
    });
    expect(
      await client.manage({
        groupId: room,
        action: { type: "nickname", actorId: human, nickname: "群主昵称" },
      }),
    ).toEqual({ ok: true });
    expect(
      await client.manage({
        groupId: room,
        action: { type: "nickname", actorId: bot, nickname: "群助手" },
      }),
    ).toEqual({ ok: true });
    expect(
      await client.manage({
        groupId: room,
        action: {
          type: "avatar",
          actorId: bot,
          avatar: {
            type: "set",
            data: new Uint8Array(png),
            mimeType: "image/png",
          },
        },
      }),
    ).toEqual({ ok: true });
    const mobile = original.createChatServerClient(request(h, "two:a"));
    const page = await mobile.load(room);
    const saved = page.snapshot.members.find((m) => m.id === bot)!;
    expect(saved).toMatchObject({
      name: "群助手",
      nickname: "群助手",
      defaultAvatarUrl: null,
      groupAvatar: saved.avatar,
    });
    expect(saved.avatar).toMatch(/^https:\/\/objects.test\/public\/avatars\//);
    expect(
      original
        .chatGroupView(page, human)
        .members.find((m) => m.actorId === bot),
    ).toMatchObject({ name: "群助手 (群主昵称)", avatarUrl: saved.avatar });
    expect(
      Buffer.from(await (await transfer(h, saved.avatar!)).arrayBuffer()),
    ).toEqual(png);
    expect(
      await client.manage({
        groupId: room,
        action: { type: "avatar", actorId: bot, avatar: { type: "reset" } },
      }),
    ).toEqual({ ok: true });
    const reset = await mobile.load(room);
    expect(reset.snapshot.members.find((m) => m.id === bot)).toMatchObject({
      name: "群助手",
      avatar: null,
      groupAvatar: null,
    });
  },
);

test.skipIf(!source).each(["upload-failure", "account-change", "lost-ack"])(
  "Given 原上传和manage经真实HTTP When %s Then 冷恢复只保留实际提交并回收失败孤儿",
  async (mode) => {
    const f = await guestFixture({ objects: avatarOptions });
    let h = f.h,
      current = true,
      uploaded: string | undefined;
    const writes: unknown[] = [];
    const api: Request = async <T>(
      route: string,
      method?: string,
      body?: unknown,
      actor?: string,
    ) => {
      const result = await request(h)<T>(route, method, body, actor);
      if (route.endsWith("/nickname")) {
        writes.push(body);
        if (mode === "lost-ack") throw Error("合成丢回包");
      }
      return result;
    };
    const client = desktop(h, f.human, {
      api,
      current: () => current,
      net: {
        fetch: async (input, init) => {
          if (mode === "upload-failure" && init?.method === "PUT")
            return new Response("", { status: 503 });
          const response = await transfer(h, String(input), init);
          if (String(input).includes("presign-put"))
            uploaded = (
              (await response.clone().json()) as { publicUrl: string }
            ).publicUrl;
          if (mode === "account-change" && init?.method === "PUT")
            current = false;
          return response;
        },
      },
    });
    const result = await client.manage({
      groupId: f.room,
      action: {
        type: "avatar",
        actorId: f.human,
        avatar: {
          type: "set",
          data: new Uint8Array(png),
          mimeType: "image/png",
        },
      },
    });
    expect(result).toEqual({
      ok: false,
      errorCode:
        mode === "lost-ack"
          ? "合成丢回包"
          : mode === "account-change"
            ? "OWNER_CHANGED"
            : "PROFILE_AVATAR_UPLOAD_FAILED",
    });
    expect(writes).toHaveLength(mode === "lost-ack" ? 1 : 0);
    await h.close();
    h = await harness(h.root, { objects: avatarOptions });
    const mobile = original.createChatServerClient(request(h, "one:b"));
    const restored = (await mobile.load(f.room)).snapshot.members.find(
      (m) => m.id === f.human,
    )!;
    expect(restored.avatar).toBe(mode === "lost-ack" ? uploaded : null);
    h.service.collectObjects();
    h.advance(16 * 60_000);
    h.service.collectObjects();
    const objects = JSON.parse(
      await readFile(path.join(h.root, "objects/state.json"), "utf8"),
    ) as { objects: Array<{ id: string }> };
    expect(
      objects.objects.some(
        (row) => row.id === new URL(uploaded!).pathname.split("/").at(-1),
      ),
    ).toBe(mode === "lost-ack");
    expect((await transfer(h, uploaded!, { method: "HEAD" })).status).toBe(
      mode === "lost-ack" ? 200 : 404,
    );
  },
);

test.skipIf(!source)(
  "Given 原手机订阅器 When 外账户改群昵称 Then 真实WS通知后重新加载当前投影",
  async () => {
    const { h, room, human, guest } = await guestFixture({
      objects: avatarOptions,
    });
    let ready = false;
    const changes: string[] = [];
    const sockets: WebSocket[] = [];
    const stop = original.subscribeChatServer({
      baseUrl: "https://objects.test",
      token: async () => "one:a",
      current: () => true,
      socket: (url) => {
        const target = new URL(url);
        const ws = new WebSocket(
          h.url.replace("http:", "ws:") + target.pathname + target.search,
        );
        sockets.push(ws);
        return ws;
      },
      ready: async (actor) => {
        ready = true;
        return {
          scope: `actor:${actor}`,
          cursor: (await snapshot(h, room)).cursor,
        };
      },
      changed: (rows) => {
        changes.push(...(rows ?? []).map((row) => row.type));
      },
      unavailable: () => {},
    });
    try {
      await expect.poll(() => ready).toBe(true);
      const client = desktop(h, guest, {
        api: request(h, "two:a"),
        getAccessToken: () => "two:a",
      });
      expect(
        await client.manage({
          groupId: room,
          action: {
            type: "nickname",
            actorId: guest,
            nickname: "访客的新昵称",
          },
        }),
      ).toEqual({ ok: true });
      await expect
        .poll(() => changes.includes("membership.changed"))
        .toBe(true);
      const mobile = original.createChatServerClient(request(h));
      expect(
        original
          .chatGroupView(await mobile.load(room), human)
          .members.find((m) => m.actorId === guest)?.name,
      ).toBe("访客的新昵称");
    } finally {
      stop();
      for (const ws of sockets) ws.terminate();
    }
  },
);

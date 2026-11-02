import { beforeAll, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import path from "node:path";
import WebSocket from "ws";
import { guestFixture } from "./guestTestHarness.ts";
import { harness } from "./testHarness.ts";
import {
  avatarOptions,
  png,
  snapshot,
  transfer,
  uploadAvatar,
  type Harness,
} from "./memberProfileTestHarness.ts";
const source = process.env.OLUME_CLIENT_SOURCE;
type Request = <T>(
  route: string,
  method?: string,
  body?: unknown,
) => Promise<T>;
interface Consumer {
  desktopProfile(deps: {
    api: Request;
    rooms: string[];
    changed(id: string): void;
    net: { fetch: typeof fetch };
    readMedia(): Promise<{ buffer: Buffer; mimeType: string }>;
    getClientEndpoint(): string;
    getAccessToken(): string;
  }): {
    refreshProfile(): Promise<{ ok: boolean; errorCode?: string }>;
    publishActorProfile(
      profile: { id: string; avatar: string; displayName: string },
      actor: {
        id: string;
        homeDeviceId: string;
        name: string;
        avatar: string | null;
        avatarSource: string | null;
      },
    ): Promise<void>;
  };
  createChatServerClient(api: Request): {
    load(room: string): Promise<unknown>;
    refreshHistory(room: string): Promise<void>;
  };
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
    changed(changes?: Array<{ type: string }>): Promise<void>;
    unavailable(): void;
  }): () => void;
}
let original: Consumer;
beforeAll(async () => {
  if (!source) return;
  execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "services/companion-cloud/verify-upstream-profile-projection.ts",
    ],
    { env: process.env, stdio: "pipe" },
  );
  original = (await import(
    path.resolve(".codex-audit/profile-projection-consumer.mjs")
  )) as Consumer;
});
function request(h: Harness, token = "one:a"): Request {
  return async <T>(route: string, method = "GET", body?: unknown) => {
    const r = await h.call(route, method, body, undefined, token);
    if (r.status !== 200) throw Error(r.data.error.code);
    return r.data as T;
  };
}
function desktop(h: Harness, rooms: string[], token = "one:a") {
  return original.desktopProfile({
    api: request(h, token),
    rooms,
    changed: () => {},
    net: { fetch: (url, init) => transfer(h, String(url), init) },
    readMedia: async () => ({ buffer: png, mimeType: "image/png" }),
    getClientEndpoint: () => avatarOptions.publicBaseUrl,
    getAccessToken: () => token,
  });
}
test.skipIf(!source)(
  "Given 固定原refreshProfile When 主动刷新 Then 只读可信服务并使每个本地房间重新展示",
  async () => {
    const calls: string[] = [],
      changed: string[] = [];
    const api: Request = async <T>(route: string, method?: string) => {
      calls.push(`${method} ${route}`);
      return {} as T;
    };
    const client = original.desktopProfile({
      api,
      rooms: ["a", "b"],
      changed: (id) => {
        changed.push(id);
      },
      net: { fetch },
      readMedia: async () => ({ buffer: png, mimeType: "image/png" }),
      getClientEndpoint: () => "https://objects.test",
      getAccessToken: () => "synthetic",
    });
    expect(await client.refreshProfile()).toEqual({ ok: true });
    expect(calls).toEqual(["POST /profile/refresh"]);
    expect(changed).toEqual(["a", "b", ""]);
  },
);

test.skipIf(!source).each([
  ["human", "actor"],
  ["human", "conversation"],
  ["bot", "actor"],
  ["bot", "conversation"],
])(
  "Given 原资料%s入口与手机%s订阅 When 真实HTTP更新默认头像 Then WS使原手机缓存与展示恢复到新值",
  async (kind, scopeKind) => {
    let ownerName = "主人",
      ownerAvatar: string | null = null;
    const f = await guestFixture({
      objects: avatarOptions,
      readAccountProfile: async (p) => ({
        ownerId: p.ownerId,
        region: p.region,
        displayName: p.ownerId === "one" ? ownerName : "访客",
        avatarUrl: p.ownerId === "one" ? ownerAvatar : null,
      }),
    });
    const { h, room, human, bot, guest } = f;
    const api = request(h, "two:a"),
      mobile = original.createChatServerClient(api);
    let ready = false;
    let visible = original.chatGroupView(await mobile.load(room), guest);
    const received: string[] = [],
      sockets: WebSocket[] = [];
    const stop = original.subscribeChatServer({
      baseUrl: "https://objects.test",
      token: async () => "two:a",
      current: () => true,
      socket: (url) => {
        const u = new URL(url);
        const ws = new WebSocket(
          h.url.replace("http:", "ws:") + u.pathname + u.search,
        );
        sockets.push(ws);
        return ws;
      },
      ready: async (actor) => {
        const scope =
          scopeKind === "actor" ? `actor:${actor}` : `conversation:${room}`;
        const cursor = await api<{ cursor: string }>(
          `/changes?scope=${scope}&after=0`,
        ).then((r) => r.cursor);
        ready = true;
        return { scope, cursor };
      },
      changed: async (changes) => {
        if (!changes?.length) return;
        received.push(...changes.map((c) => c.type));
        await mobile.refreshHistory(room);
        visible = original.chatGroupView(await mobile.load(room), guest);
      },
      unavailable: () => {},
    });
    try {
      await expect.poll(() => ready).toBe(true);
      const client = desktop(h, [room]);
      if (kind === "human") {
        ownerName = "默认更新的主人";
        ownerAvatar = await uploadAvatar(h);
        expect(await client.refreshProfile()).toEqual({ ok: true });
      } else {
        await client.publishActorProfile(
          {
            id: "local-bot",
            avatar: `cindy-media://blobs/${"a".repeat(64)}.png`,
            displayName: "默认更新的伙伴",
          },
          {
            id: bot,
            homeDeviceId: "a",
            name: "合成伙伴",
            avatar: null,
            avatarSource: null,
          },
        );
      }
      const target = kind === "human" ? human : bot;
      await expect
        .poll(() =>
          visible.members
            .find((m) => m.actorId === target)
            ?.name.startsWith("默认更新的"),
        )
        .toBe(true);
      expect(
        visible.members.find((m) => m.actorId === target)?.avatarUrl,
      ).toMatch(/^https:\/\/objects.test\/public\/avatars\//);
      expect(received).toContain(
        scopeKind === "actor" ? "conversation.changed" : "conversation.updated",
      );
      const persisted = await snapshot(h, room, "two:a");
      expect(visible.members.find((m) => m.actorId === target)?.avatarUrl).toBe(
        persisted.members.find((m) => m.id === target)?.avatar,
      );
    } finally {
      stop();
      for (const ws of sockets) ws.terminate();
    }
  },
);

import { beforeAll, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import WebSocket from "ws";
import { harness } from "./testHarness.ts";
import { guestFixture } from "./guestTestHarness.ts";
import type { Snapshot } from "./memberProfileTestHarness.ts";
const source = process.env.OLUME_CLIENT_SOURCE;
type Request = <T>(
  route: string,
  method?: string,
  body?: unknown,
  actor?: string,
) => Promise<T>;
interface Page {
  snapshot: Snapshot;
}
interface Mobile {
  groupSettings(room: string): Promise<{
    snapshot: Snapshot;
    self: string;
    manager?: { id: string; role: string };
  }>;
  manageGroup(
    room: string,
    manager: string,
    action: Record<string, unknown>,
    operation: string,
  ): Promise<unknown>;
  load(room: string): Promise<Page>;
  refreshHistory(room: string): Promise<void>;
  leave(room: string, operation: string): Promise<void>;
  dissolve(room: string, revision: number, operation: string): Promise<void>;
}
interface Consumer {
  subscribeChatServer(options: {
    baseUrl: string;
    token(): Promise<string>;
    current(): boolean;
    socket(url: string): WebSocket;
    ready(actor: string): Promise<Array<{ scope: string; cursor: string }>>;
    changed(changes?: Array<{ type: string }>): Promise<void>;
    unavailable(): void;
  }): () => void;
  createChatServerClient(api: Request): Mobile;
  mobileGroupReady(deps: {
    api: { client: Mobile; request: Request };
    groupId: string;
    request(options: { reason: string }): Promise<void>;
    freshRead: { current: boolean };
    page: { current: { identity: string; page: Page } };
    identity: string;
  }): (actor: string) => Promise<Array<{ scope: string; cursor: string }>>;
  desktopOwnership(
    api: Request,
    self: string,
  ): {
    manage(input: {
      groupId: string;
      action: Record<string, unknown>;
    }): Promise<{ ok: boolean; errorCode?: string }>;
  };
}
let original: Consumer;
beforeAll(async () => {
  if (!source) return;
  execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "services/companion-cloud/verify-upstream-group-ownership.ts",
    ],
    { env: process.env, stdio: "pipe" },
  );
  original = (await import(
    path.resolve(".codex-audit/group-ownership-consumer.mjs")
  )) as Consumer;
});
test.skipIf(!source).each(["bot", "integration", "left", "human", "legacy"])(
  "Given 原manage与managementActor When 转让目标为%s Then 保留上游目标与代演身份判定",
  async (mode) => {
    const self = randomUUID(),
      bot = randomUUID(),
      room = randomUUID(),
      target = mode === "legacy" ? self : bot;
    const writes: Array<{ route: string; body: unknown; actor?: string }> = [];
    const api: Request = async <T>(
      route: string,
      method?: string,
      body?: unknown,
      actor?: string,
    ) => {
      if (route.endsWith("/snapshot"))
        return {
          room: { id: room, kind: "group" },
          members: [
            {
              id: self,
              kind: "human",
              ownerActorId: self,
              state: "joined",
              role: mode === "legacy" ? "admin" : "owner",
            },
            {
              id: bot,
              kind:
                mode === "bot" || mode === "legacy"
                  ? "bot"
                  : mode === "integration"
                    ? "integration"
                    : "human",
              ownerActorId: mode === "legacy" ? self : bot,
              state: mode === "left" ? "left" : "joined",
              role: mode === "legacy" ? "owner" : "member",
            },
          ],
        } as T;
      if (method === "POST") writes.push({ route, body, actor });
      return {} as T;
    };
    const result = await original
      .desktopOwnership(api, self)
      .manage({ groupId: room, action: { type: "transfer", actorId: target } });
    if (mode === "human" || mode === "legacy") {
      expect(result).toEqual({ ok: true });
      expect(writes).toEqual([
        {
          route: `/conversations/${room}/transfer`,
          body: { actorId: target, operationId: expect.any(String) },
          actor: mode === "legacy" ? bot : self,
        },
      ]);
    } else {
      expect(result).toEqual({
        ok: false,
        errorCode:
          mode === "left" ? "MEMBER_NOT_FOUND" : "HUMAN_OWNER_REQUIRED",
      });
      expect(writes).toEqual([]);
    }
  },
);

function request(
  h: Awaited<ReturnType<typeof harness>>,
  token = "one:a",
): Request {
  return async <T>(
    route: string,
    method = "GET",
    body?: unknown,
    actor?: string,
  ) => {
    const r = await h.call(route, method, body, actor, token);
    if (r.status !== 200)
      throw Object.assign(Error(r.data.error.code), {
        code: r.data.error.code,
        status: r.status,
      });
    return r.data as T;
  };
}
test.skipIf(!source)(
  "Given 原手机useChatServer完整ready预检 When 群角色更新后订阅 Then 分页head独立于当前页cursor",
  async () => {
    const { h, room, human, guest } = await guestFixture();
    const api = request(h, "two:a"),
      client = original.createChatServerClient(api);
    await client.groupSettings(room);
    expect(
      await original.desktopOwnership(request(h), human).manage({
        groupId: room,
        action: { type: "transfer", actorId: guest },
      }),
    ).toEqual({ ok: true });
    const page = {
      current: { identity: "synthetic-group", page: await client.load(room) },
    };
    const ready = original.mobileGroupReady({
      api: { request: api, client },
      groupId: room,
      identity: "synthetic-group",
      page,
      freshRead: { current: true },
      request: async () => {
        page.current.page = await client.load(room);
      },
    });
    const result = await ready(guest);
    const pageOne = await api<{
      cursor: string;
      head: string;
      hasMore: boolean;
    }>(`/changes?scope=actor:${guest}&after=0&limit=1`);
    expect(result).toEqual([
      {
        scope: `conversation:${room}`,
        cursor: page.current.page.snapshot.cursor,
      },
      { scope: `actor:${guest}`, cursor: pageOne.head },
    ]);
    expect(pageOne.hasMore).toBe(true);
    expect(BigInt(pageOne.head)).toBeGreaterThan(BigInt(pageOne.cursor));
  },
);

test.skipIf(!source)(
  "Given 原桌面转让和原手机管理入口 When 新主改设置、原主离群、新主解散 Then 消费者权限与冷恢复一致",
  async () => {
    const f = await guestFixture(),
      { h, room, human, guest } = f;
    const old = original.createChatServerClient(request(h)),
      next = original.createChatServerClient(request(h, "two:a"));
    expect(
      await original.desktopOwnership(request(h), human).manage({
        groupId: room,
        action: { type: "transfer", actorId: guest },
      }),
    ).toEqual({ ok: true });
    const settings = await next.groupSettings(room);
    expect(settings.manager).toMatchObject({ id: guest, role: "owner" });
    expect((await old.groupSettings(room)).manager).toBeUndefined();
    await next.manageGroup(
      room,
      settings.manager!.id,
      {
        type: "update",
        name: "原手机管理",
        topic: "交接",
        description: "合成群",
        expectedRevision: settings.snapshot.room.revision,
      },
      randomUUID(),
    );
    await old.leave(room, randomUUID());
    await expect(old.load(room)).rejects.toThrow("NOT_MEMBER");
    const latest = await next.groupSettings(room);
    await next.dissolve(room, latest.snapshot.room.revision, randomUUID());
    await h.close();
    const again = await harness(h.root),
      restored = original.createChatServerClient(request(again, "two:a"));
    const final = await restored.groupSettings(room);
    expect(final.manager).toMatchObject({ id: guest, role: "owner" });
    expect(final.snapshot.room).toMatchObject({
      archived: true,
      dissolved_by: guest,
      name: "原手机管理",
    });
  },
);

test.skipIf(!source)(
  "Given 原manage回包丢失 When 服务重启并重放原请求 Then 回执确认只发生一次转让且新操作不能复用旧权力",
  async () => {
    const f = await guestFixture();
    let h = f.h;
    let posted: { route: string; body: unknown; actor?: string } | undefined;
    const api: Request = async <T>(
      route: string,
      method?: string,
      body?: unknown,
      actor?: string,
    ) => {
      const result = await request(h)<T>(route, method, body, actor);
      if (route.endsWith("/transfer")) {
        posted = { route, body, actor };
        throw Error("合成丢回包");
      }
      return result;
    };
    const result = await original.desktopOwnership(api, f.human).manage({
      groupId: f.room,
      action: { type: "transfer", actorId: f.guest },
    });
    expect(result).toEqual({ ok: false, errorCode: "合成丢回包" });
    const before = await original
      .createChatServerClient(request(h, "two:a"))
      .groupSettings(f.room);
    await h.close();
    h = await harness(h.root);
    expect(posted).toBeTruthy();
    await request(h)(posted!.route, "POST", posted!.body, posted!.actor);
    const after = await original
      .createChatServerClient(request(h, "two:a"))
      .groupSettings(f.room);
    expect(after.snapshot.room.revision).toBe(before.snapshot.room.revision);
    expect(after.manager?.id).toBe(f.guest);
    expect(
      await original.desktopOwnership(request(h), f.human).manage({
        groupId: f.room,
        action: { type: "transfer", actorId: f.guest },
      }),
    ).toEqual({ ok: false, errorCode: "OWNER_REQUIRED" });
  },
);

test.skipIf(!source)(
  "Given 原手机ready和订阅器 When 原桌面完成转让 Then 真实WS更新接任者管理身份",
  async () => {
    const { h, room, human, guest } = await guestFixture(),
      api = request(h, "two:a"),
      client = original.createChatServerClient(api);
    await client.groupSettings(room);
    const page = {
      current: { identity: "live-transfer", page: await client.load(room) },
    };
    const originalReady = original.mobileGroupReady({
      api: { request: api, client },
      groupId: room,
      identity: "live-transfer",
      page,
      freshRead: { current: true },
      request: async () => {
        page.current.page = await client.load(room);
      },
    });
    let ready = false,
      manager: string | undefined;
    const sockets: WebSocket[] = [];
    const stop = original.subscribeChatServer({
      baseUrl: "https://objects.test",
      token: async () => "two:a",
      current: () => true,
      socket: (url) => {
        const u = new URL(url),
          ws = new WebSocket(
            h.url.replace("http:", "ws:") + u.pathname + u.search,
          );
        sockets.push(ws);
        return ws;
      },
      ready: async (actor) => {
        const scopes = await originalReady(actor);
        ready = true;
        return scopes;
      },
      changed: async (changes) => {
        if (!changes?.length) return;
        await client.refreshHistory(room);
        manager = (await client.groupSettings(room)).manager?.id;
      },
      unavailable: () => {},
    });
    try {
      await expect.poll(() => ready).toBe(true);
      expect(
        await original
          .desktopOwnership(request(h), human)
          .manage({
            groupId: room,
            action: { type: "transfer", actorId: guest },
          }),
      ).toEqual({ ok: true });
      await expect.poll(() => manager).toBe(guest);
    } finally {
      stop();
      for (const ws of sockets) ws.terminate();
    }
  },
);

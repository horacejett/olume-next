import { beforeAll, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import WebSocket from "ws";
import { guestFixture, guestPost } from "./guestTestHarness.ts";
import { harness } from "./testHarness.ts";
import {
  externalBot,
  change,
  claim,
  finish,
} from "./externalCompanionTestHarness.ts";
import type { Execution } from "./state.ts";
interface Snapshot {
  room: { revision: number };
  members: Array<{
    id: string;
    ownerActorId: string;
    name: string;
    state: string;
    accessRevision: number;
  }>;
  cursor: string;
}
interface Mobile {
  groupSettings(room: string): Promise<{ snapshot: Snapshot }>;
  load(room: string): Promise<{ snapshot: Snapshot }>;
  refreshHistory(room: string): Promise<void>;
  leave(room: string, operation: string): Promise<void>;
}
interface Authority {
  ChatResponseError: new (code: string, status: number) => Error;
  executionAuthority(
    api: Request,
    self: string,
    executor: string,
    run: { execution: Execution },
  ): { validate(): Promise<void> };
  registerGroupToolAuthority(
    lane: string,
    authority: {
      botId: string;
      mode: string;
      validate(): Promise<void>;
      isCurrent(): boolean;
    },
  ): () => void;
  authorizeGroupTool(
    lane: string,
    bot: string,
    operation: string,
  ): Promise<{ refresh(): Promise<void> }>;
}
let authority: Authority;

const source = process.env.OLUME_CLIENT_SOURCE;
type Request = <T>(
  route: string,
  method?: string,
  body?: unknown,
  actor?: string,
) => Promise<T>;
interface Desktop {
  stopRound(
    room: string,
    scope?: string,
  ): Promise<{ ok: boolean; errorCode?: string }>;
  manage(input: {
    groupId: string;
    action: Record<string, unknown>;
  }): Promise<{ ok: boolean; errorCode?: string }>;
  setMembers(input: {
    groupId: string;
    botIds: string[];
    addOnly: boolean;
  }): Promise<{ ok: boolean }>;
}
interface Consumer {
  createChatServerClient(api: Request): Mobile;
  subscribeChatServer(options: {
    baseUrl: string;
    token(): Promise<string>;
    current(): boolean;
    socket(url: string): WebSocket;
    ready(actor: string): Promise<Array<{ scope: string; cursor: string }>>;
    changed(changes?: Array<{ type: string }>): Promise<void>;
    unavailable(): void;
  }): () => void;
  desktopExternal(
    api: Request,
    self: string,
    actors?: Array<{ id: string; externalId: string }>,
  ): Desktop;
}
let original: Consumer;
beforeAll(async () => {
  if (!source) return;
  execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "services/companion-cloud/verify-upstream-external-companions.ts",
    ],
    { stdio: "pipe" },
  );
  execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "services/companion-cloud/verify-upstream-guest.ts",
    ],
    { stdio: "pipe" },
  );
  authority = (await import(
    path.resolve(".codex-audit/guest-consumer.mjs")
  )) as Authority;
  original = (await import(
    path.resolve(".codex-audit/external-companions-consumer.mjs")
  )) as Consumer;
});
test.skipIf(!source)(
  "Given 原完整manage When 普通成员邀请自己伙伴 Then 不借用管理员Actor",
  async () => {
    const self = randomUUID(),
      bot = randomUUID(),
      room = randomUUID(),
      writes: unknown[] = [];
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
              ownerActorId: self,
              state: "joined",
              kind: "human",
              role: "member",
            },
          ],
        } as T;
      writes.push({ route, body, actor });
      return {} as T;
    };
    expect(
      await original.desktopExternal(api, self).manage({
        groupId: room,
        action: { type: "member", actorId: bot, action: "invite" },
      }),
    ).toEqual({ ok: true });
    expect(writes).toEqual([
      {
        route: `/conversations/${room}/members`,
        body: {
          operationId: expect.any(String),
          actorId: bot,
          action: "invite",
        },
        actor: undefined,
      },
    ]);
  },
);
test.skipIf(!source)(
  "Given 原setMembers additive场景 When 加入自己的伙伴 Then 保留外部伙伴和真人且只发一次invite",
  async () => {
    const self = randomUUID(),
      bot = randomUUID(),
      room = randomUUID(),
      writes: Array<{ route: string; body: unknown }> = [];
    const api: Request = async <T>(
      route: string,
      method?: string,
      body?: unknown,
    ) => {
      if (route.endsWith("/snapshot"))
        return {
          room: { id: room, kind: "group" },
          members: [
            {
              id: self,
              ownerActorId: self,
              state: "joined",
              kind: "human",
              role: "owner",
            },
            {
              id: randomUUID(),
              ownerActorId: "foreign-owner",
              kind: "bot",
              state: "joined",
              role: "member",
            },
          ],
        } as T;
      writes.push({ route, body });
      return {} as T;
    };
    expect(
      await original
        .desktopExternal(api, self, [{ id: bot, externalId: "local-bot" }])
        .setMembers({ groupId: room, botIds: ["local-bot"], addOnly: true }),
    ).toEqual({ ok: true });
    expect(writes).toHaveLength(1);
    expect(writes[0]?.body).toMatchObject({ actorId: bot, action: "invite" });
  },
);

function request(
  h: Awaited<ReturnType<typeof harness>>,
  token = "two:a",
): Request {
  return async <T>(
    route: string,
    method = "GET",
    body?: unknown,
    actor?: string,
  ) => {
    const r = await h.call(route, method, body, actor, token);
    if (r.status !== 200)
      throw new authority.ChatResponseError(r.data.error.code, r.status);
    return r.data as T;
  };
}
test.skipIf(!source)(
  "Given 原桌面manage和原手机client When 外部普通成员带入伙伴并离开 Then 加入展示真实归属、冷恢复后主人退出级联",
  async () => {
    const f = await guestFixture(),
      { h, room, guest } = f,
      bot = await externalBot(h),
      desktop = original.desktopExternal(request(h), guest);
    expect(
      await desktop.manage({
        groupId: room,
        action: { type: "member", actorId: bot, action: "invite" },
      }),
    ).toEqual({ ok: true });
    const mobile = original.createChatServerClient(request(h, "one:a"));
    expect(
      (await mobile.groupSettings(room)).snapshot.members.find(
        (m) => m.id === bot,
      ),
    ).toMatchObject({ ownerActorId: guest, state: "joined" });
    await guestPost(h, room, bot);
    const e = (await claim(h, bot)).data.execution as Execution;
    expect((await finish(h, e)).status).toBe(200);
    await h.close();
    const again = await harness(h.root),
      restored = original.createChatServerClient(request(again));
    expect(
      (await restored.load(room)).snapshot.members.find((m) => m.id === bot),
    ).toMatchObject({ ownerActorId: guest, state: "joined" });
    await restored.leave(room, randomUUID());
    expect(
      (
        await original
          .createChatServerClient(request(again, "one:a"))
          .groupSettings(room)
      ).snapshot.members.find((m) => m.id === bot)?.state,
    ).toBe("left");
  },
);
test.skipIf(!source).each(["owner", "chat", "tools"])(
  "Given 原工具授权消费者 When 外部伙伴实际%s执行 Then 主人能力严格分离且移除立即撤回",
  async (mode) => {
    const f = await guestFixture(),
      { h, room, guest } = f,
      bot = await externalBot(h),
      api = request(h);
    expect(
      await original.desktopExternal(api, guest).manage({
        groupId: room,
        action: { type: "member", actorId: bot, action: "invite" },
      }),
    ).toEqual({ ok: true });
    if (mode === "tools")
      expect(
        await original.desktopExternal(api, guest).manage({
          groupId: room,
          action: {
            type: "botAccess",
            actorId: bot,
            access: "tools",
            expectedRevision: 1,
          },
        }),
      ).toEqual({ ok: true });
    expect(
      (await guestPost(h, room, bot, mode === "owner" ? "two:a" : "one:a"))
        .status,
    ).toBe(200);
    const e = (await claim(h, bot)).data.execution as Execution;
    expect(e.access_mode).toBe(mode);
    const live = authority.executionAuthority(api, guest, "external-worker", {
        execution: e,
      }),
      lane = randomUUID();
    const release = authority.registerGroupToolAuthority(lane, {
      botId: bot,
      mode,
      validate: live.validate,
      isCurrent: () => true,
    });
    try {
      if (mode === "chat")
        await expect(
          authority.authorizeGroupTool(lane, bot, "read-self"),
        ).rejects.toMatchObject({ code: "GROUP_AUTHORIZATION_REQUIRED" });
      else {
        const allowed = await authority.authorizeGroupTool(
          lane,
          bot,
          mode === "owner" ? "owner-action" : "read-self",
        );
        if (mode === "tools")
          await expect(
            authority.authorizeGroupTool(lane, bot, "owner-action"),
          ).rejects.toMatchObject({ code: "GROUP_AUTHORIZATION_REQUIRED" });
        expect((await change(h, room, bot, "remove", "one:a")).status).toBe(
          200,
        );
        await expect(allowed.refresh()).rejects.toMatchObject({
          code: "GROUP_AUTHORIZATION_REQUIRED",
        });
      }
    } finally {
      release();
    }
  },
);
test.skipIf(!source)(
  "Given 原订阅器与手机缓存 When 外部伙伴原账户改名 Then 两账户收到正确投影且主人离群停止后续推送",
  async () => {
    const f = await guestFixture(),
      { h, room, guest } = f,
      bot = await externalBot(h);
    await change(h, room, bot);
    const mobile = original.createChatServerClient(request(h, "one:a"));
    let page = await mobile.load(room),
      ready = false;
    const release = original.subscribeChatServer({
      baseUrl: "https://objects.test",
      token: async () => "one:a",
      current: () => true,
      socket: (url) => {
        const u = new URL(url);
        return new WebSocket(
          h.url.replace("http:", "ws:") + u.pathname + u.search,
        );
      },
      ready: async () => {
        ready = true;
        return [
          { scope: `conversation:${room}`, cursor: page.snapshot.cursor },
        ];
      },
      changed: async () => {
        await mobile.refreshHistory(room);
        page = await mobile.load(room);
      },
      unavailable: () => {},
    });
    try {
      await expect.poll(() => ready).toBe(true);
      expect(
        (
          await h.call(
            `/actors/${bot}`,
            "PATCH",
            { name: "原账户新名字" },
            undefined,
            "two:a",
          )
        ).status,
      ).toBe(200);
      await expect
        .poll(() => page.snapshot.members.find((m) => m.id === bot)?.name)
        .toBe("原账户新名字");
      const before = await request(h)<{ head: string }>(
        `/changes?scope=actor:${guest}&after=0`,
      );
      await change(h, room, guest, "leave");
      const removed = await request(h)<{ head: string; changes: unknown[] }>(
        `/changes?scope=actor:${guest}&after=${before.head}`,
      );
      expect(removed.changes).toHaveLength(1);
      await guestPost(h, room, f.bot, "one:a");
      expect(
        (
          await request(h)<{ changes: unknown[] }>(
            `/changes?scope=actor:${guest}&after=${removed.head}`,
          )
        ).changes,
      ).toHaveLength(0);
    } finally {
      release();
    }
  },
);

test.skipIf(!source)(
  "Given 原stopRound与混合主人轮次 When 普通成员停止自己伙伴 Then 其他伙伴继续，停下伙伴冷恢复后也不自动续圈",
  async () => {
    const f = await guestFixture(),
      { h, room, guest, bot } = f,
      external = await externalBot(h);
    await change(h, room, external);
    await guestPost(h, room, external, "one:a", { mentions: [external, bot] });
    const e = (await claim(h, external)).data.execution as Execution;
    const desktop = original.desktopExternal(request(h), guest, [
      { id: external, externalId: "external" },
    ]);
    expect(await desktop.stopRound(room)).toEqual({ ok: true });
    expect((await finish(h, e)).data.error.code).toBe("STOP_REQUESTED");
    expect((await finish(h, e, "two:a", "cancel")).status).toBe(200);
    await h.close();
    const again = await harness(h.root),
      local = (await claim(again, bot, "one:a")).data.execution as Execution;
    expect(local.bot_id).toBe(bot);
    expect(
      (
        await again.call(
          `/conversations/${room}/executions/${local.id}`,
          "POST",
          {
            operationId: randomUUID(),
            executorId: "external-worker",
            epoch: local.epoch,
            action: "complete",
            continueDiscussion: true,
            content: [{ type: "text", text: "继续" }],
          },
          bot,
        )
      ).status,
    ).toBe(200);
    expect((await claim(again, external)).data.execution).toBeNull();
  },
);
test.skipIf(!source)(
  "Given 原stopRound全部停止 When 当前真人或伙伴管理员停止别人的执行 Then 服务核对当前角色",
  async () => {
    const f = await guestFixture(),
      { h, room, guest, human } = f,
      external = await externalBot(h);
    await change(h, room, external);
    await guestPost(h, room, external);
    const e = (await claim(h, external)).data.execution as Execution;
    expect(
      await original
        .desktopExternal(request(h, "one:a"), human)
        .stopRound(room, "all"),
    ).toEqual({ ok: true });
    expect((await finish(h, e)).data.error.code).toBe("STOP_REQUESTED");
    expect((await finish(h, e, "two:a", "cancel")).status).toBe(200);
    expect(
      (
        await h.call(`/conversations/${room}/transfer`, "POST", {
          operationId: randomUUID(),
          actorId: guest,
        })
      ).status,
    ).toBe(200);
    await guestPost(h, room, external);
    const next = (await claim(h, external)).data.execution as Execution;
    expect(
      (
        await h.call(
          `/conversations/${room}/executions/${next.id}/control`,
          "POST",
          { operationId: randomUUID(), action: "stop" },
        )
      ).status,
    ).toBe(403);
  },
);

test.skipIf(!source)(
  "Given 原stopRound选择伙伴管理员 When 真人已交接群主 Then 以自己伙伴admin身份停止外部执行且撤销角色立即拒绝",
  async () => {
    const f = await guestFixture(),
      { h, room, guest, human, bot } = f,
      external = await externalBot(h);
    await change(h, room, external);
    expect(
      (
        await h.call(`/conversations/${room}/members`, "POST", {
          operationId: randomUUID(),
          actorId: bot,
          action: "role",
          role: "admin",
        })
      ).status,
    ).toBe(200);
    await h.call(`/conversations/${room}/transfer`, "POST", {
      operationId: randomUUID(),
      actorId: guest,
    });
    await guestPost(h, room, external);
    const e = (await claim(h, external)).data.execution as Execution;
    expect(
      await original
        .desktopExternal(request(h, "one:a"), human, [
          { id: bot, externalId: "local-bot" },
        ])
        .stopRound(room, "all"),
    ).toEqual({ ok: true });
    expect((await finish(h, e)).data.error.code).toBe("STOP_REQUESTED");
    await finish(h, e, "two:a", "cancel");
    expect(
      (
        await h.call(
          `/conversations/${room}/members`,
          "POST",
          {
            operationId: randomUUID(),
            actorId: bot,
            action: "role",
            role: "member",
          },
          undefined,
          "two:a",
        )
      ).status,
    ).toBe(200);
    await guestPost(h, room, external);
    const next = (await claim(h, external)).data.execution as Execution;
    expect(
      (
        await h.call(
          `/conversations/${room}/executions/${next.id}/control`,
          "POST",
          { operationId: randomUUID(), action: "stop" },
          bot,
        )
      ).status,
    ).toBe(403);
  },
);

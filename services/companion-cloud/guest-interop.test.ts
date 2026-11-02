import { beforeAll, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  guestFixture,
  guestPost,
  guestClaim,
  guestFinish,
  grant,
} from "./guestTestHarness.ts";
import { harness } from "./testHarness.ts";
import type { Execution } from "./state.ts";
const source = process.env.OLUME_CLIENT_SOURCE;
type Request = <T>(
  route: string,
  method?: string,
  body?: unknown,
  actor?: string,
) => Promise<T>;
interface Consumer {
  ChatResponseError: new (code: string, status: number) => Error;
  desktopGuestManage(
    api: Request,
    selfId: string,
  ): {
    manage(input: {
      groupId: string;
      action: {
        type: "botAccess";
        actorId: string;
        access: "none" | "chat" | "tools";
        expectedRevision: number;
      };
    }): Promise<{ ok: boolean; errorCode?: string }>;
  };
  executionAuthority(
    api: Request,
    selfId: string,
    executorId: string,
    run: { execution: Execution },
  ): { validate(): Promise<void>; end(): void };
  registerGroupToolAuthority(
    lane: string,
    authority: {
      botId: string;
      mode: Execution["access_mode"];
      validate(): Promise<void>;
      isCurrent(): boolean;
    },
  ): () => void;
  authorizeGroupTool(
    lane: string,
    botId: string,
    operation: "read-self" | "owner-action",
  ): Promise<{ refresh(): Promise<void>; assertCurrent(): void }>;
  chatGroupLaneRouteKey(
    room: string,
    grant: { mode: string; revision: number },
  ): string;
  chatGroupThreadRouteKey(
    room: string,
    grant: { mode: string; revision: number },
    root: string,
  ): string;
}
let original: Consumer;
beforeAll(async () => {
  if (!source) return;
  execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "services/companion-cloud/verify-upstream-guest.ts",
    ],
    { cwd: process.cwd(), env: process.env, stdio: "pipe" },
  );
  original = (await import(
    path.resolve(".codex-audit/guest-consumer.mjs")
  )) as Consumer;
});
function api(h: Awaited<ReturnType<typeof harness>>, token = "one:a"): Request {
  return async <T>(
    route: string,
    method = "GET",
    body?: unknown,
    actor?: string,
  ) => {
    const response = await h.call(route, method, body, actor, token);
    if (response.status !== 200)
      throw new original.ChatResponseError(
        response.data.error.code,
        response.status,
      );
    return response.data as T;
  };
}

test.skipIf(!source)(
  "Given 原桌面manage与实时工具授权 When HTTP切换chat/tools/none和账户故障 Then chat隔离、tools不升级owner、旧授权失效且临时故障可重试",
  async () => {
    let unavailable = false;
    const f = await guestFixture({
      readAccountAuthorization: () => {
        if (unavailable) throw Error("合成故障");
        return { active: true, generation: 1 };
      },
    });
    const request = api(f.h),
      management = original.desktopGuestManage(request, f.human);
    await guestPost(f.h, f.room, f.bot);
    const chat = (await guestClaim(f.h, f.bot)).data
      .execution as unknown as Execution;
    expect(chat.access_mode).toBe("chat");
    const chatAuthority = original.executionAuthority(
      request,
      f.human,
      "guest-worker",
      { execution: chat },
    );
    const releaseChat = original.registerGroupToolAuthority("合成chat", {
      botId: f.bot,
      mode: chat.access_mode,
      validate: chatAuthority.validate,
      isCurrent: () => true,
    });
    try {
      await expect(
        original.authorizeGroupTool("合成chat", f.bot, "read-self"),
      ).rejects.toMatchObject({ code: "GROUP_AUTHORIZATION_REQUIRED" });
      await expect(chatAuthority.validate()).rejects.toMatchObject({
        code: "GROUP_AUTHORIZATION_REQUIRED",
      });
    } finally {
      releaseChat();
    }
    expect((await guestFinish(f.h, chat)).status).toBe(200);
    expect(
      await management.manage({
        groupId: f.room,
        action: {
          type: "botAccess",
          actorId: f.bot,
          access: "tools",
          expectedRevision: 1,
        },
      }),
    ).toEqual({ ok: true });
    expect(
      await management.manage({
        groupId: f.room,
        action: {
          type: "botAccess",
          actorId: f.bot,
          access: "none",
          expectedRevision: 1,
        },
      }),
    ).toMatchObject({ ok: false, errorCode: "REVISION_CONFLICT" });
    const foreign = original.desktopGuestManage(api(f.h, "two:a"), f.guest);
    expect(
      await foreign.manage({
        groupId: f.room,
        action: {
          type: "botAccess",
          actorId: f.bot,
          access: "none",
          expectedRevision: 2,
        },
      }),
    ).toMatchObject({ ok: false, errorCode: "OWNER_REQUIRED" });
    await guestPost(f.h, f.room, f.bot);
    const e = (await guestClaim(f.h, f.bot)).data
      .execution as unknown as Execution;
    const live = original.executionAuthority(request, f.human, "guest-worker", {
      execution: e,
    });
    const lane = original.chatGroupLaneRouteKey(f.room, {
      mode: e.access_mode,
      revision: e.access_revision,
    });
    expect(
      new Set(
        ["owner", "chat", "tools"].flatMap((mode) =>
          [1, 2].map((revision) =>
            original.chatGroupLaneRouteKey(f.room, { mode, revision }),
          ),
        ),
      ).size,
    ).toBe(6);
    expect(
      original.chatGroupThreadRouteKey(
        f.room,
        { mode: e.access_mode, revision: e.access_revision },
        randomUUID(),
      ),
    ).toContain(lane);
    const release = original.registerGroupToolAuthority(lane, {
      botId: f.bot,
      mode: e.access_mode,
      validate: live.validate,
      isCurrent: () => true,
    });
    try {
      const authority = await original.authorizeGroupTool(
        lane,
        f.bot,
        "read-self",
      );
      await expect(
        original.authorizeGroupTool(lane, f.bot, "owner-action"),
      ).rejects.toMatchObject({ code: "GROUP_AUTHORIZATION_REQUIRED" });
      unavailable = true;
      await expect(authority.refresh()).rejects.toMatchObject({
        code: "GROUP_AUTHORIZATION_UNAVAILABLE",
      });
      unavailable = false;
      await expect(authority.refresh()).resolves.toBeUndefined();
      await grant(f.h, f.room, f.bot, "none", 2);
      await expect(authority.refresh()).rejects.toMatchObject({
        code: "GROUP_AUTHORIZATION_REQUIRED",
      });
      await grant(f.h, f.room, f.bot, "tools", 3);
      await expect(
        original.authorizeGroupTool(lane, f.bot, "read-self"),
      ).rejects.toMatchObject({ code: "GROUP_AUTHORIZATION_REQUIRED" });
      expect((await guestFinish(f.h, e)).status).toBe(409);
    } finally {
      release();
    }
  },
);

test.skipIf(!source)(
  "Given 原工具租约校验和持久Thread请求 When 重启/账户代次变化 Then 新模式话题独立且旧上下文不可获得授权",
  async () => {
    let generation = 1;
    const options = {
      readAccountAuthorization: () => ({ active: true, generation }),
    };
    const f = await guestFixture(options);
    await grant(f.h, f.room, f.bot, "tools", 1);
    const root = (
      await guestPost(f.h, f.room, f.bot, "one:a", { mentions: [f.human] })
    ).data.id;
    expect(
      (await guestPost(f.h, f.room, f.bot, "two:a", { threadRootId: root }))
        .status,
    ).toBe(200);
    await f.h.close();
    const h = await harness(f.h.root, options);
    const e = (await guestClaim(h, f.bot)).data
      .execution as unknown as Execution;
    expect(e).toMatchObject({
      access_mode: "tools",
      access_revision: 2,
      requester_id: f.guest,
    });
    const live = original.executionAuthority(api(h), f.human, "guest-worker", {
      execution: e,
    });
    await expect(live.validate()).resolves.toBeUndefined();
    generation = 2;
    await expect(live.validate()).rejects.toMatchObject({
      code: "GROUP_AUTHORIZATION_REQUIRED",
    });
    expect(
      (
        await guestFinish(h, e, "complete", {
          content: [{ type: "text", text: "不能返回旧私密上下文" }],
        })
      ).status,
    ).toBe(409);
    expect((await guestClaim(h, f.bot)).data.execution).toBeNull();
    expect(
      (await guestPost(h, f.room, f.bot, "two:a", { threadRootId: root }))
        .status,
    ).toBe(200);
    const renewed = (await guestClaim(h, f.bot)).data
      .execution as unknown as Execution;
    expect(
      (
        await guestFinish(h, renewed, "complete", {
          content: [{ type: "text", text: "当前授权结果" }],
        })
      ).status,
    ).toBe(200);
    expect(
      (await h.call(`/conversations/${f.room}/messages?threadRootId=${root}`))
        .data,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ authorId: f.bot, threadRootId: root }),
      ]),
    );
  },
);

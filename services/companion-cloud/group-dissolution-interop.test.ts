import { beforeAll, expect, test, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { harness } from "./testHarness.ts";
import { guestFixture, guestPost } from "./guestTestHarness.ts";
import type { Execution } from "./state.ts";
const source = process.env.OLUME_CLIENT_SOURCE;
type Request = <T>(
  route: string,
  method?: string,
  body?: unknown,
  actor?: string,
) => Promise<T>;
interface Run {
  execution: Execution;
  sessionId: string;
  clientId: string;
  started: number;
}
interface Desktop {
  manage(input: {
    groupId: string;
    action: { type: "dissolve"; expectedRevision: number };
  }): Promise<{ ok: boolean; errorCode?: string }>;
  claim(actor: string): Promise<Execution>;
  track(run: Run): void;
  has(id: string): boolean;
  checkLease(run: Run): Promise<void>;
}
interface Consumer {
  ChatResponseError: new (code: string, status: number) => Error;
  desktopDissolution(
    api: Request,
    selfId: string,
    abortLane: (sessionId: string) => Promise<void>,
    retirePlanning: (roomId: string) => void,
    supported?: boolean,
  ): Desktop;
  createChatServerClient(api: Request): {
    dissolve(room: string, revision: number, operation: string): Promise<void>;
    hide(room: string, operation: string): Promise<void>;
    load(
      room: string,
    ): Promise<{ snapshot: { room: Record<string, unknown> } }>;

    lifecycleCapabilities(): { supportsDissolve: boolean };
  };
  chatRoomRow(
    room: unknown,
    snapshot: unknown,
    self: string,
  ): { chatUnread: { count: number; threadCount: number } };
  chatGroupView(
    snapshot: unknown,
    self: string,
  ): { dissolvedAt: string; archived: boolean };
}
let original: Consumer;
beforeAll(async () => {
  if (!source) return;
  execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "services/companion-cloud/verify-upstream-group-dissolution.ts",
    ],
    { cwd: process.cwd(), env: process.env, stdio: "pipe" },
  );
  original = (await import(
    path.resolve(".codex-audit/group-dissolution-consumer.mjs")
  )) as Consumer;
});

test.skipIf(!source)(
  "Given 固定原manage和checkLease When 已接受旧心跳未返回时解散 Then 合并一次后续重查并只中止一次",
  async () => {
    const room = randomUUID(),
      self = randomUUID(),
      bot = randomUUID();
    const execution: Execution = {
      id: randomUUID(),
      conversation_id: room,
      source_message_id: randomUUID(),
      requester_id: self,
      bot_id: bot,
      context_seq: "1",
      epoch: 1,
      status: "running",
      access_mode: "owner",
      access_revision: 1,
      leaseUntil: Date.now() + 60000,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const run: Run = {
      execution,
      sessionId: "synthetic-lane",
      clientId: "synthetic-input",
      started: Date.now(),
    };
    let finish: () => void = () => {},
      dissolved = false,
      checks = 0;
    const api: Request = async <T>(
      route: string,
      _method?: string,
      body?: unknown,
    ) => {
      if (route.endsWith("/snapshot"))
        return {
          room: { id: room, kind: "group" },
          members: [
            { id: self, ownerActorId: self, state: "joined", role: "owner" },
          ],
        } as T;
      if (route.endsWith("/dissolve")) {
        dissolved = true;
        return {
          revision: 2,
          dissolvedAt: new Date().toISOString(),
          dissolvedBy: self,
        } as T;
      }
      if ((body as { action?: string })?.action === "heartbeat") {
        checks++;
        if (dissolved)
          throw new original.ChatResponseError("GROUP_DISSOLVED", 409);
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
      }
      return {} as T;
    };
    const abort = vi.fn(async () => {}),
      retire = vi.fn();
    const desktop = original.desktopDissolution(api, self, abort, retire);
    desktop.track(run);
    const pending = desktop.checkLease(run);
    await expect.poll(() => checks).toBe(1);
    expect(
      await desktop.manage({
        groupId: room,
        action: { type: "dissolve", expectedRevision: 1 },
      }),
    ).toEqual({ ok: true });
    expect(abort).not.toHaveBeenCalled();
    expect(retire).toHaveBeenCalledExactlyOnceWith(room);
    finish();
    await pending;
    await expect.poll(() => abort.mock.calls.length).toBe(1);
    expect(checks).toBe(2);
    expect(desktop.has(execution.id)).toBe(false);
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
  "Given 真实HTTP执行与原管理/心跳 When 旧心跳响应在解散后才到达 Then 再查终态只中止一次且无取消规划补写",
  async () => {
    const f = await guestFixture();
    await guestPost(f.h, f.room, f.bot);
    const base = request(f.h),
      writes: Array<{ route: string; body: unknown }> = [];
    let finish: () => void = () => {},
      held = false,
      hold = false;
    const api: Request = async <T>(
      route: string,
      method?: string,
      body?: unknown,
      actor?: string,
    ) => {
      if (method === "POST") writes.push({ route, body });
      const response = await base<T>(route, method, body, actor);
      if (
        hold &&
        !held &&
        (body as { action?: string })?.action === "heartbeat"
      ) {
        held = true;
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
      }
      return response;
    };
    const abort = vi.fn(async () => {}),
      retire = vi.fn(),
      desktop = original.desktopDissolution(api, f.human, abort, retire);
    const execution = await desktop.claim(f.bot);
    expect(execution.status).toBe("running");
    const run = {
      execution,
      sessionId: "synthetic-http-lane",
      clientId: "synthetic-http-input",
      started: Date.now(),
    };
    desktop.track(run);
    hold = true;
    const pending = desktop.checkLease(run);
    await expect.poll(() => held).toBe(true);
    const snapshot = await base<{ room: { revision: number } }>(
      `/conversations/${f.room}/snapshot`,
    );
    expect(
      await desktop.manage({
        groupId: f.room,
        action: { type: "dissolve", expectedRevision: snapshot.room.revision },
      }),
    ).toEqual({ ok: true });
    expect(abort).not.toHaveBeenCalled();
    finish();
    await pending;
    await expect.poll(() => abort.mock.calls.length).toBe(1);
    expect(desktop.has(execution.id)).toBe(false);
    expect(retire).toHaveBeenCalledExactlyOnceWith(f.room);
    expect(
      writes.filter(
        (w) => (w.body as { action?: string })?.action === "heartbeat",
      ),
    ).toHaveLength(2);
    expect(writes.some((w) => w.route.endsWith("cancel-planning"))).toBe(false);
  },
);

test.skipIf(!source)(
  "Given 完整原手机dissolve与历史投影 When 回执丢失重启重试 Then 永久终态只写一次、成员历史仍可读且未读归零",
  async () => {
    const f = await guestFixture();
    let h = f.h;
    await guestPost(h, f.room, f.bot, "two:a");
    const snapshot = await request(h)<{ room: { revision: number } }>(
      `/conversations/${f.room}/snapshot`,
    );
    const guest = original.createChatServerClient(request(h, "two:a"));
    await expect(
      guest.dissolve(f.room, snapshot.room.revision, randomUUID()),
    ).rejects.toThrow("OWNER_REQUIRED");
    let lost = false;
    const writes: unknown[] = [];
    const api: Request = async <T>(
      route: string,
      method?: string,
      body?: unknown,
      actor?: string,
    ) => {
      const response = await request(h)<T>(route, method, body, actor);
      if (route.endsWith("/dissolve")) {
        writes.push(body);
        if (!lost) {
          lost = true;
          throw Error("合成丢回包");
        }
      }
      return response;
    };
    const mobile = original.createChatServerClient(api),
      operation = randomUUID();
    await expect(
      mobile.dissolve(f.room, snapshot.room.revision, operation),
    ).rejects.toThrow("合成丢回包");
    await h.close();
    h = await harness(h.root);
    await mobile.dissolve(f.room, snapshot.room.revision, operation);
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);
    expect(mobile.lifecycleCapabilities().supportsDissolve).toBe(true);
    const page = await mobile.load(f.room);
    expect(original.chatGroupView(page, f.human)).toMatchObject({
      archived: true,
      dissolvedAt: expect.any(String),
    });
    expect(
      original.chatRoomRow(page.snapshot.room, page.snapshot, f.human)
        .chatUnread,
    ).toMatchObject({ count: 0, threadCount: 0 });
    expect(page.snapshot.room.revision).toBe(snapshot.room.revision + 1);
    await mobile.hide(f.room, randomUUID());
  },
);

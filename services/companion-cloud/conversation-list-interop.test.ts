import { beforeAll, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import WebSocket from "ws";
import { harness, cleanups } from "./testHarness.ts";
import { guestFixture } from "./guestTestHarness.ts";
import type { createConversationListState } from "./upstream/chatConversationList.ts";
import type { ConversationListState } from "./conversationList.ts";
import { validateState, type State } from "./state.ts";
const source = process.env.OLUME_CLIENT_SOURCE;
type H = Awaited<ReturnType<typeof harness>>;
type Request = <T>(
  route: string,
  method?: "GET" | "POST",
  body?: unknown,
) => Promise<T>;
type List = ReturnType<typeof createConversationListState>;
interface Change {
  type: string;
  data: unknown;
}
interface Mobile {
  personalList: List;
  syncListState(force?: boolean): Promise<void>;
  resyncListState(): Promise<void>;
  hide(id: string, operation: string): Promise<void>;
  list(): Promise<Array<{ id: string }>>;
  lifecycleCapabilities(): {
    supportsListRemoval: boolean;
    supportsDissolve: boolean;
  };
}
interface Consumer {
  createChatServerClient(request: Request): Mobile;
  createConversationListState(): List;
  desktopListManage(
    api: Request,
    list: List,
    supported?: boolean,
  ): {
    manage(input: { groupId: string; action: { type: "hide" } }): Promise<{
      ok: boolean;
      errorCode?: string;
      listState?: ConversationListState;
    }>;
  };
  subscribeChatServer(options: {
    baseUrl: string;
    token(): Promise<string>;
    current(): boolean;
    socket(url: string): WebSocket;
    ready(actor: string): Promise<{ scope: string; cursor: string }>;
    changed(changes?: Change[]): void;
    unavailable(): void;
    reset?(): Promise<void>;
  }): () => void;
}
let original: Consumer;
beforeAll(async () => {
  if (!source) return;
  execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "services/companion-cloud/verify-upstream-conversation-list.ts",
    ],
    { cwd: process.cwd(), env: process.env, stdio: "pipe" },
  );
  original = (await import(
    path.resolve(".codex-audit/conversation-list-consumer.mjs")
  )) as Consumer;
});
function request(h: H, token = "one:a", calls: string[] = []): Request {
  return async <T>(route: string, method = "GET", body?: unknown) => {
    calls.push(`${method} ${route}`);
    const r = await h.call(route, method, body, undefined, token);
    if (r.status !== 200)
      throw Object.assign(Error(r.data.error.code), {
        status: r.status,
        code: r.data.error.code,
      });
    return r.data as T;
  };
}
const write = (
  h: H,
  id: string,
  hidden: boolean,
  revision: number,
  token = "one:a",
) =>
  h.call(
    `/conversations/${id}/list-state`,
    "POST",
    { operationId: randomUUID(), hidden, expectedRevision: revision },
    undefined,
    token,
  );

test.skipIf(!source)(
  "Given 原桌面manage与完整手机消费者 When HTTP隐藏/恢复/离群重启 Then 能力独立且真实入口无需快照",
  async () => {
    const f = await guestFixture(),
      calls: string[] = [];
    const api = request(f.h, "one:a", calls),
      mobile = original.createChatServerClient(request(f.h, "one:b"));
    const projection = original.createConversationListState(),
      desktop = original.desktopListManage(api, projection);
    await mobile.syncListState();
    expect(mobile.lifecycleCapabilities()).toMatchObject({
      supportsListRemoval: true,
      supportsDissolve: false,
    });
    expect(await mobile.list()).toContainEqual(
      expect.objectContaining({ id: f.room }),
    );
    expect(
      await desktop.manage({ groupId: f.room, action: { type: "hide" } }),
    ).toMatchObject({
      ok: true,
      listState: { conversationId: f.room, hidden: true, revision: 1 },
    });
    expect(calls.some((p) => p.includes("snapshot"))).toBe(false);
    const changes = await request(
      f.h,
      "one:b",
    )<{ changes: Change[] }>(`/changes?scope=actor:${f.human}&after=0`);
    for (const c of changes.changes)
      if (c.type === "conversation.list.changed")
        mobile.personalList.merge(c.data);
    expect(await mobile.list()).toEqual([]);
    const guest = original.createChatServerClient(request(f.h, "two:a"));
    await guest.syncListState();
    expect(await guest.list()).toContainEqual(
      expect.objectContaining({ id: f.room }),
    );
    await projection.setHidden(api, f.room, false, randomUUID());
    await mobile.resyncListState();
    expect(await mobile.list()).toContainEqual(
      expect.objectContaining({ id: f.room }),
    );
    expect(
      (
        await f.h.call(
          `/conversations/${f.room}/members`,
          "POST",
          { operationId: randomUUID(), actorId: f.guest, action: "leave" },
          undefined,
          "two:a",
        )
      ).status,
    ).toBe(200);
    const trace: string[] = [];
    const departed = original.createChatServerClient(
      request(f.h, "two:a", trace),
    );
    await departed.hide(f.room, randomUUID());
    expect(departed.personalList.hidden(f.room)).toBe(true);
    expect(trace.some((p) => p.includes("snapshot"))).toBe(false);
    await f.h.close();
    const restored = await harness(f.h.root);
    const after = original.createChatServerClient(request(restored, "two:a"));
    await after.syncListState();
    expect(after.personalList.hidden(f.room)).toBe(true);
    expect(await after.list()).toEqual([]);
  },
);

test.skipIf(!source)(
  "Given 原投影写入丢响应或CAS冲突 When 重启与重试 Then 不乐观隐藏且按最新修订重读",
  async () => {
    const f = await guestFixture();
    const base = request(f.h);
    const personal = original.createConversationListState();
    let lose = true;
    const flaky: Request = async <T>(
      route: string,
      method?: "GET" | "POST",
      body?: unknown,
    ) => {
      const response = await base<T>(route, method, body);
      if (method === "POST" && lose) {
        lose = false;
        throw Error("合成丢回包");
      }
      return response;
    };
    await expect(
      personal.setHidden(flaky, f.room, true, randomUUID()),
    ).rejects.toThrow("合成丢回包");
    expect(personal.hidden(f.room)).toBe(false);
    await f.h.close();
    const restored = await harness(f.h.root);
    const trace: string[] = [];
    await personal.setHidden(
      request(restored, "one:a", trace),
      f.room,
      true,
      randomUUID(),
    );
    expect(personal.hidden(f.room)).toBe(true);
    expect(trace.every((p) => p.startsWith("GET"))).toBe(true);
    expect((await write(restored, f.room, false, 1)).status).toBe(200);
    let intervene = true;
    const conflict: Request = async <T>(
      route: string,
      method?: "GET" | "POST",
      body?: unknown,
    ) => {
      if (method === "POST" && intervene) {
        intervene = false;
        await write(restored, f.room, true, 2, "one:b");
        await write(restored, f.room, false, 3, "one:b");
      }
      return request(restored)<T>(route, method, body);
    };
    await expect(
      personal.setHidden(conflict, f.room, true, randomUUID()),
    ).rejects.toThrow("REVISION_CONFLICT");
    expect(personal.hidden(f.room)).toBe(false);
    await personal.setHidden(request(restored), f.room, true, randomUUID());
    expect(personal.get(f.room)).toMatchObject({ hidden: true, revision: 5 });
    const unsupported = original.desktopListManage(
      request(restored),
      personal,
      false,
    );
    expect(
      await unsupported.manage({ groupId: f.room, action: { type: "hide" } }),
    ).toEqual({ ok: false, errorCode: "LIFECYCLE_UNAVAILABLE" });
  },
);

test.skipIf(!source)(
  "Given 原手机订阅器与真实WS When 跨设备隐藏/恢复及断线 Then 同账号事件胜过旧读页且重连重读",
  async () => {
    const f = await guestFixture();
    const api = request(f.h, "one:b"),
      personal = original.createConversationListState();
    await write(f.h, f.room, false, 0);
    await personal.sync(api);
    const sockets: WebSocket[] = [];
    let ready = 0;
    const dispose = original.subscribeChatServer({
      baseUrl: "https://synthetic.invalid",
      token: async () => "one:b",
      current: () => true,
      socket: (url) => {
        expect(url).toBe("wss://synthetic.invalid/v1/ws");
        // 仅把TLS传输边界替换为合成loopback；鉴权和所有WS帧仍由原代码与真实服务处理。
        const ws = new WebSocket(f.h.url.replace("http", "ws") + "/v1/ws");
        sockets.push(ws);
        return ws;
      },
      ready: async (actor) => {
        expect(actor).toBe(f.human);
        await personal.sync(api);
        ready++;
        return { scope: `actor:${actor}`, cursor: "0" };
      },
      changed: (changes) => {
        for (const c of changes ?? [])
          if (c.type === "conversation.list.changed") personal.merge(c.data);
      },
      unavailable: () => {},
    });
    cleanups.push(async () => dispose());
    await expect.poll(() => ready).toBe(1);
    let finish: (value: unknown) => void = () => {};
    const delayed: Request = <T>() =>
      new Promise<T>((resolve) => {
        finish = (value) => resolve(value as T);
      });
    const reading = personal.sync(delayed);
    expect((await write(f.h, f.room, true, 1)).status).toBe(200);
    await expect.poll(() => personal.hidden(f.room)).toBe(true);
    finish([{ conversationId: f.room, hidden: false, revision: 1 }]);
    await reading;
    expect(personal.hidden(f.room)).toBe(true);
    sockets[0]!.terminate();
    expect((await write(f.h, f.room, false, 2)).status).toBe(200);
    await expect.poll(() => ready, { timeout: 4000 }).toBe(2);
    await expect.poll(() => personal.hidden(f.room)).toBe(false);
    expect(personal.get(f.room)?.revision).toBe(3);
  },
);

test.skipIf(!source)(
  "Given actor游标过期 When 原订阅器收到RESET_REQUIRED Then 完成旧扫描后新扫描再按head续订",
  async () => {
    const f = await guestFixture();
    await write(f.h, f.room, true, 0);
    await f.h.close();
    const state = JSON.parse(
      await readFile(path.join(f.h.root, "state.json"), "utf8"),
    ) as State;
    const owner = Object.values(state.owners).find(
      (o) => o.human.id === f.human,
    )!;
    owner.changes = [{ ...owner.changes.at(-1)!, seq: "2050" }];
    owner.seq = 2050;
    validateState(state);
    await writeFile(path.join(f.h.root, "state.json"), JSON.stringify(state));
    const restored = await harness(f.h.root),
      trace: string[] = [],
      api = request(restored, "one:b", trace);
    const personal = original.createConversationListState();
    let finish: (value: unknown) => void = () => {};
    const old = personal.sync(
      <T>() =>
        new Promise<T>((resolve) => {
          finish = (value) => resolve(value as T);
        }),
    );
    const frames: Array<{ type: string; after?: string }> = [];
    let resets = 0;
    const dispose = original.subscribeChatServer({
      baseUrl: "https://synthetic.invalid",
      token: async () => "one:b",
      current: () => true,
      socket: () => {
        const ws = new WebSocket(restored.url.replace("http", "ws") + "/v1/ws");
        const send = ws.send.bind(ws);
        ws.send = ((data: WebSocket.RawData | string) => {
          frames.push(
            JSON.parse(data.toString()) as { type: string; after?: string },
          );
          send(data);
        }) as WebSocket["send"];
        return ws;
      },
      ready: async (actor) => ({ scope: `actor:${actor}`, cursor: "1" }),
      changed: (changes) => {
        for (const c of changes ?? [])
          if (c.type === "conversation.list.changed") personal.merge(c.data);
      },
      reset: async () => {
        resets++;
        await personal.resync(api);
      },
      unavailable: () => {},
    });
    cleanups.push(async () => dispose());
    await expect.poll(() => resets).toBe(1);
    expect(frames.filter((f) => f.type === "subscribe")).toHaveLength(1);
    finish([]);
    await old;
    await expect
      .poll(() =>
        frames.some((f) => f.type === "subscribe" && f.after === "2050"),
      )
      .toBe(true);
    expect(personal.hidden(f.room)).toBe(true);
    expect(trace).toEqual(["GET /conversation-list-state?limit=100"]);
    expect((await write(restored, f.room, false, 1)).status).toBe(200);
    await expect.poll(() => personal.hidden(f.room)).toBe(false);
  },
);

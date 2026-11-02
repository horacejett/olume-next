import { expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { harness, setup } from "./testHarness.ts";
const source = process.env.OLUME_CLIENT_SOURCE;
type Request = <T>(
  route: string,
  method?: string,
  body?: unknown,
  actor?: string,
) => Promise<T>;
interface View {
  id: string;
  seq: string;
  reactions?: Array<{ emoji: string; count: number; me: boolean }>;
}
interface Snapshot {
  room: { id: string };
  messages: View[];
  cursor: string;
}
interface Batch {
  cursor: string;
  changes: unknown[];
}
interface Consumer {
  consumer(
    api: Request,
    selfId?: string,
  ): {
    react(input: {
      groupId: string;
      messageId: string;
      emoji: string;
      present: boolean;
    }): Promise<{ ok: boolean }>;
    reactors(input: {
      groupId: string;
      messageId: string;
      emoji: string;
    }): Promise<{
      ok: boolean;
      reactors: Array<{
        actorId: string;
        name: string;
        isSelf: boolean;
        formerMember: boolean;
      }>;
    }>;
  };
  createChatHistory(input: {
    api: Request;
    store: {
      read(room: string): Promise<unknown>;
      write(room: string, state: unknown): Promise<void>;
    };
    current(): boolean;
    newGeneration(): string;
  }): {
    snapshot(room: string): Promise<Snapshot>;
    page(room: string, query: URLSearchParams): Promise<View[]>;
    receive(
      room: string,
      batch: Batch,
      after?: string,
    ): Promise<string | undefined>;
    reconnect(): void;
  };
}

test.skipIf(!source)(
  "Given 原react/reactors与完整历史缓存 When HTTP修改/重连/成员撤销 Then 聚合和历史身份按当前权限恢复",
  async () => {
    execFileSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "services/companion-cloud/verify-upstream-reactions.ts",
      ],
      { cwd: process.cwd(), env: process.env, stdio: "pipe" },
    );
    const upstream = (await import(
      path.join(process.cwd(), ".codex-audit/reaction-consumer.mjs")
    )) as Consumer;
    const h = await harness();
    const { human, bot } = await setup(h);
    const room = (
      await h.call("/conversations", "POST", {
        operationId: randomUUID(),
        kind: "group",
        name: "原反应入口",
        participants: [bot],
      })
    ).data.id;
    const invite = (
      await h.call(`/conversations/${room}/invite-links`, "POST", {
        operationId: randomUUID(),
      })
    ).data as unknown as { token: string };
    await h.call(
      "/invite-links/accept",
      "POST",
      { operationId: randomUUID(), token: invite.token },
      undefined,
      "two:a",
    );
    const guest = (await h.call("/me", "GET", undefined, undefined, "two:a"))
      .data.actor.id;
    const message = (
      await h.call(`/conversations/${room}/messages`, "POST", {
        operationId: randomUUID(),
        content: [{ type: "text", text: "原缓存反应" }],
        mentions: [human],
      })
    ).data.id;
    const request =
      (token: string): Request =>
      async <T>(
        route: string,
        method = "GET",
        body?: unknown,
        actor?: string,
      ) => {
        const response = await h.call(route, method, body, actor, token);
        if (response.status >= 400)
          throw Object.assign(Error(response.data.error.code), {
            code: response.data.error.code,
          });
        return response.data as T;
      };
    const host = upstream.consumer(request("one:a"), human),
      other = upstream.consumer(request("two:a"), guest);
    const rows = new Map<string, unknown>();
    const cache = upstream.createChatHistory({
      api: request("two:a"),
      store: {
        read: async (id) => rows.get(id),
        write: async (id, state) => {
          if (state === null) rows.delete(id);
          else rows.set(id, structuredClone(state));
        },
      },
      current: () => true,
      newGeneration: randomUUID,
    });
    const initial = await cache.snapshot(room);
    expect(initial.messages[0]!.reactions).toBeUndefined();
    expect(
      await host.react({
        groupId: room,
        messageId: message,
        emoji: "🎉",
        present: true,
      }),
    ).toEqual({ ok: true });
    expect(
      await other.react({
        groupId: room,
        messageId: message,
        emoji: "🎉",
        present: true,
      }),
    ).toEqual({ ok: true });
    cache.reconnect();
    const recovered = await cache.snapshot(room);
    expect(recovered.messages[0]!.reactions).toEqual([
      { emoji: "🎉", count: 2, me: true },
    ]);
    const listed = await host.reactors({
      groupId: room,
      messageId: message,
      emoji: "🎉",
    });
    expect(listed.ok).toBe(true);
    expect(listed.reactors.map((r) => r.actorId).sort()).toEqual(
      [human, guest].sort(),
    );
    expect(listed.reactors.find((r) => r.actorId === human)?.isSelf).toBe(true);
    expect(
      await host.react({
        groupId: room,
        messageId: message,
        emoji: "🎉",
        present: false,
      }),
    ).toEqual({ ok: true });
    const batch = await request("two:a")<Batch>(
      `/changes?scope=conversation:${room}&after=${recovered.cursor}`,
    );
    await cache.receive(room, batch, recovered.cursor);
    expect((await cache.snapshot(room)).messages[0]!.reactions).toEqual([
      { emoji: "🎉", count: 1, me: true },
    ]);
    await h.call(`/conversations/${room}/members`, "POST", {
      operationId: randomUUID(),
      actorId: guest,
      action: "remove",
    });
    const historical = await host.reactors({
      groupId: room,
      messageId: message,
      emoji: "🎉",
    });
    expect(
      historical.reactors.find((r) => r.actorId === guest)?.formerMember,
    ).toBe(true);
    cache.reconnect();
    await expect(cache.snapshot(room)).rejects.toThrow("NOT_MEMBER");
    expect(rows.has(room)).toBe(false);
  },
);

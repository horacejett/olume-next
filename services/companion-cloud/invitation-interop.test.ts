import { expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { build } from "esbuild";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { harness, setup, cleanups } from "./testHarness.ts";
import { pinnedClient } from "./pinnedClient.ts";
const source = process.env.OLUME_CLIENT_SOURCE;
const baseline = "727afb1ad6902176e2ec55254154b900c489a998";
type Request = <T>(
  route: string,
  method?: string,
  body?: unknown,
  actor?: string,
  retried?: boolean,
  expected?: number,
) => Promise<T>;
interface Reply {
  ok: boolean;
  groupId?: string;
  link?: string;
  joined?: boolean;
  revoked?: boolean;
  errorCode?: string;
}
interface Consumer {
  desktop(deps: { api: Request; selfId: string }): {
    createInvite(input: { groupId: string; clientId: string }): Promise<Reply>;
    previewInvite(input: { link: string }): Promise<Reply>;
    acceptInvite(input: { link: string; clientId: string }): Promise<Reply>;
    revokeInvite(input: {
      groupId: string;
      link: string;
      clientId: string;
    }): Promise<Reply>;
  };
  createChatServerClient(api: Request): {
    send(
      room: string,
      input: {
        clientId: string;
        text: string;
        mentions: { all: boolean; botIds: string[] };
      },
    ): Promise<{ id: string }>;
    load(room: string): Promise<{ messages: Array<{ authorId: string }> }>;
  };
}

test.skipIf(!source)(
  "Given v121 原四个邀请入口与完整手机消费者 When 两账号加入/发言/撤销 Then 实际HTTP互通且不转发到链接域名",
  async () => {
    const raw = execFileSync(
      "git",
      ["show", `${baseline}:apps/desktop/src/main/maker-ipc/chatServer.ts`],
      { cwd: source, encoding: "utf8" },
    );
    const between = (from: string, to: string) => {
      const start = raw.indexOf(from),
        end = raw.indexOf(to, start + from.length);
      expect(start).toBeGreaterThan(0);
      expect(end).toBeGreaterThan(start);
      return raw.slice(start, end);
    };
    const helper = between(
      "  const result = async <T>",
      "  // Keep the recipients once a Thread POST",
    );
    const methods = between("    createInvite: input =>", "\n  };\n  /**");
    const management = between(
      "  function managementActor(",
      "  function localBot(",
    );
    const snapshot = between(
      "  async function groupSnapshot(",
      "  /** Notification landing",
    );
    await mkdir(path.join(process.cwd(), ".codex-audit"), { recursive: true });
    const dir = await mkdtemp(
      path.join(process.cwd(), ".codex-audit/invitation-consumer-"),
    );
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const built = await build({
      stdin: {
        loader: "ts",
        resolveDir: source,
        contents: `
    import {z} from 'zod';
    import {parseChatInvitationToken} from '@cindy/device-link/chatInvitation';
    export {createChatServerClient} from ${JSON.stringify(path.join(source!, "apps/mobile/src/chat/chatServerClient.ts"))};
    export function desktop({api,selfId}) {
      ${between("const id =", "\n")}
      const rooms=new Map(), subscribe=()=>{}, changed=()=>{};
      const missingGroupCode=code=>code;
      const readSnapshot=id=>api('/conversations/'+id+'/snapshot');
      const isGroupRoom=room=>room.kind==='group';
      class ChatResponseError extends Error {}
      ${helper}
      ${snapshot}
      ${management}
      return {${methods}};
    }
  `,
      },
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      plugins: [pinnedClient(source!, baseline)],
    });
    const file = path.join(dir, "consumer.mjs");
    await writeFile(file, built.outputFiles![0]!.text);
    const client = (await import(file)) as Consumer;
    const h = await harness();
    const { human, bot } = await setup(h);
    const guest = (await h.call("/me", "GET", undefined, undefined, "two:a"))
      .data.actor.id;
    const urls: string[] = [];
    const transport =
      (token: string): Request =>
      async <T>(
        route: string,
        method = "GET",
        body?: unknown,
        actor?: string,
        _retried?: boolean,
        expected?: number,
      ) => {
        urls.push(route);
        const result = await h.call(route, method, body, actor, token);
        if (result.status >= 400) throw Error(result.data.error.code);
        if (expected !== undefined && expected !== result.status)
          throw Error("CHAT_RESPONSE_INVALID");
        return result.data as T;
      };
    const host = client.desktop({ api: transport("one:a"), selfId: human });
    const other = client.desktop({ api: transport("two:a"), selfId: guest });
    const room = (
      await h.call("/conversations", "POST", {
        operationId: randomUUID(),
        kind: "group",
        name: "原入口共享",
        participants: [bot],
      })
    ).data.id;
    const invite = await host.createInvite({
      groupId: room,
      clientId: randomUUID(),
    });
    expect(invite.ok).toBe(true);
    const token = invite.link!.split("/").at(-1)!;
    const link = `https://device-link.other-region.example/chat-invite/join#${token}?app=cindycn`;
    expect(await other.previewInvite({ link })).toMatchObject({
      ok: true,
      joined: false,
      groupId: room,
    });
    const join = { link, clientId: randomUUID() };
    expect(await other.acceptInvite(join)).toEqual({ ok: true, groupId: room });
    expect(await other.acceptInvite(join)).toEqual({ ok: true, groupId: room });
    expect(await other.previewInvite({ link })).toMatchObject({
      ok: true,
      joined: true,
    });
    const mobile = client.createChatServerClient(transport("two:a"));
    const sent = await mobile.send(room, {
      clientId: randomUUID(),
      text: "原手机真人发言",
      mentions: { all: false, botIds: [] },
    });
    expect(sent.id).toBeTruthy();
    expect((await mobile.load(room)).messages).toEqual([
      expect.objectContaining({ authorId: guest, origin: "user" }),
      expect.objectContaining({ authorId: guest, origin: "system" }),
    ]);
    expect(
      await other.revokeInvite({ groupId: room, link, clientId: randomUUID() }),
    ).toEqual({ ok: false, errorCode: "ROLE_REQUIRED" });
    expect(
      await host.revokeInvite({ groupId: room, link, clientId: randomUUID() }),
    ).toEqual({ ok: true, revoked: true });
    expect(await other.previewInvite({ link })).toEqual({
      ok: false,
      errorCode: "INVITATION_UNAVAILABLE",
    });
    expect(
      urls.every((url) => url.startsWith("/") && !url.includes(token)),
    ).toBe(true);
  },
);

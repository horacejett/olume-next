import { expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { build } from "esbuild";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { harness, setup, cleanups } from "./testHarness.ts";
import { pinnedClient } from "./pinnedClient.ts";

const source = process.env.OLUME_CLIENT_SOURCE;
const baseline = "727afb1ad6902176e2ec55254154b900c489a998";
interface Execution {
  id: string;
  epoch: number;
  bot_id: string;
  conversation_id: string;
}
interface Snapshot {
  room: { id: string; revision: number };
  members: Array<{ id: string; state: string; role: string }>;
}
type Request = <T>(
  route: string,
  method?: string,
  body?: unknown,
  actor?: string,
) => Promise<T>;
interface Consumers {
  desktop(deps: {
    api: Request;
    actors: Array<{ id: string; externalId: string; kind: string }>;
    selfId: string;
  }): {
    createGroup(input: {
      name: string;
      botIds: string[];
    }): Promise<{ ok: boolean; groupId: string }>;
    updateGroup(input: {
      groupId: string;
      replyMode?: string;
      speakingMode?: string;
    }): Promise<unknown>;
    setMembers(input: { groupId: string; botIds: string[] }): Promise<unknown>;
    claim(actor: string): Promise<Execution | null>;
    updateExecution(
      run: { execution: Execution },
      action: string,
      extra?: Record<string, unknown>,
    ): Promise<unknown>;
  };
  createChatServerClient(api: Request): {
    groupSettings(
      room: string,
    ): Promise<{ snapshot: Snapshot; manager: { id: string } }>;
    manageGroup(
      room: string,
      manager: string,
      action: { type: string; expectedRevision?: number; description?: string },
      operation: string,
    ): Promise<unknown>;
    send(
      room: string,
      input: {
        clientId: string;
        text: string;
        mentions: { all: boolean; botIds: string[] };
      },
    ): Promise<{ id: string }>;
    load(room: string): Promise<{
      messages: Array<{ authorId: string; content: Array<{ text?: string }> }>;
      snapshot: Snapshot;
    }>;
    stop(room: string, operation: string): Promise<void>;
  };
}

test.skipIf(!source)(
  "Given 固定 v121 Desktop 群入口与完整 Mobile client When 建群、设置、手机发言、电脑领取交付和停止 Then 合成 HTTP 闭环",
  async () => {
    const raw = execFileSync(
      "git",
      ["show", `${baseline}:apps/desktop/src/main/maker-ipc/chatServer.ts`],
      { cwd: source, encoding: "utf8" },
    );
    const between = (from: string, to: string) => {
      const start = raw.indexOf(from);
      const end = raw.indexOf(to, start + from.length);
      expect(start).toBeGreaterThan(0);
      expect(end).toBeGreaterThan(start);
      return raw.slice(start, end);
    };
    // 原闭包中的这些入口保持逐字不变，只注入登记/本机偏好与传输依赖。
    const groupSchema = between("const groupInput =", "\n");
    const idSchema = between("const id =", "\n");
    const properties = [
      between(
        "    createGroup: input =>",
        "    sendMessage: (input, origin) =>",
      ),
      between("    updateGroup: input =>", "    // Stop stops what is yours"),
      between("    setMembers: input =>", "    deleteGroup: groupId =>"),
    ].join("\n");
    const management = between(
      "  function managementActor(",
      "  function localBot(",
    );
    const claim = between(
      "  async function claim(actorId:",
      "  /**\n   * A busy companion",
    );
    const update = between(
      "  async function updateExecution(",
      "  async function validateExecutionAuthority(",
    );
    await mkdir(path.join(process.cwd(), ".codex-audit"), { recursive: true });
    const temp = await mkdtemp(
      path.join(process.cwd(), ".codex-audit/group-consumer-"),
    );
    cleanups.push(() => rm(temp, { recursive: true, force: true }));
    const result = await build({
      stdin: {
        loader: "ts",
        resolveDir: source,
        contents: `
      import { z } from 'zod';
      import { randomUUID } from 'node:crypto';
      export { createChatServerClient } from ${JSON.stringify(path.join(source!, "apps/mobile/src/chat/chatServerClient.ts"))};
      export function desktop(deps) {
        const { api, actors, selfId } = deps;
        ${idSchema}
        ${groupSchema}
        const safe=run=>run(), register=async()=>{}, beginUpgrade=()=>{}, changed=()=>{}, subscribe=()=>{};
        const resolveGroup=async id=>id, groupSnapshot=id=>api('/conversations/'+id+'/snapshot');
        const workspaces=()=>({read:()=>null,save:()=>{}}), autoContinuePlans=()=>{};
        const executorId='consumer-worker', directRoomClaims=false;
        let memberJoinedClaims=false;
        class ChatResponseError extends Error {}
        ${management}
        ${claim}
        ${update}
        return { ${properties} claim, updateExecution };
      }
    `,
      },
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      plugins: [pinnedClient(source!, baseline)],
    });
    const file = path.join(temp, "consumer.mjs");
    await writeFile(file, result.outputFiles![0]!.text);
    const consumers = (await import(file)) as Consumers;
    const h = await harness();
    const { human, bot } = await setup(h);
    const second = (
      await h.call("/actors", "POST", {
        operationId: "other",
        kind: "bot",
        externalId: "other",
        name: "第二伙伴",
      })
    ).data.id;
    await h.call(`/actors/${second}`, "PATCH", {
      homeDeviceId: "a",
      expectedHomeDeviceId: null,
    });
    const request: Request = async <T>(
      route: string,
      method = "GET",
      body?: unknown,
      actor?: string,
    ) => {
      const response = await h.call(route, method, body, actor);
      if (response.status >= 400)
        throw Object.assign(Error(response.data.error.code), {
          status: response.status,
          code: response.data.error.code,
        });
      return response.data as T;
    };
    const desktop = consumers.desktop({
      api: request,
      selfId: human,
      actors: [
        { id: bot, kind: "bot", externalId: "local-bot" },
        { id: second, kind: "bot", externalId: "other" },
      ],
    });
    const mobile = consumers.createChatServerClient(request);
    const created = await desktop.createGroup({
      name: "原入口群",
      botIds: ["local-bot", "other"],
    });
    expect(created.ok).toBe(true);
    const room = created.groupId;
    await desktop.updateGroup({
      groupId: room,
      replyMode: "mentioned",
      speakingMode: "sequential",
    });
    const settings = await mobile.groupSettings(room);
    expect(settings.manager.id).toBe(human);
    await mobile.manageGroup(
      room,
      settings.manager.id,
      {
        type: "update",
        expectedRevision: settings.snapshot.room.revision,
        description: "手机设置背景",
      },
      "settings",
    );
    const input = {
      clientId: "mobile-send",
      text: "请依次回答",
      mentions: { all: false, botIds: [bot, second] },
    };
    const posted = await mobile.send(room, input);
    expect((await mobile.send(room, input)).id).toBe(posted.id);
    expect(await desktop.claim(second)).toBeNull();
    const first = (await desktop.claim(bot))!;
    expect(first).not.toBeNull();
    await desktop.updateExecution({ execution: first }, "heartbeat");
    await desktop.updateExecution({ execution: first }, "complete", {
      content: [{ type: "text", text: "原更新函数交付" }],
      continueDiscussion: false,
    });
    const page = await mobile.load(room);
    expect(
      page.messages.some(
        (m) =>
          m.authorId === bot &&
          m.content.some((b) => b.text === "原更新函数交付"),
      ),
    ).toBe(true);
    const next = (await desktop.claim(second))!;
    await mobile.stop(room, "mobile-stop");
    await expect(
      desktop.updateExecution({ execution: next }, "complete", {
        content: [{ type: "text", text: "迟到" }],
      }),
    ).rejects.toThrow("STOP_REQUESTED");
    await desktop.updateExecution({ execution: next }, "cancel");
    await expect(
      desktop.updateExecution({ execution: next }, "complete"),
    ).rejects.toThrow("STALE_EXECUTOR");
    await desktop.setMembers({ groupId: room, botIds: ["local-bot"] });
    const removed = await mobile.groupSettings(room);
    expect(
      removed.snapshot.members.find((member) => member.id === second)?.state,
    ).toBe("removed");
    await desktop.setMembers({ groupId: room, botIds: ["local-bot", "other"] });
    expect(
      (await mobile.groupSettings(room)).snapshot.members.find(
        (member) => member.id === second,
      )?.state,
    ).toBe("joined");
  },
);

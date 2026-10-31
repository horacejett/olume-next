import { expect, test } from "vitest";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import path from "node:path";
import WebSocket from "ws";
import { harness, cleanups } from "./testHarness.ts";
// 指向固定正式客户端 checkout；读取源码并执行其真实消费函数，不启动客户端或读取用户目录。
const clientRoot = process.env.OLUME_CLIENT_SOURCE;
test.skipIf(!clientRoot)(
  "Given 固定真实 Desktop/Mobile 消费者 When 连接合成服务器 Then 登记/建房/发信/读历史兼容",
  async () => {
    const { execFileSync } = await import("node:child_process");
    // 工作目录可前进；被实际调用的公开消费者及其共享依赖必须与固定提交逐字一致。
    expect(
      execFileSync(
        "git",
        [
          "diff",
          "53ff7082bd52481f3724e633eee6d7cfb0dac713",
          "--",
          "apps/mobile/src/chat",
          "apps/desktop/src/main/companion-cloud",
          "apps/desktop/src/main/localDb/conversationSearch.pure.ts",
          "apps/desktop/src/main/utils/atomicWriteFile.ts",
          "apps/desktop/src/shared/imMessageSource.ts",
          "apps/desktop/src/shared/interruptedTurn.ts",
          "packages/maker-shared",
        ],
        { cwd: clientRoot, encoding: "utf8" },
      ),
    ).toBe("");
    type Api = <T>(
      route: string,
      method?: string,
      data?: unknown,
      actorId?: string,
    ) => Promise<T>;
    interface MobileClient {
      me(): Promise<string>;
      capabilities(): Promise<{ companionHome: boolean }>;
      companionRoom(
        actorId: string,
        name: string,
        hash: (text: string) => Promise<string>,
      ): Promise<string>;
      send(
        room: string,
        input: {
          clientId: string;
          text: string;
          mentions: { all: boolean; botIds: string[] };
        },
      ): Promise<unknown>;
      history(
        room: string,
      ): Promise<{ messages: Array<{ content: Array<{ text: string }> }> }>;
    }
    interface MobileModule {
      createChatServerClient(api: Api): MobileClient;
    }
    interface HomeModule {
      registerCompanionHomes(input: {
        api: Api;
        selfDeviceId: string;
        actors: Array<{
          id: string;
          kind: string;
          externalId: string;
          homeDeviceId: null;
        }>;
        botIds: string[];
        isDemoted: () => boolean;
      }): Promise<void>;
    }
    interface RoomModule {
      readTranscriptPage(
        api: Api,
        room: string,
        bot: string,
      ): Promise<{ messages: Array<{ role: string; text: string }> }>;
    }
    const { build } = await import("esbuild");
    const { writeFile, readFile } = await import("node:fs/promises");
    const entries = [
      "apps/mobile/src/chat/chatServerClient.ts",
      "apps/desktop/src/main/companion-cloud/homes.ts",
      "apps/desktop/src/main/companion-cloud/room.ts",
      "apps/desktop/src/main/companion-cloud/directRoom.ts",
      "apps/desktop/src/main/companion-cloud/mirror.ts",
      "apps/desktop/src/main/companion-cloud/state.ts",
      "apps/mobile/src/chat/chatServerSubscription.ts",
    ];
    const built = await build({
      stdin: {
        contents: entries
          .map(
            (entry, index) =>
              `import * as m${index} from ${JSON.stringify(path.join(clientRoot!, entry))}; export {m${index}};`,
          )
          .join("\n"),
        resolveDir: clientRoot,
      },
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      metafile: true,
    });
    // 对实际 bundle 读取的每个仓库源码做字节核验，包含传递依赖。
    for (const file of Object.keys(built.metafile!.inputs)) {
      const absolute = path.resolve(file);
      if (
        !absolute.startsWith(clientRoot! + path.sep) ||
        file.includes("node_modules")
      )
        continue;
      const relative = path.relative(clientRoot!, absolute);
      expect(await readFile(absolute)).toEqual(
        execFileSync(
          "git",
          ["show", `53ff7082bd52481f3724e633eee6d7cfb0dac713:${relative}`],
          { cwd: clientRoot, maxBuffer: 10 * 1024 * 1024 },
        ),
      );
    }
    await mkdir(path.join(process.cwd(), ".codex-audit"), { recursive: true });
    const bundleDir = await mkdtemp(
      path.join(process.cwd(), ".codex-audit/consumer-"),
    );
    cleanups.push(() => rm(bundleDir, { recursive: true, force: true }));
    const bundle = path.join(bundleDir, "client.mjs");
    await writeFile(bundle, built.outputFiles![0]!.text);
    const modules = await import(bundle);
    const mobile = modules.m0 as MobileModule;
    const homes = modules.m1 as HomeModule;
    const transcript = modules.m2 as RoomModule;
    interface MirrorRow {
      id: string;
      clientId: string;
      role: string;
      content: string;
      agentMeta: null;
      createdAt: number;
    }
    interface MirrorModule {
      createCompanionMirror(input: {
        api: Api;
        state: unknown;
        humanActorId: () => string;
        canonicalSession: () => Promise<string>;
        rowsAfter: (
          _session: string,
          cursor: { createdAt: number; id: string },
          limit: number,
        ) => Promise<MirrorRow[]>;
        latestRows: () => Promise<MirrorRow[]>;
      }): { syncBot(bot: string, actor: string, name: string): Promise<void> };
    }
    interface StateModule {
      createCompanionCloudState(input: {
        filePath: string;
        io: {
          read: () => string | null;
          write: (_path: string, contents: string) => void;
        };
      }): unknown;
    }
    interface DirectModule {
      DIRECT_ROOM_COMPLETION: { continueDiscussion: false };
      deliverDirectRoomMessage(input: {
        api: Api;
        roomId: string;
        executionId: string;
        sourceMessageId: string;
        humanActorId: string;
        botId: string;
        beforeDeliver: () => Promise<void>;
        deliver: (
          bot: string,
          text: string,
          clientId: string,
        ) => Promise<{ ok: true }>;
      }): Promise<string>;
    }
    interface SubscriptionModule {
      subscribeChatServer(input: {
        baseUrl: string;
        token: () => Promise<string>;
        current: () => boolean;
        socket: (url: string) => unknown;
        ready: (
          actor: string,
        ) => Promise<Array<{ scope: string; cursor: string }>>;
        changed: (changes?: Array<{ type: string }>) => void;
        unavailable: () => void;
        available: () => void;
      }): () => void;
    }
    const direct = modules.m3 as DirectModule;
    const mirrorModule = modules.m4 as MirrorModule;
    const stateModule = modules.m5 as StateModule;
    const subscription = modules.m6 as SubscriptionModule;
    const h = await harness();
    const calls: Array<{ route: string; method: string; actorId?: string }> =
      [];
    const api: Api = async <T>(
      route: string,
      method = "GET",
      data?: unknown,
      actorId?: string,
    ) => {
      calls.push({ route, method, actorId });
      const result = await h.call(route, method, data, actorId);
      if (result.status >= 400)
        throw Object.assign(Error(result.data.error.code), {
          status: result.status,
          code: result.data.error.code,
        });
      return result.data as T;
    };
    const mobileApi: Api = async <T>(
      route: string,
      method = "GET",
      body?: unknown,
      actor?: string,
    ) => {
      const result = await h.call(route, method, body, actor, "one:b");
      if (result.status >= 400)
        throw Object.assign(Error(result.data.error.code), {
          status: result.status,
          code: result.data.error.code,
        });
      return result.data as T;
    };
    const client = mobile.createChatServerClient(mobileApi);
    const human = await client.me();
    expect(human).toMatch(/^[a-f\d-]{36}$/);
    expect(await client.capabilities()).toEqual({ companionHome: true });
    const bot = await api<{
      id: string;
      kind: string;
      externalId: string;
      homeDeviceId: null;
    }>("/actors", "POST", {
      operationId: "real-bot",
      kind: "bot",
      externalId: "fixed-client",
      name: "客户端合成伙伴",
    });
    await homes.registerCompanionHomes({
      api,
      selfDeviceId: "a",
      actors: [bot],
      botIds: ["fixed-client"],
      isDemoted: () => false,
    });
    const room = await client.companionRoom(
      bot.id,
      "合成房间",
      async () => "synthetic",
    );
    const changes: Array<{ type: string }> = [];
    const frames: Array<{ type: string; cursor?: string; scope?: string }> = [];
    let available = false;
    const stop = subscription.subscribeChatServer({
      baseUrl: "https://synthetic.invalid",
      token: async () => "one:b",
      current: () => true,
      socket: (url) => {
        expect(url).toBe("wss://synthetic.invalid/v1/ws");
        // 仅测试注入的 socket 工厂替换传输地址，客户端生成/处理的帧保持原样。
        const ws = new WebSocket(h.url.replace("http", "ws") + "/v1/ws");
        ws.on("message", (data) => frames.push(JSON.parse(data.toString())));
        return ws;
      },
      ready: async (actor) => {
        expect(actor).toBe(human);
        return [
          { scope: `actor:${human}`, cursor: "0" },
          { scope: `conversation:${room}`, cursor: "0" },
        ];
      },
      changed: (batch) => changes.push(...(batch ?? [])),
      unavailable: () => {},
      available: () => {
        available = true;
      },
    });
    cleanups.push(async () => stop());
    await expect.poll(() => available).toBe(true);
    await client.send(room, {
      clientId: "client-message",
      text: "真实客户端调用",
      mentions: { all: false, botIds: [] },
    });
    const execution = (
      await api<{
        execution: {
          id: string;
          epoch: number;
          source_message_id: string;
          context_seq: string;
        };
      }>(
        "/executions/claim",
        "POST",
        {
          operationId: "actual-claim",
          executorId: "synthetic-install",
          accessPolicyVersion: 1,
          planVersion: 1,
          directRoomVersion: 1,
        },
        bot.id,
      )
    ).execution;
    const canonicalRows: MirrorRow[] = [];
    await direct.deliverDirectRoomMessage({
      api,
      roomId: room,
      executionId: execution.id,
      sourceMessageId: execution.source_message_id,
      humanActorId: human,
      botId: bot.externalId,
      beforeDeliver: async () => {
        await api(
          `/conversations/${room}/executions/${execution.id}`,
          "POST",
          {
            operationId: "actual-hb",
            executorId: "synthetic-install",
            epoch: execution.epoch,
            action: "heartbeat",
          },
          bot.id,
        );
      },
      deliver: async (_bot, text, clientId) => {
        expect(text).toBe("真实客户端调用");
        canonicalRows.push({
          id: "local-user",
          clientId,
          role: "user",
          content: text,
          agentMeta: null,
          createdAt: Date.now(),
        });
        canonicalRows.push({
          id: "local-reply",
          clientId: "synthetic-reply",
          role: "assistant",
          content: "合成执行器的伙伴回复",
          agentMeta: null,
          createdAt: Date.now() + 1,
        });
        return { ok: true };
      },
    });
    await api(
      `/conversations/${room}/executions/${execution.id}`,
      "POST",
      {
        operationId: "actual-complete",
        executorId: "synthetic-install",
        epoch: execution.epoch,
        action: "complete",
        ...direct.DIRECT_ROOM_COMPLETION,
      },
      bot.id,
    );
    let bookkeeping: string | null = null;
    const state = stateModule.createCompanionCloudState({
      filePath: "synthetic-only",
      io: {
        read: () => bookkeeping,
        write: (_path, value) => {
          bookkeeping = value;
        },
      },
    });
    const mirror = mirrorModule.createCompanionMirror({
      api,
      state,
      humanActorId: () => human,
      canonicalSession: async () => "synthetic-session",
      latestRows: async () => [...canonicalRows].reverse(),
      rowsAfter: async (_session, cursor, limit) =>
        canonicalRows
          .filter(
            (row) =>
              row.createdAt > cursor.createdAt ||
              (row.createdAt === cursor.createdAt && row.id > cursor.id),
          )
          .slice(0, limit),
    });
    await mirror.syncBot(bot.externalId, bot.id, "合成房间");
    await mirror.syncBot(bot.externalId, bot.id, "合成房间");
    expect((await client.history(room)).messages).toHaveLength(2);
    expect(
      (await transcript.readTranscriptPage(api, room, bot.id)).messages,
    ).toMatchObject([
      { role: "user", text: "真实客户端调用" },
      { role: "assistant", text: "合成执行器的伙伴回复" },
    ]);
    await expect
      .poll(
        () =>
          changes.filter((change) => change.type === "message.created").length,
      )
      .toBeGreaterThanOrEqual(2);
    expect(
      frames
        .filter((frame) => frame.type === "changes")
        .every((frame) => /^\d+$/.test(frame.cursor!)),
    ).toBe(true);
    expect(calls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          route: `/conversations/${room}/import`,
          method: "POST",
          actorId: undefined,
        }),
        expect.objectContaining({
          route: "/executions/claim",
          method: "POST",
          actorId: bot.id,
        }),
      ]),
    );
    // 主力设备通过 owner 默认身份镜像 bot 作者；另一设备可读但不能冒充主力写入。
    expect(
      (
        await h.call(
          `/conversations/${room}/import`,
          "POST",
          { operationId: "wrong-home", messages: [] },
          undefined,
          "one:b",
        )
      ).status,
    ).toBe(403);
    stop();
    await h.close();
    const restored = await harness(h.root);
    const otherApi: Api = async <T>(
      route: string,
      method = "GET",
      body?: unknown,
      actor?: string,
    ) => {
      const result = await restored.call(route, method, body, actor, "one:b");
      expect(result.status).toBe(200);
      return result.data as T;
    };
    const otherClient = mobile.createChatServerClient(otherApi);
    expect(
      (await otherClient.history(room)).messages[0]!.content[0]!.text,
    ).toBe("合成执行器的伙伴回复");
  },
);

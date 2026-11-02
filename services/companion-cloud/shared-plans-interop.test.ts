import { beforeAll, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { guestPost, grant } from "./guestTestHarness.ts";
import {
  sharedFixture,
  readPlan,
  written,
  act,
  claim,
  type H,
} from "./sharedPlanTestHarness.ts";
import type { Execution, GroupPlan } from "./state.ts";
import { change } from "./externalCompanionTestHarness.ts";
type Request = <T>(
  route: string,
  method?: string,
  body?: unknown,
  actor?: string,
) => Promise<T>;
interface Desktop {
  openWrittenPlan(
    snapshot: unknown,
    source: string,
    request: string,
    steps: Array<{ botId: string; task: string }>,
  ): Promise<void>;
  actPlan(
    input: {
      groupId: string;
      planId: string;
      position?: number;
      botId?: string;
      action?: string;
    },
    action: string,
  ): Promise<{ ok: boolean }>;
  claim(bot: string): Promise<Execution | null>;
  updateExecution(
    run: { execution: Execution },
    action: string,
    extra?: Record<string, unknown>,
  ): Promise<unknown>;
}
interface Settings {
  projectDir: string | null;
  plans: Record<string, { workDir: string; branch?: string }>;
}
interface Consumer {
  desktop(input: {
    api: Request;
    selfId: string;
    actors: Array<{ id: string; externalId: string }>;
  }): Desktop;
  setupLane(input: {
    execution: Execution;
    s: { room: { id: string; name: string } };
    plan: GroupPlan;
    source: { origin: string };
    bot: { id: string };
    deps: {
      ensureLane(
        input: Record<string, unknown>,
      ): Promise<{ ok: boolean; sessionId: string }>;
      workDir: {
        prepare(input: unknown): Promise<{ ok: boolean; workDir: string }>;
        snapshot(path: string): Promise<string[]>;
      };
    };
    workspaces(): {
      read(room: string): Settings;
      save(room: string, settings: Settings): void;
    };
  }): Promise<{ lane: { ok: boolean }; run: unknown }>;
  createChatServerClient(api: Request): {
    stop(room: string, operation: string): Promise<void>;
  };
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
let original: Consumer;
beforeAll(async () => {
  if (!source) return;
  execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "services/companion-cloud/verify-upstream-shared-plans.ts",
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
    path.resolve(".codex-audit/shared-plans-consumer.mjs")
  )) as Consumer;
});
const request =
  (h: H, token: string): Request =>
  async <T>(route: string, method = "GET", body?: unknown, actor?: string) => {
    const result = await h.call(route, method, body, actor, token);
    if (result.status !== 200) throw Error(result.data.error.code);
    return result.data as T;
  };

test.skipIf(!source)(
  "Given 原openWrittenPlan/actPlan/claim/update与手机stop When 两主人顺序执行及失败换人 Then 实际HTTP维持原动作合同",
  async () => {
    const f = await sharedFixture(),
      { h, room, guest, human, external, bot } = f,
      api = request(h, "two:a"),
      own = original.desktop({
        api,
        selfId: guest,
        actors: [{ id: external, externalId: "external" }],
      }),
      other = original.desktop({
        api: request(h, "one:a"),
        selfId: human,
        actors: [{ id: bot, externalId: "local-bot" }],
      });
    const source = await guestPost(h, room, external, "two:a", {
      deferExecution: true,
    });
    await own.openWrittenPlan(
      await api(`/conversations/${room}/snapshot`),
      source.data.id,
      "先分析后实现",
      [
        { botId: external, task: "分析" },
        { botId: bot, task: "实现" },
      ],
    );
    let plan = (await api<GroupPlan[]>(`/conversations/${room}/plans`))[0]!;
    const first = (await own.claim(external))!;
    expect(first.access_mode).toBe("owner");
    await own.updateExecution({ execution: first }, "complete", {
      content: [{ type: "text", text: "分析结果" }],
    });
    await own.actPlan({ groupId: room, planId: plan.id }, "continue");
    const second = (await other.claim(bot))!;
    expect(second.access_mode).toBe("chat");
    await other.updateExecution({ execution: second }, "fail", {
      detail: "RUNTIME_ERROR",
    });
    await own.actPlan(
      {
        groupId: room,
        planId: plan.id,
        position: 1,
        botId: external,
        action: "reassign",
      },
      "reassign",
    );
    await own.actPlan({ groupId: room, planId: plan.id }, "retry");
    expect((await own.claim(external))!.access_mode).toBe("owner");
    await original.createChatServerClient(api).stop(room, randomUUID());
    plan = await readPlan(h, room, plan.id);
    expect(plan.status).toBe("stopped");
  },
);

test
  .skipIf(!source)
  .each(["chat-work", "tools-work", "owner-work", "chat-talk", "owner-talk"])(
  "Given 原完整laneSetup When %s实际执行 Then 私人目录选择严格受授权模式与计划种类限制",
  async (kind) => {
    const f = await sharedFixture(),
      { h, room, guest, human, external, bot } = f,
      isTalk = kind.endsWith("talk"),
      mode = kind.split("-")[0]!,
      target = mode === "owner" ? external : bot,
      targetToken = mode === "owner" ? "two:a" : "one:a";
    if (mode === "tools") await grant(h, room, bot, "tools", 1);
    const api = request(h, "two:a"),
      creator = original.desktop({
        api,
        selfId: guest,
        actors: [{ id: external, externalId: "external" }],
      });
    const source = await guestPost(h, room, target, "two:a", {
      mentions: isTalk ? [target, target === bot ? external : bot] : [target],
      deferExecution: !isTalk,
    });
    if (!isTalk) {
      await creator.openWrittenPlan(
        await api(`/conversations/${room}/snapshot`),
        source.data.id,
        "工作",
        [{ botId: target, task: "实现" }],
      );
    }
    const plan = (await api<GroupPlan[]>(`/conversations/${room}/plans`))[0]!,
      executor = original.desktop({
        api: request(h, targetToken),
        selfId: targetToken === "two:a" ? guest : human,
        actors: [{ id: target, externalId: "executor" }],
      }),
      execution = (await executor.claim(target))!;
    expect(execution.access_mode).toBe(mode);
    let reads = 0,
      prepares = 0;
    const calls: Record<string, unknown>[] = [],
      settings: Settings = {
        projectDir: "/synthetic/project",
        plans: { [plan.id]: { workDir: "/synthetic/private-old" } },
      };
    const output = await original.setupLane({
      execution,
      s: { room: { id: room, name: "合成" } },
      plan,
      source: { origin: "user" },
      bot: { id: target },
      workspaces: () => ({
        read: () => {
          reads++;
          return settings;
        },
        save: () => {},
      }),
      deps: {
        ensureLane: async (input) => {
          calls.push(input);
          return { ok: true, sessionId: randomUUID() };
        },
        workDir: {
          prepare: async () => {
            prepares++;
            return { ok: true, workDir: "/synthetic/new-grant" };
          },
          snapshot: async () => [],
        },
      },
    });
    expect(output.lane.ok).toBe(true);
    expect(calls[0]?.chatAccess).toEqual({
      mode,
      revision: execution.access_revision,
    });
    if (isTalk) {
      expect(reads).toBe(0);
      expect(prepares).toBe(0);
      expect(calls[0]?.talkPlanId).toBe(plan.id);
      expect(calls[0]).not.toHaveProperty("plan");
    } else if (mode === "chat") {
      expect(reads).toBe(0);
      expect(prepares).toBe(0);
      expect(calls[0]?.plan).toMatchObject({ workDir: "" });
    } else {
      expect(calls[0]?.plan).toMatchObject({
        workDir:
          mode === "tools" ? "/synthetic/new-grant" : "/synthetic/private-old",
      });
      expect(prepares).toBe(mode === "tools" ? 1 : 0);
    }
  },
);

test.skipIf(!source).each(["owner", "chat", "tools"])(
  "Given 原实时租约和工具授权消费者 When 跨主人计划%s执行 Then 能力按步骤限制且移除立即拒绝",
  async (mode) => {
    const f = await sharedFixture(),
      { h, room, external, guest } = f;
    if (mode === "tools") {
      expect(
        (
          await h.call(
            `/conversations/${room}/bot-access`,
            "POST",
            {
              operationId: randomUUID(),
              actorId: external,
              access: "tools",
              expectedRevision: 1,
            },
            undefined,
            "two:a",
          )
        ).status,
      ).toBe(200);
    }
    const creatorToken = mode === "owner" ? "two:a" : "one:a";
    const plan = await written(f, creatorToken, [external]);
    expect((await act(h, room, plan, "start", creatorToken)).status).toBe(200);
    const e = (await claim(h, external)).data.execution as Execution;
    expect(e.access_mode).toBe(mode);
    const api: Request = async <T>(
      route: string,
      method = "GET",
      body?: unknown,
      actor?: string,
    ) => {
      const result = await h.call(route, method, body, actor, "two:a");
      if (result.status !== 200)
        throw new authority.ChatResponseError(
          result.data.error.code,
          result.status,
        );
      return result.data as T;
    };
    const live = authority.executionAuthority(api, guest, "shared-plan", {
        execution: e,
      }),
      lane = randomUUID();
    if (mode === "chat")
      await expect(live.validate()).rejects.toMatchObject({
        code: "GROUP_AUTHORIZATION_REQUIRED",
      });
    else await live.validate();
    const release = authority.registerGroupToolAuthority(lane, {
      botId: external,
      mode,
      validate: live.validate,
      isCurrent: () => true,
    });
    try {
      if (mode === "chat") {
        await expect(
          authority.authorizeGroupTool(lane, external, "read-self"),
        ).rejects.toMatchObject({ code: "GROUP_AUTHORIZATION_REQUIRED" });
      } else {
        const allowed = await authority.authorizeGroupTool(
          lane,
          external,
          mode === "owner" ? "owner-action" : "read-self",
        );
        if (mode === "tools")
          await expect(
            authority.authorizeGroupTool(lane, external, "owner-action"),
          ).rejects.toMatchObject({ code: "GROUP_AUTHORIZATION_REQUIRED" });
        expect(
          (await change(h, room, external, "remove", "one:a")).status,
        ).toBe(200);
        await expect(allowed.refresh()).rejects.toMatchObject({
          code: "GROUP_AUTHORIZATION_REQUIRED",
        });
      }
    } finally {
      release();
    }
  },
);

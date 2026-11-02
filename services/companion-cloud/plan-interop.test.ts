import { expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";
import { pinnedClient } from "./pinnedClient.ts";
import { harness, setup, cleanups } from "./testHarness.ts";
import type { Execution, GroupPlan } from "./state.ts";
const source = process.env.OLUME_CLIENT_SOURCE;
const baseline = "727afb1ad6902176e2ec55254154b900c489a998";
type Request = <T>(
  route: string,
  method?: string,
  body?: unknown,
  actor?: string,
) => Promise<T>;
interface Consumer {
  desktop(deps: {
    api: Request;
    selfId: string;
    actors: Array<{ id: string; externalId: string }>;
  }): {
    openWrittenPlan(
      snapshot: {
        room: { id: string; organizer_id: string };
        members: Array<{ id: string; kind: string; state: string }>;
      },
      sourceId: string,
      request: string,
      steps: Array<{ botId: string; task: string }>,
    ): Promise<void>;
    actPlan(
      input: { groupId: string; planId: string },
      action: string,
    ): Promise<{ ok: boolean }>;
    claim(actorId: string): Promise<Execution | null>;
    updateExecution(
      run: { execution: Execution },
      action: string,
      extra?: Record<string, unknown>,
    ): Promise<unknown>;
    planView(
      plan: GroupPlan,
      members: Array<{ id: string; name: string }>,
      workspace?: unknown,
    ): {
      status: string;
      currentStep: number | null;
      kind: string;
      canManage: boolean;
      steps: Array<{ status: string }>;
    };
  };
  draftPlanSteps(
    items: Array<{ botId: string; task: string }>,
  ): Array<{ botId: string; task: string }>;
  createChatServerClient(api: Request): {
    stop(room: string, operationId: string): Promise<void>;
    send(
      room: string,
      input: {
        clientId: string;
        text: string;
        mentions: { all: boolean; botIds: string[] };
      },
    ): Promise<{ id: string }>;
  };
}

test.skipIf(!source)(
  "Given v121 原写定分工、控制与执行函数 When 原入口建卡、交付、继续和手机停止 Then JSON 服务完成实际 HTTP 合同",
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
    const fragments = [
      between("  function managementActor(", "  function localBot("),
      between("  function planView(", "  /**\n   * 分工 started here"),
      between(
        "  async function openWrittenPlan(",
        "  async function validateExecutionAuthority(",
      ),
      between(
        "  async function claim(actorId:",
        "  /**\n   * A busy companion",
      ),
    ];
    await mkdir(path.join(process.cwd(), ".codex-audit"), { recursive: true });
    const dir = await mkdtemp(
      path.join(process.cwd(), ".codex-audit/plan-consumer-"),
    );
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const result = await build({
      stdin: {
        loader: "ts",
        resolveDir: source,
        contents: `
    import { z } from 'zod'; import { randomUUID } from 'node:crypto';
    export { draftPlanSteps } from ${JSON.stringify(path.join(source!, "apps/desktop/src/main/maker-ipc/botGroupDivision.ts"))};
    export { createChatServerClient } from ${JSON.stringify(path.join(source!, "apps/mobile/src/chat/chatServerClient.ts"))};
    export function desktop(deps) {
      const { api,selfId,actors } = deps;
      ${between("const id =", "\n")}
      const current=()=>true, intent={}, planIntents={get:()=>intent};
      const localBot=()=>undefined, startedHere=()=>false, markStartedHere=()=>{}, changed=()=>{};
      const groupRoom=async room=>room, replacePlanIntent=async()=>{}, recentSnapshot=room=>api('/conversations/'+room+'/snapshot');
      const settleExplicitRequest=async()=>{throw Error('Unexpected planning failure')};
      const executorId='original-worker', directRoomClaims=false; let memberJoinedClaims=false;
      class ChatResponseError extends Error {}
      ${fragments.join("\n")}
      return { openWrittenPlan:(snapshot,sourceId,request,steps)=>openWrittenPlan(snapshot,sourceId,request,steps,intent), actPlan,claim,updateExecution,planView };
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
    await writeFile(file, result.outputFiles![0]!.text);
    const module = (await import(file)) as Consumer;
    const h = await harness(undefined, { groupSingleSpeaker: true });
    const { human, bot } = await setup(h);
    const second = (
      await h.call("/actors", "POST", {
        operationId: "second",
        kind: "bot",
        externalId: "second",
        name: "实现者",
      })
    ).data.id;
    await h.call(`/actors/${second}`, "PATCH", {
      homeDeviceId: "a",
      expectedHomeDeviceId: null,
    });
    const room = (
      await h.call("/conversations", "POST", {
        operationId: "plan-room",
        kind: "group",
        name: "原消费者分工",
        participants: [bot, second],
      })
    ).data.id;
    const request: Request = async <T>(
      route: string,
      method = "GET",
      body?: unknown,
      actor?: string,
    ) => {
      const response = await h.call(route, method, body, actor);
      if (response.status >= 400) throw Error(response.data.error.code);
      return response.data as T;
    };
    const desktop = module.desktop({
      api: request,
      selfId: human,
      actors: [
        { id: bot, externalId: "local-bot" },
        { id: second, externalId: "second" },
      ],
    });
    const snapshot = await request<
      Parameters<typeof desktop.openWrittenPlan>[0]
    >(`/conversations/${room}/snapshot`);
    const posted = await request<{ id: string }>(
      `/conversations/${room}/messages`,
      "POST",
      {
        operationId: "request",
        content: [{ type: "text", text: "先设计再实现" }],
        mentions: [],
        deferExecution: true,
      },
    );
    const steps = module.draftPlanSteps([
      { botId: bot, task: "需求" },
      { botId: bot, task: "设计" },
      { botId: second, task: "实现" },
    ]);
    expect(steps[0]!.task).toBe("需求；设计");
    await desktop.openWrittenPlan(snapshot, posted.id, "先设计再实现", steps);
    const plan = (
      await request<GroupPlan[]>(`/conversations/${room}/plans`)
    )[0]!;
    expect(desktop.planView(plan, [], undefined)).toMatchObject({
      status: "running",
      currentStep: 0,
      kind: "work",
      canManage: true,
    });
    const run = (await desktop.claim(bot))!;
    expect(run.plan_id).toBe(plan.id);
    await desktop.updateExecution({ execution: run }, "heartbeat");
    await desktop.updateExecution({ execution: run }, "complete", {
      content: [{ type: "text", text: "原函数交接" }],
    });
    expect(
      (
        await request<GroupPlan[]>(
          `/conversations/${room}/plans?ids=${plan.id}`,
        )
      )[0],
    ).toMatchObject({ status: "waiting" });
    expect(
      await desktop.actPlan({ groupId: room, planId: plan.id }, "continue"),
    ).toEqual({ ok: true });
    const next = (await desktop.claim(second))!;
    const mobile = module.createChatServerClient(request);
    await mobile.stop(room, "mobile-stop");
    await expect(
      desktop.updateExecution({ execution: next }, "complete", {
        content: [{ type: "text", text: "迟到成果" }],
      }),
    ).rejects.toThrow("STALE_EXECUTOR");
    expect(
      (await request<GroupPlan[]>(`/conversations/${room}/plans`))[0],
    ).toMatchObject({ status: "stopped" });
    const question = await mobile.send(room, {
      clientId: "original-queue",
      text: "分别说说看法",
      mentions: { all: true, botIds: [] },
    });
    const talk = (
      await request<GroupPlan[]>(`/conversations/${room}/plans`)
    )[1]!;
    expect(talk).toMatchObject({
      kind: "talk",
      source_message_id: question.id,
    });
    expect(desktop.planView(talk, [], undefined)).toMatchObject({
      kind: "talk",
      currentStep: 0,
      canManage: true,
    });
    const speaker = (await desktop.claim(bot))!;
    expect(await desktop.claim(second)).toBeNull();
    expect(speaker.plan_id).toBe(talk.id);
    await desktop.updateExecution({ execution: speaker }, "complete");
    const lastSpeaker = (await desktop.claim(second))!;
    await desktop.updateExecution({ execution: lastSpeaker }, "complete", {
      content: [{ type: "text", text: "原客户端队列交付" }],
    });
    expect(
      (
        await request<GroupPlan[]>(
          `/conversations/${room}/plans?ids=${talk.id}`,
        )
      )[0],
    ).toMatchObject({ status: "done" });
  },
);

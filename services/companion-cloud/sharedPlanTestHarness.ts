import { expect } from "vitest";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { guestFixture, guestPost } from "./guestTestHarness.ts";
import { externalBot, change } from "./externalCompanionTestHarness.ts";
import type { CompanionCloudOptions } from "./index.ts";
import type { GroupPlan, Execution, State, GroupRoom } from "./state.ts";
import type { harness } from "./testHarness.ts";
export type H = Awaited<ReturnType<typeof harness>>;
export async function sharedFixture(
  options: Partial<CompanionCloudOptions> = {},
) {
  const f = await guestFixture({ groupSingleSpeaker: true, ...options }),
    external = await externalBot(f.h);
  expect((await change(f.h, f.room, external)).status).toBe(200);
  return { ...f, external };
}
export async function written(
  f: Awaited<ReturnType<typeof sharedFixture>>,
  token = "two:a",
  bots = [f.external, f.bot],
) {
  const source = await guestPost(f.h, f.room, bots[0]!, token, {
    deferExecution: true,
  });
  expect(source.status).toBe(200);
  const result = await f.h.call(
    `/conversations/${f.room}/plans`,
    "POST",
    {
      operationId: randomUUID(),
      sourceMessageId: source.data.id,
      organizerId: bots[0],
      request: "跨主人合成分工",
      steps: bots.map((botId, i) => ({ botId, task: `步骤${i + 1}` })),
    },
    undefined,
    token,
  );
  expect(result.status).toBe(200);
  return result.data as unknown as GroupPlan;
}
export async function readPlan(
  h: H,
  room: string,
  id: string,
  token = "two:a",
) {
  const result = await h.call(
    `/conversations/${room}/plans?ids=${id}`,
    "GET",
    undefined,
    undefined,
    token,
  );
  expect(result.status).toBe(200);
  return (result.data as unknown as GroupPlan[])[0]!;
}
export const act = (
  h: H,
  room: string,
  plan: GroupPlan,
  action: string,
  token = "two:a",
  extra: Record<string, unknown> = {},
) =>
  h.call(
    `/conversations/${room}/plans/${plan.id}`,
    "POST",
    {
      operationId: randomUUID(),
      expectedRevision: plan.revision,
      action,
      ...extra,
    },
    undefined,
    token,
  );
export const claim = (h: H, bot: string, token = "two:a") =>
  h.call(
    "/executions/claim",
    "POST",
    {
      operationId: randomUUID(),
      executorId: "shared-plan",
      accessPolicyVersion: 1,
      planVersion: 1,
    },
    bot,
    token,
  );
export const finish = (
  h: H,
  e: Execution,
  token = "two:a",
  action = "complete",
  extra: Record<string, unknown> = {},
) =>
  h.call(
    `/conversations/${e.conversation_id}/executions/${e.id}`,
    "POST",
    {
      operationId: randomUUID(),
      executorId: "shared-plan",
      epoch: e.epoch,
      action,
      ...(action === "complete"
        ? { content: [{ type: "text", text: "计划交付" }] }
        : {}),
      ...extra,
    },
    e.bot_id,
    token,
  );
export const stored = async (h: H) =>
  JSON.parse(await readFile(path.join(h.root, "state.json"), "utf8")) as State;
export const group = (s: State, id: string) =>
  Object.values(s.owners)
    .flatMap((o) => o.rooms)
    .find((r) => r.id === id) as GroupRoom;

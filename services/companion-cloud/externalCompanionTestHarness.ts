import { expect } from "vitest";
import { randomUUID } from "node:crypto";
import { guestFixture, guestPost } from "./guestTestHarness.ts";
import { harness } from "./testHarness.ts";
import type { Execution } from "./state.ts";
type H = Awaited<ReturnType<typeof harness>>;
export async function externalBot(h: H, token = "two:a") {
  const bot = (
    await h.call(
      "/actors",
      "POST",
      {
        operationId: randomUUID(),
        kind: "bot",
        externalId: randomUUID(),
        name: "外部伙伴",
      },
      undefined,
      token,
    )
  ).data.id;
  expect(
    (
      await h.call(
        `/actors/${bot}`,
        "PATCH",
        { homeDeviceId: "a", expectedHomeDeviceId: null },
        undefined,
        token,
      )
    ).status,
  ).toBe(200);
  return bot;
}
export const change = (
  h: H,
  room: string,
  bot: string,
  action = "invite",
  token = "two:a",
  operationId = randomUUID(),
) =>
  h.call(
    `/conversations/${room}/members`,
    "POST",
    { operationId, actorId: bot, action },
    undefined,
    token,
  );
export const claim = (
  h: H,
  bot: string,
  token = "two:a",
  operationId = randomUUID(),
) =>
  h.call(
    "/executions/claim",
    "POST",
    { operationId, executorId: "external-worker", accessPolicyVersion: 1 },
    bot,
    token,
  );
export const finish = (
  h: H,
  e: Execution,
  token = "two:a",
  action = "complete",
) =>
  h.call(
    `/conversations/${e.conversation_id}/executions/${e.id}`,
    "POST",
    {
      operationId: randomUUID(),
      executorId: "external-worker",
      epoch: e.epoch,
      action,
      ...(action === "complete"
        ? { content: [{ type: "text", text: "外部伙伴回答" }] }
        : {}),
    },
    e.bot_id,
    token,
  );

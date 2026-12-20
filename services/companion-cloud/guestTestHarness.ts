import { expect } from "vitest";
import { randomUUID } from "node:crypto";
import { harness, setup } from "./testHarness.ts";
import type { CompanionCloudOptions } from "./index.ts";
import type { Execution } from "./state.ts";
type H = Awaited<ReturnType<typeof harness>>;
export async function guestFixture(
  options: Partial<CompanionCloudOptions> = {},
) {
  const h = await harness(undefined, options);
  const { bot, human, room: direct } = await setup(h);
  const room = (
    await h.call("/conversations", "POST", {
      operationId: randomUUID(),
      kind: "group",
      name: "访客合成群",
      participants: [bot],
    })
  ).data.id;
  const invite = await h.call(`/conversations/${room}/invite-links`, "POST", {
    operationId: randomUUID(),
  });
  expect(invite.status).toBe(200);
  const token = (invite.data as unknown as { token: string }).token;
  const join = await h.call(
    "/invite-links/accept",
    "POST",
    { operationId: randomUUID(), token },
    undefined,
    "two:a",
  );
  expect(join.status).toBe(200);
  const guest = (await h.call("/me", "GET", undefined, undefined, "two:a")).data
    .actor.id;
  return { h, room, direct, bot, human, guest, token };
}
export const guestPost = (
  h: H,
  room: string,
  bot: string,
  token = "two:a",
  extra: Record<string, unknown> = {},
) =>
  h.call(
    `/conversations/${room}/messages`,
    "POST",
    {
      operationId: randomUUID(),
      content: [{ type: "text", text: "合成访客请求" }],
      mentions: [bot],
      ...extra,
    },
    undefined,
    token,
  );
export const guestClaim = (h: H, bot: string, operationId = randomUUID()) =>
  h.call(
    "/executions/claim",
    "POST",
    { operationId, executorId: "guest-worker", accessPolicyVersion: 1 },
    bot,
  );
export const guestFinish = (
  h: H,
  e: Execution,
  action = "complete",
  extra: Record<string, unknown> = {},
) =>
  h.call(
    `/conversations/${e.conversation_id}/executions/${e.id}`,
    "POST",
    {
      operationId: randomUUID(),
      executorId: "guest-worker",
      epoch: e.epoch,
      action,
      ...extra,
    },
    e.bot_id,
  );
export const grant = (
  h: H,
  room: string,
  bot: string,
  access: string,
  expectedRevision: number,
  token = "one:a",
  operationId = randomUUID(),
) =>
  h.call(
    `/conversations/${room}/bot-access`,
    "POST",
    { operationId, actorId: bot, access, expectedRevision },
    undefined,
    token,
  );

import type { Owner, State } from "./state.ts";
import { requireValue } from "./store.ts";

export interface ConversationListState {
  conversationId: string;
  hidden: boolean;
  revision: number;
}
interface ListStateInput extends Record<string, unknown> {
  hidden: boolean;
  expectedRevision: number;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 只证明本人曾是成员；不授予群快照、消息或执行权限。 */
export function hasListMembership(
  state: State,
  ownerKey: string,
  roomId: string,
  hostKeys?: readonly string[],
): boolean {
  const caller = state.owners[ownerKey];
  if (!caller) return false;
  const candidates = hostKeys ? hostKeys.map(key => state.owners[key]!) : Object.values(state.owners);
  return candidates.some((host) =>
    host.rooms.some((room) => {
      if (room.id !== roomId) return false;
      if (room.kind === "direct") return host === caller;
      return room.members.some(
        (member) =>
          member.actorId === caller.human.id &&
          (host === caller || member.foreignOwner === ownerKey),
      );
    }),
  );
}

export function conversationListPage(owner: Owner, query: URLSearchParams) {
  const limit = Number(query.get("limit") ?? 100);
  const after = query.get("after");
  requireValue(
    [...query.keys()].every((key) => ["limit", "after"].includes(key)) &&
      Number.isSafeInteger(limit) &&
      limit >= 1 &&
      limit <= 100 &&
      (after === null || uuid.test(after)),
  );
  return Object.values(owner.conversationList ?? {})
    .filter((row) => after === null || row.conversationId > after)
    .sort((a, b) =>
      a.conversationId < b.conversationId
        ? -1
        : a.conversationId > b.conversationId
          ? 1
          : 0,
    )
    .slice(0, limit);
}

export function validateListBody(
  body: Record<string, unknown>,
): asserts body is ListStateInput {
  requireValue(
    Object.keys(body).every((key) =>
      ["operationId", "hidden", "expectedRevision"].includes(key),
    ) &&
      typeof body.hidden === "boolean" &&
      Number.isSafeInteger(body.expectedRevision) &&
      Number(body.expectedRevision) >= 0,
  );
}

export function setConversationListState(
  owner: Owner,
  roomId: string,
  body: ListStateInput,
) {
  const previous = owner.conversationList?.[roomId];
  requireValue(
    body.expectedRevision === (previous?.revision ?? 0),
    409,
    "REVISION_CONFLICT",
  );
  if (previous?.hidden === body.hidden)
    return { row: previous, changed: false };
  const revision = (previous?.revision ?? 0) + 1;
  requireValue(Number.isSafeInteger(revision), 409, "REVISION_CONFLICT");
  const row: ConversationListState = {
    conversationId: roomId,
    hidden: body.hidden,
    revision,
  };
  (owner.conversationList ??= {})[roomId] = row;
  return { row, changed: true };
}

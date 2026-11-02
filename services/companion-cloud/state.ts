export interface Actor {
  id: string;
  kind: "human" | "bot";
  externalId: string;
  name: string;
  avatar: string | null;
  avatarSource?: string | null;
  homeDeviceId: string | null;
  disabled: boolean;
}
export interface Block {
  type: "text" | "media";
  text?: string;
  mediaId?: string;
  caption?: string;
}
export interface Message {
  id: string;
  seq: string;
  authorId: string;
  author: { kind: string; name: string };
  content: Block[];
  createdAt: string;
  deleted: boolean;
  threadRootId: null;
  origin: string;
  sourceId?: string;
}
export interface Execution {
  id: string;
  conversation_id: string;
  source_message_id: string;
  bot_id: string;
  requester_id: string;
  context_seq: string;
  epoch: number;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  access_mode: "owner";
  access_revision: number;
  executorId?: string;
  deviceId?: string;
  sessionId?: string;
  leaseUntil: number;
  created_at: string;
  updated_at: string;
  failure_code?: string;
}
export interface Room {
  id: string;
  name: string;
  kind: "direct";
  revision: number;
  archived: false;
  created_at: string;
  updated_at: string;
  response_mode: "all";
  speaking_mode: "auto";
  botId: string;
  messages: Message[];
  executions: Execution[];
}
interface Preference {
  key: string;
  value: unknown;
  revision: number;
}
interface Receipt {
  digest: string;
  result: unknown;
}
export interface Change {
  seq: string;
  scope: string;
  type: string;
  entityId: string;
  data: unknown;
}
export interface Owner {
  human: Actor;
  actors: Actor[];
  rooms: Room[];
  preferences: Record<string, Preference[]>;
  receipts: Record<string, Receipt>;
  seq: number;
  changes: Change[];
}
export interface State {
  version: 1;
  owners: Record<string, Owner>;
}

import { CloudError, requireValue } from "./store.ts";

function record(value: unknown): Record<string, unknown> {
  requireValue(
    value && typeof value === "object" && !Array.isArray(value),
    500,
    "INVALID_STORE",
  );
  return value as Record<string, unknown>;
}
function rows(value: unknown): unknown[] {
  requireValue(Array.isArray(value), 500, "INVALID_STORE");
  return value;
}
function string(value: unknown): asserts value is string {
  requireValue(typeof value === "string", 500, "INVALID_STORE");
}
function integer(value: unknown, minimum = 0): asserts value is number {
  requireValue(
    Number.isSafeInteger(value) && Number(value) >= minimum,
    500,
    "INVALID_STORE",
  );
}
function id(value: unknown): asserts value is string {
  string(value);
  requireValue(
    /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value),
    500,
    "INVALID_STORE",
  );
}
function date(value: unknown) {
  string(value);
  requireValue(Number.isFinite(Date.parse(value)), 500, "INVALID_STORE");
}
function validateActor(value: unknown) {
  const actor = record(value);
  id(actor.id);
  for (const key of ["externalId", "name"]) string(actor[key]);
  requireValue(
    ["human", "bot"].includes(String(actor.kind)) &&
      typeof actor.disabled === "boolean",
    500,
    "INVALID_STORE",
  );
  requireValue(
    actor.avatar === null || typeof actor.avatar === "string",
    500,
    "INVALID_STORE",
  );
  requireValue(
    actor.avatarSource === undefined ||
      actor.avatarSource === null ||
      (typeof actor.avatarSource === "string" &&
        /^[a-f\d]{64}$/.test(actor.avatarSource)),
    500,
    "INVALID_STORE",
  );
  requireValue(
    actor.homeDeviceId === null || typeof actor.homeDeviceId === "string",
    500,
    "INVALID_STORE",
  );
  return actor;
}

/** 失败即停服，不能把语法正确但结构损坏的快照当空库覆盖。 */
export function validateState(value: unknown): void {
  try {
    const state = record(value);
    requireValue(state.version === 1);
    for (const [key, rawOwner] of Object.entries(record(state.owners))) {
      requireValue(/^[a-f\d]{64}$/.test(key));
      const owner = record(rawOwner);
      const human = validateActor(owner.human);
      requireValue(human.kind === "human");
      const actors = rows(owner.actors).map(validateActor);
      requireValue(
        actors.length <= 100 && actors.every((actor) => actor.kind === "bot"),
      );
      const actorIds = new Set([human.id, ...actors.map((actor) => actor.id)]);
      requireValue(actorIds.size === actors.length + 1);
      integer(owner.seq);
      for (const [actorId, values] of Object.entries(
        record(owner.preferences),
      )) {
        requireValue(actorIds.has(actorId));
        const keys = new Set();
        for (const value of rows(values)) {
          const preference = record(value);
          string(preference.key);
          requireValue(
            !keys.has(preference.key) && Object.hasOwn(preference, "value"),
          );
          keys.add(preference.key);
          integer(preference.revision, 1);
        }
      }
      const roomIds = new Set<string>();
      for (const rawRoom of rows(owner.rooms)) {
        const room = record(rawRoom);
        id(room.id);
        requireValue(
          !roomIds.has(room.id) &&
            room.kind === "direct" &&
            actorIds.has(room.botId) &&
            room.botId !== human.id &&
            room.archived === false,
        );
        roomIds.add(room.id);
        string(room.name);
        integer(room.revision, 1);
        date(room.created_at);
        date(room.updated_at);
        requireValue(
          room.response_mode === "all" && room.speaking_mode === "auto",
        );
        const messages = new Map<string, Record<string, unknown>>();
        const sourceIds = new Set<string>();
        let previousSeq = 0;
        for (const rawMessage of rows(room.messages)) {
          const message = record(rawMessage);
          id(message.id);
          string(message.seq);
          const seq = Number(message.seq);
          integer(seq, 1);
          requireValue(
            seq > previousSeq && seq <= owner.seq && !messages.has(message.id),
          );
          previousSeq = seq;
          requireValue(
            [human.id, room.botId].includes(message.authorId) &&
              message.deleted === false &&
              message.threadRootId === null,
          );
          const author = record(message.author);
          requireValue(
            author.kind === (message.authorId === human.id ? "human" : "bot"),
          );
          string(author.name);
          date(message.createdAt);
          const blocks = rows(message.content);
          requireValue(blocks.length > 0 && blocks.length <= 40);
          for (const rawBlock of blocks) {
            const block = record(rawBlock);
            requireValue(block.type === "text" || block.type === "media");
            if (block.type === "text") string(block.text);
            else {
              id(block.mediaId);
              if (block.caption !== undefined) string(block.caption);
            }
          }
          requireValue(["user", "import"].includes(String(message.origin)));
          if (message.sourceId !== undefined) {
            string(message.sourceId);
            requireValue(!sourceIds.has(message.sourceId));
            sourceIds.add(message.sourceId);
          }
          messages.set(message.id, message);
        }
        const executions = new Set<string>();
        for (const rawExecution of rows(room.executions)) {
          const execution = record(rawExecution);
          id(execution.id);
          const source = messages.get(String(execution.source_message_id));
          requireValue(
            !executions.has(execution.id) &&
              execution.conversation_id === room.id &&
              execution.bot_id === room.botId &&
              execution.requester_id === human.id &&
              source?.authorId === human.id &&
              source?.seq === execution.context_seq,
          );
          executions.add(execution.id);
          integer(execution.epoch);
          integer(execution.leaseUntil);
          integer(execution.access_revision, 1);
          requireValue(
            execution.access_mode === "owner" &&
              [
                "queued",
                "running",
                "completed",
                "failed",
                "cancelled",
              ].includes(String(execution.status)),
          );
          date(execution.created_at);
          date(execution.updated_at);
          if (execution.status === "running")
            for (const key of ["executorId", "deviceId", "sessionId"])
              string(execution[key]);
        }
      }
      const receipts = Object.entries(record(owner.receipts));
      requireValue(receipts.length <= 20000);
      for (const [key, value] of receipts) {
        const receipt = record(value);
        requireValue(
          /^[a-f\d]{64}$/.test(key) &&
            typeof receipt.digest === "string" &&
            /^[a-f\d]{64}$/.test(receipt.digest) &&
            Object.hasOwn(receipt, "result"),
        );
      }
      let previousSeq = 0;
      const changes = rows(owner.changes);
      requireValue(changes.length <= 2000);
      for (const rawChange of changes) {
        const change = record(rawChange);
        string(change.seq);
        string(change.scope);
        string(change.type);
        string(change.entityId);
        const seq = Number(change.seq);
        integer(seq, 1);
        requireValue(
          seq > previousSeq &&
            seq <= owner.seq &&
            (change.scope === `actor:${human.id}` ||
              [...roomIds].some((id) => change.scope === `conversation:${id}`)),
        );
        previousSeq = seq;
        record(change.data);
      }
    }
  } catch {
    throw new CloudError(500, "INVALID_STORE");
  }
}

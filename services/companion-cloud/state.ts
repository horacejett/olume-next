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
  mentions?: string[];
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
  roundId?: string;
  cycle?: number;
  position?: number;
  continueDiscussion?: boolean;
  delivered?: boolean;
}
interface RoomBase {
  id: string;
  name: string;
  revision: number;
  archived: boolean;
  created_at: string;
  updated_at: string;
  response_mode: "all" | "mentioned";
  speaking_mode: "auto" | "sequential";
  messages: Message[];
  executions: Execution[];
}
export interface DirectRoom extends RoomBase {
  kind: "direct";
  botId: string;
}
export interface GroupMember {
  actorId: string;
  role: "owner" | "admin" | "member";
  state: "joined" | "left" | "removed" | "banned";
  accessRevision: number;
  nickname: string | null;
}
export interface GroupRound {
  id: string;
  sourceId: string;
  botIds: string[];
  sequential: boolean;
  cycle: number;
  replies: number;
  cancelled: boolean;
  deferredUntil?: number;
}
export interface GroupRoom extends RoomBase {
  kind: "group";
  members: GroupMember[];
  rounds: GroupRound[];
  topic: string;
  description: string;
  organizer_id: string | null;
  dissolved_at: string | null;
  reads: Record<string, string>;
}
export type Room = DirectRoom | GroupRoom;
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
            ["direct", "group"].includes(String(room.kind)) &&
            typeof room.archived === "boolean",
        );
        let roomActors = new Set<unknown>([human.id]);
        if (room.kind === "direct") {
          requireValue(
            actorIds.has(room.botId) &&
              room.botId !== human.id &&
              room.archived === false,
          );
          roomActors.add(room.botId);
        } else {
          const memberships = rows(room.members).map(record);
          roomActors = new Set(memberships.map((m) => m.actorId));
          requireValue(
            memberships.length === roomActors.size && roomActors.has(human.id),
          );
          for (const member of memberships) {
            requireValue(
              actorIds.has(member.actorId) &&
                ["joined", "left", "removed", "banned"].includes(
                  String(member.state),
                ) &&
                ["owner", "admin", "member"].includes(String(member.role)),
            );
            integer(member.accessRevision, 1);
            requireValue(
              member.nickname === null || typeof member.nickname === "string",
            );
          }
          requireValue(
            memberships.every((m) =>
              m.actorId === human.id
                ? m.role === "owner" && m.state === "joined"
                : m.role !== "owner",
            ),
          );
          requireValue(
            memberships.filter((m) => m.state === "joined").length <= 7,
          );
          string(room.topic);
          string(room.description);
          requireValue(
            room.organizer_id === null || roomActors.has(room.organizer_id),
          );
          requireValue(
            room.dissolved_at === null || typeof room.dissolved_at === "string",
          );
          for (const [actorId, read] of Object.entries(record(room.reads))) {
            requireValue(
              roomActors.has(actorId) &&
                typeof read === "string" &&
                /^\d{1,16}$/.test(read) &&
                BigInt(read) <= BigInt(Number(owner.seq)),
            );
          }
        }
        roomIds.add(room.id);
        string(room.name);
        integer(room.revision, 1);
        date(room.created_at);
        date(room.updated_at);
        requireValue(
          ["all", "mentioned"].includes(String(room.response_mode)) &&
            ["auto", "sequential"].includes(String(room.speaking_mode)),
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
            roomActors.has(message.authorId) &&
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
          requireValue(
            ["user", "import", "bot"].includes(String(message.origin)),
          );
          if (message.mentions !== undefined)
            requireValue(
              rows(message.mentions).every((id) => roomActors.has(id)),
            );
          if (message.sourceId !== undefined) {
            string(message.sourceId);
            requireValue(!sourceIds.has(message.sourceId));
            sourceIds.add(message.sourceId);
          }
          messages.set(message.id, message);
        }
        const rounds = new Map<string, Record<string, unknown>>();
        if (room.kind === "group")
          for (const rawRound of rows(room.rounds)) {
            const round = record(rawRound);
            id(round.id);
            requireValue(
              !rounds.has(String(round.id)) &&
                messages.get(String(round.sourceId))?.authorId === human.id,
            );
            requireValue(
              rows(round.botIds).every(
                (id) => roomActors.has(id) && id !== human.id,
              ),
            );
            requireValue(
              typeof round.cancelled === "boolean" &&
                typeof round.sequential === "boolean",
            );
            integer(round.cycle, 1);
            integer(round.replies);
            requireValue(
              Number(round.cycle) <= 3 && Number(round.replies) <= 10,
            );
            if (round.deferredUntil !== undefined) integer(round.deferredUntil);
            rounds.set(String(round.id), round);
          }
        const executions = new Set<string>();
        for (const rawExecution of rows(room.executions)) {
          const execution = record(rawExecution);
          id(execution.id);
          const source = messages.get(String(execution.source_message_id));
          requireValue(
            !executions.has(execution.id) &&
              execution.conversation_id === room.id &&
              roomActors.has(execution.bot_id) &&
              execution.bot_id !== human.id &&
              execution.requester_id === human.id &&
              source !== undefined &&
              source.authorId === human.id &&
              typeof execution.context_seq === "string" &&
              /^\d{1,16}$/.test(execution.context_seq) &&
              BigInt(execution.context_seq) >= BigInt(String(source.seq)) &&
              BigInt(execution.context_seq) <= BigInt(Number(owner.seq)),
          );
          if (room.kind === "group") {
            const round = rounds.get(String(execution.roundId));
            requireValue(
              round && round.sourceId === execution.source_message_id,
            );
            integer(execution.cycle, 1);
            integer(execution.position);
            requireValue(
              Number(execution.cycle) <= Number(round.cycle) &&
                rows(round.botIds).includes(execution.bot_id),
            );
            for (const key of ["continueDiscussion", "delivered"])
              requireValue(
                execution[key] === undefined ||
                  typeof execution[key] === "boolean",
              );
          } else requireValue(source?.seq === execution.context_seq);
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

import type {
  Actor,
  Change,
  Execution,
  GroupMember,
  GroupPlan,
  GroupRound,
  GroupRoom,
  Invitation,
  Message,
  Owner,
  Room,
  ThreadRead,
} from "./state.ts";

type OwnerRowKind =
  | "actors"
  | "changes"
  | "conversationList"
  | "preferenceLists"
  | "preferences"
  | "receipts";

type RoomRowKind =
  | "executions"
  | "invitations"
  | "members"
  | "messages"
  | "plans"
  | "planSteps"
  | "reads"
  | "rounds"
  | "threadReadLists"
  | "threadReads";

export interface StateRow<Kind extends string = string> {
  kind: Kind;
  key: string;
  parent: string;
  position: number;
  lookup: string | null;
  number: number | null;
  value: unknown;
}

function row<Kind extends string>(
  kind: Kind,
  key: string,
  position: number,
  value: unknown,
  indexes: Pick<StateRow<Kind>, "parent" | "lookup" | "number"> = {
    parent: "",
    lookup: null,
    number: null,
  },
): StateRow<Kind> {
  return { kind, key, position, value, ...indexes };
}

export function ownerHeader(owner: Owner) {
  const {
    actors,
    rooms,
    changes,
    receipts,
    preferences,
    conversationList,
    ...fields
  } = owner;
  return { fields, hasConversationList: conversationList !== undefined };
}

export function* ownerRows(owner: Owner): Generator<StateRow<OwnerRowKind>> {
  for (const [index, actor] of owner.actors.entries())
    yield row("actors", actor.id, index, actor);
  for (const change of owner.changes)
    yield row("changes", change.seq, Number(change.seq), change, {
      parent: "",
      lookup: change.scope,
      number: Number(change.seq),
    });
  for (const [index, [key, value]] of Object.entries(owner.receipts).entries())
    yield row("receipts", key, index, value);
  for (const [index, [key, value]] of Object.entries(
    owner.conversationList ?? {},
  ).entries())
    yield row("conversationList", key, index, value);
  for (const [index, [actorId, list]] of Object.entries(
    owner.preferences,
  ).entries()) {
    yield row("preferenceLists", actorId, index, null);
    for (const [position, preference] of list.entries())
      yield row("preferences", preference.key, position, preference, {
        parent: actorId,
        lookup: null,
        number: null,
      });
  }
}

export function roomHeader(room: Room) {
  if (room.kind === "group") {
    const {
      messages,
      executions,
      members,
      rounds,
      invitations,
      plans,
      reads,
      threadReads,
      ...fields
    } = room;
    return {
      fields,
      hasInvitations: invitations !== undefined,
      hasPlans: plans !== undefined,
      hasThreadReads: threadReads !== undefined,
    };
  }
  const { messages, executions, ...fields } = room;
  return { fields };
}

export function executionRow(execution: Execution, position: number) {
  return row("executions", execution.id, position, execution, {
    parent: "",
    lookup: execution.bot_id,
    number: execution.leaseUntil,
  });
}

export function* roomRows(
  ownerKey: string,
  room: Room,
): Generator<StateRow<RoomRowKind>> {
  for (const message of room.messages)
    yield row("messages", message.id, Number(message.seq), message, {
      parent: "",
      lookup: message.threadRootId,
      number: Number(message.seq),
    });
  for (const [index, execution] of room.executions.entries())
    yield executionRow(execution, index);
  if (room.kind !== "group") return;
  for (const [index, member] of room.members.entries())
    yield row("members", member.actorId, index, member, {
      parent: "",
      lookup: member.foreignOwner ?? ownerKey,
      number: null,
    });
  for (const [index, round] of room.rounds.entries())
    yield row("rounds", round.id, index, round);
  for (const [index, invite] of (room.invitations ?? []).entries()) {
    const { pending, ...link } = invite;
    yield row("invitations", invite.id, index, link, {
      parent: "",
      lookup: invite.tokenHash,
      number: null,
    });
    // 申请是链接的子记录。lookup 留空，链接令牌仍只有一条索引记录。
    for (const [position, request] of (pending ?? []).entries())
      yield row("invitations", request.id, position, request, {
        parent: invite.id,
        lookup: null,
        number: null,
      });
  }
  for (const [index, plan] of (room.plans ?? []).entries()) {
    const { steps, ...fields } = plan;
    yield row("plans", plan.id, index, fields);
    for (const [position, step] of steps.entries())
      yield row("planSteps", String(step.position), position, step, {
        parent: plan.id,
        lookup: step.botId,
        number: null,
      });
  }
  for (const [index, [actorId, seq]] of Object.entries(room.reads).entries())
    yield row("reads", actorId, index, seq);
  for (const [index, [actorId, reads]] of Object.entries(
    room.threadReads ?? {},
  ).entries()) {
    yield row("threadReadLists", actorId, index, null);
    for (const [position, [threadId, read]] of Object.entries(reads).entries())
      yield row("threadReads", threadId, position, read, {
        parent: actorId,
        lookup: null,
        number: null,
      });
  }
}

interface StoredRow {
  kind: string;
  key: string;
  parent: string;
  payload: string;
}

/** 同类记录已按冻结顺序查询。一次分桶，避免每个嵌套集合重新扫描。 */
class RowValues {
  private readonly buckets = new Map<string, Array<[string, unknown]>>();

  constructor(rows: StoredRow[]) {
    for (const { kind, key, parent, payload } of rows) {
      const id = JSON.stringify([kind, parent]);
      const values = this.buckets.get(id) ?? [];
      values.push([key, JSON.parse(payload)]);
      this.buckets.set(id, values);
    }
  }

  entries<T>(kind: string, parent = "") {
    return (this.buckets.get(JSON.stringify([kind, parent])) ?? []) as Array<
      [string, T]
    >;
  }

  list<T>(kind: string, parent = "") {
    return this.entries<T>(kind, parent).map(([, value]) => value);
  }

  record<T>(kind: string, parent = ""): Record<string, T> {
    return Object.fromEntries(this.entries<T>(kind, parent));
  }
}

export function decodeOwner(
  header: string,
  rows: StoredRow[],
  rooms: Room[],
): Owner {
  const { fields, hasConversationList } = JSON.parse(header) as ReturnType<
    typeof ownerHeader
  >;
  const values = new RowValues(rows);
  const owner: Owner = {
    ...fields,
    actors: values.list<Actor>("actors"),
    rooms,
    preferences: Object.fromEntries(
      values
        .entries("preferenceLists")
        .map(([actorId]) => [actorId, values.list("preferences", actorId)]),
    ),
    receipts: values.record("receipts"),
    changes: values.list<Change>("changes"),
  };
  if (hasConversationList)
    owner.conversationList = values.record("conversationList");
  return owner;
}

export function decodeRoom(header: string, rows: StoredRow[]): Room {
  const { fields, hasInvitations, hasPlans, hasThreadReads } = JSON.parse(
    header,
  ) as ReturnType<typeof roomHeader>;
  const values = new RowValues(rows);
  const common = {
    messages: values.list<Message>("messages"),
    executions: values.list<Execution>("executions"),
  };
  if (fields.kind === "direct") return { ...fields, ...common };
  const group: GroupRoom = {
    ...fields,
    ...common,
    members: values.list<GroupMember>("members"),
    rounds: values.list<GroupRound>("rounds"),
    reads: values.record<string>("reads"),
  };
  if (hasInvitations)
    group.invitations = values.list<Invitation>("invitations").map(link => {
      const pending = values.list<NonNullable<Invitation["pending"]>[number]>("invitations", link.id);
      return pending.length ? { ...link, pending } : link;
    });
  if (hasPlans)
    group.plans = values
      .list<Omit<GroupPlan, "steps">>("plans")
      .map((plan) => ({
        ...plan,
        steps: values.list("planSteps", plan.id),
      }));
  if (hasThreadReads)
    group.threadReads = Object.fromEntries(
      values
        .entries("threadReadLists")
        .map(([actorId]) => [
          actorId,
          values.record<ThreadRead>("threadReads", actorId),
        ]),
    );
  return group;
}

import { z } from "zod";
import { isPeerInboxActorId, PEER_INBOX_TEXT_MAX } from "./upstream/peerInbox.ts";
import { requireValue } from "./store.ts";
import type { Owner } from "./state.ts";

const id = z.string().refine(isPeerInboxActorId);
const sequence = z.int().nonnegative();
const date = z.iso.datetime();
export const cardToken = /^[A-Za-z0-9_-]{16}$/;
const token = z.string().regex(cardToken);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const contactLimit = 500;
export const messageLimit = 4000;

const contact = z.strictObject({
  actorId: id,
  linkId: id,
  generation: sequence,
  peerGeneration: sequence,
  relation: z.enum(["incoming", "outgoing", "accepted"]),
  createdAt: date,
});
const message = z.strictObject({
  id,
  seq: z.string().regex(/^[1-9]\d{0,15}$/),
  threadId: id,
  fromId: id,
  toId: id,
  replyToId: id.nullable(),
  text: z.string().min(1).max(PEER_INBOX_TEXT_MAX).nullable(),
  recalled: z.boolean(),
  createdAt: date,
  linkId: id,
  state: z.enum(["new", "handled"]).optional(),
  handledAt: date.nullable().optional(),
  outcome: z.enum(["manual", "no_reply", "replied"]).nullable().optional(),
  requestedAt: date.nullable().optional(),
  attempts: sequence.optional(),
  lease: z.strictObject({ binding: digest, until: sequence }).optional(),
});
const inbox = z.strictObject({
  revision: sequence,
  deviceId: z.string().min(1).nullable(),
  generation: sequence,
  seenAt: date.nullable(),
  seenSeq: sequence,
  card: z.strictObject({ token, generation: sequence }).optional(),
  contacts: z.array(contact).max(contactLimit),
  messages: z.array(message).max(messageLimit),
});

export interface Inbox extends z.infer<typeof inbox> {}
export interface InboxMessage extends z.infer<typeof message> {}
export interface InboxContact extends z.infer<typeof contact> {}

export function emptyInbox(generation: number): Inbox {
  return { revision: 0, deviceId: null, generation, seenAt: null, seenSeq: 0, contacts: [], messages: [] };
}

/** 冷启动与导入时拒绝错投、缺副本或撤回内容仍可见的快照。 */
export function validateInboxes(owners: Record<string, Owner>) {
  const contacts = new Map<string, InboxContact & { owner: string }>();
  const copies = new Map<string, InboxMessage & { owner: string }>();
  const tokens = new Set<string>();
  for (const { human, seq, inbox: saved } of Object.values(owners)) {
    if (saved === undefined) continue;
    const box = inbox.parse(saved);
    requireValue(box.seenSeq <= seq);
    if (box.card) {
      requireValue(!tokens.has(box.card.token));
      tokens.add(box.card.token);
    }
    const peers = new Set<string>();
    for (const c of box.contacts) {
      requireValue(c.actorId !== human.id && !peers.has(c.actorId));
      peers.add(c.actorId);
      const twin = contacts.get(c.linkId);
      if (!twin) contacts.set(c.linkId, { ...c, owner: human.id });
      else {
        requireValue(
          twin.owner === c.actorId &&
            twin.actorId === human.id &&
            twin.generation === c.peerGeneration &&
            twin.peerGeneration === c.generation &&
            twin.relation ===
              ({ incoming: "outgoing", outgoing: "incoming", accepted: "accepted" } as const)[c.relation],
        );
        contacts.delete(c.linkId);
      }
    }
    let last = 0;
    const ids = new Set<string>();
    for (const m of box.messages) {
      const incoming = m.toId === human.id;
      requireValue(
        m.fromId !== m.toId &&
          (incoming || m.fromId === human.id) &&
          incoming === (m.state !== undefined) &&
          !ids.has(m.id) &&
          Number(m.seq) > last &&
          Number(m.seq) <= seq &&
          m.recalled === (m.text === null) &&
          (!m.lease || (m.state === "new" && !m.recalled && m.attempts && box.deviceId)),
      );
      ids.add(m.id);
      last = Number(m.seq);
      const twin = copies.get(m.id);
      if (!twin) copies.set(m.id, { ...m, owner: human.id });
      else {
        requireValue(
          twin.owner !== human.id &&
            twin.fromId === m.fromId &&
            twin.toId === m.toId &&
            twin.threadId === m.threadId &&
            twin.replyToId === m.replyToId &&
            twin.linkId === m.linkId &&
            twin.createdAt === m.createdAt &&
            twin.text === m.text &&
            twin.recalled === m.recalled,
        );
        copies.delete(m.id);
      }
    }
  }
  requireValue(!contacts.size && !copies.size);
}

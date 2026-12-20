import { randomBytes, randomUUID } from "node:crypto";
import type { CloudPrincipal } from "../cloud-contract.ts";
import type { ReadAccountAuthorization } from "./invitationAccount.ts";
import {
  cardToken,
  contactLimit,
  emptyInbox,
  messageLimit,
  type Inbox,
  type InboxContact,
  type InboxMessage,
} from "./inboxState.ts";
import type { ModelStorage } from "./modelStorage.ts";
import type { Owner, State } from "./state.ts";
import { hash, object, requireValue, text } from "./store.ts";
import { isPeerInboxActorId, PEER_INBOX_TEXT_MAX, type PeerInboxMessage } from "./upstream/peerInbox.ts";

const leaseMs = 120_000;
const person = ({ human: { id, name, avatar } }: Owner) => ({ id, name, avatar });
const peerId = (m: InboxMessage, me: string) => (m.fromId === me ? m.toId : m.fromId);

function receiving(box: Inbox | undefined, generation: number) {
  return box?.generation === generation && !!box.deviceId;
}

function view({ lease, linkId: _, ...message }: InboxMessage, now: number): PeerInboxMessage {
  if (!message.state) return message;
  return { ...message, claimed: !!lease && lease.until > now };
}

function settle(m: InboxMessage, outcome: "manual" | "replied" | "no_reply" | null, at: string) {
  delete m.lease;
  m.requestedAt = null;
  m.state = outcome ? "handled" : "new";
  m.handledAt = outcome ? at : null;
  m.outcome = outcome;
}

function unlink(box: Inbox, contact: InboxContact) {
  box.contacts = box.contacts.filter((c) => c.linkId !== contact.linkId);
  for (const m of box.messages)
    if (m.linkId === contact.linkId && m.state) {
      delete m.lease;
      m.requestedAt = null;
    }
}

export function createInbox(
  store: ModelStorage,
  read: ReadAccountAuthorization,
  changed: (owner: Owner) => void,
) {
  // 名片不进入公开目录。索引只在第一次解析或轮换后重建，事务内再次核对原值与代次。
  let cards: Map<string, string> | undefined;
  function cardKey(value: unknown) {
    requireValue(typeof value === "string" && cardToken.test(value));
    if (!cards) {
      const index = new Map<string, string>();
      for (const [key, owner] of Object.entries(store.read().owners)) {
        const token = owner.inbox?.card?.token;
        if (token) index.set(token, key);
      }
      cards = index;
    }
    return cards.get(value);
  }

  function authorizationKeys(caller: string, route: string, body: unknown) {
    const keys = new Set([caller]);
    if (route === "/inbox/card/preview" || route === "/inbox/contacts/request") {
      const key = cardKey(object(body).token);
      if (key) keys.add(key);
    } else if (!["/inbox/settings", "/inbox/seen", "/inbox/card", "/inbox/colleagues"].includes(route)) {
      const owner = store.read().owners[caller];
      const box = owner?.inbox;
      if (!box) return [...keys];
      // 只向账户桥提交本次写入涉及的已知联系人，不能让任意 actorId 变成账户探针。
      const [, , resource, id] = route.split("/");
      let peer: unknown;
      if (resource === "contacts" && id) peer = id;
      else if (resource === "messages" && id) {
        const message = box.messages.find((m) => m.id === id);
        if (message) peer = peerId(message, owner.human.id);
      } else if (route === "/inbox/messages" && body) peer = object(body).to;
      for (const c of box.contacts) {
        if (peer !== undefined && peer !== c.actorId) continue;
        const key = store.ownerKeyForHuman(c.actorId);
        if (key) keys.add(key);
      }
    }
    return [...keys];
  }

  function request(
    state: State,
    owner: Owner,
    p: CloudPrincipal,
    route: string,
    method: string,
    body: Record<string, unknown>,
    query: URLSearchParams,
    now: number,
  ) {
    const me = owner.human.id;
    const at = new Date(now).toISOString();
    const parts = route.split("/");
    const [, , resource, id, action] = parts;
    const generationOf = (account: Owner) => {
      const access = read({ ownerId: account.human.externalId, region: p.region });
      return access?.active && Number.isSafeInteger(access.generation) && access.generation >= 0
        ? access.generation
        : undefined;
    };
    const generation = generationOf(owner);
    requireValue(generation !== undefined, 401, "AUTH_REQUIRED");
    const box = owner.inbox ?? emptyInbox(generation);
    const enabled = receiving(box, generation);
    const binding = hash(
      JSON.stringify([p.region, p.ownerId, p.deviceId, p.sessionId, box.revision, generation]),
    );

    function accountFor(key: string | undefined) {
      const account = key && state.owners[key];
      if (account && key === hash(p.region + "\0" + account.human.externalId)) return account;
    }
    function linked(actorId: string) {
      const contact = box.contacts.find((c) => c.actorId === actorId);
      if (!contact || contact.generation !== generation) return;
      const peer = accountFor(store.ownerKeyForHuman(actorId));
      if (!peer || generationOf(peer) !== contact.peerGeneration) return;
      const twin = peer.inbox?.contacts.find((c) => c.actorId === me && c.linkId === contact.linkId);
      if (!twin || twin.generation !== contact.peerGeneration || twin.peerGeneration !== generation) return;
      return { peer, contact, twin };
    }
    function currentLink(m: InboxMessage) {
      const pair = linked(peerId(m, me));
      return (
        pair?.contact.relation === "accepted" &&
        pair.twin.relation === "accepted" &&
        pair.contact.linkId === m.linkId
      );
    }
    function requireLease(m: InboxMessage, epoch: unknown) {
      requireValue(!m.recalled && m.state === "new", 409, "INBOX_MESSAGE_SETTLED");
      requireValue(
        enabled &&
          box.deviceId === p.deviceId &&
          currentLink(m) &&
          m.lease?.binding === binding &&
          m.lease.until > now &&
          m.attempts === epoch,
        409,
        "CLAIM_LOST",
      );
    }
    function page(rows: InboxMessage[], nextBefore: string | null) {
      const people = new Map([[me, person(owner)]]);
      for (const actorId of new Set(rows.map((m) => peerId(m, me)))) {
        const pair = linked(actorId);
        if (pair) people.set(actorId, person(pair.peer));
      }
      return { messages: rows.map((m) => view(m, now)), people: Object.fromEntries(people), nextBefore };
    }

    function readInbox() {
      if (route === "/inbox/settings")
        return {
          enabled,
          deviceId: enabled ? box.deviceId : null,
          revision: box.revision,
          thisDevice: p.deviceId,
          seenAt: box.seenAt,
          unseen: box.messages.filter((m) => m.toId === me && !m.recalled && Number(m.seq) > box.seenSeq)
            .length,
        };
      if (route === "/inbox/colleagues") requireValue(false, 403, "ORGANIZATION_REQUIRED");
      if (route === "/inbox/contacts")
        return box.contacts.flatMap((c) => {
          const pair = linked(c.actorId);
          return pair
            ? [
                {
                  ...person(pair.peer),
                  receiving: receiving(pair.peer.inbox, c.peerGeneration),
                  createdAt: c.createdAt,
                  relation: c.relation,
                },
              ]
            : [];
        });
      if (route === "/inbox/messages") {
        const direction = query.get("box");
        const limit = Number(query.get("limit") ?? 100);
        const before = Number(query.get("before") ?? Number.MAX_SAFE_INTEGER);
        const filter = query.get("state");
        requireValue(
          (direction === "in" || direction === "out") &&
            Number.isSafeInteger(limit) &&
            limit >= 1 &&
            limit <= 100 &&
            Number.isSafeInteger(before) &&
            before > 0 &&
            (filter === null || filter === "new" || filter === "handled"),
        );
        const list = box.messages
          .filter(
            (m) =>
              (direction === "in" ? m.toId : m.fromId) === me &&
              Number(m.seq) < before &&
              (!filter || m.state === filter),
          )
          .reverse();
        const rows = list.slice(0, limit);
        return page(rows, list.length > limit ? rows.at(-1)!.seq : null);
      }
      if (resource === "threads" && parts.length === 4 && isPeerInboxActorId(id)) {
        const rows = box.messages.filter((m) => m.threadId === id);
        requireValue(rows.length, 404, "INBOX_MESSAGE_NOT_FOUND");
        return page(rows, null);
      }
      requireValue(false, 404, "NOT_FOUND");
    }

    function cardRequest(generation: number) {
      const peer = accountFor(cardKey(body.token));
      requireValue(
        peer?.inbox?.card &&
          peer.inbox.card.token === body.token &&
          generationOf(peer) === peer.inbox.card.generation,
        404,
        "CARD_NOT_FOUND",
      );
      const actorId = peer.human.id;
      const existing = linked(actorId);
      if (route === "/inbox/card/preview")
        return {
          ...person(peer),
          relation: me === actorId ? "self" : (existing?.contact.relation ?? "none"),
        };
      requireValue(actorId !== me);
      if (existing) return { relation: existing.contact.relation };
      const other = peer.inbox;
      // 两边任一账户撤权后重新交换名片，旧关系和旧消息的执行权限不能复活。
      for (const c of box.contacts) if (c.actorId === actorId) unlink(box, c);
      for (const c of other.contacts) if (c.actorId === me) unlink(other, c);
      requireValue(
        box.contacts.length < contactLimit && other.contacts.length < contactLimit,
        429,
        "RATE_LIMITED",
      );
      const linkId = randomUUID();
      const peerGeneration = peer.inbox.card.generation;
      box.contacts.push({ actorId, linkId, generation, peerGeneration, relation: "outgoing", createdAt: at });
      other.contacts.push({
        actorId: me,
        linkId,
        generation: peerGeneration,
        peerGeneration: generation,
        relation: "incoming",
        createdAt: at,
      });
      owner.inbox = box;
      changed(owner);
      changed(peer);
      return { relation: "outgoing" };
    }

    function sendMessage() {
      const content = text(body.text, PEER_INBOX_TEXT_MAX).trim();
      requireValue(content && isPeerInboxActorId(body.to) && body.to !== me);
      const reply =
        body.replyToId === undefined ? undefined : box.messages.find((m) => m.id === body.replyToId);
      if (body.replyToId !== undefined)
        requireValue(
          reply && !reply.recalled && reply.fromId === body.to && currentLink(reply),
          404,
          "REPLY_TARGET_NOT_FOUND",
        );
      if (body.settle !== undefined) {
        requireValue(reply);
        requireLease(reply, object(body.settle).epoch);
      }
      const pair = linked(body.to);
      requireValue(
        pair?.contact.relation === "accepted" && pair.twin.relation === "accepted",
        403,
        "CONTACT_REQUIRED",
      );
      const other = pair.peer.inbox;
      requireValue(other && receiving(other, pair.contact.peerGeneration), 409, "INBOX_UNAVAILABLE");
      requireValue(
        box.messages.length < messageLimit && other.messages.length < messageLimit,
        507,
        "STORAGE_LIMIT",
      );
      if (reply && body.settle !== undefined) settle(reply, "replied", at);
      const messageId = randomUUID();
      const common = {
        id: messageId,
        threadId: reply?.threadId ?? messageId,
        fromId: me,
        toId: body.to,
        replyToId: reply?.id ?? null,
        text: content,
        createdAt: at,
        recalled: false,
        linkId: pair.contact.linkId,
      };
      box.messages.push({ ...common, seq: String(owner.seq + 1) });
      other.messages.push({
        ...common,
        seq: String(pair.peer.seq + 1),
        state: "new",
        attempts: 0,
        requestedAt: null,
        outcome: null,
        handledAt: null,
      });
      changed(owner);
      changed(pair.peer);
      // 幂等回执只记 ID，避免撤回后还能从旧回执取回正文。
      return { id: messageId };
    }
    function changeMessage() {
      requireValue(resource === "messages" && parts.length === 5 && isPeerInboxActorId(id), 404, "NOT_FOUND");
      const m = box.messages.find((row) => row.id === id);
      requireValue(m && (action === "recall" ? m.fromId : m.toId) === me, 404, "INBOX_MESSAGE_NOT_FOUND");
      if (action === "recall") {
        const peer = accountFor(store.ownerKeyForHuman(m.toId));
        const copy = peer?.inbox?.messages.find((row) => row.id === id && row.fromId === me);
        requireValue(peer && copy, 500, "INVALID_STORE");
        m.text = copy.text = null;
        m.recalled = copy.recalled = true;
        delete copy.lease;
        copy.requestedAt = null;
        changed(peer);
        changed(owner);
        return { recalled: true };
      }
      requireValue(!m.recalled, 409, "INBOX_MESSAGE_SETTLED");
      if (action === "claim") {
        if (body.epoch !== undefined) {
          requireLease(m, body.epoch);
          m.lease!.until = now + leaseMs;
        } else {
          requireValue(enabled && box.deviceId === p.deviceId, 403, "NOT_HANDLING_DEVICE");
          requireValue(currentLink(m), 409, "CLAIM_LOST");
          requireValue(m.state === "new", 409, "INBOX_MESSAGE_SETTLED");
          requireValue(!m.lease || m.lease.until <= now, 409, "CLAIM_LOST");
          m.attempts = (m.attempts ?? 0) + 1;
          m.lease = { binding, until: now + leaseMs };
          changed(owner);
        }
        return { epoch: m.attempts, message: view(m, now) };
      }
      if (action === "release") {
        requireLease(m, body.epoch);
        delete m.lease;
        m.requestedAt = null;
        changed(owner);
        return { released: true };
      }
      if (action === "request") {
        requireValue(enabled && currentLink(m), 409, "INBOX_UNAVAILABLE");
        requireValue(m.state === "new", 409, "INBOX_MESSAGE_SETTLED");
        m.requestedAt = at;
        changed(owner);
        return { requested: true };
      }
      requireValue(action === "state", 404, "NOT_FOUND");
      if (body.epoch !== undefined) {
        requireValue(body.state === "handled" && body.outcome === "no_reply");
        requireLease(m, body.epoch);
        settle(m, "no_reply", at);
      } else {
        requireValue(
          (body.state === "new" && body.outcome === undefined) ||
            (body.state === "handled" && body.outcome === "manual"),
        );
        settle(m, body.state === "handled" ? "manual" : null, at);
      }
      changed(owner);
      return { state: m.state };
    }

    if (method === "GET") return readInbox();
    requireValue(method === "POST", 405, "METHOD_NOT_ALLOWED");
    if (route === "/inbox/card/preview" || route === "/inbox/contacts/request") return cardRequest(generation);
    owner.inbox = box;
    if (route === "/inbox/card") {
      requireValue(body.rotate === undefined || typeof body.rotate === "boolean");
      if (body.rotate || box.card?.generation !== generation) {
        box.card = { token: randomBytes(12).toString("base64url"), generation };
        cards = undefined;
      }
      return { issued: true, generation };
    }
    if (route === "/inbox/settings") {
      requireValue(body.expectedRevision === box.revision, 409, "REVISION_CONFLICT", {
        revision: box.revision,
      });
      requireValue(typeof body.enabled === "boolean");
      const previousDevice = enabled ? box.deviceId : null;
      requireValue(
        body.deviceId === (body.enabled ? p.deviceId : previousDevice),
        403,
        "NOT_HANDLING_DEVICE",
      );
      box.deviceId = body.enabled ? p.deviceId : null;
      box.generation = generation;
      box.revision++;
      for (const m of box.messages) delete m.lease;
      changed(owner);
      return { revision: box.revision };
    }
    if (route === "/inbox/seen") {
      box.seenAt = at;
      box.seenSeq = owner.seq;
      changed(owner);
      return { seenAt: at };
    }
    if (resource === "contacts" && parts.length === 5 && isPeerInboxActorId(id)) {
      const pair = linked(id);
      requireValue(pair && pair.peer.inbox, 404, "CONTACT_NOT_FOUND");
      const { peer, contact, twin } = pair;
      if (action === "decide") {
        requireValue(typeof body.accept === "boolean");
        requireValue(
          contact.relation === "incoming" && twin.relation === "outgoing",
          409,
          "CONTACT_CONFLICT",
        );
      } else requireValue(action === "remove", 404, "NOT_FOUND");
      if (action === "decide" && body.accept) {
        contact.relation = twin.relation = "accepted";
      } else {
        unlink(box, contact);
        unlink(pair.peer.inbox, twin);
      }
      changed(owner);
      changed(peer);
      return { updated: true };
    }

    if (route === "/inbox/messages") return sendMessage();
    return changeMessage();
  }
  return { authorizationKeys, request };
}

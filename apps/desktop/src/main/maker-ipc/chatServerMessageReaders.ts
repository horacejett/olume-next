// v0.1.206 chatServerReadsCore, message readers only. Other chat reads retain the OLUME transport.
import { z } from 'zod';
import { projectMessageReaders } from '@cindy/maker-shared/chat-read-receipts';
import type { BotGroupMessageReaders, ChatServerApi } from '@cindy/maker-shared/botGroupChat';
import type { Member } from './chatServer.js';
const id = z.string().uuid();
type Reply<K extends keyof ChatServerApi> = Omit<Extract<Awaited<ReturnType<NonNullable<ChatServerApi[K]>>>, { ok: true }>, 'ok'>;
type MemberName = (member: Member, members: Member[]) => string;
export const MESSAGE_READERS_TTL_MS = 60_000;
export const MESSAGE_READERS_CACHE_LIMIT = 200;
export const readersInput = z.object({ groupId: id, messageId: id }).strict();
const readersReply = z.object({
  messageId: id, eligibleCount: z.number().int().min(0),
  readCount: z.number().int().min(0).optional(), listed: z.boolean().optional(),
  readers: z.array(z.object({ actorId: id, readAt: z.string().nullable() })),
});
export function inviteResponse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error('CHAT_RESPONSE_INVALID');
  return parsed.data;
}

export interface MessageReadersPorts {
  supported(): boolean;
  room(groupId: string): Promise<string>;
  refresh(room: string): Promise<unknown>;
  api<T>(route: string): Promise<T>;
  memberName: MemberName;
  checkAccess(room: string): void;
  canCache(room: string): boolean;
  now?(): number;
}

export function createMessageReaders(ports: MessageReadersPorts) {
  const now = ports.now ?? Date.now;
  const cache = new Map<string, { at: number; value: BotGroupMessageReaders }>();
  let epoch = 0;
  async function read(input: unknown): Promise<Reply<'readers'>> {
    const i = readersInput.parse(input);
    if (!ports.supported()) throw new Error('CHAT_UNAVAILABLE');
    const room = await ports.room(i.groupId);
    const key = `${room}:${i.messageId}`;
    const known = cache.get(key);
    if (known && now() - known.at < MESSAGE_READERS_TTL_MS) return { readers: known.value };
    await ports.refresh(room);
    const started = epoch;
    const reply = inviteResponse(readersReply, await ports.api(`/conversations/${room}/messages/${i.messageId}/readers`));
    const members = await ports.api<Member[]>(`/conversations/${room}/members`);
    const nameOf = (actorId: string) => { const member = members.find(m => m.id === actorId); return member ? ports.memberName(member, members) : null; };
    const value = projectMessageReaders(reply, members, nameOf);
    ports.checkAccess(room);
    if (ports.canCache(room)) {
      if (started === epoch) cache.set(key, { at: now(), value });
      while (cache.size > MESSAGE_READERS_CACHE_LIMIT) cache.delete(cache.keys().next().value!);
    }
    return { readers: value };
  }
  return {
    read,
    forget(room: string) { epoch++; for (const key of cache.keys()) if (key.startsWith(`${room}:`)) cache.delete(key); },
    reset() { cache.clear(); epoch++; },
    clear() { cache.clear(); },
  };
}

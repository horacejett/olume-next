import { it, vi, expect } from 'vitest';
import type { Member } from '../chatServer.js';
import { createMessageReaders } from '../chatServerMessageReaders.js';
const ROOM = '00000000-0000-4000-8000-000000000001';
const ANN = '00000000-0000-4000-8000-0000000000a2';
const BOB = '00000000-0000-4000-8000-0000000000a3';
const MSG = '00000000-0000-4000-8000-0000000000b1';
const members = [{ id: ANN, kind: 'human', name: 'Ann', state: 'joined' }, { id: BOB, kind: 'human', name: 'Bob', state: 'left' }] as unknown as Member[];

const projector = { memberName: (member: Member) => member.name };
  it('does not cache readers fetched across a forget and honours the writable gate', async () => {
    let release: () => void = () => {};
    const api = vi.fn(async (route: string) => {
      if (route.endsWith('/members')) return members;
      await new Promise<void>(resolve => { release = resolve; });
      return { messageId: MSG, eligibleCount: 1, readers: [{ actorId: ANN, readAt: null }] };
    });
    let writable = true;
    const readers = createMessageReaders({
      supported: () => true, room: async id => id, refresh: async () => undefined, api: api as never, memberName: projector.memberName,
      checkAccess: () => {}, canCache: () => writable,
    });
    const first = readers.read({ groupId: ROOM, messageId: MSG });
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    readers.forget(ROOM);
    release();
    await first;
    const second = readers.read({ groupId: ROOM, messageId: MSG });
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(3));
    release();
    await second;
    await readers.read({ groupId: ROOM, messageId: MSG });
    expect(api).toHaveBeenCalledTimes(4);
    readers.clear();
    writable = false;
    const third = readers.read({ groupId: ROOM, messageId: MSG });
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(5));
    release();
    await third;
    const fourth = readers.read({ groupId: ROOM, messageId: MSG });
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(7));
    release();
    await fourth;
  });

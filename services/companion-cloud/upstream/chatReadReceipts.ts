// Copyright 2026 XD Inc. Apache-2.0. makecindy/cindy v0.1.206 ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87
// 摘取 packages/maker-shared/src/chatReadReceipts.ts 的主会话与话题已读判断，保留上游序号处理。
export const MAIN_READ_KEY = 'main';

export type OthersReadEntries = ReadonlyArray<{ thread_key: string; read_seq: string }>;

export const readReceiptKey = (threadRootId?: string | null): string => threadRootId ? threadRootId.toLowerCase() : MAIN_READ_KEY;

const sequence = (value: unknown): bigint | null => typeof value === 'string' && /^\d{1,30}$/.test(value) ? BigInt(value) : null;

export function othersReadMap(entries: OthersReadEntries | undefined): Map<string, bigint> | null {
  if (!entries) return null;
  const map = new Map<string, bigint>();
  for (const entry of entries) {
    const seq = sequence(entry?.read_seq);
    const key = typeof entry?.thread_key === 'string' ? entry.thread_key.toLowerCase() : null;
    if (key !== null && seq !== null && seq > (map.get(key) ?? -1n)) map.set(key, seq);
  }
  return map;
}

export function isReadByOthers(seq: string, threadRootId: string | null | undefined, positions: ReadonlyMap<string, bigint>): boolean {
  const value = sequence(seq);
  return value !== null && value <= (positions.get(readReceiptKey(threadRootId)) ?? 0n);
}

import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { protectRunHistory } from '../src/run-history.mjs';

it('持久层只接收执行事实，过滤存量敏感字段和不可信游标', async () => {
  const facts = {
    id: randomUUID(), service: 'googledrive', actionId: 'googledrive.changes.getStartPageToken', caller: 'http',
    startedAt: '2026-12-10T06:00:00.000Z', completedAt: '2026-12-10T06:00:00.100Z', durationMs: 100, ok: true,
  };
  const extras = {
    ...facts, scope: 'scope-for-access-control', inputSummary: 'sensitive input',
    outputSummary: 'sensitive output', connectionProfile: { email: 'sensitive@example.invalid' },
    errorMessage: 'sensitive error', connectionId: 'account-private-id',
  };
  const forgedCursor = encodeURIComponent(JSON.stringify({
    id: facts.id, startedAt: facts.startedAt, secret: 'sensitive cursor field',
  }));
  const exactCursor = encodeURIComponent(JSON.stringify({ startedAt: facts.startedAt, id: facts.id }));
  const raw = {
    add: vi.fn(async (_record: unknown) => ({ retentionApplied: true })),
    list: vi.fn(async (_query: unknown) => ({
      items: [extras, { ...extras, actionId: { leaking: 'sensitive hidden' } }], nextCursor: forgedCursor,
    })),
    get: vi.fn(async (_id: string) => extras),
    deleteByScope: vi.fn(async (_scope: string) => 2),
  };
  const safe = protectRunHistory(raw);
  await safe.add(extras);
  expect(raw.add).toHaveBeenCalledExactlyOnceWith({ ...facts, scope: extras.scope });
  await expect(safe.list({ service: 'github' })).resolves.toEqual({ items: [facts], nextCursor: exactCursor });
  expect(raw.list).toHaveBeenCalledExactlyOnceWith({ service: 'github' });
  await expect(safe.get(facts.id)).resolves.toEqual(facts);
  await expect(safe.deleteByScope(extras.scope)).resolves.toBe(2);
  expect(raw.deleteByScope).toHaveBeenCalledExactlyOnceWith(extras.scope);
});

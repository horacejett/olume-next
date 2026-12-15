// Cindy v0.1.180 control.test.ts 的离线删除和回退场景。此处通过模拟的权限与传输端验收。
import { describe, expect, it, vi } from 'vitest';
import { deleteCompanion, readCompanionDeletionMarker, type CompanionDeletionMarker } from '../retirement.js';
import { fakeApi, rejection } from './fakes.js';

const actorId = 'actor-1';
const key = 'companion.deleted.v2:actor-1';
const marker = { actorId, disposition: 'keep_project' } as const;
const options = { ...marker, isAuthorized: () => true };
const base = { disabled: true, homeDeviceId: null };

describe('offline companion deletion and disposition convergence', () => {
  it.each(['purge', 'keep_project'] as const)('deletes an offline companion via cloud with %s disposition', async disposition => {
    const { api, calls } = fakeApi(() => ({ revision: 1 }));
    await deleteCompanion({ ...options, api, disposition });
    expect(calls).toEqual([
      { route: '/preferences', method: 'POST', data: { key, operationId: key, expectedRevision: 0, value: { actorId, disposition } }, actorId: undefined },
      { route: '/actors/actor-1', method: 'PATCH', data: base, actorId: undefined },
    ]);
  });

  it('sends deleteDisposition on PATCH when supported and falls back on 400 INVALID_INPUT from older replicas', async () => {
    let attempts = 0;
    const { api, calls } = fakeApi((_route, method) => {
      if (method === 'PATCH' && !attempts++) throw rejection(400, 'INVALID_INPUT');
      return {};
    });
    await deleteCompanion({ ...options, api, companionDeleteDisposition: 1, expectedHomeDeviceId: 'desk' });
    expect(calls.slice(1).map(call => call.data)).toEqual([
      { ...base, expectedHomeDeviceId: 'desk', deleteDisposition: 'keep_project' },
      { ...base, expectedHomeDeviceId: 'desk' },
    ]);
  });

  it.each([[403, 'FORBIDDEN'], [404, 'ACTOR_NOT_FOUND'], [409, 'HOME_DEVICE_CONFLICT'],
    [409, 'REVISION_CONFLICT'], [500, 'INVALID_INPUT'], [400, 'INVALID_FIELD']] as const)(
    'does not retry or grant local cleanup on %s %s', async (status, code) => {
      const { api, calls } = fakeApi((_route, method) => {
        if (method === 'PATCH') throw rejection(status, code);
        return {};
      });
      await expect(deleteCompanion({ ...options, api, companionDeleteDisposition: 1 })).rejects.toThrow(code);
      expect(calls.filter(call => call.method === 'PATCH')).toHaveLength(1);
    });

  it('replays a matching revision conflict as the same human and refuses a different choice', async () => {
    const { api, calls } = fakeApi((_route, method) => {
      if (method === 'POST') throw rejection(409, 'REVISION_CONFLICT');
      return [{ key, value: marker }];
    });
    await deleteCompanion({ ...options, api });
    await expect(deleteCompanion({ ...options, api, disposition: 'purge' })).rejects.toThrow('REVISION_CONFLICT');
    expect(calls.map(call => call.method)).toEqual(['POST', 'GET', 'PATCH', 'POST', 'GET']);
    expect(calls.every(call => !call.actorId)).toBe(true);
    expect(calls[1]?.route).toBe('/preferences?key=companion.deleted.v2%3Aactor-1');
  });

  it.each(['before', 'after marker', 'before fallback'])('requires the original permission %s', async stage => {
    let allowed = stage !== 'before';
    const isAuthorized = vi.fn((request: CompanionDeletionMarker) =>
      allowed && request.actorId === actorId && request.disposition === 'keep_project');
    const { api, calls } = fakeApi((_route, method) => {
      if (stage === 'after marker' || method === 'PATCH') allowed = false;
      if (method === 'PATCH') throw rejection(400, 'INVALID_INPUT');
      return {};
    });
    await expect(deleteCompanion({ ...options, api, isAuthorized, companionDeleteDisposition: 1 })).rejects.toThrow('PERMISSION_DENIED');
    expect(calls).toHaveLength(stage === 'before' ? 0 : stage === 'after marker' ? 1 : 2);
  });

  it.each([null, 'purge', { disposition: 'keep_project' }, { actorId, disposition: 'other' }, { actorId: 'old', disposition: 'purge' }])(
    'refuses unbound and invalid v2 marker %j', async value => {
      const { api } = fakeApi(() => [{ key, value }, { key: 'companion.deleted.v1:actor-1', value: marker }]);
      expect(await readCompanionDeletionMarker(api, actorId)).toBeNull();
    });
});

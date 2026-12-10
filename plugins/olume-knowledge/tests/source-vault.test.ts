import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import {
  approvedKnowledgeSourceCredential,
  handleKnowledgeSourceVault,
  KNOWLEDGE_SOURCE_VAULT_PATH as route,
  knowledgeSourceRequest,
} from '../../../apps/desktop/src/main/cindy-brain/knowledgeSourceVault.js';
import { execute } from '../node/operations.js';

const sourceId = (index: number) => 'ks_' + index.toString(16).padStart(24, '0');
const profile = { kind: 'bisheng', url: 'http://localhost:4001/warehouse/', name: '仓储规程', username: 'user-one', local: true };
const blank = { generation: null, epoch: null };

function fixture(records = new Map<string, string>()) {
  let active = true;
  const approved: string[] = [];
  type Confirmation = Parameters<typeof handleKnowledgeSourceVault>[0]['confirm'];
  let confirm: Confirmation = async ({ url }) => { approved.push(url); return true; };
  const call = (method: string, suffix = '', data?: unknown) => handleKnowledgeSourceVault({
    method, pathname: route + suffix, isCurrent: () => active,
    readBodyText: async () => JSON.stringify(data),
    vault: {
      keys: () => [...records.keys()],
      read: source => records.get(source) ?? null,
      write: (source, value) => { records.set(source, value); return true; },
      remove: source => { records.delete(source); return true; },
    },
    confirm: value => confirm(value),
  });
  return { call, records, approved, setCurrent: (value: boolean) => { active = value; },
    setConfirm: (value: Confirmation) => { confirm = value; } };
}

test('per-source vault keeps 12 same-host accounts distinct and returns sanitized metadata after reopening', async () => {
  const f = fixture();
  for (let index = 1; index <= 12; index++) {
    const response = await f.call('PUT', '/' + sourceId(index), {
      action: 'connect', profile: { ...profile, name: `组织 ${index}`, username: `user-${index}` },
      credential: `fixture-password-${index}`, ...blank,
    });
    equal(response.status, 200);
    ok(!response.body!.includes('fixture-password-'));
  }
  deepEqual([...new Set(f.approved)], [profile.url]);

  const reopened = fixture(f.records);
  const listed = await reopened.call('GET');
  equal(listed.status, 200);
  const entries = JSON.parse(listed.body!).sources;
  equal(entries.length, 12);
  ok(!listed.body!.includes('credential'));
  const privateRequests: Array<Record<string, string>> = [];
  for (const index of [5, 12]) {
    const key = sourceId(index);
    const { generation, epoch } = entries.find((entry: { source: string }) => entry.source === key);
    const request = knowledgeSourceRequest(key + '/bases', { generation, epoch })!;
    const credential = approvedKnowledgeSourceCredential(reopened.records.get(key)!, request);
    ok(credential);
    const result = await execute({ method: key + '/bases', params: { generation },
      cindy: { secrets: { [key]: credential } },
    }, () => async (input, init) => {
      const url = new URL(input as string);
      equal(url.origin, 'http://localhost:4001');
      if (url.pathname.endsWith('/public_key')) return new Response(null, { status: 404 });
      if (url.pathname.endsWith('/login')) {
        privateRequests.push(JSON.parse(String(init?.body)));
        return Response.json({ status_code: 200, data: { access_token: 'synthetic' } });
      }
      return Response.json({ status_code: 200, data: { data: [{ id: 7, name: `资料 ${index}` }] } });
    });
    equal(result.ok, true);
    ok(JSON.stringify(result).includes(`资料 ${index}`));
  }
  deepEqual(privateRequests, [
    { user_name: 'user-5', password: 'fixture-password-5' },
    { user_name: 'user-12', password: 'fixture-password-12' },
  ]);
});

test('source listing is paginated, including drafts, without a fixed total or credential in the replies', async () => {
  const f = fixture();
  for (let index = 1; index <= 46; index++) {
    equal((await f.call('PUT', '/' + sourceId(index),
      { action: 'draft', ...blank, profile, credential: 'excluded', startDisabled: true })).status, 200);
  }
  equal(f.approved.length, 0);
  const first = JSON.parse((await f.call('GET')).body!);
  const second = JSON.parse((await f.call('GET', '/page/' + first.next)).body!);
  equal(first.sources.length, 40);
  equal(second.sources.length, 6);
  ok([...first.sources, ...second.sources].every(entry => entry.state === 'draft' && !entry.saved));
  ok([...f.records.values()].every(value => !value.includes('excluded')));
  equal(approvedKnowledgeSourceCredential(f.records.get(sourceId(46))!,
    knowledgeSourceRequest(sourceId(46) + '/search', second.sources.at(-1))!), undefined);
});

test('an unreadable encrypted record stays untouched while neighboring sources are listed', async () => {
  const f = fixture();
  const damaged = sourceId(4);
  f.records.set(damaged, 'unreadable fixture');
  const ready = sourceId(5);
  await f.call('PUT', '/' + ready, { action: 'connect', ...blank, profile, credential: 'fixture' });
  const page = JSON.parse((await f.call('GET')).body!);
  deepEqual(page.unavailable, [damaged]);
  equal(page.sources[0].source, ready);
  equal(f.records.get(damaged), 'unreadable fixture');
  equal((await f.call('GET', '/' + ready)).status, 200);
  equal((await f.call('GET', '/' + damaged)).status, 500);
});

test('cancellation, stale owner, and deletion during confirmation cannot write or recreate a source', async () => {
  const f = fixture();
  const suffix = '/' + sourceId(12);
  const config = { action: 'connect', ...blank, profile, credential: 'fixture-password' };
  f.setConfirm(async () => false);
  equal((await f.call('PUT', suffix, config)).status, 403);
  equal(f.records.size, 0);

  const entered = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<boolean>();
  f.setConfirm(async () => { entered.resolve(); return answer.promise; });
  const pending = f.call('PUT', suffix, config);
  await entered.promise;
  f.setCurrent(false);
  answer.resolve(true);
  equal((await pending).status, 403);
  equal(f.records.size, 0);
  equal((await f.call('GET')).status, 403);

  f.setCurrent(true);
  f.setConfirm(async () => true);
  const before = JSON.parse((await f.call('PUT', suffix, config)).body!);
  const editing = Promise.withResolvers<void>();
  const edited = Promise.withResolvers<boolean>();
  f.setConfirm(async () => { editing.resolve(); return edited.promise; });
  const replace = f.call('PUT', suffix, { ...config, generation: before.generation, epoch: before.epoch,
    profile: { ...profile, url: 'http://localhost:3001/new' }, credential: 'fixture-replacement' });
  await editing.promise;
  equal((await f.call('DELETE', suffix, { generation: before.generation, epoch: before.epoch })).status, 204);
  edited.resolve(true);
  equal((await replace).status, 409);
  equal(f.records.size, 0);
});

test('disable and re-enable rotates epoch, protects stale methods and requires the real source generation', async () => {
  const f = fixture();
  const source = sourceId(7);
  const suffix = '/' + source;
  const edited = JSON.parse((await f.call('PUT', suffix, { action: 'connect', profile, credential: 'fixture', ...blank })).body!);
  const original = knowledgeSourceRequest(source + '/search', edited)!;
  ok(approvedKnowledgeSourceCredential(f.records.get(source)!, original));
  const disabled = JSON.parse((await f.call('PUT', suffix, { ...edited, action: 'toggle', enabled: false })).body!);
  equal(approvedKnowledgeSourceCredential(f.records.get(source)!, original), undefined);
  const resumed = JSON.parse((await f.call('PUT', suffix, { ...disabled, action: 'toggle', enabled: true })).body!);
  equal(approvedKnowledgeSourceCredential(f.records.get(source)!, original), undefined);
  ok(approvedKnowledgeSourceCredential(f.records.get(source)!, knowledgeSourceRequest(source + '/search', resumed)!));
  equal(approvedKnowledgeSourceCredential(f.records.get(source)!, knowledgeSourceRequest(source + '/search/extra', resumed)!), undefined);
  equal((await f.call('PUT', suffix, { ...resumed, action: 'connect', profile: { ...profile, local: false },
    credential: 'fixture' })).status, 400);
});

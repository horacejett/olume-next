import { deepEqual, equal, ok, rejects } from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { changeSealedConnection, listKnowledgeSources, newKnowledgeSource, readSourceConfiguration,
  setConnectionEnabled } from '../connection-state.js';
import { execute } from '../node/operations.js';

interface Saved {
  generation?: string;
  epoch?: string;
  state?: string;
  sealed?: string;
  name?: string;
  source?: string;
}

function temporaryAccount() {
  let db: { connections?: Record<string, Saved>; knowledgeScope?: string } = {};
  let keyWrites = 0;
  let broken = false;
  const vault = new Map<string, string>();
  const secret = '仅用于隔离测试的口令';
  let gate = Promise.resolve();
  const locks = { request: (_name: string, _options: object, work: () => Promise<unknown>) => {
    const request = gate.then(work);
    gate = request.then(() => {}, () => {});
    return request;
  } };
  const fetcher = async (path: string, init?: RequestInit) => {
    if (path === '/kv') {
      if (init?.method === 'PUT') {
        ok(!String(init.body).includes(secret));
        if (broken) return new Response(null, { status: 500 });
        db = JSON.parse(String(init.body));
      }
      return Response.json(db);
    }
    if (path === '/secrets') return Response.json(['vault_input', 'vault_key'].map(key => ({ key, saved: vault.has(key) })));
    ok(['/secrets/vault_input', '/secrets/vault_key'].includes(path));
    const key = path.split('/')[2];
    if (init?.method === 'DELETE') vault.delete(key);
    else {
      if (key === 'vault_key') keyWrites++;
      vault.set(key, JSON.parse(String(init?.body)).value);
    }
    return new Response(null, { status: 204 });
  };
  const save = async (source = newKnowledgeSource(), expected: Saved | null = null, remove = false) => {
    const generation = randomUUID();
    const profile = { kind: 'gbrain', name: source, url: 'https://provider.example/mcp', local: false };
    const value = remove ? undefined : JSON.stringify({ version: 2, ...profile, credential: secret, revision: generation, source });
    await changeSealedConnection({
      source, generation, profile, value, locks, fetcher, enabled: true, expected,
      seal: async (params: Record<string, unknown>) => {
        ok(!JSON.stringify(params).includes(secret));
        const result = await execute({ method: 'vault/seal', params, cindy: { secrets: Object.fromEntries(vault) } });
        if (!result.ok) throw new Error(result.error);
        return result.value;
      },
    });
    return source;
  };
  return { save, db: () => db, keyWrites: () => keyWrites, fetcher, locks, vault, broken: () => { broken = true; } };
}

test('并发新建十二个同域知识源，重读独立配置，停用、恢复和删除保持其余凭据', async () => {
  const account = temporaryAccount();
  const { save, fetcher, locks, vault } = account;
  const ids = await Promise.all(Array.from({ length: 12 }, () => save()));
  equal(account.keyWrites(), 1);
  equal(vault.has('vault_input'), false);
  const { configured } = await listKnowledgeSources(fetcher);
  equal(configured.length, 12);
  ok(!JSON.stringify(configured).includes('sealed'));
  const source = ids[0];
  const initial = await readSourceConfiguration(fetcher, source);
  const state = { fetcher, locks, source, generation: initial!.generation };
  await setConnectionEnabled({ ...state, epoch: randomUUID(), enabled: false });
  equal((await readSourceConfiguration(fetcher, source))?.state, 'disabled');
  await rejects(save(source, initial!), /configurationChanged/u);
  await setConnectionEnabled({ ...state, epoch: randomUUID(), enabled: true });
  const ready = await readSourceConfiguration(fetcher, source);
  equal(ready!.sealed, initial!.sealed);
  await save(source, ready!, true);
  equal((await listKnowledgeSources(fetcher)).configured.length, 11);
  const other = temporaryAccount();
  equal((await listKnowledgeSources(other.fetcher)).configured.length, 0);
});

test('密钥异常或写入失败时保留旧记录，不能替换密钥，清除临时槽', async () => {
  const account = temporaryAccount();
  const source = await account.save();
  const config = await readSourceConfiguration(account.fetcher, source);
  const key = account.vault.get('vault_key')!;
  const before = structuredClone(account.db());
  account.vault.delete('vault_key');
  await rejects(account.save(source, config), /vaultMismatch/u);
  equal(account.keyWrites(), 1);
  account.vault.set('vault_key', 'a'.repeat(64));
  await rejects(account.save(source, config), /credentialUnavailable/u);
  equal(account.vault.has('vault_input'), false);
  account.vault.set('vault_key', key);
  account.broken();
  await rejects(account.save(source, config), /configurationUnavailable/u);
  equal(account.vault.has('vault_input'), false);
  deepEqual(account.db(), before);
});

test('旧候选槽、未识别密文或异常配置均禁止误覆盖', async () => {
  const account = temporaryAccount();
  for (const id of ['source1', 'source2', newKnowledgeSource()]) {
    account.db().connections = { [id]: { state: 'ready', generation: randomUUID() } };
    await rejects(account.save(), /legacyConflict/u);
    equal(account.keyWrites(), 0);
  }
});

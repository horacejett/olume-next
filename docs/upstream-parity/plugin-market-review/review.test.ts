import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { createMarketModel, type PluginMarketOptions } from '../../../services/plugin-market/model.ts';
import { packageBytes } from '../../../services/plugin-market/testFixtures.ts';
import { packageHash } from '../../../services/plugin-market/package.ts';
import type { CloudPrincipal } from '../../../services/cloud-contract.ts';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
async function fixture() {
  const directory = mkdtempSync(path.join(tmpdir(), 'olume-market-readonly-review-'));
  let clock = Date.parse('2026-11-03T00:00:00.000Z');
  let revoked = false;
  let profileHook: (() => void | Promise<void>) | undefined;
  const principal: CloudPrincipal = { ownerId: 'SYNTHETIC_ACCOUNT', region: 'cn', sessionId: 'SYNTHETIC_SESSION', deviceId: 'SYNTHETIC_DEVICE', expiresAt: clock + 3600_000 };
  const assertActive = (candidate: CloudPrincipal = principal) => { if (revoked || candidate.expiresAt <= clock || candidate.ownerId !== principal.ownerId || candidate.sessionId !== principal.sessionId || candidate.deviceId !== principal.deviceId) throw Object.assign(new Error('未授权'), { status: 401 }); };
  const options: PluginMarketOptions = {
    dataDir: directory, region: 'cn', authority: 'https://auth.synthetic.invalid', publicBaseUrl: 'https://market.synthetic.invalid', now: () => clock,
    authenticate: async () => { assertActive(); return { ...principal }; },
    readSubject: candidate => { assertActive(candidate); return 'SYNTHETIC_MEMBERSHIP'; },
    readAccountProfile: async candidate => { await profileHook?.(); assertActive(candidate); return { ownerId: principal.ownerId, region: principal.region, displayName: '合成昵称', avatarUrl: null }; },
  };
  let model = createMarketModel(options);
  const identity = await model.authenticate('SYNTHETIC');
  const body = (bytes: Buffer, pluginId: string | null = null, version = '1.0.0') => ({ source: 'manual', sizeBytes: bytes.length, sha256: packageHash(bytes), target: { pluginId, ghostId: 'hello-market', version, expectedRelease: null } });
  const upload = (ticket: string, bytes: Buffer) => model.upload(ticket, Readable.from([bytes]) as IncomingMessage);
  const ticket = (url: string) => new URL(url).searchParams.get('ticket')!;
  async function prepared(fields: Record<string, unknown> = {}, pluginId: string | null = null, version = '1.0.0') {
    const bytes = await packageBytes(fields);
    const result = await model.prepare(identity, body(bytes, pluginId, version), randomUUID());
    return { bytes, op: result.body, ticket: ticket(result.body.upload!.putUrl) };
  }
  async function submitted() {
    const h = await prepared(); await upload(h.ticket, h.bytes); await model.commit(identity, h.op.operationId);
    const op = model.operation(h.op.operationId, principal.ownerId);
    const receipt = op.receipt!;
    const release = model.store.read().releases.find(row => row.id === receipt.releaseId)!;
    return { ...h, receipt, release };
  }
  cleanups.push(async () => { await model.close(); rmSync(directory, { recursive: true, force: true }); });
  return { directory, identity, principal, prepared, submitted, upload, ticket,
    get model() { return model; }, now: () => clock, advance: (ms: number) => { clock += ms; },
    revokeSession() { revoked = true; }, rotateSession() { principal.sessionId = 'SYNTHETIC_NEW_SESSION'; }, setProfileHook(hook: () => void | Promise<void>) { profileHook = hook; },
    async restore(snapshot: string) { await model.close(); writeFileSync(path.join(directory, 'state.json'), snapshot); model = createMarketModel(options); },
    async restart() { await model.close(); model = createMarketModel(options); },
  };
}

test('红测：上传票据在最终异步复核期间到期，应拒绝且不落盘', async () => {
  const f = await fixture(); const h = await f.prepared();
  let profiles = 0;
  f.setProfileHook(async () => { if (++profiles === 2) f.advance(601_000); });
  await expect(f.upload(h.ticket, h.bytes)).rejects.toMatchObject({ code: 'UPLOAD_EXPIRED' });
  expect(f.now()).toBeGreaterThan(Date.parse(h.op.upload!.expiresAt));
  expect(existsSync(path.join(f.directory, 'objects', `${h.op.operationId}.cindy`))).toBe(false);
});

test('红测：下载票据在异步复核期间到期，应拒绝交付', async () => {
  const f = await fixture(); const h = await f.submitted();
  f.model.review({ pluginId: h.receipt.pluginId, releaseId: h.receipt.releaseId, expectedRelease: h.receipt.releaseRevision, decision: 'approved', reason: null, actor: 'reviewer' });
  f.model.setListing({ pluginId: h.receipt.pluginId, releaseId: h.receipt.releaseId, reason: null, actor: 'reviewer' });
  const ticket = f.model.objectTicket(h.release, f.identity, 'package');
  f.setProfileHook(async () => { f.advance(301_000); });
  await expect(f.model.download(f.ticket(ticket.url))).rejects.toMatchObject({ code: 'DOWNLOAD_EXPIRED' });
  expect(f.now()).toBeGreaterThan(Date.parse(ticket.expiresAt));
});

test('负向对照：流式上传结束前撤销当前会话，不落最终对象', async () => {
  const f = await fixture(); const h = await f.prepared();
  const request = Readable.from((async function* () { yield h.bytes; f.revokeSession(); })()) as IncomingMessage;
  await expect(f.model.upload(h.ticket, request)).rejects.toMatchObject({ status: 401 });
  expect(existsSync(path.join(f.directory, 'objects', `${h.op.operationId}.cindy`))).toBe(false);
});

test('负向对照：commit 异步验包期间撤销提交权限，不产生新回执', async () => {
  const f = await fixture(); const h = await f.submitted();
  f.model.review({ pluginId: h.receipt.pluginId, releaseId: h.receipt.releaseId, expectedRelease: h.receipt.releaseRevision, decision: 'approved', reason: null, actor: 'reviewer' });
  const next = await f.prepared({ version: '2.0.0' }, h.receipt.pluginId, '2.0.0'); await f.upload(next.ticket, next.bytes);
  f.setProfileHook(() => f.model.setSubmitPermission({ pluginId: h.receipt.pluginId, ownerId: f.principal.ownerId, allowed: false, actor: 'reviewer' }));
  await f.model.commit(f.identity, next.op.operationId);
  expect(f.model.operation(next.op.operationId, f.principal.ownerId)).toMatchObject({ status: 'failed', receipt: null, failure: { code: 'CONTRIBUTION_NOT_AUTHORIZED' } });
});

test('修复复验：重启和旧快照均封住旧票据，新会话访问仍取决于恢复的撤权正本', async () => {
  const f = await fixture(); const h = await f.submitted();
  f.model.review({ pluginId: h.receipt.pluginId, releaseId: h.receipt.releaseId, expectedRelease: h.receipt.releaseRevision, decision: 'approved', reason: null, actor: 'reviewer' });
  f.model.setListing({ pluginId: h.receipt.pluginId, releaseId: h.receipt.releaseId, reason: null, actor: 'reviewer' });
  const ticket = f.model.objectTicket(h.release, f.identity, 'package');
  const before = readFileSync(path.join(f.directory, 'state.json'), 'utf8');
  f.model.revoke({ pluginId: h.receipt.pluginId, releaseId: h.receipt.releaseId, expectedRelease: h.receipt.releaseRevision, reason: '撤回合成版本', actor: 'reviewer' });
  f.model.setSubmitPermission({ pluginId: h.receipt.pluginId, ownerId: f.principal.ownerId, allowed: false, actor: 'reviewer' });
  await expect(f.model.download(f.ticket(ticket.url))).rejects.toMatchObject({ code: 'RELEASE_UNAVAILABLE' });
  await f.restart();
  await expect(f.model.download(f.ticket(ticket.url))).rejects.toMatchObject({ code: 'DOWNLOAD_EXPIRED' });
  const revokedRelease = f.model.store.read().releases.find(row => row.id === h.release.id)!;
  const afterRestart = f.model.objectTicket(revokedRelease, f.identity, 'package');
  await expect(f.model.download(f.ticket(afterRestart.url))).rejects.toMatchObject({ code: 'RELEASE_UNAVAILABLE' });
  await f.restore(before);
  await expect(f.model.download(f.ticket(ticket.url))).rejects.toMatchObject({ code: 'DOWNLOAD_EXPIRED' });
  expect(f.model.store.read().plugins[0].submitters).toContain(f.principal.ownerId);
  // 完整账户恢复清空旧会话可封住旧票据，但重新登录仍能下载被旧市场快照复活的版本。
  f.rotateSession();
  await expect(f.model.download(f.ticket(ticket.url))).rejects.toMatchObject({ code: 'DOWNLOAD_EXPIRED' });
  const fresh = await f.model.authenticate('SYNTHETIC_NEW_LOGIN');
  const restoredRelease = f.model.store.read().releases.find(row => row.id === h.release.id)!;
  const newTicket = f.model.objectTicket(restoredRelease, fresh, 'package');
  expect((await f.model.download(f.ticket(newTicket.url))).bytes).toEqual(h.bytes);
});


test('修复复验：PUT 已落盘但响应未知，重启后同键 prepare 和 commit 复用原对象', async () => {
  const f = await fixture(); const h = await f.prepared();
  await f.upload(h.ticket, h.bytes);
  const before = structuredClone(f.model.operation(h.op.operationId, f.principal.ownerId));
  await f.restart(); f.rotateSession();
  await expect(f.upload(h.ticket, h.bytes)).rejects.toMatchObject({ code: 'UPLOAD_EXPIRED' });
  const fresh = await f.model.authenticate('SYNTHETIC_FRESH_LOGIN');
  const resumed = await f.model.prepare(fresh, before.request, before.key);
  expect(resumed.body.operationId).toBe(h.op.operationId);
  expect(resumed.body.upload).not.toBeNull();
  // 不重传已完整落盘的对象；新启动代次不能妨碍持久操作继续提审。
  await f.model.commit(fresh, resumed.body.operationId);
  expect(f.model.operation(h.op.operationId, f.principal.ownerId)).toMatchObject({ status: 'succeeded', receipt: { operationId: h.op.operationId, outcome: 'submitted_for_review' } });
  expect(f.model.store.read().operations).toHaveLength(1);
  expect(f.model.store.read().releases).toHaveLength(1);
});

test('修复复验：commit 已持久化但响应未知，重启查询与重试保持原回执', async () => {
  const f = await fixture(); const h = await f.submitted();
  const before = structuredClone(h.receipt);
  await f.restart(); f.rotateSession();
  const fresh = await f.model.authenticate('SYNTHETIC_FRESH_LOGIN');
  expect(f.model.operationView(h.op.operationId, f.principal.ownerId).receipt).toEqual(before);
  await f.model.commit(fresh, h.op.operationId);
  expect(f.model.operationView(h.op.operationId, f.principal.ownerId).receipt).toEqual(before);
  expect(f.model.store.read().operations).toHaveLength(1);
  expect(f.model.store.read().releases).toHaveLength(1);
});

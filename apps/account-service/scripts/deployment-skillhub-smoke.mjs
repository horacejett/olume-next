// 统一发布产物的个人技能闭环；仅合成回环 HTTP，不安装到用户技能目录或执行包内容。
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';

const execute = promisify(execFile);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
function transport({ fetch, request, origin, token, secrets = [] }) {
  const base = new URL(origin);
  assert.equal(base.protocol, 'http:');
  assert.ok(['127.0.0.1', '[::1]'].includes(base.hostname));
  assert.equal(base.origin, origin);
  return {
    request: (route, body) => request('/api/skills-hub' + route, token, body),
    fetch(url, options = {}) {
      assert.equal(new URL(url).origin, origin);
      const ticket = new URL(url).searchParams.get('ticket');
      if (ticket) secrets.push(url, ticket);
      return fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(20_000) });
    },
  };
}
async function json(response) {
  assert.equal(response.status, 200, '合成SkillHub请求失败');
  return response.json();
}
async function review(releaseDir, dataDir, command) {
  assert.ok(path.isAbsolute(releaseDir) && path.isAbsolute(dataDir));
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'olume-skill-review-smoke-'));
  try {
    const filename = path.join(temporary, 'command.json');
    await writeFile(filename, JSON.stringify(command), { mode: 0o600 });
    const result = await execute(process.execPath,
      [path.join(releaseDir, 'skillhub-review.mjs'), dataDir, filename],
      { encoding: 'utf8', timeout: 10_000, maxBuffer: 1024 * 1024, env: { PATH: process.env.PATH ?? '' } });
    return JSON.parse(result.stdout);
  } finally { await rm(temporary, { recursive: true, force: true }); }
}
async function published(api, saved) {
  const detail = await json(await api.request(`/skills/${saved.slug}?scope=market`));
  assert.equal(detail.version, saved.version);
  assert.equal(detail.owner.slug, saved.membershipId);
  const ticket = await json(await api.request(`/skills/${saved.slug}/download?scope=market`));
  assert.equal(ticket.zipSha256, saved.sha256);
  assert.equal(ticket.fileSize, saved.sizeBytes);
  const response = await api.fetch(ticket.url);
  assert.equal(response.status, 200);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.length, saved.sizeBytes);
  assert.equal(sha256(bytes), saved.sha256);
  return ticket.url;
}
export async function prepareSkillHubRecovery(context) {
  const api = transport(context);
  const slug = 'smoke-' + randomUUID().replaceAll('-', '').slice(0, 24);
  const zip = new JSZip();
  zip.file('SKILL.md', `---\nname: ${slug}\ndescription: 合成冷恢复技能\n---\n静态验收内容，不执行。\n`);
  const bytes = await zip.generateAsync({ type: 'nodebuffer' });
  const initialized = await json(await api.request('/skills/publish/init', { slug, version: '1.0.0' }));
  const upload = await api.fetch(initialized.uploadUrl, { method: 'PUT', body: bytes });
  assert.equal(upload.status, 200);
  await upload.body?.cancel();
  const receipt = await json(await api.request('/skills/publish/commit', {
    slug, version: initialized.nextVersion, ossKey: initialized.ossKey, visibility: 'public', tags: [],
  }));
  assert.equal(receipt.status, 'pending');
  const before = await json(await api.request('/skills?scope=market'));
  assert.ok(!before.items.some(item => item.slug === slug));
  const pending = await review(context.releaseDir, context.dataDir, { action: 'pending' });
  const item = pending.items.find(item => item.releaseId === receipt.releaseId);
  assert.ok(item);
  const inspected = await review(context.releaseDir, context.dataDir, { action: 'inspect', releaseId: receipt.releaseId });
  assert.equal(inspected.release.package.zipSha256, sha256(bytes));
  assert.equal(inspected.release.package.files.length, 1);
  const approved = await review(context.releaseDir, context.dataDir, { action: 'review',
    releaseId: receipt.releaseId, expectedRevision: inspected.revision, decision: 'approved',
    actor: 'synthetic-release-check', reason: '已核对本次合成静态包' });
  assert.equal(approved.status, 'approved');
  const saved = { slug, version: initialized.nextVersion, uploadId: initialized.ossKey,
    releaseId: receipt.releaseId, membershipId: item.membershipId, sha256: sha256(bytes), sizeBytes: bytes.length,
    oldUploadUrl: initialized.uploadUrl, oldDownloadUrl: '' };
  saved.oldDownloadUrl = await published(api, saved);
  return saved;
}
export async function verifySkillHubRecovery(context) {
  const api = transport(context);
  const { saved } = context;
  for (const [url, method] of [[saved.oldUploadUrl, 'PUT'], [saved.oldDownloadUrl, 'GET']]) {
    const response = await api.fetch(url, { method });
    assert.equal(response.status, 403, '旧进程对象票据应失效');
    await response.body?.cancel();
  }
  const receipt = await json(await api.request('/skills/publish/commit', {
    slug: saved.slug, version: saved.version, ossKey: saved.uploadId, visibility: 'public', tags: [],
  }));
  assert.equal(receipt.releaseId, saved.releaseId);
  await published(api, saved);
  return { slug: saved.slug, releaseId: saved.releaseId, sha256: saved.sha256 };
}

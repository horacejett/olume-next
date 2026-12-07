import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const execute = promisify(execFile);
const clientVersion = '0.1.121';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

// 只构造两个静态文件的规范 STORE ZIP；不依赖运行时包，不加载或执行插件入口。
function syntheticPackage(ghostId) {
  const manifest = { schemaVersion: 3, minCindyVersion: clientVersion, id: ghostId,
    name: '合成发布验收', version: '1.0.0', entry: 'main.js', card: {} };
  const files = [['ghost.json', JSON.stringify(manifest)], ['main.js', '// 合成验收文件，不执行\n']];
  const local = [];
  const central = [];
  let offset = 0;
  for (const [filename, content] of files) {
    const name = Buffer.from(filename);
    const bytes = Buffer.from(content);
    const crc = crc32(bytes);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6);
    header.writeUInt16LE(33, 12); // 1980-01-01，固定日期保证字节可重现。
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(bytes.length, 18);
    header.writeUInt32LE(bytes.length, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, name, bytes);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50, 0);
    directory.writeUInt16LE(20, 4);
    directory.writeUInt16LE(20, 6);
    directory.writeUInt16LE(0x800, 8);
    directory.writeUInt16LE(33, 14);
    directory.writeUInt32LE(crc, 16);
    directory.writeUInt32LE(bytes.length, 20);
    directory.writeUInt32LE(bytes.length, 24);
    directory.writeUInt16LE(name.length, 28);
    directory.writeUInt32LE(offset, 42);
    central.push(directory, name);
    offset += header.length + name.length + bytes.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

function loopbackOrigin(origin) {
  const target = new URL(origin);
  assert.equal(target.protocol, 'http:', '合成验收仅允许回环 HTTP');
  assert.ok(['127.0.0.1', '[::1]'].includes(target.hostname));
  assert.equal(target.origin, origin);
  return target.origin;
}

function transport({ fetch, request, origin, token, legacyVersionHeader = false }) {
  loopbackOrigin(origin);
  assert.equal(typeof token, 'string');
  assert.ok(token.length > 0);
  const localFetch = (url, options = {}) => {
    assert.equal(new URL(url).origin, origin, '对象票据不能将验收流量发往其他宿主');
    return fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(20_000) });
  };
  return {
    request: (route, body) => request(route, token, body),
    market: (route, body, headers = {}) => localFetch(origin + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
        'x-olume-version': clientVersion,
        ...(legacyVersionHeader ? { 'x-cindy-version': clientVersion } : {}), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    fetch: localFetch,
  };
}

async function json(response, status = 200) {
  assert.equal(response.status, status, '发布产物 HTTP 状态');
  return response.json();
}

// 调用发布目录内实际编译 CLI；命令文件无凭据，权限 0600，执行后清理。
async function review(releaseDir, dataDir, command) {
  assert.ok(path.isAbsolute(releaseDir) && path.isAbsolute(dataDir));
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'olume-market-review-smoke-'));
  try {
    const filename = path.join(temporary, 'command.json');
    await writeFile(filename, JSON.stringify(command), { mode: 0o600 });
    const result = await execute(process.execPath,
      [path.join(releaseDir, 'market-review.mjs'), dataDir, filename],
      { encoding: 'utf8', timeout: 10_000, maxBuffer: 1024 * 1024,
        env: { PATH: process.env.PATH ?? '' } });
    return JSON.parse(result.stdout);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function catalogEntry(api, ghostId) {
  const catalog = await json(await api.market(`/api/plugins?scope=public&query=${encodeURIComponent(ghostId)}`));
  assert.equal(catalog.schemaVersion, 2);
  assert.equal(catalog.nextCursor, null);
  return catalog.plugins.find(item => item.ghostId === ghostId);
}

function rememberTicket(secrets, url) {
  const ticket = new URL(url).searchParams.get('ticket');
  assert.ok(ticket, '票据 URL 必须包含签名');
  secrets.push(url, ticket);
}

async function verifyPublishedBytes(api, saved, secrets) {
  const entry = await catalogEntry(api, saved.ghostId);
  assert.ok(entry, '恢复后的公开目录应包含合成插件');
  assert.equal(entry.id, saved.pluginId);
  assert.equal(entry.currentRelease.id, saved.releaseId);
  assert.equal(entry.author, null);
  const detail = await json(await api.market(`/api/plugins/${saved.pluginId}`));
  assert.equal(detail.plugin.currentRelease.manifest.id, saved.ghostId);
  const ticket = await json(await api.market(`/api/plugins/${saved.pluginId}/releases/${saved.releaseId}/download`));
  assert.equal(ticket.sha256, saved.sha256);
  assert.equal(ticket.sizeBytes, saved.sizeBytes);
  rememberTicket(secrets, ticket.url);
  const response = await api.fetch(ticket.url);
  assert.equal(response.status, 200);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.length, saved.sizeBytes);
  assert.equal(sha256(bytes), saved.sha256);
  assert.deepEqual(bytes, syntheticPackage(saved.ghostId));
  return ticket.url;
}

/** dataDir 是实际市场目录（根 dataDir/plugin-market），request 沿主演练的 (route, token, body?) 合同。 */
export async function preparePluginMarketRecovery({ fetch, request, origin, token, dataDir, releaseDir,
  secrets = [], legacyVersionHeader = false }) {
  const api = transport({ fetch, request, origin, token, legacyVersionHeader });
  const ghostId = `smoke-${randomUUID().replaceAll('-', '').slice(0, 24)}`;
  const bytes = syntheticPackage(ghostId);
  const preflight = await json(await api.request(`/api/plugin-contributions/preflight?ghostId=${ghostId}&version=1.0.0`));
  assert.equal(preflight.actions.canSubmit, true);
  const prepared = await json(await api.market('/api/plugin-contributions/prepare', {
    source: 'manual', sizeBytes: bytes.length, sha256: sha256(bytes),
    target: { pluginId: null, ghostId, version: '1.0.0', expectedRelease: null },
  }, { 'Idempotency-Key': randomUUID() }), 201);
  assert.deepEqual(prepared.subject, preflight.subject);
  assert.equal(prepared.status, 'awaiting_upload');
  rememberTicket(secrets, prepared.upload.putUrl);
  const uploaded = await api.fetch(prepared.upload.putUrl, {
    method: 'PUT', headers: prepared.upload.headers, body: bytes,
  });
  assert.equal(uploaded.status, 200);
  await json(await api.request(`/api/plugin-contributions/operations/${prepared.operationId}/commit`, {}), 202);
  const operation = await json(await api.request(`/api/plugin-contributions/operations/${prepared.operationId}`));
  assert.equal(operation.status, 'succeeded');
  assert.equal(operation.submission.reviewStatus, 'pending');
  const receipt = operation.receipt;
  assert.equal(receipt.operationId, prepared.operationId);
  assert.equal(receipt.outcome, 'submitted_for_review');
  assert.equal(receipt.ghostId, ghostId);
  assert.deepEqual(receipt.uploadedPackage, { sizeBytes: bytes.length, sha256: sha256(bytes) });
  assert.equal(await catalogEntry(api, ghostId), undefined);
  const target = { pluginId: receipt.pluginId, releaseId: receipt.releaseId };
  const inspected = await review(releaseDir, dataDir, { action: 'inspect', ...target });
  assert.equal(inspected.reviewStatus, 'pending');
  assert.equal(inspected.sha256, sha256(bytes));
  assert.deepEqual(inspected.revision, receipt.releaseRevision);
  const approved = await review(releaseDir, dataDir, { action: 'review', ...target,
    expectedRelease: receipt.releaseRevision, decision: 'approved', reason: null, actor: 'synthetic-release-smoke' });
  assert.equal(approved.reviewStatus, 'approved');
  assert.equal(await catalogEntry(api, ghostId), undefined, '批准不能自动上架');
  await review(releaseDir, dataDir, { action: 'listing', ...target, reason: '合成发布产物验收', actor: 'synthetic-release-smoke' });
  const saved = { ...target, ghostId, operationId: receipt.operationId, receipt,
    subject: operation.subject, sha256: sha256(bytes), sizeBytes: bytes.length,
    oldUploadUrl: prepared.upload.putUrl };
  return { ...saved, oldDownloadUrl: await verifyPublishedBytes(api, saved, secrets) };
}

/** 主演练恢复并重新登录后传新 token；保持同一回执，旧进程票据失效，新票据下载原字节。 */
export async function verifyPluginMarketRecovery({ saved, fetch, request, origin, token, secrets = [] }) {
  const api = transport({ fetch, request, origin, token });
  for (const [url, method, code] of [
    [saved.oldDownloadUrl, 'GET', 'DOWNLOAD_EXPIRED'],
    [saved.oldUploadUrl, 'PUT', 'UPLOAD_EXPIRED'],
  ]) {
    const old = new URL(url);
    const denied = await json(await api.fetch(origin + old.pathname + old.search, { method }), 403);
    assert.equal(denied.error.code, code);
  }
  const operation = await json(await api.request(`/api/plugin-contributions/operations/${saved.operationId}`));
  assert.equal(operation.status, 'succeeded');
  assert.deepEqual(operation.subject, saved.subject);
  assert.deepEqual(operation.receipt, saved.receipt);
  await json(await api.request(`/api/plugin-contributions/operations/${saved.operationId}/commit`, {}), 202);
  const replay = await json(await api.request(`/api/plugin-contributions/operations/${saved.operationId}`));
  assert.deepEqual(replay.receipt, saved.receipt);
  await verifyPublishedBytes(api, saved, secrets);
  return { operationId: saved.operationId, pluginId: saved.pluginId, releaseId: saved.releaseId,
    sha256: saved.sha256, sizeBytes: saved.sizeBytes };
}

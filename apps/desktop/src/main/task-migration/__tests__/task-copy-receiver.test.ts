// OLUME 修改自 makecindy/cindy v0.1.198（Apache-2.0）。沿用 task-copy-receiver 的测试和 taskCopyHost 夹具，直接装配本地授权与临时 SQLite。
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { vi, test, type TestContext } from 'vitest';
import Database from 'better-sqlite3';
import { getTableConfig, type SQLiteTable } from 'drizzle-orm/sqlite-core';
import { acpProviderIdForHarness } from '@cindy/maker-core';
import { getActiveDataOwnerPushStamp, ownerScopedUserDataPath } from '../../appSessionState.js';
import { getPluginHarnessRegistry } from '../../cindy-brain/pluginHarnesses.js';
import { createDbClientForHandle } from '../../localDb/client/createDbClientForHandle.js';
import { clearCurrentDbClient, setCurrentDbClient } from '../../localDb/client/current.js';
import * as schema from '../../localDb/schema.js';
import { configureAppDataDir, configureUserDataDir } from '../../userDataPath.js';

import { createHash, randomUUID } from 'node:crypto';
import sync from 'node:fs';
import JSZip from 'jszip';

import {
  DeviceLinkError, FILE_PEER_CHANNEL, TASK_MIGRATION_CHANNEL, TASK_MIGRATION_LOCAL_CHANNEL,
  TASK_MIGRATION_RECEIVE_TIMEOUT_MS, TASK_MIGRATION_ESTIMATE_TIMEOUT_MS,
  buildPeerAttachmentRef, parsePeerAttachmentRef, type DeviceLinkClient, type TaskMigrationRequest,
} from '@cindy/device-link';
import { AgentNetSessionLinks, type AgentNetSessionLinksOptions } from '@cindy/agent-net';
import { createFilePeerCore } from '../../device-link/filePeerCore.js';
import { filePeerSessionStream } from '../../device-link/filePeerSessionRoute.js';
import type { TransferGuard } from '../../device-link/remoteAttachmentCore.js';
import { routeTaskCopy } from '../../commands/remoteTaskCommandsCore.js';
import {
  createTaskMigrationInboundHandler, createTaskMigrationOutboundInvoker,
  isDeviceOnlyTaskMigrationAction, isMutatingTaskMigrationAction,
  isValidTaskMigrationDeviceId, resolveTaskMigrationTimeoutMs,
} from '../../../../../host/src/device-link/taskCopyTransportCore.js';
import {
  createHostTaskCopyPeerAttachmentTransport, selectTaskCopyFilePeerRequest,
  type TaskCopyPeerAttachmentDeps,
} from '../../../../../host/src/device-link/taskCopyPeerAttachmentCore.js';

import { runDeviceLinkInvokeContext } from '../../device-link/invoke-context.js';
import { createPeerAttachmentStore } from '../../device-link/peerAttachmentStoreCore.js';
import { createDbTransportError, DB_TRANSPORT_OUTCOME_UNKNOWN } from '../../localDb/client/DbTransport.js';
import { buildPlainFile } from '../../session-share/xdtshareCrypto.js';
import { migrationScope } from '../../task-migration/journal.js';
import { createRecoveryArchive } from '../../worktree/recoveryArchiveIO.js';
import { commitVolatileAppSession } from '../../appSessionState.js';
import { admitHostProfile } from '../../../../../host/src/agent/handover-admission.js';
import { captureHostTaskWriteAdmission, assertHostTaskOwner } from '../../../../../host/src/agent/task-write-admission.js';
import { attachTaskCopyReceiver, captureTaskCopyReceiver } from '../../../../../host/src/assembly/task-copy-receiver.js';
const paths = vi.hoisted(() => ({ profile: '', root: '' }));
vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => name === 'userData' ? paths.profile : paths.root,
    isPackaged: false, getVersion: () => '1.0.0',
  },
}));

async function fixture(context: TestContext) {
  const deviceId = 'self';
  const root = realpathSync.native(await fs.mkdtemp(path.join(os.tmpdir(), 'task-copy-host-')));
  const profile = path.join(root, 'OLUMEHost', 'global');
  paths.profile = profile;
  paths.root = root;
  context.onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(profile, { recursive: true });
  const state = { held: false, generation: 0, pending: false };
  const occupancy = await admitHostProfile(profile, { assertCurrent() {}, verifyDatabase() {} });
  context.onTestFinished(occupancy.release);
  const lease = occupancy.admission;
  assert.ok(lease);
  configureUserDataDir(profile);
  configureAppDataDir(root);
  const switchOwner = (ownerId: string | null) => commitVolatileAppSession(ownerId ? 'cloud' : 'signed-out', ownerId);
  switchOwner('synthetic-a');
  context.onTestFinished(() => { switchOwner(null); });
  const owner = getActiveDataOwnerPushStamp();
  const account = ownerScopedUserDataPath();
  await fs.mkdir(account, { recursive: true });
  const raw = new Database(path.join(account, 'fixture.sqlite'));
  context.onTestFinished(() => { raw.close(); });
  raw.exec(`
    CREATE TABLE orca_teams(id TEXT PRIMARY KEY, lead_session_id TEXT, status TEXT);
    CREATE TABLE orca_workers(id TEXT PRIMARY KEY, session_id TEXT, team_id TEXT);
  `);
  for (const table of [schema.mediaRefs, schema.mediaBlobs, schema.sessions, schema.messages, schema.sessionPrRefs, schema.ghostCards,
    schema.schedules, schema.sessionGoals, schema.imBindings, schema.sharedTaskEvents, schema.agentInputQueueSnapshots] as SQLiteTable[]) {
    const { name, columns } = getTableConfig(table);
    raw.exec('CREATE TABLE "' + name + '" (' + columns.map(c => '"' + c.name + '" ' + c.getSQLType() +
      (c.primary ? ' PRIMARY KEY' : '')).join(',') + ')');
  }
  raw.exec('CREATE UNIQUE INDEX uniq_messages_session_client ON messages(session_id, client_id)');
  const client = createDbClientForHandle({ db: raw });
  setCurrentDbClient(client, owner.dataOwnerId!);
  context.onTestFinished(async () => { clearCurrentDbClient(client); await client.dispose(); });
  const profileHoldGeneration = () => state.generation;
  const isOwnerBoundaryPending = () => state.pending;
  const assertWritable = () => { lease.assertCurrent(); assert.equal(state.held, false); };
  const authority = { readOwnerStamp: getActiveDataOwnerPushStamp, isOwnerBoundaryPending, assertWritable, profileHoldGeneration };

  const session = { epoch: 1 };
  const link = { getSelfDeviceId: () => deviceId };
  const controller = new AbortController();
  const jobs = new Set<Promise<unknown>>();
  attachTaskCopyReceiver({
    owner: owner.dataOwnerId!, profile, signal: controller.signal,
    verify() { assertHostTaskOwner(authority, owner); },
    captureWritable: () => captureHostTaskWriteAdmission(authority, { owner, signal: controller.signal }),
    track(job) {
      jobs.add(job);
      void job.then(() => jobs.delete(job), () => jobs.delete(job));
    },
    source: {
      taskLink: () => link, device: link.getSelfDeviceId,
      captureDeviceAuthority(peer, access, authorize) {
        if (peer !== 'peer' || access !== 'write') return null;
        const epoch = session.epoch;
        const check = () => { authorize(); assert.equal(session.epoch, epoch); };
        return { check, assertDeliveryCurrent: check };
      },
    },
  });
  context.onTestFinished(async () => { controller.abort(); await Promise.allSettled(jobs); });
  const providerId = acpProviderIdForHarness('example:agent');
  const harness = { key: 'example:agent', availability: { state: 'available' } };
  const registry = getPluginHarnessRegistry();
  const list = vi.spyOn(registry, 'list').mockReturnValue([harness] as ReturnType<typeof registry.list>);
  context.onTestFinished(() => { list.mockRestore(); });
  const hold = () => { state.held = true; ++state.generation; };
  return { root, profile, account, raw, client, state, session, owner, link, providerId, harness, hold, switchOwner };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

function target(f: Fixture) {
  const controller = new AbortController();
  const admission = {
    controllerDeviceId: 'peer', signal: controller.signal,
    assertWritable() { assert.equal(f.state.held, false); },
    assertDelivery() { controller.signal.throwIfAborted(); },
  };
  const invoke = (request: unknown, peer = 'peer', channel: string = TASK_MIGRATION_CHANNEL) =>
    runDeviceLinkInvokeContext({ controllerDeviceId: peer, channel }, () => {
      const handler = captureTaskCopyReceiver(f.link) ?? assert.fail('receiver is not bound');
      return handler(request, admission);
    }) as Promise<{ stage?: string; supported?: true; deviceId?: string; handoff?: { digest?: string } } & Record<string, unknown>>;
  const request = { id: randomUUID(), sourceSessionId: 'original', action: 'cancel-receive' };
  const journal = migrationScope();
  const file = path.join(journal.root, 'receipts', request.id + '.json');
  return { controller, admission, invoke, request, journal, file };
}

async function material(f: Fixture, options: {
  media?: number; peer?: string; send?: (body: Buffer) => Promise<string>;
} = {}) {
  const inbox = path.join(f.account, 'peer-attachment-inbox');
  const store = createPeerAttachmentStore(() => ({ root: inbox, current: () => true }));
  async function upload(data: Buffer, peer = options.peer ?? 'peer') {
    const integrity = { size: data.length, sha256: createHash('sha256').update(data).digest('hex') };
    if (options.send) return { ref: await options.send(data), ...integrity };
    const begin = await store.handlePeerAttachment(peer, { op: 'begin', ...integrity });
    assert.ok('ticket' in begin && begin.ticket);
    const ticket = begin.ticket;
    await store.handlePeerAttachment(peer, { op: 'write', ticket, offset: 0, data });
    await store.handlePeerAttachment(peer, { op: 'finish', ticket });
    return { ref: buildPeerAttachmentRef({ ...integrity, ticket }), ...integrity };
  }
  const workingDir = path.join(f.root, 'source-' + randomUUID());
  await fs.mkdir(workingDir);
  await fs.writeFile(path.join(workingDir, 'note.md'), 'example');
  const key = Buffer.alloc(32, 11);
  const archive = await createRecoveryArchive(workingDir, randomUUID(), f.root, key, '', Buffer.alloc(12, 12));
  const workspace = { version: 1, archive, key: key.toString('base64'), unpackedBytes: 7 };
  const manifest = Buffer.from(JSON.stringify(workspace));
  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify({
    formatVersion: 1, minReaderVersion: 1, appVersion: '1.0.0', platform: 'darwin', exportedAt: '2026-07-04T00:00:00.000Z',
    title: '会话', agentKind: 'acp', providerId: f.providerId, workspaceKind: 'project', originalWorkingDir: null,
    sdkSessionIds: [], activeSdkSessionId: null, exportFidelity: 'db-only', counts: { messages: 1, media: options.media ?? 0 },
    entries: [], transcripts: [],
  }));
  zip.file('session.json', JSON.stringify({ providerId: f.providerId, model: 'example', title: '会话', migrationSourceId: 'original' }));
  zip.file('messages.jsonl', JSON.stringify({ id: 'm', clientId: 'sample', role: 'user', content: '"hello"', createdAt: 1 }));
  zip.file('media-map.json', JSON.stringify({ entries: [] }));
  const files = {
    manifest: await upload(manifest), workspace: await upload(await fs.readFile(path.join(f.root, archive.file))),
    session: await upload(buildPlainFile(await zip.generateAsync({ type: 'nodebuffer' }))),
  };
  return { files, workspace, upload };
}

async function incomingCopy(t: TestContext) {
  const f = await fixture(t);
  const endpoint = target(f);
  const { files, workspace, upload } = await material(f);
  const receive = { ...endpoint.request, action: 'receive', targetProject: null, files };
  const status = { ...endpoint.request, action: 'receipt' };
  const count = () => f.raw.prepare('SELECT id FROM sessions').all().length;
  const leftovers = async () => (await fs.readdir(endpoint.journal.root).catch(() => [] as string[]))
    .filter(name => /^(receiving|project)-/.test(name));
  return { ...f, ...endpoint, files, workspace, upload, receive, status, count, leftovers };
}

async function read(file: string) {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

async function absent(file: string) {
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
}

test('Host receiver offers plain ACP copies only and refuses other requests before reserving anything', async t => {
  const f = await fixture(t);
  const { invoke, request, journal } = target(f);
  assert.deepEqual(await invoke({ action: 'caps' }),
    { supported: true, deviceId: 'self', projects: [], agents: ['acp'], acpProviders: [f.providerId] });
  const resources = { transferBytes: 1, unpackedBytes: 1, contextBytes: 1, manifestBytes: 1, repositoryBytes: 0, entries: 1 };
  assert.deepEqual(await invoke({ action: 'preflight', targetProject: null, resources }), { supported: true, deviceId: 'self' });
  await assert.rejects(invoke({ action: 'preflight', targetProject: null, resources: { ...resources, repositoryBytes: 1 } }), /MIGRATION_UNSUPPORTED/);
  await assert.rejects(invoke({ action: 'preflight', targetProject: f.root, resources }), /MIGRATION_UNSUPPORTED/);
  await assert.rejects(invoke({ action: 'preflight', targetProject: null, resources: { ...resources, transcriptBytes: 1 } }), /MIGRATION_UNSUPPORTED/);
  for (const action of ['status', 'retry', 'cancel', 'move-info']) {
    await assert.rejects(invoke({ action, sessionId: 'task' }), /MIGRATION_UNSUPPORTED/);
  }
  await assert.rejects(invoke({ action: 'start', sessionId: 'task', targetDeviceId: 'self', targetProject: null }), /MIGRATION_UNSUPPORTED/);
  await assert.rejects(invoke(request, 'other'));
  await assert.rejects(invoke(request, 'peer', 'other'));
  assert.deepEqual(await fs.readdir(journal.root).catch(() => []), []);
});

test('Host receiver imports a peer-bound encrypted workspace and SQLite session exactly once', async t => {
  const f = await incomingCopy(t);
  const result = await f.invoke(f.receive);
  assert.equal(result.stage, 'active');
  assert.match(result.handoff?.digest ?? '', /^[a-f0-9]{64}$/);
  assert.deepEqual(await f.invoke(f.receive), result);
  assert.deepEqual(await f.invoke(f.status), result);
  assert.equal(f.count(), 1);
  const record = f.journal.readIncoming(f.request.id)!;
  assert.equal(record.receiverDeviceId, 'self');
  assert.equal(path.dirname(record.workingDir), f.journal.root);
  assert.equal(await fs.readFile(path.join(record.workingDir, 'note.md'), 'utf8'), 'example');
  assert.deepEqual(f.raw.prepare('SELECT client_id FROM messages WHERE id=?').get(record.copyProof!.messageId), { client_id: 'sample' });
  assert.deepEqual(await f.invoke(f.request), result);
  assert.equal(f.journal.readIncoming(f.request.id)?.stage, 'active');
  assert.deepEqual(await f.leftovers(), [record.workingDir].map(dir => path.basename(dir)));
});

test('Host receiver refuses unsupported copy content before any journal, project or SQLite write', async t => {
  const f = await incomingCopy(t);
  const changed = (files: Partial<typeof f.files> & Record<string, unknown>) => ({ ...f.receive, files: { ...f.files, ...files } });
  await assert.rejects(f.invoke(changed({ repository: f.files.manifest })), /MIGRATION_UNSUPPORTED/);
  await assert.rejects(f.invoke(changed({ transcripts: [f.files.manifest] })), /MIGRATION_UNSUPPORTED/);
  await assert.rejects(f.invoke({ ...f.receive, targetProject: f.root }), /MIGRATION_UNSUPPORTED/);
  assert.deepEqual(await fs.readdir(f.journal.root).catch(() => []), []);
  const foreign = await f.upload(Buffer.from(JSON.stringify(f.workspace)), 'other');
  await assert.rejects(f.invoke(changed({ manifest: foreign })));
  const moved = await f.upload(Buffer.from(JSON.stringify({ ...f.workspace, move: { autoContinue: false } })));
  await assert.rejects(f.invoke(changed({ manifest: moved })), /MIGRATION_INVALID_MANIFEST/);
  const escaped = structuredClone(f.workspace);
  (escaped.archive.files as Record<string, unknown>)['../outside'] = (escaped.archive.files as Record<string, unknown>)['note.md'];
  await assert.rejects(f.invoke(changed({ manifest: await f.upload(Buffer.from(JSON.stringify(escaped))) })), /MIGRATION_INVALID_MANIFEST/);
  const media = await material(f, { media: 1 });
  await assert.rejects(f.invoke({ ...f.receive, files: media.files }), /MIGRATION_UNSUPPORTED/);
  await assert.rejects(f.invoke({ ...f.receive, sourceSessionId: 'alien' }), /INCOMPLETE_CONTEXT/);
  f.harness.availability.state = 'unavailable';
  await assert.rejects(f.invoke(f.receive), /TARGET_MODEL_UNAVAILABLE/);
  assert.equal(f.count(), 0);
  assert.deepEqual(await f.leftovers(), []);
  await absent(f.file);
  assert.equal((await f.invoke(f.status)).stage, undefined);
  assert.equal((await f.invoke(f.request)).stage, 'cancelled');
  f.harness.availability.state = 'available';
  assert.equal((await f.invoke(f.receive)).stage, 'cancelled');
  assert.equal(f.count(), 0);
});

for (const [event, recoveries] of [
  ['hold', ['retry', 'cancel']], ['disconnect', ['retry', 'cancel']], ['rejected', ['retry', 'cancel']],
  ['account', ['none']], ['device', ['none']], ['database', ['none']],
] as const) {
  for (const recovery of recoveries) {
    test('Host receiver settles a definite SQLite rollback on ' + event + (recovery === 'none' ? ' as unsent' : ' so the sender can ' + recovery), async t => {
      const f = await incomingCopy(t);
      const original = f.client.tx;
      let calls = 0;
      f.client.tx = async (name: string, input: unknown, transfer?: unknown[], check?: () => void) => {
        calls++;
        assert.equal(name, 'session.importShare');
        if (calls > 1) return original(name, input, transfer, check);
        if (event === 'rejected') {
          check!();
          assert.equal(JSON.parse(sync.readFileSync(f.file, 'utf8')).commitPending, true);
          throw new Error('SQLITE_CONSTRAINT');
        }
        if (event === 'hold') { f.hold(); f.state.held = false; }
        if (event === 'disconnect') f.controller.abort();
        if (event === 'account') f.switchOwner('synthetic-b');
        if (event === 'device') f.session.epoch++;
        if (event === 'database') setCurrentDbClient(f.client, f.owner.dataOwnerId!);
        return original(name, input, transfer, check);
      };
      await assert.rejects(f.invoke(f.receive));
      assert.equal(calls, 1);
      assert.equal(f.count(), 0);
      const unsent = await read(f.file);
      assert.equal(unsent.stage, 'receiving');
      assert.equal(unsent.commitPending, false);
      assert.ok(!(await fs.readdir(f.journal.root)).some(name => name.startsWith('receiving-')));
      if (recovery === 'none') return;
      const next = target(f);
      assert.equal((await next.invoke(f.status)).stage, undefined);
      if (recovery === 'cancel') {
        assert.equal((await next.invoke(f.request)).stage, 'cancelled');
        assert.equal((await next.invoke(f.receive)).stage, 'cancelled');
        assert.equal((await next.invoke(f.status)).stage, 'cancelled');
        assert.equal(calls, 1);
        assert.equal(f.count(), 0);
        assert.deepEqual(await f.leftovers(), []);
        return;
      }
      const result = await next.invoke(f.receive);
      assert.equal(result.stage, 'active');
      assert.deepEqual(await next.invoke(f.status), result);
      assert.deepEqual(await next.invoke(f.request), result);
      assert.equal(calls, 2);
      assert.equal(f.count(), 1);
      const record = f.journal.readIncoming(f.request.id)!;
      assert.notEqual(record.workingDir, unsent.workingDir);
      assert.equal(await fs.readFile(path.join(record.workingDir, 'note.md'), 'utf8'), 'example');
      assert.deepEqual(await f.leftovers(), [path.basename(record.workingDir)]);
    });
  }
}

test('Host receiver keeps an unknown SQLite outcome pending and refuses retry and cancel', async t => {
  const f = await incomingCopy(t);
  let calls = 0;
  f.client.tx = async (_name: string, _input: unknown, _transfer?: unknown[], check?: () => void) => {
    calls++;
    check!();
    throw createDbTransportError(DB_TRANSPORT_OUTCOME_UNKNOWN, 'synthetic lost reply');
  };
  await assert.rejects(f.invoke(f.receive), { code: DB_TRANSPORT_OUTCOME_UNKNOWN });
  assert.equal(calls, 1);
  assert.equal(f.count(), 0);
  const pending = await read(f.file);
  assert.equal(pending.stage, 'receiving');
  assert.equal(pending.commitPending, true);
  assert.deepEqual(await f.leftovers(), [path.basename(pending.workingDir)]);
  const next = target(f);
  assert.equal((await next.invoke(f.status)).stage, 'receiving');
  await assert.rejects(next.invoke(f.request), /CANNOT_CANCEL/);
  await assert.rejects(next.invoke(f.receive), /CANNOT_CANCEL/);
  assert.equal(calls, 1);
  assert.deepEqual(await read(f.file), pending);
  assert.deepEqual(await f.leftovers(), [path.basename(pending.workingDir)]);
});

test('Host receiver holds the incoming lock through SQL and reconciles a lost reply without a second import', async t => {
  const f = await incomingCopy(t);
  const original = f.client.tx;
  let calls = 0;
  f.client.tx = async (name: string, input: unknown, transfer?: unknown[], check?: () => void) => {
    calls++;
    await assert.rejects(target(f).invoke(f.status), /TARGET_BUSY/);
    await assert.rejects(target(f).invoke(f.receive), /TARGET_BUSY/);
    const result = await original(name, input, transfer, check);
    f.controller.abort();
    return result;
  };
  await assert.rejects(f.invoke(f.receive));
  assert.equal(f.count(), 1);
  const pending = f.journal.readIncoming(f.receive.id)!;
  assert.equal(pending.stage, 'receiving');
  const next = target(f);
  const id = pending.copyProof!.messageId;
  f.raw.prepare("UPDATE messages SET id='foreign' WHERE id=?").run(id);
  await assert.rejects(next.invoke(f.status), /CONFLICT/);
  f.raw.prepare("UPDATE messages SET id=? WHERE id='foreign'").run(id);
  await fs.rename(pending.workingDir, pending.workingDir + '.old');
  await fs.mkdir(pending.workingDir);
  await assert.rejects(next.invoke(f.status), /CONFLICT/);
  await fs.rmdir(pending.workingDir);
  await fs.rename(pending.workingDir + '.old', pending.workingDir);
  next.admission.assertDelivery = () => {
    if (JSON.parse(sync.readFileSync(f.file, 'utf8')).stage === 'active' && !f.state.held) f.hold();
  };
  const receipt = await next.invoke(f.status);
  assert.equal(f.state.held, true);
  assert.equal(receipt.stage, 'active');
  f.state.held = false;
  next.admission.assertDelivery = () => {};
  assert.deepEqual(await next.invoke(f.receive), receipt);
  assert.deepEqual(await next.invoke(f.status), receipt);
  assert.equal(calls, 1);
  assert.equal(f.count(), 1);
});

function sampleFiles() {
  const file = {
    ref: 'oss://bucket/object',
    size: 16,
    sha256: 'a'.repeat(64),
  };
  return { session: file, workspace: file, manifest: file };
}

test('resolves action-differentiated timeouts, validates identities, and enforces local vs device separation', async () => {
  const id = randomUUID();
  assert.equal(
    resolveTaskMigrationTimeoutMs({ action: 'receive', id, sourceSessionId: 's1', targetProject: null, files: sampleFiles() }),
    TASK_MIGRATION_RECEIVE_TIMEOUT_MS,
  );
  assert.equal(
    resolveTaskMigrationTimeoutMs({ action: 'estimate', sessionId: 's1' }),
    TASK_MIGRATION_ESTIMATE_TIMEOUT_MS,
  );
  for (const request of [
    { action: 'caps' },
    { action: 'status', sessionId: 's1' },
    { action: 'receipt', id, sourceSessionId: 's1' },
    { action: 'cancel-receive', id, sourceSessionId: 's1' },
    { action: 'move-project', sessionId: 's1', workingDir: null },
  ] as TaskMigrationRequest[]) {
    assert.equal(resolveTaskMigrationTimeoutMs(request), 30_000);
  }
  assert.equal(
    resolveTaskMigrationTimeoutMs(
      { action: 'receive', id, sourceSessionId: 's1', targetProject: null, files: sampleFiles() },
      { requestTimeoutMs: 5_000 },
    ),
    5_000,
  );
  assert.equal(
    resolveTaskMigrationTimeoutMs(
      { action: 'receipt', id, sourceSessionId: 's1' },
      { requestTimeoutMs: 999_999 },
    ),
    30_000,
  );

  assert.equal(isDeviceOnlyTaskMigrationAction('receive'), true);
  assert.equal(isDeviceOnlyTaskMigrationAction('receipt'), true);
  assert.equal(isDeviceOnlyTaskMigrationAction('cancel-receive'), true);
  assert.equal(isDeviceOnlyTaskMigrationAction('caps'), false);
  assert.equal(isDeviceOnlyTaskMigrationAction('start'), false);

  assert.equal(isMutatingTaskMigrationAction('receive'), true);
  assert.equal(isMutatingTaskMigrationAction('cancel-receive'), true);
  assert.equal(isMutatingTaskMigrationAction('start'), true);
  assert.equal(isMutatingTaskMigrationAction('move-project'), true);
  assert.equal(isMutatingTaskMigrationAction('receipt'), false);
  assert.equal(isMutatingTaskMigrationAction('caps'), false);
  assert.equal(isMutatingTaskMigrationAction('status'), false);
  assert.equal(isMutatingTaskMigrationAction('estimate'), false);

  assert.equal(isValidTaskMigrationDeviceId('device-alpha'), true);
  assert.equal(isValidTaskMigrationDeviceId('shared-task:s1:g1'), false);
  assert.equal(isValidTaskMigrationDeviceId('provider-share:s1:g1'), false);
  assert.equal(isValidTaskMigrationDeviceId('../bad'), false);
  assert.equal(isValidTaskMigrationDeviceId(''), false);

  for (const action of ['receive', 'receipt', 'cancel-receive'] as const) {
    await assert.rejects(
      () => routeTaskCopy(
        { action },
        'device-beta',
        () => 'device-alpha',
        peer => peer.startsWith('shared-task:'),
        async () => 'local',
        async () => 'remote',
        () => {},
      ),
      /MIGRATION_ACCESS_REVOKED/,
    );
  }

  let inboundCalls = 0;
  const inbound = createTaskMigrationInboundHandler({
    handler: () => async () => {
      inboundCalls += 1;
      return { supported: true, deviceId: 'device-beta' };
    },
    current: () => true,
    canRegister: () => true,
    selfDeviceId: () => 'device-beta',
    controllerAllowed: () => true,
    settingsReady: () => true,
    remoteControlAccessGeneration: () => 1,
    deviceAccessGeneration: () => 1,
    businessWriteHold: () => null,
    profileHoldGeneration: () => 0,
    isOffline: () => false,
    isConnectionOnline: () => true,
    captureInboundController: () => () => true,
    connectionIdentity: () => ({ connection: 'c1', connectionEpoch: 1, peerLinkGeneration: 1, inboundLinkEpoch: '1', closeEpoch: 0 }),
    onAccessChanged: () => () => {},
    onSettingsChanged: () => () => {},
    onInboundPeerReleased: () => () => {},
    onPeerOffline: () => () => {},
    onRemoteLinkClosed: () => () => {},
    onClientOffline: () => () => {},
  });

  await assert.rejects(() => inbound.handle({ action: 'caps' }), /MIGRATION_ACCESS_REVOKED/);
  await assert.rejects(
    () => runDeviceLinkInvokeContext(
      { controllerDeviceId: 'device-alpha', channel: 'maker:list-active' },
      () => inbound.handle({ action: 'caps' }),
    ),
    /MIGRATION_ACCESS_REVOKED/,
  );
  await assert.rejects(
    () => runDeviceLinkInvokeContext(
      { controllerDeviceId: 'device-alpha', channel: TASK_MIGRATION_CHANNEL, sharedTask: {} as never },
      () => inbound.handle({ action: 'caps' }),
    ),
    /MIGRATION_ACCESS_REVOKED/,
  );
  await assert.rejects(
    () => runDeviceLinkInvokeContext(
      { controllerDeviceId: 'device-beta', channel: TASK_MIGRATION_CHANNEL },
      () => inbound.handle({ action: 'caps' }),
    ),
    /MIGRATION_ACCESS_REVOKED/,
  );
  assert.equal(inboundCalls, 0);

  let rawInvokes = 0;
  const outbound = createTaskMigrationOutboundInvoker({
    current: () => true,
    canRegister: () => true,
    selfDeviceId: () => 'device-alpha',
    settingsReady: () => true,
    isTargetDisabled: () => false,
    isControllerAllowed: () => true,
    remoteControlAccessGeneration: () => 1,
    deviceAccessGeneration: () => 1,
    businessWriteHold: () => null,
    profileHoldGeneration: () => 0,
    isConnectionOnline: () => true,
    isLinkReady: () => true,
    needsLinkRecovery: () => false,
    isOutboundExplicitlyClosed: () => false,
    connectionIdentity: () => ({ connection: 'c1', connectionEpoch: 1, peerLinkGeneration: 1, closeEpoch: 0 }),
    openLink: async () => {},
    invokeRaw: async () => {
      rawInvokes += 1;
      return { ok: true, result: { supported: true, deviceId: 'device-beta' } };
    },
    onAccessChanged: () => () => {},
    onSettingsChanged: () => () => {},
    onPeerOffline: () => () => {},
    onRemoteLinkClosed: () => () => {},
    onClientOffline: () => () => {},
  });

  await assert.rejects(
    () => outbound.invoke('device-beta', TASK_MIGRATION_LOCAL_CHANNEL, [{ action: 'caps' }]),
    error => error instanceof DeviceLinkError && error.code === 'CHANNEL_NOT_ALLOWED',
  );
  await assert.rejects(
    () => outbound.invoke('device-beta', 'maker:provider:list', [{ action: 'caps' }]),
    error => error instanceof DeviceLinkError && error.code === 'CHANNEL_NOT_ALLOWED',
  );
  await assert.rejects(
    () => outbound.invoke('device-beta', TASK_MIGRATION_CHANNEL, []),
    /MIGRATION_INVALID_REQUEST/,
  );
  await assert.rejects(
    () => outbound.invoke('device-alpha', TASK_MIGRATION_CHANNEL, [{ action: 'caps' }]),
    /MIGRATION_TARGET_INVALID/,
  );
  await assert.rejects(
    () => outbound.invoke('shared-task:s1:g1', TASK_MIGRATION_CHANNEL, [{ action: 'caps' }]),
    /MIGRATION_TARGET_INVALID/,
  );
  await assert.rejects(
    () => outbound.invoke('provider-share:s1:g1', TASK_MIGRATION_CHANNEL, [{ action: 'caps' }]),
    /MIGRATION_TARGET_INVALID/,
  );
  assert.equal(rawInvokes, 0);
});

function createDesktopSender(
  root: string,
  via: { invokeRemoteWorker(peer: string, channel: string, args: unknown[]): Promise<unknown> },
  options: { agentNetSession?: boolean; captureGuard?: (peer: string) => TransferGuard } = {},
) {
  const unused = async (): Promise<never> => { throw new Error('receive path is not part of this sender'); };
  const core = createFilePeerCore({
    tempRoot: () => path.join(root, 'desktop-sender-tmp'),
    readDeviceLinkSettings: () => ({ remoteControlEnabled: true, revokedControllers: [] }),
    resolveAuthorizedMedia: unused,
    handlePeerAttachment: unused,
    ...(options.captureGuard ? { captureGuard: options.captureGuard } : {}),
  });
  const liveSession = { closedReason: null } as unknown as ReturnType<AgentNetSessionLinksOptions['session']>;
  const sessionLinks = new AgentNetSessionLinks({
    session: () => (options.agentNetSession ? liveSession : null),
    connectionEpoch: () => 0,
    selfDeviceId: () => 'device-alpha',
    log: { debug() {}, info() {}, warn() {}, error() {} },
  });
  const idleDeviceLink = {
    isLinkReady: () => false,
    needsLinkRecovery: () => false,
    getReliableSendQueueDepth: () => 0,
  } as unknown as DeviceLinkClient;
  const sessionStream = filePeerSessionStream(idleDeviceLink, sessionLinks);
  core.setFilePeerStreamTransport(sessionStream);
  const sent: Array<Record<string, unknown>> = [];
  const invoke = async (peer: string, channel: string, args: unknown[]) => {
    if (channel === FILE_PEER_CHANNEL) sent.push({ ...(args[0] as Record<string, unknown>) });
    return await via.invokeRemoteWorker(peer, channel, args) as { ok: boolean; result?: unknown };
  };
  return { core, invoke, sent, sessionStream };
}

for (const agentNetSession of [false, true]) {
  test('Desktop attachment sender and Host receiver settle once and release every file (Agent-Net=' + agentNetSession + ')', async t => {
    const f = await fixture(t);
    const endpoint = target(f);
    const controller = 'peer';
    const connection = { connection: f.link, connectionEpoch: 1, peerLinkGeneration: 1, closeEpoch: 0 };
    const common = {
      current: () => getActiveDataOwnerPushStamp().ownerGeneration === f.owner.ownerGeneration,
      canRegister: () => !f.state.pending, selfDeviceId: f.link.getSelfDeviceId,
      settingsReady: () => true, remoteControlAccessGeneration: () => 1,
      deviceAccessGeneration: () => f.session.epoch,
      businessWriteHold: () => f.state.held ? 'held' : null, profileHoldGeneration: () => f.state.generation,
      isConnectionOnline: () => true, captureInboundController: () => () => true,
      connectionIdentity: () => connection,
      onAccessChanged: () => () => {}, onSettingsChanged: () => () => {},
      onInboundPeerReleased: () => () => {}, onPeerOffline: () => () => {},
      onRemoteLinkClosed: () => () => {}, onClientOffline: () => () => {},
    };
    const authorized = (id: string) => id === controller;
    const inbound = createTaskMigrationInboundHandler({
      ...common, handler: () => captureTaskCopyReceiver(f.link),
      controllerAllowed: authorized, isOffline: () => false,
    });
    const deps: TaskCopyPeerAttachmentDeps = {
      ...common, profileDir: f.profile, readSettings: () => ({ remoteControlEnabled: true, disabledControlDeviceIds: [] }),
      isControllerAllowed: authorized, isEncryptedPeerTransport: () => false, isDirectPeerTransport: () => false,
      isPeerOffline: () => false, isLinkReady: () => true, needsLinkRecovery: () => false,
      isOutboundExplicitlyClosed: () => false, openLink: async () => assert.fail('unexpected openLink'),
      invokeRaw: async () => assert.fail('unexpected outbound request'),
    };
    const host = createHostTaskCopyPeerAttachmentTransport(deps);
    const send = async (channel: string, args: unknown[]) => {
      assert.equal(channel, FILE_PEER_CHANNEL);
      const request = selectTaskCopyFilePeerRequest(args[0], host.ownsConnection);
      if (!request) return { ok: false as const, error: { code: 'IPC_ERROR' as const, message: 'FILE_PEER_UNAVAILABLE' } };
      return { ok: true as const, result: await host.request(controller, request) };
    };
    const cleanup = createHostTaskCopyPeerAttachmentTransport({
      ...deps, selfDeviceId: () => controller, isControllerAllowed: id => id === 'self',
      invokeRaw: async (_id, payload, _timeout, options) => {
        options.preSend?.();
        options.onRequestWritten?.();
        return send(payload.channel, payload.args);
      },
    });
    t.onTestFinished(async () => {
      inbound.dispose(); cleanup.dispose(); host.dispose();
      await Promise.all([cleanup.drain(), host.drain()]);
    });
    const desktop = createDesktopSender(f.root, {
      invokeRemoteWorker: async (id, channel, args) => {
        assert.equal(id, 'self');
        return send(channel, args);
      },
    }, { agentNetSession });
    assert.equal(desktop.sessionStream('self'), agentNetSession);
    assert.equal((await desktop.invoke('self', FILE_PEER_CHANNEL, [{ action: 'caps' }])).ok, false);
    assert.equal(await desktop.core.taskCopyPeerPartLimit('self', desktop.invoke), 72 * 1024 * 1024);
    const { files } = await material(f, { send: async body => {
      const ref = await desktop.core.tryUploadPeerAttachment(
        'self', body, 'application/octet-stream', desktop.invoke, undefined, undefined, 'task-copy');
      assert.ok(ref && parsePeerAttachmentRef(ref));
      return ref;
    } });
    assert.equal(desktop.sent.filter(r => r.action === 'stream-open' && r.purpose === 'task-copy').length, 3);
    const invoke = (raw: unknown) => runDeviceLinkInvokeContext(
      { controllerDeviceId: controller, channel: TASK_MIGRATION_CHANNEL }, () => inbound.handle(raw));
    const receive = { ...endpoint.request, action: 'receive', targetProject: null, files };
    const result = await invoke(receive);
    assert.equal(result.stage, 'active');
    assert.deepEqual(await invoke({ ...endpoint.request, action: 'receipt' }), result);
    for (const file of Object.values(files)) {
      const discard = () => cleanup.discardTaskMigrationFileVerified('self', file.ref, { preSend: endpoint.admission.assertWritable });
      assert.equal((await discard()).status, 'deleted');
      assert.equal((await discard()).status, 'absent');
    }
    await host.drain();
    assert.deepEqual(await fs.readdir(path.join(f.account, 'peer-attachment-inbox')), []);
    assert.deepEqual(await invoke(receive), result);
    assert.equal(f.raw.prepare('SELECT id FROM sessions').all().length, 1);
    assert.ok(!(await fs.readdir(endpoint.journal.root)).some(name => name.startsWith('receiving-')));
  });
}

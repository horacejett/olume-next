// OLUME 修改自 Cindy v0.1.192 remote-daemon-bridge.test.mjs 和 daemonEdgeAndBridge.test.ts（Apache-2.0）。
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import WebSocket from 'ws';
import { DeviceLinkError } from '../../../packages/device-link/src/protocol.js';
import { discoverRemoteDaemon, RemoteDaemonBridgeClient } from '../../remote-daemon/src/bridgeClient.js';
import { RemoteDaemonServer } from '../../remote-daemon/src/edge/daemonServer.js';
import { buildRemoteDaemonPaths } from '../../remote-daemon/src/paths.js';
import { attachHostToRemoteDaemon } from './remote-daemon-bridge.js';
import './create-session-request.upstream.mjs';

test('attachHostToRemoteDaemon returns null cleanly when no remote daemon is running', async () => {
  const emptyRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cindy-host-rd-empty-'));
  try {
    const attached = await attachHostToRemoteDaemon({
      rootDir: emptyRoot, expectedInstanceId: 'missing',
      hostVersion: '2.0.0',
      onInvoke: async () => ({ ok: true }),
    });
    assert.equal(attached, null);
  } finally {
    await fs.rm(emptyRoot, { recursive: true, force: true });
  }
});

async function setup(t: TestContext) {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-bridge-'));
  const server = new RemoteDaemonServer({ rootDir });
  t.after(async () => {
    await server.close();
    await fs.rm(rootDir, { recursive: true, force: true });
  });
  const endpoint = await server.start();
  const options = {
    rootDir, kind: 'host' as const, appVersion: '1.0.0', expectedInstanceId: endpoint.instanceId,
  };
  return { server, options, endpoint, paths: buildRemoteDaemonPaths(rootDir) };
}

test('普通调用超时不影响耗时调用和移动调度的结果，上游 #15119', { timeout: 10_000 }, async t => {
  const { server, options } = await setup(t);
  const upstream = new EventEmitter();
  const client = new RemoteDaemonBridgeClient({
    ...options,
    onInvoke: (_src, channel) => new Promise(resolve => upstream.emit('invoke', channel, resolve)),
  });
  await client.connect();

  const forward = async (channel: string, args: unknown[] = []) => {
    const received = once(upstream, 'invoke');
    const outcome = server.routeInboundInvoke('controller', channel, args).then(
      value => ({ value }), (error: Error) => ({ error: error.message }),
    );
    const [receivedChannel, reply] = await received as [string, (value: unknown) => void];
    assert.equal(receivedChannel, channel);
    return { outcome, reply };
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const ordinary = await forward('maker:list-active');
    const slowChannel = await forward('worktree:create');
    const mobileSchedule = await forward('maker:schedule:list');
    t.mock.timers.tick(30_000);
    assert.deepEqual(await ordinary.outcome, { error: 'UPSTREAM_INVOKE_TIMEOUT' });
    ordinary.reply('late reply');
    slowChannel.reply('worktree ready');
    mobileSchedule.reply('schedule ready');
    assert.deepEqual(await slowChannel.outcome, { value: 'worktree ready' });
    assert.deepEqual(await mobileSchedule.outcome, { value: 'schedule ready' });
  } finally {
    t.mock.timers.reset();
    client.disconnect();
  }
});

test('桥接只接收当前端点与兼容协议，关闭时保留后继实例记录', async t => {
  const { options, endpoint, paths, server } = await setup(t);
  const health = await fetch(endpoint.url + '/health');
  assert.deepEqual(await health.json(), { ok: true, daemonVersion: '0.1.0', protocolVersion: 1 });
  const denied = await fetch(endpoint.url + '/health', { headers: { origin: 'https://example.invalid' } });
  assert.equal(denied.status, 403);
  const noAuth = new WebSocket(endpoint.wsUrl);
  await assert.rejects(once(noAuth, 'open'), /401/);
  const discovered = await discoverRemoteDaemon(options.rootDir);
  assert.ok(discovered);
  const ws = new WebSocket(endpoint.wsUrl, {
    headers: { authorization: 'Bearer ' + discovered.token, 'x-cindy-daemon-instance': endpoint.instanceId },
  });
  await once(ws, 'open');
  const closed = once(ws, 'close');
  ws.send(JSON.stringify({ type: 'hello', protocolVersion: 2, kind: 'host', pid: process.pid }));
  assert.equal((await closed)[0], 4002);
  assert.equal(server.upstreamPid, undefined);
  const changed = new RemoteDaemonBridgeClient({
    ...options, expectedInstanceId: 'stale', onInvoke: async () => null,
  });
  await assert.rejects(changed.connect(), /INSTANCE_CHANGED/);
  for (const patch of [{ protocolVersion: 2 }, { wsUrl: 'ws://example.invalid/ws/upstream' }, { url: endpoint.url + '/x' }]) {
    await fs.writeFile(paths.endpointFile, JSON.stringify({ ...endpoint, ...patch }));
    assert.equal(await discoverRemoteDaemon(options.rootDir), null);
  }
  await fs.writeFile(paths.endpointFile, JSON.stringify({ ...endpoint, instanceId: 'next' }));
  await server.close();
  assert.equal((await discoverRemoteDaemon(options.rootDir))?.endpoint.instanceId, 'next');
});

test('Host 被替换时挂起调用立即失败，新连接保留错误码和通道限制', { timeout: 10_000 }, async t => {
  const { server, options } = await setup(t);
  const invoke = () => server.routeInboundInvoke('isolated-cli', 'local-db:sessions:list', [{}]);
  await assert.rejects(invoke(), /DISCONNECTED/);
  const started = Promise.withResolvers<void>();
  const late = Promise.withResolvers<void>();
  const first = new RemoteDaemonBridgeClient({
    ...options, onInvoke() { started.resolve(); return late.promise; },
  });
  await first.connect();
  const pending = assert.rejects(invoke(), /SUPERSEDED/);
  await started.promise;
  const second = new RemoteDaemonBridgeClient({
    ...options, async onInvoke() { throw new DeviceLinkError('ACCESS_REVOKED', 'revoked'); },
  });
  await second.connect();
  await pending;
  late.resolve();
  await assert.rejects(invoke(), { code: 'ACCESS_REVOKED', message: 'revoked' });
  await assert.rejects(server.routeInboundInvoke('isolated-cli', 'olume:unknown', []), /FORBIDDEN/);
  second.disconnect();
});

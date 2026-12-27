// Copyright 2026 XD Inc. Apache-2.0。移植自 makecindy/cindy v0.1.206 #24900
// makerMcp.ts、serverProxy.test.ts、mcpHandlers.test.ts。独立 Host 与桌面 MCP Apps Host
// 分属两个进程。只允许已授权的本机控制端读取当前账号配置。
import { dirname } from 'node:path';
import { attachDesktopHost } from '../../desktop/src/main/host-delegation.js';
import { lifecycleFiles, lifecycleProfile } from './test-support/lifecycle-files.js';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import Database from 'better-sqlite3';
import { createDbClientForHandle } from '../../desktop/src/main/localDb/client/createDbClientForHandle.js';
import {
  clearCurrentDbClient, getCurrentDbClientSnapshot, setCurrentDbClient,
} from '../../desktop/src/main/localDb/client/current.js';
import { listCustomMcpServers, createCustomMcpServer } from '../../desktop/src/main/maker-host/custom-mcp-store.js';
import { IpcHarness } from '../../desktop/src/main/maker-ipc/__tests__/helpers/ipcHarness.js';
import { MAKER_INVOKE } from '../../desktop/src/main/maker-ipc/channels.js';
import { registerMcpHandlers } from '../../desktop/src/main/maker-ipc/mcpHandlers.js';
import { McpAppsHost } from '../../desktop/src/main/mcp-apps/host.js';
import { clearAppServerConfigs, readAppServer, registerAppServer, setMcpAppsHost } from '../../desktop/src/main/mcp-apps/runtime.js';
import {
  createAppServerProxy, readInitializeIssue, setInitializeIssueListener,
} from '../../desktop/src/main/mcp-apps/serverProxy.js';
import { CustomMcpProvider } from '../../desktop/src/main/mcp-integrations/custom-mcp-provider.js';
import { controlRequest } from './control.mjs';
import {
  checkHostIpcValue, findHostIpcEntry, HOST_IPC_CONTRACT_HEADER, HOST_IPC_MANIFEST_PATH, hostIpcPath, type HostIpcSchema,
} from './host-ipc-registry.js';
import { createDetachedSandbox } from './test-support/detached.js';

const channel = MAKER_INVOKE.MCP_CUSTOM_LIST;

// Host 集成回归。#24900 的桌面握手通过时，本机独立实例读取列表仍返回 404。
// 放入两条合成配置，再从已绑定客户端验证当前指纹、跨账号拒绝及配置/运行时两种投影。
test('独立 Host 从绑定的数据库读取 MCP，拒绝旧合同、过期账号与未授权窗口', {
  timeout: 25_000, skip: process.platform === 'win32',
}, async t => {
  const box = createDetachedSandbox();
  t.after(() => box.dispose());
  await box.attach();
  await box.stop();
  const [file] = lifecycleFiles(lifecycleProfile(dirname(box.control)));
  const db = new Database(file, { fileMustExist: true });
  const savedRoute = {
    scopeId: 'automation', agentKind: 'claude-code', model: 'saved-model',
    providerId: null, effort: null, fastMode: false,
  };
  try {
    db.exec(`
      INSERT INTO custom_mcp_servers (id, name, transport, url, headers, sort_order, created_at, updated_at) VALUES
        ('beta','Beta','sse','https://example.org/sse','{}',2,0,0),
        ('alpha','Alpha','http','https://example.org/mcp','{"X-Test":"value"}',1,1,1);
      INSERT INTO sessions (id, title, status, source, agent_kind, created_at, updated_at)
        VALUES ('bot-task', 'BOT', 'active', 'bot', 'cc', 0, 0);
      INSERT INTO bot_profiles (id, display_name, current_version, created_at, updated_at) VALUES ('bot', 'BOT', 1, 0, 0);
      INSERT INTO bot_profile_versions (id, bot_id, version, capabilities_json, created_at)
        VALUES ('revision', 'bot', 1, '{"modelChain":[{"harness":"codex","providerId":null,"model":"unit","effort":"","fastMode":false}]}', 0);
      INSERT INTO bot_session_links (id, bot_id, session_id, role, created_at)
        VALUES ('link', 'bot', 'bot-task', 'canonical', 0);
    `);
    for (const [id, baseline] of [
      ['automated', JSON.stringify(savedRoute)],
      ['pending', JSON.stringify({ ...savedRoute, pendingBotProfileVersion: 2 })],
      ['plugin', JSON.stringify({ ...savedRoute, providerId: 'acp-plugin:test:worker' })],
      ['group', JSON.stringify({ ...savedRoute, modelGroupId: 'fixture' })],
      ['broken', '{'],
    ] as const) {
      db.prepare(`INSERT INTO sessions
        (id, title, status, source, agent_kind, model, scheduled_model_baseline, created_at, updated_at)
        VALUES (?, 'BOT', 'active', 'bot', 'codex', 'temporary', ?, 0, 0)`).run(id, baseline);
      db.prepare(`INSERT INTO bot_session_links (id, bot_id, session_id, role, created_at)
        VALUES (?, 'bot', ?, 'thread', 0)`).run(`link-${id}`, id);
    }
  } finally { db.close(); }
  const endpoint = await box.attach();
  const session = await box.openSession();
  const owner = session.owner;
  const request = (stamp: typeof owner, fingerprint = '2e2a2c25160c3f1e') =>
    controlRequest(box.control, endpoint, hostIpcPath(channel), { owner: stamp, args: [] },
      5000, { [HOST_IPC_CONTRACT_HEADER]: fingerprint });
  const manifest = await controlRequest(box.control, endpoint, HOST_IPC_MANIFEST_PATH, {});
  assert.deepEqual(manifest.entries.filter((entry: { channel: string }) => entry.channel.startsWith('maker:mcp:')),
    [{ channel, fingerprint: '2e2a2c25160c3f1e' }]);
  await assert.rejects(request(owner, '657b94f91870a21c'), /409.*contract_mismatch/);
  await assert.rejects(request({ ...owner, ownerGeneration: owner.ownerGeneration + 1 }), /409.*owner_scope_changed/);
  await assert.rejects(request({ ...owner, dataOwnerId: 'other' }), /409.*owner_scope_changed/);
  await assert.rejects(session.invoke('maker:mcp:custom:delete', ['alpha']), { hostCode: 'channel_unsupported' });
  const signal = new AbortController().signal;
  const viewer = await attachDesktopHost(session, { allowQueueEdits: true }, () => {}, signal);
  await assert.rejects(viewer.invoke(channel), { code: 'PERMISSION_DENIED' });
  const settings = await attachDesktopHost(session, { allowMcpSettings: true }, () => {}, signal);
  const servers = [
    { id: 'alpha', name: 'Alpha', transport: 'http', url: 'https://example.org/mcp', headers: { 'X-Test': 'value' } },
    { id: 'beta', name: 'Beta', transport: 'sse', url: 'https://example.org/sse', headers: {} },
  ];
  assert.deepEqual(await settings.invoke(channel), { servers });
  assert.deepEqual(await settings.invoke(channel, { agentKind: 'claude-code', botSessionId: 'bot-task' }), {
    agentKind: 'codex', servers: servers.map(server => ({ ...server, available: server.transport === 'http' })),
  });
  assert.deepEqual(await settings.invoke(channel, { agentKind: 'acp' }), {
    agentKind: 'pi', engineKind: 'acp', servers: servers.map(server => ({ ...server, available: server.transport === 'http' })),
  });
  // Pi 与 Codex 直连只认 HTTP，Claude 草稿预览还支持 SSE，不能改变 BOT 持久化选择。
  const draft = { harness: 'claude', providerId: null, model: 'unit', effort: '', fastMode: false };
  const bot = { agentKind: 'pi', botSessionId: 'bot-task' };
  assert.deepEqual(await settings.invoke(channel, { ...bot, modelChain: [draft] }), {
    agentKind: 'claude-code', servers: servers.map(server => ({ ...server, available: true })),
  });
  await assert.rejects(settings.invoke(channel, { ...bot, modelChain: [{ ...draft, agentDeviceId: 'a/b' }] }),
    { code: 'INVALID_PARAMS' });
  await assert.rejects(settings.invoke(channel, { ...bot, modelChain: [{ ...draft, harness: 'acp' }] }),
    { code: 'UNSUPPORTED_CAPABILITY' });
  assert.deepEqual(await settings.invoke(channel, bot), {
    agentKind: 'codex', servers: servers.map(server => ({ ...server, available: server.transport === 'http' })),
  });
  await assert.rejects(settings.invoke(channel, { agentKind: 'pi', botSessionId: 'a' }), { code: 'NOT_FOUND' });
  await assert.rejects(settings.invoke(channel, { agentKind: 'pi', modelChain: [] }), { code: 'INVALID_PARAMS' });
  await assert.rejects(settings.invoke(channel, { agentKind: 'pi', owner }), { code: 'INVALID_PARAMS' });

  // v206 botModelRouteReconciler.test.ts "previews the saved route without restoring or consuming it"。
  const automated = { agentKind: 'pi', botSessionId: 'automated' };
  const saved = { agentKind: 'claude-code', servers: servers.map(server => ({ ...server, available: true })) };
  const codex = { agentKind: 'codex', servers: servers.map(server => ({ ...server, available: server.transport === 'http' })) };
  await assert.rejects(viewer.invoke(channel, automated), { code: 'PERMISSION_DENIED' });
  assert.deepEqual(await settings.invoke(channel, automated), saved);
  assert.deepEqual(await settings.invoke(channel, {
    ...automated, modelChain: [{ ...draft, harness: 'codex' }],
  }), saved);
  assert.deepEqual(await settings.invoke(channel, {
    ...automated, modelChain: [{ ...draft, harness: 'codex', model: 'new-choice' }],
  }), codex);
  assert.deepEqual(await settings.invoke(channel, automated), saved);
  for (const botSessionId of ['pending', 'broken']) {
    assert.deepEqual(await settings.invoke(channel, { ...automated, botSessionId }), codex);
  }
  for (const botSessionId of ['plugin', 'group']) {
    await assert.rejects(settings.invoke(channel, { ...automated, botSessionId }), { code: 'UNSUPPORTED_CAPABILITY' });
  }
  await box.stop();
  const snapshot = new Database(file, { readonly: true, fileMustExist: true });
  try {
    assert.deepEqual(snapshot.prepare(`SELECT agent_kind, model, scheduled_model_baseline FROM sessions
      WHERE id = 'automated'`).get(), {
      agent_kind: 'codex', model: 'temporary', scheduled_model_baseline: JSON.stringify(savedRoute),
    });
  } finally { snapshot.close(); }
});

// 新版使用生产清单，旧版仍用 #24900 父提交合同核验可选字段对旧查看端的影响。
const currentResult = findHostIpcEntry(channel)!.result;
const legacyResult: HostIpcSchema = {
  type: 'object', properties: {
    servers: { type: 'array', items: { type: 'object', properties: {
      id: { type: 'string' }, name: { type: 'string' },
      transport: { type: 'string', enum: ['http', 'sse'] },
      url: { type: 'string' }, headers: { type: 'record', values: { type: 'string' } },
      available: { type: 'boolean', optional: true },
    } } },
    agentKind: { type: 'string', enum: ['claude-code', 'codex', 'pi'], optional: true },
    engineKind: { type: 'string', enum: ['claude-code', 'codex', 'pi', 'acp'], optional: true },
  },
};

test('桌面 MCP Apps Host 回环握手与设置列表符合新版合同，BOT、持久化与新账号不带旧诊断', {
  timeout: 15_000,
}, async t => {
  let status = 401;
  let challenge = 'Bearer realm="PRIVATE_CHALLENGE"';
  const listener = createServer(async (req, res) => {
    if (status === 0) {
      req.socket.destroy();
      return;
    }
    if (status !== 200) {
      if (status === 401) res.setHeader('WWW-Authenticate', challenge);
      res.writeHead(status).end('PRIVATE_RESPONSE');
      return;
    }
    // 恢复时让同一地址的真实 SDK 返回初始化结果，不重建服务注册或替换诊断表。
    const server = new McpServer({ name: 'fixture', version: '1' });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.once('close', () => { void server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(async () => {
    listener.closeAllConnections();
    await new Promise<void>(resolve => listener.close(() => resolve()));
  });
  const address = listener.address();
  assert.ok(address && typeof address !== 'string');
  const config = {
    id: 'settings', name: 'Settings', transport: 'http' as const,
    url: `http://127.0.0.1:${address.port}/mcp`, headers: {},
  };
  const db = new Database(':memory:');
  const client = createDbClientForHandle({ db });
  t.after(async () => {
    clearCurrentDbClient(client);
    await client.dispose();
    db.close();
  });
  db.exec(`CREATE TABLE custom_mcp_servers (
    id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, transport TEXT NOT NULL, url TEXT NOT NULL,
    headers TEXT NOT NULL DEFAULT '{}', sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  )`);
  setCurrentDbClient(client, 'fixture');
  await createCustomMcpServer(config);
  const unused = async () => assert.fail('初始化不应调用工具或创建卡片');
  const host = new McpAppsHost({
    owner: () => getCurrentDbClientSnapshot() ?? undefined, config: readAppServer,
    readCard: unused, writeCard: unused, authorizeTool: unused, sendMessage: unused,
  });
  setMcpAppsHost(host);
  const provider = new CustomMcpProvider(config, () => null, createAppServerProxy);
  registerAppServer(config.id, () => provider.appServerConfig());
  const changed = t.mock.fn();
  setInitializeIssueListener(changed);
  t.after(async () => {
    setInitializeIssueListener(undefined);
    clearAppServerConfigs();
    await host.reset();
  });
  const harness = new IpcHarness();
  registerMcpHandlers(harness, {
    readInitializeIssue: id => readInitializeIssue(getCurrentDbClientSnapshot(), id),
    listMcpServers: async () => [], resolveBotContext: unused,
    refreshProviders: unused, broadcastChanged: changed,
  });
  const list = async () => JSON.parse(JSON.stringify(await harness.invoke(channel)));
  async function connect() {
    const sdk = provider.toClaudeSdkConfig({ agentKind: 'claude-code', sessionId: 'fixture', workingDir: '' });
    assert.ok(sdk && typeof sdk === 'object' && 'type' in sdk && sdk.type === 'sdk' && 'instance' in sdk);
    // Host 是 ESM，桌面包使用 CJS。用 SDK 的实际握手校验代理，避免跨入口 instanceof。
    const facade = sdk.instance as McpServer;
    const model = new Client({ name: 'model', version: '1' });
    const [local, remote] = InMemoryTransport.createLinkedPair();
    try {
      await facade.connect(remote);
      await model.connect(local);
    } finally {
      await model.close();
      await facade.close();
    }
  }

  const plain = { servers: [config] };
  assert.deepEqual(await list(), plain);
  for (const [code, header, category] of [
    [401, 'Bearer realm="PRIVATE_CHALLENGE"', 'oauth'],
    [401, 'Basic realm="private, Bearer access"', 'unauthorized'],
    [0, '', 'network'],
    [503, '', 'server'],
  ] as const) {
    status = code;
    challenge = header;
    await assert.rejects(connect(), /MCP_APP_INITIALIZE_FAILED/);
    const result = await list();
    const initializeIssue = code ? { category, httpStatus: code } : { category };
    assert.deepEqual(result, { servers: [{ ...config, initializeIssue }] });
    assert.equal(checkHostIpcValue(currentResult, result), null);
    assert.match(checkHostIpcValue(legacyResult, result) ?? '', /initializeIssue/);
    assert.deepEqual(await listCustomMcpServers(), [config]);
    const bot = await harness.invoke(channel, { agentKind: 'codex' });
    assert.deepEqual(bot, { agentKind: 'codex', servers: [{ ...config, available: false }] });
    assert.equal(checkHostIpcValue(legacyResult, bot), null);
  }
  await assert.rejects(connect(), /MCP_APP_INITIALIZE_FAILED/);
  assert.deepEqual(changed.mock.calls.map(call => call.arguments), [[], [], [], []]);
  status = 200;
  await connect();
  assert.deepEqual(await list(), plain);
  assert.equal(checkHostIpcValue(legacyResult, await list()), null);
  assert.equal(checkHostIpcValue(currentResult, await list()), null);
  assert.equal(changed.mock.callCount(), 5);
  status = 503;
  await assert.rejects(connect(), /MCP_APP_INITIALIZE_FAILED/);
  assert.deepEqual(await list(), { servers: [{ ...config, initializeIssue: { category: 'server', httpStatus: 503 } }] });
  setCurrentDbClient(client, 'fixture');
  assert.deepEqual(await list(), plain);
});

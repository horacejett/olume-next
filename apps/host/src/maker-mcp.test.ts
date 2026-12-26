// Copyright 2026 XD Inc. Apache-2.0。移植自 makecindy/cindy v0.1.206 #24900
// makerMcp.ts、serverProxy.test.ts、mcpHandlers.test.ts。独立 Host 与桌面 MCP Apps Host
// 分属两个进程。前者不应凭结果合同获得读取自定义服务配置的权限。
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
  checkHostIpcValue, HOST_IPC_CONTRACT_HEADER, HOST_IPC_MANIFEST_PATH, hostIpcPath, type HostIpcSchema,
} from './host-ipc-registry.js';
import { createDetachedSandbox } from './test-support/detached.js';

const channel = MAKER_INVOKE.MCP_CUSTOM_LIST;

// 固定上游 #24900 的父版本与正式标签。不将测试合同插入运行时名册。
test('隔离 Host 未装配 MCP 运行时，拒绝新旧两种列表合同', {
  timeout: 25_000, skip: process.platform === 'win32',
}, async t => {
  const box = createDetachedSandbox();
  t.after(() => box.dispose());
  const endpoint = await box.attach();
  const session = await box.openSession();
  const manifest = await controlRequest(box.control, endpoint, HOST_IPC_MANIFEST_PATH, {});
  assert.equal(manifest.entries.some((entry: { channel: string }) => entry.channel === channel), false);
  await assert.rejects(session.invoke(channel, []), { hostCode: 'channel_unsupported' });
  for (const fingerprint of ['657b94f91870a21c', '2e2a2c25160c3f1e']) {
    await assert.rejects(controlRequest(box.control, endpoint, hostIpcPath(channel),
      { owner: session.owner, args: [] }, 5000, { [HOST_IPC_CONTRACT_HEADER]: fingerprint }),
    /404.*channel_unknown/);
  }
});

// 两版上游结果合同仅相差可选的 initializeIssue。复用正式 Host 校验器核对实际序列化结果。
function listResult(withIssue: boolean): HostIpcSchema {
  const entry: Record<string, HostIpcSchema> = {
    id: { type: 'string' }, name: { type: 'string' },
    transport: { type: 'string', enum: ['http', 'sse'] },
    url: { type: 'string' }, headers: { type: 'record', values: { type: 'string' } },
    available: { type: 'boolean', optional: true },
  };
  if (withIssue) entry.initializeIssue = {
    type: 'object', optional: true, properties: {
      category: { type: 'string', enum: ['oauth', 'unauthorized', 'server', 'network'] },
      httpStatus: { type: 'number', integer: true, optional: true },
    },
  };
  return {
    type: 'object', properties: {
      servers: { type: 'array', items: { type: 'object', properties: entry } },
      agentKind: { type: 'string', enum: ['claude-code', 'codex', 'pi'], optional: true },
      engineKind: { type: 'string', enum: ['claude-code', 'codex', 'pi', 'acp'], optional: true },
    },
  };
}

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
    assert.equal(checkHostIpcValue(listResult(true), result), null);
    assert.match(checkHostIpcValue(listResult(false), result) ?? '', /initializeIssue/);
    assert.deepEqual(await listCustomMcpServers(), [config]);
    const bot = await harness.invoke(channel, { agentKind: 'codex' });
    assert.deepEqual(bot, { agentKind: 'codex', servers: [{ ...config, available: false }] });
    assert.equal(checkHostIpcValue(listResult(false), bot), null);
  }
  await assert.rejects(connect(), /MCP_APP_INITIALIZE_FAILED/);
  assert.deepEqual(changed.mock.calls.map(call => call.arguments), [[], [], [], []]);
  status = 200;
  await connect();
  assert.deepEqual(await list(), plain);
  assert.equal(checkHostIpcValue(listResult(false), await list()), null);
  assert.equal(checkHostIpcValue(listResult(true), await list()), null);
  assert.equal(changed.mock.callCount(), 5);
  status = 503;
  await assert.rejects(connect(), /MCP_APP_INITIALIZE_FAILED/);
  assert.deepEqual(await list(), { servers: [{ ...config, initializeIssue: { category: 'server', httpStatus: 503 } }] });
  setCurrentDbClient(client, 'fixture');
  assert.deepEqual(await list(), plain);
});

/**
 * mcp:custom:* IPC handlers —— 内存 db + IpcHarness 直接 invoke handler body。
 */

import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, describe, it, expect, vi } from 'vitest';
import type { McpProvider } from '@cindy/maker-core';

import type { DbClient } from '../../localDb/client/DbClient.js';
import { clearCurrentDbClient, getCurrentDbClientSnapshot, setCurrentDbClient } from '../../localDb/client/current.js';
import * as schema from '../../localDb/schema.js';
import { createCustomMcpServer, listCustomMcpServers, listCustomMcpRuntimeGenerations } from '../../maker-host/custom-mcp-store.js';
import { McpAppsHost } from '../../mcp-apps/host.js';
import { readAppServer, setMcpAppsHost } from '../../mcp-apps/runtime.js';
import { readInitializeIssue, setInitializeIssueListener } from '../../mcp-apps/serverProxy.js';
import { buildBotMcpCatalog } from '../../maker-host/botMcpCatalog.js';
import {
  getBuiltinMcpServerNames,
  refreshCustomMcpProviders,
  registerCustomMcpArrays,
  resetCustomMcpRegistry,
} from '../../mcp-integrations/custom-mcp-registry.js';
import type { CustomMcpConfig } from '../../../shared/customMcp.js';
import { MAKER_INVOKE } from '../channels.js';
import { registerMcpHandlers, type McpHandlerDeps } from '../mcpHandlers.js';
import { refreshCodexMcpEnvironment } from '../codexMcpRefresh.js';
import { DeferredCodexRestartService } from '../deferredCodexRestart.js';
import { CodexCredentialModeSwitchBusyError } from '../../maker-host/codex-credential-switch.js';
import { IpcHarness } from './helpers/ipcHarness.js';

vi.mock('../../secrets/providerSecretStore.js', () => ({ readCustomMcpToken: () => null }));

const CREATE_SQL = `
  CREATE TABLE custom_mcp_servers (
    id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, transport TEXT NOT NULL, url TEXT NOT NULL,
    headers TEXT NOT NULL DEFAULT '{}', sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX idx_custom_mcp_servers_sort_order ON custom_mcp_servers (sort_order);
`;

const validConfig: CustomMcpConfig = {
  id: 'mytools',
  name: 'My Tools',
  transport: 'http',
  url: 'https://example.com/mcp',
  headers: {},
};

let raw: Database.Database | null = null;
let client: DbClient | null = null;

function mountDb(): void {
  const dbHandle = new Database(':memory:');
  dbHandle.exec(CREATE_SQL);
  raw = dbHandle;
  client = {
    query: async () => [],
    queryOne: async () => undefined,
    exec: async (sql, params = []) => dbHandle.prepare(sql).run(...params),
    tx: async () => {
      throw new Error('tx not used');
    },
    drizzle: drizzle(dbHandle, { schema }),
    vecAvailable: false,
    dispose: async () => {},
  };
  setCurrentDbClient(client, 'test-user');
}

function makeDeps(over: Partial<McpHandlerDeps> = {}): McpHandlerDeps {
  return {
    listMcpServers: vi.fn(async () => []),
    resolveBotContext: vi.fn(async () => ({ agentKind: 'claude-code' as const })),
    refreshProviders: vi.fn(async () => {}),
    broadcastChanged: vi.fn(() => {}),
    invalidateCodex: vi.fn(async () => {}),
    ...over,
  };
}

afterEach(() => {
  resetCustomMcpRegistry();
  if (client) clearCurrentDbClient(client);
  raw?.close();
  client = null;
  raw = null;
});

describe('mcp:custom:* CRUD handlers', () => {
  it('only attaches temporary initialization issues to the settings list', async () => {
    mountDb();
    await createCustomMcpServer(validConfig);
    const harness = new IpcHarness();
    const issue = { category: 'oauth', httpStatus: 401 } as const;
    registerMcpHandlers(harness, makeDeps({ readInitializeIssue: id => id === validConfig.id ? issue : undefined }));
    expect(await harness.invoke(MAKER_INVOKE.MCP_CUSTOM_LIST)).toEqual({
      servers: [{ ...validConfig, initializeIssue: issue }],
    });
    expect(await listCustomMcpServers()).toEqual([validConfig]);
    expect(await harness.invoke(MAKER_INVOKE.MCP_CUSTOM_LIST, { agentKind: 'codex' })).toEqual({
      agentKind: 'codex', servers: [{ ...validConfig, available: false }],
    });
  });

  it('向设置列表投影临时故障时只保留分类和有效的 HTTP 状态码', async () => {
    mountDb();
    await createCustomMcpServer(validConfig);
    const harness = new IpcHarness();
    const issue = { category: 'server' as const, httpStatus: 502, detail: 'PRIVATE_RESPONSE' };
    registerMcpHandlers(harness, makeDeps({ readInitializeIssue: () => issue }));
    const list = () => harness.invoke(MAKER_INVOKE.MCP_CUSTOM_LIST);
    expect(await list()).toStrictEqual({
      servers: [{ ...validConfig, initializeIssue: { category: 'server', httpStatus: 502 } }],
    });
    for (const status of [502.5, 600, NaN]) {
      issue.httpStatus = status;
      expect(await list()).toStrictEqual({ servers: [validConfig] });
    }
    Object.assign(issue, { category: 'PRIVATE_RESPONSE', httpStatus: 502 });
    expect(await list()).toStrictEqual({ servers: [validConfig] });
  });

  it('正在切号或列表读取期间重新登录同一账号时拒绝旧快照', async () => {
    mountDb();
    await createCustomMcpServer(validConfig);
    const harness = new IpcHarness();
    const readIssue = vi.fn();
    let pending = true;
    registerMcpHandlers(harness, makeDeps({
      isSessionBoundaryPending: () => pending, readInitializeIssue: readIssue,
    }));
    await expect(harness.invoke(MAKER_INVOKE.MCP_CUSTOM_LIST)).rejects.toThrow(/PRECONDITION_FAILED/);
    pending = false;
    const loading = harness.invoke(MAKER_INVOKE.MCP_CUSTOM_LIST);
    setCurrentDbClient(client!, 'test-user');
    await expect(loading).rejects.toThrow(/PRECONDITION_FAILED/);
    clearCurrentDbClient();
    await expect(harness.invoke(MAKER_INVOKE.MCP_CUSTOM_LIST)).rejects.toThrow(/DbClient not ready/);
    expect(readIssue).not.toHaveBeenCalled();
  });

  it('解析 BOT 任务期间切号不会再查询新账号的配置和能力', async () => {
    mountDb();
    const harness = new IpcHarness();
    const deps = makeDeps({
      resolveBotContext: async () => {
        setCurrentDbClient(client!, 'next-user');
        return { agentKind: 'codex' };
      },
    });
    registerMcpHandlers(harness, deps);
    await expect(harness.invoke(MAKER_INVOKE.MCP_CUSTOM_LIST, {
      agentKind: 'codex', botSessionId: 'old-task',
    })).rejects.toThrow(/PRECONDITION_FAILED/);
    expect(deps.listMcpServers).not.toHaveBeenCalled();
  });

  it('BOT 目录等待期间切号不会把旧账号配置返回给新账号', async () => {
    mountDb();
    await createCustomMcpServer(validConfig);
    const harness = new IpcHarness();
    registerMcpHandlers(harness, makeDeps({
      listMcpServers: async () => {
        setCurrentDbClient(client!, 'next-user');
        return [];
      },
    }));
    await expect(harness.invoke(MAKER_INVOKE.MCP_CUSTOM_LIST, { agentKind: 'codex' }))
      .rejects.toThrow(/PRECONDITION_FAILED/);
  });

  it('本机 HTTP 握手失败触发空通知，设置可读分类，重试去重且换端点后失效', async () => {
    mountDb();
    const providers: McpProvider[] = [];
    registerCustomMcpArrays(providers);
    const host = new McpAppsHost({
      owner: () => getCurrentDbClientSnapshot() ?? undefined,
      config: readAppServer,
      readCard: async () => { throw new Error('未创建卡片'); },
      writeCard: vi.fn(), authorizeTool: vi.fn(), sendMessage: vi.fn(),
    });
    setMcpAppsHost(host);
    const harness = new IpcHarness();
    const changed = vi.fn();
    const deps = makeDeps({
      refreshProviders: refreshCustomMcpProviders,
      readInitializeIssue: id => readInitializeIssue(getCurrentDbClientSnapshot(), id),
      broadcastChanged: changed,
    });
    registerMcpHandlers(harness, deps);
    const list = () => harness.invoke(MAKER_INVOKE.MCP_CUSTOM_LIST);
    const connect = async () => {
      const sdk = providers[0]?.toClaudeSdkConfig?.({
        agentKind: 'claude-code', sessionId: 'test-task', workingDir: '',
      });
      if (!sdk || typeof sdk !== 'object' || !('instance' in sdk) || !(sdk.instance instanceof McpServer)) {
        throw new Error('未注册自定义 MCP 代理');
      }
      const model = new Client({ name: 'model', version: '1' });
      const [local, remote] = InMemoryTransport.createLinkedPair();
      try {
        await sdk.instance.connect(remote);
        await expect(model.connect(local)).rejects.toThrow(/MCP_APP_INITIALIZE_FAILED/);
      } finally {
        await model.close();
        await sdk.instance.close();
      }
    };

    let status = 401;
    const listener = createServer((_req, res) => {
      if (status === 401) res.setHeader('WWW-Authenticate', 'Bearer realm="PRIVATE_CHALLENGE"');
      res.writeHead(status).end('PRIVATE_RESPONSE');
    });
    await new Promise<void>((resolve, reject) => {
      listener.once('error', reject).listen(0, '127.0.0.1', resolve);
    });
    try {
      setInitializeIssueListener(changed);
      const address = listener.address();
      if (!address || typeof address === 'string') throw new Error('本机测试服务不可用');
      const config = { ...validConfig, url: `http://127.0.0.1:${address.port}/mcp` };
      await harness.invoke(MAKER_INVOKE.MCP_CUSTOM_CREATE, config);
      changed.mockClear();
      await connect();
      await connect();
      expect(changed.mock.calls).toStrictEqual([[]]);
      expect(await list()).toStrictEqual({
        servers: [{ ...config, initializeIssue: { category: 'oauth', httpStatus: 401 } }],
      });
      expect(await listCustomMcpServers()).toStrictEqual([config]);
      expect(await harness.invoke(MAKER_INVOKE.MCP_CUSTOM_LIST, { agentKind: 'codex' })).toStrictEqual({
        agentKind: 'codex', servers: [{ ...config, available: false }],
      });
      status = 503;
      await connect();
      expect(changed.mock.calls).toStrictEqual([[], []]);
      expect(await list()).toStrictEqual({
        servers: [{ ...config, initializeIssue: { category: 'server', httpStatus: 503 } }],
      });
      const updated = { ...config, url: config.url + '/updated' };
      await harness.invoke(MAKER_INVOKE.MCP_CUSTOM_UPDATE, updated);
      expect(await list()).toStrictEqual({ servers: [updated] });
    } finally {
      setInitializeIssueListener(undefined);
      listener.closeAllConnections();
      await new Promise<void>(resolve => listener.close(() => resolve()));
      await host.reset();
    }
  });

  it.each(['claude-code', 'codex', 'pi'] as const)(
    'projects registered MCP availability for %s while preserving the configuration list',
    async (agentKind) => {
      mountDb();
      const configs: CustomMcpConfig[] = [
        validConfig,
        { ...validConfig, id: 'events', transport: 'sse' },
        { ...validConfig, id: 'public-http', url: 'http://example.test/mcp' },
        { ...validConfig, id: 'local-http', url: 'http://localhost:4321/mcp' },
        { ...validConfig, id: 'cindy_memory' },
        { ...validConfig, id: '__proto__' },
        { ...validConfig, id: 'bad-headers', headers: { 'X-Test': 'line\nbreak' } },
      ];
      // Legacy rows bypass CRUD validation, as they would in an upgraded database.
      for (const config of configs) {
        raw!.prepare(`INSERT INTO custom_mcp_servers
          (id, name, transport, url, headers, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 1)`)
          .run(config.id, config.name, config.transport, config.url, JSON.stringify(config.headers));
      }
      const providers: McpProvider[] = [{ name: 'cindy_memory' }];
      registerCustomMcpArrays(providers);
      await refreshCustomMcpProviders();
      const deps = makeDeps({
        listMcpServers: vi.fn(async (context) => buildBotMcpCatalog({
          ...context, providers, builtinNames: getBuiltinMcpServerNames(),
          customServers: await listCustomMcpRuntimeGenerations(),
        })),
      });
      const harness = new IpcHarness();
      registerMcpHandlers(harness, deps);
      const rawList = await listCustomMcpServers();
      expect(await harness.invoke(MAKER_INVOKE.MCP_CUSTOM_LIST)).toEqual({ servers: rawList });
      expect(deps.listMcpServers).not.toHaveBeenCalled();

      const result = await harness.invoke(MAKER_INVOKE.MCP_CUSTOM_LIST, { agentKind });
      expect(deps.listMcpServers).toHaveBeenCalledWith({ agentKind });
      expect(result).toEqual({ agentKind, servers: rawList.map((server) => ({
        // Registered custom MCPs now use the Main-owned Apps facade for every harness.
        ...server, available: ['mytools', 'local-http', 'events', 'public-http'].includes(server.id),
      })) });
    },
  );

  it('uses the canonical next-turn route instead of the renderer hint', async () => {
    mountDb();
    const harness = new IpcHarness();
    const chain = [{ harness: 'claude' as const, model: 'claude-x', providerId: null, effort: '', fastMode: false }];
    const deps = makeDeps({ resolveBotContext: vi.fn(async () => ({ agentKind: 'codex' as const })) });
    registerMcpHandlers(harness, deps);
    expect(await harness.invoke(MAKER_INVOKE.MCP_CUSTOM_LIST, {
      agentKind: 'claude-code', botSessionId: 'canonical', modelChain: chain,
    })).toEqual({ agentKind: 'codex', servers: [] });
    expect(deps.resolveBotContext).toHaveBeenCalledWith('canonical', chain);
    expect(deps.listMcpServers).toHaveBeenCalledWith({ agentKind: 'codex' });
    expect(deps.refreshProviders).not.toHaveBeenCalled();
  });

  it('does not fall back to a renderer hint for a missing canonical task', async () => {
    mountDb();
    const harness = new IpcHarness();
    const deps = makeDeps({ resolveBotContext: vi.fn(async () => null) });
    registerMcpHandlers(harness, deps);
    await expect(harness.invoke(MAKER_INVOKE.MCP_CUSTOM_LIST, {
      agentKind: 'claude-code', botSessionId: 'other-task',
    })).rejects.toThrow(/NOT_FOUND/);
    expect(deps.listMcpServers).not.toHaveBeenCalled();
  });

  it.each(['claude-code', 'codex', 'pi'] as const)('evaluates the trusted SSH target for %s capability settings', async (agentKind) => {
    mountDb();
    await createCustomMcpServer(validConfig);
    const providers: McpProvider[] = [];
    registerCustomMcpArrays(providers);
    await refreshCustomMcpProviders();
    const deps = makeDeps({
      resolveBotContext: vi.fn(async () => ({ agentKind, remoteHostId: 'ssh-host' })),
      listMcpServers: vi.fn(async (context) => buildBotMcpCatalog({
        ...context, providers, builtinNames: getBuiltinMcpServerNames(),
        customServers: await listCustomMcpRuntimeGenerations(),
      })),
    });
    const harness = new IpcHarness();
    registerMcpHandlers(harness, deps);
    const result = await harness.invoke(MAKER_INVOKE.MCP_CUSTOM_LIST, {
      agentKind: 'claude-code', botSessionId: 'canonical',
    });
    expect(deps.listMcpServers).toHaveBeenCalledWith({ agentKind, remoteHostId: 'ssh-host' });
    expect(result).toEqual({ agentKind, servers: [expect.objectContaining({ id: 'mytools', available: true })] });
  });

  it.each([null, {}, { agentKind: 'unknown' },
    { agentKind: 'codex', modelChain: [] },
    { agentKind: 'codex', botSessionId: 'canonical', modelChain: [{ harness: 'unknown', model: 'x' }] },
  ])('rejects an invalid catalog context: %j', async (context) => {
    mountDb();
    const harness = new IpcHarness();
    const deps = makeDeps();
    registerMcpHandlers(harness, deps);
    await expect(harness.invoke(MAKER_INVOKE.MCP_CUSTOM_LIST, context)).rejects.toThrow(/INVALID_PARAMS/);
    expect(deps.listMcpServers).not.toHaveBeenCalled();
  });

  it('lists empty initially', async () => {
    mountDb();
    const harness = new IpcHarness();
    registerMcpHandlers(harness, makeDeps());
    const res = await harness.invoke(MAKER_INVOKE.MCP_CUSTOM_LIST);
    expect(res).toEqual({ servers: [] });
  });

  it('creates a valid server, persists it, refreshes + broadcasts', async () => {
    mountDb();
    const harness = new IpcHarness();
    const deps = makeDeps();
    registerMcpHandlers(harness, deps);

    const res = await harness.invoke(MAKER_INVOKE.MCP_CUSTOM_CREATE, validConfig);
    expect(res).toEqual({ ok: true });
    expect(await listCustomMcpServers()).toHaveLength(1);
    expect(deps.refreshProviders).toHaveBeenCalledOnce();
    expect(deps.broadcastChanged).toHaveBeenCalledOnce();
    // Codex 侧失效:让新 codex 会话按新 MCP 配置重 spawn。
    expect(deps.invalidateCodex).toHaveBeenCalledOnce();
  });

  it('a failing invalidateCodex does not fail the CRUD (best-effort)', async () => {
    mountDb();
    const harness = new IpcHarness();
    const deps = makeDeps({
      invalidateCodex: vi.fn(async () => {
        throw new Error('busy codex session');
      }),
    });
    registerMcpHandlers(harness, deps);
    // CRUD 已落库,Codex 失效抛错被吞,仍返回 ok。
    await expect(harness.invoke(MAKER_INVOKE.MCP_CUSTOM_CREATE, validConfig)).resolves.toEqual({
      ok: true,
    });
    expect(await listCustomMcpServers()).toHaveLength(1);
    expect(deps.invalidateCodex).toHaveBeenCalledOnce();
  });

  it('retains persisted MCP edits during a control RPC and refreshes the latest config before next start', async () => {
    mountDb();
    let rpcBusy = true;
    let bridgeConfig: CustomMcpConfig[] = [];
    const shutdown = vi.fn(async () => { bridgeConfig = await listCustomMcpServers(); });
    const restart = async (refresh: () => Promise<void>) => {
      if (rpcBusy) throw new CodexCredentialModeSwitchBusyError([]);
      await refresh();
    };
    const deferred = new DeferredCodexRestartService({
      hasBusyLocalCodexSession: () => false,
      listLocalCodexSessionIds: () => [],
      restart: (applyRuntime) => restart(async () => {
        if (await applyRuntime()) await shutdown();
      }),
    });
    const harness = new IpcHarness();
    registerMcpHandlers(harness, makeDeps({
      invalidateCodex: async () => {
        await refreshCodexMcpEnvironment({
          restartCodex: restart,
          shutdownCodexEnvironment: shutdown,
          onDeferred: () => deferred.schedule('Custom MCP configuration changed'),
        });
      },
    }));
    try {
      await harness.invoke(MAKER_INVOKE.MCP_CUSTOM_CREATE, validConfig);
      const updated = { ...validConfig, url: 'https://updated.example.com/mcp' };
      await harness.invoke(MAKER_INVOKE.MCP_CUSTOM_UPDATE, updated);
      expect(await listCustomMcpServers()).toEqual([expect.objectContaining(updated)]);
      await deferred.flushBeforeLocalCodexSessionStart();
      expect(deferred.isPending()).toBe(true);
      expect(shutdown).not.toHaveBeenCalled();
      expect(bridgeConfig).toEqual([]);

      rpcBusy = false;
      await deferred.flushBeforeLocalCodexSessionStart();
      expect(deferred.isPending()).toBe(false);
      expect(shutdown).toHaveBeenCalledOnce();
      expect(bridgeConfig).toEqual([expect.objectContaining(updated)]);
    } finally {
      deferred.clear();
    }
  });

  it('rejects invalid config (bad url) with INVALID_PARAMS and does not write', async () => {
    mountDb();
    const harness = new IpcHarness();
    const deps = makeDeps();
    registerMcpHandlers(harness, deps);

    await expect(
      harness.invoke(MAKER_INVOKE.MCP_CUSTOM_CREATE, { ...validConfig, url: 'ftp://x' }),
    ).rejects.toThrow(/INVALID_PARAMS/);
    expect(await listCustomMcpServers()).toEqual([]);
    expect(deps.refreshProviders).not.toHaveBeenCalled();
  });

  it('rejects duplicate id with ALREADY_EXISTS', async () => {
    mountDb();
    const harness = new IpcHarness();
    registerMcpHandlers(harness, makeDeps());
    await harness.invoke(MAKER_INVOKE.MCP_CUSTOM_CREATE, validConfig);
    await expect(
      harness.invoke(MAKER_INVOKE.MCP_CUSTOM_CREATE, validConfig),
    ).rejects.toThrow(/ALREADY_EXISTS/);
  });

  it('update on missing row rejects NOT_FOUND', async () => {
    mountDb();
    const harness = new IpcHarness();
    registerMcpHandlers(harness, makeDeps());
    await expect(
      harness.invoke(MAKER_INVOKE.MCP_CUSTOM_UPDATE, { ...validConfig, id: 'ghost' }),
    ).rejects.toThrow(/NOT_FOUND/);
  });

  it('delete is idempotent and broadcasts', async () => {
    mountDb();
    const harness = new IpcHarness();
    const deps = makeDeps();
    registerMcpHandlers(harness, deps);
    await harness.invoke(MAKER_INVOKE.MCP_CUSTOM_CREATE, validConfig);
    const res = await harness.invoke(MAKER_INVOKE.MCP_CUSTOM_DELETE, 'mytools');
    expect(res).toEqual({ ok: true });
    expect(await listCustomMcpServers()).toEqual([]);
    // 再删一次(不存在)仍 ok。
    await expect(harness.invoke(MAKER_INVOKE.MCP_CUSTOM_DELETE, 'mytools')).resolves.toEqual({
      ok: true,
    });
  });

  it('rejects empty mcpId on delete', async () => {
    mountDb();
    const harness = new IpcHarness();
    registerMcpHandlers(harness, makeDeps());
    await expect(harness.invoke(MAKER_INVOKE.MCP_CUSTOM_DELETE, '')).rejects.toThrow(
      /INVALID_PARAMS/,
    );
  });
});

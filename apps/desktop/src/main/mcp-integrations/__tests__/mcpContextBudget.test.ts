import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createCindyGhostsMcpServer, type CindyGhostsMcpDeps } from 'cindy-tools';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Logger, McpProvider } from '@cindy/maker-core';
import { getLiziMcpSessionContext } from '@cindy/mcps';
import { getCodexExtraSpawnConfig, shutdownCodexEnvironment } from '../codexEnvironment.js';

function noopLogger(): Logger {
  const logger: Logger = {
    trace() {},
    debug() {},
    info() {},
    warn() {},
    error() {},
    fatal() {},
    child() {
      return logger;
    },
  };
  return logger;
}

async function listServerTools(server: McpServer) {
  const client = new Client({ name: 'mcp-context-budget-guard', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  try {
    const res = await client.listTools();
    return res.tools;
  } finally {
    await client.close();
    await server.close();
  }
}

function makeRealisticRoster(count: number) {
  return Array.from({ length: count }, (_, idx) => ({
    id: `plugin-${idx + 1}`,
    namespace: null,
    name: `Plugin ${idx + 1} (公开市场)`,
    command: `plugin-${idx + 1}`,
    recall: `用于演示场景 ${idx + 1} 的插件召回线索：查询、编辑、发布与同步业务数据，避免回落裸命令行直连。`,
  }));
}

function makeGhostDeps(rosterItems: ReturnType<typeof makeRealisticRoster>): CindyGhostsMcpDeps {
  return {
    getRosterItems: () => rosterItems,
    listAwakeGhosts: async () => [],
    getAwakeGhost: async () => ({ ok: false, errorCode: 'GHOST_NOT_FOUND', message: 'not found' }),
    readGhostManual: async () => { throw new Error('unused'); },
    callGhostTool: async () => ({ ok: false, errorCode: 'GHOST_NOT_FOUND', message: 'not found' }),
    forgeGuide: async () => '',
    forgeScaffold: async () => { throw new Error('unused'); },
    forgePack: async () => { throw new Error('unused'); },
    forgeInstall: async () => { throw new Error('unused'); },
    forgePublish: async () => { throw new Error('unused'); },
    forgePublishStatus: async () => { throw new Error('unused'); },
  };
}


describe('desktop MCP context budget and routing', () => {
  it('exposes two tools over the Codex bridge and preserves nested plugin calls and session identity', async ({ onTestFinished }) => {
    const deps = makeGhostDeps(makeRealisticRoster(15));
    const callGhostTool = vi.fn<CindyGhostsMcpDeps['callGhostTool']>(async ({ args }) => ({
      ok: true, result: { args, sessionId: getLiziMcpSessionContext()?.sessionId },
    }));
    const provider: McpProvider = {
      name: 'cindy',
      toClaudeSdkConfig: ctx => ({
        type: 'sdk', name: 'cindy',
        instance: createCindyGhostsMcpServer({ ...deps, callGhostTool, progressiveDisclosure: ctx.agentKind === 'codex' }),
      }),
    };
    onTestFinished(shutdownCodexEnvironment);
    const config = await getCodexExtraSpawnConfig({ mcpProviders: [provider], logger: noopLogger() });
    const bridge = config.bridge!;
    const client = new Client({ name: 'mcp-context-budget-guard', version: '1.0.0' });
    onTestFinished(() => client.close());
    const url = new URL(config.buildSessionMcpConfig!('plugin-instance')['mcp_servers.cindy.url'] as string);
    await client.connect(new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { authorization: `Bearer ${bridge.token}` } },
    }));
    const { tools } = await client.listTools();
    expect(tools.map(tool => tool.name).sort()).toEqual(['call_tool', 'list_tools']);
    expect(Buffer.byteLength(JSON.stringify(tools))).toBeLessThanOrEqual(1_500);
    expect(JSON.stringify(tools)).not.toContain('plugin-15');
    const ordinary = await listServerTools(createCindyGhostsMcpServer(deps));
    expect(ordinary.map(tool => tool.name)).toContain('ghost_call');
    expect(JSON.stringify(ordinary)).toContain('plugin-15');
    const args = { ghost_id: 'google-gmail', tool: 'gmail_run', args: { command: ['drafts', 'reply'] } };
    const call = (name: string, input: Record<string, unknown>) => client.callTool({
      name, arguments: input, _meta: { threadId: 'codex-thread-1' },
    });
    bridge.registerThreadContext('codex-thread-1', {
      agentKind: 'codex', sessionInstanceId: 'plugin-instance', sessionId: 'codex-sess-1',
      workingDir: '/repo', vendorOptions: {},
    });
    // 1.29.0 不会像 1.32.2 那样把缺省 arguments 归一为 {}。
    const omitted = await client.callTool({ name: 'list_tools', _meta: { threadId: 'codex-thread-1' } });
    const explicit = await call('list_tools', {});
    expect(explicit.isError).toBeFalsy();
    expect(omitted).toEqual(explicit);
    const schema = await call('list_tools', { name: 'ghost_call' });
    expect(schema).toMatchObject({ content: [{ type: 'text', text: expect.stringContaining('ghost_id') }] });
    const result = await call('call_tool', { name: 'ghost_call', args });
    expect(result).toMatchObject({ content: [{ type: 'text', text: expect.stringContaining('codex-sess-1') }] });
    expect(callGhostTool).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ghostId: args.ghost_id, tool: args.tool, args: args.args,
    }));
    bridge.unregisterThreadContext('codex-thread-1', 'plugin-instance');
    await expect(call('call_tool', { name: 'ghost_call', args })).rejects.toThrow();
    expect(callGhostTool).toHaveBeenCalledTimes(1);
  });
});

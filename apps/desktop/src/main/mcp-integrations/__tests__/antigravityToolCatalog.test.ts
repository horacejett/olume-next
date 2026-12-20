import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import { createXdtHelperMcpServer } from '@cindy/mcps';
import { antigravityServerBudget, projectAntigravityCatalog } from '../antigravityToolCatalog.js';

async function helperTools(): Promise<Tool[]> {
  const server = createXdtHelperMcpServer({
    askUserQuestionAsync: () => 'question-1',
  }, {
    agentKind: 'pi', workingDir: '',
    getSessionContext: () => ({
      agentKind: 'pi', workingDir: '/repo', sessionId: 'task-1', sessionInstanceId: 'instance-1',
      mcpCallerKind: 'root', mcpCallerAttested: true,
    }),
  });
  const client = new Client({ name: 'antigravity-catalog-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const tools = (await client.listTools()).tools as Tool[];
  await client.close();
  await server.close();
  return tools;
}

describe('Antigravity catalog projection', () => {
  const crowdedServers = ['cindy', 'cindy_orca', 'cindy_helper', 'orca_worker_bridge',
    ...Array.from({ length: 18 }, (_, index) => `extra_${index}`)];

  // OLUME 的当前帮助服务还未注册问题管理工具。补足长列表来复验相同的声明预算。
  const crowdedTools = async () => [...await helperTools(), ...Array.from({ length: 8 }, (_, index): Tool => ({
      name: `extra_helper_${index}`,
      description: 'An extra helper available through the full catalog.',
      inputSchema: { type: 'object', properties: { input: { type: 'string' } } },
    }))];

  it('always declares the async question entry, with the rest reachable through run_tool', async () => {
    const tools = await crowdedTools();
    const budget = antigravityServerBudget('cindy_helper', crowdedServers);
    expect(budget).toBeLessThan(1000);

    const projection = projectAntigravityCatalog('cindy_helper', tools, budget);
    const declared = projection.tools.map(tool => tool.name);
    expect(declared).toContain('ask_user_question_async');
    expect(projection.hidden).not.toContain('ask_user_question_async');
    expect(declared).toEqual(expect.arrayContaining(['list_tools', 'describe_tool', 'run_tool']));
    const own = declared.filter(name => name !== 'describe_tool' && name !== 'run_tool');
    expect([...own, ...projection.hidden].sort()).toEqual(tools.map(tool => tool.name).sort());
    expect(projection.hidden).toContain('extra_helper_0');
  });

  it('keeps the helper gateway pair and asynchronous questions together without exceeding the share', async () => {
    const tools = await crowdedTools();
    const budget = antigravityServerBudget('cindy_helper', crowdedServers);
    const bytes = (entries: Tool[]) => entries.reduce((total, tool) => total + Buffer.byteLength(JSON.stringify({
      name: tool.name, description: tool.description, parameters: tool.inputSchema,
    })), 0);
    const names = ['list_tools', 'call_tool', 'ask_user_question_async', 'describe_tool', 'run_tool'];
    const reference = projectAntigravityCatalog('cindy_helper', tools, 1100).tools;
    const minimum = bytes(reference.map(tool => ({ ...tool, description: undefined })));
    for (const limit of [budget, minimum, minimum + 1, 1000]) {
      const projection = projectAntigravityCatalog('cindy_helper', tools, limit);
      expect(bytes(projection.tools)).toBeLessThanOrEqual(limit);
      expect(projection.tools.map(tool => tool.name).sort()).toEqual([...names].sort());
      for (const tool of projection.tools) {
        expect(tool.inputSchema).toEqual(reference.find(entry => entry.name === tool.name)?.inputSchema);
      }
    }
    const fallback = projectAntigravityCatalog('cindy_helper', tools, minimum - 1);
    expect(bytes(fallback.tools)).toBeLessThan(minimum);
    expect(fallback.tools.map(tool => tool.name)).toEqual(expect.arrayContaining([
      'ask_user_question_async', 'describe_tool', 'run_tool',
    ]));
    expect(fallback.hidden).toEqual(expect.arrayContaining(['list_tools', 'call_tool']));
  });

  it('does not exceed a share smaller than the fallback declarations', async () => {
    const tools = await helperTools();
    const projection = projectAntigravityCatalog('cindy_helper', tools, 64);
    expect(projection.tools).toEqual([]);
    expect(projection.hidden).toEqual(tools.map(tool => tool.name));
  });

  it('declares every helper entry when the share is large enough', async () => {
    const tools = await helperTools();
    const projection = projectAntigravityCatalog('cindy_helper', tools, 4096);
    expect(projection.tools.map(tool => tool.name)).toEqual(expect.arrayContaining([
      'list_tools', 'call_tool', 'ask_user_question_async',
    ]));
  });
});

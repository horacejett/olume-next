import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it, vi } from 'vitest';
import { createXdtHelperMcpServer, type XdtHelperMcpDeps } from '../lizi_xdtHelperMcpServer.js';

async function withClient(deps: XdtHelperMcpDeps, run: (client: Client) => Promise<void>) {
  const server = createXdtHelperMcpServer(deps, {
    agentKind: 'pi', workingDir: '/task', sessionId: 'session', sessionInstanceId: 'instance',
  });
  const client = new Client({ name: 'wecom-pdf-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    await run(client);
  } finally {
    await client.close();
    await server.close();
  }
}

describe('WeCom PDF helper', () => {
  it('only advertises the tool in a current WeCom turn, rejects a supplied destination, and forwards the validated PDF', async () => {
    const send = vi.fn(async () => ({ ok: true, messageId: 'receipt' }));
    let current = false;
    await withClient({ captureWecomPdf: () => current ? send : undefined }, async (client) => {
      const list = () => client.callTool({ name: 'list_tools', arguments: { category: 'control' } });
      const call = (args: Record<string, unknown>) => client.callTool({
        name: 'call_tool', arguments: { name: 'send_wecom_pdf', args },
      });
      expect(JSON.stringify(await list())).not.toContain('send_wecom_pdf');
      expect(JSON.stringify(await call({ path: 'report.pdf' }))).toContain('CAPABILITY_NOT_AVAILABLE');
      current = true;
      expect(JSON.stringify(await list())).toContain('send_wecom_pdf');
      expect(JSON.stringify(await call({ path: 'report.pdf', chat_id: 'another-chat' }))).toContain('INVALID_ARGS');
      expect(send).not.toHaveBeenCalled();
      expect(JSON.stringify(await call({ path: 'report.pdf', display_name: '报告' }))).toContain('receipt');
      expect(send).toHaveBeenCalledExactlyOnceWith({ path: 'report.pdf', display_name: '报告' });
    });
  });

  it('keeps the original turn bound while the shared authorization check runs', async () => {
    let current = 'original';
    const replacementSend = vi.fn(async () => ({ ok: true, messageId: 'replacement' }));
    const originalSend = vi.fn(async () => current === 'original'
      ? { ok: true, messageId: 'original' }
      : { ok: false, reason: 'SCOPE_EXPIRED' });
    await withClient({
      captureWecomPdf: () => current === 'original' ? originalSend : replacementSend,
      authorizeCall: async () => {
        current = 'replacement';
        return { ok: true };
      },
    }, async (client) => {
      const result = await client.callTool({
        name: 'call_tool', arguments: { name: 'send_wecom_pdf', args: { path: 'report.pdf' } },
      });
      expect(JSON.stringify(result)).toContain('SCOPE_EXPIRED');
      expect(replacementSend).not.toHaveBeenCalled();
    });
  });
});

import { McpServersSection } from '../../../src/renderer/components/settings/McpServersSection';
import { setDataOwnerGeneration } from '../../../src/renderer/contexts/dataOwnerGeneration';
import type { CustomMcpInitializeIssue, CustomMcpListEntry } from '../../../src/shared/customMcp';
import { ctx, mountPage } from '../../ui-page/harness';

const examples: Array<[string, CustomMcpInitializeIssue]> = [
  ['Design', { category: 'oauth', httpStatus: 401 }],
  ['Research', { category: 'unauthorized', httpStatus: 401 }],
  ['Support', { category: 'server', httpStatus: 503 }],
  ['Notes', { category: 'network' }],
];

let recovered = false;
let switched = false;
let reads = 0;
setDataOwnerGeneration('synthetic-a', 1);
window.addEventListener('fixture-switch', () => {
  switched = true;
  setDataOwnerGeneration('synthetic-b', 2);
});

function server(name: string, issue?: CustomMcpInitializeIssue): CustomMcpListEntry {
  const id = name.toLowerCase();
  return {
    id,
    name,
    url: `https://SECRET@example.invalid/${id}?access=SECRET#SECRET`,
    transport: id === 'notes' ? 'sse' : 'http',
    headers: { 'X-Example': 'SECRET' },
    initializeIssue: issue,
  };
}

void mountPage({
  host: {
    maker: {
      listCustomMcpServers: async () => {
        if (ctx.case === 'mcp-retry' && ++reads === 1) throw new Error('SECRET');
        if (switched) return { servers: [server('Archive')] };
        return { servers: examples.map(([name, issue]) => server(name, recovered ? undefined : issue)) };
      },
      onMcpChanged: (callback: () => void) => {
        const recover = () => {
          recovered = true;
          callback();
        };
        window.addEventListener('fixture-recover', recover);
        return () => window.removeEventListener('fixture-recover', recover);
      },
    },
  },
  render: () => (
    <main className="h-screen overflow-y-auto bg-content-area p-4">
      <McpServersSection />
    </main>
  ),
});

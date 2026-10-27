import { mountPage, ctx } from '../../ui-page/harness';
import { LegacyOlumeImportSettings } from '../../../src/renderer/components/settings/LegacyOlumeImportSettings';
import { LegacyOlumeImportSection } from '../../../src/renderer/components/settings/LegacyOlumeImportSection';
import type {
  LegacyImportPreview,
  LegacyImportReceipt,
  LegacyImportReply,
  LegacyOlumeImportApi,
} from '../../../src/shared/legacyOlumeImport';

const preview: LegacyImportPreview = {
  report: {
    formatVersion: 1,
    mode: 'dry-run',
    importImplemented: false,
    recognized: true,
    inventoryComplete: true,
    reasons: [],
    sources: [],
    items: [
      {
        key: 'chat:1',
        category: 'chat',
        status: 'needs-conversion',
        reasons: ['HISTORY_CONVERSION_REQUIRED'],
        dependencies: [],
      },
      {
        key: 'chat:2',
        category: 'chat',
        status: 'needs-conversion',
        reasons: ['PARTIAL_HISTORY'],
        dependencies: [],
      },
    ],
    totals: {
      importable: 0,
      'needs-conversion': 2,
      'needs-authorization': 0,
      missing: 0,
      unsupported: 0,
      corrupt: 0,
      blocked: 0,
    },
    bytesRead: 24576,
  },
  chats: [
    {
      key: 'chat:1',
      title: '项目讨论 · 合成历史',
      createdAt: 1790413200000,
      messages: 24,
      attachments: 3,
      eligible: true,
      reasons: [],
    },
    { key: 'chat:2', messages: 0, attachments: 0, eligible: false, reasons: ['PARTIAL_HISTORY'] },
  ],
};
const receipt: LegacyImportReceipt = {
  id: 'legacy-olume-' + 'a'.repeat(32),
  state: 'committed',
  messages: 24,
  attachments: 3,
};
let finishScan: ((reply: LegacyImportReply) => void) | undefined;
const api: LegacyOlumeImportApi = {
  request: async (input) => {
    ctx.data.lastAction = input.action;
    switch (input.action) {
      case 'list':
        return { ok: true, receipts: [] };
      case 'choose':
        return { ok: true, token: 'fixture-token' };
      case 'scan':
        if (ctx.case === 'cancel')
          return new Promise((resolve) => {
            finishScan = resolve;
          });
        return { ok: true, preview };
      case 'import':
        return ctx.case === 'source-changed'
          ? { ok: false, code: 'SOURCE_CHANGED' }
          : { ok: true, receipts: [receipt] };
      case 'undo':
        return { ok: true, receipts: [{ ...receipt, state: 'undone' }] };
      case 'cancel':
        finishScan?.({ ok: false, code: 'CANCELLED' });
        return { ok: true };
      case 'export':
        ctx.data.exported = true;
        return { ok: true };
    }
  },
};
void mountPage({
  route: '/settings',
  host: {
    legacyOlumeImport: api,
    localDb: {
      sessionImport: {
        scan: async () => ({
          sources: { codexHomes: [], claudeRoots: [] },
          candidates: [],
          rejected: { codex: 0, claude: 0, existing: 0 },
          currentProjectDirs: [],
        }),
      },
    },
  },
  render: () =>
    ctx.case === 'settings-entry' ? (
      <main className="mx-auto h-screen max-w-[760px] p-5">
        <LegacyOlumeImportSettings />
      </main>
    ) : (
      <main className="mx-auto max-w-[760px] p-5">
        <LegacyOlumeImportSection
          api={api}
          onOpen={(id) => {
            ctx.data.opened = id;
          }}
        />
      </main>
    ),
});

import { AgentHistoryView } from './agent-history-view';
import { refreshLocalCatalogSnapshot } from '../../../src/renderer/lib/localCatalogSnapshot';
import type { LegacyScheduleDraft } from '../../../src/shared/legacyOlumeSchedules';
import { mountPage, ctx, subscription } from '../../ui-page/harness';
import { LegacyOlumeImportSettings } from '../../../src/renderer/components/settings/LegacyOlumeImportSettings';
import { LegacyOlumeImportSection } from '../../../src/renderer/components/settings/LegacyOlumeImportSection';
import type {
  LegacyImportPreview,
  LegacyProviderDraft,
  LegacyImportReceipt,
  LegacyImportReply,
  LegacyOlumeImportApi,
} from '../../../src/shared/legacyOlumeImport';

const preview: LegacyImportPreview = {
  agents: [],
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
  providers: [],
  schedules: [],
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
const provider: LegacyProviderDraft = {
  id: 'legacy-provider-' + 'b'.repeat(32),
  revision: 'fixture',
  state: 'draft',
  candidate: {
    key: 'provider:1',
    name: '本地研发 · Local models',
    protocol: 'openai-chat',
    baseUrl: 'http://127.0.0.1:8910/v1',
    eligible: true,
    reasons: [],
    omitted: ['credentials', 'activation', 'modelMetadata'],
    models: [{ id: 'fixture-model', name: 'Synthetic Model', wasEnabled: true }],
    config: {
      id: 'legacy-fixture',
      name: '本地研发 · Local models',
      runtimes: {
        pi: {
          baseUrl: 'http://127.0.0.1:8910/v1',
          wireProtocol: 'openai-chat',
          models: [{ id: 'fixture-model', name: 'Synthetic Model', defaultEnabled: false }],
        },
      },
    },
  },
};
const schedule: LegacyScheduleDraft = {
  id: 'legacy-schedule-' + 'c'.repeat(32),
  revision: 'fixture',
  state: 'draft',
  candidate: {
    key: 'automation:1',
    name: '每月财务核对 · Monthly review',
    prompt: 'Synthetic prompt — read only',
    eligible: true,
    reasons: [],
    rule: {
      kind: 'monthly',
      timeOfDay: '09:00',
      dayOfMonth: 31,
      runCount: 3,
      sessionMode: 'reuse',
      wasActive: true,
    },
  },
  review: { timezone: 'UTC', reasons: [], timing: { cronExpr: '0 9 31 * *' } },
};
if (ctx.case.startsWith('legacy-schedule')) {
  preview.chats = [];
  preview.schedules = [
    schedule.candidate,
    {
      key: 'automation:2',
      name: '工作日巡检 · Weekday check',
      eligible: true,
      reasons: ['window', 'runLimit', 'dailySession'],
      rule: {
        kind: 'interval',
        intervalMinutes: 30,
        activeWindowStart: '09:00',
        activeWindowEnd: '18:00',
        activeWeekdays: [1, 2, 3, 4, 5],
        runCount: 4,
        maxRuns: 10,
        sessionMode: 'daily',
        wasActive: false,
      },
    },
  ];
}
if (ctx.case.startsWith('legacy-provider')) {
  preview.chats = [];
  preview.providers = [
    provider.candidate,
    {
      key: 'provider:2',
      name: '团队 OAuth · Team account',
      models: [],
      eligible: false,
      reasons: ['oauth'],
      omitted: ['credentials', 'activation'],
    },
  ];
}
if (ctx.case.startsWith('legacy-agent')) {
  preview.chats = [];
  preview.agents = [
    {
      key: 'agent:1',
      title: 'Agent archive',
      eligible: true,
      messages: 5,
      attachments: 0,
      tools: 1,
      thinking: 1,
      events: 1,
      reasons: ['AGENT_TIMELINE_NORMALIZED', 'EXTERNAL_PATH_NOT_READ'],
      issues: [],
    },
    {
      key: 'agent:2',
      title: 'Partial archive',
      eligible: false,
      messages: 0,
      attachments: 0,
      tools: 0,
      thinking: 0,
      events: 0,
      reasons: ['TRUNCATED_HISTORY'],
      issues: [{ line: 4, reason: 'TRUNCATED_HISTORY' }],
    },
  ];
}
let finishScan: ((reply: LegacyImportReply) => void) | undefined;
let rebuiltDraft: LegacyScheduleDraft | undefined;
let finishRebuild: (() => void) | undefined;
subscription('fixture.finishRebuild')(() => finishRebuild?.());
const api: LegacyOlumeImportApi = {
  request: async (input) => {
    ctx.data.lastAction = input.action;
    switch (input.action) {
      case 'list-schedules':
        return { ok: true, scheduleDrafts: rebuiltDraft ? [rebuiltDraft] : [] };
      case 'rebuild-schedule':
        ctx.data.rebuildCalls = Number(ctx.data.rebuildCalls ?? 0) + 1;
        ctx.data.rebuildInput = input.input;
        await new Promise<void>((resolve) => { finishRebuild = resolve; });
        rebuiltDraft = { ...schedule, revision: 'rebuilt', rebuild: { scheduleId: 'new-paused', state: 'created' } };
        return { ok: true, scheduleDrafts: [rebuiltDraft] };
      case 'recover-schedule':
        return { ok: true, scheduleDrafts: rebuiltDraft ? [rebuiltDraft] : [] };
      case 'undo-rebuilt-schedule':
        rebuiltDraft = { ...schedule, revision: 'undone', rebuild: { scheduleId: 'new-paused', state: 'undone' } };
        return { ok: true, scheduleDrafts: [rebuiltDraft] };
      case 'import-schedule':
        return {
          ok: true,
          scheduleDrafts: [
            { ...schedule, review: { ...schedule.review, timezone: input.timezone } },
          ],
        };
      case 'open-schedule':
        return { ok: true, scheduleDrafts: [schedule] };
      case 'undo-schedule':
        return { ok: true, scheduleDrafts: [{ ...schedule, state: 'undone' }] };
      case 'rename-schedule':
        return {
          ok: true,
          scheduleDrafts: [
            {
              ...schedule,
              state: 'modified',
              candidate: { ...schedule.candidate, name: input.name },
            },
          ],
        };
      case 'list-providers':
        return { ok: true, providerDrafts: [] };
      case 'import-provider':
        return { ok: true, providerDrafts: [provider] };
      case 'open-provider':
        return { ok: true, providerConfig: provider.candidate.config };
      case 'rename-provider':
        return {
          ok: true,
          providerDrafts: [
            {
              ...provider,
              state: 'modified',
              candidate: { ...provider.candidate, name: input.name },
            },
          ],
        };
      case 'undo-provider':
        return { ok: true, providerDrafts: [{ ...provider, state: 'undone' }] };
      case 'list':
        return { ok: true, receipts: [] };
      case 'choose-default':
        ctx.data.sourceAction = input.action;
        if (ctx.case === 'missing-default-source') return { ok: false, code: 'DEFAULT_SOURCE_MISSING' };
        return { ok: true, token: 'fixture-token' };
      case 'choose':
        ctx.data.sourceAction = input.action;
        return { ok: true, token: 'fixture-token' };
      case 'scan':
        if (ctx.case === 'cancel')
          return new Promise((resolve) => {
            finishScan = resolve;
          });
        return { ok: true, preview };
      case 'import-agent':
        return { ok: true, receipts: [{ ...receipt, kind: 'agent', messages: 5, attachments: 0 }] };
      case 'import':
        return ctx.case === 'source-changed'
          ? { ok: false, code: 'SOURCE_CHANGED' }
          : { ok: true, receipts: [receipt] };
      case 'undo':
        return {
          ok: true,
          receipts: [
            {
              ...receipt,
              state: 'undone',
              ...(ctx.case.startsWith('legacy-agent')
                ? { kind: 'agent', messages: 5, attachments: 0 }
                : {}),
            },
          ],
        };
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
    onSelectionContextMenuAddToChat: subscription('onSelectionContextMenuAddToChat'),
    maker: {
      listProviders: async () => ({ dataOwnerId: null, ownerGeneration: 0, providerOrder: ['synthetic'], providers: [{
        id: 'synthetic', name: 'Synthetic provider', source: 'user', connected: true,
        agents: ['claude-code'], auth: { method: 'none' },
        routing: { 'claude-code': { upstream: 'https://example.invalid', authStrategy: 'none' } },
        models: { 'claude-code': [{ id: 'synthetic-model', name: 'Synthetic Model', contextWindow: 200000, efforts: [], defaultEnabled: true }] },
      }] }),
      listAvailableAgents: async () => ['claude-code'],
      onAgentsChanged: subscription('maker.onAgentsChanged'),
      syncModelVisibility: async () => {},
      requestProviderModelsAutoRefresh: async () => ({ status: 'completed' }),
      listProviderPresets: async () => ({ presets: [] }),
      getCapabilities: async () => ({
        availableModels: [{ id: 'synthetic-model', displayName: 'Synthetic Model', contextWindow: 200000, efforts: [] }],
        hasFastMode: false,
        effortLevels: [],
        permissionModes: [],
        fork: { supported: false },
        rewind: { supported: false },
      }),
    },
    feishuBot: {
      getState: async () => ({ status: 'idle', hasSecret: false, ownerOpenId: null, lifecycleAnnouncement: false }),
      onStatusChange: subscription('feishuBot.onStatusChange'),
      onRegistrationStatus: subscription('feishuBot.onRegistrationStatus'),
    },
    wecomGroupNotification: { getState: async () => ({ configured: false, enabled: false }) },
    ghosts: { listSync: () => ({ ghosts: [] }), onChanged: subscription('ghosts.onChanged') },
    legacyOlumeImport: api,
    localDb: {
      recentWorkdirs: { list: async () => [], onChanged: subscription('recentWorkdirs.onChanged') },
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
    ctx.case.startsWith('legacy-agent') ? (
      <main className="mx-auto max-w-[760px] p-5">
        <AgentHistoryView api={api} />
      </main>
    ) : ctx.case === 'settings-entry' ? (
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
}).then(async () => {
  if (ctx.case.startsWith('legacy-schedule-rebuild')) await refreshLocalCatalogSnapshot();
});

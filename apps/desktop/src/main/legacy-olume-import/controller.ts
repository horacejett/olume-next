import { importScheduleDraft, listScheduleDrafts, changeScheduleDraft } from './schedule-drafts.js';
import { importProviderDraft, listProviderDrafts, changeProviderDraft } from './provider-drafts.js';
import { randomUUID } from 'node:crypto';
import type { LegacyImportReply, LegacyImportRequest } from '../../shared/legacyOlumeImport.js';
import { isConnectorSourceId } from '../../shared/connectorTaskSources.js';
import { record, ReadFailure, safeReason } from './reader.js';
import { prepareSource, type SourcePlan } from './plan.js';
import { ImportFailure } from './errors.js';
import {
  continueHistory,
  importHistory,
  listImports,
  undoImport,
  type HistoryConnectorSelection,
  type ImportScope,
} from './jobs.js';
import type { BotModelRoute } from '../../shared/botModelChain.js';
import {
  rebuildSchedule,
  changeRebuiltSchedule,
  type ScheduleRebuildHost,
} from './schedule-rebuild.js';

export interface LegacyImportHost {
  capture(): ImportScope;
  schedules?(scope: ImportScope): Promise<ScheduleRebuildHost>;
  historyContinuationModel?(scope: ImportScope): Promise<BotModelRoute | undefined>;
  historyContinuationConnectors?(scope: ImportScope): Promise<Omit<HistoryConnectorSelection, 'choice'>>;
  choose(sender: number, action: 'choose' | 'choose-default'): Promise<string | undefined>;
  export(
    sender: number,
    sourceRoot: string,
    report: string,
    check: () => Promise<void>,
  ): Promise<void>;
}
interface Selection {
  token: string;
  root: string;
  scope: ImportScope;
  expires: number;
  controller: AbortController;
  plan?: SourcePlan;
  busy: boolean;
}
function request(value: unknown): LegacyImportRequest {
  if (!record(value) || typeof value.action !== 'string')
    throw new ImportFailure('INVALID_REQUEST');
  if (value.action === 'continue-history') {
    if (
      Object.keys(value).some((key) => !['action', 'id', 'connectorSource'].includes(key)) ||
      typeof value.id !== 'string' || !value.id || value.id.length > 128 ||
      (value.connectorSource !== undefined && value.connectorSource !== null &&
        !isConnectorSourceId(value.connectorSource))
    ) throw new ImportFailure('INVALID_REQUEST');
    return value as unknown as LegacyImportRequest;
  }
  if (value.action === 'rebuild-schedule') {
    if (
      Object.keys(value).some(
        (key) => !['action', 'id', 'revision', 'input', 'reviewed'].includes(key),
      ) ||
      typeof value.id !== 'string' ||
      value.id.length > 128 ||
      !value.id ||
      typeof value.revision !== 'string' ||
      value.revision.length > 128 ||
      !value.revision ||
      value.reviewed !== true ||
      !record(value.input)
    )
      throw new ImportFailure('INVALID_REQUEST');
    return value as unknown as LegacyImportRequest;
  }
  const fields: Record<string, string[]> = {
    'list-schedules': [],
    'recover-schedule': ['id', 'revision'],
    'undo-rebuilt-schedule': ['id', 'revision'],
    'import-schedule': ['token', 'key', 'timezone'],
    'open-schedule': ['id', 'revision'],
    'undo-schedule': ['id', 'revision'],
    'rename-schedule': ['id', 'revision', 'name'],
    'list-providers': [],
    'import-provider': ['token', 'key'],
    'open-provider': ['id', 'revision'],
    'undo-provider': ['id', 'revision'],
    'rename-provider': ['id', 'revision', 'name'],
    choose: [],
    'choose-default': [],
    scan: ['token'],
    cancel: ['token'],
    export: ['token'],
    import: ['token', 'key'],
    'import-agent': ['token', 'key'],
    list: [],
    undo: ['id'],
  };
  const keys = fields[value.action];
  if (
    !keys ||
    Object.keys(value).some((key) => key !== 'action' && !keys.includes(key)) ||
    keys.some(
      (key) => typeof value[key] !== 'string' || String(value[key]).length > 128 || !value[key],
    )
  )
    throw new ImportFailure('INVALID_REQUEST');
  return value as unknown as LegacyImportRequest;
}

/** Electron adapter 和 BDD 共用同一业务入口。sender 必须由真实 IPC event 提供。 */
export class LegacyImportController {
  private selections = new Map<number, Selection>();
  constructor(private readonly host: LegacyImportHost) {}
  release(sender: number): void {
    this.selections.get(sender)?.controller.abort();
    this.selections.delete(sender);
  }
  reset(): void {
    for (const sender of this.selections.keys()) this.release(sender);
  }
  private selection(sender: number, token: string): Selection {
    const value = this.selections.get(sender);
    if (!value || value.token !== token || Date.now() > value.expires)
      throw new ImportFailure('PREVIEW_EXPIRED');
    value.scope.assertCurrent();
    value.scope.assertSourceIsolated(value.root);
    return value;
  }
  async handle(sender: number, input: unknown): Promise<LegacyImportReply> {
    try {
      const message = request(input);
      if (message.action === 'continue-history') {
        const scope = this.host.capture();
        const connectors = await this.host.historyContinuationConnectors?.(scope);
        scope.assertCurrent();
        const result = await continueHistory(scope, message.id, () => this.host.historyContinuationModel?.(scope),
          connectors ? { ...connectors, choice: message.connectorSource } : undefined);
        return 'sources' in result ? { ok: true, connectorReview: result } : { ok: true, continuation: result };
      }
      if (
        message.action === 'rebuild-schedule' ||
        message.action === 'recover-schedule' ||
        message.action === 'undo-rebuilt-schedule'
      ) {
        const scope = this.host.capture();
        if (!this.host.schedules) throw new ImportFailure('TARGET_UNAVAILABLE');
        const schedules = await this.host.schedules(scope);
        scope.assertCurrent();
        const draft =
          message.action === 'rebuild-schedule'
            ? await rebuildSchedule(scope, schedules, message.id, message.revision, message.input)
            : await changeRebuiltSchedule(
                scope,
                schedules,
                message.id,
                message.revision,
                message.action,
              );
        scope.assertCurrent();
        return { ok: true, scheduleDrafts: [draft] };
      }
      if (message.action === 'choose' || message.action === 'choose-default') {
        if (this.selections.get(sender)?.busy) throw new ImportFailure('BUSY');
        const scope = this.host.capture();
        const root = await this.host.choose(sender, message.action);
        scope.assertCurrent();
        if (!root) return { ok: true };
        try {
          scope.assertSourceIsolated(root);
        } catch (error) {
          if (message.action === 'choose-default' && safeReason(error) === 'MISSING_FILE') {
            throw new ImportFailure('DEFAULT_SOURCE_MISSING');
          }
          throw error;
        }
        this.release(sender);
        const token = randomUUID();
        this.selections.set(sender, {
          token,
          root,
          scope,
          expires: Date.now() + 30 * 60_000,
          controller: new AbortController(),
          busy: false,
        });
        return { ok: true, token };
      }
      if (message.action === 'list-schedules') {
        const scope = this.host.capture();
        const scheduleDrafts = await listScheduleDrafts(scope);
        scope.assertCurrent();
        return { ok: true, scheduleDrafts };
      }
      if (
        message.action === 'open-schedule' ||
        message.action === 'undo-schedule' ||
        message.action === 'rename-schedule'
      ) {
        const scope = this.host.capture();
        const draft = await changeScheduleDraft(
          scope,
          message.id,
          message.revision,
          message.action,
          message.action === 'rename-schedule' ? message.name : undefined,
        );
        scope.assertCurrent();
        return { ok: true, scheduleDrafts: [draft] };
      }
      if (message.action === 'list-providers') {
        const scope = this.host.capture();
        const providerDrafts = await listProviderDrafts(scope);
        scope.assertCurrent();
        return { ok: true, providerDrafts };
      }
      if (
        message.action === 'open-provider' ||
        message.action === 'undo-provider' ||
        message.action === 'rename-provider'
      ) {
        const scope = this.host.capture();
        const draft = await changeProviderDraft(
          scope,
          message.id,
          message.revision,
          message.action,
          message.action === 'rename-provider' ? message.name : undefined,
        );
        scope.assertCurrent();
        return {
          ok: true,
          providerDrafts: [draft],
          ...(message.action === 'open-provider' ? { providerConfig: draft.candidate.config } : {}),
        };
      }
      if (message.action === 'list')
        return { ok: true, receipts: await listImports(this.host.capture()) };
      if (message.action === 'undo')
        return { ok: true, receipts: [await undoImport(this.host.capture(), message.id)] };
      const selected = this.selection(sender, message.token);
      if (message.action === 'cancel') {
        selected.controller.abort();
        selected.plan = undefined;
        return { ok: true };
      }
      if (selected.busy) throw new ImportFailure('BUSY');
      selected.busy = true;
      try {
        if (message.action === 'scan') {
          selected.controller = new AbortController();
          selected.plan = undefined;
          const plan = await prepareSource(selected.root, selected.controller.signal);
          selected.scope.assertCurrent();
          if (selected.controller.signal.aborted) throw new ReadFailure('CANCELLED');
          selected.plan = plan;
          return { ok: true, preview: plan.preview };
        }
        if (!selected.plan) throw new ImportFailure('PREVIEW_EXPIRED');
        if (message.action === 'export') {
          const sourcePlan = selected.plan;
          await this.host.export(
            sender,
            selected.root,
            JSON.stringify(
              {
                report: sourcePlan.preview.report,
                schedules: sourcePlan.preview.schedules.map((item) => ({
                  key: item.key,
                  eligible: item.eligible,
                  reasons: item.reasons,
                  kind: item.rule?.kind,
                })),
                providers: sourcePlan.preview.providers.map((item) => ({
                  key: item.key,
                  eligible: item.eligible,
                  reasons: item.reasons,
                  omitted: item.omitted,
                  models: item.models.length,
                })),
                agents: sourcePlan.preview.agents.map(
                  ({
                    key,
                    messages,
                    attachments,
                    tools,
                    thinking,
                    events,
                    eligible,
                    reasons,
                    issues,
                  }) => ({
                    key,
                    messages,
                    attachments,
                    tools,
                    thinking,
                    events,
                    eligible,
                    reasons,
                    issues,
                  }),
                ),
                chats: sourcePlan.preview.chats.map((item) => ({
                  key: item.key,
                  messages: item.messages,
                  attachments: item.attachments,
                  eligible: item.eligible,
                  reasons: item.reasons,
                })),
              },
              null,
              2,
            ),
            async () => {
              selected.scope.assertCurrent();
              await sourcePlan.reader.verify();
              selected.scope.assertCurrent();
            },
          );
          selected.scope.assertCurrent();
          return { ok: true };
        }
        if (message.action === 'import-schedule') {
          const previous = selected.plan.schedules.get(message.key);
          if (!previous) throw new ImportFailure('INVALID_REQUEST');
          const current = await prepareSource(selected.root, selected.controller.signal);
          selected.scope.assertCurrent();
          const plan = current.schedules.get(message.key);
          if (!plan || plan.identity !== previous.identity || plan.digest !== previous.digest)
            throw new ImportFailure('SOURCE_CHANGED');
          const verify = async () => {
            selected.scope.assertCurrent();
            await current.reader.verify();
            selected.scope.assertCurrent();
            current.reader.check();
          };
          const draft = await importScheduleDraft(selected.scope, plan, message.timezone, verify);
          selected.scope.assertCurrent();
          return { ok: true, scheduleDrafts: [draft] };
        }
        if (message.action === 'import-provider') {
          const previous = selected.plan.providers.get(message.key);
          if (!previous) throw new ImportFailure('INVALID_REQUEST');
          const current = await prepareSource(selected.root, selected.controller.signal);
          selected.scope.assertCurrent();
          const plan = current.providers.get(message.key);
          if (!plan || plan.identity !== previous.identity || plan.digest !== previous.digest)
            throw new ImportFailure('SOURCE_CHANGED');
          const verify = async () => {
            selected.scope.assertCurrent();
            await current.reader.verify();
            selected.scope.assertCurrent();
            current.reader.check();
          };
          const draft = await importProviderDraft(selected.scope, plan, verify);
          selected.scope.assertCurrent();
          return { ok: true, providerDrafts: [draft] };
        }
        const kind = message.action === 'import-agent' ? 'agents' : 'chats';
        const previous = selected.plan[kind].get(message.key);
        if (!previous) throw new ImportFailure('INVALID_REQUEST');
        // 重新读来源和附件字节，扫描结果不能作为稍后写入的充分依据。
        const current = await prepareSource(selected.root, selected.controller.signal);
        selected.scope.assertCurrent();
        const plan = current[kind].get(message.key);
        if (!plan || plan.identity !== previous.identity || plan.digest !== previous.digest)
          throw new ImportFailure('SOURCE_CHANGED');
        const check = () => {
          selected.scope.assertCurrent();
          current.reader.check();
        };
        const receipt = await importHistory(selected.scope, plan, check, async () => {
          await check();
          await current.reader.verify();
          await check();
        });
        return { ok: true, receipts: [receipt] };
      } finally {
        selected.busy = false;
      }
    } catch (error) {
      return {
        ok: false,
        code:
          error instanceof ImportFailure
            ? error.code
            : error instanceof ReadFailure
              ? error.reason
              : 'IMPORT_FAILED',
      };
    }
  }
}

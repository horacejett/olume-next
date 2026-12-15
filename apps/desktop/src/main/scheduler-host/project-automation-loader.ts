import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

import { and, eq, isNotNull } from 'drizzle-orm';

import type {
  CreateScheduleInput,
  Logger,
  Schedule,
  ScheduleNotifyConfig,
  Scheduler,
  UpdateScheduleInput,
} from '@cindy/maker-scheduler';

import { projectAutomationConsents, schedules, sessions } from '../localDb/schema';
import { projectAutomationConsentToRow } from '../localDb/mapper';
import { PROJECT_AUTOMATION_REL_SEGMENTS } from '../../shared/projectAutomationPaths';
import { migrateLegacyXdmakerDir } from '../utils/legacyXdmakerMigration';
import type { DrizzleScheduleStorage, SchedulerDrizzleDb } from './storage';

/**
 * ProjectAutomationLoader reads .cindy/automations/schedules.json and syncs it
 * into the scheduler DB.
 *
 * Project schedules are mandatory project-lead configuration, similar to lint
 * rules. Users cannot reject them; opt-out is deleting the file or pausing a
 * single schedule. The project_automation_consents table now only records the
 * last successfully reconciled hash so renderer toasts can be deduped. The old
 * consent meaning is deprecated.
 */
const AUTOMATIONS_REL_PATH = path.join(...PROJECT_AUTOMATION_REL_SEGMENTS);
const CACHE_TTL_MS = 5_000;
const PROJECT_SCHEDULE_ID_RE = /^[a-z0-9][a-z0-9-]*$/;

export interface ProjectAutomationsFile {
  version: 1;
  schedules: ProjectScheduleConfig[];
}

export interface ProjectScheduleConfig {
  id: string;
  name: string;
  prompt: string;
  cronExpr: string;
  timezone?: string;
  recurring?: boolean;
  manual?: boolean;
  intervalMs?: number;
  agentKind?: 'claude-code' | 'codex' | 'pi';
  /** 显式模型选择的 Harness；省略时保留旧配置的跟随绑定任务语义。 */
  modelAgentKind?: 'claude-code' | 'codex' | 'pi';
  model?: string;
  /** 可选：显式来源(供应商)id。省略 → 走原生默认来源（与旧配置字节级一致）。详见 Schedule.providerId。 */
  providerId?: string;
  /** Agent 运行位置，相对项目自动化所在电脑；省略 = 本机。 */
  agentDeviceId?: string;
  effort?: string;
  /** Codex Fast 模式开关，仅 Codex 有意义。详见 Schedule.fastMode。 */
  fastMode?: boolean | 'ultrafast';
  useWorktree?: boolean;
  persistentSession?: boolean;
  silentWhenIdle?: boolean;
  /**
   * 前置检查脚本(Pre-run Hook)。省略 = 未启用;reconcile 恒带 key,配置文件里
   * 删掉即清空 DB 里的 hook。与 renderer projectAutomationConfig.ts 同形。
   */
  preRunHook?: { command: string; timeoutMs?: number };
  notify?: { desktop?: boolean; feishu?: boolean; wecomGroup?: boolean };
}

export interface ReconcileResult {
  workingDir: string;
  inserted: number;
  updated: number;
  deleted: number;
  skipped: 'no-file' | 'parse-error' | 'migration-incomplete' | null;
}

export type ProjectAutomationEvent = {
  type: 'reconciled';
  workingDir: string;
  inserted: number;
  updated: number;
  deleted: number;
  isFirstTime: boolean;
  hashChanged: boolean;
};

type CachedRead =
  | { kind: 'loaded'; content: string; configHash: string; schedules: ProjectScheduleConfig[] }
  | { kind: 'missing' }
  | { kind: 'parse-error' }
  | { kind: 'migration-incomplete' };

type Listener = (event: ProjectAutomationEvent) => void;

export class ProjectAutomationLoader {
  private readonly cache = new Map<string, { value: CachedRead; ts: number }>();
  private readonly inflight = new Map<string, Promise<CachedRead>>();
  private readonly listeners = new Set<Listener>();
  private readonly mutationTails = new Map<string, Promise<void>>();

  constructor(
    private readonly deps: {
      scheduler: Scheduler;
      storage: DrizzleScheduleStorage;
      getDb: () => SchedulerDrizzleDb;
      logger: Logger;
    },
  ) {}

  onEvent(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async loadProjectSchedules(workingDir: string): Promise<ProjectScheduleConfig[] | null> {
    const result = await this.readProjectAutomations(workingDir);
    return result.kind === 'loaded' ? result.schedules : null;
  }

  computeHash(content: string): string {
    return createHash('sha256').update(content).digest('hex');
  }

  async hasConsent(workingDir: string, configHash: string): Promise<boolean> {
    return (await this.getLastHash(workingDir)) === configHash;
  }

  async saveConsent(workingDir: string, configHash: string): Promise<void> {
    const now = Date.now();
    const row = projectAutomationConsentToRow({
      workingDir,
      consentedAt: now,
      configHash,
    });
    await this.deps.getDb()
      .insert(projectAutomationConsents)
      .values(row)
      .onConflictDoUpdate({
        target: projectAutomationConsents.workingDir,
        set: { consentedAt: now, configHash },
      });
  }

  async reconcile(workingDir: string): Promise<ReconcileResult> {
    return this.enqueueProjectMutation(workingDir, () => this.reconcileUnlocked(workingDir));
  }

  private async reconcileUnlocked(workingDir: string): Promise<ReconcileResult> {
    const read = await this.readProjectAutomations(workingDir);
    // 配置暂不可读不表示用户删除了任务。保留原有记录、执行历史和上次确认的摘要。
    if (read.kind === 'migration-incomplete' || read.kind === 'parse-error') {
      this.invalidateProjectRead(workingDir);
      return { workingDir, inserted: 0, updated: 0, deleted: 0, skipped: read.kind };
    }
    if (read.kind === 'missing') {
      const lastReconciledHash = await this.getLastHash(workingDir);
      const deleted = await this.deleteProjectSchedulesUnlocked(workingDir);
      if (lastReconciledHash !== null) {
        await this.deleteLastHash(workingDir);
      }
      if (deleted > 0) {
        this.emit({
          type: 'reconciled',
          workingDir,
          inserted: 0,
          updated: 0,
          deleted,
          isFirstTime: false,
          hashChanged: true,
        });
      }
      return {
        workingDir,
        inserted: 0,
        updated: 0,
        deleted,
        skipped: 'no-file',
      };
    }

    const lastReconciledHash = await this.getLastHash(workingDir);
    const hashChanged = lastReconciledHash !== read.configHash;

    const existing = await this.projectSchedulesIn(workingDir);
    const byConfigId = new Map(
      existing
        .filter((schedule) => typeof schedule.projectConfigId === 'string')
        .map((schedule) => [schedule.projectConfigId as string, schedule]),
    );
    const configIds = new Set(read.schedules.map((config) => config.id));

    let inserted = 0;
    let updated = 0;
    let deleted = 0;

    for (const config of read.schedules) {
      const current = byConfigId.get(config.id);
      if (!current) {
        await this.deps.scheduler.create(
          scheduleConfigToCreateInput(config, workingDir) as ProjectCreateScheduleInput,
        );
        inserted += 1;
        continue;
      }
      if (schedulesDiffer(current, config, workingDir)) {
        await this.deps.scheduler.update(
          current.id,
          scheduleConfigToUpdateInput(config, workingDir) as ProjectUpdateScheduleInput,
        );
        updated += 1;
      }
    }

    for (const schedule of existing) {
      if (!schedule.projectConfigId || !configIds.has(schedule.projectConfigId)) {
        await this.deps.scheduler.delete(schedule.id);
        deleted += 1;
      }
    }

    const result: ReconcileResult = {
      workingDir,
      inserted,
      updated,
      deleted,
      skipped: null,
    };
    await this.saveConsent(workingDir, read.configHash);
    this.emit({
      type: 'reconciled',
      workingDir,
      inserted,
      updated,
      deleted,
      isFirstTime: lastReconciledHash === null,
      hashChanged,
    });
    return result;
  }

  async upsertSchedule(
    workingDir: string,
    config: ProjectScheduleConfig,
  ): Promise<ReconcileResult> {
    return this.enqueueProjectMutation(workingDir, () => this.upsertScheduleUnlocked(workingDir, config));
  }

  private async upsertScheduleUnlocked(
    workingDir: string,
    config: ProjectScheduleConfig,
  ): Promise<ReconcileResult> {
    if (!isProjectScheduleConfig(config)) {
      throwInvalidParams('invalid project schedule config');
    }
    if (!PROJECT_SCHEDULE_ID_RE.test(config.id)) {
      throwInvalidParams('project schedule id must be kebab-case ascii');
    }
    const read = await this.readProjectAutomationsFromDisk(workingDir);
    if (read.kind !== 'loaded' && read.kind !== 'missing') {
      const err = new Error(`project automations unreadable (${read.kind}); left as it is`);
      (err as { code?: string }).code = 'PRECONDITION_FAILED';
      throw err;
    }
    const schedules = read.kind === 'loaded' ? read.schedules : [];
    const input = scheduleConfigToCreateInput(config, workingDir);
    const next: ProjectAutomationsFile = {
      version: 1,
      schedules: [
        ...schedules.filter((item) => item.id !== config.id),
        config,
      ],
    };
    const current = (await this.projectSchedulesIn(workingDir))
      .find((s) => s.projectConfigId === config.id);
    const inserted = current ? 0 : 1;
    const updated = current && schedulesDiffer(current, config, workingDir) ? 1 : 0;
    const writtenContent = await this.writeProjectAutomationsFile(workingDir, next);
    try {
      if (!current) await this.deps.scheduler.create(input);
      else if (updated) await this.deps.scheduler.update(
        current.id, scheduleConfigToUpdateInput(config, workingDir),
      );
    } catch (err) {
      await this.restoreProjectAutomationsFile(workingDir, read, writtenContent);
      throw err;
    }
    this.emit({ type: 'reconciled', workingDir, inserted, updated, deleted: 0,
      isFirstTime: !current, hashChanged: true });
    return { workingDir, inserted, updated, deleted: 0, skipped: null };
  }

  async removeSchedule(workingDir: string, id: string): Promise<ReconcileResult> {
    return this.enqueueProjectMutation(workingDir, () => this.removeScheduleUnlocked(workingDir, id));
  }

  private async removeScheduleUnlocked(workingDir: string, id: string): Promise<ReconcileResult> {
    if (!id.trim()) {
      throwInvalidParams('project schedule id is required');
    }
    const read = await this.readProjectAutomationsFromDisk(workingDir);
    const selected = (await this.projectSchedulesIn(workingDir)).filter(s => s.projectConfigId === id);
    const published = read.kind === 'loaded' ? await this.writeProjectAutomationsFile(workingDir, {
      version: 1, schedules: read.schedules.filter(item => item.id !== id),
    }) : null;
    try {
      for (const schedule of selected) await this.deps.scheduler.delete(schedule.id);
    } catch (error) {
      if (published) await this.restoreProjectAutomationsFile(workingDir, read, published);
      throw error;
    }
    return { workingDir, inserted: 0, updated: 0, deleted: selected.length, skipped: null };
  }

  async reconcileAll(): Promise<void> {
    for (const workingDir of await this.listKnownWorkingDirs()) {
      try {
        await this.reconcile(workingDir);
      } catch (err) {
        this.deps.logger.warn?.('[project-automation] reconcile failed', {
          workingDir,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  async deleteProjectSchedules(workingDir: string): Promise<number> {
    return this.enqueueProjectMutation(workingDir, () => this.deleteProjectSchedulesUnlocked(workingDir));
  }

  private async deleteProjectSchedulesUnlocked(workingDir: string): Promise<number> {
    const existing = await this.projectSchedulesIn(workingDir);
    for (const schedule of existing) {
      await this.deps.scheduler.delete(schedule.id);
    }
    return existing.length;
  }

  private async enqueueProjectMutation<T>(workingDir: string, mutation: () => Promise<T>): Promise<T> {
    const key = workingDirKey(workingDir);
    const previous = this.mutationTails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => gate);
    this.mutationTails.set(key, tail);
    await previous;
    try {
      return await mutation();
    } finally {
      release();
      if (this.mutationTails.get(key) === tail) this.mutationTails.delete(key);
    }
  }

  private async projectSchedulesIn(workingDir: string): Promise<Schedule[]> {
    return (await this.deps.storage.list()).filter(
      (schedule) => schedule.source === 'project' && sameWorkingDir(schedule.workingDir, workingDir),
    );
  }

  private async readProjectAutomations(workingDir: string): Promise<CachedRead> {
    if (!workingDir) return { kind: 'missing' };
    const key = workingDirKey(workingDir);
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      this.deps.logger.debug?.('[project-automation] cache hit', { workingDir });
      return cached.value;
    }
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const read = this.readProjectAutomationsFromDisk(workingDir);
    this.inflight.set(key, read);
    try {
      const value = await read;
      if (this.inflight.get(key) === read) this.cache.set(key, { value, ts: Date.now() });
      return value;
    } finally {
      if (this.inflight.get(key) === read) this.inflight.delete(key);
    }
  }

  private invalidateProjectRead(workingDir: string): void {
    const key = workingDirKey(workingDir);
    this.cache.delete(key);
    this.inflight.delete(key);
  }

  private async readProjectAutomationsFromDisk(workingDir: string): Promise<CachedRead> {
    const migration = await migrateLegacyXdmakerDir(workingDir);
    if (!migration.complete) return { kind: 'migration-incomplete' };
    const filePath = path.join(workingDir, AUTOMATIONS_REL_PATH);
    let content: string;
    try {
      content = await fs.readFile(filePath, 'utf8');
    } catch (err) {
      if (isNodeError(err) && err.code === 'ENOENT') return { kind: 'missing' };
      this.deps.logger.warn?.('[project-automation] read failed', {
        workingDir,
        error: err instanceof Error ? err.message : String(err),
      });
      return { kind: 'parse-error' };
    }

    try {
      const parsed = JSON.parse(content) as unknown;
      if (!isProjectAutomationsFile(parsed)) {
        this.deps.logger.warn?.('[project-automation] invalid schedules.json schema', {
          workingDir,
        });
        return { kind: 'parse-error' };
      }
      return {
        kind: 'loaded',
        content,
        configHash: this.computeHash(content),
        schedules: parsed.schedules,
      };
    } catch (err) {
      this.deps.logger.warn?.('[project-automation] parse failed', {
        workingDir,
        error: err instanceof Error ? err.message : String(err),
      });
      return { kind: 'parse-error' };
    }
  }

  private async restoreProjectAutomationsFile(
    workingDir: string, read: CachedRead, written: { content: string; identity: { dev: bigint; ino: bigint } },
  ): Promise<void> {
    const filePath = path.join(workingDir, AUTOMATIONS_REL_PATH);
    let tmpPath: string | undefined;
    try {
      if (read.kind !== 'loaded' && read.kind !== 'missing') return;
      if (read.kind === 'loaded') {
        tmpPath = `${filePath}.tmp.${randomUUID()}`;
        await fs.writeFile(tmpPath, read.content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      }
      const stat = await fs.lstat(filePath, { bigint: true });
      if (!stat.isFile() || !stat.ino || stat.ino !== written.identity.ino || stat.dev !== written.identity.dev) return;
      if (await fs.readFile(filePath, 'utf8') !== written.content) return;
      if (tmpPath) {
        await fs.rename(tmpPath, filePath);
      } else {
        await fs.rm(filePath, { force: true });
      }
    } catch (restoreErr) {
      if ((restoreErr as NodeJS.ErrnoException).code === 'ENOENT') return;
      this.deps.logger.warn?.('[project-automation] restore after rejected save failed', {
        workingDir,
        error: restoreErr instanceof Error ? restoreErr.message : String(restoreErr),
      });
    } finally {
      this.invalidateProjectRead(workingDir);
      if (tmpPath) await fs.rm(tmpPath, { force: true }).catch((cleanupErr: unknown) => {
        this.deps.logger.warn?.('[project-automation] restore temp cleanup failed', {
          workingDir,
          error: cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr),
        });
      });
    }
  }

  private async writeProjectAutomationsFile(workingDir: string, file: ProjectAutomationsFile) {
    const filePath = path.join(workingDir, AUTOMATIONS_REL_PATH);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp.${randomUUID()}`;
    const content = `${JSON.stringify(file, null, 2)}\n`;
    await fs.writeFile(tmpPath, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    try {
      const identity = await fs.lstat(tmpPath, { bigint: true });
      await fs.rename(tmpPath, filePath);
      this.invalidateProjectRead(workingDir);
      return { content, identity };
    } finally {
      await fs.rm(tmpPath, { force: true });
    }
  }

  private async listKnownWorkingDirs(): Promise<string[]> {
    const found = new Map<string, string>();
    const add = (workingDir: string | null | undefined) => {
      if (!workingDir) return;
      found.set(path.resolve(workingDir), workingDir);
    };

    const projectSchedules = await this.deps.getDb()
      .select({ workingDir: schedules.workingDir })
      .from(schedules)
      .where(and(eq(schedules.source, 'project'), isNotNull(schedules.workingDir)));
    for (const row of projectSchedules) add(row.workingDir);

    const projectSessions = await this.deps.getDb()
      .select({ workingDir: sessions.workingDir })
      .from(sessions)
      .where(isNotNull(sessions.workingDir));
    for (const row of projectSessions) add(row.workingDir);

    return [...found.values()];
  }

  private async getLastHash(workingDir: string): Promise<string | null> {
    const [row] = await this.deps.getDb()
      .select({ configHash: projectAutomationConsents.configHash })
      .from(projectAutomationConsents)
      .where(eq(projectAutomationConsents.workingDir, workingDir))
      .limit(1);
    return row?.configHash ?? null;
  }

  private async deleteLastHash(workingDir: string): Promise<void> {
    await this.deps.getDb()
      .delete(projectAutomationConsents)
      .where(eq(projectAutomationConsents.workingDir, workingDir));
  }

  private emit(event: ProjectAutomationEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (err) {
        this.deps.logger.warn?.('[project-automation] event listener failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
}

type ProjectCreateScheduleInput = CreateScheduleInput & {
  source: 'project';
  projectConfigId: string;
};

type ProjectUpdateScheduleInput = UpdateScheduleInput & {
  source: 'project';
  projectConfigId: string;
};

function scheduleConfigToCreateInput(
  config: ProjectScheduleConfig,
  workingDir: string,
): ProjectCreateScheduleInput {
  return {
    name: config.name,
    prompt: config.prompt,
    source: 'project',
    projectConfigId: config.id,
    kind: 'cron',
    cronExpr: config.cronExpr,
    timezone: config.timezone ?? 'Asia/Shanghai',
    recurring: config.recurring ?? true,
    manual: config.manual ?? false,
    intervalMs: config.intervalMs,
    agentKind: config.agentKind ?? 'claude-code',
    // 恒带 key：配置删除显式选择后，reconcile 清除已保存的标记。
    modelAgentKind: config.modelAgentKind,
    model: config.model,
    providerId: config.providerId,
    // 恒带 key：配置删掉运行位置时清除已保存的位置。
    agentDeviceId: config.agentDeviceId,
    effort: config.effort,
    fastMode: config.fastMode,
    workspaceKind: 'project',
    workingDir,
    useWorktree: config.useWorktree ?? false,
    persistentSession: config.persistentSession ?? false,
    silentWhenIdle: config.silentWhenIdle ?? false,
    // 恒带 key:配置省略 → undefined → update patch 双列写 NULL(清空既有 hook),
    // 与表单 buildScheduleInput 的「关闭前置检查」落库通道同一契约。
    preRunHook: config.preRunHook?.command?.trim()
      ? { command: config.preRunHook.command, timeoutMs: config.preRunHook.timeoutMs }
      : undefined,
    notify: normalizeNotify(config.notify),
  };
}

function scheduleConfigToUpdateInput(
  config: ProjectScheduleConfig,
  workingDir: string,
): ProjectUpdateScheduleInput {
  return scheduleConfigToCreateInput(config, workingDir);
}

export function schedulesDiffer(
  schedule: Schedule,
  config: ProjectScheduleConfig,
  workingDir: string,
): boolean {
  const expected = scheduleConfigToUpdateInput(config, workingDir);
  return (
    schedule.name !== expected.name ||
    schedule.prompt !== expected.prompt ||
    schedule.cronExpr !== expected.cronExpr ||
    schedule.timezone !== expected.timezone ||
    schedule.recurring !== expected.recurring ||
    schedule.manual !== expected.manual ||
    schedule.intervalMs !== expected.intervalMs ||
    schedule.agentKind !== expected.agentKind ||
    schedule.modelAgentKind !== expected.modelAgentKind ||
    schedule.model !== expected.model ||
    (schedule.providerId ?? undefined) !== (expected.providerId ?? undefined) ||
    (schedule.agentDeviceId ?? undefined) !== (expected.agentDeviceId ?? undefined) ||
    schedule.effort !== expected.effort ||
    (schedule.fastMode ?? false) !== (expected.fastMode ?? false) ||
    schedule.workspaceKind !== expected.workspaceKind ||
    !sameWorkingDir(schedule.workingDir, workingDir) ||
    schedule.useWorktree !== expected.useWorktree ||
    schedule.persistentSession !== expected.persistentSession ||
    schedule.silentWhenIdle !== expected.silentWhenIdle ||
    (schedule.preRunHook?.command ?? '') !== (expected.preRunHook?.command ?? '') ||
    (schedule.preRunHook?.timeoutMs ?? undefined) !== (expected.preRunHook?.timeoutMs ?? undefined) ||
    schedule.notify.desktop !== expected.notify?.desktop ||
    schedule.notify.feishu !== expected.notify?.feishu ||
    !!schedule.notify.wecomGroup !== !!expected.notify?.wecomGroup
  );
}

function normalizeNotify(
  notify: ProjectScheduleConfig['notify'] | undefined,
): ScheduleNotifyConfig {
  return {
    desktop: notify?.desktop ?? true,
    feishu: notify?.feishu ?? false,
    wecomGroup: notify?.wecomGroup ?? false,
  };
}

export const __testing = {
  scheduleConfigToUpdateInput,
};

function workingDirKey(workingDir: string): string {
  const resolved = path.resolve(workingDir);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** #18026 只生成绑定差异，保留定时任务 ID 和已有目标会话。 */
export function planProjectScheduleBindings(
  rows: readonly { id: string; workingDir: string | null; targetSessionId: string | null }[],
  fromWorkingDir: string | readonly string[],
  toWorkingDir: string,
  sessionBindings: readonly { id: string; from: string; to: string }[] = [],
) {
  const roots = typeof fromWorkingDir === 'string' ? [fromWorkingDir] : fromWorkingDir;
  if (roots.some(root => sameWorkingDir(root, toWorkingDir))) return [];
  const targets = new Map(sessionBindings.map(binding => [binding.id, binding]));
  return rows.flatMap(({ id, workingDir, targetSessionId }) => {
    if (!workingDir) return [];
    if (roots.some(root => sameWorkingDir(workingDir, root))) {
      return [{ id, targetSessionId, from: workingDir, to: toWorkingDir }];
    }
    // 子目录可能属于独立项目，只有绑定任务也从同一目录迁出时才跟随。
    if (!targetSessionId) return [];
    const target = targets.get(targetSessionId);
    if (!target) return [];
    // 同一子目录可能分别使用重定位前后的根路径，不能仅按文件夹名字匹配。
    const suffix = path.relative(toWorkingDir, target.to);
    if (path.isAbsolute(suffix) || suffix.split(path.sep).includes('..')) return [];
    const matches = (dir: string) => roots.some(root => sameWorkingDir(dir, path.join(root, suffix)));
    if (!matches(target.from) || !matches(workingDir)) return [];
    return [{ id, targetSessionId, from: workingDir, to: target.to }];
  });
}

function sameWorkingDir(a: string | undefined, b: string): boolean {
  return !!a && workingDirKey(a) === workingDirKey(b);
}

export function isProjectAutomationsFile(value: unknown): value is ProjectAutomationsFile {
  if (!value || typeof value !== 'object') return false;
  const file = value as { version?: unknown; schedules?: unknown };
  if (file.version !== 1 || !Array.isArray(file.schedules)) return false;
  const ids = new Set<string>();
  for (const schedule of file.schedules) {
    if (!isProjectScheduleConfig(schedule) || ids.has(schedule.id)) return false;
    ids.add(schedule.id);
  }
  return true;
}

function isProjectScheduleConfig(value: unknown): value is ProjectScheduleConfig {
  if (!value || typeof value !== 'object') return false;
  const config = value as ProjectScheduleConfig;
  return (
    typeof config.id === 'string' &&
    config.id.trim() !== '' &&
    typeof config.name === 'string' &&
    config.name.trim() !== '' &&
    typeof config.prompt === 'string' &&
    typeof config.cronExpr === 'string' &&
    config.cronExpr.trim() !== '' &&
    optionalString(config.timezone) &&
    optionalBoolean(config.recurring) &&
    optionalBoolean(config.manual) &&
    optionalNumber(config.intervalMs) &&
    optionalAgentKind(config.agentKind) &&
    optionalAgentKind(config.modelAgentKind) &&
    (config.modelAgentKind === undefined || (typeof config.model === 'string' && config.model.trim() !== '')) &&
    optionalString(config.model) &&
    optionalString(config.providerId) &&
    (config.agentDeviceId === undefined || (
      typeof config.agentDeviceId === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(config.agentDeviceId) &&
      typeof config.model === 'string' && config.model.trim() !== ''
    )) &&
    optionalString(config.effort) &&
    (optionalBoolean(config.fastMode) || config.fastMode === 'ultrafast') &&
    optionalBoolean(config.useWorktree) &&
    optionalBoolean(config.persistentSession) &&
    optionalBoolean(config.silentWhenIdle) &&
    optionalPreRunHook(config.preRunHook) &&
    optionalNotify(config.notify)
  );
}

function optionalPreRunHook(value: unknown): boolean {
  if (value === undefined) return true;
  if (!value || typeof value !== 'object') return false;
  const hook = value as { command?: unknown; timeoutMs?: unknown };
  return (
    typeof hook.command === 'string' &&
    hook.command.trim() !== '' &&
    optionalNumber(hook.timeoutMs)
  );
}

function optionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string';
}

function optionalBoolean(value: unknown): boolean {
  return value === undefined || typeof value === 'boolean';
}

function optionalNumber(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isFinite(value));
}

function optionalAgentKind(value: unknown): boolean {
  return value === undefined || value === 'claude-code' || value === 'codex' || value === 'pi';
}

function optionalNotify(value: unknown): boolean {
  if (value === undefined) return true;
  if (!value || typeof value !== 'object') return false;
  const notify = value as { desktop?: unknown; feishu?: unknown; wecomGroup?: unknown };
  return (
    optionalBoolean(notify.desktop) &&
    optionalBoolean(notify.feishu) &&
    optionalBoolean(notify.wecomGroup)
  );
}

function isNodeError(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && 'code' in err;
}

function throwInvalidParams(message: string): never {
  const err = new Error(message);
  (err as { code?: string }).code = 'INVALID_PARAMS';
  throw err;
}

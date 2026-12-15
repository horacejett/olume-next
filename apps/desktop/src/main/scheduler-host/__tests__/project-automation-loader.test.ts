import { describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import type { CreateScheduleInput, Schedule } from '@cindy/maker-scheduler';

import {
  __testing,
  ProjectAutomationLoader,
  schedulesDiffer,
  type ProjectScheduleConfig,
} from '../project-automation-loader';
import { scheduleCreateToRow, schedulePatchToRow, scheduleToCamel } from '../../localDb/mapper';
import { PROJECT_AUTOMATION_REL_SEGMENTS } from '../../../shared/projectAutomationPaths';

const workingDir = 'C:\\project';

function projectConfig(overrides: Partial<ProjectScheduleConfig> = {}): ProjectScheduleConfig {
  return {
    id: 'daily',
    name: 'Daily',
    prompt: 'Run checks',
    cronExpr: '0 9 * * *',
    notify: { desktop: true, feishu: false },
    ...overrides,
  };
}

function projectSchedule(notify: Schedule['notify']): Schedule {
  return {
    id: 'schedule-1',
    name: 'Daily',
    prompt: 'Run checks',
    source: 'project',
    projectConfigId: 'daily',
    kind: 'cron',
    cronExpr: '0 9 * * *',
    timezone: 'Asia/Shanghai',
    recurring: true,
    manual: false,
    agentKind: 'claude-code',
    workspaceKind: 'project',
    workingDir,
    useWorktree: false,
    persistentSession: false,
    silentWhenIdle: false,
    notify,
    status: 'active',
    createdAt: 1,
    updatedAt: 1,
  };
}

describe('project automation WeCom group notification reconciliation', () => {
  it('emits an explicit false update when the project disables the channel', () => {
    const input = __testing.scheduleConfigToUpdateInput(
      projectConfig({ notify: { desktop: true, feishu: false, wecomGroup: false } }),
      workingDir,
    );

    expect(input.notify).toEqual({
      desktop: true,
      feishu: false,
      wecomGroup: false,
    });
  });

  it('updates a previously enabled channel and stays stable after it is disabled', () => {
    const config = projectConfig();

    expect(
      schedulesDiffer(
        projectSchedule({ desktop: true, feishu: false, wecomGroup: true }),
        config,
        workingDir,
      ),
    ).toBe(true);
    expect(
      schedulesDiffer(projectSchedule({ desktop: true, feishu: false }), config, workingDir),
    ).toBe(false);
  });
});

describe('project automation provider reconciliation', () => {
  // #6832: a single unreadable route must not delete other schedules or their run history at startup.
  it('preserves existing jobs and consent on a malformed project file and retries a repaired file', async () => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'schedule-reconcile-'));
    try {
      const file = path.join(dir, ...PROJECT_AUTOMATION_REL_SEGMENTS);
      await fs.mkdir(path.dirname(file), { recursive: true });
      const rows = ['daily', 'weekly'].map(id => ({
        ...projectSchedule({ desktop: true, feishu: false }), id, projectConfigId: id, workingDir: dir,
      }));
      const remove = vi.fn();
      const clearHash = vi.fn(() => ({ where: vi.fn() }));
      const entries = Object.assign([{ workingDir: dir }], { limit: async () => [{ configHash: 'prior' }] });
      const loader = new ProjectAutomationLoader({
        scheduler: { delete: remove } as unknown as ConstructorParameters<typeof ProjectAutomationLoader>[0]['scheduler'],
        storage: { list: async () => rows } as ConstructorParameters<typeof ProjectAutomationLoader>[0]['storage'],
        getDb: () => ({
          select: () => ({ from: () => ({ where: () => entries }) }), delete: clearHash,
          insert: () => ({ values: () => ({ onConflictDoUpdate: async () => {} }) }),
        }) as unknown as ReturnType<ConstructorParameters<typeof ProjectAutomationLoader>[0]['getDb']>,
        logger: { warn: vi.fn() },
      });
      await fs.writeFile(file, JSON.stringify({ version: 1, schedules: [
        { ...projectConfig(), agentDeviceId: null }, projectConfig({ id: 'weekly' }),
      ] }));
      await loader.reconcileAll();
      expect(remove).not.toHaveBeenCalled();
      expect(clearHash).not.toHaveBeenCalled();
      await fs.writeFile(file, JSON.stringify({ version: 1, schedules: [] }));
      await loader.reconcileAll();
      expect(remove.mock.calls.map(([id]) => id)).toEqual(['daily', 'weekly']);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  // PR #6832, unit: real file upsert/reconcile plus DB mappers. Existing provider
  // coverage did not distinguish a device-only edit or removal from no change.
  it('persists, changes and clears the runtime location through project reconciliation', async () => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'cindy-project-device-'));
    try {
      let saved: Schedule | undefined;
      const create = vi.fn(async (input: CreateScheduleInput) => {
        saved = scheduleToCamel(scheduleCreateToRow({
          ...projectSchedule({ desktop: true, feishu: false }), ...input,
        } as Schedule) as Parameters<typeof scheduleToCamel>[0]);
        return saved;
      });
      const update = vi.fn(async (_id: string, patch: Partial<Schedule>) => {
        saved = scheduleToCamel({
          ...scheduleCreateToRow(saved!), ...schedulePatchToRow(patch),
        } as Parameters<typeof scheduleToCamel>[0]);
        return saved;
      });
      const loader = new ProjectAutomationLoader({
        scheduler: { create, update } as unknown as ConstructorParameters<typeof ProjectAutomationLoader>[0]['scheduler'],
        storage: { list: async () => saved ? [saved] : [] } as ConstructorParameters<typeof ProjectAutomationLoader>[0]['storage'],
        getDb: () => ({
          select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
          insert: () => ({ values: () => ({ onConflictDoUpdate: async () => {} }) }),
        }) as unknown as ReturnType<ConstructorParameters<typeof ProjectAutomationLoader>[0]['getDb']>,
        logger: { warn: vi.fn(), debug: vi.fn() },
      });
      const config = { ...projectConfig({ model: 'remote-model', providerId: 'remote-provider' }), agentDeviceId: 'studio' };
      expect(await loader.upsertSchedule(dir, config)).toMatchObject({ inserted: 1, updated: 0 });
      expect(saved).toMatchObject({ agentDeviceId: 'studio', model: 'remote-model', providerId: 'remote-provider' });
      expect(await loader.reconcile(dir)).toMatchObject({ inserted: 0, updated: 0 });
      expect(await loader.upsertSchedule(dir, { ...config, agentDeviceId: 'shared-device' }))
        .toMatchObject({ updated: 1 });
      expect(saved?.agentDeviceId).toBe('shared-device');
      expect(await loader.upsertSchedule(dir, { ...config, agentDeviceId: undefined }))
        .toMatchObject({ updated: 1 });
      expect(saved?.agentDeviceId).toBeUndefined();
      expect(saved?.providerId).toBe('remote-provider');
      expect(await loader.reconcile(dir)).toMatchObject({ updated: 0 });
      expect(update).toHaveBeenCalledTimes(2);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it.each([false, true])('restores the unchanged project file when a save is rejected (update=%s)', async (existing) => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'cindy-project-reject-'));
    try {
      const reject = vi.fn(async () => { throw new Error('model unavailable on that computer'); });
      const loader = new ProjectAutomationLoader({
        scheduler: { create: reject, update: reject } as unknown as ConstructorParameters<typeof ProjectAutomationLoader>[0]['scheduler'],
        storage: { list: async () => existing ? [{ ...projectSchedule({ desktop: true, feishu: false }), workingDir: dir }] : [] } as unknown as ConstructorParameters<typeof ProjectAutomationLoader>[0]['storage'],
        getDb: () => ({}) as unknown as ReturnType<ConstructorParameters<typeof ProjectAutomationLoader>[0]['getDb']>,
        logger: { warn: vi.fn(), debug: vi.fn() },
      });
      const file = path.join(dir, ...PROJECT_AUTOMATION_REL_SEGMENTS);
      const config = projectConfig({ model: 'remote-model', providerId: 'remote-provider' });
      await expect(loader.upsertSchedule(dir, config)).rejects.toThrow('model unavailable');
      await expect(fs.access(file)).rejects.toThrow();

      const before = JSON.stringify({ version: 1, schedules: [projectConfig({ id: 'other' })] });
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, before, 'utf8');
      await expect(loader.upsertSchedule(dir, config)).rejects.toThrow('model unavailable');
      expect(await fs.readFile(file, 'utf8')).toBe(before);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it.each([false, true].flatMap((existing) =>
    ['save', 'remove', 'edit', 'delete-file'].map((change) => ({ existing, change }))))(
    'keeps a later $change after a rejected save (update=$existing)', async ({ existing, change }) => {
      const dir = await fs.mkdtemp(path.join(tmpdir(), 'cindy-project-late-reject-'));
      try {
        const stored: Schedule[] = existing
          ? [{ ...projectSchedule({ desktop: true, feishu: false }), workingDir: dir }] : [];
        let entered!: () => void;
        const validating = new Promise<void>((resolve) => { entered = resolve; });
        let reject!: (err: Error) => void;
        const validation = new Promise<Schedule>((_resolve, rejectPromise) => { reject = rejectPromise; });
        const save = async (input: CreateScheduleInput & { projectConfigId?: string }) => {
          if (input.projectConfigId === 'daily') {
            entered();
            return validation;
          }
          const saved = { ...projectSchedule({ desktop: true, feishu: false }), ...input, id: 'other' } as Schedule;
          stored.push(saved);
          return saved;
        };
        const loader = new ProjectAutomationLoader({
          scheduler: { create: save, update: (_id: string, input: CreateScheduleInput) => save(input),
            delete: async (id: string) => { stored.splice(stored.findIndex((s) => s.id === id), 1); },
          } as unknown as ConstructorParameters<typeof ProjectAutomationLoader>[0]['scheduler'],
          storage: { list: async () => stored } as unknown as ConstructorParameters<typeof ProjectAutomationLoader>[0]['storage'],
          getDb: () => ({}) as unknown as ReturnType<ConstructorParameters<typeof ProjectAutomationLoader>[0]['getDb']>,
          logger: { warn: vi.fn(), debug: vi.fn() },
        });
        const file = path.join(dir, ...PROJECT_AUTOMATION_REL_SEGMENTS);
        if (existing) {
          await fs.mkdir(path.dirname(file), { recursive: true });
          await fs.writeFile(file, JSON.stringify({ version: 1, schedules: [projectConfig()] }));
        }
        const rejected = expect(loader.upsertSchedule(dir, projectConfig({ model: 'unavailable' })))
          .rejects.toThrow('model unavailable');
        await validating;
        await loader.loadProjectSchedules(dir);
        let later: Promise<unknown> | undefined;
        if (change === 'save') later = loader.upsertSchedule(dir, projectConfig({ id: 'other' }));
        else if (change === 'remove') later = loader.removeSchedule(dir, 'daily');
        else if (change === 'edit') await fs.writeFile(file, '{editing in progress');
        else await fs.rm(file);
        const latest = change === 'delete-file' ? null : await fs.readFile(file, 'utf8');
        reject(new Error('model unavailable'));
        await rejected;
        await later;
        const expected = change === 'save'
          ? [...(existing ? [projectConfig()] : []), projectConfig({ id: 'other' })]
          : change === 'remove' ? existing ? [] : null : null;
        if (later) expect(await loader.loadProjectSchedules(dir)).toEqual(expected);
        else if (latest === null) await expect(fs.access(file)).rejects.toThrow();
        else expect(await fs.readFile(file, 'utf8')).toBe(latest);
        expect((await fs.readdir(path.dirname(file))).filter((name) => name.includes('.tmp.'))).toEqual([]);
        if (!later) expect(await loader.loadProjectSchedules(dir)).toBeNull();
        if (change === 'save') expect(stored.find((s) => s.projectConfigId === 'other')).toBeDefined();
        if (change === 'remove') expect(stored).toHaveLength(0);
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    },
  );

  it('keeps an independently replaced file with identical bytes when the device is rejected', async () => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'olume-project-replaced-'));
    try {
      const file = path.join(dir, ...PROJECT_AUTOMATION_REL_SEGMENTS);
      const config = projectConfig({ model: 'remote-model', agentDeviceId: 'studio' });
      const create = async () => {
        await fs.copyFile(file, file + '.edited');
        await fs.rename(file + '.edited', file);
        throw new Error('device unavailable');
      };
      const loader = new ProjectAutomationLoader({
        scheduler: { create } as unknown as ConstructorParameters<typeof ProjectAutomationLoader>[0]['scheduler'],
        storage: { list: async () => [] } as unknown as ConstructorParameters<typeof ProjectAutomationLoader>[0]['storage'],
        getDb(): never { throw new Error('unexpected database access'); },
        logger: { warn: vi.fn() },
      });
      await expect(loader.upsertSchedule(dir, config)).rejects.toThrow('device unavailable');
      expect(await loader.loadProjectSchedules(dir)).toEqual([config]);
      expect(await fs.readdir(path.dirname(file))).toEqual([path.basename(file)]);
      await fs.writeFile(file, '{editing in progress');
      await expect(loader.upsertSchedule(dir, config)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
      expect(await fs.readFile(file, 'utf8')).toBe('{editing in progress');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('passes an explicit provider through the loader input and detects changes', () => {
    const config = projectConfig({ providerId: 'openai' });
    const input = __testing.scheduleConfigToUpdateInput(config, workingDir);
    expect(input.providerId).toBe('openai');
    expect(
      schedulesDiffer(projectSchedule({ desktop: true, feishu: false }), config, workingDir),
    ).toBe(true);
  });
});

describe('project automation explicit Harness reconciliation', () => {
  it('detects marker-only changes, persists them, and clears them without losing the bound task', () => {
    const current: Schedule = { ...projectSchedule({ desktop: true, feishu: false }),
      agentKind: 'pi', model: 'test-model', persistentSession: true, targetSessionId: 'bound-codex' };
    const config = projectConfig({ agentKind: 'pi', modelAgentKind: 'pi', model: 'test-model', persistentSession: true });
    expect(schedulesDiffer(current, config, workingDir)).toBe(true);
    const input = __testing.scheduleConfigToUpdateInput(config, workingDir);
    expect(input.modelAgentKind).toBe('pi');
    const saved = scheduleToCamel({ ...scheduleCreateToRow(current),
      ...schedulePatchToRow({ modelAgentKind: input.modelAgentKind }),
    } as Parameters<typeof scheduleToCamel>[0]);
    expect(saved).toMatchObject({ modelAgentKind: 'pi', persistentSession: true, targetSessionId: 'bound-codex' });
    expect(schedulesDiffer(saved, config, workingDir)).toBe(false);

    const legacy = { ...config, modelAgentKind: undefined };
    expect(schedulesDiffer(saved, legacy, workingDir)).toBe(true);
    const clearInput = __testing.scheduleConfigToUpdateInput(legacy, workingDir);
    expect(clearInput).toHaveProperty('modelAgentKind', undefined);
    const cleared = scheduleToCamel({ ...scheduleCreateToRow(saved),
      ...schedulePatchToRow({ modelAgentKind: clearInput.modelAgentKind }),
    } as Parameters<typeof scheduleToCamel>[0]);
    expect(cleared.modelAgentKind).toBeUndefined();
    expect(cleared.targetSessionId).toBe('bound-codex');
    expect(schedulesDiffer(cleared, legacy, workingDir)).toBe(false);
  });

  it.each([
    { override: {}, valid: true },
    { override: { modelAgentKind: 'pi', model: 'test-model' }, valid: true },
    { override: { modelAgentKind: 'invalid', model: 'test-model' }, valid: false },
    { override: { modelAgentKind: 'pi' }, valid: false },
    { override: { agentDeviceId: 'studio', model: 'remote-model' }, valid: true },
    { override: { agentDeviceId: '../invalid', model: 'remote-model' }, valid: false },
    { override: { agentDeviceId: 42, model: 'remote-model' }, valid: false },
    { override: { agentDeviceId: 'studio' }, valid: false },
  ])('loads version 1 project files with compatible Harness validation: %j', async ({ override, valid }) => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'cindy-project-harness-'));
    try {
      const file = path.join(dir, ...PROJECT_AUTOMATION_REL_SEGMENTS);
      await fs.mkdir(path.dirname(file), { recursive: true });
      const config = { ...projectConfig(), ...override };
      await fs.writeFile(file, JSON.stringify({ version: 1, schedules: [config] }));
      // File loading must not access the scheduler or database.
      const loader = new ProjectAutomationLoader({
        get scheduler(): never { throw new Error('file loading must not access the scheduler'); },
        get storage(): never { throw new Error('file loading must not access storage'); },
        getDb(): never { throw new Error('file loading must not access the database'); },
        logger: { warn: vi.fn(), debug: vi.fn() },
      });
      expect(await loader.loadProjectSchedules(dir)).toEqual(valid ? [config] : null);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

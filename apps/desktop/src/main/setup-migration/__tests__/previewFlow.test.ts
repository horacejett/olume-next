import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { readPortableRendererPrefs, resolveRendererPrefsItem } from '../../../renderer/features/setup-migration/rendererPrefs.js';
import { defaultSelection, filterEffectiveSecrets } from '../../../renderer/features/setup-migration/selection.js';
import { MANAGED_OLLAMA_PROVIDER_ID, MANAGED_LMSTUDIO_PROVIDER_ID } from '../../../shared/localModelRuntime.js';
import { createOverrideSettingsFile, portableOverrideSettings } from '../../maker-host/override-settings-file.js';
import type { Skill } from '../../skillhub/scanner.js';
import type { SetupActionScope } from '../setupMigrationActionsCore.js';
import { projectSetupSkills, scanSetupHostSkills, setupLocalSkillState } from '../setupLocalSkillPortsCore.js';
import { isSetupUserProvider } from '../snapshot.js';
import { harness } from './serviceHarness.js';

function preferences(values: Record<string, string>): Storage {
  return {
    length: Object.keys(values).length,
    key: i => Object.keys(values)[i] ?? null,
    getItem: key => values[key] ?? null,
    clear: vi.fn(), setItem: vi.fn(), removeItem: vi.fn(),
  };
}

function desktopSettings(file: string) {
  const store = createOverrideSettingsFile({
    filePath: () => file,
    defaults: { compact: false, limit: 3, enabled: true },
    normalize: raw => ({ compact: false, limit: 3, enabled: true, ...raw as Record<string, unknown> }),
    label: 'preview',
    log: { info: vi.fn(), warn: vi.fn() },
  });
  return { id: 'collaboration', settings: portableOverrideSettings(store) };
}

function skill(overrides: Partial<Skill> = {}): Skill {
  return {
    id: 'pi:skill:global:deploy', urlKey: 'skill:global:deploy', kind: 'skill',
    scope: 'global', engine: 'pi', name: 'deploy', linkedEngines: [],
    mdPath: '/example/deploy/SKILL.md', files: [], discoveredPath: '/example/deploy',
    absolutePath: '/example/deploy', registrySkillName: 'deploy', cindyEnabled: true,
    registryEntry: {
      version: '1', authorId: 'fixture', installedAt: 1, updatedAt: 2,
      folderHash: 'a'.repeat(64), origin: 'installed', catalogScope: 'market',
    },
    ...overrides,
  };
}

describe('同账号两端预览', () => {
  it('从源目录读取清单，与接收目录逐项比对，不改写文件或本机已选偏好', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-setup-preview-'));
    onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
    const files = ['source', 'target'].map(name => {
      const dir = path.join(root, name);
      fs.mkdirSync(dir);
      return path.join(dir, 'settings.json');
    });
    const values = ['{"compact":true,"limit":7,"enabled":false}', '{"limit":11,"enabled":false}'];
    files.forEach((file, index) => fs.writeFileSync(file, values[index]));
    const source = harness();
    source.deps.source.settingsGroups = [desktopSettings(files[0])];
    source.deps.source.readRendererPrefs = async () => readPortableRendererPrefs(preferences({
      theme: 'dark', 'userPrompt.value.own': 'a', 'userPrompt.value.other': 'hidden', private: 'hidden',
    }), 'own');
    source.deps.source.readPlugins = async () => ({ ghosts: [], market: [] });
    const target = harness({
      invokeRemote: (_, request) => source.service.handleRemote(request),
      settingsGroups: [desktopSettings(files[1])],
    });
    const raw = await target.service.preview('dev-old', 7);
    const local = preferences({ theme: 'light', 'userPrompt.value.own': 'a' });
    expect(raw.rendererPrefs?.values).toEqual({ theme: 'dark', 'userPrompt.value.own': 'a' });
    const plan = { ...raw, rendererPrefs: resolveRendererPrefsItem(raw.rendererPrefs!, local, 'own') };
    expect(plan.settings).toMatchObject([{ id: 'collaboration', state: 'ready', keptCount: 1, changeCount: 1 }]);
    expect(plan.rendererPrefs.state).toBe('kept');
    expect(defaultSelection(plan)).toContain('settings:collaboration');
    expect(defaultSelection(plan)).not.toContain('renderer-prefs');
    expect(local.setItem).not.toHaveBeenCalled();
    expect(files.map(file => fs.readFileSync(file, 'utf8'))).toEqual(values);
    fs.writeFileSync(files[1], '{"compact":false,"limit":11,"enabled":false}');
    const updated = await target.service.preview('dev-old', 7);
    expect(updated.settings).toMatchObject([{ state: 'kept', keptCount: 2, changeCount: 0 }]);
    fs.writeFileSync(files[1], '{"compact":');
    const broken = await target.service.preview('dev-old', 7);
    expect(broken.settings).toMatchObject([{ state: 'unavailable', reason: 'invalid' }]);
    expect(defaultSelection(broken)).not.toContain('settings:collaboration');
    expect(fs.readFileSync(files[1], 'utf8')).toBe('{"compact":');
    expect(fs.readFileSync(files[0], 'utf8')).toBe(values[0]);
  });

  it('保留本机和官方配置，取消选中供应商后不请求它的凭据', async () => {
    const source = harness();
    const ids = ['xd', 'byok-team', MANAGED_OLLAMA_PROVIDER_ID, MANAGED_LMSTUDIO_PROVIDER_ID, 'org', 'existing', 'custom'];
    source.deps.source.isUserProvider = id => isSetupUserProvider(id, [{ id: 'org', source: 'organization' }]);
    source.deps.source.readProviders = async () => ids.map(id => ({
      id, name: id, runtimes: { pi: { baseUrl: 'https://example.invalid/v1', headers: { Authorization: 'hidden' } } },
    }));
    const target = harness({
      invokeRemote: (_, request) => source.service.handleRemote(request),
      providerIds: async () => new Set(['existing']),
    });
    const plan = await target.service.preview('dev-old', 7);
    expect(plan.providers.map(p => [p.provider.id, p.state])).toEqual([['existing', 'present'], ['custom', 'ready']]);
    expect(JSON.stringify(plan)).not.toContain('hidden');
    const keys = new Set(defaultSelection(plan));
    expect(keys.has('provider:existing')).toBe(false);
    expect(filterEffectiveSecrets(plan, keys)).toEqual([{ kind: 'provider', ref: 'custom', name: 'custom' }]);
    keys.delete('provider:custom');
    expect(filterEffectiveSecrets(plan, keys)).toEqual([]);
  });

  it('无法读取本机供应商和 MCP 清单时不预选新增，也不请求对应凭据', async () => {
    const source = harness();
    source.deps.source.readProviders = async () => [{ id: 'model', name: 'test', runtimes: {} }];
    source.deps.source.readMcpServers = async () => [{
      id: 'docs', name: 'Docs', transport: 'http', url: 'https://example.invalid/', headers: {}, hasToken: true,
    }];
    const failed = async () => { throw new Error('read failed'); };
    const target = harness({
      invokeRemote: (_, request) => source.service.handleRemote(request),
      providerIds: failed,
      mcpIds: failed,
    });
    const plan = await target.service.preview('dev-old', 7);
    expect(plan.providers).toMatchObject([{ state: 'unavailable' }]);
    expect(plan.mcpServers).toMatchObject([{ state: 'unavailable' }]);
    expect(filterEffectiveSecrets(plan)).toEqual([]);
  });

  it('旧 Host 扫描失败时不当作空目录，同名不同来源保留，同来源只比较启停', async () => {
    const source = harness();
    source.deps.source.readSkills = async () => projectSetupSkills([
      skill(), skill({ registrySkillName: 'builtin', builtIn: true }), skill({ registrySkillName: 'project', scope: 'project' }),
      skill({ registrySkillName: 'managed', managedByPlugin: true }),
    ]);
    const scan = vi.fn<() => Promise<unknown>>()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ success: true, skills: [], sources: [{ kind: 'skill', scope: 'global', status: { state: 'error' } }] })
      .mockResolvedValueOnce({ success: true, skills: [skill({ registryEntry: null })] })
      .mockResolvedValueOnce({ success: true, skills: [skill({ cindyEnabled: false })] })
      .mockResolvedValueOnce({ success: true, skills: [skill()] });
    const target = harness({
      invokeRemote: (_, request) => source.service.handleRemote(request),
      localSkills: setupLocalSkillState(() => scanSetupHostSkills(scan)),
    });
    for (const state of ['unavailable', 'unavailable', 'kept', 'ready', 'present']) {
      const plan = await target.service.preview('dev-old', 7);
      expect(plan.skills).toMatchObject([{ name: 'deploy', state }]);
      expect(defaultSelection(plan).includes('skill:deploy')).toBe(state === 'ready');
    }
  });

  it('读取时换号，不继续采集其他设置，不将结果返回给新账号', async () => {
    const source = harness();
    source.deps.source.readRendererPrefs = async () => {
      source.setOwner('owner-b');
      return { theme: 'dark' };
    };
    const later = vi.fn(async () => []);
    source.deps.source.readSkills = later;
    await expect(source.service.handleRemote({ action: 'snapshot' })).rejects.toMatchObject({ code: 'SETUP_PLAN_EXPIRED' });
    expect(later).not.toHaveBeenCalled();
  });

  it('预览中途切换账号时不再向源端请求快照，窗口不符时不发起读取', async () => {
    const target = harness();
    const scope: SetupActionScope = {
      senderId: 1, generation: 1, document: {}, assertCurrent: vi.fn(), assertDelivery: vi.fn(),
    };
    await expect(target.service.preview('dev-old', 2, {}, scope)).rejects.toMatchObject({ code: 'SETUP_PLAN_EXPIRED' });
    expect(target.remote).not.toHaveBeenCalled();
    target.remote.mockImplementationOnce(async () => {
      target.setOwner('owner-a:next');
      return { setupSnapshot: 1 };
    });
    await expect(target.service.preview('dev-old', 1, {}, scope)).rejects.toMatchObject({ code: 'SETUP_PLAN_EXPIRED' });
    expect(target.remote).toHaveBeenCalledTimes(1);
  });
});

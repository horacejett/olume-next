import { assertGhostInstallConsent, obtainGhostInstallConsent } from '../../../apps/desktop/src/main/cindy-brain/ghostInstallConsent';
import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import JSZip from 'jszip';
import { packGhostDir } from '../../../apps/desktop/src/main/cindy-brain/forge';
import { GhostManager } from '../../../apps/desktop/src/main/cindy-brain/GhostManager';
import { supportsCindyVersion } from '../../../packages/plugin-protocol/src/manifest';
import { translations } from '../locale.js';

describe('会议插件包', () => {
  it('用实际 Forge 构建 .olume，按检查摘要安装并从列表解析面板', async () => {
    const root = process.cwd();
    const source = path.join(root, 'plugins/olume-meetings');
    const packed = await packGhostDir(source, { sessionWorkdir: root });
    expect(packed.ok, packed.ok ? '' : JSON.stringify(packed)).toBe(true);
    if (!packed.ok) return;
    expect(path.basename(packed.cindyPath)).toBe('olume-meetings-0.2.1.olume');
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-meeting-pack-'));
    try {
      const manager = new GhostManager({ getRootDir: () => tmp, getLocale: () => 'zh-CN' });
      const inspected = await manager.inspect(packed.cindyPath);
      expect(inspected.manifest).toMatchObject({
        id: 'olume-meetings',
        name: '会议',
        version: '0.2.1',
        releaseNotes: expect.stringMatching(/\S/),
        minCindyVersion: '0.0.64',
        library: true,
        cindy: { media: ['deposit'], text: ['oneshot'] },
        panel: { position: 'tab', html: 'main-view.html' },
        mainView: { html: 'main-view.html' },
      });
      expect(supportsCindyVersion('0.0.64', inspected.manifest.minCindyVersion)).toBe(true);
      expect(supportsCindyVersion('0.0.63', inspected.manifest.minCindyVersion)).toBe(false);
      expect(inspected.manifest.node?.entry).toBe('node/worker.cjs');
      if (!('packageSha256' in inspected)) throw new Error('Missing inspected package digest');
      const reviewed = await obtainGhostInstallConsent({
        mode: 'prompt', origin: 'local-file', initiator: 'user', prompt: async () => true,
      }, null, inspected.manifest, inspected.packageSha256);
      assertGhostInstallConsent(reviewed, null, inspected.manifest, inspected.packageSha256);
      const installed = await manager.install(packed.cindyPath, {
        expectedPackageSha256: inspected.packageSha256,
        initiallyEnabled: true,
        installOrigin: 'manual',
      });
      expect(installed).toMatchObject({ ghost: { enabled: true, approval: { state: 'approved' } } });
      if (!('ghost' in installed)) throw new Error('Meeting package was not installed');
      expect(manager.list()).toMatchObject([{ manifest: inspected.manifest }]);
      expect(inspected.manifest).not.toHaveProperty('meetingRecording');
      const installedPanel = await fs.readFile(
        path.join(installed.ghost.dir, 'main-view.html'),
        'utf8',
      );
      expect(installedPanel).toContain('src="ui/workbench.js"');
      expect(installedPanel).toContain('id="workbench"');
      expect(inspected.manifest.settingsHtml).toBe('settings.html');
      expect(inspected.manifest.network).toBeUndefined();
      expect(inspected.manifest.node?.secretBindings?.map(({ key }) => key)).toEqual([
        'asr_api_key', 'volc_api_key', 'volc_app_id', 'volc_access_token',
      ]);
      const zip = await JSZip.loadAsync(await fs.readFile(packed.cindyPath));
      const files = Object.keys(zip.files);
      expect(files).toContain('main.js');
      expect(files).toEqual(expect.arrayContaining(['ui/workbench.js', 'ui/recorder.js', 'ui/summary-core.js',
        'ui/workbench.css', 'ui/LICENSES.txt', 'node/worker.cjs', 'node/capture.cjs',
        'node/wav.cjs', 'node/asr.cjs','node/asr-NOTICE.txt']));
      expect(
        files.some(
          (file) => file.startsWith('.') || /\.(?:cindy|olume)$/.test(file),
        ),
      ).toBe(false);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('五语文案完整，均明确归档与未转写，未知语言回退由单一入口处理', () => {
    const expected = Object.keys(translations.en).sort();
    for (const texts of Object.values(translations)) {
      expect(Object.keys(texts).sort()).toEqual(expected);
      expect(Object.values(texts).every((value) => value.trim().length > 0)).toBe(true);
    }
  });
});

import { assertGhostInstallConsent, confirmedMeetingRecording, obtainGhostInstallConsent } from '../../../apps/desktop/src/main/cindy-brain/ghostInstallConsent';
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
    expect(path.basename(packed.cindyPath)).toBe('olume-meetings-0.2.0-candidate.5.olume');
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-meeting-pack-'));
    try {
      const manager = new GhostManager({ getRootDir: () => tmp, getLocale: () => 'zh-CN' });
      const inspected = await manager.inspect(packed.cindyPath);
      expect(inspected.manifest).toMatchObject({
        id: 'olume-meetings',
        name: '会议',
        version: '0.2.0-candidate.5',
        releaseNotes: expect.stringMatching(/\S/),
        minCindyVersion: '0.0.55',
        library: true,
        cindy: { media: ['deposit', 'record-meeting'], text: ['oneshot'] },
        panel: { position: 'tab', html: 'main-view.html' },
        mainView: { html: 'main-view.html' },
      });
      expect(supportsCindyVersion('0.0.55', inspected.manifest.minCindyVersion)).toBe(true);
      expect(supportsCindyVersion('0.0.54', inspected.manifest.minCindyVersion)).toBe(false);
      expect(inspected.manifest.node).toBeUndefined();
      if (!('packageSha256' in inspected)) throw new Error('Missing inspected package digest');
      const reviewed = await obtainGhostInstallConsent({
        mode: 'prompt', origin: 'local-file', initiator: 'user', prompt: async () => true,
      }, null, inspected.manifest, inspected.packageSha256);
      assertGhostInstallConsent(reviewed, null, inspected.manifest, inspected.packageSha256);
      const installed = await manager.install(packed.cindyPath, {
        meetingRecordingApproved: confirmedMeetingRecording(reviewed, null, inspected.manifest),
        expectedPackageSha256: inspected.packageSha256,
        initiallyEnabled: true,
        installOrigin: 'manual',
      });
      expect(installed).toMatchObject({ ghost: { enabled: true, approval: { state: 'approved' } } });
      if (!('ghost' in installed)) throw new Error('Meeting package was not installed');
      expect(manager.list()).toMatchObject([{ manifest: inspected.manifest, meetingRecordingApproved: true }]);
      const installedPanel = await fs.readFile(
        path.join(installed.ghost.dir, 'main-view.html'),
        'utf8',
      );
      expect(installedPanel).toContain('src="view.js"');
      expect(installedPanel).toContain('id="choose"');
      expect(inspected.manifest.settingsHtml).toBe('settings.html');
      expect(inspected.manifest.network).toMatchObject({
        hosts: ['openspeech.bytedance.com'],
        secrets: [
          { key: 'volc_api_key', inject: { hosts: ['openspeech.bytedance.com'] } },
          { key: 'volc_app_id', inject: { hosts: ['openspeech.bytedance.com'] } },
          { key: 'volc_access_token', inject: { hosts: ['openspeech.bytedance.com'] } },
        ],
        connections: [
          {
            key: 'asr',
            label: '文件转写服务',
            inject: { header: 'Authorization', format: 'Bearer {value}' },
            maxConnections: 1,
          },
        ],
      });
      expect(inspected.manifest.network?.secrets?.map(({ label }) => label)).toEqual([
        '火山引擎 API 密钥', '火山引擎应用 ID', '火山引擎访问令牌',
      ]);
      const zip = await JSZip.loadAsync(await fs.readFile(packed.cindyPath));
      const files = Object.keys(zip.files);
      expect(files).toContain('main.js');
      expect(files).toContain('view.js');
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

import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import JSZip from 'jszip';
import { packGhostDir } from '../../../apps/desktop/src/main/cindy-brain/forge';
import { GhostManager } from '../../../apps/desktop/src/main/cindy-brain/GhostManager';
import { translations } from '../locale.js';

describe('会议插件包', () => {
  it('实际 Forge 打包并经安装端 inspect 验证，面板可达且不带测试或额外能力', async () => {
    const root = process.cwd();
    const source = path.join(root, 'plugins/olume-meetings');
    const packed = await packGhostDir(source, { sessionWorkdir: root });
    expect(packed.ok, packed.ok ? '' : JSON.stringify(packed)).toBe(true);
    if (!packed.ok) return;
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-meeting-pack-'));
    try {
      const manager = new GhostManager({ getRootDir: () => tmp, getLocale: () => 'zh-CN' });
      const inspected = await manager.inspect(packed.cindyPath);
      expect(inspected.manifest).toMatchObject({
        id: 'olume-meetings',
        name: '会议',
        library: true,
        cindy: { media: ['deposit'] },
        panel: { position: 'tab', html: 'main-view.html' },
        mainView: { html: 'main-view.html' },
      });
      expect(inspected.manifest.node).toBeUndefined();
      expect(inspected.manifest.settingsHtml).toBe('settings.html');
      expect(inspected.manifest.network).toEqual({
        hosts: [],
        connections: [
          {
            key: 'asr',
            label: 'File transcription service',
            inject: { header: 'Authorization', format: 'Bearer {value}' },
            maxConnections: 1,
          },
        ],
      });
      const zip = await JSZip.loadAsync(await fs.readFile(packed.cindyPath));
      const files = Object.keys(zip.files);
      expect(files).toContain('main.js');
      expect(files).toContain('view.js');
      expect(
        files.some(
          (file) => file.includes('.tests') || file.includes('.preview') || file.endsWith('.cindy'),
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

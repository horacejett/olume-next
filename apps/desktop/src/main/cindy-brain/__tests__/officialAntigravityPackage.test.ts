import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import JSZip from 'jszip';
import { expect, it } from 'vitest';

import { isUserInstallReservedGhostId } from '../../../shared/ghost.js';
import { GhostManager } from '../GhostManager.js';
import { packGhostDir } from '../forge.js';

const source = fileURLToPath(new URL(
  '../../../../../../plugins/olume-antigravity', import.meta.url,
));

it('packages Antigravity with the approved engine identity and localized OLUME copy', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-antigravity-package-'));
  try {
    const project = path.join(root, 'source');
    await fs.cp(source, project, { recursive: true });
    const packed = await packGhostDir(project, { sessionWorkdir: root });
    if (!packed.ok) throw new Error(JSON.stringify(packed));

    const manager = new GhostManager({ getRootDir: () => root, getLocale: () => 'zh-CN' });
    const inspected = await manager.inspect(packed.cindyPath);
    if ('rejection' in inspected) throw new Error(JSON.stringify(inspected.rejection));
    expect(inspected.manifest).toMatchObject({
      id: 'cindy-antigravity-acp',
      name: 'Antigravity',
      version: '0.7.2',
      launch: 'resident',
      description: expect.stringContaining('OLUME'),
      node: { entry: 'worker.js', entries: ['agy-acp.js'], protocol: 'json-rpc-stdio' },
      harnesses: [{ id: 'agy', protocol: 'acp', entry: 'agy-acp.js' }],
    });
    expect(isUserInstallReservedGhostId(inspected.manifest.id)).toBe(true);

    const zip = await JSZip.loadAsync(await fs.readFile(packed.cindyPath));
    const files = Object.keys(zip.files);
    expect(files).toEqual(expect.arrayContaining([
      'LICENSE', 'NOTICE', 'main.js', 'worker.js', 'settings.html', 'resolve-agy.js', 'agy-acp.js',
    ]));
    expect(files).not.toContain('agy');
    for (const locale of ['en', 'zh-CN', 'ko', 'ja']) {
      const localized = zip.file(`locales/${locale}.json`);
      if (!localized) throw new Error(`Missing Antigravity localization: ${locale}`);
      expect(JSON.parse(await localized.async('text')).description).toContain('OLUME');
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

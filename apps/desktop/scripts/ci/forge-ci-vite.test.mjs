import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let tempRoot = '';

beforeAll(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-forge-ci-vite-'));
});

afterAll(() => {
  if (tempRoot) {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

describe('forge-ci-vite', () => {
  it('rejects missing renderer defines in a lazy production main chunk while allowing maps and literals', async () => {
    const dir = fs.mkdtempSync(path.join(tempRoot, 'capture-defines-'));
    const entry = path.join(dir, 'main.ts');
    fs.writeFileSync(entry, "export const load = () => import('./capture');");
    fs.writeFileSync(path.join(dir, 'capture.ts'), [
      "export const text = 'DESKTOP_CAPTURE_VITE_NAME';",
      'export const url = () => DESKTOP_CAPTURE_VITE_DEV_SERVER_URL || DESKTOP_CAPTURE_VITE_NAME;',
    ].join('\n'));
    const bundle = async renderer => {
      const plugin = new VitePlugin({
        build: [{ entry, config: fileURLToPath(new URL('../../vite.main.config.ts', import.meta.url)) }],
        renderer: renderer.map(name => ({ name })),
      });
      plugin.setDirectories(dir);
      plugin.isProd = true;
      const [cfg] = await plugin.configGenerator.getBuildConfigs();
      return build({ ...cfg, configFile: false, logLevel: 'silent', build: { ...cfg.build, write: false, sourcemap: 'hidden' } });
    };
    await expect(bundle(['main_window'])).rejects.toThrow(/DESKTOP_CAPTURE_VITE_(DEV_SERVER_URL|NAME)/);
    await expect(bundle(['main_window', 'desktop_capture'])).resolves.toBeDefined();
  });
});

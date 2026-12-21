import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const smoke = fileURLToPath(new URL('../../apps/desktop/scripts/smoke-packaged.mjs', import.meta.url));

for (const platform of ['darwin', 'linux']) {
  test(`打包验收使用独立目录，仅 macOS 隔离钥匙串（${platform}）`, { skip: process.platform === 'win32' }, t => {
    const out = mkdtempSync(join(tmpdir(), 'smoke-profile-'));
    t.after(() => rmSync(out, { recursive: true, force: true }));
    const exe = join(out, platform === 'darwin' ? 'Example.app/Contents/MacOS/Example' : 'Example');
    mkdirSync(dirname(exe), { recursive: true });
    writeFileSync(exe, `#!/usr/bin/env node
      console.log('argv=' + JSON.stringify(process.argv.slice(2)));
      console.log(JSON.stringify({ok:true, schema_version:1, tables:{sessions:0,messages:0,migration_meta:1},
        plugin_storage:{ownerGhostFound:true,ledgerInstalledAfterEmptySnapshot:true,optOutAfterEmptySnapshot:false}}));
    `, { mode: 0o755 });
    const result = execFileSync(process.execPath, [smoke, '--platform=' + platform, '--arch=arm64',
      '--out-dir=' + out, '--app-name=Example', '--plugin-storage'], { encoding: 'utf8' });
    const args = JSON.parse(result.match(/^argv=(.+)$/m)[1]);
    assert.ok(args.includes('--smoke-test') && args.includes('--smoke-plugin-storage'));
    assert.equal(args.includes('--use-mock-keychain'), platform === 'darwin');
    const dir = args.find(arg => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length);
    assert.match(dir, /xdt-smoke-/);
    assert.equal(existsSync(dir), false);
  });
}

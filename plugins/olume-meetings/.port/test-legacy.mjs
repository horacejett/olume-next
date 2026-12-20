// 在临时测试目录使用旧版 Bun 已安装的 React / IconPark，避免与 Next 的 React 混用。
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const port = dirname(fileURLToPath(import.meta.url));
if (!process.env.OLUME_LEGACY_ROOT) throw new Error('请设置 OLUME_LEGACY_ROOT 为已安装依赖的旧版仓库。');
const modules = resolve(process.env.OLUME_LEGACY_ROOT, 'apps/electron/node_modules');
const audit = resolve(port, '../../../.codex-audit/meeting-port-20261217');
mkdirSync(audit, { recursive: true });
const temporary = mkdtempSync(join(audit, 'legacy-test-'));
try {
  const legacy = join(temporary, '.port/legacy');
  cpSync(join(port, 'legacy'), legacy, { recursive: true });
  cpSync(join(port, '../settings-form.js'), join(temporary, 'settings-form.js'));
  symlinkSync(modules, join(legacy, 'node_modules'), 'junction');
  for (const cwd of [legacy, join(port, 'asr/src')])
    execFileSync('bun', ['test'], { cwd, stdio: 'inherit' });
} finally {
  rmSync(temporary, { recursive: true, force: true });
}

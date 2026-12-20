// 依赖按旧版 Bun 锁文件解析，只在开发构建时使用。运行包不引用本机源码或全局包。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { rmSync, readFileSync, writeFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const dir = dirname(fileURLToPath(import.meta.url));
const root = dirname(dir);
if (!process.env.OLUME_LEGACY_ROOT) throw new Error('请设置 OLUME_LEGACY_ROOT 为已按锁文件安装依赖的旧版仓库。');
const old = resolve(process.env.OLUME_LEGACY_ROOT);
const electron = join(old, 'apps/electron');
const modules = join(electron, 'node_modules');
const original = JSON.parse(readFileSync(join(dir, 'source.json'), 'utf8'));
const hash = (data) => createHash('sha256').update(data).digest('hex');
const mapping = {};
for (const [file, digest] of Object.entries(original.sha256)) {
  const source = execFileSync('git', ['show', original.commit + ':' + original.prefix + file], { cwd: old });
  if (hash(source) !== digest) throw new Error('旧版来源不匹配 ' + file);
  const current = readFileSync(join(dir, 'legacy', file));
  mapping[file] = { sha256: hash(current), mode: hash(current) === digest ? 'direct-port' : 'adapted-port' };
}
const defaults = { absWorkingDir: root, bundle: true, legalComments: 'inline', minify: true, metafile: true };
const browser = {
  ...defaults,
  format: 'esm', platform: 'browser', target: 'chrome112', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"', 'window.electronAPI': 'window.meetingAPI' },
  alias: {
    '@': join(dir, 'legacy/renderer'), 'node:crypto': join(dir, 'adapter/crypto.ts'),
    ...Object.fromEntries(['react','react-dom',...readdirSync(join(modules, '@radix-ui')).map((x) => '@radix-ui/' + x),'@icon-park/react','jotai','sonner','clsx','tailwind-merge',
      'class-variance-authority'].map((name) => [name, join(modules, name)])),
  },
};
const worker = await build({ ...defaults,
  entryPoints: ['.port/legacy/main/lib/meeting/meeting-recording.ts'], outfile: 'node/wav.cjs',
  platform: 'node', format: 'cjs', target: 'node22',
});
const summary = await build({ ...browser, entryPoints: ['.port/adapter/summary-core.ts'], outfile: 'ui/summary-core.js' });
const ui = await build({ ...browser, entryPoints: ['.port/adapter/workbench.tsx', '.port/adapter/recorder.tsx'], outdir: 'ui' });

const sources = new Set();
const licenses = new Map();
for (const meta of [worker.metafile, summary.metafile, ui.metafile]) {
  for (const [file, output] of Object.entries(meta.outputs)) {
    for (const [input, used] of Object.entries(output.inputs)) {
      if (!used.bytesInOutput) continue;
      if (input.startsWith('.port/legacy/')) {
        const key = input.slice('.port/legacy/'.length);
        sources.add(key);
        if (mapping[key]) (mapping[key].outputs ??= []).push(file);
        continue;
      }
      if (!input.includes('node_modules/')) continue;
      const path = realpathSync(join(root, input));
      const match = path.match(/^(.+\/node_modules\/(?:@[^/]+\/)?[^/]+)\//);
      if (!match) throw new Error('缺少依赖标识 ' + input);
      const folder = match[1];
      const { name, version, license, author } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
      const id = name + '@' + version;
      if (licenses.has(id)) continue;
      const notice = readdirSync(folder).find((file) => /^licen[cs]e(?:\..*)?$/i.test(file));
      if (!notice && !(license === 'MIT' && typeof author === 'string')) throw new Error('缺少许可 ' + id);
      // 个别 MIT 包没有单列文件，沿用包里的作者信息与 MIT 标准全文。
      const text = notice ? readFileSync(join(folder, notice), 'utf8')
        : readFileSync(join(modules, 'react/LICENSE'), 'utf8').replace(/^Copyright.*$/m, 'Copyright (c) ' + author);
      licenses.set(id, id + ' (' + license + ')\n' + text);
    }
  }
}
for (const file of ['MeetingView', 'MeetingFocusView', 'MeetingHistoryView', 'MeetingDetailView',
  'MeetingRuntimeProvider', 'MeetingTranscriptList', 'MeetingAudioPlayer', 'MeetingImportDialog', 'MeetingCapsule']) {
  if (!sources.has('renderer/components/meeting/' + file + '.tsx')) throw new Error('旧版会议组件未打入 ' + file);
}
writeFileSync(join(root, 'ui/LICENSES.txt'), [...licenses.values()].sort().join('\n\n'));
writeFileSync(join(dir, 'mapping.json'), JSON.stringify(mapping, null, 2) + '\n');

const theme = readFileSync(join(dir, 'legacy/renderer/styles/globals.css'), 'utf8');
const css = theme.slice(0, theme.indexOf('  /* ===== 特殊风格主题')) + '\n}\n' + readFileSync(join(root, 'ui/workbench.css'), 'utf8') + '\n' + readFileSync(join(dir, 'shell.css'), 'utf8');
execFileSync(join(modules, '.bin/tailwindcss'), ['-c', join(electron, 'tailwind.config.js'),
  '--content', '.port/legacy/renderer/**/*.tsx,.port/adapter/**/*.tsx,.port/adapter/**/*.ts', '-i', '-', '-o', 'ui/workbench.css', '--minify'],
  { input: css, cwd: root, env: { ...process.env, BROWSERSLIST_IGNORE_OLD_DATA: 'true' } });
rmSync(join(root, 'ui/recorder.css'), { force: true });
execFileSync(process.execPath, [join(dir, 'asr/build.mjs')], { cwd: root, stdio: 'inherit' });

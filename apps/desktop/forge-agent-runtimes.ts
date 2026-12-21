import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  BUNDLED_RUNTIME_LAYOUT, bundledRuntimeFiles, findBundledRuntime, type BundledRuntimeKind,
} from './src/main/agent-binaries/bundled-runtime';

const bundledKinds = Object.keys(BUNDLED_RUNTIME_LAYOUT) as BundledRuntimeKind[];

/** 固定版本先经现有 ensure 校验，再把目标架构完整目录加入安装包。 */
export function stageAgentRuntimes(desktopDir: string, platformKey: string): void {
  const repoRoot = path.resolve(desktopDir, '..', '..');
  const result = spawnSync(process.execPath, [
    path.join(repoRoot, 'scripts', 'ensure-agent-binaries.mjs'),
    '--kinds=claude,codex,pi', `--platform=${platformKey}`,
  ], { cwd: repoRoot, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`无法准备安装包内核：${platformKey}`);

  const destination = path.join(desktopDir, 'resources', 'tools', 'agent-runtimes');
  fs.rmSync(destination, { recursive: true, force: true });
  const versions: Partial<Record<BundledRuntimeKind, string>> = {};
  for (const kind of bundledKinds) {
    const source = path.join(repoRoot, 'apps', BUNDLED_RUNTIME_LAYOUT[kind].source, platformKey);
    const version = fs.readFileSync(path.join(source, '.version'), 'utf8').trim();
    if (!version) throw new Error(`安装包内核缺少版本：${kind}`);
    for (const file of bundledRuntimeFiles(kind, platformKey)) {
      if (!fs.statSync(path.join(source, file)).isFile()) throw new Error(`安装包内核缺少文件：${kind}/${file}`);
    }
    fs.cpSync(source, path.join(destination, kind), { recursive: true });
    // 离线安装包随应用签名。只在构建目录补齐启动器，不改原包或已签名的应用。
    if (kind === 'codex' && !platformKey.startsWith('win32-')) {
      const cli = path.join(destination, kind, 'codex-path', 'codex');
      if (!fs.existsSync(cli)) {
        fs.copyFileSync(path.join(repoRoot, 'tools', 'codex-package', 'codex-path-launcher.sh'), cli, fs.constants.COPYFILE_EXCL);
        fs.chmodSync(cli, 0o755);
      }
    }
    versions[kind] = version;
  }
  // 签名会改变 Mach-O 字节；输入完整性由 ensure 校验，签名后由应用代码签名保护。
  fs.writeFileSync(path.join(destination, 'manifest.json'), JSON.stringify({ platformKey, versions }, null, 2));
  console.log(`[forge:prePackage] 已加入完整 Agent 内核：${platformKey}`);
}

/** 在 makers 生成分发文件前，按真实启动入口检查复制后的产物。 */
export function verifyPackagedAgentRuntimes(
  stagedResources: string,
  packagedResources: string,
  platformKey: string,
): void {
  for (const kind of bundledKinds) {
    const staged = findBundledRuntime(stagedResources, platformKey, kind);
    const packaged = findBundledRuntime(packagedResources, platformKey, kind);
    if (kind === 'codex' && !platformKey.startsWith('win32-')) {
      fs.accessSync(path.join(packagedResources, 'tools', 'agent-runtimes', 'codex', 'codex-path', 'codex'), fs.constants.X_OK);
    }
    if (!staged || !packaged || packaged.version !== staged.version) {
      throw new Error(`[forge:postPackage] 安装包内核缺失或版本不符：${platformKey} ${kind}`);
    }
  }
}

import fs from 'node:fs';
import path from 'node:path';

/** 打包与启动共用目录契约，目录型内核必须保留旁侧资源。 */
export const BUNDLED_RUNTIME_LAYOUT = {
  'claude-code': { source: 'claude-code-bin', executable: 'claude', companions: [] },
  codex: {
    source: 'codex-package-bin', executable: 'bin/codex',
    companions: ['codex-package.json', 'bin/codex-code-mode-host', 'codex-path/rg'],
  },
  pi: {
    source: 'pi-bin', executable: 'pi',
    companions: ['photon_rs_bg.wasm', 'theme/dark.json', 'theme/light.json', 'theme/theme-schema.json'],
  },
} as const;

export type BundledRuntimeKind = keyof typeof BUNDLED_RUNTIME_LAYOUT;

interface BundledRuntimeManifest {
  platformKey?: unknown;
  versions?: Partial<Record<BundledRuntimeKind, unknown>>;
}

export function bundledRuntimeFiles(kind: BundledRuntimeKind, platformKey: string): string[] {
  const layout = BUNDLED_RUNTIME_LAYOUT[kind];
  return [layout.executable, ...layout.companions].map((file) =>
    platformKey.startsWith('win32-') && !path.extname(file) ? `${file}.exe` : file,
  );
}

/** 只读取本应用资源，不搜索开发目录、PATH 或其它应用的数据。 */
export function findBundledRuntime(
  resourcesPath: string | undefined,
  platformKey: string,
  kind: BundledRuntimeKind,
  onMissing?: (filename: string) => void,
): { binaryPath: string; version: string } | null {
  if (!resourcesPath) return null;
  const root = path.join(resourcesPath, 'tools', 'agent-runtimes');
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8')) as BundledRuntimeManifest;
    const version: unknown = manifest.versions?.[kind];
    if (manifest.platformKey !== platformKey || typeof version !== 'string' || !version) return null;
    const files = bundledRuntimeFiles(kind, platformKey).map((file) => path.join(root, kind, file));
    const missing = files.find((file) => !fs.statSync(file, { throwIfNoEntry: false })?.isFile());
    if (missing) {
      onMissing?.(path.basename(missing));
      return null;
    }
    fs.accessSync(files[0], fs.constants.X_OK);
    return { binaryPath: files[0], version };
  } catch {
    return null;
  }
}

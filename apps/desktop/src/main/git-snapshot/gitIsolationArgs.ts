// Git 只读检查与快照共享隔离参数。这里不加载工作树服务或创建子进程。
function canonicalGitConfigKey(key: string): string {
  const firstDot = key.indexOf('.');
  if (firstDot === -1) return key.toLowerCase();
  const lastDot = key.lastIndexOf('.');
  if (firstDot === lastDot) return key.toLowerCase();
  return `${key.slice(0, firstDot).toLowerCase()}.${key.slice(firstDot + 1, lastDot)}.${key.slice(lastDot + 1).toLowerCase()}`;
}

const STATIC_ISOLATION_DRIVER_OVERRIDES: readonly (readonly [string, string])[] = [
  ['filter.lfs.clean', ''],
  ['filter.lfs.smudge', ''],
  ['filter.lfs.process', ''],
  ['filter.lfs.required', 'false'],
  ['diff.external', ''],
];

const STATIC_ISOLATION_DRIVER_KEYS: ReadonlySet<string> = new Set(
  STATIC_ISOLATION_DRIVER_OVERRIDES.map(([key]) => canonicalGitConfigKey(key)),
);

function isExecutableDriverKey(key: string): boolean {
  return (
    /^diff\.external$/i.test(key) ||
    /^filter\..*\.(?:clean|smudge|process|required)$/is.test(key) ||
    /^diff\..*\.(?:textconv|command)$/is.test(key) ||
    /^merge\..*\.driver$/is.test(key)
  );
}

export class SnapshotGitIsolationError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = 'SnapshotGitIsolationError';
    if (options?.cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = options.cause;
    }
  }
}

function toGitConfigPath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

export function snapshotGitIsolationArgs(hooksPath: string): string[] {
  return [
    '-c',
    `core.hooksPath=${toGitConfigPath(hooksPath)}`,
    '-c',
    'core.fsmonitor=',
    '-c',
    'core.useBuiltinFSMonitor=false',
    ...STATIC_ISOLATION_DRIVER_OVERRIDES.flatMap(([key, value]) => ['-c', `${key}=${value}`]),
  ];
}

function overrideValue(key: string): string {
  return /\.required$/i.test(key) ? 'false' : '';
}

export function gitDriverIsolationArgs(stdout: string): string[] {
  const overrides = new Map<string, string>();
  for (const key of stdout.split('\0')) {
    if (!key || !isExecutableDriverKey(key)) continue;
    const canonical = canonicalGitConfigKey(key);
    if (/[=\r\n\uFFFD]/.test(canonical)) {
      throw new SnapshotGitIsolationError(
        'snapshot git isolation cannot safely override an executable driver key containing "=", line breaks, or non-UTF-8 bytes; aborting automatic snapshot',
      );
    }
    if (STATIC_ISOLATION_DRIVER_KEYS.has(canonical)) continue;
    overrides.set(canonical, overrideValue(canonical));
  }
  const args: string[] = [];
  for (const [key, value] of overrides) {
    args.push('-c', `${key}=${value}`);
  }
  return args;
}

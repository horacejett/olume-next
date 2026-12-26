import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, opendir } from 'node:fs/promises';
import path from 'node:path';
import type { Reason, ScanLimits } from './types.js';

export const DEFAULT_LIMITS: Readonly<ScanLimits> = {
  maxFileBytes: 16 * 1024 * 1024,
  maxTotalBytes: 128 * 1024 * 1024,
  maxFiles: 2_000,
  maxEntries: 5_000,
  maxItems: 20_000,
  maxLineBytes: 512 * 1024,
  maxLines: 100_000,
  maxJsonDepth: 32,
};

export class ReadFailure extends Error {
  constructor(readonly reason: Reason) {
    super(reason);
  }
}

export function safeReason(error: unknown): Reason {
  if (error instanceof ReadFailure) return error.reason;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === 'ENOENT') return 'MISSING_FILE';
  if (code === 'ELOOP') return 'SYMLINK_REJECTED';
  return 'READ_FAILED';
}

export function resolveLimits(input: Partial<ScanLimits> = {}): ScanLimits {
  const result = { ...DEFAULT_LIMITS };
  for (const key of Object.keys(result) as (keyof ScanLimits)[]) {
    const value = input[key] ?? result[key];
    if (!Number.isSafeInteger(value) || value < 1 || value > result[key])
      throw new ReadFailure('LIMIT_EXCEEDED');
    result[key] = value;
  }
  return result;
}

export function safeSegment(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[a-zA-Z0-9_.-]{1,128}$/.test(value) &&
    value !== '.' &&
    value !== '..' &&
    !value.endsWith('.') &&
    !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(value)
  );
}

function stamp(stat: BigIntStats): string {
  return [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

function identity(stat: BigIntStats): string {
  return [stat.dev, stat.ino, stat.mode, stat.birthtimeNs].join(':');
}

/** 不依赖 Electron 或旧版服务；所有文件句柄只读，所有错误只返回固定原因码。 */
export class ReadOnlySource {
  bytesRead = 0;
  private operations = 0;
  private readonly piFolders = new Set<string>();
  private readonly observed = new Map<string, string | null>();
  private readonly ancestors = new Map<string, string>();

  constructor(
    readonly root: string,
    readonly limits: ScanLimits,
    private readonly signal?: AbortSignal,
  ) {}

  check(): void {
    if (this.signal?.aborted) throw new ReadFailure('CANCELLED');
  }

  async initialize(): Promise<void> {
    this.check();
    // 必须在任何文件系统操作前拒绝 UNC、设备、URI 和隐式 HOME / cwd 解析。
    if (
      typeof this.root !== 'string' ||
      !path.isAbsolute(this.root) ||
      /^[\\/]{2}/.test(this.root) ||
      /\p{Cc}/u.test(this.root) ||
      /^(?:[a-z]+:\/\/|\/dev(?:\/|$)|\/proc(?:\/|$))/i.test(this.root) ||
      (process.platform !== 'win32' && this.root.includes('\\')) ||
      (process.platform === 'win32' && this.root.slice(2).includes(':')) ||
      this.root.split(/[\\/]/).some((part) => part === '..')
    )
      throw new ReadFailure('INVALID_SOURCE_PATH');
    if (/\.olume-(backup|share)$/i.test(this.root)) throw new ReadFailure('ARCHIVE_NOT_SUPPORTED');
    let cursor = path.resolve(this.root);
    const paths: string[] = [];
    while (true) {
      paths.unshift(cursor);
      const parent = path.dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
    }
    for (const entry of paths) {
      const stat = await lstat(entry, { bigint: true });
      if (stat.isSymbolicLink()) throw new ReadFailure('SYMLINK_REJECTED');
      if (!stat.isDirectory()) throw new ReadFailure('SOURCE_NOT_DIRECTORY');
      this.ancestors.set(entry, identity(stat));
    }
  }

  private async inspect(relative: string): Promise<BigIntStats> {
    this.check();
    if (++this.operations > this.limits.maxFiles * 10) throw new ReadFailure('LIMIT_EXCEEDED');
    const parts = relative.split('/');
    // Pi 的第三级目录由 cwd 编码，可带中文和空格。只接受本次从该任务下枚举到的原名。
    const knownPiFolder = this.piFolders.has(parts.slice(0, 3).join('/'));
    if (!parts.length || parts.some((part, index) => !(knownPiFolder && index === 2) && !safeSegment(part)))
      throw new ReadFailure('PATH_REJECTED');
    for (const [entry, expected] of this.ancestors) {
      const current = await lstat(entry, { bigint: true });
      if (current.isSymbolicLink() || identity(current) !== expected)
        throw new ReadFailure('SOURCE_CHANGED');
    }
    let cursor = this.root;
    let stat: BigIntStats | undefined;
    for (let index = 0; index < parts.length; index++) {
      cursor = path.join(cursor, parts[index]);
      stat = await lstat(cursor, { bigint: true });
      if (stat.isSymbolicLink()) throw new ReadFailure('SYMLINK_REJECTED');
      if (!stat.isDirectory() && !stat.isFile()) throw new ReadFailure('SPECIAL_FILE_REJECTED');
      if (index < parts.length - 1 && !stat.isDirectory()) throw new ReadFailure('PATH_REJECTED');
    }
    if (!stat) throw new ReadFailure('PATH_REJECTED');
    return stat;
  }

  async stat(relative: string): Promise<BigIntStats> {
    if (this.observed.size >= this.limits.maxFiles && !this.observed.has(relative))
      throw new ReadFailure('LIMIT_EXCEEDED');
    try {
      const stat = await this.inspect(relative);
      const previous = this.observed.get(relative);
      if (this.observed.has(relative) && previous !== stamp(stat))
        throw new ReadFailure('SOURCE_CHANGED');
      this.observed.set(relative, stamp(stat));
      return stat;
    } catch (error) {
      if (safeReason(error) === 'MISSING_FILE') {
        if (this.observed.has(relative) && this.observed.get(relative) !== null)
          throw new ReadFailure('SOURCE_CHANGED');
        this.observed.set(relative, null);
      }
      throw error;
    }
  }

  async read(relative: string): Promise<string> {
    const bytes = await this.readBytes(relative);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new ReadFailure('INVALID_JSON');
    }
  }

  async readBytes(relative: string): Promise<Buffer> {
    const before = await this.stat(relative);
    if (!before.isFile()) throw new ReadFailure('SPECIAL_FILE_REJECTED');
    if (before.nlink > 1n) throw new ReadFailure('PATH_REJECTED');
    const size = Number(before.size);
    if (size > this.limits.maxFileBytes || size + this.bytesRead > this.limits.maxTotalBytes)
      throw new ReadFailure('LIMIT_EXCEEDED');
    const handle = await open(
      path.join(this.root, ...relative.split('/')),
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      if (stamp(await handle.stat({ bigint: true })) !== stamp(before))
        throw new ReadFailure('SOURCE_CHANGED');
      const buffer = Buffer.alloc(size + 1);
      let used = 0;
      while (used < buffer.length) {
        this.check();
        const { bytesRead } = await handle.read(
          buffer,
          used,
          Math.min(64 * 1024, buffer.length - used),
          used,
        );
        if (!bytesRead) break;
        used += bytesRead;
        this.bytesRead += bytesRead;
        if (this.bytesRead > this.limits.maxTotalBytes) throw new ReadFailure('LIMIT_EXCEEDED');
      }
      if (used !== size || stamp(await handle.stat({ bigint: true })) !== stamp(before))
        throw new ReadFailure('SOURCE_CHANGED');
      await this.stat(relative);
      return buffer.subarray(0, used);
    } finally {
      await handle.close();
    }
  }

  async list(relative: string): Promise<string[]> {
    const before = await this.stat(relative);
    if (!before.isDirectory()) throw new ReadFailure('SPECIAL_FILE_REJECTED');
    const entries: string[] = [];
    const directory = await opendir(path.join(this.root, ...relative.split('/')));
    for await (const entry of directory) {
      this.check();
      if (entries.length >= this.limits.maxEntries) throw new ReadFailure('LIMIT_EXCEEDED');
      entries.push(entry.name);
    }
    await this.stat(relative);
    const [root, id, extra] = relative.split('/');
    if (root === 'agent-pi-sessions' && safeSegment(id) && extra === undefined) {
      for (const name of entries) {
        if (/^--[^/\\:*?"<>|\p{Cc}]*--$/u.test(name)) this.piFolders.add(relative + '/' + name);
      }
    }
    return entries.sort();
  }

  /** 复查元数据；不是跨文件一致快照，也不抵抗有权限伪造元数据的并发写入者。 */
  async verify(): Promise<void> {
    for (const [relative, expected] of this.observed) {
      try {
        if (stamp(await this.inspect(relative)) !== expected)
          throw new ReadFailure('SOURCE_CHANGED');
      } catch (error) {
        if (expected === null && safeReason(error) === 'MISSING_FILE') continue;
        if (safeReason(error) === 'CANCELLED' || safeReason(error) === 'LIMIT_EXCEEDED')
          throw error;
        throw new ReadFailure('SOURCE_CHANGED');
      }
    }
  }
}

export function parseJson(text: string, maxDepth: number): unknown {
  // 解析前按 JSON 字符串转义规则限制深度，避免递归校验先耗尽调用栈。
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (const char of text) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{' || char === '[') {
      if (++depth > maxDepth) throw new ReadFailure('LIMIT_EXCEEDED');
    } else if (char === '}' || char === ']') depth--;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ReadFailure('INVALID_JSON');
  }
}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

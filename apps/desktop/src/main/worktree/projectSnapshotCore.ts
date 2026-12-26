import { lstat } from 'node:fs/promises';
import { devNull } from 'node:os';
import nodePath from 'node:path';
import { isReviewSensitiveCredentialPath } from '@cindy/maker-core';
import {
  gitDriverIsolationArgs,
  snapshotGitIsolationArgs,
} from '../git-snapshot/gitIsolationArgs.js';
import {
  currentPathEnv,
  isPathEnvCwdIndependent,
  resolveExistingDirectory,
} from './existingDirectory.js';
import { GitExecError, gitExec } from './gitExec.js';

const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const maxBytes = 24 * 1024;
const maxReadItemBytes = 12 * 1024;
const maxFileBytes = 4 * 1024 * 1024;
type Item =
  | { sha: string; subject: string }
  | { path: string; status: string }
  | { branch: string }
  | { path: string; kind: 'file' | 'directory' }
  | { path: string; line: number; text: string; part?: number };

function safePath(value: string): boolean {
  if (Buffer.byteLength(value) > 2048 || /[\\:\p{Cc}\p{Cf}\uFFFD]/u.test(value)) return false;
  if (
    value.split('/').some((part) => !part || /[. ]$/.test(part) || /^(?:\.git|git~1)$/i.test(part))
  )
    return false;
  return !isReviewSensitiveCredentialPath('/' + value);
}

function pageNumber(value: unknown, fallback: number, min: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min)
    throw new Error('Invalid snapshot page');
  return value;
}

function* entries(output: string, directory: string) {
  for (const entry of output.split('\0')) {
    const match = /^(040000 tree|100(?:644|755) blob) ([a-f0-9]+)\t(.+)$/.exec(entry);
    if (!match || !sha.test(match[2])) continue;
    const path = directory ? directory + '/' + match[3] : match[3];
    if (safePath(path)) yield { path, oid: match[2], directory: match[1] === '040000 tree' };
  }
}

function sanitizeLine(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}]/gu, ' ');
}

function snippet(text: string, match: number): string {
  let start = Math.max(0, match - 240);
  // 两端都不能切开 UTF-16 代理对。
  if (start > 0 && (text.codePointAt(start - 1) ?? 0) > 0xffff) start--;
  const end = clampChunkEnd(text, start, start + 1024);
  return (start ? '…' : '') + sanitizeLine(text.slice(start, end)) + (end < text.length ? '…' : '');
}

function clampChunkEnd(value: string, start: number, end: number): number {
  const minEnd = start + ((value.codePointAt(start) ?? 0) > 0xffff ? 2 : 1);
  const clamped = Math.min(value.length, Math.max(minEnd, end));
  if (clamped >= value.length || clamped <= minEnd) return clamped;
  const last = value.charCodeAt(clamped - 1);
  const next = value.charCodeAt(clamped);
  return last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff
    ? clamped - 1
    : clamped;
}

function* chunkLine(path: string, line: number, text: string): Generator<Item> {
  const clean = sanitizeLine(text);
  const whole: Item = { path, line, text: clean };
  if (Buffer.byteLength(JSON.stringify(whole)) <= maxReadItemBytes) {
    yield whole;
    return;
  }
  let pos = 0;
  let part = 1;
  while (pos < clean.length) {
    let end = clampChunkEnd(clean, pos, pos + maxReadItemBytes);
    let chunk = clean.slice(pos, end);
    let size = Buffer.byteLength(JSON.stringify({ path, line, part, text: chunk }));
    while (size > maxReadItemBytes && end > pos + 1) {
      const nextEnd = Math.floor(pos + (end - pos) * ((maxReadItemBytes * 0.9) / size));
      const shrunk = clampChunkEnd(clean, pos, nextEnd < end ? nextEnd : end - 1);
      end = shrunk < end ? shrunk : Math.max(pos + 1, end - 1);
      chunk = clean.slice(pos, end);
      size = Buffer.byteLength(JSON.stringify({ path, line, part, text: chunk }));
    }
    yield { path, line, part: part++, text: chunk };
    pos = end;
  }
}

function* matchingLines(
  output: string,
  commit: string,
  query: string,
  scope: string,
): Generator<Item> {
  for (let from = 0; from < output.length;) {
    const separator = output.indexOf('\0', from);
    const body = output.indexOf('\0', separator + 1);
    const end = output.indexOf('\n', body + 1);
    if (separator < 0 || body < 0 || end < 0) throw new Error('Invalid snapshot match');
    const name = output.slice(from, separator);
    const line = Number(output.slice(separator + 1, body));
    const text = output.slice(body + 1, end);
    from = end + 1;
    if (
      !name.startsWith(commit + ':') ||
      !Number.isSafeInteger(line) ||
      line < 1 ||
      text.includes('\0')
    )
      continue;
    const path = name.slice(commit.length + 1);
    const index = text.indexOf(query);
    if (
      index === -1 ||
      !safePath(path) ||
      (scope && path !== scope && !path.startsWith(scope + '/'))
    )
      continue;
    yield { path, line, text: snippet(text, index) };
  }
}

function* readLines(path: string, source: string): Generator<Item> {
  if (source.includes('\0') || source.includes('\uFFFD'))
    throw new Error('Snapshot file is not UTF-8 text');
  let line = 0;
  for (let start = 0; start < source.length;) {
    const end = source.indexOf('\n', start);
    const text = source.slice(start, end === -1 ? undefined : end).replace(/\r$/, '');
    yield* chunkLine(path, ++line, text);
    if (end === -1) break;
    start = end + 1;
  }
}

function* changes(output: string): Generator<Item> {
  const fields = output.split('\0');
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const header = /^:(\d{6}) (\d{6}) [a-f0-9]+ [a-f0-9]+ ([AMD])$/.exec(fields[i]);
    const path = fields[i + 1];
    if (!header || !safePath(path)) continue;
    if ([header[1], header[2]].every((mode) => ['000000', '100644', '100755'].includes(mode))) {
      yield { path, status: header[3] };
    }
  }
}

const snapshotUnavailable = 'Project snapshot unavailable or too large. Narrow the path or query.';

/** 主项目必须直接持有 Git 元数据。不要接受指向其他仓库的工作树、符号链接或替代对象库。 */
async function assertMainRepository(root: string): Promise<void> {
  const invalid = new Error('Invalid project snapshot repository');
  const metadata = nodePath.join(root, '.git');
  for (const name of ['.', 'objects', 'refs']) {
    const directory = nodePath.join(metadata, name);
    const stat = await lstat(directory).catch(() => undefined);
    if (!stat?.isDirectory()) throw invalid;
  }
  for (const name of ['commondir', 'objects/info/alternates']) {
    const exists = await lstat(nodePath.join(metadata, name)).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw invalid;
      },
    );
    if (exists) throw invalid;
  }
}

/** 复用本机 Git 入口；快照只允许读取已登记的本地仓库，不能继承外部的仓库定位与配置。 */
async function snapshotGit(baseRepo: string, assertBeforeSpawn?: () => void) {
  // pnpm 在 PATH 中加入相对目录。只保留不随工作目录变化的搜索路径。
  const gitPath = currentPathEnv()
    .split(nodePath.delimiter)
    .filter((dir) => isPathEnvCwdIndependent(dir))
    .join(nodePath.delimiter);
  if (
    typeof baseRepo !== 'string' ||
    !nodePath.isAbsolute(baseRepo) ||
    /^[\\/]{2}/.test(baseRepo) ||
    !gitPath
  ) {
    throw new Error('Invalid project snapshot repository');
  }
  const root = await resolveExistingDirectory(baseRepo);
  if (!root) throw new Error('Invalid project snapshot repository');
  await assertMainRepository(root);

  const deadlineAtMs = performance.now() + 30_000;
  const nullDevice = process.platform === 'win32' ? 'NUL' : devNull;
  const prefix = [
    '--no-pager',
    '--literal-pathspecs',
    '--no-replace-objects',
    '-c',
    'gc.auto=0',
    '-c',
    'maintenance.auto=false',
    ...snapshotGitIsolationArgs(nullDevice),
  ];
  const git = async (argv: string[], maxBuffer?: number): Promise<string> => {
    // gitExec 合并进程环境，需要显式清空本次调用继承到的 Git 变量。
    const extraEnv: Record<string, string | undefined> = {};
    for (const name of Object.keys(process.env)) {
      if (/^GIT_/i.test(name)) extraEnv[name] = undefined;
    }
    try {
      const result = await gitExec([...prefix, ...argv], root, {
        repairSafeDirectory: false,
        assertBeforeSpawn,
        deadlineAtMs,
        maxBuffer,
        extraEnv: {
          ...extraEnv,
          PATH: gitPath,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: nullDevice,
          GIT_ATTR_NOSYSTEM: '1',
          GIT_CEILING_DIRECTORIES: nodePath.dirname(root),
          GIT_OPTIONAL_LOCKS: '0',
          GIT_TERMINAL_PROMPT: '0',
          GIT_NO_LAZY_FETCH: '1',
          GIT_ALLOW_PROTOCOL: '',
        },
      });
      return result.stdout;
    } catch (error) {
      if (
        argv[0] === 'grep' &&
        error instanceof GitExecError &&
        error.exitCode === 1 &&
        !error.stderr
      )
        return '';
      throw new Error(snapshotUnavailable);
    }
  };
  const summary = await git(['rev-parse', '--show-toplevel', '--show-object-format=storage']);
  const [top, format] = summary.split(/\r?\n/);
  if (!top || nodePath.relative(root, top) !== '' || (format !== 'sha1' && format !== 'sha256')) {
    throw new Error('Invalid project snapshot repository');
  }
  // isolatedGitExec 会新建钩子目录。只读查询复用同一组隔离参数，钩子路径指向空设备。
  const keys = await git(['config', '--null', '--name-only', '--list']);
  try {
    prefix.push(...gitDriverIsolationArgs(keys));
  } catch {
    throw new Error(snapshotUnavailable);
  }
  return { git, oidLength: format === 'sha256' ? 64 : 40 };
}

/** 首次固定菜单所选的分支。用户输入只参与完整匹配，禁止作为 Git 修订表达式执行。 */
export async function resolveProjectSnapshotCommit(
  baseRepo: string,
  branch: string,
  assertBeforeSpawn?: () => void,
): Promise<string> {
  if (
    typeof branch !== 'string' ||
    !branch ||
    branch.startsWith('-') ||
    !safePath(branch) ||
    sha.test(branch)
  ) {
    throw new Error('Invalid project snapshot branch');
  }
  const { git, oidLength } = await snapshotGit(baseRepo, assertBeforeSpawn);
  let commit: string | undefined;
  if (branch === 'HEAD') {
    commit = (await git(['show-ref', '--head', '--hash', '--verify', 'HEAD'])).trim();
  } else {
    const refs = await git([
      '-c',
      'core.warnAmbiguousRefs=true',
      'for-each-ref',
      '--format=%(refname)%09%(objectname)%09%(symref)%09%(refname:short)',
      'refs/heads/',
      'refs/remotes/',
    ]);
    for (const row of refs.split('\n')) {
      const [name, oid, symbolic, display] = row.split('\t');
      if (name !== branch && display !== branch) continue;
      if (symbolic || commit !== undefined) throw new Error('Ambiguous project snapshot branch');
      commit = oid;
    }
  }
  if (
    !commit ||
    commit.length !== oidLength ||
    !sha.test(commit) ||
    (await git(['cat-file', '-t', commit])).trim() !== 'commit'
  ) {
    throw new Error('Invalid project snapshot branch');
  }
  return commit;
}

// 移植自 Cindy v0.1.206 #24940。只读固定提交内的内容，历史查询仅允许沿祖先回溯。
export async function readProjectSnapshot(
  baseRepo: string,
  commit: string,
  operation: string,
  args: Record<string, unknown>,
  assertBeforeSpawn?: () => void,
): Promise<string> {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('Invalid project snapshot request');
  }
  const search = operation === 'snapshot_search';
  const history = ['snapshot_log', 'snapshot_show', 'snapshot_branches'].includes(operation);
  const target = history && args.sha !== undefined ? args.sha : commit;
  const fields = [history ? 'sha' : 'path', 'limit', 'offset'];
  if (search) fields.push('query');
  if (
    typeof commit !== 'string' ||
    !sha.test(commit) ||
    typeof target !== 'string' ||
    !sha.test(target) ||
    target.length !== commit.length ||
    (!history && !search && operation !== 'snapshot_list' && operation !== 'snapshot_read') ||
    Object.keys(args).some((key) => !fields.includes(key))
  ) {
    throw new Error('Invalid project snapshot request');
  }
  const path = args.path === undefined || args.path === '.' ? '' : args.path;
  if (
    typeof path !== 'string' ||
    (path && !safePath(path)) ||
    (!path && operation === 'snapshot_read')
  ) {
    throw new Error('Invalid project snapshot path');
  }
  const limit = Math.min(200, pageNumber(args.limit, 80, 1));
  const offset = pageNumber(args.offset, 0, 0);
  const { git, oidLength } = await snapshotGit(baseRepo, assertBeforeSpawn);
  if (commit.length !== oidLength || (await git(['cat-file', '-t', commit])).trim() !== 'commit')
    throw new Error('Snapshot requires a commit');
  if (target !== commit) {
    if ((await git(['cat-file', '-t', target])).trim() !== 'commit')
      throw new Error('Snapshot requires a commit');
    await git(['merge-base', '--is-ancestor', target, commit]);
  }
  let result: Iterable<Item>;
  let skip = offset;
  if (operation === 'snapshot_log') {
    if (offset > 2_147_483_647) throw new Error('Invalid snapshot page');
    const log = await git([
      'log',
      '--no-patch',
      '--no-color',
      '--no-decorate',
      '--no-notes',
      '--no-show-signature',
      '--encoding=UTF-8',
      '--format=%H%x09%s',
      '--skip=' + offset,
      '--max-count=' + (limit + 1),
      target,
      '--',
    ]);
    skip = 0;
    result = (function* (): Generator<Item> {
      for (const line of log.split('\n')) {
        const oid = line.slice(0, commit.length);
        if (sha.test(oid) && line[commit.length] === '\t')
          yield { sha: oid, subject: snippet(line.slice(commit.length + 1), 0) };
      }
    })();
  } else if (operation === 'snapshot_show') {
    const raw = await git(['cat-file', 'commit', target], maxFileBytes);
    const parent = raw.split('\n', 2)[1];
    const revisions = [target];
    if (parent?.startsWith('parent ')) {
      const oid = parent.slice(7);
      if (!sha.test(oid) || oid.length !== commit.length)
        throw new Error('Invalid snapshot parent');
      await git(['merge-base', '--is-ancestor', oid, target]);
      revisions.unshift(oid);
    }
    result = changes(
      await git([
        'diff-tree',
        '--root',
        '--no-commit-id',
        '-r',
        '--raw',
        '-z',
        '--no-renames',
        '--no-ext-diff',
        '--no-textconv',
        '--ignore-submodules=all',
        ...revisions,
        '--',
      ]),
    );
  } else if (operation === 'snapshot_branches') {
    const refs = await git([
      'for-each-ref',
      '--format=%(refname:strip=2)',
      '--sort=refname',
      '--contains',
      target,
      'refs/heads/',
    ]);
    result = (function* (): Generator<Item> {
      for (const branch of refs.split('\n')) if (safePath(branch)) yield { branch };
    })();
  } else if (operation === 'snapshot_list') {
    const tree = await git(['ls-tree', '-z', path ? commit + ':' + path : commit]);
    result = (function* (): Generator<Item> {
      for (const entry of entries(tree, path))
        yield { path: entry.path, kind: entry.directory ? 'directory' : 'file' };
    })();
  } else if (operation === 'snapshot_read') {
    const tree = await git(['ls-tree', '-z', commit, '--', path]);
    const file = [...entries(tree, '')].find((entry) => entry.path === path && !entry.directory);
    if (!file) throw new Error('Snapshot file not found');
    result = readLines(path, await git(['cat-file', 'blob', file.oid], maxFileBytes));
  } else {
    const query = args.query;
    if (
      typeof query !== 'string' ||
      !query.trim() ||
      query.length > 512 ||
      /[\r\n\0]/.test(query)
    ) {
      throw new Error('Invalid project snapshot search');
    }
    result = matchingLines(
      await git([
        'grep',
        '--no-color',
        '--no-textconv',
        '--no-recurse-submodules',
        '--no-column',
        '--full-name',
        '-n',
        '-z',
        '-I',
        '-F',
        '-e',
        query,
        commit,
        '--',
        ...(path ? [path] : []),
      ]),
      commit,
      query,
      path,
    );
  }
  const items: Item[] = [];
  let seen = 0;
  let bytes = Buffer.byteLength(JSON.stringify(path)) + 256;
  let nextOffset: number | null = null;
  for (const item of result) {
    if (seen++ < skip) continue;
    bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
    if (bytes > maxBytes || items.length >= limit) {
      nextOffset = offset + items.length;
      break;
    }
    items.push(item);
  }
  return JSON.stringify({
    commit,
    ...(history ? { sha: target } : { path }),
    offset,
    items,
    nextOffset,
  });
}

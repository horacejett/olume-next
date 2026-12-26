import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readProjectSnapshot, resolveProjectSnapshotCommit } from '../projectSnapshotCore';

vi.mock('../../logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

// Cindy v0.1.206 #24940，git-integration：用自建仓经过真实分支固定和快照入口验证只读行为。
// 既有 gitExec 模拟测试无法证明 HEAD 变化、重名分支、外部环境和脏文件不会改变快照。
function fixtureGit(repo: string, ...args: string[]) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
  return execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    env: {
      ...env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : os.devNull,
      GIT_ALLOW_PROTOCOL: '',
      GIT_TERMINAL_PROMPT: '0',
    },
  }).trim();
}

describe('fixed project snapshot', () => {
  let repo: string;
  let commit: string;
  const git = (...args: string[]) => fixtureGit(repo, ...args);
  const read = async (operation: string, args: Record<string, unknown>) =>
    JSON.parse(await readProjectSnapshot(repo, commit, 'snapshot_' + operation, args));
  beforeAll(async () => {
    repo = await fs.mkdtemp(path.join(os.tmpdir(), 'cindy-project-snapshot-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'commit.gpgsign', 'false');
    await fs.mkdir(path.join(repo, 'src'));
    await fs.writeFile(
      path.join(repo, 'src', 'one [a].ts'),
      'start\nneedle.* match\nneedle.* end\n',
    );
    await fs.writeFile(path.join(repo, 'src', 'test.ts'), 'needle has no pattern\n');
    await fs.writeFile(path.join(repo, '.env'), 'needle.* restricted\n');
    await fs.writeFile(path.join(repo, 'antigravity-oauth-token'), 'needle.* restricted\n');
    await fs.writeFile(path.join(repo, 'src', '.env.local'), 'needle.* restricted\n');
    await fs.writeFile(path.join(repo, 'binary'), 'needle.*\0binary');
    await fs.writeFile(path.join(repo, 'wide'), ('x'.repeat(4000) + 'word\n').repeat(100));
    if (process.platform !== 'win32') {
      await fs.symlink('.env', path.join(repo, 'linked'));
      await fs.writeFile(path.join(repo, 'odd\npath'), 'needle.* restricted\n');
    }
    git('add', '-f', '.');
    git('commit', '-qm', 'snapshot');
    git('branch', 'previous');
    git('update-ref', 'refs/remotes/origin/topic', 'HEAD');
    git('update-ref', 'refs/remotes/origin/overlap', 'HEAD');
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/topic');
    await fs.appendFile(path.join(repo, 'src', 'test.ts'), 'second\n');
    git('commit', '-qam', 'second');
    commit = git('rev-parse', 'HEAD');
    git('branch', 'origin/overlap');
    git('tag', 'release');
    git('branch', 'shared-name');
    git('tag', 'shared-name');
    await fs.writeFile(path.join(repo, 'src', 'one [a].ts'), 'uncommitted\n');
  });
  afterAll(async () => {
    if (repo) await fs.rm(repo, { recursive: true, force: true });
  });

  it('固定 HEAD、本地分支和已获取的远端分支，拒绝歧义和表达式', async () => {
    const previous = git('rev-parse', 'HEAD^');
    for (const name of [
      'HEAD',
      'main',
      'refs/heads/main',
      'heads/shared-name',
      'refs/heads/shared-name',
    ]) {
      await expect(resolveProjectSnapshotCommit(repo, name)).resolves.toBe(commit);
    }
    for (const name of ['previous', 'origin/topic', 'refs/remotes/origin/topic']) {
      await expect(resolveProjectSnapshotCommit(repo, name)).resolves.toBe(previous);
    }
    for (const name of [
      'origin/overlap',
      'origin/HEAD',
      'release',
      'shared-name',
      'HEAD^',
      commit,
      '-a',
      '@{-1}',
      '',
    ]) {
      await expect(resolveProjectSnapshotCommit(repo, name)).rejects.toThrow();
    }
  });

  it('拒绝回退到父仓、相对路径和裸仓，不披露路径或 Git 错误', async () => {
    const bare = path.join(repo, 'fixture.git');
    git('init', '-q', '--bare', bare);
    for (const dir of [path.relative(process.cwd(), repo), bare, path.join(repo, 'src')]) {
      await expect(readProjectSnapshot(dir, commit, 'snapshot_log', {})).rejects.toThrow(
        /^Invalid project snapshot repository$/,
      );
      await expect(resolveProjectSnapshotCommit(dir, 'HEAD')).rejects.toThrow(
        /^Invalid project snapshot repository$/,
      );
    }
  });

  it('排除父进程的仓库、跟踪输出与 Git 配置，不污染其他请求', async () => {
    const trace = path.join(repo, 'trace.txt');
    const missing = path.join(repo, 'not-a-repository');
    try {
      vi.stubEnv('GIT_DIR', missing);
      vi.stubEnv('GIT_INDEX_FILE', path.join(missing, 'index'));
      vi.stubEnv('GIT_CONFIG_COUNT', '1');
      vi.stubEnv('GIT_CONFIG_KEY_0', 'core.bare');
      vi.stubEnv('GIT_CONFIG_VALUE_0', 'true');
      vi.stubEnv('GIT_TRACE', trace);
      await expect(resolveProjectSnapshotCommit(repo, 'HEAD')).resolves.toBe(commit);
      expect((await read('log', { limit: 1 })).items[0].sha).toBe(commit);
      expect(process.env.GIT_DIR).toBe(missing);
      await expect(fs.stat(trace)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('拒绝 .git 文件、符号链接和共享对象库，不把其他仓库当作当前主项目', async () => {
    const alias = path.join(repo, 'fixture-alias');
    const marker = path.join(alias, '.git');
    await fs.mkdir(alias);
    await fs.writeFile(marker, 'gitdir: ' + path.join(repo, '.git') + '\n');
    await expect(resolveProjectSnapshotCommit(alias, 'HEAD')).rejects.toThrow(/snapshot/i);
    await expect(readProjectSnapshot(alias, commit, 'snapshot_log', {})).rejects.toThrow(
      /snapshot/i,
    );
    if (process.platform !== 'win32') {
      await fs.unlink(marker);
      await fs.symlink(path.join(repo, '.git'), marker, 'dir');
      await expect(resolveProjectSnapshotCommit(alias, 'main')).rejects.toThrow(/snapshot/i);
    }
    const shared = path.join(repo, 'fixture-shared');
    git('init', '-q', shared);
    await fs.writeFile(
      path.join(shared, '.git', 'objects', 'info', 'alternates'),
      path.join(repo, '.git', 'objects') + '\n',
    );
    await expect(readProjectSnapshot(shared, commit, 'snapshot_log', {})).rejects.toThrow(
      /snapshot/i,
    );
  });

  it('在 SHA-256 仓库限定完整提交 ID，拒绝看似 SHA-1 的 40 位前缀', async () => {
    const isolated = path.join(repo, 'fixture-sha256');
    git('init', '-q', '--object-format=sha256', isolated);
    fixtureGit(
      isolated,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--no-gpg-sign',
      '--allow-empty',
      '-qm',
      'sha256',
    );
    const full = await resolveProjectSnapshotCommit(isolated, 'HEAD');
    expect(full).toHaveLength(64);
    const result = await readProjectSnapshot(isolated, full, 'snapshot_log', {});
    expect(JSON.parse(result).items[0].sha).toBe(full);
    await expect(
      readProjectSnapshot(isolated, full.slice(0, 40), 'snapshot_log', {}),
    ).rejects.toThrow(/snapshot/i);
  });

  it('本地日志编码不影响中文标题，超长标题不切开表情', async () => {
    const title = '中文标题' + 'x'.repeat(1019);
    const head = git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', title + '🚀');
    git('config', 'i18n.logOutputEncoding', 'UTF-16LE');
    try {
      const result = JSON.parse(await readProjectSnapshot(repo, head, 'snapshot_log', { limit: 1 }));
      expect(result.items).toEqual([{ sha: head, subject: title + '…' }]);
    } finally {
      git('config', '--unset', 'i18n.logOutputEncoding');
    }
  });

  it('pages local history and safe changes without checking out or touching dirty files', async () => {
    const state = () => [
      git('worktree', 'list', '--porcelain'),
      git('status', '--porcelain'),
      git('diff'),
    ];
    const before = state();
    const previous = git('rev-parse', 'HEAD^');
    const log = await read('log', { limit: 1 });
    expect(log.items).toEqual([expect.objectContaining({ sha: commit, subject: 'second' })]);
    expect(log.nextOffset).toBe(1);
    expect((await read('log', { offset: log.nextOffset })).items[0]).toMatchObject({
      sha: previous,
      subject: 'snapshot',
    });
    const changes = await read('show', { sha: previous });
    expect(changes.items.map((item: { path: string }) => item.path)).toEqual([
      'binary',
      'src/one [a].ts',
      'src/test.ts',
      'wide',
    ]);
    expect(JSON.stringify(changes)).not.toMatch(/restricted|\.env/);
    expect((await read('show', {})).items).toEqual([{ path: 'src/test.ts', status: 'M' }]);
    expect((await read('branches', { sha: previous })).items).toContainEqual({
      branch: 'previous',
    });
    expect((await read('branches', {})).items).not.toContainEqual({ branch: 'previous' });
    expect(state()).toEqual(before);
  });

  it('limits history to exact ancestor commits and keeps file reads pinned', async () => {
    const previous = git('rev-parse', 'HEAD^');
    for (const operation of ['snapshot_log', 'snapshot_show', 'snapshot_branches']) {
      for (const sha of [
        commit,
        'HEAD',
        previous.slice(0, 8),
        previous + '^',
        [previous],
        git('rev-parse', 'HEAD^{tree}'),
      ]) {
        await expect(readProjectSnapshot(repo, previous, operation, { sha })).rejects.toThrow();
      }
      await expect(
        readProjectSnapshot(repo, previous, operation, { args: '--all' }),
      ).rejects.toThrow();
    }
    await expect(read('read', { path: 'src/test.ts', sha: previous })).rejects.toThrow();
  });

  it('lists only readable entries and reads committed lines with a literal path', async () => {
    const root = await read('list', {});
    expect(root.items.map((entry: { path: string }) => entry.path)).toEqual([
      'binary',
      'src',
      'wide',
    ]);
    const page = await read('list', { path: 'src', limit: 1 });
    expect(page.items).toEqual([{ kind: 'file', path: 'src/one [a].ts' }]);
    expect(page.nextOffset).toBe(1);
    const file = await read('read', { path: page.items[0].path, offset: 1, limit: 1 });
    expect(file.items).toEqual([{ path: page.items[0].path, line: 2, text: 'needle.* match' }]);
    expect(file.nextOffset).toBe(2);
    expect(await fs.readFile(path.join(repo, 'src', 'one [a].ts'), 'utf8')).toBe('uncommitted\n');
  });

  it('searches literal text with line numbers and omits restricted hits before paging', async () => {
    const hits = await read('search', { query: 'needle.*' });
    expect(hits.items).toEqual([
      { path: 'src/one [a].ts', line: 2, text: 'needle.* match' },
      { path: 'src/one [a].ts', line: 3, text: 'needle.* end' },
    ]);
    const last = await read('search', { query: 'needle.*', path: 'src/one [a].ts', offset: 1 });
    expect(last.items).toEqual([hits.items[1]]);
    expect((await read('search', { query: '-not-a-switch' })).items).toEqual([]);
  });

  it('caps responses and keeps the matched text visible in long lines', async () => {
    const result = await read('search', { query: 'word' });
    expect(result.items[0].text).toContain('word');
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(24 * 1024);
    expect(result.nextOffset).toBeGreaterThan(0);
    expect(result.nextOffset).toBeLessThan(100);
  });

  it('reads full lines beyond 1024 characters and paginates oversized lines without truncation', async () => {
    const wideFirst = await read('read', { path: 'wide', offset: 0, limit: 1 });
    expect(wideFirst.items).toEqual([{ path: 'wide', line: 1, text: 'x'.repeat(4000) + 'word' }]);
    const isolated = await fs.mkdtemp(path.join(os.tmpdir(), 'cindy-snapshot-long-line-'));
    try {
      const g = (...args: string[]) => fixtureGit(isolated, ...args);
      g('init', '-q');
      g('config', 'user.name', 'Test');
      g('config', 'user.email', 'test@example.invalid');
      g('config', 'commit.gpgsign', 'false');
      const sourceLine =
        'A'.repeat(12_270) + '\u{1F600}'.repeat(20) + 'B'.repeat(18_000) + '\u7ED3\u675F';
      await fs.writeFile(path.join(isolated, 'bundle.min.js'), sourceLine);
      await fs.writeFile(path.join(isolated, 'large.txt'), 'x'.repeat(4 * 1024 * 1024 + 1));
      g('add', 'bundle.min.js', 'large.txt');
      g('commit', '-qm', 'long line');
      const rev = g('rev-parse', 'HEAD');
      await expect(
        readProjectSnapshot(isolated, rev, 'snapshot_read', { path: 'large.txt' }),
      ).rejects.toThrow('Project snapshot unavailable or too large');
      const chunks: Array<{ path: string; line: number; part?: number; text: string }> = [];
      let offset: number | null = 0;
      while (offset !== null) {
        const page = JSON.parse(
          await readProjectSnapshot(isolated, rev, 'snapshot_read', {
            path: 'bundle.min.js',
            offset,
          }),
        );
        expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(24 * 1024);
        expect(page.items.length).toBeGreaterThan(0);
        chunks.push(...page.items);
        offset = page.nextOffset;
      }
      expect(chunks.length).toBeGreaterThan(2);
      expect(chunks.every((item, idx) => item.line === 1 && item.part === idx + 1)).toBe(true);
      expect(chunks.map((item) => item.text).join('')).toBe(sourceLine);
    } finally {
      await fs.rm(isolated, { recursive: true, force: true });
    }
  });

  it('rejects revision expressions, non-text blobs, links and unsafe paths before disclosing any content', async () => {
    for (const target of ['HEAD', commit + '^', git('rev-parse', 'HEAD^{tree}')]) {
      await expect(readProjectSnapshot(repo, target, 'snapshot_list', {})).rejects.toThrow();
    }
    for (const target of [
      '.env',
      'antigravity-oauth-token',
      'src/.env.local',
      'src/../.env',
      '.Git/config',
      '/external',
      'C:\\file',
      'binary',
      'linked',
    ]) {
      await expect(read('read', { path: target })).rejects.toThrow();
    }
    await expect(read('search', { query: 'a\nb' })).rejects.toThrow();
    await expect(read('search', { query: 'needle', path: '.env' })).rejects.toThrow();
    await expect(read('list', { path: '', ref: 'HEAD' })).rejects.toThrow();
    await expect(read('list', { offset: -1 })).rejects.toThrow();
  });
});

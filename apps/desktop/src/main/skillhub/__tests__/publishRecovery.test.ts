import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  root: '',
  owner: 'owner-a',
  generation: 1,
  endpoint: 'https://hub.invalid',
  refresh: vi.fn(),
  fetch: vi.fn(),
  snapshot: vi.fn(),
  addInstall: vi.fn(),
  updateInstall: vi.fn(),
}));
vi.mock('electron', () => ({
  app: { getPath: (name: string) => path.join(state.root, name) },
  net: { fetch: state.fetch },
}));
vi.mock('../../logger', () => ({
  createLogger: () => ({ debug() {}, info() {}, warn() {}, error() {} }),
  maskPath: () => '[测试路径]',
}));
vi.mock('../../i18n', () => ({ getResolvedMainLocale: () => 'zh-CN' }));
vi.mock('../../authManager', () => ({
  getCurrentDataOwnerId: () => state.owner,
  getCurrentUserId: () => `${state.owner}-membership`,
  getAccessToken: () => `synthetic-${state.owner}`,
  refresh: () => state.refresh(),
  invalidateSession: vi.fn(),
}));
vi.mock('../../appSessionState', () => ({
  activeOwnerScopeKey: () => `${state.owner}:${state.generation}`,
  isAppSessionBoundaryPending: () => false,
  ownerScopedUserDataPath: (...parts: string[]) =>
    path.join(state.root, 'userData', 'owners', state.owner, ...parts),
}));
vi.mock('../../appCapabilities.js', () => ({
  getAppCapabilities: () => ({ canUseSkillHubCloud: true }),
}));
vi.mock('../../clientEndpointsService', () => ({ getClientEndpoint: () => state.endpoint }));
vi.mock('../identityPolicy', () => ({
  currentSkillhubIdentityPolicy: () => ({
    canWrite: true,
    allowedVisibilities: ['PUBLIC', 'PRIVATE'],
  }),
}));
vi.mock('../snapshot', () => ({ writeSnapshot: state.snapshot }));
vi.mock('../registry', () => ({
  registryService: {
    getInstall: async () => null,
    addInstall: state.addInstall,
    updateInstall: state.updateInstall,
  },
}));

import { SkillPublishService, type PublishParams } from '../publishService';
import { PublishReceipts } from '../publishReceipts';

let suiteRoot: string;
let params: PublishParams;
let dropCommit: boolean;
let commitError: string | null;
let uploads: number;
let inits: number;
let commits: Record<string, unknown>[];
let onCommit: (() => Promise<void>) | undefined;
const publishers: SkillPublishService[] = [];
function publisher() {
  const service = new SkillPublishService();
  publishers.push(service);
  return service;
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const receiptPath = () =>
  path.join(state.root, 'userData', 'owners', 'owner-a', 'skillhub', 'publish-receipts.json');

beforeAll(async () => {
  suiteRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-publish-recovery-'));
});
afterAll(async () => {
  await fs.rm(suiteRoot, { recursive: true, force: true });
});
beforeEach(async () => {
  vi.clearAllMocks();
  state.snapshot.mockResolvedValue(undefined);
  state.refresh.mockResolvedValue(false);
  state.root = await fs.mkdtemp(path.join(suiteRoot, 'case-'));
  Object.assign(state, { owner: 'owner-a', generation: 1, endpoint: 'https://hub.invalid' });
  dropCommit = false;
  commitError = null;
  uploads = 0;
  inits = 0;
  commits = [];
  onCommit = undefined;
  params = {
    absolutePath: path.join(state.root, 'skill'),
    name: 'review-helper',
    isFirstPublish: true,
    version: '1.0.1',
    visibility: 'PRIVATE',
    summary: '原摘要',
  };
  await fs.mkdir(params.absolutePath);
  await fs.writeFile(
    path.join(params.absolutePath, 'SKILL.md'),
    '---\nname: review-helper\ndescription: 测试\nversion: 1.0.0\n---\n原正文\n',
  );
  state.fetch.mockImplementation(async (url: string, options: RequestInit) => {
    if (options.method === 'PUT') {
      uploads++;
      return new Response('', { status: 200 });
    }
    if (url.endsWith('/publish/init')) {
      inits++;
      return Response.json({
        nextVersion: '1.0.1',
        ossKey: `object-${inits}`,
        uploadUrl: 'https://upload.invalid/signed?secret=synthetic-ticket',
      });
    }
    if (url.endsWith('/publish/commit')) {
      commits.push(JSON.parse(String(options.body)) as Record<string, unknown>);
      const pause = onCommit;
      onCommit = undefined;
      await pause?.();
      if (dropCommit) {
        dropCommit = false;
        throw new Error('合成回包丢失');
      }
      if (commitError) {
        const code = commitError;
        commitError = null;
        return Response.json({ error: { code, message: '合成业务拒绝' } }, { status: 400 });
      }
      return Response.json({ releaseId: 'release-1', status: 'pending' });
    }
    throw new Error(`意外请求 ${url}`);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const service of publishers.splice(0)) service.stopScanPoll();
});

// 正常入口、真实打包与回执文件；只替换外部网络、登录和完成后的既有投影。
// 历史缺口：commit 已落库但丢响应，下一次 publish 丢失 ossKey 并撞版本。
describe('发布操作的持久恢复', () => {
  it('只有明确恢复才重放原 commit，后改文件和表单都不成为旧发布内容', async () => {
    dropCommit = true;
    expect(await publisher().publish(params)).toMatchObject({
      success: false,
      errorCode: 'PUBLISH_RECOVERY_REQUIRED',
    });
    const record = await fs.readFile(receiptPath(), 'utf8');
    expect(record).not.toContain('synthetic-ticket');
    expect(record).not.toContain('synthetic-owner-a');
    const manifest = path.join(params.absolutePath, 'SKILL.md');
    await fs.appendFile(manifest, '后来编辑\n');
    const changed = await fs.readFile(manifest, 'utf8');
    const next = { ...params, version: '9.0.0', summary: '新摘要' };
    const restarted = publisher();
    expect(await restarted.publish(next)).toMatchObject({ errorCode: 'PUBLISH_RECOVERY_REQUIRED' });
    expect(commits).toHaveLength(1);
    expect(await restarted.publish({ ...next, recoverPending: true })).toMatchObject({
      success: true,
      result: { name: params.name, version: '1.0.1', recovered: true },
    });
    expect(commits).toHaveLength(2);
    expect(commits[1]).toEqual(commits[0]);
    expect(inits).toBe(1);
    expect(uploads).toBe(1);
    expect(await fs.readFile(manifest, 'utf8')).toBe(changed);
    expect(state.snapshot).not.toHaveBeenCalled();
    expect(state.addInstall).not.toHaveBeenCalled();
  });

  it.each(['owner', 'endpoint'] as const)('恢复不跨 %s，返回原边界后仍可恢复', async (boundary) => {
    dropCommit = true;
    await publisher().publish(params);
    if (boundary === 'owner') state.owner = 'owner-b';
    else state.endpoint = 'https://other.invalid';
    const recovery = { ...params, recoverPending: true };
    expect(await publisher().publish(recovery)).toMatchObject({
      success: false,
      errorCode: 'PUBLISH_RECOVERY_NOT_FOUND',
    });
    expect(commits).toHaveLength(1);
    state.owner = 'owner-a';
    state.endpoint = 'https://hub.invalid';
    expect(await publisher().publish(recovery)).toMatchObject({
      success: true,
      result: { recovered: true },
    });
  });

  it('commit 在途取消保留未知结果，后来显式恢复才继续', async () => {
    const entered = deferred(),
      resume = deferred();
    onCommit = async () => {
      entered.resolve();
      await resume.promise;
    };
    dropCommit = true;
    const service = publisher();
    const publishing = service.publish(params);
    await entered.promise;
    service.cancel();
    resume.resolve();
    expect(await publishing).toMatchObject({ success: false, errorCode: 'CANCELLED' });
    expect(await publisher().publish({ ...params, recoverPending: true })).toMatchObject({
      success: true,
    });
    expect(inits).toBe(1);
    expect(uploads).toBe(1);
  });

  it('损坏回执不能降级为空状态并重新发布', async () => {
    dropCommit = true;
    await publisher().publish(params);
    await fs.writeFile(receiptPath(), '{broken');
    expect(await publisher().publish(params)).toMatchObject({
      errorCode: 'PUBLISH_RECOVERY_STORAGE_FAILED',
    });
    expect(inits).toBe(1);
    expect(uploads).toBe(1);
    expect(commits).toHaveLength(1);
  });

  it('独立发布器实例不会并发覆盖同一账号的在途操作', async () => {
    const entered = deferred(),
      resume = deferred();
    onCommit = async () => {
      entered.resolve();
      await resume.promise;
    };
    const publishing = publisher().publish(params);
    await entered.promise;
    try {
      expect(await publisher().publish(params)).toMatchObject({
        success: false,
        errorCode: 'PUBLISH_BUSY',
      });
    } finally {
      resume.resolve();
      await publishing;
    }
    expect(inits).toBe(1);
    expect(uploads).toBe(1);
    expect(commits).toHaveLength(1);
  });

  it('明确业务拒绝后可修改再发布，成功回包不留下未决操作', async () => {
    commitError = 'MANIFEST_INVALID';
    expect(await publisher().publish(params)).toMatchObject({ errorCode: 'MANIFEST_INVALID' });
    expect(await publisher().publish(params)).toMatchObject({ success: true });
    expect(await publisher().publish({ ...params, recoverPending: true })).toMatchObject({
      errorCode: 'PUBLISH_RECOVERY_NOT_FOUND',
    });
    expect(inits).toBe(2);
    expect(uploads).toBe(2);
    expect(commits).toHaveLength(2);
  });
});

it('401 刷新跨账号时不发送旧 commit，回到原账号后才可恢复', async () => {
  commitError = 'UNAUTHORIZED';
  const originalFetch = state.fetch.getMockImplementation()!;
  state.fetch.mockImplementation(async (url: string, options: RequestInit) => {
    const response = (await originalFetch(url, options)) as Response;
    if (response.status !== 400) return response;
    return new Response(await response.text(), { status: 401 });
  });
  state.refresh.mockImplementation(async () => {
    state.owner = 'owner-b';
    state.generation++;
    return true;
  });
  expect(await publisher().publish(params)).toMatchObject({
    success: false,
    errorCode: 'CANCELLED',
  });
  expect(commits).toHaveLength(1);
  expect(inits).toBe(1);
  expect(uploads).toBe(1);
  state.owner = 'owner-a';
  state.generation++;
  expect(await publisher().publish({ ...params, recoverPending: true })).toMatchObject({
    success: true,
    result: { recovered: true },
  });
  expect(commits[1]).toEqual(commits[0]);
});

it('回执达到数量上限后拒绝新 commit，不丢弃未决操作', async () => {
  dropCommit = true;
  await publisher().publish(params);
  const saved = JSON.parse(await fs.readFile(receiptPath(), 'utf8')) as {
    version: number;
    receipts: Array<{ body: Record<string, unknown> }>;
  };
  saved.receipts = Array.from({ length: 32 }, (_, index) => ({
    ...saved.receipts[0]!,
    body: { ...saved.receipts[0]!.body, slug: `pending-${index}` },
  }));
  await fs.writeFile(receiptPath(), JSON.stringify(saved));
  expect(await publisher().publish(params)).toMatchObject({
    errorCode: 'PUBLISH_RECOVERY_STORAGE_FAILED',
  });
  expect(commits).toHaveLength(1);
  expect(JSON.parse(await fs.readFile(receiptPath(), 'utf8'))).toEqual(saved);
});

it.each(['edit', 'replace'] as const)(
  '回包失败不能回滚等待期间已 %s 的 SKILL.md',
  async (change) => {
    const manifest = path.join(params.absolutePath, 'SKILL.md');
    let expected = '';
    onCommit = async () => {
      const current = await fs.readFile(manifest, 'utf8');
      if (change === 'edit') await fs.appendFile(manifest, '提交等待时的新编辑\n');
      else {
        await fs.rename(manifest, `${manifest}.old`);
        await fs.writeFile(manifest, current);
      }
      expected = await fs.readFile(manifest, 'utf8');
    };
    dropCommit = true;
    expect(await publisher().publish(params)).toMatchObject({
      errorCode: 'PUBLISH_RECOVERY_REQUIRED',
    });
    expect(expected).toContain('1.0.1');
    expect(await fs.readFile(manifest, 'utf8')).toBe(expected);
  },
);

it('同名另一目录必须明确恢复原操作，不发布该目录的新内容', async () => {
  dropCommit = true;
  await publisher().publish(params);
  const otherPath = path.join(state.root, 'other-skill');
  await fs.mkdir(otherPath);
  const manifest = path.join(otherPath, 'SKILL.md');
  const content = '---\nname: review-helper\nversion: 9.0.0\n---\n另一目录的内容\n';
  await fs.writeFile(manifest, content);
  const other = { ...params, absolutePath: otherPath, version: '9.0.0' };
  expect(await publisher().publish(other)).toMatchObject({
    errorCode: 'PUBLISH_RECOVERY_REQUIRED',
  });
  expect(await publisher().publish({ ...other, recoverPending: true })).toMatchObject({
    success: true,
    result: { version: '1.0.1', recovered: true },
  });
  expect(commits[1]).toEqual(commits[0]);
  expect(uploads).toBe(1);
  expect(await fs.readFile(manifest, 'utf8')).toBe(content);
  expect(state.snapshot).not.toHaveBeenCalled();
});

it('确认成功但回执清理失败不改报失败，下次仍只恢复同一操作', async () => {
  dropCommit = true;
  await publisher().publish(params);
  vi.spyOn(PublishReceipts.prototype, 'clear').mockImplementationOnce(() => {
    throw new Error('合成磁盘不可写');
  });
  const recovery = { ...params, recoverPending: true };
  expect(await publisher().publish(recovery)).toMatchObject({ success: true });
  expect(await publisher().publish(params)).toMatchObject({
    errorCode: 'PUBLISH_RECOVERY_REQUIRED',
  });
  expect(await publisher().publish(recovery)).toMatchObject({ success: true });
  expect(commits).toHaveLength(3);
  expect(commits[2]).toEqual(commits[0]);
  expect(inits).toBe(1);
  expect(uploads).toBe(1);
  expect(JSON.parse(await fs.readFile(receiptPath(), 'utf8')).receipts).toEqual([]);
});

it('准备版本读取期间的新编辑不会被版本写入或失败回滚覆盖', async () => {
  const manifest = path.join(params.absolutePath, 'SKILL.md');
  const before = await fs.readFile(manifest, 'utf8');
  const edited = `${before}准备版本时的新编辑\n`;
  const readFile = fs.readFile.bind(fs);
  vi.spyOn(fs, 'readFile').mockImplementationOnce(async (file, options) => {
    const content = await readFile(file, options);
    await fs.writeFile(manifest, edited);
    return content;
  });
  dropCommit = true;
  expect(await publisher().publish(params)).toMatchObject({ success: false });
  expect(await fs.readFile(manifest, 'utf8')).toBe(edited);
  expect(commits).toHaveLength(0);
});

it('发布入口开始获取回执锁后立即取消，不再打包或发起上传', async () => {
  const service = publisher();
  const result = service.publish(params);
  service.cancel();
  expect(await result).toMatchObject({ success: false, errorCode: 'CANCELLED' });
  expect(inits).toBe(0);
  expect(uploads).toBe(0);
  expect(commits).toHaveLength(0);
});

it.each(['owner', 'generation', 'endpoint'] as const)(
  'init 的 401 刷新改变 %s 后，不重发旧请求',
  async (boundary) => {
    const fetch = state.fetch.getMockImplementation()!;
    const initAuthorizations: Array<string | null> = [];
    state.fetch.mockImplementation(async (url: string, options: RequestInit) => {
      if (url.endsWith('/publish/init')) {
        initAuthorizations.push(new Headers(options.headers).get('Authorization'));
        if (initAuthorizations.length === 1)
          return Response.json({ error: { code: 'UNAUTHORIZED' } }, { status: 401 });
      }
      return fetch(url, options);
    });
    state.refresh.mockImplementation(async () => {
      if (boundary === 'owner') state.owner = 'owner-b';
      else if (boundary === 'generation') state.generation++;
      else state.endpoint = 'https://other.invalid';
      return true;
    });
    expect(await publisher().publish(params)).toMatchObject({
      success: false,
      errorCode: 'CANCELLED',
    });
    expect(initAuthorizations).toEqual(['Bearer synthetic-owner-a']);
    expect(uploads).toBe(0);
    expect(commits).toHaveLength(0);
  },
);

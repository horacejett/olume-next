/**
 * 测试价值：生产 LegacyImportController.handle → 只读来源 → 原子草稿 → 恢复/撤销。
 * 依据：M02 凭据隔离；已有 Chat 测试不覆盖渠道配置与重新配置入口。
 * 最小失败输入：两条同名个人渠道、一个带鉴权 URL、来源变化或 owner 变化。
 * tier：unit（真实临时文件，无 DB、模型、网络或 OS 凭据）；耗时见专项报告。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { buildUserProvider } from '@cindy/model-providers';
import { LegacyImportController } from '../controller.js';
import type { ImportScope } from '../jobs.js';
import { ImportFailure } from '../errors.js';
import { ReadOnlySource } from '../reader.js';
import type { LegacyImportReply } from '../../../shared/legacyOlumeImport.js';
let root: string;
let source: string;
let controller: LegacyImportController;
let generation: number;
let token: string;
let exported: string;
let beforeLock: (() => void) | undefined;
let afterLock: (() => void) | undefined;
function channel(id = 'one', overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `合成渠道 ${id}`,
    createdAt: 1000,
    updatedAt: 1000,
    provider: 'custom',
    baseUrl: 'http://127.0.0.1:8910/v1',
    enabled: true,
    apiKey: 'INVALID_SYNTHETIC_OLD_CIPHERTEXT',
    models: [{ id: 'synthetic-model', name: '合成模型', enabled: true }],
    ...overrides,
  };
}
function write(channels: unknown[] = [channel(), channel('two')], version = 3) {
  fs.writeFileSync(path.join(source, 'channels.json'), JSON.stringify({ version, channels }));
}
function ok(reply: LegacyImportReply): asserts reply is Extract<LegacyImportReply, { ok: true }> {
  expect(reply).toMatchObject({ ok: true });
  if (!reply.ok) throw Error(reply.code);
}
async function scan() {
  const chosen = await controller.handle(1, { action: 'choose' });
  ok(chosen);
  token = chosen.token!;
  const result = await controller.handle(1, { action: 'scan', token });
  ok(result);
  return result.preview!;
}
async function save(key = 'provider:1') {
  const result = await controller.handle(1, { action: 'import-provider', token, key });
  ok(result);
  return result.providerDrafts![0];
}
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'olume-provider-fixture-')));
  source = path.join(root, 'copy');
  fs.mkdirSync(source);
  generation = 1;
  exported = '';
  beforeLock = undefined;
  afterLock = undefined;
  const capture = (): ImportScope => {
    const captured = generation;
    const assertCurrent = () => {
      if (captured !== generation) throw new ImportFailure('OWNER_CHANGED');
    };
    const forbidden = () => {
      throw Error('草稿不得访问数据库、媒体或运行时');
    };
    return {
      key: `fixture-${captured}`,
      journalRoot: path.join(root, `owner-${captured}`),
      db: { queryOne: forbidden, exec: forbidden, tx: forbidden },
      assertCurrent,
      assertSourceIsolated: assertCurrent,
      workspace: forbidden,
      ingest: forbidden,
      removeRefs: forbidden,
      changed: forbidden,
      lock: async (_id, task) => {
        beforeLock?.();
        assertCurrent();
        const result = await task();
        afterLock?.();
        return result;
      },
    };
  };
  controller = new LegacyImportController({
    capture,
    choose: async () => source,
    export: async (_s, _r, text, check) => {
      await check();
      exported = text;
    },
  });
  write();
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});
it('按名称选择第二条渠道，只保留白名单、关闭模型，源字节和时间不变，重复与重启幂等', async () => {
  const before = fs.statSync(path.join(source, 'channels.json')).mtimeMs;
  const bytes = fs.readFileSync(path.join(source, 'channels.json'), 'utf8');
  const preview = await scan();
  expect(preview.providers.map((p) => p.name)).toEqual(['合成渠道 one', '合成渠道 two']);
  const saved = await save('provider:2');
  expect(saved.state).toBe('draft');
  expect(saved.candidate.name).toBe('合成渠道 two');
  expect(saved.candidate.config?.runtimes.pi?.models[0].defaultEnabled).toBe(false);
  expect(JSON.stringify(saved)).not.toContain('INVALID_SYNTHETIC_OLD_CIPHERTEXT');
  expect(await save('provider:2')).toEqual(saved);
  controller.reset();
  const listed = await controller.handle(1, { action: 'list-providers' });
  ok(listed);
  expect(listed.providerDrafts).toEqual([saved]);
  expect(fs.readFileSync(path.join(source, 'channels.json'), 'utf8')).toBe(bytes);
  expect(fs.statSync(path.join(source, 'channels.json')).mtimeMs).toBe(before);
});
it.each([
  'https://user:INVALID_SYNTHETIC_PASSWORD@example.invalid/v1',
  'https://example.invalid/v1?api_key=INVALID_SYNTHETIC_QUERY',
  'https://example.invalid/v1#INVALID_SYNTHETIC_FRAGMENT',
])('鉴权 URL 不进入预览或报告：%s', async (baseUrl) => {
  write([
    channel('unsafe', {
      baseUrl,
      headers: { Authorization: 'INVALID_SYNTHETIC_HEADER' },
      env: { TOKEN: 'INVALID_SYNTHETIC_ENV' },
      oauth: { accessToken: 'INVALID_SYNTHETIC_OAUTH' },
    }),
  ]);
  const preview = await scan();
  expect(preview.providers[0]).toMatchObject({ eligible: false, reasons: ['url'] });
  expect(JSON.stringify(preview)).not.toMatch(/INVALID_SYNTHETIC|user:|api_key/);
  const report = await controller.handle(1, { action: 'export', token });
  ok(report);
  expect(exported).not.toMatch(/INVALID_SYNTHETIC|example.invalid|合成渠道/);
  expect(
    await controller.handle(1, { action: 'import-provider', token, key: 'provider:1' }),
  ).toEqual({ ok: false, code: 'INVALID_REQUEST' });
});
it('陌生字段和能力仅报告固定类别；私网端点可保留且模型强制关闭', async () => {
  write([
    channel('safe', {
      baseUrl: 'http://192.168.20.3:8080/v1',
      headers: { 'X-Key': 'INVALID_SYNTHETIC_HEADER' },
      strangeSecret: 'INVALID_SYNTHETIC_EXTRA',
      models: [
        {
          id: 'fixture',
          name: 'Fixture',
          enabled: false,
          capabilities: ['text', 'INVALID_SYNTHETIC_CAPABILITY'],
          imageInputMode: 'supported',
        },
      ],
    }),
  ]);
  const preview = await scan();
  const item = preview.providers[0];
  expect(item.omitted).toContain('modelMetadata');
  expect(item.omitted).toContain('extraFields');
  expect(item.models[0].wasEnabled).toBe(false);
  expect(item.config?.runtimes.pi).toEqual({
    baseUrl: 'http://192.168.20.3:8080/v1',
    wireProtocol: 'openai-chat',
    models: [{ id: 'fixture', name: 'Fixture', defaultEnabled: false, supportsImageInput: true }],
  });
  const draft = await save();
  expect(JSON.stringify(draft)).not.toContain('INVALID_SYNTHETIC');
  expect(
    fs.readFileSync(path.join(root, 'owner-1/providers', draft.id + '.json'), 'utf8'),
  ).not.toContain('INVALID_SYNTHETIC');
});
it('来源变化要求新副本；已保存草稿永不按变更后的来源覆盖', async () => {
  await scan();
  write([channel('one', { name: 'Changed' })]);
  expect(
    await controller.handle(1, { action: 'import-provider', token, key: 'provider:1' }),
  ).toEqual({ ok: false, code: 'SOURCE_CHANGED' });
  await scan();
  const saved = await save();
  write([channel('one', { name: 'Changed again' })]);
  await scan();
  expect(
    await controller.handle(1, { action: 'import-provider', token, key: 'provider:1' }),
  ).toEqual({ ok: false, code: 'SOURCE_CHANGED' });
  const listed = await controller.handle(1, { action: 'list-providers' });
  ok(listed);
  expect(listed.providerDrafts).toEqual([saved]);
});
it('扫描后移除源文件，不落草稿', async () => {
  await scan();
  fs.unlinkSync(path.join(source, 'channels.json'));
  expect(
    await controller.handle(1, { action: 'import-provider', token, key: 'provider:1' }),
  ).toEqual({ ok: false, code: 'SOURCE_CHANGED' });
  expect(fs.existsSync(path.join(root, 'owner-1/providers'))).toBe(false);
});
it('改名是显式覆盖；重复导入保留改名，旧 revision 与撤销均不能抹掉用户修改', async () => {
  await scan();
  const saved = await save();
  const renamed = await controller.handle(1, {
    action: 'rename-provider',
    id: saved.id,
    revision: saved.revision,
    name: '我的本地草稿',
  });
  ok(renamed);
  const edited = renamed.providerDrafts![0];
  expect(edited.state).toBe('modified');
  expect(await save()).toEqual(edited);
  expect(
    await controller.handle(1, { action: 'undo-provider', id: saved.id, revision: saved.revision }),
  ).toEqual({ ok: false, code: 'TARGET_CHANGED' });
  expect(
    await controller.handle(1, {
      action: 'undo-provider',
      id: saved.id,
      revision: edited.revision,
    }),
  ).toEqual({ ok: false, code: 'TARGET_CHANGED' });
  const opened = await controller.handle(1, {
    action: 'open-provider',
    id: saved.id,
    revision: edited.revision,
  });
  ok(opened);
  expect(opened.providerConfig?.name).toBe('我的本地草稿');
  expect(JSON.stringify(opened)).not.toContain('INVALID_SYNTHETIC');
});
it('撤销只改导入记录；重启后不自动复活，拒绝打开已撤销草稿', async () => {
  await scan();
  const saved = await save();
  const undone = await controller.handle(1, {
    action: 'undo-provider',
    id: saved.id,
    revision: saved.revision,
  });
  ok(undone);
  expect(undone.providerDrafts![0].state).toBe('undone');
  controller.reset();
  await scan();
  expect((await save()).state).toBe('undone');
  expect(
    await controller.handle(1, {
      action: 'open-provider',
      id: saved.id,
      revision: undone.providerDrafts![0].revision,
    }),
  ).toEqual({ ok: false, code: 'TARGET_UNAVAILABLE' });
});
it('owner 在保存等待锁期间切换，旧回执不得返回或写入新 owner', async () => {
  await scan();
  beforeLock = () => {
    generation++;
  };
  expect(
    await controller.handle(1, { action: 'import-provider', token, key: 'provider:1' }),
  ).toEqual({ ok: false, code: 'OWNER_CHANGED' });
  expect(fs.existsSync(path.join(root, 'owner-2/providers'))).toBe(false);
  expect(await controller.handle(1, { action: 'scan', token })).toEqual({
    ok: false,
    code: 'OWNER_CHANGED',
  });
});
it('另一窗口、取消后的选择和 renderer 提供的路径都不能触发草稿写入', async () => {
  await scan();
  expect(
    await controller.handle(2, { action: 'import-provider', token, key: 'provider:1' }),
  ).toEqual({ ok: false, code: 'PREVIEW_EXPIRED' });
  expect(
    await controller.handle(1, {
      action: 'import-provider',
      token,
      key: 'provider:1',
      sourcePath: source,
    }),
  ).toEqual({ ok: false, code: 'INVALID_REQUEST' });
  await controller.handle(1, { action: 'cancel', token });
  expect(
    await controller.handle(1, { action: 'import-provider', token, key: 'provider:1' }),
  ).toEqual({ ok: false, code: 'PREVIEW_EXPIRED' });
});
it('重复 ID、未知格式、托管、OAuth 和未知协议明确阻止转换', async () => {
  write([
    channel(),
    channel(),
    channel('managed', { managed: true }),
    channel('oauth', { provider: 'openai-codex' }),
    channel('unknown', { provider: 'future' }),
  ]);
  const preview = await scan();
  expect(preview.providers.every((item) => !item.eligible)).toBe(true);
  expect(preview.providers.map((item) => item.reasons[0])).toEqual([
    'duplicate',
    'duplicate',
    'managed',
    'oauth',
    'protocol',
  ]);
  write([channel()], 4);
  expect((await scan()).providers).toEqual([]);
});
it('复用原子文件备份恢复；无法核验的用户文件不回写、不透传', async () => {
  await scan();
  const saved = await save();
  const file = path.join(root, 'owner-1/providers', saved.id + '.json');
  fs.renameSync(file, file + '.bak');
  controller.reset();
  const restored = await controller.handle(1, { action: 'list-providers' });
  ok(restored);
  expect(restored.providerDrafts).toEqual([saved]);
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  value.draft.candidate.name = 'INVALID_SYNTHETIC_LOCAL_EDIT';
  fs.writeFileSync(file, JSON.stringify(value));
  expect(await controller.handle(1, { action: 'list-providers' })).toEqual({
    ok: false,
    code: 'TARGET_CHANGED',
  });
  expect(fs.readFileSync(file, 'utf8')).toContain('INVALID_SYNTHETIC_LOCAL_EDIT');
});
it('写入草稿后取消保留中断状态；重启扫描同一副本可恢复，仍无活动连接', async () => {
  await scan();
  const verify = ReadOnlySource.prototype.verify;
  const spy = vi.spyOn(ReadOnlySource.prototype, 'verify').mockImplementation(async function (
    this: ReadOnlySource,
  ) {
    if (fs.existsSync(path.join(root, 'owner-1/providers'))) {
      await controller.handle(1, { action: 'cancel', token });
    }
    return verify.call(this);
  });
  expect(
    await controller.handle(1, { action: 'import-provider', token, key: 'provider:1' }),
  ).toEqual({ ok: false, code: 'CANCELLED' });
  spy.mockRestore();
  controller.reset();
  const listed = await controller.handle(1, { action: 'list-providers' });
  ok(listed);
  expect(listed.providerDrafts![0].state).toBe('interrupted');
  await scan();
  const recovered = await save();
  expect(recovered.id).toBe(listed.providerDrafts![0].id);
  expect(recovered.state).toBe('draft');
});

it('写入后的迟到回执仍检查 owner，旧 owner 的安全草稿不泄漏给新账号', async () => {
  await scan();
  afterLock = () => {
    generation++;
    afterLock = undefined;
  };
  expect(
    await controller.handle(1, { action: 'import-provider', token, key: 'provider:1' }),
  ).toEqual({ ok: false, code: 'OWNER_CHANGED' });
  const listed = await controller.handle(1, { action: 'list-providers' });
  ok(listed);
  expect(listed.providerDrafts).toEqual([]);
});

it('无效草稿 ID 在创建锁文件前拒绝，不能把路径传给特权宿主', async () => {
  beforeLock = () => {
    throw Error('不得进入宿主锁');
  };
  for (const id of ['../../outside', '/tmp/outside', 'C:\\outside', 'legacy-provider-not-a-hash']) {
    expect(
      await controller.handle(1, { action: 'open-provider', id, revision: 'fixture' }),
    ).toEqual({ ok: false, code: 'INVALID_REQUEST' });
  }
});

it('v1 只转换旧默认渠道名称，v2 只改官方旧千问地址且不写回备份', async () => {
  const file = path.join(source, 'channels.json');
  write(
    [
      channel('volc', { provider: 'ark-coding-plan', name: '火山方舟 Coding Plan' }),
      channel('doubao', { provider: 'doubao', name: '豆包' }),
      channel('renamed', { provider: 'doubao', name: '公司模型' }),
    ],
    1,
  );
  const first = await scan();
  expect(
    first.providers.map(({ name, sourceVersion, eligible }) => ({ name, sourceVersion, eligible })),
  ).toEqual([
    { name: '火山方舟 Agent Plan', sourceVersion: 1, eligible: true },
    { name: '火山方舟 Coding Plan', sourceVersion: 1, eligible: true },
    { name: '公司模型', sourceVersion: 1, eligible: true },
  ]);
  write(
    [
      channel('qwen', {
        provider: 'qwen-anthropic',
        baseUrl: 'https://dashscope.aliyuncs.com/apps/anthropic/',
      }),
      channel('proxy', {
        provider: 'qwen-anthropic',
        baseUrl: 'https://proxy.example.invalid/anthropic',
      }),
    ],
    2,
  );
  const bytes = fs.readFileSync(file, 'utf8');
  expect((await scan()).providers).toMatchObject([
    {
      sourceVersion: 2,
      protocol: 'openai-chat',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      eligible: true,
    },
    {
      sourceVersion: 2,
      protocol: 'anthropic-messages',
      baseUrl: 'https://proxy.example.invalid/anthropic',
      eligible: true,
    },
  ]);
  await save();
  expect(fs.readFileSync(file, 'utf8')).toBe(bytes);
});

it('只转换明确的图片输入支持和禁用，auto/缺省交给新版模型默认值', async () => {
  write([
    channel('vision', {
      models: ['supported', 'unsupported', 'auto', undefined].map((imageInputMode, i) => ({
        id: `model-${i}`,
        name: `Model ${i}`,
        enabled: true,
        imageInputMode,
      })),
    }),
  ]);
  await scan();
  const { candidate } = await save();
  const models = candidate.config?.runtimes.pi?.models ?? [];
  expect(models.map((model) => model.supportsImageInput)).toEqual([
    true,
    false,
    undefined,
    undefined,
  ]);
  expect(models.every((model) => model.defaultEnabled === false)).toBe(true);
  expect(candidate.omitted).not.toContain('modelMetadata');
});

it('明确的 OpenAI 生图模型进入独立 Images 列表，Google 和仅按名字推测的模型不进入会话候选', async () => {
  write([
    channel('mixed', {
      models: [
        { id: 'llm', name: 'Conversation', enabled: true },
        {
          id: 'gpt-image-fixture',
          name: 'Drawing',
          enabled: true,
          imageGenerationProtocol: 'openai-images',
        },
        {
          id: 'gemini-image',
          name: 'Google',
          enabled: true,
          imageGenerationProtocol: 'google-generate-content',
        },
        { id: 'flux-fixture', name: 'Unverified', enabled: false },
      ],
    }),
  ]);
  const preview = await scan();
  expect(preview.providers[0].models.map((model) => model.destination)).toEqual([
    'conversation',
    'images',
    'manual',
    'manual',
  ]);
  const { candidate } = await save();
  const config = candidate.config!;
  expect(config.runtimes.pi?.imageApi).toBe('openai-images');
  expect(config.runtimes.pi?.models).toMatchObject([
    { id: 'llm', defaultEnabled: false },
    { id: 'gpt-image-fixture', mode: 'image_generation', defaultEnabled: false },
  ]);
  const provider = buildUserProvider(config);
  expect(provider?.imageModels).toMatchObject([{ id: 'gpt-image-fixture', sourceAgent: 'pi' }]);
});

it('旧绘画明文槽可单独预填，并拒绝读取加密字段、保存秘密或忽略备份变更', async () => {
  fs.unlinkSync(path.join(source, 'channels.json'));
  const file = path.join(source, 'chat-tools.json');
  const data = {
    toolCredentials: {
      'openai-image': {
        apiKey: 'SYNTHETIC_SECRET_ONLY',
        baseUrl: 'https://gateway.example.invalid/proxy/v1/images/generations',
        model: 'gpt-image-fixture',
      },
      'nano-banana': {
        model: 'olume-safe:v1:SYNTHETIC_CIPHERTEXT_ONLY',
        baseUrl: 'https://google.example.invalid',
      },
    },
  };
  fs.writeFileSync(file, JSON.stringify(data));
  const routes = path.join(source, 'capability-providers.json');
  fs.writeFileSync(
    routes,
    JSON.stringify({
      version: 3,
      routes: { 'image-generation': { providerId: 'user:openai-image' } },
    }),
  );
  const { providers } = await scan();
  expect(providers).toMatchObject([
    {
      key: 'drawing:openai-image',
      baseUrl: 'https://gateway.example.invalid/proxy/v1',
      eligible: true,
      wasDrawingDefault: true,
    },
    { key: 'drawing:nano-banana', eligible: false, reasons: ['drawingEncrypted'] },
  ]);
  expect(JSON.stringify(providers)).not.toMatch(/SYNTHETIC_(SECRET|CIPHERTEXT)|google.example/);
  const report = await controller.handle(1, { action: 'export', token });
  ok(report);
  expect(exported).not.toMatch(/SYNTHETIC_|gateway.example|gpt-image-fixture/);
  data.toolCredentials['openai-image'].model = 'gpt-image-other';
  fs.writeFileSync(file, JSON.stringify(data));
  expect(
    await controller.handle(1, { action: 'import-provider', token, key: 'drawing:openai-image' }),
  ).toEqual({ ok: false, code: 'SOURCE_CHANGED' });
  await scan();
  const draft = await save('drawing:openai-image');
  expect(draft.candidate.config?.runtimes.pi?.models[0]).toMatchObject({
    id: 'gpt-image-other',
    mode: 'image_generation',
  });
  expect(fs.readFileSync(file, 'utf8')).toBe(JSON.stringify(data));
});

it('官方绘画旧默认可定位，重走对应地区目录，旧设备令牌不进入候选', async () => {
  fs.writeFileSync(
    path.join(source, 'capability-providers.json'),
    JSON.stringify({
      version: 3,
      routes: {
        'image-generation': {
          providerId: 'olume:image-generation',
          olumeModel: 'fixture-previous',
          token: 'private-fixture-token',
        },
      },
    }),
  );
  const { providers } = await scan();
  expect(providers.find((item) => item.key === 'drawing:olume')).toMatchObject({
    wasDrawingDefault: true,
    eligible: false,
    reasons: ['managed'],
    models: [{ id: 'fixture-previous', destination: 'manual' }],
  });
  expect(JSON.stringify(providers)).not.toContain('private-fixture-token');
});

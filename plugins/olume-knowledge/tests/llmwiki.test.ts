import { coverage } from './document-coverage.js';
// Adapted from microsoft/llmwiki 32da49bf97743431a8cb3ff46e0e31c7fc629b18,
// tests/shared/{wiki,index,mcp/server-integration}.test.ts & tests/fixtures/wiki/valid-page.md.
// Copyright (c) Microsoft Corporation. MIT, see licenses/microsoft-llmwiki.txt.
import { deepEqual, equal, match, ok, rejects } from 'node:assert/strict';
import { link, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createWikiAdapter, isWikiPath } from '../node/llmwiki.js';
import type { DocumentMutation, KnowledgeSource } from '../node/types.js';

async function fixture(t: TestContext) {
  const project = await realpath(await mkdtemp(join(tmpdir(), 'olume-wiki-')));
  t.after(() => rm(project, { recursive: true, force: true }));
  const wiki = join(project, '.wiki', 'wiki');
  await mkdir(join(wiki, 'entities'), { recursive: true });
  const source: KnowledgeSource = {
    id: 'wiki-test', type: 'llmwiki', baseUrl: project, authMode: 'local', name: '项目资料',
    enabled: true, createdAt: '', updatedAt: '', encryptedCredential: '',
  };
  return { wiki, project, source, adapter: createWikiAdapter() };
}

const turing = `---
type: entity
title: Alan Turing
tags:
  - computer-science
  - mathematics
sources:
  - raw/turing-bio.txt
created: "2026-01-15"
updated: "2026-02-20"
---

Alan Turing was a British mathematician and computer scientist.

He is widely considered the father of [theoretical computer science](concepts/cs.md)
and [artificial intelligence](concepts/ai.md).

See also: [Claude Shannon](shannon.md)
`;

const index = `# Wiki Index

## Entities

- [Alan Turing](entities/alan-turing.md) — Father of computer science #computer-science #mathematics
- [Claude Shannon](entities/claude-shannon.md) — Information theory pioneer #information-theory #mathematics

## Concepts

- [Neural Networks](concepts/neural-networks.md) — Computational models inspired by biology #ai #deep-learning
- [Turing Machine](concepts/turing-machine.md) — Abstract model of computation #computer-science

## Sources

- [Turing Biography](sources/turing-bio-summary.md) — Summary of Hodges biography #biography
`;

test('Microsoft LLM Wiki 从项目或 .wiki 打开，浏览分层目录、页面属性、来源、链接与正文', async t => {
  const { source, project, wiki, adapter } = await fixture(t);
  const doc = 'entities/alan-turing.md';
  await writeFile(join(wiki, doc), turing);
  await writeFile(join(wiki, 'index.md'), index);
  ok((await adapter.testConnection(source)).success);
  const nested = { ...source, baseUrl: join(project, '.wiki') };
  ok((await adapter.testConnection(nested)).success);
  const [base] = await adapter.listBases(source);
  equal(base.id, 'wiki');
  const entries = await adapter.listChildren(nested, base.id);
  equal(entries.find(entry => entry.kind === 'folder')?.title, '实体');
  equal(entries.find(entry => entry.id === 'index.md')?.title, '知识索引');
  const { items, incomplete } = await adapter.listTreePage(source, 'dir:entities');
  equal(incomplete, false);
  equal(items.length, 1);
  equal(items[0].title, 'Alan Turing');
  equal(items[0].id, doc);
  const detail = await adapter.getDocDetail(nested, doc);
  deepEqual(detail.tags, ['computer-science', 'mathematics']);
  equal(detail.updatedAt, '2026-02-20');
  equal(detail.attrs.find(attr => attr.label === '页面类型')?.value, '实体');
  equal(detail.attrs.find(attr => attr.label === '来源')?.value, 'raw/turing-bio.txt');
  equal(detail.attrs.find(attr => attr.label === '关联页面')?.value, 'concepts/cs.md、concepts/ai.md、shannon.md');
  const page = await adapter.listChunks(source, doc);
  match(page.items[0].text, /^Alan Turing was a British mathematician/u);
  const [hit] = await adapter.search(source, 'tURing');
  equal(hit.nodeId, doc);
  equal(hit.score, 4);
  equal(hit.sourceName, '项目资料');
  equal((await adapter.search(source, 'turing')).length, 1);
  deepEqual(await adapter.search(source, '未命中'), []);
  deepEqual(await adapter.search(source, ' '), []);
  equal(await readFile(join(wiki, 'index.md'), 'utf8'), index);
  equal(await readFile(join(wiki, doc), 'utf8'), turing);
});

test('沿用微软索引查询，中文标题权重 3、摘要 2、正文 1，漏建索引时仍可读取', async t => {
  const { source, wiki, adapter } = await fixture(t);
  await writeFile(join(wiki, '泵.md'), '水泵水泵');
  await writeFile(join(wiki, '风机.md'), '水泵');
  equal((await adapter.listChildren(source, 'wiki')).length, 3);
  deepEqual(await adapter.search(source, '水泵'), []);
  await writeFile(join(wiki, 'index.md'),
    '## 设备\n- [风机](风机.md) — 水泵配套\n- [水泵](泵.md) — 水泵操作 #设备\n- [水泵旧版](旧版.md)\n');
  const results = await adapter.search(source, '水泵');
  deepEqual(results.map(hit => [hit.path, hit.score]), [['泵.md', 7], ['风机.md', 3]]);
  equal((await adapter.search(source, '水泵', 1))[0].nodeId, '泵.md');
  equal((await adapter.listChunks(source, results[0].nodeId)).items[0].text, '水泵水泵');
  await writeFile(join(wiki, '泵.md'), '更新后的正文');
  equal((await adapter.listChunks(source, results[0].nodeId)).items[0].text, '更新后的正文');
  await rejects(adapter.getDocDetail(source, '旧版.md'));
});

test('索引、正文与目录禁止逃逸、系统设备、隐藏项、软硬链接和 raw 文件', async t => {
  const { source, project, wiki, adapter } = await fixture(t);
  const outside = join(project, '密钥.md');
  await writeFile(outside, '不可读');
  await mkdir(join(wiki, '.git'));
  await writeFile(join(wiki, '.git', 'note.md'), '不可读');
  await writeFile(join(wiki, '.配置.md'), '不可读');
  await writeFile(join(wiki, '文档.txt'), '不可读');
  await link(outside, join(wiki, '硬链接.md'));
  await symlink(outside, join(wiki, '软链接.md'), 'file');
  await symlink(project, join(wiki, '目录链接'), 'junction');
  const bad = ['../密钥.md', '../../密钥.md', 'entities/../../../密钥.md', outside, '.git/note.md',
    '.配置.md', '硬链接.md', '软链接.md', '目录链接/密钥.md', '文档.txt', 'C:\\other.md', '//host/other.md',
    'entities\\..\\密码.md', 'file:///a.md', 'file:secret.md', 'entities/\u0000.md'];
  for (const path of bad) {
    await rejects(adapter.listChunks(source, path));
    await rejects(adapter.getDocDetail(source, path));
  }
  for (const path of ['..', '.git', '../raw', project, '目录链接']) {
    await rejects(adapter.listChildren(source, 'dir:' + path));
  }
  await writeFile(join(wiki, 'index.md'), '## 目录\n' + bad.map(path => '- [测试](' + path + ')').join('\n'));
  deepEqual(await adapter.search(source, '测试'), []);
  const { items } = await adapter.listTreePage(source, 'wiki');
  deepEqual(items.map(entry => entry.id).sort(), ['dir:entities', 'index.md']);
  await rm(join(wiki, 'index.md'));
  await symlink(outside, join(wiki, 'index.md'), 'file');
  await rejects(adapter.search(source, '测试'));
});

test('拒绝未配置路径、父级替换和通过链接指定的 Wiki 根目录', async t => {
  const { source, project, wiki, adapter } = await fixture(t);
  for (const path of ['.', 'project', '../file', 'https://example.invalid', '//share/test', '/', project + '/../', project + '\u202e']) {
    equal(isWikiPath(path), false);
  }
  const alias = join(project, 'alias');
  await symlink(project, alias, 'junction');
  equal((await adapter.testConnection({ ...source, baseUrl: alias })).success, false);
  await rm(wiki, { recursive: true });
  equal((await adapter.testConnection(source)).success, false);
  await symlink(project, wiki, 'junction');
  equal((await adapter.testConnection(source)).success, false);
  await rejects(adapter.listBases(source));
  await rejects(adapter.search(source, '测试'));
});

test('页面不执行 JavaScript frontmatter，错误页面不影响同目录其他条目', async t => {
  const { source, wiki, adapter } = await fixture(t);
  await writeFile(join(wiki, '正确.md'), '---\ntitle: 正确标题\n---\n正文');
  for (const engine of ['js', 'JavaScript', 'javascript']) {
    await writeFile(join(wiki, '脚本.md'), '---' + engine + '\n({title: "不应解析"})\n---\n正文');
    await rejects(adapter.getDocDetail(source, '脚本.md'), /不支持可执行/u);
    await rejects(adapter.listChunks(source, '脚本.md'), /不支持可执行/u);
  }
  const { items, incomplete } = await adapter.listTreePage(source, 'wiki');
  equal(incomplete, true);
  deepEqual(items.filter(row => row.kind === 'doc').map(row => row.title), ['正确标题']);
});

// 以下行为取自微软 tests/shared/mcp/server-integration.test.ts 的 wiki_write_page
// 和 tests/shared/lock.test.ts，并覆盖插件的显式上传、用户目录和仅新增约束。
function upload(title: string, targetId = 'wiki', content = '请参阅 [规程](操作手册.md)。') {
  return { title, targetId, filename: title + '.md', content, bytes: new Uint8Array(Buffer.from(content)) };
}

test('新建中文实体页后即刻检索、重启后重读，索引保留已有手写内容', async t => {
  const { source, wiki, adapter } = await fixture(t);
  const previous = index + '\n<!-- 作者的额外说明 -->\n';
  await writeFile(join(wiki, 'index.md'), previous);
  const input = upload('水泵 (维护) [规程]', 'dir:entities');
  const result = await adapter.createDocument(source, input);
  const doc = 'entities/水泵-维护-规程.md';
  deepEqual(result, { title: input.title, sourceId: source.id, targetId: input.targetId, documentId: doc, status: 'completed' });
  const restarted = createWikiAdapter();
  const detail = await restarted.getDocDetail(source, doc);
  equal(detail.title, input.title);
  equal(detail.attrs.find(x => x.key === 'type')?.value, '实体');
  equal((await restarted.search(source, '水泵'))[0].nodeId, doc);
  equal((await restarted.listChunks(source, doc)).items[0].text, input.content);
  const after = await readFile(join(wiki, 'index.md'), 'utf8');
  ok(after.includes('<!-- 作者的额外说明 -->'));
  ok(after.includes('## Concepts'));
  ok(after.includes('- [水泵 \\(维护\\) \\[规程\\]](entities/水泵-维护-规程.md)'));
  await rejects(adapter.createDocument(source, { ...input, content: '不同正文' }), /documentExists/u);
  equal(await readFile(join(wiki, 'index.md'), 'utf8'), after);
  equal((await restarted.listChunks(source, doc)).items[0].text, input.content);
});

test('缺失索引时创建，原始元数据保留在正文，不解析脚本也不改写日志', async t => {
  const { source, adapter, wiki } = await fixture(t);
  const content = '---js\n({title:"不应解析"})\n---\n' + '水泵资料'.repeat(300);
  const input = upload('Safety Manual', 'wiki', content);
  const { documentId } = await adapter.createDocument(source, input);
  equal(documentId, 'safety-manual.md');
  equal((await adapter.listChunks(source, 'safety-manual.md')).items[0].text, content);
  equal((await adapter.search(source, 'Safety'))[0].title, input.title);
  deepEqual((await readdir(wiki)).sort(), ['entities', 'index.md', 'safety-manual.md']);
  equal(await readFile(join(wiki, 'index.md'), 'utf8'), '# Wiki Index\n\n## General\n\n- [Safety Manual](safety-manual.md)\n');
});

test('不覆盖未登记页面、日志、索引、链接及其他目录，拒绝超限与多行标题', async t => {
  const { source, adapter, wiki, project } = await fixture(t);
  const outside = join(project, '外部.md');
  await writeFile(outside, '外部数据');
  await symlink(project, join(wiki, '越界'), 'junction');
  await symlink(outside, join(wiki, '关联.md'), 'file');
  await link(outside, join(wiki, '别名.md'));
  await writeFile(join(wiki, '现有.md'), '保留');
  const files = await readdir(wiki);
  for (const target of ['dir:越界', 'dir:../raw', 'dir:/', 'dir:../../outside', 'dir:entities/..', 'dir:.git', 'other', 'dir:']) {
    await rejects(adapter.createDocument(source, upload('资料', target)));
  }
  for (const title of ['log', 'Index', 'A\n## B', '越界\\路径', '现有', '关联', '别名']) {
    await rejects(adapter.createDocument(source, upload(title)));
  }
  await rejects(adapter.createDocument(source, upload('超长', 'wiki', 'a'.repeat(1_000_001))), /wikiPageTooLong/u);
  equal(await readFile(outside, 'utf8'), '外部数据');
  equal(await readFile(join(wiki, '现有.md'), 'utf8'), '保留');
  deepEqual(await readdir(wiki), files);
});

test('锁与索引均拒绝软硬链接及其他非普通文件，拒绝非法编码，失败后可重试', async t => {
  const { source, adapter, project, wiki } = await fixture(t);
  const outside = join(project, '外部.md');
  await writeFile(outside, '保留');
  for (const name of ['index.md', '.llmwiki.lock']) {
    const file = join(wiki, name);
    for (const create of [() => link(outside, file), () => symlink(outside, file, 'file'), () => mkdir(file)]) {
      await create();
      await rejects(adapter.createDocument(source, upload('重试')));
      equal(await readFile(outside, 'utf8'), '保留');
      await rm(file, { recursive: true });
    }
  }
  await writeFile(join(wiki, 'index.md'), new Uint8Array([0xff, 0xfe]));
  await rejects(adapter.createDocument(source, upload('重试')), /writeDenied/u);
  deepEqual((await readdir(wiki)).sort(), ['entities', 'index.md']);
  await rm(join(wiki, 'index.md'));
  equal((await adapter.createDocument(source, upload('重试'))).documentId, '重试.md');
});

test('微软锁协议等待其他进程、恢复过期锁，并发写入不互相覆盖', async t => {
  const { source, adapter, wiki } = await fixture(t);
  const lock = join(wiki, '.llmwiki.lock');
  await writeFile(lock, '');
  const pending = adapter.createDocument(source, upload('第一份'));
  await new Promise(resolve => setTimeout(resolve, 70));
  deepEqual((await readdir(wiki)).sort(), ['.llmwiki.lock', 'entities']);
  await rm(lock);
  await pending;
  await writeFile(lock, '');
  const old = new Date(Date.now() - 60_000);
  await utimes(lock, old, old);
  await Promise.all(['第二份', '第三份'].map(title => adapter.createDocument(source, upload(title))));
  equal((await adapter.search(source, '份')).length, 3);
  deepEqual((await readdir(wiki)).sort(), ['entities', 'index.md', '第一份.md', '第二份.md', '第三份.md'].sort());
});

// Adapted from microsoft/llmwiki tests/shared/{delete,wiki-rename,crosslinks,update-index-entry}.test.ts
// 32da49bf97743431a8cb3ff46e0e31c7fc629b18. Microsoft Corporation, MIT.
async function managedWiki(t: TestContext) {
  const { source, wiki, project, adapter } = await fixture(t);
  const path = 'entities/alan-turing.md';
  const raw = turing.replace('type: entity', 'type: entity\n# 客户自定义\nowner:\n  team: 资料组');
  const catalog = '<!-- 手写说明 -->\n' + index;
  await writeFile(join(wiki, path), raw);
  await writeFile(join(wiki, 'index.md'), catalog);
  const read = (name: string) => readFile(join(wiki, name), 'utf8');
  const inspect = (id = path) => adapter.inspectDocument(source, id);
  const change = async (options: Omit<DocumentMutation, 'nodeId' | 'expectedVersion'>, id = path) => {
    const result = await adapter.mutateDocument(source, { nodeId: id, expectedVersion: (await inspect(id)).version, ...options });
    covered('llmwiki', options.action);
    return result;
  };
  return { path, wiki, project, source, adapter, inspect, change, read, raw, catalog };
}

test('微软原版正文修改、追加、文件覆盖保留自定义属性和索引，旧版本不可覆盖新内容', async t => {
  const { path, adapter, source, inspect, change, read, catalog } = await managedWiki(t);
  const old = await inspect();
  deepEqual(old.actions, ['edit', 'append', 'replace', 'rename', 'metadata', 'crosslink', 'move', 'delete']);
  await change({ action: 'edit', content: '新内容' });
  await rejects(adapter.mutateDocument(source, { nodeId: path, expectedVersion: old.version, action: 'delete' }), /documentChanged/);
  await change({ action: 'append', content: '第二段' });
  equal((await inspect()).content, '新内容\n\n第二段');
  await change({ action: 'replace', filename: '新文件.md', bytes: Buffer.from('---\ntitle: 正文\n---\n完整替换') });
  const result = await inspect();
  equal(result.title, old.title);
  equal(result.content, '---\ntitle: 正文\n---\n完整替换');
  match(await read(path), /# 客户自定义\nowner:\n  team: 资料组/u);
  equal(await read('index.md'), catalog);
  await rejects(change({ action: 'replace', filename: '乱码.txt', bytes: Buffer.from([0xff]) }), /formatUnsupported/);
  await rejects(change({ action: 'edit', content: '文'.repeat(1_000_001) }), /wikiPageTooLong/);
  equal((await inspect()).version, result.version);
});

test('改标题、类型、标签、摘要、分类与追加合法来源，同步微软索引，保留其他条目', async t => {
  const { wiki, path, change, inspect, read, adapter, source } = await managedWiki(t);
  await mkdir(join(wiki, 'sources'));
  await writeFile(join(wiki, 'sources/bio.md'), '来源摘要');
  await change({ action: 'rename', title: '图灵（资料）' });
  await change({ action: 'metadata', pageType: '人物', tags: ['数学', '历史'], category: '计算机史', summary: '人工智能先驱',
    sources: ['sources/bio.md', 'sources/bio.md'] });
  const state = await inspect();
  equal(state.title, '图灵（资料）');
  equal(state.pageType, '人物');
  equal(state.category, '计算机史');
  equal(state.summary, '人工智能先驱');
  deepEqual(state.tags, ['数学', '历史']);
  deepEqual(state.sources, ['raw/turing-bio.txt', 'sources/bio.md']);
  equal((await adapter.search(source, '图灵', 10))[0].nodeId, path);
  match(await read(path), /team: 资料组/u);
  const current = await read('index.md');
  match(current, /^<!-- 手写说明 -->/u);
  match(current, /Claude Shannon.*#information-theory #mathematics/u);
  match(current, /## 计算机史\n\n- \[图灵（资料）\]\(entities\/alan-turing\.md\) — 人工智能先驱 #数学 #历史/u);
  await rejects(change({ action: 'metadata', sources: ['sources/../index.md'] }), /invalidRequest/);
  await rejects(change({ action: 'metadata', sources: ['sources/not-found.md'] }), /invalidRequest/);
  await rejects(change({ action: 'metadata', tags: Array(51).fill('超限') }), /invalidRequest/);
  await rejects(change({ action: 'metadata', summary: '意外标题\n## 新分类' }), /invalidRequest/);
  await writeFile(join(wiki, 'index.md'), current.replace('人工智能先驱', '外部修订'));
  await rejects(adapter.mutateDocument(source, { action: 'rename', title: '变更', expectedVersion: state.version, nodeId: path }),
    /documentChanged/);
});

test('跨目录交叉链接采用相对路径，去重；移动时改反链和文件名衍生的标题，既有目标不覆盖', async t => {
  const { wiki, path, change, inspect, read, raw } = await managedWiki(t);
  const other = 'other.md';
  await writeFile(join(wiki, other), '---\ntitle: 其他资料\n---\n[图灵](' + path + ') 和 [图灵](' + path + ')');
  await rejects(change({ action: 'move', targetId: 'wiki', title: 'other' }), /documentExists/);
  equal(await read(path), raw);
  await change({ action: 'crosslink', targetId: other });
  await change({ action: 'crosslink', targetId: other });
  equal((await read(path)).split('## See also\n\n- [其他资料](../other.md)').length, 2);
  const result = await change({ action: 'move', targetId: 'wiki', title: '图灵' });
  equal(result.documentId, '图灵.md');
  await rejects(read(path), /ENOENT/);
  equal((await inspect(result.documentId)).title, '图灵');
  match(await read('图灵.md'), /\[其他资料\]\(other.md\)/u);
  match(await read(other), /\[图灵\]\(图灵.md\) 和 \[图灵\]\(图灵.md\)/u);
  match(await read('index.md'), /\[图灵\]\(图灵.md\) — Father of computer science/u);
  await change({ action: 'rename', title: '手动命名' }, '图灵.md');
  await change({ action: 'move', targetId: 'dir:entities', title: '归档' }, '图灵.md');
  equal((await inspect('entities/归档.md')).title, '手动命名');
});

test('删除仅移除选中页面和索引条目，保留反链，原版日志追加遗漏链接警告，系统页只读', async t => {
  const { wiki, path, change, inspect, read, catalog } = await managedWiki(t);
  const other = '[图灵](' + path + ')';
  await writeFile(join(wiki, 'other.md'), other);
  await writeFile(join(wiki, 'log.md'), '# 记录\n');
  const result = await change({ action: 'delete' });
  await rejects(read(path), /ENOENT/);
  match(result.warning ?? '', /other.md/);
  equal(await read('other.md'), other);
  equal(await read('index.md'), catalog.split('\n').filter(line => !line.includes(path)).join('\n'));
  match(await read('log.md'), /^# 记录\n## \[\d{4}-\d\d-\d\d\] deleted \| entities\/alan-turing.md\n\nPage deleted. Still linked from: other.md./u);
  for (const file of ['index.md', 'log.md']) {
    deepEqual((await inspect(file)).actions, []);
    await rejects(change({ action: 'delete' }, file), /unsupportedAction/);
  }
});

test('目标目录和来源、反链及日志无法通过软硬链接越权，回滚失败前已写入的页面与索引', async t => {
  const { wiki, path, project, change, read, raw, catalog } = await managedWiki(t);
  await mkdir(join(project, 'outside'));
  await symlink(join(project, 'outside'), join(wiki, 'secret'), 'dir');
  await rejects(change({ action: 'move', targetId: 'dir:secret' }), /writeDenied/);
  await rejects(change({ action: 'move', targetId: 'dir:../outside' }), /writeDenied/);
  deepEqual(await readdir(join(project, 'outside')), []);
  const external = join(project, 'outside', 'page.md');
  await writeFile(external, '绝不修改');
  await symlink(external, join(wiki, 'log.md'));
  await rejects(change({ action: 'delete' }), /writeDenied/);
  await rm(join(wiki, 'log.md'));
  await link(external, join(wiki, 'log.md'));
  await rejects(change({ action: 'delete' }), /writeDenied/);
  await rm(join(wiki, 'log.md'));
  await writeFile(join(wiki, 'log.md'), '# 只读\n', { mode: 0o444 });
  await rejects(change({ action: 'delete' }), /writeDenied/);
  equal(await read(path), raw);
  equal(await read('index.md'), catalog);
  equal(await read('log.md'), '# 只读\n');
  equal(await readFile(external, 'utf8'), '绝不修改');
  equal((await readdir(wiki)).some(file => file.startsWith('.')), false);
});

test('无类型页面可以补充类型，更新自定义属性时保留 Markdown 缩进和尾空格，大小写别名不能绕过索引', async t => {
  const { wiki, path, inspect, change, read } = await managedWiki(t);
  const body = '\n    第一行代码\n\n正文末尾  \n';
  await writeFile(join(wiki, path), '---\nowner: 本机\n---\n' + body);
  equal((await inspect()).pageType, '');
  await change({ action: 'metadata', pageType: '自定义' });
  equal((await inspect()).pageType, '自定义');
  const page = await read(path);
  match(page, /owner: 本机/u);
  ok(page.endsWith(body));
  await rejects(inspect('entities/ALAN-TURING.md'), /documentChanged|ENOENT/);
  equal(await read(path), page);
});

const covered = coverage('llmwiki');

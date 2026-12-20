// Adapted from microsoft/llmwiki @ 32da49bf97743431a8cb3ff46e0e31c7fc629b18
// tests/shared/{lint,lint-fix,fix,ingest-context,bulk-ingest,sources,mcp/maintenance-tools}.test.ts.
// Copyright (c) Microsoft Corporation. MIT, see licenses/microsoft-llmwiki.txt.
import { deepEqual, doesNotMatch, equal, match, ok, rejects } from 'node:assert/strict';
import { chmod, link, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { recordManagement } from './library-coverage.js';
import { createWikiAdapter } from '../node/llmwiki.js';
import { manageLibrary, stageLibrary } from '../node/library-management.js';
import type { KnowledgeSource, LibraryInput } from '../node/types.js';

async function fixture(t: TestContext, initialize = true) {
  const baseUrl = await realpath(await mkdtemp(join(tmpdir(), 'wiki-maintenance-')));
  t.after(() => rm(baseUrl, { recursive: true, force: true }));
  const root = join(baseUrl, '.wiki');
  const source: KnowledgeSource = { type: 'llmwiki', id: 'test', name: '测试库', baseUrl, authMode: 'local',
    encryptedCredential: '', enabled: true, createdAt: '', updatedAt: '' };
  const adapter = createWikiAdapter();
  const plan = async (action: string, values: LibraryInput['values'] = {}) => {
    const input = { action, values, baseId: action === 'wikiInit' ? undefined : 'wiki' };
    const catalog = await adapter.libraryActions(source, input.baseId, input);
    const result = await adapter.planLibrary(source, input);
    if (catalog.actions.find(item => item.id === action)?.readOnly) recordManagement('llmwiki', input.action);
    return { ...result, async commit() {
      const committed = await result.commit();
      if (committed.status === 'completed' && result.count) recordManagement('llmwiki', input.action);
      return committed;
    } };
  };
  const read = (file: string) => readFile(join(root, file), 'utf8');
  const write = (file: string, data: string | Buffer) => writeFile(join(root, file), data);
  const preview = async (action: string, values: LibraryInput['values'] = {}) => {
    const result = await plan(action, values);
    const second = await plan(action, values);
    for (const key of ['summary', 'details', 'version', 'count'] as const) deepEqual(result[key], second[key]);
    return result;
  };
  if (initialize) await (await plan('wikiInit')).commit();
  return { source, adapter, root, plan, read, write, preview };
}

test('未初始化项目仅可预览建库，确认后创建微软目录与标准模板，不覆盖已有资料', async t => {
  const { source, adapter, root, read, plan, preview } = await fixture(t, false);
  deepEqual((await adapter.libraryActions(source)).actions.map(item => item.id), ['wikiInit']);
  const init = await preview('wikiInit');
  await rejects(readdir(root), /ENOENT/);
  await init.commit();
  match(await read('AGENTS.md'), /Wiki Schema/);
  match(await read('wiki/log.md'), /initialized/);
  deepEqual((await readdir(join(root, 'wiki'))).sort(), ['concepts', 'entities', 'index.md', 'log.md', 'sources']);
  deepEqual(await readdir(join(root, 'raw')), []);
  await rejects(plan('wikiInit'), /unsupportedAction/);
  await rejects(init.commit(), /documentExists/);
  await rejects(adapter.libraryActions(source, 'unknown'), /invalidRequest/);
});

test('原版六类检查与分层修复。补建索引保留手写内容，整理属性不删除，全库修复显示真实删除范围', async t => {
  const { plan, preview, write, read } = await fixture(t);
  const old = '# Wiki Index\n\n<!-- 说明 -->\n## Entities\n\n- [遗留](entities/stale.md) — 需清理\n';
  await write('wiki/index.md', old);
  const body = '---\nowner: 研发组\n---\n\n    [缺页](missing.md)\n';
  await write('wiki/entities/pump.md', body);
  match((await preview('wikiStatus')).summary, /1 篇页面.*0%/u);
  const lint = await preview('wikiLint');
  const report = lint.details!.join('\n');
  for (const name of ['失效的链接', '孤立页', '缺少索引', '失效的索引', '被引用的页面不存在', '缺少类型']) {
    ok(report.includes(name), name);
  }
  equal((await plan('wikiLint', { categories: ['broken-links'] })).details?.length, 1);
  await rejects(lint.commit(), /unsupportedAction/);
  const repair = await preview('wikiRebuild');
  match(repair.details!.join('\n'), /entities\/pump.md/);
  equal(await read('wiki/index.md'), old);
  await repair.commit();
  equal(await read('wiki/entities/pump.md'), body);
  match(await read('wiki/index.md'), /<!-- 说明 -->[\s\S]*entities\/pump.md/);
  doesNotMatch(await read('wiki/index.md'), /stale.md/);
  match((await plan('wikiStatus')).summary, /100%/u);
  await (await preview('wikiRepair')).commit();
  const updated = await read('wiki/entities/pump.md');
  match(updated, /owner: 研发组/u);
  match(updated, /type: entity/);
  match(updated, /title: Pump/);
  ok(updated.endsWith('    [缺页](missing.md)\n'));
  const orphan = '---\nsources: [sources/gone.md]\n---\n待清理';
  await write('wiki/concepts/old.md', orphan);
  const fix = await preview('wikiFix');
  match(fix.summary, /删除 1 篇页面/u);
  match(fix.details!.join('\n'), /永久删除 · wiki\/concepts\/old.md/u);
  equal(await read('wiki/concepts/old.md'), orphan);
  await fix.commit();
  await rejects(read('wiki/concepts/old.md'), /ENOENT/);
  match(await read('wiki/log.md'), /lint-fix/);
  ok((await plan('wikiLog')).details!.length >= 2);
  match((await plan('wikiIndex')).details!.join('\n'), /Pump/);
});

test('来源需单独确认，支持原件检索、批量摄入、跳过重复项与只重新摄入选中的来源', async t => {
  const { source, adapter, plan, preview, read, write, root } = await fixture(t);
  await mkdir(join(root, 'raw/资料'));
  await write('raw/资料/中文.txt', '甲'.repeat(520));
  await write('raw/设备.md', '乙');
  const stage = stageLibrary({ action: 'wikiIngest', baseId: 'wiki' });
  deepEqual(await manageLibrary(adapter, source, stage, Buffer.from('{}'), 'preview', false),
    { needsSourceFiles: true, name: source.name });
  const search = await preview('wikiSources', { query: '中文' });
  equal(search.details?.length, 1);
  match(search.details![0], /资料\/中文.txt.*未摄入/u);
  const sourcePreview = await preview('wikiSources', { path: '资料/中文.txt' });
  equal(sourcePreview.exportText, '甲'.repeat(520));
  await rejects(plan('wikiSources', { path: '../AGENTS.md' }), /invalidRequest/);
  const ingest = await preview('wikiIngest');
  match(ingest.summary, /摄入 2 份/u);
  deepEqual(await readdir(join(root, 'wiki/sources')), []);
  await ingest.commit();
  const summary = await read('wiki/sources/中文-summary.md');
  ok(summary.endsWith('甲'.repeat(500) + '…\n'));
  match(summary, /source_path: raw\/资料\/中文.txt/u);
  match(await read('wiki/sources/设备-summary.md'), /乙/u);
  equal((await plan('wikiIngest')).count, 0);
  await write('raw/资料/中文.txt', '原件更新');
  await write('raw/设备.md', '未选中');
  const retry = await preview('wikiReingest', { paths: '资料/中文.txt' });
  match(retry.details!.join('\n'), /覆盖摘要.*中文-summary.md/u);
  await retry.commit();
  match(await read('wiki/sources/中文-summary.md'), /原件更新/u);
  doesNotMatch(await read('wiki/sources/设备-summary.md'), /未选中/u);
  equal((await read('wiki/index.md')).split('中文-summary.md').length, 2);
  const old = await plan('wikiReingest');
  await write('raw/设备.md', '再一次更新');
  await rejects(old.commit(), /documentChanged/);
  await rejects(plan('wikiIngest', { paths: '../AGENTS.md' }), /invalidRequest/);
});

test('同名冲突预演不误覆盖、移除不误删。显式覆盖须锁定具体摘要，强制重新摄入页面不改变原页', async t => {
  const { plan, preview, read, write } = await fixture(t);
  await write('raw/pump.txt', '原件甲');
  await write('raw/pump.md', '原件乙');
  const collisions = await preview('wikiReingest');
  equal(collisions.count, 0);
  equal((await collisions.commit()).status, 'partial');
  await rejects(read('wiki/sources/pump-summary.md'), /ENOENT/);
  await (await plan('wikiIngest', { paths: 'pump.txt' })).commit();
  const conflict = await plan('wikiReingest', { paths: 'pump.md' });
  equal(conflict.count, 0);
  match(conflict.details![0], /其他来源/u);
  const denied = await plan('wikiRemove', { paths: 'pump.md' });
  await denied.commit();
  equal(await read('raw/pump.md'), '原件乙');
  match(await read('wiki/sources/pump-summary.md'), /原件甲/u);
  const replace = await preview('wikiReingest', { paths: 'pump.md', conflict: 'replace' });
  match(replace.details!.join('\n'), /覆盖其他来源/u);
  await replace.commit();
  match(await read('wiki/sources/pump-summary.md'), /原件乙/u);
  const rawOnly = await preview('wikiRemove', { paths: 'pump.txt', scope: 'only' });
  await rawOnly.commit();
  await rejects(read('raw/pump.txt'), /ENOENT/);
  match(await read('wiki/sources/pump-summary.md'), /原件乙/u);
  await write('wiki/entities/entry.md', '页面内容');
  await (await preview('wikiIngestPages', { documents: ['entities/entry.md'], mode: 'force' })).commit();
  match(await read('wiki/sources/entry-summary.md'), /页面内容/u);
  equal(await read('wiki/entities/entry.md'), '页面内容');
});

test('原版关联来源移除只删原件、摘要和已失去全部来源的页面，保留其他来源与共享派生页', async t => {
  const { plan, preview, read, write } = await fixture(t);
  await write('raw/one.txt', '原件一');
  await write('raw/two.txt', '原件二');
  await (await plan('wikiIngest')).commit();
  await write('wiki/entities/single.md', '---\nsources: [sources/one-summary.md]\n---\n只引用一份');
  await write('wiki/concepts/both.md', '---\nsources: [sources/one-summary.md, sources/two-summary.md]\n---\n共享文档');
  await rejects(plan('wikiRemove'), /invalidRequest/);
  const removal = await preview('wikiRemove', { paths: 'one.txt' });
  for (const file of ['raw/one.txt', 'wiki/sources/one-summary.md', 'wiki/entities/single.md']) {
    ok(removal.details!.includes('永久删除 · ' + file));
    ok(await read(file));
  }
  await removal.commit();
  await rejects(read('raw/one.txt'), /ENOENT/);
  await rejects(read('wiki/sources/one-summary.md'), /ENOENT/);
  await rejects(read('wiki/entities/single.md'), /ENOENT/);
  match(await read('wiki/concepts/both.md'), /共享文档/u);
  equal(await read('raw/two.txt'), '原件二');
  match(await read('wiki/log.md'), /removed \| one.txt/);
});

test('批量关联和删除锁定预览版本。过期预览、错选系统文件和未授权路径不能写入', async t => {
  const { root, write, read, preview, plan } = await fixture(t);
  const from = 'entities/start.md';
  const documents = ['entities/one.md', 'concepts/two.md'];
  await write('wiki/' + from, '起始页');
  for (const path of documents) await write('wiki/' + path, path);
  const links = await preview('wikiLinks', { from, documents });
  await links.commit();
  match(await read('wiki/' + from), /one.md[\s\S]*\.\.\/concepts\/two.md/u);
  equal((await plan('wikiLinks', { from, documents })).count, 0);
  await rejects(plan('wikiDelete', { documents: ['index.md'] }), /invalidRequest/);
  const removal = await plan('wikiDelete', { documents });
  await write('wiki/' + documents[0], '临时修改');
  await rejects(removal.commit(), /documentChanged/);
  ok(await read('wiki/' + documents[1]));
  await (await preview('wikiDelete', { documents })).commit();
  await rejects(read('wiki/' + documents[1]), /ENOENT/);
  await symlink(join(root, 'AGENTS.md'), join(root, 'raw/link.txt'));
  match((await plan('wikiStatus')).summary, /1 篇页面/u);
  await rejects(plan('wikiSources'), /writeDenied/);
  await rm(join(root, 'raw/link.txt'));
  await link(join(root, 'AGENTS.md'), join(root, 'raw/link.txt'));
  await rejects(plan('wikiIngest'), /writeDenied/);
});

test('删除原件失败后反向恢复索引、日志、已删除文件和二进制原件', async t => {
  const { root, read, write, plan } = await fixture(t);
  const bytes = Buffer.from([0, 128, 255, 22]);
  await write('raw/a.bin', bytes);
  await write('raw/b.txt', '只读原件');
  await write('wiki/sources/b-summary.md', '---\nsource_path: raw/b.txt\n---\n保留摘要');
  await chmod(join(root, 'raw/b.txt'), 0o444);
  const before = await read('wiki/log.md');
  const change = await plan('wikiRemove', { paths: 'a.bin\nb.txt' });
  await rejects(change.commit(), /writeDenied/);
  deepEqual(await readFile(join(root, 'raw/a.bin')), bytes);
  match(await read('wiki/sources/b-summary.md'), /保留摘要/u);
  equal(await read('wiki/log.md'), before);
});

// 与微软原始 MCP 工具读写同一临时库。普通单测与发布门禁都不依赖本地上游源码。
const upstreamRoot = process.env.OLUME_WIKI_MCP_ROOT;
if (upstreamRoot) test('微软 MCP 与插件交叉验证建库、原件摄入、全库修复与索引统计', async t => {
  const { pathToFileURL } = await import('node:url');
  const upstream = (path: string) => import(pathToFileURL(join(upstreamRoot, 'packages/core/src', path)).href);
  const { handleReadToolCall } = await upstream('mcp/read-tools.ts');
  const { handleWriteToolCall } = await upstream('mcp/write-tools.ts');
  const { root, read, write, plan } = await fixture(t);
  const readTool = async (name: string, data: Record<string, unknown> = {}) => JSON.parse(await handleReadToolCall(name, data, root));
  const writeTool = async (name: string, data: Record<string, unknown>) => JSON.parse(await handleWriteToolCall(name, data, root));
  equal((await readTool('wiki_status')).wiki_page_count, 0);
  await write('raw/document.txt', '预览正文。'.repeat(150));
  await (await plan('wikiIngest')).commit();
  const summary = 'wiki/sources/document-summary.md';
  const actual = await read(summary);
  const reingest = await writeTool('wiki_ingest_with_context', { sourcePath: 'raw/document.txt', force: true });
  equal(reingest.ingest.status, 'success');
  equal(await read(summary), actual);
  await write('wiki/entities/broken.md', '---\nsources: [sources/missing.md]\n---\n资料');
  await write('wiki/concepts/topic.md', '关联主题');
  const dryRun = await writeTool('wiki_fix', { dryRun: true });
  const fix = await plan('wikiFix');
  deepEqual(dryRun.removed_pages, ['entities/broken.md']);
  ok(fix.details?.includes('永久删除 · wiki/entities/broken.md'));
  ok(fix.summary.includes('修复 ' + dryRun.fixedCount + ' 项'));
  await fix.commit();
  equal((await readTool('wiki_status')).index_coverage_pct, 100);
  equal((await writeTool('wiki_fix', { dryRun: true })).fixedCount, 0);
  equal((await readTool('wiki_lint')).errorCount, 0);
});


test('原件二次授权、确认后重新预演、过期后拒绝提交及成功重新摄入', async t => {
  const { source, adapter, read, write, root } = await fixture(t);
  await write('raw/note.md', '第一版');
  const bytes = Buffer.from(JSON.stringify({ paths: 'note.md' }));
  const stage = stageLibrary({ action: 'wikiIngest', baseId: 'wiki' });
  const invoke = (phase: 'preview' | 'commit') => manageLibrary(adapter, source, stage, bytes, phase, true);
  await invoke('preview');
  ok(stage.preview?.digest);
  await write('raw/note.md', '第二版');
  await rejects(invoke('commit'), /documentChanged/);
  deepEqual(await readdir(join(root, 'wiki/sources')), []);
  await invoke('preview');
  const result = await invoke('commit');
  ok('status' in result && result.status === 'completed');
  match(await read('wiki/sources/note-summary.md'), /第二版/u);
  await rm(join(root, 'wiki/index.md'));
  const repair = stageLibrary({ action: 'wikiRebuild', baseId: 'wiki' });
  const empty = Buffer.from('{}');
  await manageLibrary(adapter, source, repair, empty, 'preview', false);
  await manageLibrary(adapter, source, repair, empty, 'commit', false);
  match(await read('wiki/index.md'), /sources\/note-summary.md/u);
});

test('微软索引支持逐条改摘要、标签和分类，保留手写行及正文，支持按标题标签查找与反查链接', async t => {
  const { plan, preview, write, read } = await fixture(t);
  const path = 'entities/pump.md';
  await write('wiki/' + path, '# 水泵\n');
  await write('wiki/concepts/main.md', '# 供水\n[泵站](../entities/pump.md)\n');
  await write('wiki/index.md', '# Wiki Index\n\n原有说明\n## Entities\n- [水泵](entities/pump.md) — 原始摘要 #旧\n');
  const documents = [path];
  const options = { documents, category: '设备', tags: '检修，泵站', summary: '新摘要' };
  const stage = await preview('wikiUpdateIndex', options);
  match(await read('wiki/index.md'), /原始摘要/u);
  await stage.commit();
  const changed = await read('wiki/index.md');
  match(changed, /原有说明/u);
  match(changed, /## 设备/u);
  equal(await read('wiki/' + path), '# 水泵\n');
  match((await plan('wikiIndex', { title: '水', tags: '检修' })).details!.join(''), /新摘要/u);
  equal((await plan('wikiIndex', { title: '水', tags: '其他' })).details?.length, 0);
  match((await plan('wikiBacklinks', { documents })).details!.join(''), /concepts\/main\.md .*泵站/u);
  await (await plan('wikiUpdateIndex', { documents, clear: ['summary', 'tags'] })).commit();
  doesNotMatch(await read('wiki/index.md'), /新摘要|#检修/u);
  await rejects(plan('wikiUpdateIndex', { ...options, category: '分类\n## 非法' }), /invalidRequest/);
});

test('原件选择、上下文预演、覆盖碰撞和版本复核，取消与失效不改文件', async t => {
  const { preview, plan, read, write } = await fixture(t);
  const files = JSON.stringify([{ name: '供水.md', base64: Buffer.from('pump station readings').toString('base64') }]);
  const add = await preview('wikiImport', { files });
  await rejects(read('raw/供水.md'), /ENOENT/);
  await add.commit();
  equal(await read('raw/供水.md'), 'pump station readings');
  const result = await preview('wikiContext', { path: '供水.md' });
  match(result.summary, /词数 3/u);
  await rejects(result.commit(), /unsupportedAction/);
  await rejects(plan('wikiImport', { files }), /documentExists/);
  const replace = await plan('wikiImport', { files, replace: 'yes' });
  await write('raw/供水.md', '发生变化');
  await rejects(replace.commit(), /documentChanged/u);
  equal(await read('raw/供水.md'), '发生变化');
  await (await plan('wikiImport', { files, replace: 'yes' })).commit();
  equal(await read('raw/供水.md'), 'pump station readings');
});

test('批量导入的摘要冲突单独处理，跳过项不复制，允许覆盖摘要不会覆盖原件', async t => {
  const { read, plan, preview } = await fixture(t);
  const files = (...names: string[]) => JSON.stringify(names.map(name => ({ name, base64: Buffer.from(name).toString('base64') })));
  await (await plan('wikiImport', { files: files('pump.txt') })).commit();
  const mixed = await preview('wikiImport', { files: files('pump.md', 'water.md'), conflict: 'skip' });
  match(mixed.summary, /摄入 1 份来源，跳过 1 份/u);
  equal((await mixed.commit()).status, 'partial');
  await rejects(read('raw/pump.md'), /ENOENT/);
  equal(await read('raw/water.md'), 'water.md');
  await (await plan('wikiImport', { files: files('pump.md'), conflict: 'replace', replace: 'stop' })).commit();
  match(await read('wiki/sources/pump-summary.md'), /pump\.md/u);
  equal(await read('raw/pump.txt'), 'pump.txt');
  await rejects(plan('wikiImport', { files: files('pump.txt'), conflict: 'replace', replace: 'stop' }), /documentExists/);
});

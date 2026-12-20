import { uploadFiles } from './library-files.js';
import { findEntries, updateIndex } from './vendor/llmwiki/index-ops.js';
import { getBacklinks } from './vendor/llmwiki/maintenance/backlinks.js';
import { createHash } from 'node:crypto';
import { lstat, mkdir, rmdir } from 'node:fs/promises';
import { basename, dirname, join, parse, posix, relative, sep } from 'node:path';
import { assertAsyncDirectoryGuard } from '../../../packages/browser-control-runtime/src/_generated/vendor/fs-safe/dist/directory-guard.js';
import { assertNoSymlinkParents } from '../../../packages/browser-control-runtime/src/_generated/vendor/fs-safe/dist/symlink-parents.js';
import type { KnowledgeSource, LibraryAction, LibraryField, LibraryInput, LibraryManager, LibraryPlan, LibraryResult, LibraryState } from './types.js';
import type { FileEdit } from './llmwiki.js';
import {
  commitEdits, directory, exclusiveWrite, guardDirectory, readLocalFile, replaceBody, validRelativePath, wikiDirectory, wikiProject,
} from './llmwiki.js';
import { canExtractText, extractDocumentText } from './document-text.js';
import { isNotFoundError } from './vendor/llmwiki/errors.js';
import { withWikiLock } from './vendor/llmwiki/lock.js';
import { addCrosslinks, backlinks, isSpecialWikiFile, readPage } from './vendor/llmwiki/wiki.js';
import { slugify } from './vendor/llmwiki/utils.js';
import { deletionLog } from './vendor/llmwiki/write-tools.js';
import { AGENTS_CONTENT, DIRS, INDEX_CONTENT } from './vendor/llmwiki/maintenance/init.js';
import { bulkIngest } from './vendor/llmwiki/maintenance/bulk-ingest.js';
import { fixWiki, removeSourcePages } from './vendor/llmwiki/maintenance/fix.js';
import { ingestWithContext } from './vendor/llmwiki/maintenance/ingest-context.js';
import { lintFix, lintWiki } from './vendor/llmwiki/maintenance/lint.js';
import type { LintFinding } from './vendor/llmwiki/maintenance/lint.js';
import { appendEntry, readLog } from './vendor/llmwiki/maintenance/log.js';
import { getWikiStatus } from './vendor/llmwiki/maintenance/status.js';
import { listSources } from './vendor/llmwiki/maintenance/sources.js';
import { deletePage, readIndex, simulate } from './vendor/llmwiki/maintenance/io.js';
import type { WikiView } from './vendor/llmwiki/maintenance/io.js';

export const wikiManager: LibraryManager = { libraryActions, planLibrary };

const sourceAccess = { group: '来源维护', requiresSourceFiles: true };
const categories: Record<string, string> = {
  'broken-links': '失效的链接', 'orphan-pages': '未被引用的孤立页', 'index-completeness': '缺少索引',
  'stale-entries': '失效的索引', 'missing-pages': '被引用的页面不存在', 'frontmatter-validation': '页面属性',
};
const indexCategories = new Map([
  ['Entities', '实体'], ['Concepts', '概念'], ['Sources', '来源'], ['General', '通用'], ['Uncategorized', '未分类'],
]);
const documents: LibraryField = { key: 'documents', kind: 'documents', label: '选择页面', required: true };
const paths: LibraryField = {
  key: 'paths', kind: 'textarea', label: '原件相对路径', hint: '以 raw/ 为起点，每行一条，例如 培训/设备.md。留空处理全部原件。',
};
const conflict: LibraryField = {
  key: 'conflict', kind: 'select', label: '摘要属于其他来源时', value: 'skip',
  options: [{ id: 'skip', title: '保留并提示' }, { id: 'replace', title: '预览并确认覆盖' }],
};
const initialize: LibraryAction = {
  id: 'wikiInit', label: '初始化 Wiki', effect: '在已授权项目内创建 .wiki 目录和微软标准文件，不覆盖已有内容。',
};
const filters: LibraryField[] = [
  { key: 'title', label: '标题关键词（选填）' }, { key: 'tags', label: '匹配任意标签（选填，空格或逗号分隔）' },
];
const actions: LibraryAction[] = [
  { id: 'wikiBacklinks', label: '查看反向链接', effect: '按目标页查找引用它的页面和链接文字。', fields: [documents], readOnly: true },
  { id: 'wikiUpdateIndex', label: '修改索引条目', effect: '仅改选中页面的分类、摘要或标签，不改正文。留空保留原值。',
    fields: [documents, { key: 'category', label: '分类' }, { key: 'summary', label: '摘要' }, { key: 'tags', label: '标签（空格或逗号分隔）' },
      { key: 'clear', kind: 'multi', label: '清除指定属性', options: [{ id: 'summary', title: '摘要' }, { id: 'tags', title: '标签' }] }] },
  { id: 'wikiImport', label: '导入外部原件', ...sourceAccess, effect: '把所选文件复制到 raw/ 并生成来源摘要、索引和日志，重名时按选择处理。',
    fields: [{ key: 'files', kind: 'files', label: '选择文件', required: true },
      { key: 'replace', label: '原件已存在时', kind: 'select', value: 'stop',
        options: [{ id: 'stop', title: '停止并保留原件' }, { id: 'yes', title: '同时覆盖原件及摘要' }] }, conflict] },
  { id: 'wikiContext', label: '分析摄入上下文', ...sourceAccess, readOnly: true, fields: [{ key: 'path', label: '原件相对路径', required: true }],
    effect: '预演摄入，列出来源类型、词数和相关页面，不改动文件。' },
  { id: 'wikiStatus', label: '库概况', effect: '统计页面、索引覆盖率及最近维护日期。', readOnly: true },
  { id: 'wikiIndex', label: '查看索引', effect: '查看分类、路径、标题、标签与摘要。', fields: filters, readOnly: true },
  { id: 'wikiLog', label: '维护日志', effect: '查看 Wiki 维护历史。', readOnly: true },
  { id: 'wikiLint', label: '检查问题', effect: '按类别检查页面、链接、索引及属性。', readOnly: true,
    fields: [{ key: 'categories', kind: 'multi', label: '检查范围（留空检查全部）',
      options: Object.entries(categories).map(([id, title]) => ({ id, title })) }] },
  { id: 'wikiRebuild', label: '修复索引', effect: '移除失效条目，补录遗漏的页面。缺少索引文件时重建。保留手写内容。' },
  { id: 'wikiRepair', label: '整理页面', effect: '修复索引，补齐页面缺失的标题、类型、标签和创建日期。不会删除页面。' },
  { id: 'wikiFix', label: '全库修复', effect: '删除所有来源摘要均已丢失的实体和概念页面，修复索引、补齐属性、追加日志。请先核对删除清单。' },
  { id: 'wikiLinks', label: '批量添加关联', effect: '在指定页添加指向所选页面的关联链接，已有条目会跳过。',
    fields: [{ key: 'from', label: '起始页相对路径', hint: '例如 entities/水泵.md', required: true }, documents] },
  { id: 'wikiDelete', label: '批量删除页面', effect: '永久删除所选页面及索引条目。其他页面的链接可能失效。', fields: [documents] },
  { id: 'wikiIngestPages', label: '从页面生成摘要', effect: '按所选页面生成微软格式的来源摘要，包含前 500 个字符，保留原页。',
    fields: [documents, { key: 'mode', kind: 'select', label: '摘要已存在时', value: 'skip', options: [
      { id: 'skip', title: '跳过' }, { id: 'force', title: '重新生成' },
    ] }, conflict] },
  { id: 'wikiSources', label: '查看来源', ...sourceAccess, readOnly: true, effect: '列出 raw/ 原件及摄入状态，支持按文件名搜索。',
    fields: [{ key: 'query', label: '文件名关键词（选填）' },
      { key: 'path', label: '查看原件正文（选填）', hint: '填写相对 raw/ 的单个文件路径可查看并另存正文，留空列出来源。' }] },
  { id: 'wikiIngest', label: '摄入来源', ...sourceAccess, fields: [paths],
    effect: '从 raw/ 生成来源摘要、索引和日志，每份摘要预览前 500 个字符。跳过已存在的摘要。' },
  { id: 'wikiReingest', label: '强制重新摄入', ...sourceAccess, fields: [paths, conflict],
    effect: '重新生成所选来源摘要并替换已有内容及索引，可能丢失手工编辑。不会更改原件。' },
  { id: 'wikiRemove', label: '移除来源和派生页', ...sourceAccess,
    fields: [{ ...paths, required: true, hint: '以 raw/ 为起点，每行一条。仅删除明确列出的原件。' },
      { key: 'scope', kind: 'select', label: '删除范围', value: 'linked', options: [
        { id: 'linked', title: '原件、对应摘要及失去全部来源的派生页' }, { id: 'only', title: '只删除原件，保留页面' },
      ] }],
    effect: '永久删除所选原件。选择联动删除还会移除对应摘要和失去全部来源的派生页面。请核对删除清单。' },
];

async function libraryActions(source: KnowledgeSource, baseId?: string): Promise<LibraryState> {
  if (source.type !== 'llmwiki' || (baseId !== undefined && baseId !== 'wiki')) throw new Error('invalidRequest');
  if (!baseId) {
    try {
      await wikiDirectory(source);
    } catch (error) {
      if (!isNotFoundError(error)) throw new Error('invalidWikiDirectory');
      return { title: source.name, actions: [initialize] };
    }
  }
  return { title: source.name, actions };
}

function list(value?: string | string[]) {
  if (value === undefined || value === '') return [];
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw new Error('invalidRequest');
  return [...new Set(value)];
}

function text(value?: string | string[]) {
  if (value === undefined) return '';
  if (typeof value !== 'string') throw new Error('invalidRequest');
  return value.trim();
}

function local(root: string, path: string) {
  return relative(root, path).split(sep).join('/');
}

function rawPaths(input: LibraryInput) {
  const selected = ['wikiSources', 'wikiContext'].includes(input.action) ? [text(input.values.path)].filter(Boolean)
    : text(input.values.paths).split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  if (selected.some(path => !validRelativePath(path)) || (input.action === 'wikiRemove' && !selected.length)) {
    throw new Error('invalidRequest');
  }
  return new Set(selected);
}

async function* files(root: string, dir: string): AsyncGenerator<string> {
  const items = await directory(root, dir);
  for (const item of items.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    if (!validRelativePath(item.name)) continue;
    const path = posix.join(dir, item.name);
    if (item.isDirectory()) yield* files(root, path);
    else if (item.isFile()) yield path;
    else if (item.isSymbolicLink()) throw new Error('writeDenied');
  }
}

interface CapturedWiki {
  view: WikiView;
  version: string;
  originals: Map<string, Buffer>;
  imports: FileEdit[];
  removals: Set<string>;
}

// 只读取已授权目录。普通检查和页面操作不遍历 raw/，来源列表仅读文件属性。
async function capture(root: string, input: LibraryInput, rawAccess: boolean): Promise<CapturedWiki> {
  const view: WikiView = { root, pages: new Map(), raw: new Map(), targets: new Map() };
  const originals = new Map<string, Buffer>();
  const hash = createHash('sha256');
  const base = await guardDirectory(root, 'wiki');
  hash.update(JSON.stringify([base.stat.dev, base.stat.ino, input.action]));
  for await (const path of files(root, 'wiki')) {
    if (!path.endsWith('.md')) continue;
    const bytes = await readLocalFile(root, path);
    const content = bytes.toString('utf8');
    if (!Buffer.from(content).equals(bytes)) throw new Error('formatUnsupported');
    const stat = await lstat(join(root, path));
    hash.update(JSON.stringify([path, stat.dev, stat.ino, stat.mode, content]));
    view.pages.set(join(root, path), content);
  }
  if (rawAccess) {
    const selected = rawPaths(input);
    const uploads = input.action === 'wikiImport' ? new Set(uploadFiles(input).map(file => file.filename)) : undefined;
    const exists = await lstat(join(root, 'raw')).catch(error => {
      if (!isNotFoundError(error)) throw error;
    });
    if (exists) {
      for await (const path of files(root, 'raw')) {
        const full = join(root, path);
        const stat = await lstat(full);
        if (stat.nlink !== 1 || !stat.isFile()) throw new Error('writeDenied');
        hash.update(JSON.stringify([path, stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeMs]));
        if (selected.size && !selected.has(path.slice(4))) continue;
        view.raw.set(full, { size: stat.size, mtime: stat.mtime });
        if ((uploads && !uploads.has(path.slice(4))) || (input.action === 'wikiSources' && !selected.size)) continue;
        const bytes = await readLocalFile(root, path);
        hash.update(createHash('sha256').update(bytes).digest());
        originals.set(full, bytes);
      }
    }
    if (selected.size && selected.size !== view.raw.size) throw new Error('documentChanged');
  }
  return { view, originals, imports: [], removals: new Set(), version: hash.digest('hex') };
}

function findingText(item: LintFinding) {
  const severity = { error: '错误', warning: '警告', info: '提示' }[item.severity];
  let message = categories[item.category] ?? '待处理问题';
  if (item.category === 'frontmatter-validation') {
    const key = item.message.match(/"([^"]+)"/u)?.[1] ?? '';
    const names: Record<string, string> = { title: '标题', type: '类型', tags: '标签', created: '创建日期' };
    message = item.message.includes('Invalid type') ? '非标准页面类型' : '缺少' + (names[key] ?? '页面属性');
  } else if (item.category === 'broken-links') message += ' → ' + (item.message.match(/"([^"]+)"/u)?.[1] ?? '');
  return `${severity} · ${item.file ?? ''} · ${message}`;
}

interface Preview {
  summary: string;
  exportText?: string;
  exportName?: string;
  details: string[];
  skipped?: boolean;
}

function logText(value: string) {
  return value.replace(/^Wiki knowledge base initialized\.$/u, '已创建知识库。')
    .replace(/^Page deleted\. Still linked from: (.*)\.$/u, '已删除页面，仍有引用来自 $1。')
    .replace(/^Page deleted\.$/u, '已删除页面。')
    .replace(/^Source file and (\d+) wiki page\(s\) removed\.$/u, '已删除原件和 $1 篇页面。')
    .replace(/^Ingested source "(.+)" → (.*)$/u, '已摄入「$1」 → $2')
    .replace(/^Removed (\d+) orphaned page\(s\), fixed (\d+) issue\(s\), (\d+) remaining\.$/u, '已删除 $1 篇失去来源的页面，修复 $2 项，剩余 $3 项。');
}

function tagsOf(input: LibraryInput) {
  return [...new Set(text(input.values.tags).split(/[\s,，]+/u).filter(Boolean).map(tag => tag.replace(/^#/u, '')))];
}

// 复用上游 wiki_update_index 语义。只重写目标行，保留用户手写的索引和换行。
async function updateEntries(view: WikiView, input: LibraryInput): Promise<Preview> {
  const index = join(view.root, 'wiki/index.md');
  const clear = list(input.values.clear);
  const category = text(input.values.category);
  const summary = text(input.values.summary);
  const tags = tagsOf(input);
  if (!category && !summary && !tags.length && !clear.length || clear.some(k => !['tags', 'summary'].includes(k)) ||
      (clear.includes('summary') && summary) || (clear.includes('tags') && tags.length) || /[\r\n\u2028\u2029]/u.test(category + summary) ||
      tags.some(tag => !/^[\p{L}\p{N}\p{M}_-]+$/u.test(tag))) throw new Error('invalidRequest');
  const entries = await readIndex(index);
  const details: string[] = [];
  for (const path of selectedPages(view, input)) {
    const matches = entries.filter(entry => entry.path === path);
    if (matches.length !== 1) throw new Error('documentChanged');
    const current = matches[0];
    const next = { ...current, category: category || current.category,
      summary: clear.includes('summary') ? '' : summary || current.summary,
      tags: clear.includes('tags') ? [] : tags.length ? tags : current.tags };
    const updated = await updateIndex(view.pages.get(index), path, current, next);
    if (!updated) throw new Error('documentChanged');
    view.pages.set(index, updated);
    const actual = (await readIndex(index)).find(entry => entry.path === path);
    if (!actual || actual.category !== next.category || actual.summary !== next.summary ||
        JSON.stringify(actual.tags) !== JSON.stringify(next.tags)) throw new Error('invalidRequest');
    details.push([path, next.category, next.summary || '无摘要', next.tags.join('、') || '无标签'].join(' · '));
  }
  return { summary: '更新 ' + details.length + ' 条索引，保留原文', details };
}

async function maintainWiki(view: WikiView, input: LibraryInput): Promise<Preview> {
  const { root } = view;
  if (input.action === 'wikiStatus') {
    const status = await getWikiStatus(root);
    return { summary: `${status.wiki_page_count} 篇页面，索引覆盖率 ${status.index_coverage_pct}%`, details: [
      '未收录页面 · ' + status.orphan_page_count, '上次摄入 · ' + (status.last_ingest_date ?? '暂无'),
      '上次整理 · ' + (status.last_lint_date ?? '暂无'), '原件数量请在「查看来源」中查看。',
    ] };
  }
  if (input.action === 'wikiIndex') {
    const entries = findEntries(await readIndex(join(root, 'wiki/index.md')), { title: text(input.values.title), tags: tagsOf(input) });
    const details = entries.map(entry => {
      const category = indexCategories.get(entry.category) ?? entry.category;
      const summary = entry.summary.replace(/^Source file \((.+)\)$/u, '来源文件（$1）');
      return [category, entry.title, entry.path, summary, ...entry.tags.map(tag => '#' + tag)].filter(Boolean).join(' · ');
    });
    return { summary: `${entries.length} 条索引`, details };
  }
  if (input.action === 'wikiLog') {
    const log = await readLog(join(root, 'wiki/log.md'));
    const verbs: Record<string, string> = {
      initialized: '初始化', deleted: '删除', ingested: '摄入', removed: '移除来源', 'lint-fix': '整理修复',
    };
    return { summary: `${log.length} 条记录`, details: log.reverse().map(entry =>
      [entry.date, verbs[entry.verb] ?? entry.verb, entry.subject === 'wiki' ? '知识库' : entry.subject, logText(entry.details)].join(' · ')) };
  }
  if (input.action === 'wikiLint') {
    const filters = list(input.values.categories);
    if (filters.some(filter => !Object.hasOwn(categories, filter))) throw new Error('invalidRequest');
    const lint = await lintWiki(root, filters);
    return { summary: `${lint.errorCount} 个错误，${lint.warningCount} 个警告，${lint.infoCount} 条提示`,
      details: lint.findings.map(findingText) };
  }
  const indexPath = join(root, 'wiki/index.md');
  if (input.action === 'wikiRebuild' && !view.pages.has(indexPath)) view.pages.set(indexPath, INDEX_CONTENT);
  const result = input.action === 'wikiFix' ? await fixWiki(root) : await lintFix(root, {
    categories: input.action === 'wikiRebuild' ? ['index-completeness', 'stale-entries'] : undefined,
    fixOrphans: true,
  });
  const count = 'removed_pages' in result && Array.isArray(result.removed_pages) ? result.removed_pages.length : 0;
  return {
    summary: `修复 ${result.fixed.length} 项，删除 ${count} 篇页面，仍有 ${result.remaining.length} 项待处理`,
    details: [...result.fixed.map(item => '修复 · ' + findingText(item)), ...result.remaining.map(item => '待处理 · ' + findingText(item))],
  };
}

function selectedPages(view: WikiView, input: LibraryInput) {
  const selected = list(input.values.documents);
  const wiki = join(view.root, 'wiki');
  if (!selected.length || selected.some(path => !validRelativePath(path) || isSpecialWikiFile(path)
    || !view.pages.has(join(wiki, path)))) throw new Error('invalidRequest');
  return selected;
}

async function changePages(view: WikiView, input: LibraryInput): Promise<Preview> {
  const selected = selectedPages(view, input);
  const wiki = join(view.root, 'wiki');
  const details: string[] = [];
  if (input.action === 'wikiBacklinks') {
    for (const path of selected) {
      for (const link of await getBacklinks(wiki, path)) {
        details.push(local(wiki, link.sourcePage) + ' · ' + link.sourceTitle + ' · ' + link.linkText + ' → ' + path);
      }
    }
    return { summary: '共 ' + details.length + ' 条反向链接', details };
  }
  if (input.action === 'wikiLinks') {
    const from = text(input.values.from);
    const raw = view.pages.get(join(wiki, from));
    if (!validRelativePath(from) || isSpecialWikiFile(from) || raw === undefined || selected.includes(from)) {
      throw new Error('invalidRequest');
    }
    const original = readPage(raw);
    let page = original;
    for (const path of selected) {
      const target = readPage(view.pages.get(join(wiki, path))!);
      const title = target.frontmatter.title || posix.basename(path, '.md');
      if (/[()#?]/u.test(path) || typeof title !== 'string' || /[\r\n]/u.test(title)) throw new Error('invalidRequest');
      const next = addCrosslinks(page, from, path, title);
      details.push((next.body === page.body ? '已有链接 · ' : '添加链接 · ') + path);
      page = next;
    }
    view.pages.set(join(wiki, from), replaceBody(raw, original, page.body));
    return { summary: `为 ${from} 核对 ${selected.length} 条关联`, details };
  }
  for (const path of selected) await deletePage(wiki, path);
  const log = join(wiki, 'log.md');
  for (const path of selected) {
    const references: string[] = [];
    for (const [file, raw] of view.pages) {
      const name = local(wiki, file);
      if (!isSpecialWikiFile(name) && backlinks(readPage(raw), name, path).matches) references.push(name);
    }
    if (references.length) details.push(`${path} 仍被以下页面引用 · ${references.join('、')}`);
    view.pages.set(log, (view.pages.get(log) ?? '') + deletionLog(path, references));
  }
  return { summary: `永久删除 ${selected.length} 篇页面，保留原件`, details };
}

function summaryPath(view: WikiView, source: string) {
  const filename = basename(source);
  const slug = slugify(filename);
  const stem = slug && Buffer.byteLength(slug) <= 240 ? slug : 'source-' + createHash('sha256').update(filename).digest('hex').slice(0, 18);
  const oldStem = filename.replace(/\.[^.]+$/u, '').toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '');
  const legacy = join(view.root, 'wiki/sources', oldStem + '-summary.md');
  const oldPage = view.pages.get(legacy);
  // 原版将所有纯中文文件映射到同一个 -summary.md。仅在原有摘要明确属于此来源时沿用。
  if (oldPage && readPage(oldPage).frontmatter.source_path === local(view.root, source)) return legacy;
  return join(view.root, 'wiki/sources', stem + '-summary.md');
}

async function sourceText(path: string, bytes: Buffer) {
  // 二进制原件复用 OLUME 现有提取器。微软原版仅做 UTF-8 读取。
  if (canExtractText(path) && /\.(?:docx?|pptx?|xlsx?|[defw]ps|e[tt]|pdf|rtf|od[ptfs])$/iu.test(path)) {
    return extractDocumentText(basename(path), bytes);
  }
  if (bytes.includes(0)) throw new Error('formatUnsupported');
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

async function manageSources(captured: CapturedWiki, input: LibraryInput): Promise<Preview> {
  const { view, originals } = captured;
  const { root, pages, raw, targets } = view;
  const rawDir = join(root, 'raw');
  const wiki = join(root, 'wiki');
  if (input.action === 'wikiSources') {
    const requested = text(input.values.path);
    if (requested) {
      const original = originals.get(join(rawDir, requested));
      if (!original) throw new Error('documentChanged');
      const content = await sourceText(requested, original).catch(() => { throw new Error('formatUnsupported'); });
      return { summary: requested + ' · ' + original.length + ' 字节', details: [content],
        exportText: content, exportName: basename(requested) + '.txt' };
    }
    const query = text(input.values.query).toLowerCase();
    const items = (await listSources(rawDir)).filter(source => source.name.toLowerCase().includes(query));
    const details = items.map(source => {
      const full = join(rawDir, source.path);
      const path = summaryPath(view, full);
      const summary = pages.get(path);
      const state = summary === undefined ? '未摄入'
        : readPage(summary).frontmatter.source_path === local(root, full) ? '已摄入' : '同名冲突';
      return `${source.path} · ${source.size} 字节 · ${source.modified.slice(0, 10)} · ${state} · ${local(wiki, path)}`;
    });
    return { summary: `${items.length} 份原件`, details };
  }

  if (input.action === 'wikiContext') {
    const path = join(rawDir, text(input.values.path));
    const bytes = originals.get(path);
    const source = raw.get(path);
    if (!source || !bytes) throw new Error('documentChanged');
    source.text = await sourceText(path, bytes);
    targets.set(path, summaryPath(view, path));
    const context = await ingestWithContext(path, root, true, true);
    return { summary: '来源类型 ' + context.source_content_type + ' · 词数 ' + context.source_word_count + ' · 相关页面 ' + context.related_pages.length + ' 篇',
      details: [local(wiki, summaryPath(view, path)), ...context.related_pages.map(p => p.path + ' · ' + p.title + ' · ' + p.excerpt)] };
  }
  const importing = input.action === 'wikiImport';
  if (importing) {
    const selected = uploadFiles(input);
    raw.clear();
    for (const { filename, bytes } of selected) {
      if (!validRelativePath(filename)) throw new Error('invalidRequest');
      const path = join(rawDir, filename);
      const before = originals.get(path);
      if (before && input.values.replace !== 'yes') throw new Error('documentExists');
      captured.imports.push({ path: 'raw/' + filename, before, after: bytes });
      originals.set(path, bytes);
      raw.set(path, { size: bytes.length, mtime: new Date(0) });
    }
  }
  const fromPages = input.action === 'wikiIngestPages';
  const removing = input.action === 'wikiRemove';
  const rawOnly = removing && input.values.scope === 'only';
  // 每份原件与摘要分别检查覆盖权限。只有通过检查的项目才交给上游执行。
  const force = importing || input.action === 'wikiReingest' || (fromPages && input.values.mode === 'force');
  const selected = fromPages ? selectedPages(view, input).map(path => join(wiki, path)) : [...raw.keys()];
  const details: string[] = [];
  const destinations = new Map<string, number>();
  const selectedPaths = new Set(selected);
  for (const path of selected) {
    const target = summaryPath(view, path);
    const key = target.normalize('NFC').toLowerCase();
    destinations.set(key, (destinations.get(key) ?? 0) + 1);
  }
  let skipped = 0;
  let failed = 0;
  const toRemove = captured.removals;
  for (const path of selected) {
    const target = summaryPath(view, path);
    const name = local(root, path);
    const relativeTarget = local(wiki, target);
    const previous = pages.get(target);
    const owner = previous === undefined ? undefined : readPage(previous).frontmatter.source_path;
    const conflict = previous !== undefined && owner !== name;
    const link = name + ' → ' + relativeTarget;
    const collision = (destinations.get(target.normalize('NFC').toLowerCase()) ?? 0) > 1;
    const reject = (issue: string, countFailure = true) => {
      if (!removing) raw.delete(path);
      details.push(issue + ' · ' + link);
      skipped++;
      if (countFailure) failed++;
    };
    if (!rawOnly && (collision || selectedPaths.has(target))) {
      reject('多个原件对应同一摘要或摘要也是所选原件，已跳过');
      continue;
    }
    if (!rawOnly && conflict && (!force || input.values.conflict !== 'replace')) {
      reject('摘要属于其他来源或未标明来源，已跳过');
      continue;
    }
    if (removing) {
      const removed = rawOnly ? [] : await removeSourcePages(wiki, relativeTarget);
      toRemove.add(path);
      await appendEntry(join(wiki, 'log.md'), {
        verb: 'removed', subject: basename(path), details: `Source file and ${removed.length} wiki page(s) removed.`,
      });
      details.push(`删除原件 · ${name} · 同时移除 ${removed.length} 篇页面`);
      continue;
    }
    if (previous !== undefined && (!force || importing && !conflict && input.values.replace !== 'yes')) {
      reject('已有摘要，跳过', false);
      continue;
    }
    const source = raw.get(path);
    if (source) {
      try {
        source.text = await sourceText(path, originals.get(path)!);
      } catch {
        reject('无法提取原文，已跳过');
        continue;
      }
    }
    targets.set(path, target);
    const effect = conflict ? '覆盖其他来源的摘要' : previous === undefined ? '生成摘要' : '覆盖摘要';
    details.push(effect + ' · ' + link);
  }
  if (removing) {
    return { summary: `永久删除 ${toRemove.size} 份原件，跳过 ${skipped} 份`, details, skipped: failed > 0 };
  }
  if (importing) {
    captured.imports = captured.imports.filter(edit => targets.has(join(root, edit.path)));
  }
  if (!fromPages && targets.size > 1) {
    const result = await bulkIngest(rawDir, root, { force });
    if (result.failed || result.ingested !== targets.size) throw new Error('writeDenied');
  } else {
    for (const path of targets.keys()) {
      const result = await ingestWithContext(path, root, false, force);
      if (result.ingest.status !== 'success') throw new Error('writeDenied');
      if (result.related_pages.length) details.push('相关页面 · ' + result.related_pages.map(page => page.path).join('、'));
    }
  }
  return { summary: `摄入 ${targets.size} 份来源，跳过 ${skipped} 份`, details, skipped: failed > 0 };
}

function differences(originals: Map<string, string>, captured: CapturedWiki, removing: boolean) {
  const { view: { root, pages } } = captured;
  const changes: FileEdit[] = [...captured.imports];
  for (const path of new Set([...originals.keys(), ...pages.keys()])) {
    const before = originals.get(path);
    const after = pages.get(path);
    if (before === after) continue;
    const location = local(root, path);
    if (!location.startsWith('wiki/') || !validRelativePath(location) || !location.endsWith('.md')) throw new Error('writeDenied');
    changes.push({ path: location, before, after });
  }
  // 先写页面和索引，删除原件排在最后。失败时复用单页变更的反向回滚。
  if (removing) {
    for (const file of captured.removals) {
      const before = captured.originals.get(file);
      if (!before) throw new Error('documentChanged');
      changes.push({ path: local(root, file), before });
    }
  }
  function priority(edit: FileEdit) {
    if (edit.after === undefined) return edit.path.startsWith('raw/') ? 4 : 3;
    if (edit.path === 'wiki/log.md') return 2;
    if (edit.path === 'wiki/index.md') return 1;
    return 0;
  }
  return changes.sort((a, b) => priority(a) - priority(b));
}

function describe(edit: FileEdit) {
  return (edit.after === undefined ? '永久删除' : edit.before === undefined ? '新增' : '更新') + ' · ' + edit.path;
}

async function exists(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (!isNotFoundError(error)) throw error;
  }
}

// 只建已预览的目录，清理时检查同一目录身份且只移除空目录，保留其他并发写入。
async function createDirectory(path: string) {
  const parent = await guardDirectory(dirname(path), '');
  await assertAsyncDirectoryGuard(parent);
  await mkdir(path, { mode: 0o700 });
  const created = await guardDirectory(path, '');
  return async () => {
    await assertAsyncDirectoryGuard(created);
    await rmdir(path);
  };
}

async function initializePlan(source: KnowledgeSource): Promise<LibraryPlan> {
  const project = wikiProject(source);
  await assertNoSymlinkParents({ rootDir: parse(project).root, targetPath: project, allowMissing: false, requireDirectories: true });
  const parent = await guardDirectory(project, '');
  const root = join(project, '.wiki');
  const existing = await exists(root);
  const folders: string[] = [];
  if (existing) {
    await guardDirectory(root, '');
    if (await exists(join(root, 'wiki')) || await exists(join(root, 'AGENTS.md'))) throw new Error('documentExists');
  } else {
    folders.push(root);
  }
  for (const dir of DIRS) {
    const path = join(root, dir);
    if (await exists(path)) await guardDirectory(root, dir);
    else folders.push(path);
  }
  const date = new Date().toISOString().slice(0, 10);
  const templates = new Map([
    ['wiki/index.md', INDEX_CONTENT], ['wiki/log.md', `## [${date}] initialized | wiki\n\nWiki knowledge base initialized.\n\n`],
    ['AGENTS.md', AGENTS_CONTENT],
  ]);
  const version = createHash('sha256').update(JSON.stringify([project, parent.stat.dev, parent.stat.ino, existing?.dev, existing?.ino, folders])).digest('hex');
  return {
    version, summary: '初始化微软 Wiki，创建索引、日志与标准说明文件。', count: templates.size,
    details: [...folders.map(path => '创建目录 · ' + local(project, path)), ...[...templates.keys()].map(path => '创建文件 · .wiki/' + path)],
    async commit() {
      await assertAsyncDirectoryGuard(parent);
      if ((await initializePlan(source)).version !== version) throw new Error('documentChanged');
      const cleanup: (() => Promise<void>)[] = [];
      try {
        for (const folder of folders) cleanup.push(await createDirectory(folder));
        for (const [path, data] of templates) {
          const directory = await guardDirectory(root, path.includes('/') ? 'wiki' : '');
          const file = await exclusiveWrite(directory, basename(path), data);
          cleanup.push(file.cleanup);
        }
      } catch (error) {
        for (const remove of cleanup.reverse()) await remove().catch(() => { throw new Error('writeUncertain'); });
        throw error;
      }
      return { status: 'completed', message: '已初始化 Microsoft LLM Wiki。' };
    },
  };
}

async function planLibrary(source: KnowledgeSource, input: LibraryInput): Promise<LibraryPlan> {
  const state = await libraryActions(source, input.baseId);
  const action = state.actions.find(entry => entry.id === input.action);
  if (!action) throw new Error('unsupportedAction');
  if (action.id === initialize.id) return initializePlan(source);
  const wiki = await wikiDirectory(source);
  const guard = await guardDirectory(wiki, '');
  const root = dirname(wiki);
  const rawAccess = action.requiresSourceFiles === true;
  const captured = await capture(root, input, rawAccess);
  const original = new Map(captured.view.pages);
  const preview = await simulate(captured.view, async () => {
    if (rawAccess || action.id === 'wikiIngestPages') return manageSources(captured, input);
    if (action.id === 'wikiUpdateIndex') return updateEntries(captured.view, input);
    if (action.id === 'wikiBacklinks' || action.id === 'wikiLinks' || action.id === 'wikiDelete') return changePages(captured.view, input);
    return maintainWiki(captured.view, input);
  });
  const changes = differences(original, captured, action.id === 'wikiRemove');
  const details = [...changes.map(describe), ...preview.details];
  const summary = preview.summary;
  return {
    exportText: preview.exportText, exportName: preview.exportName,
    version: captured.version, summary, count: action.readOnly ? details.length : changes.length, details,
    async commit(): Promise<LibraryResult> {
      if (action.readOnly) throw new Error('unsupportedAction');
      return withWikiLock(wiki, () => assertAsyncDirectoryGuard(guard), async () => {
        if ((await capture(root, input, rawAccess)).version !== captured.version) throw new Error('documentChanged');
        const needsDirectory = changes.some(edit => edit.path.startsWith('wiki/sources/') && edit.before === undefined);
        const sourcesDir = join(wiki, 'sources');
        const undo: Array<() => Promise<void>> = [];
        try {
          if (needsDirectory && !await exists(sourcesDir)) undo.push(await createDirectory(sourcesDir));
          const rawDir = join(root, 'raw');
          if (captured.imports.length && !await exists(rawDir)) undo.push(await createDirectory(rawDir));
          await commitEdits(root, changes);
        } catch (error) {
          for (const remove of undo.reverse()) await remove().catch(() => { throw new Error('writeUncertain'); });
          throw error;
        }
        return { status: preview.skipped ? 'partial' : 'completed', message: summary, details };
      });
    },
  };
}

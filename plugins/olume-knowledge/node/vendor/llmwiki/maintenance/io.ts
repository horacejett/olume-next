// 本文件是 OLUME 与 Microsoft LLM Wiki core 之间的适配层。
// 微软原版工具只访问本次预演的内存快照。文件系统访问、原件授权、提交锁与回滚留在插件里。
import { AsyncLocalStorage } from 'node:async_hooks';
import { constants } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { readIndex as parseIndex, registerPage, updateIndex } from '../index-ops.js';
import type { IndexEntry } from '../index-ops.js';
import { readPage as parsePage, serializePage, isSpecialWikiFile } from '../wiki.js';
import type { WikiPage } from '../wiki.js';
import { queryWiki as query } from '../query.js';
import { slugify } from '../utils.js';

export { constants };
export { getPageLinks } from '../wiki.js';
export type { WikiPageFrontmatter } from '../wiki.js';
export type { IndexEntry } from '../index-ops.js';
export type { QueryResult } from '../query.js';

export interface RawFile {
  size: number;
  mtime: Date;
  text?: string;
}

export interface WikiView {
  root: string;
  pages: Map<string, string>;
  raw: Map<string, RawFile>;
  targets: Map<string, string>;
}

const context = new AsyncLocalStorage<WikiView>();

export function simulate<T>(view: WikiView, run: () => Promise<T>) {
  return context.run(view, run);
}

function current(): WikiView {
  const view = context.getStore();
  if (!view) throw new Error('writeDenied');
  return view;
}

function missing(): never {
  throw Object.assign(new Error('未找到页面或来源。'), { code: 'ENOENT' });
}

// 同一次模拟只在一个任务内串行使用。真实目录上的锁由最外层提交逻辑持有。
export async function withWikiLock<T>(dir: string, run: () => Promise<T>) {
  if (!await directoryExists(dir)) throw new Error('invalidWikiDirectory');
  return run();
}

export async function directoryExists(path: string) {
  return path === join(current().root, 'wiki');
}

export async function readdir(path: string, _options: { recursive: true }) {
  const { root, raw, pages } = current();
  const files = path === join(root, 'raw') ? raw : path === join(root, 'wiki') ? pages : missing();
  return [...files.keys()].map(file => relative(path, file)).sort();
}

export async function stat(path: string) {
  const { raw, pages } = current();
  // macOS、Windows 可能以大小写别名指向同一文件。不能把有歧义的来源当成已删除。
  const alias = process.platform !== 'linux' && !pages.has(path) && !raw.has(path)
    ? [...pages.keys()].find(file => file.normalize('NFC').toLowerCase() === path.normalize('NFC').toLowerCase()) : undefined;
  const page = pages.get(alias ?? path);
  const item = raw.get(path);
  if (page === undefined && !item) return missing();
  return { size: item?.size ?? Buffer.byteLength(page ?? ''), mtime: item?.mtime ?? new Date(0), isFile: () => true };
}

export async function access(path: string, _mode: number) {
  await stat(path);
}

export async function readFile(path: string, _encoding: 'utf-8') {
  const { pages, raw } = current();
  return pages.get(path) ?? raw.get(path)?.text ?? missing();
}

export async function appendFile(path: string, text: string, _encoding: 'utf-8') {
  const { root, pages } = current();
  if (path !== join(root, 'wiki/log.md')) throw new Error('writeDenied');
  pages.set(path, (pages.get(path) ?? '') + text);
}

export async function listPages(dir: string) {
  return (await readdir(dir, { recursive: true })).map(path => join(dir, path));
}

export async function readPage(path: string) {
  return parsePage(await readFile(path, 'utf-8'));
}

export async function writePage(path: string, page: WikiPage) {
  const { pages, targets } = current();
  // lintFix 只补元数据，保留已有 Markdown 的空行、缩进与末尾空格。
  if (!pages.has(path) && ![...targets.values()].includes(path)) throw new Error('writeDenied');
  pages.set(path, serializePage({ ...page, body: page.originalBody ?? page.body }));
}

export function summaryTarget(source: string) {
  const { targets, root } = current();
  const path = targets.get(source) ?? join(root, 'wiki/sources', slugify(basename(source)) + '-summary.md');
  return relative(join(root, 'wiki'), path).replace(/\\/gu, '/');
}

export async function readIndex(path: string) {
  return parseIndex(() => readFile(path, 'utf-8'));
}

export async function addEntry(path: string, entry: IndexEntry) {
  const { pages } = current();
  const data = [entry.title, entry.category, entry.summary, ...entry.tags];
  if (/[()#?]/u.test(entry.path) || data.some(item => typeof item !== 'string' || /[\r\n\u2028\u2029]/u.test(item))) throw new Error('invalidRequest');
  pages.set(path, await registerPage(pages.get(path), entry));
}

export async function removeEntry(path: string, target: string) {
  const { pages } = current();
  const entries = (await readIndex(path)).filter(entry => entry.path === target);
  for (const entry of entries) {
    const next = await updateIndex(pages.get(path), target, entry);
    if (next !== undefined) pages.set(path, next);
  }
}

export async function deletePage(dir: string, path: string) {
  const { pages } = current();
  if (isSpecialWikiFile(path) || !pages.has(join(dir, path))) return missing();
  await removeEntry(join(dir, 'index.md'), path);
  pages.delete(join(dir, path));
}

export async function queryWiki(text: string, root: string, _save: false) {
  const entries = await readIndex(join(root, 'wiki/index.md'));
  return query(text, entries, async path => {
    const full = join(root, 'wiki', path);
    return current().pages.has(full) ? readPage(full) : undefined;
  });
}

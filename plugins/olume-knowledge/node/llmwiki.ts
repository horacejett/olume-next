import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, open, readdir, rename, unlink } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, parse, posix, relative, resolve, sep } from 'node:path';
import { createAsyncDirectoryGuard, assertAsyncDirectoryGuard } from '../../../packages/browser-control-runtime/src/_generated/vendor/fs-safe/dist/directory-guard.js';
import type { AsyncDirectoryGuard } from '../../../packages/browser-control-runtime/src/_generated/vendor/fs-safe/dist/directory-guard.js';
import { sameFileIdentity } from '../../../packages/browser-control-runtime/src/_generated/vendor/fs-safe/dist/file-identity.js';
import { resolveOpenedFileRealPathForHandle } from '../../../packages/browser-control-runtime/src/_generated/vendor/fs-safe/dist/opened-realpath.js';
import { assertNoUnsafeDeviceReadPath, isPathInside, resolveSafeRelativePath } from '../../../packages/browser-control-runtime/src/_generated/vendor/fs-safe/dist/path.js';
import { assertNoSymlinkParents } from '../../../packages/browser-control-runtime/src/_generated/vendor/fs-safe/dist/symlink-parents.js';
import { wikiManager } from './llmwiki-management.js';
import { extractDocumentText } from './document-text.js';
import { WIKI_DIR_NAME } from './vendor/llmwiki/constants.js';
import { isNotFoundError } from './vendor/llmwiki/errors.js';
import { readIndex, registerPage, updateIndex } from './vendor/llmwiki/index-ops.js';
import type { IndexEntry } from './vendor/llmwiki/index-ops.js';
import { withWikiLock } from './vendor/llmwiki/lock.js';
import { queryWiki } from './vendor/llmwiki/query.js';
import { slugify } from './vendor/llmwiki/utils.js';
import { addCrosslinks, backlinks, getPageLinks, isSpecialWikiFile, movedPage, readPage, serializePage } from './vendor/llmwiki/wiki.js';
import type { WikiPage } from './vendor/llmwiki/wiki.js';
import { additionalSources, categoryFromPath, deletionLog, prepareWikiPage, updatePage } from './vendor/llmwiki/write-tools.js';
import type { DocumentMutation, DocumentState, MutationResult, LibraryManager } from './types.js';
import type { KnowledgeDocumentCreateResult, KnowledgeDocumentWriteInput, KnowledgeNode, KnowledgeSearchAdapter, KnowledgeSource, KnowledgeTreeAdapter, KnowledgeTreePage } from './types.js';

const controls = /[\u0000-\u001f\u007f\u2028-\u202e\u2066-\u2069]/u;

export function isWikiPath(value: unknown): value is string {
  if (typeof value !== 'string' || !isAbsolute(value) || controls.test(value) || /^[\\/]{2}/u.test(value)) return false;
  if (process.platform === 'win32' && (!/^[a-z]:[\\/]/iu.test(value) || value.slice(2).includes(':'))) return false;
  return !value.split(/[\\/]/u).includes('..') && resolve(value) !== parse(value).root;
}

// 与微软 MCP findWikiRoot 一样接受项目或 .wiki。常规页面不读取 raw/。
export function wikiProject(source: KnowledgeSource) {
  if (source.type !== 'llmwiki' || !isWikiPath(source.baseUrl)) throw new Error('请选择本机的 Wiki 目录。');
  let project = resolve(source.baseUrl);
  // macOS 的系统临时目录有 /private 前缀，应用获得的路径可能使用标准别名。
  if (process.platform === 'darwin') project = project.replace(/^\/(var|tmp)(?=\/|$)/u, '/private/$1');
  return basename(project) === WIKI_DIR_NAME ? dirname(project) : project;
}

export async function wikiDirectory(source: KnowledgeSource) {
  const root = join(wikiProject(source), WIKI_DIR_NAME, 'wiki');
  await assertNoSymlinkParents({ rootDir: parse(root).root, targetPath: root, allowMissing: false, requireDirectories: true });
  return root;
}

export function validRelativePath(path: string) {
  return !controls.test(path) && !/[:\\]/u.test(path)
    && path.split('/').every(part => part.length > 0 && !part.startsWith('.'));
}

export async function guardDirectory(root: string, path: string) {
  if (path && !validRelativePath(path)) throw new Error('无效的 Wiki 目录。');
  const dir = resolveSafeRelativePath(root, path);
  await assertNoSymlinkParents({ rootDir: root, targetPath: dir, allowMissing: false, requireDirectories: true });
  const guard = await createAsyncDirectoryGuard(dir);
  if (!isPathInside(root, guard.realPath)) throw new Error('Wiki 目录已更改。');
  return guard;
}

export async function directory(root: string, path: string) {
  const guard = await guardDirectory(root, path);
  const entries = await readdir(guard.realPath, { withFileTypes: true });
  await assertAsyncDirectoryGuard(guard);
  return entries;
}

// 文件名和索引都来自外部资料。打开前逐段检查，读取前再核对句柄身份和实际位置。
async function readMarkdown(root: string, path: string, exact = false) {
  if (extname(path) !== '.md') throw new Error('无效的 Wiki 页面。');
  return (await readLocalFile(root, path, exact)).toString('utf8');
}

export async function readLocalFile(root: string, path: string, exact = true) {
  if (!validRelativePath(path)) throw new Error('invalidRequest');
  const target = resolveSafeRelativePath(root, path);
  assertNoUnsafeDeviceReadPath(target);
  await assertNoSymlinkParents({ rootDir: root, targetPath: dirname(target), allowMissing: false, requireDirectories: true });
  const before = await lstat(target);
  if (!before.isFile() || before.nlink !== 1) throw new Error('仅支持普通 Wiki 页面。');
  const file = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await file.stat();
    const opened = await resolveOpenedFileRealPathForHandle(file, target);
    // 不区分大小写的文件系统可能用另一个名字打开同一页，变更时必须与索引使用同一路径。
    if (exact && relative(root, opened).split(sep).join('/') !== path) throw new Error('documentChanged');
    if (!stat.isFile() || stat.nlink !== 1 || !sameFileIdentity(before, stat) || !isPathInside(root, opened)) {
      throw new Error('Wiki 页面已更改。');
    }
    return await file.readFile();
  } finally {
    await file.close();
  }
}

// 单条失效、无权限或格式错误的链接不应令其他索引命中消失。直接打开仍报告错误。
async function availablePage(root: string, path: string) {
  try {
    return readPage(await readMarkdown(root, path));
  } catch {
    return undefined;
  }
}

const folders = new Map([['entities', '实体'], ['concepts', '概念'], ['sources', '来源'], ['queries', '查询记录']]);
const folderTypes = new Map([['concepts', 'concept'], ['entities', 'entity'], ['queries', 'query']]);
const types = new Map([['entity', '实体'], ['concept', '概念'], ['source', '来源'], ['summary', '摘要'], ['query', '查询记录']]);
const special = new Map([['index.md', '知识索引'], ['log.md', '变更记录']]);

function titleOf(page: WikiPage, path: string) {
  const title = page.frontmatter.title;
  if (typeof title === 'string' && title.trim()) return title.trim();
  return special.get(path) ?? posix.basename(path, '.md');
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

async function listBases(source: KnowledgeSource): Promise<KnowledgeNode[]> {
  await wikiDirectory(source);
  return [{ id: 'wiki', sourceId: source.id, kind: 'base', title: source.name, hasChildren: true }];
}

function folderPath(parentId: string) {
  if (parentId === 'wiki') return '';
  if (!parentId.startsWith('dir:') || !validRelativePath(parentId.slice(4))) throw new Error('无效的 Wiki 目录。');
  return parentId.slice(4);
}

async function listTreePage(source: KnowledgeSource, parentId?: string, cursor?: string): Promise<KnowledgeTreePage> {
  if (cursor !== undefined) throw new Error('请刷新 Wiki 目录。');
  if (parentId === undefined) return { items: await listBases(source) };
  const root = await wikiDirectory(source);
  const path = folderPath(parentId);
  const items: KnowledgeNode[] = [];
  let incomplete = false;
  const parent = { parentId, sourceId: source.id };
  for (const entry of await directory(root, path)) {
    if (!validRelativePath(entry.name)) continue;
    const relative = posix.join(path, entry.name);
    if (entry.isDirectory()) {
      items.push({ ...parent, id: 'dir:' + relative, kind: 'folder', title: folders.get(relative) ?? entry.name, hasChildren: true });
    } else if (entry.isFile() && extname(entry.name) === '.md') {
      const page = await availablePage(root, relative);
      if (page) items.push({ ...parent, id: relative, kind: 'doc', title: titleOf(page, relative), hasChildren: false });
      else incomplete = true;
    }
  }
  return { items, incomplete };
}

async function optionalMarkdown(root: string, path = 'index.md') {
  try {
    const content = await readMarkdown(root, path);
    if (content.includes('\ufffd')) throw new Error('writeDenied');
    return content;
  } catch (error) {
    if (!isNotFoundError(error)) throw new Error('writeDenied');
  }
}

// wx 禁止覆盖已有页面。目录身份和真实句柄位置在写入前复核，异常只清理本次创建的文件。
export async function exclusiveWrite(dir: AsyncDirectoryGuard, filename: string, content: string | Buffer, mode = 0o600) {
  const path = join(dir.realPath, filename);
  assertNoUnsafeDeviceReadPath(path);
  await assertAsyncDirectoryGuard(dir);
  const file = await open(path, 'wx', mode);
  try {
    const identity = await file.stat();
    const verify = async () => {
      await assertAsyncDirectoryGuard(dir);
      const now = await lstat(path);
      if (now.nlink !== 1 || !sameFileIdentity(identity, now)) throw new Error('writeDenied');
    };
    const cleanup = async () => {
      await verify();
      await unlink(path);
    };
    const location = await resolveOpenedFileRealPathForHandle(file, path);
    if (!identity.isFile() || identity.nlink !== 1 || dirname(location) !== dir.realPath) throw new Error('writeDenied');
    await verify();
    try {
      await file.writeFile(content);
      await file.sync();
      return { verify, cleanup };
    } catch (error) {
      await cleanup().catch(() => {});
      throw error;
    }
  } finally {
    await file.close();
  }
}

function pageFilename(title: string) {
  const stem = slugify(title.normalize('NFC') + '.md');
  if (!stem) throw new Error('invalidRequest');
  const name = Buffer.byteLength(stem) <= 240 ? stem : [...stem].slice(0, 50).join('') + '-' +
    createHash('sha256').update(stem).digest('hex').slice(0, 12);
  return name + '.md';
}

async function createDocument(source: KnowledgeSource, input: KnowledgeDocumentWriteInput): Promise<KnowledgeDocumentCreateResult> {
  const { targetId, title, content } = input;
  const folder = folderPath(targetId);
  if (!content?.trim() || !title.trim() || controls.test(title) || title.includes('\\') || /[()#?]/u.test(folder)) {
    throw new Error('invalidRequest');
  }
  const filename = pageFilename(title);
  const documentId = posix.join(folder, filename);
  if (isSpecialWikiFile(documentId)) throw new Error('documentExists');
  const type = folderTypes.get(folder.split('/')[0]) ?? 'source';
  const { page, entry } = prepareWikiPage(documentId, title, type, content);
  const invalidDirectory = () => { throw new Error('invalidWikiDirectory'); };
  const root = await wikiDirectory(source).catch(invalidDirectory);
  const guard = await guardDirectory(root, '').catch(invalidDirectory);
  const destination = folder ? await guardDirectory(root, folder).catch(invalidDirectory) : guard;
  const check = () => assertAsyncDirectoryGuard(guard);
  await withWikiLock(root, check, async () => {
    const previous = await optionalMarkdown(root);
    const index = await registerPage(previous, entry);
    const indexPath = join(root, 'index.md');
    const mode = previous === undefined ? 0o600 : (await lstat(indexPath)).mode & 0o777;
    if (!(mode & 0o222)) throw new Error('writeDenied');
    const temp = '.index-' + randomUUID() + '.tmp';
    const staging = await exclusiveWrite(guard, temp, index, mode);
    let created = false;
    try {
      const written = await exclusiveWrite(destination, filename, page);
      created = true;
      await written.verify();
      if (await optionalMarkdown(root) !== previous) throw new Error('indexingFailed');
      await staging.verify();
      await rename(join(root, temp), indexPath);
    } catch (error) {
      await staging.cleanup().catch(() => {});
      // 新页面已完整落盘时保留正文供手动恢复，不自动重传。
      if (created) throw new Error('indexingFailed');
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('documentExists');
      throw error;
    }
  }).catch((error: unknown) => {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') throw new Error('writeDenied');
    throw error;
  });
  return { sourceId: source.id, targetId, documentId, title, status: 'completed' };
}

function parentFolder(path: string) {
  return posix.dirname(path) === '.' ? '' : posix.dirname(path);
}

async function snapshot(root: string, path: string) {
  if (!validRelativePath(path) || !path.endsWith('.md') || path.length > 500) throw new Error('invalidRequest');
  const raw = await readMarkdown(root, path, true);
  if (raw.includes('\ufffd')) throw new Error('formatUnsupported');
  const page = readPage(raw);
  const stat = await lstat(join(root, path));
  const index = await optionalMarkdown(root);
  const entries = index ? await readIndex(async () => index) : [];
  const corresponding = entries.filter(entry => entry.path === path);
  const entry = corresponding[0];
  const version = createHash('sha256').update(JSON.stringify([path, stat.dev, stat.ino, raw, corresponding])).digest('hex');
  const { type, tags, sources } = page.frontmatter;
  const reason = isSpecialWikiFile(path) ? '知识索引和日志由 Wiki 自动维护。'
    : corresponding.length > 1 ? '此页面有重复索引，请先在 Wiki 中整理。'
    : !(stat.mode & 0o222) ? '此页面为只读。' : undefined;
  const state: DocumentState = {
    title: titleOf(page, path), version, content: page.body, path, reason,
    actions: reason ? [] : ['edit', 'append', 'replace', 'rename', 'metadata', 'crosslink', 'move', 'delete'],
    tags: Array.isArray(tags) ? strings(tags) : entry?.tags ?? [], sources: strings(sources),
    pageType: typeof type === 'string' ? type : '',
    summary: entry?.summary ?? '', category: entry?.category ?? categoryFromPath(path),
  };
  return { raw, page, state, entry, entries, index, mode: stat.mode & 0o777 };
}

async function inspectDocument(source: KnowledgeSource, nodeId: string): Promise<DocumentState> {
  const current = await snapshot(await wikiDirectory(source), nodeId);
  return current.state;
}

export interface FileEdit {
  path: string;
  before?: string | Buffer;
  after?: string | Buffer;
  mode?: number;
}

// 仅对锁内实际读取的页面、直接反链、索引或日志提交，拒绝覆盖并发编辑及软硬链接。
async function applyEdit(root: string, edit: FileEdit) {
  const { path, before, after } = edit;
  const rawSource = Buffer.isBuffer(before) || Buffer.isBuffer(after);
  if (!validRelativePath(path) || (rawSource ? !path.startsWith('raw/') : !path.endsWith('.md'))) throw new Error('invalidRequest');
  const dir = await guardDirectory(root, parentFolder(path));
  const file = join(dir.realPath, posix.basename(path));
  if (before === undefined) {
    if (after === undefined) throw new Error('invalidRequest');
    await exclusiveWrite(dir, posix.basename(path), after, edit.mode);
    return;
  }
  const stat = await lstat(file);
  if (!stat.isFile() || stat.nlink !== 1 || !(stat.mode & 0o222)) throw new Error('writeDenied');
  edit.mode = stat.mode & 0o777;
  await access(file, constants.W_OK);
  const temp = '.wiki-' + randomUUID() + '.tmp';
  const staging = after === undefined ? undefined : await exclusiveWrite(dir, temp, after, edit.mode);
  try {
    const current = await readLocalFile(root, path);
    if (!current.equals(typeof before === 'string' ? Buffer.from(before) : before)) throw new Error('documentChanged');
    await staging?.verify();
    await assertAsyncDirectoryGuard(dir);
    const last = await lstat(file);
    if (last.nlink !== 1 || !sameFileIdentity(stat, last) || last.mode !== stat.mode) throw new Error('documentChanged');
    if (staging) await rename(join(dir.realPath, temp), file);
    else await unlink(file);
  } catch (error) {
    await staging?.cleanup().catch(() => {});
    throw error;
  }
}

export async function commitEdits(root: string, edits: FileEdit[]) {
  const completed: FileEdit[] = [];
  try {
    for (const edit of edits) {
      if (edit.before === edit.after) continue;
      await applyEdit(root, edit);
      completed.push(edit);
    }
  } catch (error) {
    for (const edit of completed.reverse()) {
      try {
        await applyEdit(root, { ...edit, before: edit.after, after: edit.before });
      } catch {
        // 不能用旧内容覆盖其他编辑器的新写入。保留其余已提交文件供恢复。
        throw new Error('writeUncertain');
      }
    }
    throw error;
  }
}

// 仅改正文时保留原版 YAML 字节、注释和用户自定义属性。没有头部时防止新正文被误解析成元数据。
export function replaceBody(raw: string, page: WikiPage, body: string) {
  if (page.body === body) return raw;
  const position = page.body ? raw.lastIndexOf(page.body) : raw.length;
  if (position < 0) throw new Error('formatUnsupported');
  let prefix = raw.slice(0, position);
  if (!prefix.trim() && body.startsWith('---')) prefix = '---\n{}\n---\n';
  if (prefix && !page.body && !prefix.endsWith('\n')) prefix += '\n';
  return prefix + body + (raw.slice(position + page.body.length) || '\n');
}

async function* wikiPages(root: string, folder = ''): AsyncGenerator<string> {
  for (const item of await directory(root, folder)) {
    if (!validRelativePath(item.name)) continue;
    const path = posix.join(folder, item.name);
    if (item.isDirectory()) yield* wikiPages(root, path);
    else if (item.isFile() && path.endsWith('.md') && !isSpecialWikiFile(path)) yield path;
  }
}

async function changePath(root: string, current: Awaited<ReturnType<typeof snapshot>>, input: DocumentMutation): Promise<MutationResult> {
  const { nodeId, action, targetId, title } = input;
  const { raw, page, mode, entry, entries, index } = current;
  const edits: FileEdit[] = [];
  const linkedFrom: string[] = [];
  let destination: string | undefined;
  let revised: IndexEntry | undefined;
  if (action === 'move') {
    const folder = folderPath(targetId ?? '');
    await guardDirectory(root, folder);
    const filename = title ? pageFilename(title.replace(/\.md$/iu, '')) : posix.basename(nodeId);
    destination = posix.join(folder, filename);
    if (/[()#?]/u.test(destination) || destination.length > 500) throw new Error('invalidRequest');
    if (isSpecialWikiFile(destination) || destination === nodeId || entries.some(item => item.path === destination)) {
      throw new Error('documentExists');
    }
    const moved = movedPage({ ...page, body: page.originalBody ?? page.body }, nodeId, destination);
    const changed = page.frontmatter.title !== moved.frontmatter.title;
    const after = changed ? serializePage(moved) : replaceBody(raw, page, moved.body.trim());
    edits.push({ path: destination, after, mode });
    if (entry) revised = { ...entry, path: destination, title: changed ? titleOf(moved, destination) : entry.title };
  }
  for await (const path of wikiPages(root)) {
    if (path === nodeId) continue;
    const before = await readMarkdown(root, path);
    const candidate = readPage(before);
    const { matches, updatedBody } = backlinks(candidate, path, nodeId, destination);
    if (!matches) continue;
    linkedFrom.push(path);
    if (destination) {
      if (before.includes('\ufffd')) throw new Error('formatUnsupported');
      edits.push({ path, before, after: replaceBody(before, candidate, updatedBody) });
    }
  }
  edits.push({ path: 'index.md', before: index, after: await updateIndex(index, nodeId, entry, revised) });
  edits.push({ path: nodeId, before: raw });
  if (!destination) {
    const log = await optionalMarkdown(root, 'log.md');
    edits.push({ path: 'log.md', before: log, after: (log ?? '') + deletionLog(nodeId, linkedFrom) });
  }
  await commitEdits(root, edits);
  const warning = !destination && linkedFrom.length ? '以下页面仍引用已删除的页面，请检查链接。' + linkedFrom.join('、') : undefined;
  return { status: 'completed', documentId: destination, warning };
}

async function updateDocument(root: string, current: Awaited<ReturnType<typeof snapshot>>, input: DocumentMutation): Promise<MutationResult> {
  const { nodeId, action, title, content, targetId } = input;
  const { raw, page, entry, index } = current;
  const edits: FileEdit[] = [];
  let after: string;
  if (action === 'rename' || action === 'metadata') {
    const { pageType, tags, sources, category, summary } = action === 'metadata' ? input : {};
    if (action === 'rename' && (!title?.trim() || controls.test(title) || title.includes('\\'))) throw new Error('invalidRequest');
    if ([category, pageType, ...(tags ?? [])].some(value => value !== undefined && (!value.trim() || controls.test(value)))
      || (summary && controls.test(summary))) throw new Error('invalidRequest');
    const addSources = await additionalSources(sources, async path => Boolean(await availablePage(root, path)));
    if (addSources && !strings(page.frontmatter.sources).length) throw new Error('invalidRequest');
    const updated = updatePage(page, { title: action === 'rename' ? title : undefined, type: pageType, tags, addSources });
    const revised = {
      path: nodeId, title: action === 'rename' ? titleOf(updated, nodeId) : entry?.title ?? titleOf(updated, nodeId),
      tags: tags ?? entry?.tags ?? strings(updated.frontmatter.tags), category: category ?? entry?.category ?? categoryFromPath(nodeId),
      summary: summary ?? entry?.summary ?? '',
    };
    if (controls.test(revised.title) || revised.tags.some(tag => controls.test(tag)) || /[()#?]/u.test(nodeId)) throw new Error('invalidRequest');
    const changed = action === 'rename' || pageType !== undefined || tags !== undefined || addSources;
    after = changed ? serializePage({ ...updated, body: page.originalBody ?? page.body }) : raw;
    edits.push({ path: 'index.md', before: index, after: await updateIndex(index, nodeId, entry, revised) });
  } else if (action === 'crosslink') {
    if (!targetId || targetId === nodeId || isSpecialWikiFile(targetId) || /[()#?]/u.test(targetId)) throw new Error('invalidRequest');
    const target = readPage(await readMarkdown(root, targetId));
    const linkTitle = titleOf(target, targetId);
    if (controls.test(linkTitle)) throw new Error('invalidRequest');
    after = replaceBody(raw, page, addCrosslinks(page, nodeId, targetId, linkTitle).body);
  } else {
    if (content === undefined || (action === 'append' && !content.trim())) throw new Error('invalidRequest');
    const updated = updatePage(page, action === 'append' ? { bodyAppend: content } : { bodyReplace: content });
    after = replaceBody(raw, page, updated.body);
  }
  edits.unshift({ path: nodeId, before: raw, after });
  await commitEdits(root, edits);
  return { status: 'completed', documentId: nodeId };
}

async function mutateDocument(source: KnowledgeSource, input: DocumentMutation): Promise<MutationResult> {
  const root = await wikiDirectory(source);
  const guard = await guardDirectory(root, '');
  if (input.action === 'replace') {
    if (!input.filename || !input.bytes) throw new Error('invalidRequest');
    const content = await extractDocumentText(input.filename, Buffer.from(input.bytes)).catch(() => { throw new Error('formatUnsupported'); });
    input = { ...input, content };
  }
  return withWikiLock(root, () => assertAsyncDirectoryGuard(guard), async () => {
    const current = await snapshot(root, input.nodeId);
    if (current.state.version !== input.expectedVersion) throw new Error('documentChanged');
    if (isSpecialWikiFile(input.nodeId)) throw new Error('unsupportedAction');
    if (current.state.reason) throw new Error('writeDenied');
    if (!current.state.actions.includes(input.action)) throw new Error('unsupportedAction');
    return input.action === 'delete' || input.action === 'move'
      ? changePath(root, current, input)
      : updateDocument(root, current, input);
  }).catch((error: unknown) => {
    if (isNotFoundError(error)) throw new Error('documentChanged');
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('documentExists');
    if (error instanceof Error && /^(?:writeUncertain|invalidRequest|unsupportedAction|documentChanged|documentExists|formatUnsupported|wikiPageTooLong)$/u.test(error.message)) throw error;
    throw new Error('writeDenied');
  });
}

export function createWikiAdapter(): KnowledgeTreeAdapter & KnowledgeSearchAdapter & LibraryManager & {
  listTreePage: typeof listTreePage;
  createDocument: typeof createDocument;
  inspectDocument: typeof inspectDocument;
  mutateDocument: typeof mutateDocument;
} {
  return {
    ...wikiManager,
    createDocument,
    inspectDocument,
    mutateDocument,
    listBases,
    listTreePage,
    async listChildren(source, parentId) {
      return (await listTreePage(source, parentId)).items;
    },
    async testConnection(source) {
      const timestamp = new Date().toISOString();
      try {
        await directory(await wikiDirectory(source), '');
        return { success: true, message: '可以读取本机 Wiki。', timestamp };
      } catch {
        return { success: false, message: '请检查所选目录下是否有可读取的 .wiki/wiki 文件夹。', timestamp };
      }
    },
    async getDocDetail(source, id) {
      const page = readPage(await readMarkdown(await wikiDirectory(source), id));
      const { type, sources, updated, tags } = page.frontmatter;
      const attrs = [{ key: 'path', label: '相对路径', value: id }];
      if (typeof type === 'string') attrs.push({ key: 'type', label: '页面类型', value: types.get(type) ?? type });
      const origins = strings(sources);
      if (origins.length) attrs.push({ key: 'sources', label: '来源', value: origins.join('、') });
      const links = getPageLinks(page.body);
      if (links.length) attrs.push({ key: 'links', label: '关联页面', value: links.join('、') });
      return { id, sourceId: source.id, title: titleOf(page, id), path: id, attrs, tags: strings(tags),
        updatedAt: typeof updated === 'string' ? updated : undefined };
    },
    async listChunks(source, docId, cursor) {
      if (cursor !== undefined) throw new Error('请重新打开 Wiki 页面。');
      const page = readPage(await readMarkdown(await wikiDirectory(source), docId));
      return { items: [{ id: docId, docId, index: 0, text: page.body }] };
    },
    async search(source, query, limit) {
      const root = await wikiDirectory(source);
      const index = await readIndex(path => readMarkdown(root, path));
      const found = await queryWiki(query, index, path => availablePage(root, path));
      return found.results.slice(0, limit).map(result => ({
        ...result, nodeId: result.path, kind: 'doc', sourceId: source.id, sourceName: source.name,
      }));
    },
  };
}

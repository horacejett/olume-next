// Microsoft LLM Wiki, packages/core/src/mcp/write-tools.ts @ 32da49bf97743431a8cb3ff46e0e31c7fc629b18.
// Copyright (c) Microsoft Corporation. MIT, see licenses/microsoft-llmwiki.txt.
import type { IndexEntry } from './index-ops.js';
import type { WikiPage } from './wiki.js';
import { serializePage } from './wiki.js';

const MAX_BODY_LENGTH = 1_000_000;     // 1 MB
const MAX_TITLE_LENGTH = 500;
const MAX_TAGS_COUNT = 50;
const MAX_TAG_LENGTH = 100;
const MAX_PATH_LENGTH = 500;
/** Validate that a string does not exceed a maximum length. */
function validateLength(value: string, name: string, max: number): void {
  if (value.length > max) {
    throw new Error(name.startsWith('body') ? 'wikiPageTooLong' : 'invalidRequest');
  }
}

/**
 * Derive a category from the page path.
 * For paths like "concepts/ai.md" → "Concepts".
 * For paths like "ai.md" → "General".
 */
export function categoryFromPath(pagePath: string): string {
  const parts = pagePath.replace(/\\/g, '/').split('/');
  if (parts.length > 1) {
    const dir = parts[0];
    return dir.charAt(0).toUpperCase() + dir.slice(1);
  }
  return 'General';
}

// wiki_write_page 的输入由工作台组装。实际持久化在锁内用受限句柄执行。
export function prepareWikiPage(pagePath: string, title: string, type: string, body: string) {
  const tags: string[] = [];
  validateLength(pagePath, 'pagePath', MAX_PATH_LENGTH);
  validateLength(title, 'title', MAX_TITLE_LENGTH);
  validateLength(body, 'body', MAX_BODY_LENGTH);
  const entry: IndexEntry = { path: pagePath, title, summary: '', category: categoryFromPath(pagePath), tags };
  return { entry, page: serializePage({ frontmatter: { type, title, tags }, body }) };
}

/** Validate a tags array against count and individual length limits. */
function validateTags(tags: string[] | undefined): void {
  if (!tags) return;
  if (tags.length > MAX_TAGS_COUNT) {
    throw new Error('invalidRequest');
  }
  for (const tag of tags) {
    if (tag.length > MAX_TAG_LENGTH) {
      throw new Error('invalidRequest');
    }
  }
}

// packages/core/src/fix.ts。只接受已存在的来源摘要。
export function normalizeSourceRef(source: unknown): string | undefined {
  if (typeof source !== 'string') return undefined;
  const ref = source.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '');
  if (!/^sources\/.+\.md$/i.test(ref)) return undefined;
  if (ref.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return undefined;
  }
  return ref;
}

export async function additionalSources(sources: string[] | undefined, exists: (path: string) => Promise<boolean>) {
  if (!sources?.length) return undefined;
  if (sources.length > MAX_TAGS_COUNT) throw new Error('invalidRequest');
  const normalized: string[] = [];
  for (const source of sources) {
    validateLength(source, 'sources', MAX_PATH_LENGTH);
    const relPath = normalizeSourceRef(source);
    if (!relPath || !await exists(relPath)) throw new Error('invalidRequest');
    if (!normalized.includes(relPath)) normalized.push(relPath);
  }
  return normalized;
}

interface PageUpdate {
  title?: string;
  type?: string;
  tags?: string[];
  addSources?: string[];
  bodyReplace?: string;
  bodyAppend?: string;
}

// wiki_update_page 的参数在工作台分次提供，原版元数据合并和正文更新放在同一把写锁下。
export function updatePage(existing: WikiPage, updates: PageUpdate): WikiPage {
  const { title: newTitle, type: newType, tags: newTags, addSources, bodyAppend, bodyReplace } = updates;
  if (newTitle !== undefined) validateLength(newTitle, 'title', MAX_TITLE_LENGTH);
  validateTags(newTags);
  const mergedFrontmatter = { ...existing.frontmatter };
  if (newTitle !== undefined) mergedFrontmatter.title = newTitle;
  if (newType !== undefined) mergedFrontmatter.type = newType;
  if (newTags !== undefined) mergedFrontmatter.tags = newTags;

  // Extend the provenance of a derived page. Pages without sources are not
  // derived from a raw source and must never become eligible for cleanup.
  const currentSources = existing.frontmatter.sources;
  if (addSources && Array.isArray(currentSources) && currentSources.length > 0) {
    const mergedSources = [...currentSources];
    for (const source of addSources) {
      if (!mergedSources.includes(source)) mergedSources.push(source);
    }
    mergedFrontmatter.sources = mergedSources;
  }

  // Handle body updates
  if (bodyAppend !== undefined) validateLength(bodyAppend, 'bodyAppend', MAX_BODY_LENGTH);
  if (bodyReplace !== undefined) validateLength(bodyReplace, 'bodyReplace', MAX_BODY_LENGTH);

  let mergedBody = existing.body;
  if (bodyReplace !== undefined) {
    mergedBody = bodyReplace;
  } else if (bodyAppend !== undefined) {
    mergedBody = existing.body + '\n\n' + bodyAppend;
  }

  return { frontmatter: mergedFrontmatter, body: mergedBody };
}

// packages/core/src/log.ts 的 appendEntry 与 wiki_delete_page 使用同一日志格式。
export function deletionLog(path: string, linkedFrom: string[]) {
  const date = new Date().toISOString().slice(0, 10);
  const details = linkedFrom.length ? `Page deleted. Still linked from: ${linkedFrom.join(', ')}.` : 'Page deleted.';
  return `## [${date}] deleted | ${path}\n\n${details}\n\n`;
}
